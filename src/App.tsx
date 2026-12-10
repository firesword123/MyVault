import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  KeyboardEvent,
  startTransition,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConfirmDialog, type ConfirmRequest } from "./components/ConfirmDialog";
import { EditorWorkspace, NotesListPanel, orderFolders, topFolder, type SaveState } from "./components/NotesWorkspace";
import { PlayerWorkspace } from "./components/PlayerWorkspace";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShellFrame } from "./components/ShellFrame";
import { resolveMessages, type LocaleMessages } from "./i18n";
import type { AppSettings, BootstrapPayload, NoteDetail, NoteSummary, ResourceUsage, WorkspacePayload } from "./types";
import { applyAppUiSpec, appUiSpec } from "./ui-spec";
import { useAppUpdater } from "./useAppUpdater";
import { useEmbeddedModules } from "./useEmbeddedModules";
import { useSidebarResize } from "./useSidebarResize";
import { errorMessageFrom, formatClockTime, noteRichText, noteSignature, searchTextFromHtml } from "./utils";
import "./styles/global.css";
import "./styles/notes.css";
import "./styles/player.css";

const FOLDER_RAIL_WIDTH = 62;

const DEFAULT_SETTINGS: AppSettings = {
  language: "zh-CN",
  showNoteTime: false,
  closeBehavior: "quit",
  httpProxy: "",
  httpsProxy: "",
  allProxy: "",
  noProxy: "",
  notesState: {
    selectedNoteId: "",
    currentFolder: "",
    folderOrder: [],
  },
  persistentModules: [],
  closePlayerOnPause: false,
  showMemoryInTitlebar: false,
};

function normalizeFolderInput(folderPath: string) {
  return folderPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function noteMatchesQuery(note: NoteSummary, query: string) {
  return !query || [note.title, note.searchText].some((value) => value.toLowerCase().includes(query));
}

function firstNoteInFolder(notes: NoteSummary[], folderPath: string, search = "") {
  const query = search.trim().toLowerCase();
  return notes.find(
    (note) => !note.isTrashed && topFolder(note.folderPath) === folderPath && noteMatchesQuery(note, query),
  );
}

function isBlankNoteBody(html: string) {
  return !html.replace(/<[^>]*>/g, "").replace(/&nbsp;|\u00a0/g, "").trim();
}

function isFolderPathWithin(folderPath: string, rootFolder: string) {
  return folderPath === rootFolder || folderPath.startsWith(`${rootFolder}/`);
}

function replaceFolderPrefix(folderPath: string, fromPath: string, toPath: string) {
  return isFolderPathWithin(folderPath, fromPath)
    ? `${toPath}${folderPath.slice(fromPath.length)}`
    : folderPath;
}

function replaceRelativeFolderPrefix(relativePath: string, fromPath: string, toPath: string) {
  const fromPrefix = `notes/${fromPath}/`;
  const toPrefix = `notes/${toPath}/`;
  return relativePath.startsWith(fromPrefix)
    ? `${toPrefix}${relativePath.slice(fromPrefix.length)}`
    : relativePath;
}

function isProtectedFolderPath(folderPath: string) {
  return folderPath === "drafts" || folderPath === "trash";
}

function App() {
  const messagesRef = useRef<LocaleMessages>(resolveMessages(""));
  const embedded = useEmbeddedModules(messagesRef);
  const selectEmbeddedRef = useRef(embedded.select);
  selectEmbeddedRef.current = embedded.select;

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [vaultPath, setVaultPath] = useState("");
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [activeNote, setActiveNote] = useState<NoteDetail | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState("");
  const [searchText, setSearchText] = useState("");
  const [notesBooting, setNotesBooting] = useState(true);
  const [noteErrorMessage, setNoteErrorMessage] = useState("");
  const [unreadableNotes, setUnreadableNotes] = useState<string[]>([]);
  const [currentFolder, setCurrentFolder] = useState("inbox");
  const [folderOrder, setFolderOrder] = useState<string[]>([]);
  const [autoFocusTitleNoteId, setAutoFocusTitleNoteId] = useState("");
  const [saveInFlight, setSaveInFlight] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"general" | "trash">("general");
  const [playerOpen, setPlayerOpen] = useState(false);
  const [playerHasQueue, setPlayerHasQueue] = useState(false);
  const [resourceUsage, setResourceUsage] = useState<ResourceUsage | null>(null);

  const activeNoteRef = useRef<NoteDetail | null>(null);
  const lastSavedSignature = useRef("");
  const autosaveTimer = useRef<number | null>(null);
  // A note created in this session that is discarded if left untouched.
  const freshNoteIdRef = useRef<string | null>(null);
  // Saves run one at a time so an older write never lands after a newer one.
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const deferredSearch = useDeferredValue(searchText);
  const messages = resolveMessages(settings.language);
  messagesRef.current = messages;

  const updater = useAppUpdater(messages);
  const sidebar = useSidebarResize(258 - FOLDER_RAIL_WIDTH, FOLDER_RAIL_WIDTH);

  const unreadableNotesNotice = unreadableNotes.length
    ? messages.unreadableNotesNotice
        .replace("{count}", String(unreadableNotes.length))
        .replace("{files}", unreadableNotes.slice(0, 3).join(", ") + (unreadableNotes.length > 3 ? " …" : ""))
    : "";
  const orderedFolders = useMemo(() => orderFolders(folders, folderOrder), [folders, folderOrder]);
  const effectiveFolder = orderedFolders.includes(currentFolder) ? currentFolder : "inbox";

  function mapNoteErrorMessage(message: string) {
    switch (message) {
      case "only empty folders can be deleted":
      case "folder is not empty":
        return messages.errorFolderDeleteNotEmpty;
      case "folder not found":
        return messages.errorFolderNotFound;
      case "target folder already exists":
        return messages.errorFolderExists;
      case "invalid folder path":
        return messages.errorFolderInvalid;
      case "system folders cannot be renamed":
      case "system folders cannot be deleted":
        return messages.errorFolderSystemProtected;
      case "target folder not found":
      case "target folder is not allowed":
        return messages.errorMoveTargetMissing;
      default:
        return message;
    }
  }

  function reportNoteError(error: unknown) {
    setNoteErrorMessage(mapNoteErrorMessage(errorMessageFrom(error)));
  }

  async function flushPendingDraft(note: NoteDetail | null) {
    if (!note) return;
    if (autosaveTimer.current) {
      window.clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    if (noteSignature(note) !== lastSavedSignature.current) {
      await persistNote(note, "draft");
    }
    await saveChainRef.current;
  }

  // Window close and hide-to-tray: write pending edits first.
  const flushBeforeExitRef = useRef<(closing: boolean) => Promise<void>>(async () => {});
  flushBeforeExitRef.current = async (closing) => {
    const note = activeNoteRef.current;
    if (closing) await leaveNote(note);
    else await flushPendingDraft(note);
  };

  useEffect(() => {
    const cleanups = [
      listen("app:before-close", () => {
        void flushBeforeExitRef.current(true)
          .catch(() => undefined)
          .finally(() => void invoke("confirm_close"));
      }),
      listen("app:flush", () => {
        void flushBeforeExitRef.current(false).catch(() => undefined);
      }),
    ];
    return () => {
      cleanups.forEach((cleanup) => void cleanup.then((unlisten) => unlisten()));
    };
  }, []);

  // Search covers every folder: the list shows hits in the current folder and
  // the rail marks other folders that also have hits.
  const { filteredNotes, matchedFolders } = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    const live = notes.filter((note) => !note.isTrashed);
    const hits = query ? live.filter((note) => noteMatchesQuery(note, query)) : live;
    return {
      filteredNotes: hits.filter((note) => topFolder(note.folderPath) === effectiveFolder),
      matchedFolders: query ? Array.from(new Set(hits.map((note) => topFolder(note.folderPath)))) : [],
    };
  }, [deferredSearch, notes, effectiveFolder]);

  const activeNoteUnsaved = Boolean(activeNote && noteSignature(activeNote) !== lastSavedSignature.current);
  const saveState: SaveState = saveFailed
    ? "failed"
    : saveInFlight > 0
      ? "saving"
      : activeNoteUnsaved
        ? "unsaved"
        : "saved";
  const saveStatus = !activeNote
    ? ""
    : saveState === "failed"
      ? messages.saveFailedStatus
      : saveState === "saving"
        ? messages.saving
        : saveState === "unsaved"
          ? messages.unsavedStatus
          : `${messages.savedStatus} · ${formatClockTime(activeNote.updatedAt, settings.language)}`;

  function askConfirm(title: string, body: string, danger = false) {
    return new Promise<boolean>((resolve) => setConfirmRequest({ title, body, danger, resolve }));
  }

  function answerConfirm(confirmed: boolean) {
    confirmRequest?.resolve(confirmed);
    setConfirmRequest(null);
  }

  function persistNotesState(patch: {
    selectedNoteId?: string;
    currentFolder?: string;
    folderOrder?: string[];
  }) {
    void invoke<AppSettings>("update_notes_state", { input: patch }).then(setSettings, reportNoteError);
  }

  function changeCurrentFolder(folderPath: string) {
    setCurrentFolder(folderPath);
    persistNotesState({ currentFolder: folderPath });
  }

  function isUntouchedFreshNote(note: NoteDetail) {
    if (freshNoteIdRef.current !== note.id) return false;
    const title = note.title.trim();
    return (!title || title === messages.newNoteFallbackLabel) && isBlankNoteBody(noteRichText(note));
  }

  /** Saves pending edits, or discards a new note that was never written in. */
  async function leaveNote(note: NoteDetail | null) {
    if (!note) return;
    if (isUntouchedFreshNote(note)) {
      freshNoteIdRef.current = null;
      if (autosaveTimer.current) {
        window.clearTimeout(autosaveTimer.current);
        autosaveTimer.current = null;
      }
      try {
        await invoke<NoteSummary[]>("discard_empty_note", { id: note.id });
        await refreshWorkspace();
      } catch {
        // The backend refuses non-empty notes; keeping the note is the safe fallback.
      }
      return;
    }
    if (freshNoteIdRef.current === note.id) freshNoteIdRef.current = null;
    await flushPendingDraft(note);
  }

  // Search survives folder switches so the rail's hit dots stay useful.
  async function selectFolder(folderPath: string) {
    if (folderPath === effectiveFolder) return;
    changeCurrentFolder(folderPath);
    const first = firstNoteInFolder(notes, folderPath, searchText);
    if (first) {
      await openNote(first.id);
    } else {
      await leaveNote(activeNoteRef.current);
      setActiveNote(null);
      setSelectedNoteId("");
    }
  }

  function selectNoteFromList(note: NoteSummary) {
    // Opening a search hit from another folder moves the list context with it.
    if (topFolder(note.folderPath) !== effectiveFolder) {
      changeCurrentFolder(topFolder(note.folderPath));
      setSearchText("");
    }
    void openNote(note.id);
  }

  function reorderFolders(order: string[]) {
    setFolderOrder(order);
    persistNotesState({ folderOrder: order });
  }

  useEffect(() => {
    activeNoteRef.current = activeNote;
  }, [activeNote]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("player:replace-queue", () => {
      if (!disposed) {
        void selectEmbeddedRef.current(null).then((switched) => {
          if (!disposed && switched) setPlayerOpen(true);
        });
      }
    }).then((cleanup) => {
      if (disposed) cleanup();
      else unlisten = cleanup;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  async function openNote(noteId: string) {
    setNoteErrorMessage("");
    try {
      const currentNote = activeNoteRef.current;
      if (currentNote && currentNote.id !== noteId) {
        await leaveNote(currentNote);
      }
      const detail = await invoke<NoteDetail>("load_note", { id: noteId });
      startTransition(() => {
        setActiveNote(detail);
        setSelectedNoteId(detail.id);
        lastSavedSignature.current = noteSignature(detail);
      });
    } catch (error) {
      setNoteErrorMessage(errorMessageFrom(error));
    }
  }

  async function refreshWorkspace() {
    const payload = await invoke<WorkspacePayload>("list_workspace");
    setNotes(payload.notes);
    setFolders(payload.folders);
    setUnreadableNotes(payload.unreadableNotes);
    return payload;
  }

  async function bootstrap() {
    try {
      const notesPayload = await invoke<BootstrapPayload>("bootstrap_app");
      setSettings(notesPayload.settings);
      setVaultPath(notesPayload.vaultPath);
      setNotes(notesPayload.notes);
      setFolders(notesPayload.folders);
      setUnreadableNotes(notesPayload.unreadableNotes);
      const notesState = notesPayload.settings.notesState;
      setFolderOrder(notesState.folderOrder ?? []);

      const liveNotes = notesPayload.notes.filter((note) => !note.isTrashed);
      const preferredNote = liveNotes.find((note) => note.id === notesState.selectedNoteId);
      const savedFolder =
        notesState.currentFolder && notesState.currentFolder !== "trash" && notesPayload.folders.includes(notesState.currentFolder)
          ? notesState.currentFolder
          : "";
      const startFolder = savedFolder || (preferredNote ? topFolder(preferredNote.folderPath) : "inbox");
      setCurrentFolder(startFolder);
      const firstNote =
        (preferredNote && topFolder(preferredNote.folderPath) === startFolder ? preferredNote : undefined) ??
        firstNoteInFolder(liveNotes, startFolder);
      if (firstNote) {
        await openNote(firstNote.id);
      } else {
        setActiveNote(null);
        setSelectedNoteId("");
      }
    } catch (error) {
      setNoteErrorMessage(errorMessageFrom(error));
    } finally {
      setNotesBooting(false);
    }
  }

  async function createNote() {
    const current = activeNoteRef.current;
    if (current && isUntouchedFreshNote(current) && current.folderPath === effectiveFolder) {
      // Reuse the untouched new note instead of stacking empty files.
      setAutoFocusTitleNoteId("");
      window.setTimeout(() => setAutoFocusTitleNoteId(current.id), 0);
      return;
    }
    try {
      setSearchText("");
      const detail = await invoke<NoteDetail>("create_note", {
        input: { title: "", folderPath: effectiveFolder },
      });
      await refreshWorkspace();
      await openNote(detail.id);
      freshNoteIdRef.current = detail.id;
      setAutoFocusTitleNoteId(detail.id);
    } catch (error) {
      setNoteErrorMessage(errorMessageFrom(error));
    }
  }

  async function createFolder(folderPath: string) {
    const normalizedPath = normalizeFolderInput(folderPath);
    if (!normalizedPath) return;
    try {
      if (isProtectedFolderPath(normalizedPath)) {
        setNoteErrorMessage(messages.errorFolderSystemProtected);
        return;
      }
      if (folders.includes(normalizedPath)) {
        setNoteErrorMessage(messages.errorFolderExists);
        return;
      }
      const nextFolders = await invoke<string[]>("create_folder", {
        input: { path: normalizedPath },
      });
      setFolders(nextFolders);
      await selectFolder(normalizedPath);
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function renameFolder(fromPath: string, toPath: string) {
    const nextPath = normalizeFolderInput(toPath);
    if (!nextPath || nextPath === fromPath) return;
    try {
      if (isProtectedFolderPath(nextPath)) {
        setNoteErrorMessage(messages.errorFolderSystemProtected);
        return;
      }
      if (folders.includes(nextPath)) {
        setNoteErrorMessage(messages.errorFolderExists);
        return;
      }
      const nextFolders = await invoke<string[]>("rename_folder", {
        input: { fromPath, toPath: nextPath },
      });
      setFolders(nextFolders);
      const nextOrder = folderOrder.map((folderPath) => replaceFolderPrefix(folderPath, fromPath, nextPath));
      setFolderOrder(nextOrder);
      persistNotesState({ folderOrder: nextOrder });
      if (isFolderPathWithin(effectiveFolder, fromPath)) {
        changeCurrentFolder(replaceFolderPrefix(effectiveFolder, fromPath, nextPath));
      }
      setNotes((current) =>
        current.map((note) =>
          isFolderPathWithin(note.folderPath, fromPath)
            ? {
                ...note,
                folderPath: replaceFolderPrefix(note.folderPath, fromPath, nextPath),
                relativePath: replaceRelativeFolderPrefix(note.relativePath, fromPath, nextPath),
              }
            : note,
        ),
      );
      setActiveNote((current) =>
        current && isFolderPathWithin(current.folderPath, fromPath)
          ? {
              ...current,
              folderPath: replaceFolderPrefix(current.folderPath, fromPath, nextPath),
              relativePath: replaceRelativeFolderPrefix(current.relativePath, fromPath, nextPath),
            }
          : current,
      );
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function deleteFolder(path: string) {
    try {
      if (!(await askConfirm(messages.deleteFolderConfirmTitle, messages.deleteFolderConfirmBody, true))) {
        return;
      }
      const nextFolders = await invoke<string[]>("delete_folder", { input: { path } });
      setFolders(nextFolders);
      const nextOrder = folderOrder.filter((folderPath) => !isFolderPathWithin(folderPath, path));
      setFolderOrder(nextOrder);
      persistNotesState({ folderOrder: nextOrder });
      if (isFolderPathWithin(effectiveFolder, path)) await selectFolder("inbox");
    } catch (error) {
      reportNoteError(error);
    }
  }

  function applySavedNote(note: NoteDetail, saved: NoteDetail) {
    if (activeNoteRef.current?.id === saved.id) {
      lastSavedSignature.current = noteSignature(saved);
    }
    setActiveNote((current) => {
      if (current?.id !== saved.id) return current;
      // Saving is asynchronous; keep any edits made since this request began.
      return noteSignature(current) === noteSignature(note)
        ? saved
        : { ...saved, title: current.title, blocks: current.blocks };
    });
  }

  function persistNote(note: NoteDetail, mode: "draft" | "commit") {
    setSaveInFlight((count) => count + 1);
    const run = saveChainRef.current.then(() => writeNote(note, mode));
    saveChainRef.current = run.finally(() => setSaveInFlight((count) => count - 1));
    return saveChainRef.current;
  }

  async function writeNote(note: NoteDetail, mode: "draft" | "commit") {
    try {
      const saved = await invoke<NoteDetail>("save_note", {
        input: { id: note.id, title: note.title, blocks: note.blocks, mode },
      });
      applySavedNote(note, saved);
      setNotes((currentNotes) =>
        currentNotes
          .map((item) =>
            item.id === saved.id
              ? {
                  ...item,
                  title: saved.title,
                  relativePath: saved.relativePath,
                  folderPath: saved.folderPath,
                  isDraft: saved.isDraft,
                  isTrashed: saved.isTrashed,
                  searchText: searchTextFromHtml(noteRichText(saved)),
                  updatedAt: saved.updatedAt,
                  originalFolderPath: saved.originalFolderPath,
                  deletedAt: saved.deletedAt,
                }
              : item,
          )
          .sort((left, right) => right.updatedAt - left.updatedAt),
      );
      setFolders((currentFolders) =>
        currentFolders.includes(saved.folderPath) ? currentFolders : [...currentFolders, saved.folderPath],
      );
      setSaveFailed(false);
    } catch (error) {
      reportNoteError(error);
      setSaveFailed(true);
    }
  }

  function retrySave() {
    const note = activeNoteRef.current;
    if (!note || note.isTrashed) return;
    setNoteErrorMessage("");
    void persistNote(note, "commit");
  }

  async function trashActiveNote() {
    if (!activeNote) return;
    try {
      const siblings = notes.filter(
        (note) => !note.isTrashed && topFolder(note.folderPath) === topFolder(activeNote.folderPath),
      );
      const currentIndex = siblings.findIndex((note) => note.id === activeNote.id);
      const nextSiblingId =
        currentIndex >= 0
          ? siblings[currentIndex + 1]?.id ?? siblings[currentIndex - 1]?.id
          : undefined;
      await invoke<NoteSummary[]>("trash_note", { id: activeNote.id });
      const workspace = await refreshWorkspace();
      const next =
        workspace.notes.find((note) => note.id === nextSiblingId && !note.isTrashed) ??
        firstNoteInFolder(workspace.notes, effectiveFolder);
      if (next) {
        await openNote(next.id);
      } else {
        setActiveNote(null);
        setSelectedNoteId("");
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function restoreActiveNote() {
    if (!activeNote) return;
    try {
      if (!(await askConfirm(messages.restoreNoteConfirmTitle, messages.restoreNoteConfirmBody))) {
        return;
      }
      const restored = await invoke<NoteDetail>("restore_note", { id: activeNote.id });
      await refreshWorkspace();
      changeCurrentFolder(topFolder(restored.folderPath));
      await openNote(restored.id);
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function deleteActiveNotePermanently() {
    if (!activeNote) return;
    try {
      if (
        !(await askConfirm(messages.deleteNotePermanentConfirmTitle, messages.deleteNotePermanentConfirmBody, true))
      ) {
        return;
      }
      await invoke<NoteSummary[]>("delete_note", { id: activeNote.id });
      const workspace = await refreshWorkspace();
      const next = firstNoteInFolder(workspace.notes, effectiveFolder);
      if (next) {
        await openNote(next.id);
      } else {
        setActiveNote(null);
        setSelectedNoteId("");
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function restoreTrashedNote(noteId: string) {
    try {
      const restored = await invoke<NoteDetail>("restore_note", { id: noteId });
      await refreshWorkspace();
      if (activeNoteRef.current?.id === noteId) {
        await openNote(restored.id);
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function deleteTrashedNote(noteId: string) {
    try {
      await invoke<NoteSummary[]>("delete_note", { id: noteId });
      const workspace = await refreshWorkspace();
      if (activeNoteRef.current?.id === noteId) {
        const next = firstNoteInFolder(workspace.notes, effectiveFolder);
        if (next) await openNote(next.id);
        else {
          setActiveNote(null);
          setSelectedNoteId("");
        }
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function moveActiveNote(folderPath: string) {
    if (!activeNote || !folderPath) return;
    try {
      await flushPendingDraft(activeNote);
      const moved = await invoke<NoteDetail>("move_note", {
        input: { id: activeNote.id, folderPath },
      });
      await refreshWorkspace();
      await openNote(moved.id);
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function moveNoteToFolder(noteId: string, folderPath: string) {
    if (noteId === activeNote?.id) {
      await moveActiveNote(folderPath);
      return;
    }
    try {
      const moved = await invoke<NoteDetail>("move_note", { input: { id: noteId, folderPath } });
      await refreshWorkspace();
      if (selectedNoteId === moved.id) {
        await openNote(moved.id);
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function trashNoteById(noteId: string) {
    if (noteId === activeNote?.id) {
      await trashActiveNote();
      return;
    }
    try {
      await invoke<NoteSummary[]>("trash_note", { id: noteId });
      await refreshWorkspace();
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function refreshNoteById(noteId: string) {
    try {
      await refreshWorkspace();
      await openNote(noteId);
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function deleteNoteFromList(note: NoteSummary) {
    if (!note.isTrashed) {
      await trashNoteById(note.id);
      return;
    }
    try {
      await invoke<NoteSummary[]>("delete_note", { id: note.id });
      const workspace = await refreshWorkspace();
      if (selectedNoteId === note.id) {
        const next = workspace.notes.find((item) => item.folderPath === "trash") ?? workspace.notes[0];
        if (next) {
          await openNote(next.id);
        } else {
          setActiveNote(null);
          setSelectedNoteId("");
        }
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function emptyTrash() {
    try {
      if (!(await askConfirm(messages.emptyTrashConfirmTitle, messages.emptyTrashConfirmBody, true))) {
        return;
      }
      await invoke<NoteSummary[]>("empty_trash");
      const workspace = await refreshWorkspace();
      const next = firstNoteInFolder(workspace.notes, effectiveFolder);
      if (next) {
        await openNote(next.id);
      } else {
        setActiveNote(null);
        setSelectedNoteId("");
      }
    } catch (error) {
      reportNoteError(error);
    }
  }

  async function updateSettings(nextSettings: AppSettings) {
    const savedSettings = await invoke<AppSettings>("update_settings", { settings: nextSettings });
    setSettings(savedSettings);
  }

  function runPlayerQuickAction() {
    const action = settings.closePlayerOnPause ? "close" : "pause";
    window.dispatchEvent(new CustomEvent("player:quick-action", { detail: action }));
    if (action === "close") setPlayerOpen(false);
  }

  function updateActiveNote(patch: Partial<Pick<NoteDetail, "title">>) {
    setActiveNote((current) => (current ? { ...current, ...patch } : current));
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!activeNote || activeNote.isTrashed) return;
      void persistNote(activeNote, "commit");
    }
  }

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    applyAppUiSpec(appUiSpec);
  }, []);

  useEffect(() => {
    if (!activeNote) return;
    const nextSignature = noteSignature(activeNote);
    if (nextSignature === lastSavedSignature.current) return;
    if (autosaveTimer.current) {
      window.clearTimeout(autosaveTimer.current);
    }
    autosaveTimer.current = window.setTimeout(() => {
      autosaveTimer.current = null;
      void persistNote(activeNote, "draft");
    }, 900);
    return () => {
      if (autosaveTimer.current) {
        window.clearTimeout(autosaveTimer.current);
      }
    };
  }, [activeNote]);

  useEffect(() => {
    if (notesBooting) return;
    if (settings.notesState.selectedNoteId === selectedNoteId) return;
    persistNotesState({ selectedNoteId });
  }, [notesBooting, selectedNoteId]);

  useEffect(() => {
    if (!settingsOpen && !settings.showMemoryInTitlebar) return;
    let alive = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const usage = await invoke<ResourceUsage>("get_resource_usage");
        if (alive) setResourceUsage(usage);
      } catch {
        if (alive) setResourceUsage(null);
      } finally {
        if (alive) timer = window.setTimeout(() => void refresh(), 3000);
      }
    };
    void refresh();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [settingsOpen, settings.showMemoryInTitlebar]);

  const notesBodyContent = (
    <div
      className={`module-body notes-module-body workspace-view ${playerOpen || embedded.active ? "is-hidden" : "is-active"}`}
      style={{
        ["--sidebar-width" as string]: `${sidebar.width + FOLDER_RAIL_WIDTH}px`,
        ["--folder-rail-width" as string]: `${FOLDER_RAIL_WIDTH}px`,
      }}
      onKeyDown={handleEditorKeyDown}
    >
      <aside className="sidebar">
        <NotesListPanel
          messages={messages}
          active={!playerOpen && !embedded.active && !settingsOpen}
          booting={notesBooting}
          folders={orderedFolders}
          currentFolder={effectiveFolder}
          onSelectFolder={(folderPath) => void selectFolder(folderPath)}
          onReorderFolders={reorderFolders}
          notes={filteredNotes}
          searchText={searchText}
          onSearchTextChange={setSearchText}
          matchedFolders={matchedFolders}
          saveStatus={saveStatus}
          saveState={saveState}
          onRetrySave={retrySave}
          selectedNoteId={selectedNoteId}
          onSelectNote={selectNoteFromList}
          onCreateNote={() => void createNote()}
          onCreateFolder={(name) => void createFolder(name)}
          onRenameFolder={(fromPath, toPath) => void renameFolder(fromPath, toPath)}
          onDeleteFolder={(path) => void deleteFolder(path)}
          onMoveNoteToFolder={(noteId, folderPath) => void moveNoteToFolder(noteId, folderPath)}
          onTrashNote={(noteId) => void trashNoteById(noteId)}
          onRefreshNote={(noteId) => void refreshNoteById(noteId)}
          onRevealFolder={(folderPath) => void openPath(`${vaultPath}/Notes/${folderPath}`)}
          onRevealNote={(note) => void revealItemInDir(`${vaultPath}/${note.relativePath}`)}
          onDeleteNote={(note) => void deleteNoteFromList(note)}
          onOpenTrash={() => {
            setSettingsSection("trash");
            setSettingsOpen(true);
          }}
          showTime={settings.showNoteTime}
        />
      </aside>

      <div
        className={`sidebar-resizer ${sidebar.active ? "is-active" : ""}`}
        onMouseDown={sidebar.startResize}
      />

      <EditorWorkspace
        messages={messages}
        language={settings.language}
        activeNote={activeNote}
        autoFocusTitleNoteId={autoFocusTitleNoteId}
        onTitleChange={(title) => updateActiveNote({ title })}
        onContentChange={(html) =>
          setActiveNote((current) =>
            current
              ? {
                  ...current,
                  blocks: current.blocks.map((block) =>
                    block.type === "richText" ? { ...block, html } : block,
                  ),
                }
              : current,
          )
        }
        onRestore={() => void restoreActiveNote()}
        onDeletePermanently={() => void deleteActiveNotePermanently()}
        errorMessage={noteErrorMessage || unreadableNotesNotice}
      />
    </div>
  );

  return (
    <div className="app-shell">
      <ShellFrame
        spec={appUiSpec}
        messages={messages}
        activeModule={embedded.active ?? (playerOpen ? "player" : "notes")}
        modulesDisabled={embedded.busy}
        bodyContent={
          <>
            {notesBodyContent}
            <PlayerWorkspace
              messages={messages}
              active={playerOpen && !embedded.active}
              onBack={() => setPlayerOpen(false)}
              onQueueChange={setPlayerHasQueue}
            />
            {embedded.active && <div className="embedded-placeholder">{messages.embeddedLoadingLabel}</div>}
          </>
        }
        settingsPanel={
          <SettingsPanel
            open={settingsOpen}
            messages={messages}
            version={updater.version}
            updateStatus={updater.status}
            updateActionLabel={updater.actionLabel}
            updateActionDisabled={updater.busy}
            language={settings.language}
            showNoteTime={settings.showNoteTime}
            showMemoryInTitlebar={settings.showMemoryInTitlebar}
            closePlayerOnPause={settings.closePlayerOnPause}
            closeBehavior={settings.closeBehavior}
            httpProxy={settings.httpProxy}
            httpsProxy={settings.httpsProxy}
            allProxy={settings.allProxy}
            noProxy={settings.noProxy}
            vaultPath={vaultPath}
            resourceUsage={resourceUsage}
            trashNotes={notes
              .filter((note) => note.isTrashed)
              .sort((left, right) => (right.deletedAt ?? right.updatedAt) - (left.deletedAt ?? left.updatedAt))}
            initialSection={settingsSection}
            onLanguageChange={(language) => void updateSettings({ ...settings, language })}
            onShowNoteTimeChange={(showNoteTime) => void updateSettings({ ...settings, showNoteTime })}
            onShowMemoryInTitlebarChange={(showMemoryInTitlebar) => void updateSettings({ ...settings, showMemoryInTitlebar })}
            onClosePlayerOnPauseChange={(closePlayerOnPause) => void updateSettings({ ...settings, closePlayerOnPause })}
            onCloseBehaviorChange={(closeBehavior) => void updateSettings({ ...settings, closeBehavior })}
            onHttpProxyChange={(httpProxy) => void updateSettings({ ...settings, httpProxy })}
            onHttpsProxyChange={(httpsProxy) => void updateSettings({ ...settings, httpsProxy })}
            onAllProxyChange={(allProxy) => void updateSettings({ ...settings, allProxy })}
            onNoProxyChange={(noProxy) => void updateSettings({ ...settings, noProxy })}
            onUpdateAction={() => void updater.runAction()}
            onRestoreTrashNote={restoreTrashedNote}
            onDeleteTrashNote={deleteTrashedNote}
            onViewTrashNote={async (noteId) => {
              try {
                return await invoke<NoteDetail>("load_note", { id: noteId });
              } catch (error) {
                reportNoteError(error);
                return null;
              }
            }}
            onEmptyTrash={() => void emptyTrash()}
            onClose={() => setSettingsOpen(false)}
          />
        }
        playerAction={
          playerHasQueue
            ? {
                label: settings.closePlayerOnPause ? messages.closePlayerButton : messages.pausePlayerButton,
                kind: settings.closePlayerOnPause ? "close" : "pause",
                onClick: runPlayerQuickAction,
              }
            : null
        }
        showMemory={settings.showMemoryInTitlebar}
        memoryBytes={resourceUsage?.totalMemoryBytes ?? null}
        processCount={resourceUsage?.totalProcesses ?? null}
        onSelectModule={(moduleId) => {
          if (!["notes", "player", "asmr", "gallery"].includes(moduleId)) return;
          void embedded.select(moduleId === "asmr" || moduleId === "gallery" ? moduleId : null)
            .then((switched) => {
              if (!switched) return;
              setSettingsOpen(false);
              setPlayerOpen(moduleId === "player");
            });
        }}
        onOpenSettings={() => {
          if (settingsOpen) {
            setSettingsOpen(false);
            return;
          }
          // Child WebViews sit above the shell page, so return to the shell first.
          void (embedded.active ? embedded.select(null) : Promise.resolve(true)).then((switched) => {
            if (!switched) return;
            setSettingsSection("general");
            setSettingsOpen(true);
          });
        }}
      />
      <ConfirmDialog request={confirmRequest} messages={messages} onAnswer={answerConfirm} />
    </div>
  );
}

export default App;
