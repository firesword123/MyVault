import { useState } from "react";
import { Plus, Search, X } from "lucide-react";
import type { LocaleMessages } from "../../i18n";
import type { AsmrDictionaries } from "../../types";
import {
  type AsmrSection,
  type MetadataDraft,
  type MetadataPickerKey,
  type StructuredMetadataMode,
  parseStructuredMetadata,
} from "./helpers";

type AsmrMetadataModalProps = {
  messages: LocaleMessages;
  draft: MetadataDraft;
  dictionaries: AsmrDictionaries;
  structuredMode: StructuredMetadataMode;
  onStructuredModeChange: (mode: StructuredMetadataMode) => void;
  onDraftChange: (updater: (current: MetadataDraft | null) => MetadataDraft | null) => void;
  onMergeDictionaries: (created: { circles: string[]; tags: string[]; voiceActors: string[] }) => void;
  formatFilterLabel: (section: Exclude<AsmrSection, "library">, value: string) => string;
  onCancel: () => void;
  onSave: () => void;
};

export function AsmrMetadataModal({
  messages,
  draft,
  dictionaries,
  structuredMode,
  onStructuredModeChange,
  onDraftChange,
  onMergeDictionaries,
  formatFilterLabel,
  onCancel,
  onSave,
}: AsmrMetadataModalProps) {
  const [activePicker, setActivePicker] = useState<MetadataPickerKey | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [structuredText, setStructuredText] = useState("");
  const [structuredStatus, setStructuredStatus] = useState("");

  function addDraftValue(key: MetadataPickerKey, value: string) {
    onDraftChange((current) => {
      if (!current) return current;
      const values = current[key];
      if (values.includes(value)) return current;
      return { ...current, [key]: [...values, value] };
    });
  }

  function removeDraftValue(key: MetadataPickerKey, value: string) {
    onDraftChange((current) => {
      if (!current) return current;
      return { ...current, [key]: current[key].filter((item) => item !== value) };
    });
  }

  function openPicker(key: MetadataPickerKey) {
    setActivePicker((current) => (current === key ? null : key));
    setPickerSearch("");
  }

  function applyStructuredMetadata() {
    setStructuredStatus("");
    const result = parseStructuredMetadata({
      rawJson: structuredText,
      draft,
      dictionaries,
      mode: structuredMode,
      messages,
      formatFilterLabel,
    });
    if (!result.ok) {
      setStructuredStatus(result.status);
      return;
    }
    onDraftChange(() => result.nextDraft);
    if (structuredMode === "create") {
      onMergeDictionaries(result.created);
    }
    setStructuredStatus(result.status);
  }

  function renderValueEditor(
    label: string,
    noun: string,
    key: MetadataPickerKey,
    selectedValues: string[],
    dictionaryValues: string[],
  ) {
    const query = pickerSearch.trim().toLowerCase();
    const candidates = dictionaryValues
      .filter((value) => !selectedValues.includes(value))
      .filter((value) => !query || value.toLowerCase().includes(query));

    return (
      <div className="settings-field">
        <span>{label}</span>
        <div className="asmr-selected-picker">
          <div className="asmr-selected-chip-row">
            {selectedValues.length ? (
              selectedValues.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`asmr-selected-chip ${key === "voiceActors" ? "is-voice" : ""}`}
                  onClick={() => removeDraftValue(key, value)}
                  title={messages.asmrRemoveValue.replace("{value}", value)}
                >
                  <span>{value}</span>
                  <X size={14} strokeWidth={1.9} />
                </button>
              ))
            ) : (
              <span className="asmr-selected-empty">{messages.asmrNoneAdded}</span>
            )}
            <button
              type="button"
              className="asmr-picker-add-button"
              onClick={() => openPicker(key)}
              aria-label={messages.asmrAddValue.replace("{label}", noun)}
              title={messages.asmrAddValue.replace("{label}", noun)}
            >
              <Plus size={17} strokeWidth={2} />
            </button>
          </div>

          {activePicker === key ? (
            <div className="asmr-picker-popover">
              <label className="asmr-picker-search">
                <Search size={15} strokeWidth={1.8} />
                <input
                  autoFocus
                  type="search"
                  placeholder={messages.asmrSearchValue.replace("{label}", noun)}
                  value={pickerSearch}
                  onChange={(event) => setPickerSearch(event.target.value)}
                />
              </label>
              <div className="asmr-picker-option-list">
                {candidates.length ? (
                  candidates.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="asmr-picker-option"
                      onClick={() => {
                        addDraftValue(key, value);
                        setPickerSearch("");
                      }}
                    >
                      <Plus size={15} strokeWidth={2} />
                      <span>{value}</span>
                    </button>
                  ))
                ) : (
                  <span className="asmr-picker-empty">{messages.asmrNothingToAdd}</span>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="inline-modal-backdrop">
      <section className="asmr-metadata-modal">
        <div className="inline-modal-header">
          <h3>{messages.asmrEditWorkTitle}</h3>
        </div>
        <label className="settings-field">
          <span>{messages.asmrFieldTitle}</span>
          <input
            type="text"
            value={draft.title}
            onChange={(event) => onDraftChange((current) => current && { ...current, title: event.target.value })}
          />
        </label>
        <label className="settings-field">
          <span>{messages.asmrFieldCircle}</span>
          <select
            value={draft.circle}
            onChange={(event) => onDraftChange((current) => current && { ...current, circle: event.target.value })}
          >
            <option value="">{messages.asmrUnspecified}</option>
            {dictionaries.circles.map((circle) => (
              <option key={circle} value={circle}>
                {circle}
              </option>
            ))}
          </select>
        </label>
        {renderValueEditor(messages.asmrSectionTags, messages.asmrTagNoun, "tags", draft.tags, dictionaries.tags)}
        {renderValueEditor(
          messages.asmrSectionVoices,
          messages.asmrVoiceNoun,
          "voiceActors",
          draft.voiceActors,
          dictionaries.voiceActors,
        )}
        <label className="settings-field">
          <span>{messages.asmrFieldNote}</span>
          <textarea
            value={draft.note}
            onChange={(event) => onDraftChange((current) => current && { ...current, note: event.target.value })}
          />
        </label>
        <section className="asmr-structured-import">
          <div className="asmr-structured-import-header">
            <span>Structured metadata import</span>
            <label>
              <select
                value={structuredMode}
                onChange={(event) => onStructuredModeChange(event.target.value as StructuredMetadataMode)}
              >
                <option value="skip">{messages.asmrMissingSkip}</option>
                <option value="create">{messages.asmrMissingCreate}</option>
              </select>
            </label>
          </div>
          <textarea
            value={structuredText}
            onChange={(event) => {
              setStructuredText(event.target.value);
              setStructuredStatus("");
            }}
            placeholder={messages.asmrJsonPlaceholder}
            spellCheck={false}
          />
          <div className="asmr-structured-import-footer">
            <button type="button" className="soft-button" onClick={applyStructuredMetadata}>
              {messages.asmrApplyToForm}
            </button>
            {structuredStatus ? <span>{structuredStatus}</span> : null}
          </div>
        </section>
        <div className="inline-modal-actions">
          <button type="button" className="soft-button" onClick={onCancel}>
            {messages.cancelButton}
          </button>
          <button type="button" className="soft-button" onClick={onSave}>
            {messages.saveButton}
          </button>
        </div>
      </section>
    </div>
  );
}
