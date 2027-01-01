import shared from "./shared.js";
import articles from "./articles.js";
import artifacts from "./artifacts.js";
import automation from "./automation.js";
import blog from "./blog.js";
import browser from "./browser.js";
import chat from "./chat.js";
import documents from "./documents.js";
import finance from "./finance.js";
import idphoto from "./idphoto.js";
import mail from "./mail.js";
import notes from "./notes.js";
import projects from "./projects.js";
import settings from "./settings.js";
import tasks from "./tasks.js";
import tools from "./tools.js";
import visualAssets from "./visual-assets.js";

// Standalone apps carry their own copy of common UI labels. Share a key only
// when its translation is identical. Keep conflicting entries visible to the
// dictionary checker, with the host as the fallback during local development.
export function composeDictionaries(desktop, apps) {
  const domains = { ...desktop };
  const dictionary = Object.assign(Object.create(null), ...Object.values(desktop));
  for (const [name, entries] of Object.entries(apps)) {
    const additions = Object.create(null);
    for (const [source, text] of Object.entries(entries)) {
      if (Object.hasOwn(dictionary, source)) {
        if (dictionary[source] !== text) additions[source] = text;
        continue;
      }
      dictionary[source] = text;
      additions[source] = text;
    }
    domains[name] = additions;
  }
  return { domains, zhCN: dictionary };
}

export const { domains, zhCN } = composeDictionaries({
  shared,
  articles,
  artifacts,
  automation,
  chat,
  documents,
  finance,
  idphoto,
  projects,
  settings,
  tasks,
}, {
  blog,
  browser,
  mail,
  notes,
  tools,
  "visual-assets": visualAssets,
});
