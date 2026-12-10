import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { FolderOpen, FolderPlus, PenLine, Pencil, Search, Trash2 } from "lucide-react";
import type { LocaleMessages } from "../i18n";
import type { NoteSummary } from "../types";
import { formatTimestamp } from "../utils";
import {
  folderDisplayName,
  folderTileLabel,
  INBOX_FOLDER,
  moveFolder,
  orderFolders,
  topFolder,
  TRASH_FOLDER,
} from "./notes/noteFolders";

export { EditorWorkspace } from "./notes/EditorWorkspace";
export { folderDisplayName, INBOX_FOLDER, orderFolders, topFolder, TRASH_FOLDER };

export type SaveState = "saved" | "unsaved" | "saving" | "failed";

type NotesListPanelProps = {
  messages: LocaleMessages;
  active: boolean;
  booting: boolean;
  folders: string[];
  currentFolder: string;
  onSelectFolder: (folderPath: string) => void;
  onReorderFolders: (order: string[]) => void;
  notes: NoteSummary[];
  searchText: string;
  onSearchTextChange: (value: string) => void;
  matchedFolders: string[];
  saveStatus: string;
  saveState: SaveState;
  onRetrySave: () => void;
  selectedNoteId: string;
  onSelectNote: (note: NoteSummary) => void;
  onCreateNote: () => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (fromPath: string, toPath: string) => void;
  onDeleteFolder: (path: string) => void;
  onMoveNoteToFolder: (noteId: string, folderPath: string) => void;
  onTrashNote: (noteId: string) => void;
  onRefreshNote: (noteId: string) => void;
  onRevealFolder: (folderPath: string) => void;
  onRevealNote: (note: NoteSummary) => void;
  onDeleteNote: (note: NoteSummary) => void;
  onOpenTrash: () => void;
  showTime: boolean;
};

type FolderModalState =
  | { mode: "create"; value: string }
  | { mode: "rename"; folderPath: string; value: string }
  | null;

function positionContextMenu(clientX: number, clientY: number, menuWidth: number, menuHeight: number) {
  const padding = 12;
  return {
    x: Math.min(clientX, window.innerWidth - menuWidth - padding),
    y: Math.min(clientY, window.innerHeight - menuHeight - padding),
  };
}

export function NotesListPanel({
  messages,
  active,
  booting,
  folders,
  currentFolder,
  onSelectFolder,
  onReorderFolders,
  notes,
  searchText,
  onSearchTextChange,
  matchedFolders,
  saveStatus,
  saveState,
  onRetrySave,
  selectedNoteId,
  onSelectNote,
  onCreateNote,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveNoteToFolder,
  onTrashNote,
  onRefreshNote,
  onRevealFolder,
  onRevealNote,
  onDeleteNote,
  onOpenTrash,
  showTime,
}: NotesListPanelProps) {
  const noteIndex = new Map(notes.map((note) => [note.id, note]));
  const [tooltip, setTooltip] = useState<{ label: string; x: number; y: number } | null>(null);
  const [folderModal, setFolderModal] = useState<FolderModalState>(null);
  const [folderContextMenu, setFolderContextMenu] = useState<{
    folderPath: string;
    x: number;
    y: number;
  } | null>(null);
  const [noteContextMenu, setNoteContextMenu] = useState<{
    note: NoteSummary;
    x: number;
    y: number;
  } | null>(null);
  const [dragTargetFolder, setDragTargetFolder] = useState<string | null>(null);
  const [draggingNoteId, setDraggingNoteId] = useState<string | null>(null);
  const [folderDrag, setFolderDrag] = useState<{
    key: string;
    targetKey: string | null;
    position: "before" | "after";
  } | null>(null);
  const dragTargetFolderRef = useRef<string | null>(null);
  const pointerDragRef = useRef<{
    noteId: string;
    pointerId: number;
    startX: number;
    startY: number;
    started: boolean;
  } | null>(null);
  const folderPointerRef = useRef<{
    key: string;
    pointerId: number;
    startY: number;
    started: boolean;
    targetKey: string | null;
    position: "before" | "after";
  } | null>(null);
  const [dragGhost, setDragGhost] = useState<{ title: string; x: number; y: number } | null>(null);
  const autoScrollRef = useRef<{ frame: number; x: number; y: number } | null>(null);
  const notesListRef = useRef<HTMLDivElement | null>(null);
  const railListRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef<string | null>(null);
  const folderContextMenuRef = useRef<HTMLDivElement | null>(null);
  const noteContextMenuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (!folderContextMenuRef.current?.contains(target)) setFolderContextMenu(null);
      if (!noteContextMenuRef.current?.contains(target)) setNoteContextMenu(null);
    }

    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, []);

  useEffect(() => {
    if (!active) return;
    function handleShortcut(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setFolderContextMenu(null);
        setNoteContextMenu(null);
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (key === "n") {
        event.preventDefault();
        onCreateNote();
      }
    }

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [active, onCreateNote]);

  function submitFolderModal() {
    if (!folderModal) return;
    const value = folderModal.value.trim();
    if (!value) return;
    if (folderModal.mode === "create") {
      onCreateFolder(value);
    } else {
      onRenameFolder(folderModal.folderPath, value);
    }
    setFolderModal(null);
  }

  function suppressNextClick(key: string) {
    suppressClickRef.current = key;
    window.setTimeout(() => {
      if (suppressClickRef.current === key) suppressClickRef.current = null;
    }, 0);
  }

  function consumeSuppressedClick(key: string) {
    if (suppressClickRef.current !== key) return false;
    suppressClickRef.current = null;
    return true;
  }

  // While dragging, a pointer near the top or bottom edge of the note list or
  // the folder rail scrolls it, also when the pointer holds still.
  function trackAutoScroll(clientX: number, clientY: number) {
    const current = autoScrollRef.current;
    if (current) {
      current.x = clientX;
      current.y = clientY;
      return;
    }
    const state = { frame: 0, x: clientX, y: clientY };
    const step = () => {
      for (const element of [notesListRef.current, railListRef.current]) {
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        if (state.x < rect.left || state.x > rect.right) continue;
        const edge = 32;
        if (state.y < rect.top + edge && state.y > rect.top - edge) {
          element.scrollTop -= Math.ceil((rect.top + edge - state.y) / 5);
        } else if (state.y > rect.bottom - edge && state.y < rect.bottom + edge) {
          element.scrollTop += Math.ceil((state.y - rect.bottom + edge) / 5);
        }
      }
      state.frame = window.requestAnimationFrame(step);
    };
    state.frame = window.requestAnimationFrame(step);
    autoScrollRef.current = state;
  }

  function stopAutoScroll() {
    if (autoScrollRef.current) window.cancelAnimationFrame(autoScrollRef.current.frame);
    autoScrollRef.current = null;
  }

  useEffect(() => stopAutoScroll, []);

  // Note -> folder drag. Pointer events are used because the native window
  // owns HTML drag-and-drop for file drops.
  function resetNoteDrag() {
    stopAutoScroll();
    setDragGhost(null);
    pointerDragRef.current = null;
    dragTargetFolderRef.current = null;
    setDragTargetFolder(null);
    setDraggingNoteId(null);
  }

  function updateNoteDrag(clientX: number, clientY: number) {
    const drag = pointerDragRef.current;
    if (!drag) return;
    if (!drag.started && Math.hypot(clientX - drag.startX, clientY - drag.startY) >= 5) {
      drag.started = true;
      setDraggingNoteId(drag.noteId);
    }
    if (!drag.started) return;
    trackAutoScroll(clientX, clientY);
    const dragged = noteIndex.get(drag.noteId);
    setDragGhost({ title: dragged?.title || messages.untitledNoteLabel, x: clientX, y: clientY });

    const target = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-folder-drop]")
      ?.dataset.folderDrop;
    const draggedNote = noteIndex.get(drag.noteId);
    const nextTarget = target && target !== draggedNote?.folderPath ? target : null;
    dragTargetFolderRef.current = nextTarget;
    setDragTargetFolder(nextTarget);
  }

  function finishNoteDrag(noteId: string) {
    const drag = pointerDragRef.current;
    if (!drag?.started) {
      resetNoteDrag();
      return;
    }
    suppressNextClick(noteId);
    const target = dragTargetFolderRef.current;
    resetNoteDrag();
    if (!target) return;
    if (target === TRASH_FOLDER) {
      onTrashNote(noteId);
    } else {
      onMoveNoteToFolder(noteId, target);
    }
  }

  // Folder reordering among siblings keeps a stable, user-defined path.
  function updateFolderDrag(clientX: number, clientY: number) {
    const drag = folderPointerRef.current;
    if (!drag) return;
    if (!drag.started && Math.abs(clientY - drag.startY) >= 4) {
      drag.started = true;
      setTooltip(null);
    }
    if (!drag.started) return;
    trackAutoScroll(clientX, clientY);

    const row = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-folder-key]");
    const targetKey = row?.dataset.folderKey;
    if (row && targetKey && targetKey !== drag.key) {
      const rect = row.getBoundingClientRect();
      drag.targetKey = targetKey;
      drag.position = clientY < rect.top + rect.height / 2 ? "before" : "after";
    } else {
      drag.targetKey = null;
    }
    setFolderDrag({ key: drag.key, targetKey: drag.targetKey, position: drag.position });
  }

  function finishFolderDrag() {
    stopAutoScroll();
    const drag = folderPointerRef.current;
    folderPointerRef.current = null;
    setFolderDrag(null);
    if (!drag?.started) return;
    suppressNextClick(`folder:${drag.key}`);
    if (drag.targetKey) {
      onReorderFolders(moveFolder(folders, drag.key, drag.targetKey, drag.position));
    }
  }

  function openFolderMenu(event: ReactMouseEvent, folderPath: string) {
    event.preventDefault();
    setNoteContextMenu(null);
    const manageable = folderPath !== INBOX_FOLDER;
    const nextPosition = positionContextMenu(event.clientX, event.clientY, 190, manageable ? 118 : 46);
    setFolderContextMenu({ folderPath, x: nextPosition.x, y: nextPosition.y });
  }

  function showTooltip(event: ReactMouseEvent<HTMLElement>, label: string) {
    if (folderPointerRef.current?.started || pointerDragRef.current?.started) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setTooltip({ label, x: rect.right + 8, y: rect.top + rect.height / 2 });
  }

  function focusFolderTile(key: string) {
    window.requestAnimationFrame(() =>
      railListRef.current?.querySelector<HTMLElement>(`[data-folder-key="${CSS.escape(key)}"]`)?.focus(),
    );
  }

  /** Up/Down moves focus between tiles; Alt+Up/Down moves the tile itself. */
  function handleFolderKeyDown(event: ReactKeyboardEvent<HTMLElement>, key: string) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const index = folders.indexOf(key);
    const neighbor = folders[event.key === "ArrowUp" ? index - 1 : index + 1];
    if (!neighbor) return;
    if (event.altKey) {
      onReorderFolders(moveFolder(folders, key, neighbor, event.key === "ArrowUp" ? "before" : "after"));
      focusFolderTile(key);
    } else {
      focusFolderTile(neighbor);
    }
  }

  function handleNoteListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const focusedId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-note-id]")?.dataset
      .noteId;
    const index = notes.findIndex((note) => note.id === (focusedId ?? selectedNoteId));
    const next = notes[event.key === "ArrowUp" ? Math.max(index - 1, 0) : index + 1];
    event.preventDefault();
    if (!next || next.id === focusedId) return;
    onSelectNote(next);
    notesListRef.current?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(next.id)}"]`)?.focus();
  }

  function renderFolderTile(key: string) {
    const indicator =
      folderDrag?.targetKey === key
        ? folderDrag.position === "before"
          ? "is-insert-before"
          : "is-insert-after"
        : "";
    const label = folderDisplayName(messages, key);
    const tileLabel = folderTileLabel(label);
    return (
      <button
        key={key}
        type="button"
        className={`folder-tile is-${tileLabel.size} ${key === currentFolder ? "is-current" : ""} ${dragTargetFolder === key ? "is-drop-target" : ""} ${
          folderDrag?.key === key ? "is-dragging" : ""
        } ${indicator}`}
        data-folder-key={key}
        data-folder-drop={key}
        aria-label={label}
        aria-current={key === currentFolder ? "true" : undefined}
        onMouseEnter={(event) => showTooltip(event, label)}
        onMouseLeave={() => setTooltip(null)}
        onClick={() => {
          if (consumeSuppressedClick(`folder:${key}`)) return;
          onSelectFolder(key);
        }}
        onContextMenu={(event) => {
          setTooltip(null);
          openFolderMenu(event, key);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          folderPointerRef.current = {
            key,
            pointerId: event.pointerId,
            startY: event.clientY,
            started: false,
            targetKey: null,
            position: "before",
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (folderPointerRef.current?.pointerId !== event.pointerId) return;
          updateFolderDrag(event.clientX, event.clientY);
        }}
        onPointerUp={(event) => {
          if (folderPointerRef.current?.pointerId !== event.pointerId) return;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
          finishFolderDrag();
        }}
        onPointerCancel={() => {
          stopAutoScroll();
          folderPointerRef.current = null;
          setFolderDrag(null);
        }}
        onKeyDown={(event) => handleFolderKeyDown(event, key)}
      >
        {key !== currentFolder && matchedFolders.includes(key) ? (
          <span className="folder-tile-dot" aria-hidden="true" />
        ) : null}
        <span className="folder-tile-label">
          {tileLabel.lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      </button>
    );
  }

  const currentLabel = folderDisplayName(messages, currentFolder);

  return (
    <div className="notes-sidebar">
      <nav className="folder-rail" aria-label={messages.foldersLabel}>
        <div ref={railListRef} className="folder-rail-list" title={messages.reorderFolderHint}>
          {folders.map(renderFolderTile)}
        </div>

        <button
          type="button"
          className="folder-tile is-tool"
          aria-label={messages.createFolderButton}
          onMouseEnter={(event) => showTooltip(event, messages.createFolderButton)}
          onMouseLeave={() => setTooltip(null)}
          onClick={() => setFolderModal({ mode: "create", value: "" })}
        >
          <FolderPlus size={16} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className={`folder-tile is-tool ${dragTargetFolder === TRASH_FOLDER ? "is-drop-target" : ""}`}
          data-folder-drop={TRASH_FOLDER}
          aria-label={messages.trashLabel}
          onMouseEnter={(event) => showTooltip(event, messages.trashLabel)}
          onMouseLeave={() => setTooltip(null)}
          onClick={onOpenTrash}
        >
          <Trash2 size={16} strokeWidth={1.8} />
        </button>
      </nav>

      <div className="note-column">
        <header className="note-column-header">
          <div
            className="note-column-title"
            onContextMenu={(event) => openFolderMenu(event, currentFolder)}
            title={currentLabel}
          >
            <span className="is-leaf">{currentLabel}</span>
          </div>
          {saveStatus && saveState === "failed" ? (
            <button type="button" className="note-column-status is-failed" onClick={onRetrySave}>
              {saveStatus}
            </button>
          ) : saveStatus ? (
            <span className={`note-column-status is-${saveState}`}>{saveStatus}</span>
          ) : null}
        </header>

        <button
          type="button"
          className="sidebar-action-button is-primary"
          onClick={onCreateNote}
          title={`${messages.createButton} (Ctrl N)`}
        >
          <PenLine size={17} strokeWidth={1.8} />
          <span>{messages.createButton}</span>
        </button>

        <label className="list-toolbar sidebar-search-section">
          <Search size={14} strokeWidth={2} />
          <input
            ref={searchInputRef}
            type="search"
            value={searchText}
            placeholder={messages.searchPlaceholder}
            onChange={(event) => onSearchTextChange(event.target.value)}
          />
          <kbd>Ctrl K</kbd>
        </label>

        <div ref={notesListRef} className="notes-list" onKeyDown={handleNoteListKeyDown}>
          {booting ? <p className="empty-state">{messages.bootingLabel}</p> : null}

          {notes.map((note) => (
            <button
              key={note.id}
              type="button"
              data-note-id={note.id}
              className={`note-row ${selectedNoteId === note.id ? "is-selected" : ""} ${
                draggingNoteId === note.id ? "is-dragging" : ""
              }`}
              onClick={() => {
                if (consumeSuppressedClick(note.id)) return;
                onSelectNote(note);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setFolderContextMenu(null);
                onSelectNote(note);
                const nextPosition = positionContextMenu(event.clientX, event.clientY, 180, 118);
                setNoteContextMenu({ note, x: nextPosition.x, y: nextPosition.y });
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                pointerDragRef.current = {
                  noteId: note.id,
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startY: event.clientY,
                  started: false,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (pointerDragRef.current?.pointerId !== event.pointerId) return;
                updateNoteDrag(event.clientX, event.clientY);
                if (pointerDragRef.current?.started) event.preventDefault();
              }}
              onPointerUp={(event) => {
                if (pointerDragRef.current?.pointerId !== event.pointerId) return;
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
                finishNoteDrag(note.id);
              }}
              onPointerCancel={(event) => {
                if (pointerDragRef.current?.pointerId === event.pointerId) resetNoteDrag();
              }}
            >
              <div className="note-row-header">
                <strong className={note.title ? "" : "is-untitled"}>{note.title || messages.untitledNoteLabel}</strong>
                {showTime ? <span>{formatTimestamp(note.updatedAt)}</span> : null}
              </div>
            </button>
          ))}

          {!booting && !notes.length ? (
            <p className="empty-state">
              {searchText.trim() ? messages.emptySearchLabel : messages.emptyFolderLabel}
            </p>
          ) : null}
        </div>
      </div>

      {dragGhost ? (
        <div className="note-drag-ghost" style={{ left: `${dragGhost.x + 14}px`, top: `${dragGhost.y + 10}px` }}>
          {dragGhost.title}
        </div>
      ) : null}

      {tooltip ? (
        <div className="folder-tooltip" style={{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }}>
          {tooltip.label}
        </div>
      ) : null}

      {folderModal ? (
        <div className="inline-modal-backdrop" onClick={() => setFolderModal(null)}>
          <div className="inline-modal" onClick={(event) => event.stopPropagation()}>
            <div className="inline-modal-header">
              <h3>{folderModal.mode === "create" ? messages.createFolderTitle : messages.renameFolderTitle}</h3>
            </div>

            <label className="settings-field">
              <span>{messages.folderNameLabel}</span>
              <input
                autoFocus
                type="text"
                value={folderModal.value}
                onChange={(event) =>
                  setFolderModal((current) => (current ? { ...current, value: event.target.value } : current))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") submitFolderModal();
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setFolderModal(null);
                  }
                }}
              />
            </label>

            <div className="inline-modal-actions">
              <button type="button" className="soft-button" onClick={() => setFolderModal(null)}>
                {messages.cancelButton}
              </button>
              <button type="button" className="soft-button" onClick={submitFolderModal}>
                {messages.confirmButton}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {folderContextMenu ? (
        <div
          ref={folderContextMenuRef}
          className="note-context-menu"
          style={{ left: `${folderContextMenu.x}px`, top: `${folderContextMenu.y}px` }}
        >
          <button
            type="button"
            className="note-context-menu-item"
            onClick={() => {
              onRevealFolder(folderContextMenu.folderPath);
              setFolderContextMenu(null);
            }}
          >
            <FolderOpen size={15} strokeWidth={1.8} />
            {messages.openFolderButton}
          </button>
          {folderContextMenu.folderPath !== INBOX_FOLDER ? (
            <>
              <button
                type="button"
                className="note-context-menu-item"
                onClick={() => {
                  setFolderModal({
                    mode: "rename",
                    folderPath: folderContextMenu.folderPath,
                    value: folderContextMenu.folderPath,
                  });
                  setFolderContextMenu(null);
                }}
              >
                <Pencil size={15} strokeWidth={1.8} />
                {messages.renameFolderButton}
              </button>
              <button
                type="button"
                className="note-context-menu-item is-danger"
                onClick={() => {
                  onDeleteFolder(folderContextMenu.folderPath);
                  setFolderContextMenu(null);
                }}
              >
                <Trash2 size={15} strokeWidth={1.8} />
                {messages.deleteFolderButton}
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {noteContextMenu ? (
        <div
          ref={noteContextMenuRef}
          className="note-context-menu"
          style={{ left: `${noteContextMenu.x}px`, top: `${noteContextMenu.y}px` }}
        >
          <button
            type="button"
            className="note-context-menu-item"
            onClick={() => {
              onRefreshNote(noteContextMenu.note.id);
              setNoteContextMenu(null);
            }}
          >
            {messages.refreshButton}
          </button>
          <button
            type="button"
            className="note-context-menu-item"
            onClick={() => {
              onRevealNote(noteContextMenu.note);
              setNoteContextMenu(null);
            }}
          >
            {messages.revealNoteButton}
          </button>
          <button
            type="button"
            className="note-context-menu-item is-danger"
            onClick={() => {
              onDeleteNote(noteContextMenu.note);
              setNoteContextMenu(null);
            }}
          >
            {messages.deleteButton}
          </button>
        </div>
      ) : null}
    </div>
  );
}
