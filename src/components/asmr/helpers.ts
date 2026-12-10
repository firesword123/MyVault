import type { LocaleMessages } from "../../i18n";
import type { AsmrDictionaries, AsmrFileItem } from "../../types";

export type AsmrSection = "library" | "circles" | "tags" | "voices";

export type AsmrFilter = {
  kind: Exclude<AsmrSection, "library">;
  value: string;
};

export type FilterEntry = {
  value: string;
  count: number;
};

export type MetadataDraft = {
  title: string;
  circle: string;
  tags: string[];
  voiceActors: string[];
  note: string;
};

export type MetadataPickerKey = "tags" | "voiceActors";
export type StructuredMetadataMode = "skip" | "create";

type StructuredMetadataInput = {
  title?: unknown;
  circle?: unknown;
  tags?: unknown;
  voiceActors?: unknown;
  voice_actors?: unknown;
  note?: unknown;
};

export function fileKindLabel(messages: LocaleMessages, file: AsmrFileItem) {
  if (file.kind === "folder") return messages.asmrKindFolder;
  if (file.kind === "audio") return file.subtitlePath ? messages.asmrKindAudioWithSubtitle : messages.asmrKindAudio;
  if (file.kind === "subtitle") return messages.asmrKindSubtitle;
  if (file.kind === "image") return messages.asmrKindImage;
  return messages.asmrKindFile;
}

export function fillTemplate(template: string, values: Record<string, string | number>) {
  return Object.entries(values).reduce((text, [key, value]) => text.split(`{${key}}`).join(String(value)), template);
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function parentFolderPath(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(0, index) : "";
}

export function workCoverHue(rjId: string) {
  return Array.from(rjId).reduce((value, character) => (value * 31 + character.charCodeAt(0)) % 360, 24);
}

export function dictionaryKind(section: Exclude<AsmrSection, "library">) {
  if (section === "circles") return "circle";
  if (section === "tags") return "tag";
  return "voiceActor";
}

export function mergeDictionaryValues(currentValues: string[], nextValues: string[]) {
  return Array.from(
    new Set([...currentValues, ...nextValues.map((value) => value.trim()).filter(Boolean)]),
  ).sort((left, right) => left.localeCompare(right));
}

function metadataStringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : null;
}

function metadataStringList(value: unknown) {
  if (!Array.isArray(value)) return null;
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

export function parseStructuredMetadata(options: {
  rawJson: string;
  draft: MetadataDraft;
  dictionaries: AsmrDictionaries;
  mode: StructuredMetadataMode;
  messages: LocaleMessages;
  formatFilterLabel: (section: Exclude<AsmrSection, "library">, value: string) => string;
}):
  | {
      ok: true;
      nextDraft: MetadataDraft;
      created: { circles: string[]; tags: string[]; voiceActors: string[] };
      status: string;
    }
  | { ok: false; status: string } {
  const { rawJson, draft, dictionaries, mode, messages, formatFilterLabel } = options;

  let parsed: StructuredMetadataInput;
  try {
    parsed = JSON.parse(rawJson) as StructuredMetadataInput;
  } catch (error) {
    return {
      ok: false,
      status: messages.asmrJsonParseFailed.replace("{error}", error instanceof Error ? error.message : String(error)),
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: messages.asmrJsonNotObject };
  }

  const knownCircles = new Set(dictionaries.circles);
  const knownTags = new Set(dictionaries.tags);
  const knownVoiceActors = new Set(dictionaries.voiceActors);
  const skipped: string[] = [];
  const created = {
    circles: [] as string[],
    tags: [] as string[],
    voiceActors: [] as string[],
  };

  const nextDraft: MetadataDraft = { ...draft };
  if ("title" in parsed) {
    const title = metadataStringValue(parsed.title);
    if (title !== null) nextDraft.title = title;
  }
  if ("note" in parsed) {
    const note = metadataStringValue(parsed.note);
    if (note !== null) nextDraft.note = note;
  }
  if ("circle" in parsed) {
    const circle = metadataStringValue(parsed.circle);
    if (circle === "") {
      nextDraft.circle = "";
    } else if (circle) {
      if (knownCircles.has(circle) || mode === "create") {
        nextDraft.circle = circle;
        if (!knownCircles.has(circle)) created.circles.push(circle);
      } else {
        skipped.push(formatFilterLabel("circles", circle));
      }
    }
  }

  const tags = metadataStringList(parsed.tags);
  if (tags) {
    nextDraft.tags = tags.filter((tag) => {
      if (knownTags.has(tag)) return true;
      if (mode === "create") {
        created.tags.push(tag);
        return true;
      }
      skipped.push(formatFilterLabel("tags", tag));
      return false;
    });
  }

  const voiceActors = metadataStringList(parsed.voiceActors ?? parsed.voice_actors);
  if (voiceActors) {
    nextDraft.voiceActors = voiceActors.filter((voiceActor) => {
      if (knownVoiceActors.has(voiceActor)) return true;
      if (mode === "create") {
        created.voiceActors.push(voiceActor);
        return true;
      }
      skipped.push(formatFilterLabel("voices", voiceActor));
      return false;
    });
  }

  const createdCount = created.circles.length + created.tags.length + created.voiceActors.length;
  const parts = [messages.asmrAppliedToForm];
  if (createdCount) parts.push(messages.asmrCreatedCount.replace("{count}", String(createdCount)));
  if (skipped.length) parts.push(messages.asmrSkippedCount.replace("{count}", String(skipped.length)));

  return {
    ok: true,
    nextDraft,
    created,
    status: parts.join(messages.asmrListSeparator) + messages.asmrSentenceEnd,
  };
}
