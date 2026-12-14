export function toolDirectoryDisplay(tool: {
  pluginId?: string;
  publisher?: string;
  title: string;
  applicationName?: string;
}): {
  title: string;
  applicationName?: string;
  sourceLabel?: string;
  sourceId?: string;
};
