import { useState } from "react";
import blog from "../../../../studio-blog.lock.json";
import browser from "../../../../studio-browser.lock.json";
import mail from "../../../../studio-mail.lock.json";
import notes from "../../../../studio-notes.lock.json";
import sdk from "../../../../studio-sdk.lock.json";
import tools from "../../../../studio-tools.lock.json";
import visual from "../../../../studio-visual-assets.lock.json";
import { t } from "../../shared/i18n";

// Dev builds may use new commits with an unchanged version. Link to the exact
// revision in the frozen lock instead of inferring a release tag.
const components = [
  { name: "Blog", repo: "ax2/zicode-studio-blog", pin: blog },
  { name: "Browser", repo: "ax2/zicode-studio-browser", pin: browser },
  { name: "Mail", repo: "ax2/zicode-studio-mail", pin: mail },
  { name: "Notes app", repo: "ax2/zicode-studio-notes", pin: notes },
  { name: "Tool Center", repo: "ax2/zicode-tools", pin: tools },
  { name: "Visual Center", repo: "ax2/zicode-studio-visual-assets", pin: visual },
  { name: "Studio SDK", repo: "ax2/zicode-studio-sdk", pin: sdk },
];

const list = components.map(({ repo, pin }) => `${repo} v${pin.version} ${pin.revision}`).join("\n");

function VersionList() {
  const [copy, setCopy] = useState<"idle" | "pending" | "copied" | "failed">("idle");
  async function copyVersions() {
    setCopy("pending");
    try {
      await navigator.clipboard.writeText(list);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }
  return <>
    <table>
      <caption>{t("Versions in this build. Commit links open the source on GitHub.")}</caption>
      <thead><tr>
        <th scope="col">{t("Component")}</th>
        <th scope="col">{t("Version")}</th>
        <th scope="col">{t("Source commit")}</th>
      </tr></thead>
      <tbody>{components.map(({ name, repo, pin }) => <tr key={repo}>
        <th scope="row">{t(name)}</th>
        <td>v{pin.version}</td>
        <td><a href={`https://github.com/${repo}/commit/${pin.revision}`} target="_blank"
          rel="noopener noreferrer" title={pin.revision} aria-label={`${t(name)} · ${pin.revision.slice(0, 10)}`}>
          {pin.revision.slice(0, 10)}
        </a></td>
      </tr>)}</tbody>
    </table>
    <div className="ui-toolbar">
      <button type="button" className="ui-button ui-button--secondary" disabled={copy === "pending"}
        onClick={copyVersions}>{t("Copy version list")}</button>
      <span role="status">{copy === "copied" ? t("Copied") :
        copy === "failed" ? t("Could not copy text. Select and copy it manually.") : ""}</span>
    </div>
    {copy === "failed" && <textarea className="ui-textarea" aria-label={t("Version list")}
      readOnly rows={components.length} value={list} onFocus={event => event.currentTarget.select()} />}
  </>;
}

export function BundledVersions() {
  const [open, setOpen] = useState(false);
  return <details className="settings-general-disclosure settings-bundled-versions"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="settings-section-title">{t("Built-in apps and SDK")}</span></summary>
    {open && <VersionList />}
  </details>;
}
