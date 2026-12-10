import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, Folder } from "lucide-react";
import type { LocaleMessages } from "../../i18n";
import type { NoteDetail } from "../../types";
import { formatRelativeTimestamp, noteRichText } from "../../utils";
import { folderDisplayName, topFolder } from "./noteFolders";
import { escapeHtml, sanitizeEditorHtml, toEditorHtml } from "./noteHtml";
import { looksLikeMarkdown, markdownToEditorHtml } from "./noteMarkdown";

type EditorWorkspaceProps = {
  messages: LocaleMessages;
  language: string;
  activeNote: NoteDetail | null;
  autoFocusTitleNoteId: string;
  onTitleChange: (value: string) => void;
  onContentChange: (value: string) => void;
  onRestore: () => void;
  onDeletePermanently: () => void;
  errorMessage?: string;
};

export function EditorWorkspace({
  messages,
  language,
  activeNote,
  autoFocusTitleNoteId,
  onTitleChange,
  onContentChange,
  onRestore,
  onDeletePermanently,
  errorMessage,
}: EditorWorkspaceProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const editorNoteIdRef = useRef<string | undefined>(undefined);
  const editorContentRef = useRef("");
  const isComposingRef = useRef(false);
  const pastePlainRef = useRef(false);
  const selectionRangeRef = useRef<Range | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [wordCount, setWordCount] = useState(0);
  const activeContent = noteRichText(activeNote);

  useEffect(() => {
    const noteChanged = editorNoteIdRef.current !== activeNote?.id;
    if (!noteChanged && (isComposingRef.current || editorContentRef.current === activeContent)) {
      return;
    }
    if (noteChanged) {
      selectionRangeRef.current = null;
      isComposingRef.current = false;
    }
    editorNoteIdRef.current = activeNote?.id;
    editorContentRef.current = activeContent;
    const nextContent = toEditorHtml(activeContent);
    if (editorRef.current && editorRef.current.innerHTML !== nextContent) {
      editorRef.current.innerHTML = nextContent;
    }
    setWordCount((editorRef.current?.innerText ?? "").replace(/\s/g, "").length);
  }, [activeNote?.id, activeContent]);

  useEffect(() => {
    // Enter starts a new <p>, matching the HTML the notes are stored in.
    document.execCommand("defaultParagraphSeparator", false, "p");
  }, []);

  useEffect(() => {
    if (!activeNote || activeNote.id !== autoFocusTitleNoteId) return;
    titleInputRef.current?.focus();
    titleInputRef.current?.select();
  }, [activeNote?.id, autoFocusTitleNoteId]);

  useEffect(() => {
    setCopyState("idle");
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
    };
  }, [activeNote?.id]);

  function emitEditorContent() {
    const editor = editorRef.current;
    if (!editor || isComposingRef.current) return;
    setWordCount(editor.innerText.replace(/\s/g, "").length);
    const content = editor.innerHTML;
    // Local edits already live in the DOM. Their state echo must not replace
    // text nodes, which would reset the selection and interrupt the IME.
    if (editorContentRef.current === content) return;
    editorContentRef.current = content;
    onContentChange(content);
  }

  function editorSelectionRange() {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    return editor.contains(range.commonAncestorContainer) ? range : null;
  }

  function rememberSelection() {
    selectionRangeRef.current = editorSelectionRange()?.cloneRange() ?? null;
  }

  function restoreEditorRange() {
    const range = editorSelectionRange() ?? selectionRangeRef.current;
    const editor = editorRef.current;
    if (!range || !editor || !editor.contains(range.commonAncestorContainer)) return null;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return range;
  }

  function handleEditorInput(event: FormEvent<HTMLDivElement>) {
    if (isComposingRef.current || (event.nativeEvent as InputEvent).isComposing) return;
    rememberSelection();
    emitEditorContent();
  }

  function handleEditorKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v") {
      pastePlainRef.current = true;
    }
  }

  // execCommand keeps paste and bold on the browser undo stack (Ctrl+Z).
  function handleEditorPaste(event: ClipboardEvent<HTMLDivElement>) {
    event.preventDefault();
    const forcePlain = pastePlainRef.current;
    pastePlainRef.current = false;

    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    const richHtml = forcePlain ? "" : event.clipboardData.getData("text/html");
    if (!text && !richHtml) return;

    const withTrailingBreak = (html: string) =>
      /<\/(?:table|pre|blockquote)>|<hr\s*\/?>$/i.test(html.trim()) ? `${html}<p><br></p>` : html;

    if (forcePlain) {
      document.execCommand("insertText", false, text);
      return;
    }

    const url = text.trim();
    if (/^https?:\/\/\S+$/i.test(url)) {
      const safe = escapeHtml(url);
      document.execCommand("insertHTML", false, `<a href="${safe}">${safe}</a>`);
      return;
    }

    if (looksLikeMarkdown(text)) {
      const parsed = sanitizeEditorHtml(markdownToEditorHtml(text));
      if (parsed) {
        document.execCommand("insertHTML", false, withTrailingBreak(parsed));
        return;
      }
    }

    if (
      richHtml &&
      /<(table|thead|tr|td|th|h[1-6]|ul|ol|pre|blockquote|code|strong|b|em|i|s|del|hr)\b/i.test(richHtml)
    ) {
      const cleaned = sanitizeEditorHtml(richHtml).trim();
      if (cleaned) {
        document.execCommand("insertHTML", false, withTrailingBreak(cleaned));
        return;
      }
    }

    document.execCommand("insertText", false, text);
  }

  function applyBold() {
    if (!restoreEditorRange()) return;
    document.execCommand("bold");
    rememberSelection();
  }

  // Links: Ctrl/Cmd+click opens them; a read-only (trashed) note opens on click.
  function handleEditorClick(event: ReactMouseEvent<HTMLDivElement>) {
    const link = (event.target as HTMLElement).closest("a");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (!/^https?:\/\//i.test(href)) return;
    if (event.ctrlKey || event.metaKey || activeNote?.isTrashed) void openUrl(href);
  }

  function showCopyState(state: "copied" | "failed") {
    setCopyState(state);
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
    }
    copyResetTimerRef.current = window.setTimeout(() => {
      setCopyState("idle");
      copyResetTimerRef.current = null;
    }, 1600);
  }

  async function copyAllContent() {
    const editor = editorRef.current;
    if (!editor) return;
    const plainText = editor.innerText;
    const richText = editor.innerHTML;

    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([plainText], { type: "text/plain" }),
            "text/html": new Blob([richText], { type: "text/html" }),
          }),
        ]);
      } else if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard is unavailable");
      } else {
        await navigator.clipboard.writeText(plainText);
      }
      showCopyState("copied");
    } catch {
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error("clipboard is unavailable");
        }
        await navigator.clipboard.writeText(plainText);
        showCopyState("copied");
      } catch {
        showCopyState("failed");
      }
    }
  }

  const folderLabel = activeNote ? folderDisplayName(messages, topFolder(activeNote.folderPath)) : "";

  return (
    <section className="editor-shell">
      {errorMessage ? <div className="error-banner">{errorMessage}</div> : null}

      {activeNote ? (
        <>
          <div className="editor-scroll">
            <div className="editor-panel">
              <input
                ref={titleInputRef}
                className="title-input"
                value={activeNote.title}
                disabled={activeNote.isTrashed}
                onChange={(event) => onTitleChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  editorRef.current?.focus();
                }}
                placeholder={messages.titlePlaceholder}
              />

              <div className="editor-meta">
                <span className="editor-meta-chip">
                  <Folder size={13} strokeWidth={1.8} />
                  {folderLabel}
                </span>
                <span>{messages.wordCountLabel.replace("{count}", String(wordCount))}</span>
                <span>
                  {messages.updatedRelativeLabel.replace(
                    "{time}",
                    formatRelativeTimestamp(activeNote.updatedAt, language),
                  )}
                </span>
              </div>

              <div
                ref={editorRef}
                className={`note-editor ${activeNote.isTrashed ? "is-readonly" : ""}`}
                contentEditable={!activeNote.isTrashed}
                suppressContentEditableWarning
                data-placeholder={messages.editorPlaceholder}
                onInput={handleEditorInput}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                  rememberSelection();
                  emitEditorContent();
                }}
                onKeyDown={handleEditorKeyDown}
                onPaste={handleEditorPaste}
                onClick={handleEditorClick}
                onSelect={rememberSelection}
              />
            </div>
          </div>

          <div className="editor-bottom-bar">
            <div className="editor-format-actions">
              <button
                type="button"
                className="soft-button"
                disabled={activeNote.isTrashed}
                onMouseDown={(event) => event.preventDefault()}
                onClick={applyBold}
                aria-label={messages.boldButton}
                title={`${messages.boldButton} (Ctrl B)`}
              >
                <span className="bold-glyph">B</span>
              </button>

              <span className="toolbar-divider" aria-hidden="true" />

              <button
                type="button"
                className="soft-button"
                onClick={() => void copyAllContent()}
                aria-label={messages.copyContentButton}
                title={messages.copyContentButton}
              >
                {copyState === "copied" ? <Check size={16} strokeWidth={2} /> : <Copy size={16} strokeWidth={1.9} />}
                <span>
                  {copyState === "copied"
                    ? messages.contentCopiedLabel
                    : copyState === "failed"
                      ? messages.copyFailedLabel
                      : messages.copyContentButton}
                </span>
              </button>
            </div>

            {activeNote.isTrashed ? (
              <div className="editor-file-actions">
                <button type="button" className="soft-button" onClick={onRestore}>
                  {messages.restoreButton}
                </button>
                <button type="button" className="danger-button" onClick={onDeletePermanently}>
                  {messages.deletePermanentlyButton}
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className="empty-editor">
          <h3>{messages.emptyEditorTitle}</h3>
          <p>{messages.emptyEditorBody}</p>
        </div>
      )}
    </section>
  );
}
