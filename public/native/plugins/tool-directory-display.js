const devtoolsSource = "ZiDevTools";
const devtoolsNamePrefix = /^ZiDevTools(?:\s*[:：·–—-]\s*|\s+)/iu;

/** @param {string} name */
function withoutBrand(name) {
  return name.replace(devtoolsNamePrefix, "") || name;
}

/** @param {{ pluginId?: string, publisher?: string, title: string, applicationName?: string }} tool */
export function toolDirectoryDisplay(tool) {
  // Both fields identify the provider family in the registered manifest. A
  // lookalike title alone does not identify the source or grant authority.
  const sourceLabel = tool.publisher === "zicode" && tool.pluginId?.startsWith("com.zicode.devtools.")
    ? devtoolsSource : undefined;
  return {
    title: sourceLabel ? withoutBrand(tool.title) : tool.title,
    applicationName: sourceLabel && tool.applicationName ? withoutBrand(tool.applicationName) : tool.applicationName,
    sourceLabel,
    sourceId: tool.pluginId,
  };
}
