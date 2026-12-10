import type { LocaleMessages } from "../../i18n";

export const TRASH_FOLDER = "trash";
export const INBOX_FOLDER = "inbox";

/** Folders are one level deep; notes in legacy nested directories belong to their top folder. */
export function topFolder(folderPath: string) {
  return folderPath.split("/")[0] || INBOX_FOLDER;
}

/**
 * Folders keep the order the user dragged them into. Folders missing from the
 * saved order (new or created outside MyVault) follow the ordered ones.
 */
export function orderFolders(folders: string[], order: string[]) {
  const rank = new Map(order.map((key, index) => [key, index]));
  return folders
    .filter((key) => key !== TRASH_FOLDER && key !== "drafts" && !key.includes("/"))
    .sort((left, right) => {
      const leftRank = rank.get(left) ?? Number.POSITIVE_INFINITY;
      const rightRank = rank.get(right) ?? Number.POSITIVE_INFINITY;
      if (leftRank !== rightRank) return leftRank - rightRank;
      if (left === INBOX_FOLDER) return -1;
      if (right === INBOX_FOLDER) return 1;
      return left.localeCompare(right);
    });
}

export function moveFolder(
  folders: string[],
  draggedKey: string,
  targetKey: string,
  position: "before" | "after",
) {
  const next = folders.filter((key) => key !== draggedKey);
  const targetIndex = next.indexOf(targetKey);
  if (targetIndex === -1) return folders;
  next.splice(position === "before" ? targetIndex : targetIndex + 1, 0, draggedKey);
  return next;
}

export function folderDisplayName(messages: LocaleMessages, folderPath: string) {
  if (folderPath === INBOX_FOLDER) return messages.inboxLabel;
  if (folderPath === TRASH_FOLDER) return messages.trashLabel;
  if (folderPath === "drafts") return messages.draftsLabel;
  return folderPath;
}

const CJK_PATTERN = /[⺀-鿿가-힯豈-﫿]/;

/**
 * Tile text: CJK names show up to four characters (four as a 2x2 block);
 * Latin names show in full, shrinking and wrapping to at most two lines.
 */
export function folderTileLabel(name: string): { lines: string[]; size: "lg" | "md" | "sm" } {
  const trimmed = name.trim() || "?";
  if (CJK_PATTERN.test(Array.from(trimmed)[0])) {
    const chars = Array.from(trimmed.replace(/\s+/g, "")).slice(0, 4);
    if (chars.length === 4) return { lines: [chars.slice(0, 2).join(""), chars.slice(2).join("")], size: "md" };
    return { lines: [chars.join("")], size: chars.length <= 2 ? "lg" : "md" };
  }
  const length = trimmed.length;
  return { lines: [trimmed], size: length <= 3 ? "lg" : length <= 6 ? "md" : "sm" };
}
