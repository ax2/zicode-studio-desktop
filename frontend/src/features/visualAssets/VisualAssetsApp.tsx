import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { SavedAtlasSource } from "./AnimationPanel";
import { AssetLibrary, type Invoke } from "./AssetLibrary";
import { CreationWorkspace } from "./CreationWorkspace";
import { type CreationWorkflowId, creationWorkflows } from "./creation-workflows";
import { OutfitWorkspace } from "./OutfitWorkspace";

export type { Invoke } from "./AssetLibrary";

export function VisualAssetsApp(props: { invoke: Invoke; workspaceId: string; sceneId?: string; isolated?: boolean }) {
  const [view, setView] = useState<"home" | "library" | CreationWorkflowId>("home");
  const [atlasSource, setAtlasSource] = useState<SavedAtlasSource>();
  const selected = creationWorkflows.find((entry) => entry.id === view);
  function openView(next: typeof view, source?: SavedAtlasSource) {
    setAtlasSource(source);
    setView(next);
  }
  return (
    <section className="visual-assets-main visual-assets-shell" aria-label={t("Visual creation studio")}>
      <header className="visual-assets-masthead">
        <h2>{t("Visual assets")}</h2>
        <nav className="visual-assets-nav" aria-label={t("Visual creation navigation")}>
          <button
            type="button"
            className="ui-button"
            aria-current={view === "home" ? "page" : undefined}
            onClick={() => openView("home")}
          >
            {t("Creation home")}
          </button>
          <button
            type="button"
            className="ui-button ui-button--secondary"
            aria-current={view === "library" ? "page" : undefined}
            onClick={() => openView("library")}
          >
            {t("Materials and library")}
          </button>
        </nav>
      </header>
      {view === "home" && (
        <>
          <div className="visual-assets-intro"><h3>{t("What would you like to create?")}</h3>
          <p>{t("Start with a creative task. Choose or add materials when you need them.")}</p></div>
          <div className="visual-assets-workflows">
            {creationWorkflows.map((workflow) => (
              <section className="ui-card visual-assets-workflow" key={workflow.id}>
                <h3>{t(workflow.title)}</h3>
                <p>{t(workflow.description)}</p>
                <p className="visual-assets-workflow-inputs">{t(workflow.inputs)}</p>
                <button
                  type="button"
                  className={`ui-button${workflow.id === "outfit" ? " ui-button--primary" : ""}`}
                  onClick={() => openView(workflow.id)}
                >
                  {t("Open workflow")} · {t(workflow.title)}
                </button>
              </section>
            ))}
          </div>
        </>
      )}
      {view === "library" && <AssetLibrary {...props} atlasSource={atlasSource} />}
      {(view === "outfit" || view === "style" || view === "generate" || view === "game") && (
        <OutfitWorkspace
          {...props}
          workflow={view}
          onUseAsAtlas={view === "game" ? (source) => openView("library", source) : undefined}
        />
      )}
      {selected?.id === "animation" && (
        <CreationWorkspace
          key={selected.id}
          workflow={selected}
          onOpenLibrary={() => openView("library")}
        />
      )}
    </section>
  );
}
