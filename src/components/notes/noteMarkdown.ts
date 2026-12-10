import { escapeHtml, isSafeUrl } from "./noteHtml";

const TABLE_SEPARATOR_CELL = /^:?-{3,}:?$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^(`{3,}|~{3,})/;
const UNORDERED_LIST_RE = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED_LIST_RE = /^(\s*)\d+\.\s+(.*)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): Array<"left" | "center" | "right" | null> | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0 || !cells.every((cell) => TABLE_SEPARATOR_CELL.test(cell))) {
    return null;
  }
  return cells.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  if (!lines[index].includes("|")) return false;
  const headerCells = splitTableRow(lines[index]);
  const alignments = parseTableSeparator(lines[index + 1]);
  return Boolean(alignments && headerCells.length >= 1 && alignments.length >= 1);
}

function renderInlineMarkdown(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const id = `\u0000${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };

  // Protect inline code spans first so markers inside backticks stay literal.
  let text = raw.replace(/`([^`\n]+)`/g, (_, code: string) => stash(`<code>${escapeHtml(code)}</code>`));

  // Links: [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, url: string) => {
    if (!isSafeUrl(url)) return match;
    const safeUrl = escapeHtml(url.trim());
    const target = /^https?:/i.test(url.trim()) ? ' target="_blank" rel="noopener noreferrer"' : ' rel="noopener noreferrer"';
    return stash(`<a href="${safeUrl}"${target}>${renderInlineMarkdown(label)}</a>`);
  });

  // Escape remaining raw HTML before applying formatting markers.
  text = escapeHtml(text);

  // Bare http(s) URLs outside already-stashed tokens.
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s)<>"']+)/gi, (_, prefix: string, url: string) =>
    `${prefix}${stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}`,
  );

  text = text
    .replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/~~([^~\n]+?)~~/g, "<s>$1</s>")
    .replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?=[^\w*]|$)/g, "$1<em>$2</em>");

  return text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => tokens[Number(index)] ?? "");
}

function formatTaskItem(content: string): string {
  const checked = content.match(/^\[[xX]\]\s+(.*)$/);
  if (checked) return `☑ ${renderInlineMarkdown(checked[1])}`;
  const unchecked = content.match(/^\[\s\]\s+(.*)$/);
  if (unchecked) return `☐ ${renderInlineMarkdown(unchecked[1])}`;
  return renderInlineMarkdown(content);
}

/**
 * Conservative detector so plain prose and identifiers still paste as plain text,
 * while AI Markdown replies (tables, headings, lists, code, bold/links) render cleanly.
 */
export function looksLikeMarkdown(raw: string): boolean {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return false;
  const lines = normalized.split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isTableStart(lines, i)) return true;
    if (HEADING_RE.test(line)) return true;
    if (FENCE_RE.test(line.trim())) return true;
    if (HR_RE.test(line.trim())) return true;
    if (BLOCKQUOTE_RE.test(line) && line.trim().length > 1) return true;
  }

  const listLineCount = lines.filter((line) => UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)).length;
  if (listLineCount >= 2 || (lines.length === 1 && listLineCount === 1)) return true;

  if (/`[^`\n]+`/.test(normalized)) return true;
  if (/\*\*[^*\n]+\*\*/.test(normalized)) return true;
  if (/~~[^~\n]+~~/.test(normalized)) return true;
  if (/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/i.test(normalized)) return true;

  return false;
}

export function markdownToEditorHtml(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(FENCE_RE);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // GFM table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      const alignments = parseTableSeparator(lines[i + 1]) ?? [];
      const colCount = Math.max(headers.length, alignments.length);
      i += 2;

      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }

      const alignAttr = (col: number) => (alignments[col] ? ` style="text-align: ${alignments[col]}"` : "");
      const headerHtml = Array.from({ length: colCount }, (_, col) =>
        `<th${alignAttr(col)}>${renderInlineMarkdown(headers[col] ?? "")}</th>`,
      ).join("");
      const bodyHtml = bodyRows
        .map(
          (row) =>
            `<tr>${Array.from({ length: colCount }, (_, col) =>
              `<td${alignAttr(col)}>${renderInlineMarkdown(row[col] ?? "")}</td>`,
            ).join("")}</tr>`,
        )
        .join("");

      blocks.push(`<table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`);
      continue;
    }

    // ATX heading
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push("<hr>");
      i += 1;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(BLOCKQUOTE_RE, "$1"));
        i += 1;
      }
      blocks.push(`<blockquote>${markdownToEditorHtml(quoteLines.join("\n"))}</blockquote>`);
      continue;
    }

    // Unordered or ordered list
    if (UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)) {
      const ordered = ORDERED_LIST_RE.test(line);
      const pattern = ordered ? ORDERED_LIST_RE : UNORDERED_LIST_RE;
      const items: string[] = [];
      while (i < lines.length) {
        const match = lines[i].match(pattern);
        if (!match) break;
        items.push(`<li>${formatTaskItem(match[2])}</li>`);
        i += 1;
      }
      const tag = ordered ? "ol" : "ul";
      blocks.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    // Paragraph (stop when another block starts)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const next = lines[i];
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        FENCE_RE.test(nextTrimmed) ||
        isTableStart(lines, i) ||
        HEADING_RE.test(next) ||
        HR_RE.test(nextTrimmed) ||
        BLOCKQUOTE_RE.test(next) ||
        UNORDERED_LIST_RE.test(next) ||
        ORDERED_LIST_RE.test(next)
      ) {
        break;
      }
      paraLines.push(renderInlineMarkdown(next));
      i += 1;
    }
    if (paraLines.length) {
      blocks.push(`<p>${paraLines.join("<br>")}</p>`);
    }
  }

  return blocks.join("");
}
