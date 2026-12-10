import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { LocaleMessages } from "../i18n";
import type {
  AsmrBootstrapPayload,
  AsmrDictionaries,
  AsmrFileItem,
  AsmrFolderPayload,
  AsmrImportPreview,
  AsmrImportResult,
  AsmrWork,
  PlayerQueueRequest,
} from "../types";
import { useEmbeddedGuard } from "../useEmbeddedGuard";
import { AsmrDetailView } from "./asmr/AsmrDetailView";
import { AsmrMetadataModal } from "./asmr/AsmrMetadataModal";
import {
  type AsmrFilter,
  type AsmrSection,
  type FilterEntry,
  type MetadataDraft,
  type StructuredMetadataMode,
  dictionaryKind,
  fillTemplate,
  formatBytes,
  mergeDictionaryValues,
  workCoverHue,
} from "./asmr/helpers";

/** Focus/visibility refreshes reconcile the whole library with disk; keep them rare. */
const ASMR_REFRESH_INTERVAL_MS = 60_000;

export function AsmrWorkspace({ messages }: { messages: LocaleMessages }) {
  const sectionNames: Record<AsmrSection, string> = {
    library: messages.asmrSectionLibrary,
    circles: messages.asmrSectionCircles,
    tags: messages.asmrSectionTags,
    voices: messages.asmrSectionVoices,
  };
  const sectionNouns: Record<Exclude<AsmrSection, "library">, string> = {
    circles: messages.asmrCircleNoun,
    tags: messages.asmrTagNoun,
    voices: messages.asmrVoiceNoun,
  };
  const filterLabel = (section: Exclude<AsmrSection, "library">, value: string) =>
    fillTemplate(messages.asmrFilterLabel, { label: sectionNames[section], value });

  const [view, setView] = useState<"library" | "detail">("library");
  const [activeSection, setActiveSection] = useState<AsmrSection>("library");
  const [activeFilter, setActiveFilter] = useState<AsmrFilter | null>(null);
  const [works, setWorks] = useState<AsmrWork[]>([]);
  const [libraryPath, setLibraryPath] = useState("");
  const [dictionaries, setDictionaries] = useState<AsmrDictionaries>({
    tags: [],
    voiceActors: [],
    circles: [],
  });
  const [selectedWorkId, setSelectedWorkId] = useState("");
  const [folderPath, setFolderPath] = useState("");
  const [folderItems, setFolderItems] = useState<AsmrFileItem[]>([]);
  const [selectedCoverPath, setSelectedCoverPath] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);
  const [searchText, setSearchText] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [metadataDraft, setMetadataDraft] = useState<MetadataDraft | null>(null);
  const [structuredMetadataMode, setStructuredMetadataMode] = useState<StructuredMetadataMode>("skip");
  useEmbeddedGuard(busy ? messages.asmrImportGuard : metadataDraft ? messages.asmrMetadataGuard : null);

  const selectedWork = works.find((work) => work.rjId === selectedWorkId) ?? works[0] ?? null;
  const audioItems = folderItems.filter((item) => item.kind === "audio");

  const sectionLabel = sectionNames[activeSection];
  const sectionNoun = activeSection === "library" ? "" : sectionNouns[activeSection];
  const activeFilterLabel = activeFilter ? filterLabel(activeFilter.kind, activeFilter.value) : "";

  const baseWorks = useMemo(() => {
    if (!activeFilter) return works;
    return works.filter((work) => {
      if (activeFilter.kind === "circles") return (work.circle || messages.asmrUnspecified) === activeFilter.value;
      if (activeFilter.kind === "tags") return work.tags.includes(activeFilter.value);
      return work.voiceActors.includes(activeFilter.value);
    });
  }, [activeFilter, works]);

  const filterEntries = useMemo<FilterEntry[]>(() => {
    if (activeSection === "library") return [];
    const counts = new Map<string, number>();
    const dictionaryValues =
      activeSection === "circles"
        ? dictionaries.circles
        : activeSection === "tags"
          ? dictionaries.tags
          : dictionaries.voiceActors;
    for (const value of dictionaryValues) {
      const normalized = value.trim();
      if (normalized) counts.set(normalized, 0);
    }
    for (const work of works) {
      const values =
        activeSection === "circles"
          ? [work.circle || messages.asmrUnspecified]
          : activeSection === "tags"
            ? work.tags
            : work.voiceActors;
      for (const value of values) {
        const normalized = value.trim();
        if (!normalized) continue;
        counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
      }
    }
    const query = searchText.trim().toLowerCase();
    return Array.from(counts.entries())
      .map(([value, count]) => ({ value, count }))
      .filter((entry) => !query || entry.value.toLowerCase().includes(query))
      .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value));
  }, [activeSection, dictionaries, searchText, works]);

  const showingFilterList = activeSection !== "library" && !activeFilter;

  const filteredWorks = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    if (!query) return baseWorks;
    return baseWorks.filter((work) => {
      const haystacks = [work.rjId, work.title, work.circle, ...work.tags, ...work.voiceActors];
      return haystacks.some((value) => value.toLowerCase().includes(query));
    });
  }, [baseWorks, searchText]);

  const pagedEntryCount = showingFilterList ? filterEntries.length : filteredWorks.length;
  const pageCount = Math.max(1, Math.ceil(pagedEntryCount / pageSize));
  const visibleWorks = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredWorks.slice(start, start + pageSize);
  }, [filteredWorks, page, pageSize]);
  const visibleFilterEntries = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filterEntries.slice(start, start + pageSize);
  }, [filterEntries, page, pageSize]);

  const bootstrapAsmr = useCallback(async () => {
    setErrorMessage("");
    try {
      const payload = await invoke<AsmrBootstrapPayload>("bootstrap_asmr");
      setWorks(payload.works);
      setDictionaries(payload.dictionaries);
      setLibraryPath(payload.libraryPath);
      setSelectedWorkId((current) => {
        if (current && payload.works.some((work) => work.rjId === current)) return current;
        if (current) {
          setView("library");
          setFolderPath("");
          setFolderItems([]);
          setSelectedCoverPath("");
        }
        return payload.works[0]?.rjId ?? "";
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  async function openInExplorer(path: string) {
    try {
      await openPath(path);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadFolder(workId: string, nextFolderPath: string) {
    setErrorMessage("");
    try {
      const payload = await invoke<AsmrFolderPayload>("list_asmr_folder", {
        input: { rjId: workId, folderPath: nextFolderPath },
      });
      setFolderPath(payload.folderPath);
      setFolderItems(payload.items);
      setSelectedCoverPath("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setFolderPath(nextFolderPath);
      setFolderItems([]);
    }
  }

  async function importWork(mode: "copy" | "move") {
    setBusy(true);
    setErrorMessage("");
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== "string") return;
      const preview = await invoke<AsmrImportPreview>("preview_asmr_import", {
        input: { sourcePath: selected },
      });
      const actionLabel = mode === "move" ? messages.asmrMoveImport : messages.asmrCopyImport;
      const moveNotice = mode === "move" ? `\n\n${messages.asmrMoveNotice}` : "";
      const stats = fillTemplate(messages.asmrImportStats, {
        files: preview.fileCount,
        folders: preview.folderCount,
        audio: preview.audioCount,
        subtitles: preview.subtitleCount,
        linked: preview.associatedSubtitleCount,
        images: preview.imageCount,
        other: preview.otherCount,
        size: formatBytes(preview.totalSize),
      });
      const question = fillTemplate(
        preview.alreadyExists ? messages.asmrConfirmOverwrite : messages.asmrConfirmImport,
        { rjId: preview.rjId, action: actionLabel },
      );
      const overwrite = window.confirm(`${question}\n\n${stats}${moveNotice}`);
      if (!overwrite) return;
      const result = await invoke<AsmrImportResult>("import_asmr_work", {
        input: {
          sourcePath: selected,
          rjId: preview.rjId,
          overwrite: preview.alreadyExists,
          mode,
        },
      });
      await bootstrapAsmr();
      openWork(result.work.rjId, result.work.lastOpenedFolder ?? "");
      if (result.warning) setErrorMessage(messages.asmrImportWarning.replace("{detail}", result.warning));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function setCover(work: AsmrWork, relativePath: string) {
    if (!relativePath) return;
    setBusy(true);
    setErrorMessage("");
    try {
      const updated = await invoke<AsmrWork>("set_asmr_cover", {
        input: { rjId: work.rjId, relativePath },
      });
      setWorks((current) => current.map((item) => (item.rjId === updated.rjId ? updated : item)));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function openWork(workId: string, preferredFolderPath?: string) {
    const work = works.find((item) => item.rjId === workId);
    setSelectedWorkId(workId);
    setView("detail");
    void loadFolder(workId, preferredFolderPath ?? work?.lastOpenedFolder ?? "");
  }

  function selectSection(section: AsmrSection) {
    setActiveSection(section);
    setActiveFilter(null);
    setSearchText("");
    setPage(1);
    setView("library");
  }

  function selectFilter(kind: Exclude<AsmrSection, "library">, value: string) {
    setActiveFilter({ kind, value });
    setSearchText("");
    setPage(1);
  }

  function applyAsmrPayload(payload: AsmrBootstrapPayload) {
    setWorks(payload.works);
    setDictionaries(payload.dictionaries);
  }

  async function upsertDictionaryValue(section: Exclude<AsmrSection, "library">, oldValue?: string) {
    const label = sectionNouns[section];
    const nextValue = window.prompt(
      (oldValue ? messages.asmrRenamePrompt : messages.asmrCreatePrompt).replace("{label}", label),
      oldValue ?? "",
    );
    if (nextValue === null) return;
    const value = nextValue.trim();
    if (!value) return;
    setErrorMessage("");
    try {
      const payload = await invoke<AsmrBootstrapPayload>("upsert_asmr_dictionary", {
        input: {
          kind: dictionaryKind(section),
          oldValue: oldValue ?? null,
          value,
        },
      });
      applyAsmrPayload(payload);
      if (activeFilter?.kind === section && oldValue && activeFilter.value === oldValue) {
        setActiveFilter({ kind: section, value });
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function deleteDictionaryValue(section: Exclude<AsmrSection, "library">, value: string) {
    if (!window.confirm(fillTemplate(messages.asmrDeleteConfirm, { label: sectionNouns[section], value }))) return;
    setErrorMessage("");
    try {
      const payload = await invoke<AsmrBootstrapPayload>("delete_asmr_dictionary", {
        input: { kind: dictionaryKind(section), value },
      });
      applyAsmrPayload(payload);
      if (activeFilter?.kind === section && activeFilter.value === value) {
        setActiveFilter(null);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  function startMetadataEdit(work: AsmrWork) {
    setMetadataDraft({
      title: work.title,
      circle: work.circle,
      tags: work.tags,
      voiceActors: work.voiceActors,
      note: work.note,
    });
  }

  async function saveMetadata() {
    if (!selectedWork || !metadataDraft) return;
    setErrorMessage("");
    try {
      const updated = await invoke<AsmrWork>("update_asmr_work", {
        input: {
          rjId: selectedWork.rjId,
          title: metadataDraft.title,
          circle: metadataDraft.circle,
          voiceActors: metadataDraft.voiceActors,
          tags: metadataDraft.tags,
          status: selectedWork.status,
          favorite: selectedWork.favorite,
          rating: selectedWork.rating,
          note: metadataDraft.note,
        },
      });
      setWorks((current) => current.map((work) => (work.rjId === updated.rjId ? updated : work)));
      setMetadataDraft(null);
      void bootstrapAsmr();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function playItem(item: AsmrFileItem) {
    if (!selectedWork || item.kind !== "audio") return;
    setErrorMessage("");
    const startIndex = audioItems.findIndex((audioItem) => audioItem.relativePath === item.relativePath);
    if (startIndex < 0) return;
    const resumeMs =
      selectedWork.lastPlayedAudioPath === item.relativePath && selectedWork.lastPositionMs > 0
        ? selectedWork.lastPositionMs
        : 0;
    const request: PlayerQueueRequest = {
      source: "dl_asmr",
      startIndex,
      startPositionMs: resumeMs || undefined,
      tracks: audioItems.map((audioItem) => ({
        id: `${selectedWork.rjId}:${audioItem.relativePath}`,
        title: audioItem.name,
        workId: selectedWork.rjId,
        workTitle: selectedWork.title,
        absolutePath: audioItem.absolutePath,
        relativePath: audioItem.relativePath,
        subtitlePath: audioItem.subtitlePath,
      })),
    };
    try {
      const updated = await invoke<AsmrWork>("update_asmr_playback", {
        input: {
          rjId: selectedWork.rjId,
          audioPath: item.relativePath,
          positionMs: resumeMs,
        },
      });
      setWorks((current) => current.map((work) => (work.rjId === updated.rjId ? updated : work)));
      // Queue handoff may immediately destroy this embedded page.
      await invoke("request_main_playback", { request });
    } catch (error) {
      setErrorMessage(messages.asmrHandoffFailed.replace("{error}", error instanceof Error ? error.message : String(error)));
    }
  }

  useEffect(() => {
    // Bootstrap reconciles the whole library with disk, so focus-driven refreshes are throttled.
    let lastRefresh = Date.now();
    void bootstrapAsmr();
    const refreshFromDisk = () => {
      if (Date.now() - lastRefresh < ASMR_REFRESH_INTERVAL_MS) return;
      lastRefresh = Date.now();
      void bootstrapAsmr();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshFromDisk();
    };
    window.addEventListener("focus", refreshFromDisk);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("focus", refreshFromDisk);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [bootstrapAsmr]);

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);

  return (
    <div className="module-body asmr-module-body">
      <aside className="asmr-sidebar library-sidebar">
        <div className="side-h">
          <div className="side-t1">DL_ASMR</div>
          <div className="side-t2">{messages.asmrLibraryTagline}</div>
        </div>

        <button type="button" className={`nav-item ${activeSection === "library" ? "active" : ""}`} onClick={() => selectSection("library")}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="18" y2="20" /><line x1="6" y1="4" x2="6" y2="20" /><line x1="12" y1="10" x2="12" y2="20" /></svg>
          {messages.asmrSectionLibrary}
        </button>
        <button type="button" className={`nav-item ${activeSection === "circles" ? "active" : ""}`} onClick={() => selectSection("circles")}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 21h18" /><path d="M5 21V7l7-4 7 4v14" /><path d="M9 21v-4h6v4" /></svg>
          {messages.asmrSectionCircles}
        </button>
        <button type="button" className={`nav-item ${activeSection === "tags" ? "active" : ""}`} onClick={() => selectSection("tags")}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" /><circle cx="7.5" cy="7.5" r="0.8" fill="currentColor" /></svg>
          {messages.asmrSectionTags}
        </button>
        <button type="button" className={`nav-item ${activeSection === "voices" ? "active" : ""}`} onClick={() => selectSection("voices")}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a3 3 0 0 1 3 3v4a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z" /><path d="M19 10v1a7 7 0 0 1-14 0v-1" /><path d="M12 18v3" /></svg>
          {messages.asmrSectionVoices}
        </button>

        <div className="side-foot">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void importWork("copy")}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
            {busy ? messages.asmrImporting : messages.asmrCopyImport}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void importWork("move")} title={messages.asmrMoveImportHint}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>
            {busy ? messages.asmrImporting : messages.asmrMoveImport}
          </button>
        </div>
      </aside>

      <main className="asmr-main library-content">
        <div className="asmr-content-view">
          {view === "library" ? (
            <section className="asmr-library-panel">
              <div className="toolbar">
                <div className="tb-title">
                  {sectionLabel}
                  <span>{activeFilterLabel || messages.asmrRjWorks}</span>
                </div>
                <label className="search">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
                  <input
                    type="search"
                    placeholder={showingFilterList ? messages.asmrSearchValue.replace("{label}", sectionNoun) : messages.asmrSearchWorks}
                    value={searchText}
                    onChange={(event) => {
                      setSearchText(event.target.value);
                      setPage(1);
                    }}
                  />
                </label>
                <label className="perpage">
                  {messages.asmrPerPage}
                  <select
                    className="select"
                    value={pageSize}
                    onChange={(event) => {
                      setPageSize(Number(event.target.value));
                      setPage(1);
                    }}
                  >
                    <option value={8}>8</option>
                    <option value={12}>12</option>
                    <option value={20}>20</option>
                  </select>
                </label>
                <div className="spacer" />
                <div className="tb-btns">
                  <button type="button" className="btn ghost" disabled={!libraryPath} onClick={() => void openInExplorer(libraryPath)}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                    {messages.asmrOpenLibraryFolder}
                  </button>
                  <button type="button" className="btn ghost" disabled={busy} onClick={() => void bootstrapAsmr()}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3.5-7" /><polyline points="21 3 21 9 15 9" /></svg>
                    {messages.refreshButton}
                  </button>
                  {activeFilter ? (
                    <button type="button" className="btn ghost" onClick={() => setActiveFilter(null)}>
                      {messages.asmrBackTo.replace("{label}", sectionLabel)}
                    </button>
                  ) : null}
                  {showingFilterList ? (
                    <button type="button" className="btn primary" onClick={() => void upsertDictionaryValue(activeSection as Exclude<AsmrSection, "library">)}>
                      {messages.asmrCreatePrompt.replace("{label}", sectionNoun)}
                    </button>
                  ) : null}
                </div>
              </div>

              {errorMessage ? <div className="error-banner">{errorMessage}</div> : null}

              <div className="grid-wrap nice-scroll">
                {showingFilterList ? (
                  visibleFilterEntries.length ? (
                    <div className="meta-list">
                      {visibleFilterEntries.map((entry) => (
                        <div
                          key={entry.value}
                          className="meta-row"
                          onClick={() => selectFilter(activeSection as Exclude<AsmrSection, "library">, entry.value)}
                        >
                          <span className="meta-name">{entry.value}</span>
                          <span className="meta-count">{entry.count}</span>
                          <span className="meta-actions">
                            <button
                              type="button"
                              className="btn ghost"
                              onClick={(event) => {
                                event.stopPropagation();
                                void upsertDictionaryValue(activeSection as Exclude<AsmrSection, "library">, entry.value);
                              }}
                            >
                              {messages.asmrRename}
                            </button>
                            <button
                              type="button"
                              className="btn danger-ghost"
                              onClick={(event) => {
                                event.stopPropagation();
                                void deleteDictionaryValue(activeSection as Exclude<AsmrSection, "library">, entry.value);
                              }}
                            >
                              {messages.deleteButton}
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid-empty">{messages.asmrNoMatches}</div>
                  )
                ) : visibleWorks.length ? (
                  <div className="work-grid">
                    {visibleWorks.map((work) => (
                      <button
                        key={work.rjId}
                        type="button"
                        className={`work-card ${work.rjId === selectedWorkId ? "selected" : ""}`}
                        onClick={() => openWork(work.rjId)}
                      >
                        <span className="w-cover" style={{ ["--h" as string]: workCoverHue(work.rjId) }}>
                          {work.coverPath ? <img src={convertFileSrc(work.coverPath)} alt="" /> : null}
                          <span className="w-rj">{work.rjId}</span>
                        </span>
                        <span className="w-info">
                          <span className="w-title">{work.title || work.rjId}</span>
                          <span className="w-circle">{work.circle || messages.asmrNoCircle}</span>
                          <span className="w-loc">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                            {messages.asmrLocalFiles}
                          </span>
                          <span className="w-tags">
                            {work.tags.slice(0, 4).map((tag) => (
                              <span key={tag} className="w-tag">{tag}</span>
                            ))}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="grid-empty">{messages.asmrNoMatches}</div>
                )}
              </div>

              <div className="pager">
                <button type="button" className="pg-btn" disabled={page === 1} onClick={() => setPage((current) => current - 1)}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
                  {messages.previousPage}
                </button>
                <span className="pg-info">{page} / {pageCount}</span>
                <button type="button" className="pg-btn" disabled={page === pageCount} onClick={() => setPage((current) => current + 1)}>
                  {messages.nextPage}
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
                </button>
              </div>
            </section>
          ) : (
            <AsmrDetailView
              messages={messages}
              work={selectedWork}
              folderPath={folderPath}
              folderItems={folderItems}
              selectedCoverPath={selectedCoverPath}
              busy={busy}
              errorMessage={errorMessage}
              onBack={() => setView("library")}
              onOpenExplorer={(path) => void openInExplorer(path)}
              onEditMetadata={startMetadataEdit}
              onLoadFolder={(rjId, path) => void loadFolder(rjId, path)}
              onSelectCoverPath={setSelectedCoverPath}
              onSetCover={(work, path) => void setCover(work, path)}
              onPlayItem={(file) => void playItem(file)}
            />
          )}
        </div>

        {metadataDraft && selectedWork ? (
          <AsmrMetadataModal
            messages={messages}
            draft={metadataDraft}
            dictionaries={dictionaries}
            structuredMode={structuredMetadataMode}
            onStructuredModeChange={setStructuredMetadataMode}
            onDraftChange={setMetadataDraft}
            onMergeDictionaries={(created) =>
              setDictionaries((current) => ({
                circles: mergeDictionaryValues(current.circles, created.circles),
                tags: mergeDictionaryValues(current.tags, created.tags),
                voiceActors: mergeDictionaryValues(current.voiceActors, created.voiceActors),
              }))
            }
            formatFilterLabel={filterLabel}
            onCancel={() => setMetadataDraft(null)}
            onSave={() => void saveMetadata()}
          />
        ) : null}
      </main>
    </div>
  );
}
