import { t } from "../../i18n.js";

const operations = new Map([
  ["devtools.json-file.format", { action: "Format JSON file", output: "Formatted JSON" }],
  ["devtools.json-file.minify", { action: "Minify JSON file", output: "Minified JSON" }],
  ["devtools.json-file.validate", { action: "Validate JSON file", output: "JSON validation report" }],
]);

export function jsonFileWorkflow(tool, profile) {
  if (tool.pluginId === "com.zicode.devtools.json-file" && profile === "resource.wasi.json-file-transform.v1") {
    return operations.get(tool.capabilityId);
  }
}

export function mountResourceToolWorkflow({ container, sources, parameters, controls, status, result, outputs, cropInput, jsonOperation }) {
  function section(title, className, ...content) {
    const element = document.createElement("section");
    element.className = className;
    element.setAttribute("aria-label", t(title));
    const heading = document.createElement("h3");
    heading.textContent = t(title);
    element.append(heading, ...content);
    return element;
  }
  const workspace = document.createElement("div");
  workspace.className = "tool-detail-workspace tool-detail-workspace--paired";
  const operation = jsonOperation ? section("JSON file operation", "tool-detail-pane", parameters, controls) : null;
  const inputs = section(jsonOperation ? "Source file" : "Tool inputs", "ui-panel tool-detail-pane", ...sources,
    ...(cropInput ? [cropInput] : []), ...(operation ? [operation] : [parameters, controls]));
  const empty = document.createElement("p");
  empty.className = "tool-detail-empty";
  empty.textContent = t("Run the tool to see the result.");
  workspace.append(inputs, section("Result and save", "ui-panel tool-detail-pane tool-resource-output", status, empty, result, outputs));
  container.prepend(workspace);
}
