import { convertFileSrc } from "@tauri-apps/api/core";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  File,
  FileAudio2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Play,
} from "lucide-react";
import type { LocaleMessages } from "../../i18n";
import type { AsmrFileItem, AsmrWork } from "../../types";
import { fileKindLabel, parentFolderPath } from "./helpers";

function FileIcon({ kind }: { kind: AsmrFileItem["kind"] }) {
  if (kind === "folder") return <Folder size={26} fill="currentColor" strokeWidth={1.75} />;
  if (kind === "subtitle") return <FileText size={25} strokeWidth={1.75} />;
  if (kind === "audio") return <FileAudio2 size={25} strokeWidth={1.75} />;
  if (kind === "image") return <FileImage size={25} strokeWidth={1.75} />;
  return <File size={25} strokeWidth={1.75} />;
}

type AsmrDetailViewProps = {
  messages: LocaleMessages;
  work: AsmrWork | null;
  folderPath: string;
  folderItems: AsmrFileItem[];
  selectedCoverPath: string;
  busy: boolean;
  errorMessage: string;
  onBack: () => void;
  onOpenExplorer: (path: string) => void;
  onEditMetadata: (work: AsmrWork) => void;
  onLoadFolder: (rjId: string, path: string) => void;
  onSelectCoverPath: (path: string) => void;
  onSetCover: (work: AsmrWork, relativePath: string) => void;
  onPlayItem: (file: AsmrFileItem) => void;
};

export function AsmrDetailView({
  messages,
  work,
  folderPath,
  folderItems,
  selectedCoverPath,
  busy,
  errorMessage,
  onBack,
  onOpenExplorer,
  onEditMetadata,
  onLoadFolder,
  onSelectCoverPath,
  onSetCover,
  onPlayItem,
}: AsmrDetailViewProps) {
  return (
    <section className="asmr-detail-view">
      <div className="asmr-detail-header">
        <button type="button" className="soft-button" onClick={onBack}>
          <ChevronLeft size={17} strokeWidth={1.8} />
          <span>{messages.asmrBackToLibrary}</span>
        </button>
      </div>

      {work ? (
        <>
          <section className="asmr-work-strip">
            <div className="asmr-cover-placeholder">
              {work.coverPath ? <img src={convertFileSrc(work.coverPath)} alt="" /> : <span>RJ</span>}
            </div>
            <div className="asmr-work-copy">
              <span className="section-label">{work.rjId}</span>
              <h2 title={work.title || work.rjId}>{work.title || work.rjId}</h2>
              <div className="asmr-work-meta">
                <span>{work.circle || messages.asmrNoCircle}</span>
                <span>{work.coverPath ? messages.asmrCoverSet : messages.asmrCoverUnset}</span>
              </div>
              <div className="asmr-chip-row">
                {work.tags.map((tag) => (
                  <span key={tag} className="asmr-chip">
                    {tag}
                  </span>
                ))}
                {work.voiceActors.map((voice) => (
                  <span key={voice} className="asmr-chip is-voice">
                    {voice}
                  </span>
                ))}
              </div>
            </div>
            <div className="asmr-work-actions">
              <button type="button" className="soft-button" onClick={() => onOpenExplorer(work.workDir)}>
                <FolderOpen size={16} strokeWidth={1.8} />
                {messages.asmrOpenInExplorer}
              </button>
              <button type="button" className="soft-button" onClick={() => onEditMetadata(work)}>
                {messages.asmrEditInfo}
              </button>
            </div>
          </section>

          <section className="asmr-file-panel">
            <div className="asmr-file-toolbar">
              <div className="asmr-breadcrumb">
                <button type="button" onClick={() => onLoadFolder(work.rjId, "")}>
                  works
                </button>
                <ChevronRight size={15} />
                <span>{work.rjId}</span>
                {folderPath ? (
                  <>
                    <ChevronRight size={15} />
                    <strong title={folderPath}>{folderPath}</strong>
                  </>
                ) : null}
              </div>
              <div className="asmr-file-toolbar-actions">
                {selectedCoverPath ? (
                  <span title={selectedCoverPath}>{messages.asmrImageSelected}</span>
                ) : (
                  <span>{messages.asmrSelectImageFirst}</span>
                )}
                <button
                  type="button"
                  className="soft-button"
                  disabled={busy || !selectedCoverPath}
                  onClick={() => onSetCover(work, selectedCoverPath)}
                >
                  {messages.asmrSetCover}
                </button>
              </div>
            </div>

            {errorMessage ? <div className="error-banner">{errorMessage}</div> : null}

            <div className="asmr-file-list">
              {folderPath ? (
                <button
                  type="button"
                  className="asmr-file-row is-folder"
                  onClick={() => onLoadFolder(work.rjId, parentFolderPath(folderPath))}
                >
                  <span className="asmr-file-icon">
                    <Folder size={26} fill="currentColor" strokeWidth={1.75} />
                  </span>
                  <span className="asmr-file-copy">
                    <strong>..</strong>
                    <small>{messages.asmrParentFolder}</small>
                  </span>
                </button>
              ) : null}

              {folderItems.map((file) => (
                <button
                  key={file.relativePath}
                  type="button"
                  className={`asmr-file-row is-${file.kind} ${selectedCoverPath === file.relativePath ? "is-selected" : ""}`}
                  onClick={() => {
                    if (file.kind === "folder") {
                      onLoadFolder(work.rjId, file.relativePath);
                    } else if (file.kind === "audio") {
                      onPlayItem(file);
                    } else if (file.kind === "image") {
                      onSelectCoverPath(file.relativePath);
                    }
                  }}
                >
                  <span className="asmr-file-icon">
                    <FileIcon kind={file.kind} />
                  </span>
                  <span className="asmr-file-copy">
                    <strong title={file.name}>{file.name}</strong>
                    <small>{fileKindLabel(messages, file)}</small>
                  </span>
                  {file.kind === "audio" ? <Play size={18} strokeWidth={1.85} /> : null}
                  {file.kind === "image" && selectedCoverPath === file.relativePath ? (
                    <Check size={18} strokeWidth={2} />
                  ) : null}
                </button>
              ))}
            </div>
          </section>
        </>
      ) : null}
    </section>
  );
}
