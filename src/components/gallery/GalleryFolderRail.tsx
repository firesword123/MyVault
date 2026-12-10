import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { FolderOpen, FolderPlus, Pencil, Trash2 } from "lucide-react";
import type { LocaleMessages } from "../../i18n";
import { folderDisplayName, folderTileLabel, INBOX_FOLDER, moveFolder } from "../notes/noteFolders";

export const ALL_GALLERY_FOLDER = "";

type FolderModalState =
  | { mode: "create"; value: string }
  | { mode: "rename"; folderName: string; value: string }
  | null;

type GalleryFolderRailProps = {
  messages: LocaleMessages;
  folders: string[];
  currentFolder: string;
  dragTargetFolder: string | null;
  draggingImage: boolean;
  onSelectFolder: (folder: string) => void;
  onReorderFolders: (order: string[]) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (fromName: string, toName: string) => void;
  onDeleteFolder: (name: string) => void;
  onRevealFolder: (folderName: string) => void;
};

function positionContextMenu(clientX: number, clientY: number, menuWidth: number, menuHeight: number) {
  const padding = 12;
  return {
    x: Math.min(clientX, window.innerWidth - menuWidth - padding),
    y: Math.min(clientY, window.innerHeight - menuHeight - padding),
  };
}

export function GalleryFolderRail({
  messages,
  folders,
  currentFolder,
  dragTargetFolder,
  draggingImage,
  onSelectFolder,
  onReorderFolders,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onRevealFolder,
}: GalleryFolderRailProps) {
  const [tooltip, setTooltip] = useState<{ label: string; x: number; y: number } | null>(null);
  const [folderModal, setFolderModal] = useState<FolderModalState>(null);
  const [contextMenu, setContextMenu] = useState<{ folderName: string; x: number; y: number } | null>(null);
  const [folderDrag, setFolderDrag] = useState<{
    key: string;
    targetKey: string | null;
    position: "before" | "after";
  } | null>(null);

  const railListRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef<string | null>(null);
  const folderPointerRef = useRef<{
    key: string;
    pointerId: number;
    startY: number;
    started: boolean;
    targetKey: string | null;
    position: "before" | "after";
  } | null>(null);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (!contextMenuRef.current?.contains(event.target as Node)) {
        setContextMenu(null);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setContextMenu(null);
    }
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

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

  function showTooltip(event: ReactMouseEvent<HTMLElement>, label: string) {
    if (folderPointerRef.current?.started || draggingImage) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setTooltip({ label, x: rect.right + 8, y: rect.top + rect.height / 2 });
  }

  function submitFolderModal() {
    if (!folderModal) return;
    const value = folderModal.value.trim();
    if (!value) return;
    if (folderModal.mode === "create") {
      onCreateFolder(value);
    } else {
      onRenameFolder(folderModal.folderName, value);
    }
    setFolderModal(null);
  }

  function openFolderMenu(event: ReactMouseEvent, folderName: string) {
    event.preventDefault();
    setTooltip(null);
    const manageable = folderName !== INBOX_FOLDER;
    const pos = positionContextMenu(event.clientX, event.clientY, 190, manageable ? 118 : 46);
    setContextMenu({ folderName, x: pos.x, y: pos.y });
  }

  function updateFolderDrag(clientX: number, clientY: number) {
    const drag = folderPointerRef.current;
    if (!drag) return;
    if (!drag.started && Math.abs(clientY - drag.startY) >= 4) {
      drag.started = true;
      setTooltip(null);
    }
    if (!drag.started) return;

    const row = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-gallery-folder-key]");
    const targetKey = row?.dataset.galleryFolderKey;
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
    const drag = folderPointerRef.current;
    folderPointerRef.current = null;
    setFolderDrag(null);
    if (!drag?.started) return;
    suppressNextClick(`folder:${drag.key}`);
    if (drag.targetKey) {
      onReorderFolders(moveFolder(folders, drag.key, drag.targetKey, drag.position));
    }
  }

  function focusFolderTile(key: string) {
    window.requestAnimationFrame(() =>
      railListRef.current?.querySelector<HTMLElement>(`[data-gallery-folder-key="${CSS.escape(key)}"]`)?.focus(),
    );
  }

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

  const allTileLabel = folderTileLabel(messages.galleryAllFolder);

  return (
    <nav className="gallery-folder-rail" aria-label={messages.foldersLabel}>
      <button
        type="button"
        className={`gallery-folder-tile is-${allTileLabel.size} is-virtual ${currentFolder === ALL_GALLERY_FOLDER ? "is-current" : ""}`}
        aria-label={messages.galleryAllFolder}
        aria-current={currentFolder === ALL_GALLERY_FOLDER ? "true" : undefined}
        onMouseEnter={(event) => showTooltip(event, messages.galleryAllFolder)}
        onMouseLeave={() => setTooltip(null)}
        onClick={() => onSelectFolder(ALL_GALLERY_FOLDER)}
      >
        <span className="gallery-folder-tile-label">
          {allTileLabel.lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      </button>

      <span className="gallery-rail-divider" aria-hidden="true" />

      <div ref={railListRef} className="gallery-folder-rail-list" title={messages.reorderFolderHint}>
        {folders.map((key) => {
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
              className={`gallery-folder-tile is-${tileLabel.size} ${key === currentFolder ? "is-current" : ""} ${
                dragTargetFolder === key ? "is-drop-target" : ""
              } ${folderDrag?.key === key ? "is-dragging" : ""} ${indicator}`}
              data-gallery-folder-key={key}
              data-gallery-folder-drop={key}
              aria-label={label}
              aria-current={key === currentFolder ? "true" : undefined}
              onMouseEnter={(event) => showTooltip(event, label)}
              onMouseLeave={() => setTooltip(null)}
              onClick={() => {
                if (consumeSuppressedClick(`folder:${key}`)) return;
                onSelectFolder(key);
              }}
              onContextMenu={(event) => openFolderMenu(event, key)}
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
                folderPointerRef.current = null;
                setFolderDrag(null);
              }}
              onKeyDown={(event) => handleFolderKeyDown(event, key)}
            >
              <span className="gallery-folder-tile-label">
                {tileLabel.lines.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        className="gallery-folder-tile is-tool"
        aria-label={messages.createFolderButton}
        onMouseEnter={(event) => showTooltip(event, messages.createFolderButton)}
        onMouseLeave={() => setTooltip(null)}
        onClick={() => setFolderModal({ mode: "create", value: "" })}
      >
        <FolderPlus size={16} strokeWidth={1.8} />
      </button>

      {tooltip ? (
        <div className="gallery-folder-tooltip" style={{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }}>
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

      {contextMenu ? (
        <div
          ref={contextMenuRef}
          className="gallery-context-menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
        >
          <button
            type="button"
            className="gallery-context-menu-item"
            onClick={() => {
              onRevealFolder(contextMenu.folderName);
              setContextMenu(null);
            }}
          >
            <FolderOpen size={15} strokeWidth={1.8} />
            {messages.openFolderButton}
          </button>
          {contextMenu.folderName !== INBOX_FOLDER ? (
            <>
              <button
                type="button"
                className="gallery-context-menu-item"
                onClick={() => {
                  setFolderModal({
                    mode: "rename",
                    folderName: contextMenu.folderName,
                    value: contextMenu.folderName,
                  });
                  setContextMenu(null);
                }}
              >
                <Pencil size={15} strokeWidth={1.8} />
                {messages.renameFolderButton}
              </button>
              <button
                type="button"
                className="gallery-context-menu-item is-danger"
                onClick={() => {
                  onDeleteFolder(contextMenu.folderName);
                  setContextMenu(null);
                }}
              >
                <Trash2 size={15} strokeWidth={1.8} />
                {messages.deleteFolderButton}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </nav>
  );
}
