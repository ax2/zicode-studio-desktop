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

export function mountJsonFileWorkflow({ container, source, parameters, controls, status, result, outputs }) {
  function section(title, ...content) {
    const element = document.createElement("section");
    element.className = "ui-panel json-file-step";
    element.setAttribute("aria-label", t(title));
    const heading = document.createElement("h3");
    heading.textContent = t(title);
    element.append(heading, ...content);
    return element;
  }
  container.append(
    section("Source file", source),
    section("JSON file operation", parameters, controls),
    section("Result and save", status, outputs, result),
  );
}
