import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  FolderInput,
  FolderOpen,
  Images,
  RefreshCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LocaleMessages } from "../i18n";
import { useEmbeddedGuard } from "../useEmbeddedGuard";
import { errorMessageFrom } from "../utils";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog";
import { ALL_GALLERY_FOLDER, GalleryFolderRail } from "./gallery/GalleryFolderRail";
import { folderDisplayName, INBOX_FOLDER, orderFolders } from "./notes/noteFolders";

type GalleryItem = {
  relativePath: string;
  fileName: string;
  originalPath: string;
  thumbnailId: string;
  width: number;
  height: number;
};

type GalleryPage = {
  galleryPath: string;
  folderPath: string;
  currentFolder: string;
  folders: string[];
  items: GalleryItem[];
  totalItems: number;
  page: number;
  totalPages: number;
  columnCount: number;
  columnWidth: number;
};

type ImportResult = {
  imported: number;
  skipped: number;
  importedFolder: string | null;
};

type LayoutMetrics = {
  width: number;
  height: number;
  targetWidth: number;
};

const SHELL_THUMBNAIL_ORIGIN = "http://myvault-thumbnail.localhost";
const SIZE_STORAGE_KEY = "myvault-gallery-thumbnail-size";
const FOLDER_STORAGE_KEY = "myvault-gallery-current-folder";
const FOLDER_ORDER_STORAGE_KEY = "myvault-gallery-folder-order";
const SIZE_MIN = 128;
const SIZE_MAX = 288;
const SIZE_STEP = 32;
const DEFAULT_SIZE = 192;
const MASONRY_GAP = 16;
const CARD_TEXT_HEIGHT = 40;
const IMAGE_FILTERS = [
  {
    name: "Images",
    extensions: ["jpg", "jpeg", "png", "gif", "webp", "bmp"],
  },
];

function selectedPaths(selection: string | string[] | null) {
  if (!selection) return [];
  return Array.isArray(selection) ? selection : [selection];
}

function storedThumbnailSize() {
  const value = Number.parseInt(localStorage.getItem(SIZE_STORAGE_KEY) ?? "", 10);
  if (!Number.isFinite(value)) return DEFAULT_SIZE;
  return Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(value / SIZE_STEP) * SIZE_STEP));
}

function storedCurrentFolder() {
  return localStorage.getItem(FOLDER_STORAGE_KEY) ?? ALL_GALLERY_FOLDER;
}

function storedFolderOrder(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(FOLDER_ORDER_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function itemFolderName(relativePath: string) {
  const slash = relativePath.indexOf("/");
  if (slash < 0) return INBOX_FOLDER;
  const first = relativePath.slice(0, slash);
  return first === "_Inbox" ? INBOX_FOLDER : first;
}

function shellThumbnailEdge(displayWidth: number) {
  const desired = displayWidth * Math.max(1, window.devicePixelRatio || 1);
  return [96, 128, 160, 192, 224, 256].find((edge) => edge >= desired) ?? 256;
}

function distributeItems(items: GalleryItem[], columnCount: number, columnWidth: number) {
  const columns = Array.from({ length: Math.max(1, columnCount) }, () => [] as GalleryItem[]);
  const heights = columns.map(() => 0);
  for (const item of items) {
    let shortest = 0;
    for (let index = 1; index < heights.length; index += 1) {
      if (heights[index] < heights[shortest]) shortest = index;
    }
    const itemHeight = (columnWidth * item.height) / item.width + CARD_TEXT_HEIGHT;
    heights[shortest] += (heights[shortest] > 0 ? MASONRY_GAP : 0) + itemHeight;
    columns[shortest].push(item);
  }
  return columns;
}

export function GalleryWorkspace({ messages }: { messages: LocaleMessages }) {
  const [payload, setPayload] = useState<GalleryPage | null>(null);
  const [folders, setFolders] = useState<string[]>([INBOX_FOLDER]);
  const [currentFolder, setCurrentFolder] = useState<string>(storedCurrentFolder);
  const [folderOrder, setFolderOrder] = useState<string[]>(storedFolderOrder);
  const [preview, setPreview] = useState<GalleryItem | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState(messages.galleryLoading);
  const [targetWidth, setTargetWidth] = useState(storedThumbnailSize);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dragTargetFolder, setDragTargetFolder] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{ title: string; x: number; y: number } | null>(null);

  const contentRef = useRef<HTMLElement | null>(null);
  const requestId = useRef(0);
  const resizeTimer = useRef<number | null>(null);
  const currentPage = useRef(1);
  const currentFolderRef = useRef(currentFolder);
  currentFolderRef.current = currentFolder;
  const anchorPath = useRef<string | null>(null);
  const layout = useRef<LayoutMetrics | null>(null);
  const dragTargetFolderRef = useRef<string | null>(null);
  const suppressClickPathRef = useRef<string | null>(null);
  const imageDragRef = useRef<{
    item: GalleryItem;
    pointerId: number;
    startX: number;
    startY: number;
    started: boolean;
  } | null>(null);

  useEmbeddedGuard(busy ? messages.galleryBusyGuard : null);

  const orderedFolders = useMemo(() => orderFolders(folders, folderOrder), [folders, folderOrder]);

  function mapFolderError(raw: string) {
    switch (raw) {
      case "only empty folders can be deleted":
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
        return messages.errorMoveTargetMissing;
      default:
        return raw;
    }
  }

  function askConfirm(title: string, body: string, danger = false) {
    return new Promise<boolean>((resolve) => setConfirmRequest({ title, body, danger, resolve }));
  }

  function answerConfirm(confirmed: boolean) {
    confirmRequest?.resolve(confirmed);
    setConfirmRequest(null);
  }

  const loadPage = useCallback(
    async (
      page: number,
      refresh = false,
      metrics = layout.current,
      anchorRelativePath: string | null = null,
      folder = currentFolderRef.current,
    ) => {
      if (!metrics) return;
      const currentRequest = ++requestId.current;
      setBusy(true);
      try {
        const next = await invoke<GalleryPage>("list_gallery", {
          input: {
            page,
            folder: folder || null,
            viewportWidth: metrics.width,
            viewportHeight: metrics.height,
            targetWidth: metrics.targetWidth,
            anchorRelativePath,
            refresh,
          },
        });
        if (currentRequest !== requestId.current) return;
        setPayload(next);
        setFolders(next.folders);
        if (next.currentFolder !== currentFolderRef.current) {
          currentFolderRef.current = next.currentFolder;
          setCurrentFolder(next.currentFolder);
          localStorage.setItem(FOLDER_STORAGE_KEY, next.currentFolder);
        }
        currentPage.current = next.page;
        anchorPath.current = next.items[0]?.relativePath ?? null;
        setMessage(
          next.totalItems > 0
            ? messages.galleryCount.replace("{count}", String(next.totalItems))
            : next.currentFolder
              ? messages.galleryFolderEmpty
              : messages.galleryEmpty,
        );
      } catch (error) {
        if (currentRequest !== requestId.current) return;
        setMessage(mapFolderError(errorMessageFrom(error)));
      } finally {
        if (currentRequest === requestId.current) setBusy(false);
      }
    },
    [messages],
  );

  useEffect(() => {
    const node = contentRef.current;
    if (!node) return;
    const measure = () => {
      const style = window.getComputedStyle(node);
      const width = Math.max(
        1,
        node.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
      );
      const height = Math.max(
        1,
        node.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom),
      );
      const next = {
        width: Math.floor(width),
        height: Math.floor(height),
        targetWidth: layout.current?.targetWidth ?? targetWidth,
      };
      const previous = layout.current;
      if (
        previous &&
        previous.width === next.width &&
        previous.height === next.height &&
        previous.targetWidth === next.targetWidth
      ) {
        return;
      }
      layout.current = next;
      if (resizeTimer.current !== null) window.clearTimeout(resizeTimer.current);
      resizeTimer.current = window.setTimeout(() => {
        void loadPage(currentPage.current, false, next, anchorPath.current);
      }, 90);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => {
      observer.disconnect();
      if (resizeTimer.current !== null) window.clearTimeout(resizeTimer.current);
      requestId.current += 1;
    };
  }, [loadPage]);

  useEffect(() => {
    const refreshFromDisk = () => {
      setPreview(null);
      void loadPage(currentPage.current, true);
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
  }, [loadPage]);

  useEffect(() => {
    if (!preview || !payload) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreview(null);
        return;
      }
      const index = payload.items.findIndex((item) => item.relativePath === preview.relativePath);
      if (event.key === "ArrowLeft" && index > 0) {
        setPreview(payload.items[index - 1]);
      } else if (event.key === "ArrowRight" && index >= 0 && index < payload.items.length - 1) {
        setPreview(payload.items[index + 1]);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [payload, preview]);

  const columns = useMemo(
    () => (payload ? distributeItems(payload.items, payload.columnCount, payload.columnWidth) : []),
    [payload],
  );
  const thumbnailEdge = payload ? shellThumbnailEdge(payload.columnWidth) : 256;

  function selectFolder(folder: string) {
    if (folder === currentFolderRef.current) return;
    setPreview(null);
    currentFolderRef.current = folder;
    setCurrentFolder(folder);
    localStorage.setItem(FOLDER_STORAGE_KEY, folder);
    void loadPage(1, false, layout.current, null, folder);
  }

  function reorderFolders(order: string[]) {
    setFolderOrder(order);
    localStorage.setItem(FOLDER_ORDER_STORAGE_KEY, JSON.stringify(order));
  }

  async function createFolder(name: string) {
    try {
      const nextFolders = await invoke<string[]>("create_gallery_folder", { input: { name } });
      setFolders(nextFolders);
      const created = name.trim();
      currentFolderRef.current = created;
      setCurrentFolder(created);
      localStorage.setItem(FOLDER_STORAGE_KEY, created);
      await loadPage(1, false, layout.current, null, created);
    } catch (error) {
      setMessage(mapFolderError(errorMessageFrom(error)));
    }
  }

  async function renameFolder(fromName: string, toName: string) {
    const trimmed = toName.trim();
    if (!trimmed || trimmed === fromName) return;
    try {
      const nextFolders = await invoke<string[]>("rename_gallery_folder", {
        input: { fromName, toName: trimmed },
      });
      setFolders(nextFolders);
      const nextOrder = folderOrder.map((entry) => (entry === fromName ? trimmed : entry));
      reorderFolders(nextOrder);
      const nextCurrent = currentFolderRef.current === fromName ? trimmed : currentFolderRef.current;
      currentFolderRef.current = nextCurrent;
      setCurrentFolder(nextCurrent);
      localStorage.setItem(FOLDER_STORAGE_KEY, nextCurrent);
      await loadPage(1, true, layout.current, null, nextCurrent);
    } catch (error) {
      setMessage(mapFolderError(errorMessageFrom(error)));
    }
  }

  async function deleteFolder(name: string) {
    try {
      if (!(await askConfirm(messages.deleteFolderConfirmTitle, messages.deleteFolderConfirmBody, true))) {
        return;
      }
      const nextFolders = await invoke<string[]>("delete_gallery_folder", { input: { name } });
      setFolders(nextFolders);
      reorderFolders(folderOrder.filter((entry) => entry !== name));
      const nextCurrent = currentFolderRef.current === name ? ALL_GALLERY_FOLDER : currentFolderRef.current;
      currentFolderRef.current = nextCurrent;
      setCurrentFolder(nextCurrent);
      localStorage.setItem(FOLDER_STORAGE_KEY, nextCurrent);
      await loadPage(1, true, layout.current, null, nextCurrent);
    } catch (error) {
      setMessage(mapFolderError(errorMessageFrom(error)));
    }
  }

  async function revealFolder(folderName: string) {
    if (!payload) return;
    const physical = folderName === INBOX_FOLDER ? "_Inbox" : folderName;
    try {
      await openPath(`${payload.galleryPath}/${physical}`);
    } catch (error) {
      setMessage(errorMessageFrom(error));
    }
  }

  async function moveImageToFolder(relativePath: string, targetFolder: string) {
    setBusy(true);
    try {
      await invoke("move_gallery_image", { input: { relativePath, targetFolder } });
      await loadPage(currentPage.current, true);
    } catch (error) {
      setMessage(mapFolderError(errorMessageFrom(error)));
      setBusy(false);
    }
  }

  function resetImageDrag() {
    imageDragRef.current = null;
    dragTargetFolderRef.current = null;
    setDraggingPath(null);
    setDragTargetFolder(null);
    setDragGhost(null);
  }

  function updateImageDrag(clientX: number, clientY: number) {
    const drag = imageDragRef.current;
    if (!drag) return;
    if (!drag.started && Math.hypot(clientX - drag.startX, clientY - drag.startY) >= 6) {
      drag.started = true;
      setDraggingPath(drag.item.relativePath);
    }
    if (!drag.started) return;
    setDragGhost({ title: drag.item.fileName, x: clientX, y: clientY });
    const target = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-gallery-folder-drop]")
      ?.dataset.galleryFolderDrop;
    const sourceFolder = itemFolderName(drag.item.relativePath);
    const nextTarget = target && target !== sourceFolder ? target : null;
    dragTargetFolderRef.current = nextTarget;
    setDragTargetFolder(nextTarget);
  }

  function finishImageDrag() {
    const drag = imageDragRef.current;
    if (!drag?.started) {
      resetImageDrag();
      return;
    }
    const { relativePath } = drag.item;
    suppressClickPathRef.current = relativePath;
    window.setTimeout(() => {
      if (suppressClickPathRef.current === relativePath) suppressClickPathRef.current = null;
    }, 0);
    const target = dragTargetFolderRef.current;
    resetImageDrag();
    if (target) {
      void moveImageToFolder(relativePath, target);
    }
  }

  async function importPaths(paths: string[]) {
    if (paths.length === 0) return;
    setBusy(true);
    setMessage(messages.galleryImporting);
    try {
      const result = await invoke<ImportResult>("import_gallery", {
        input: {
          paths,
          targetFolder: currentFolderRef.current || null,
        },
      });
      const skipped = result.skipped > 0 ? messages.gallerySkipped.replace("{count}", String(result.skipped)) : "";
      const nextFolder = result.importedFolder ?? currentFolderRef.current;
      if (result.importedFolder) {
        currentFolderRef.current = nextFolder;
        setCurrentFolder(nextFolder);
        localStorage.setItem(FOLDER_STORAGE_KEY, nextFolder);
      }
      await loadPage(1, true, layout.current, null, nextFolder);
      setMessage(messages.galleryImported.replace("{count}", String(result.imported)) + skipped);
    } catch (error) {
      setMessage(mapFolderError(errorMessageFrom(error)));
      setBusy(false);
    }
  }

  async function chooseImages() {
    const selection = await open({
      multiple: true,
      directory: false,
      filters: IMAGE_FILTERS.map((filter) => ({ ...filter, name: messages.galleryImagesFilter })),
    });
    await importPaths(selectedPaths(selection));
  }

  async function chooseFolder() {
    const selection = await open({ multiple: false, directory: true });
    await importPaths(selectedPaths(selection));
  }

  async function openCurrentFolder() {
    if (!payload) return;
    try {
      await openPath(payload.folderPath || payload.galleryPath);
    } catch (error) {
      setMessage(errorMessageFrom(error));
    }
  }

  async function revealPreviewedImage() {
    if (!preview) return;
    try {
      await revealItemInDir(preview.originalPath);
    } catch (error) {
      setMessage(errorMessageFrom(error));
    }
  }

  function changeTargetWidth(value: number) {
    setTargetWidth(value);
    localStorage.setItem(SIZE_STORAGE_KEY, String(value));
    if (!layout.current) return;
    if (resizeTimer.current !== null) window.clearTimeout(resizeTimer.current);
    const next = { ...layout.current, targetWidth: value };
    layout.current = next;
    void loadPage(currentPage.current, false, next, anchorPath.current);
  }

  const currentHeading = currentFolder
    ? folderDisplayName(messages, currentFolder)
    : `${messages.galleryTitle} · ${messages.galleryAllFolder}`;

  return (
    <div className="gallery-workspace">
      <GalleryFolderRail
        messages={messages}
        folders={orderedFolders}
        currentFolder={currentFolder}
        dragTargetFolder={dragTargetFolder}
        draggingImage={Boolean(draggingPath)}
        onSelectFolder={selectFolder}
        onReorderFolders={reorderFolders}
        onCreateFolder={(name) => void createFolder(name)}
        onRenameFolder={(fromName, toName) => void renameFolder(fromName, toName)}
        onDeleteFolder={(name) => void deleteFolder(name)}
        onRevealFolder={(name) => void revealFolder(name)}
      />

      <main className="gallery-main">
        <header className="gallery-toolbar">
          <div className="gallery-heading">
            <span className="gallery-heading-icon"><Images size={18} /></span>
            <div>
              <h1>{currentHeading}</h1>
              <p>{message}</p>
            </div>
          </div>
          <div className="gallery-actions">
            <button type="button" className="gallery-secondary-button" disabled={busy || !payload} onClick={() => void openCurrentFolder()}>
              <FolderOpen size={15} />
              {messages.galleryOpenFolder}
            </button>
            <button type="button" className="gallery-secondary-button" disabled={busy} onClick={() => void loadPage(currentPage.current, true)}>
              <RefreshCw size={15} />
              {messages.refreshButton}
            </button>
            <button type="button" className="gallery-secondary-button" disabled={busy} onClick={() => void chooseFolder()}>
              <FolderInput size={15} />
              {messages.galleryImportFolder}
            </button>
            <button type="button" className="gallery-primary-button" disabled={busy} onClick={() => void chooseImages()}>
              <FilePlus2 size={15} />
              {messages.galleryImportImages}
            </button>
          </div>
        </header>

        <section ref={contentRef} className={`gallery-content nice-scroll ${busy ? "is-busy" : ""}`} aria-busy={busy}>
          {payload && payload.items.length > 0 ? (
            <div className="gallery-masonry" style={{ gridTemplateColumns: `repeat(${payload.columnCount}, minmax(0, 1fr))` }}>
              {columns.map((column, columnIndex) => (
                <div className="gallery-masonry-column" key={columnIndex}>
                  {column.map((item) => (
                    <button
                      type="button"
                      className={`gallery-card ${draggingPath === item.relativePath ? "is-dragging" : ""}`}
                      key={item.relativePath}
                      title={item.relativePath}
                      onClick={() => {
                        if (suppressClickPathRef.current === item.relativePath) {
                          suppressClickPathRef.current = null;
                          return;
                        }
                        setPreview(item);
                      }}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        imageDragRef.current = {
                          item,
                          pointerId: event.pointerId,
                          startX: event.clientX,
                          startY: event.clientY,
                          started: false,
                        };
                        event.currentTarget.setPointerCapture(event.pointerId);
                      }}
                      onPointerMove={(event) => {
                        if (imageDragRef.current?.pointerId !== event.pointerId) return;
                        updateImageDrag(event.clientX, event.clientY);
                        if (imageDragRef.current?.started) event.preventDefault();
                      }}
                      onPointerUp={(event) => {
                        if (imageDragRef.current?.pointerId !== event.pointerId) return;
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                        finishImageDrag();
                      }}
                      onPointerCancel={(event) => {
                        if (imageDragRef.current?.pointerId === event.pointerId) resetImageDrag();
                      }}
                    >
                      <span className="gallery-thumbnail-frame" style={{ aspectRatio: `${item.width} / ${item.height}` }}>
                        <img
                          src={`${SHELL_THUMBNAIL_ORIGIN}/${item.thumbnailId}?edge=${thumbnailEdge}`}
                          alt={item.fileName}
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                        />
                        <span className="gallery-dimensions">{item.width}×{item.height}</span>
                      </span>
                      <span className="gallery-card-name">{item.fileName}</span>
                      <span className="gallery-card-path">{item.relativePath}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : !busy ? (
            <div className="gallery-empty">
              <Images size={38} strokeWidth={1.4} />
              <h2>{messages.galleryEmptyTitle}</h2>
              <p>{messages.galleryEmptyBody}</p>
              <button type="button" className="gallery-primary-button" onClick={() => void chooseImages()}>
                <FilePlus2 size={16} />
                {messages.gallerySelectImages}
              </button>
            </div>
          ) : null}
          {busy ? <div className="gallery-loading">{messages.galleryProcessing}</div> : null}
        </section>

        {payload ? (
          <footer className="gallery-pagination">
            <span className="gallery-storage-path" title={payload.folderPath || payload.galleryPath}>
              {payload.folderPath || payload.galleryPath}
            </span>
            <div className="gallery-pager">
              <button
                type="button"
                aria-label={messages.previousPage}
                disabled={busy || payload.page <= 1}
                onClick={() => void loadPage(payload.page - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <span>{payload.page} / {payload.totalPages}</span>
              <button
                type="button"
                aria-label={messages.nextPage}
                disabled={busy || payload.page >= payload.totalPages}
                onClick={() => void loadPage(payload.page + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <label className="gallery-size-control" title={messages.galleryThumbSizeValue.replace("{size}", String(targetWidth))}>
              <ZoomOut size={14} />
              <input
                type="range"
                min={SIZE_MIN}
                max={SIZE_MAX}
                step={SIZE_STEP}
                value={targetWidth}
                aria-label={messages.galleryThumbSize}
                onChange={(event) => changeTargetWidth(Number(event.target.value))}
              />
              <ZoomIn size={15} />
            </label>
          </footer>
        ) : null}
      </main>

      {dragGhost ? (
        <div className="gallery-drag-ghost" style={{ left: `${dragGhost.x + 14}px`, top: `${dragGhost.y + 10}px` }}>
          {dragGhost.title}
        </div>
      ) : null}

      {preview ? (
        <div className="gallery-preview" role="dialog" aria-modal="true" aria-label={preview.fileName}>
          <button type="button" className="gallery-preview-close" aria-label={messages.galleryClosePreview} onClick={() => setPreview(null)}>
            <X size={20} />
          </button>
          <img src={convertFileSrc(preview.originalPath)} alt={preview.fileName} draggable={false} />
          <div className="gallery-preview-footer">
            <div>
              <strong>{preview.fileName}</strong>
              <span>{preview.relativePath}</span>
            </div>
            <button type="button" className="gallery-preview-explorer-button" onClick={() => void revealPreviewedImage()}>
              <FolderOpen size={16} />
              {messages.galleryRevealInExplorer}
            </button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog request={confirmRequest} messages={messages} onAnswer={answerConfirm} />
    </div>
  );
}
