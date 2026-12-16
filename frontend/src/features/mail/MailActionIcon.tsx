import { t } from "../../shared/i18n";

const paths = {
  compose: "M11 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 10l1-3 5-5 2 2-5 5-3 1Z",
  search: "M13 13l4 4M15 9a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z",
  reply: "M8 4 3 9l5 5V10h2a7 7 0 0 1 7 6V15a6 6 0 0 0-6-6H3",
  forward: "m12 4 5 5-5 5V10h-2a7 7 0 0 0-7 6v-1a6 6 0 0 1 6-6h8",
};

export function MailActionIcon({ kind }: { kind: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[kind]} />
  </svg>;
}

export function MailDraftActionButton({ action, disabled, onClick }: {
  action: "reply" | "forward";
  disabled?: boolean;
  onClick: () => void;
}) {
  const label = t(action === "reply" ? "Reply to email" : "Forward email");
  return <button className="ui-icon-button" type="button" disabled={disabled} aria-label={label} title={label} onClick={onClick}>
    <MailActionIcon kind={action} />
  </button>;
}
