import type { LocaleMessages } from "../i18n";

export type ConfirmRequest = {
  title: string;
  body: string;
  danger: boolean;
  resolve: (confirmed: boolean) => void;
};

type ConfirmDialogProps = {
  request: ConfirmRequest | null;
  messages: LocaleMessages;
  onAnswer: (confirmed: boolean) => void;
};

export function ConfirmDialog({ request, messages, onAnswer }: ConfirmDialogProps) {
  if (!request) return null;

  return (
    <div
      className="inline-modal-backdrop app-confirm-backdrop"
      onClick={() => onAnswer(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onAnswer(false);
        }
      }}
    >
      <div className="inline-modal" role="alertdialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <div className="inline-modal-header">
          <h3>{request.title}</h3>
        </div>
        <p className="inline-modal-body">{request.body}</p>
        <div className="inline-modal-actions">
          <button type="button" className="soft-button" onClick={() => onAnswer(false)}>
            {messages.cancelButton}
          </button>
          <button
            type="button"
            autoFocus
            className={request.danger ? "danger-button" : "primary-button"}
            onClick={() => onAnswer(true)}
          >
            {messages.confirmButton}
          </button>
        </div>
      </div>
    </div>
  );
}
