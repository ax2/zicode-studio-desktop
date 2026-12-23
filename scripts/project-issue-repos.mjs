import { pathToFileURL } from "node:url";
import { appRepository } from "./release-issue-policy.mjs";
import { readGitHubJson } from "./project-api.mjs";

const modules = new Map([
  ["工具", ["tools", "host_server/plugin_resources"]],
  ["博客", ["blog", "blog_workspace"]],
  ["浏览器", ["browser", "browser"]],
  ["邮箱", ["mail", "mail_local"]],
  ["笔记", ["notes", "notes_sync"]],
  ["视觉资产", ["visual-assets", "visual_assets"]],
]);
export function matchesAppRepository(module, name) {
  const app = modules.get(module);
  return !app || name === appRepository(app[0]) || name === "zicode-studio-desktop";
}

const project = "PVT_kwHOACEdzs4BrZGU";
const marker = "<!-- studio-code-repos -->";
const root = "https://github.com/ax2/";
const desktopUrl = root + "zicode-studio-desktop";

export function planLinks(issue, role) {
  const item = issue?.projectItems.nodes.find(i => i.project?.id === project && !i.isArchived);
  const target = modules.get(item?.module?.name);
  if (issue?.state !== "OPEN" || !target || !["app", "desktop"].includes(role))
    throw Error("Expected an open Studio app issue in Project #4 and app or desktop as primary");
  const [app, host] = target;
  const repo = appRepository(role === "app" ? app : "desktop");
  const appSource = app === "browser" ? "public/native/browser" : "src";
  const appUrl = root + appRepository(app);
  const hostUrl = `${desktopUrl}/tree/main/src-tauri`;
  const application = `[${appRepository(app)}](${appUrl}) · [应用源码](${appUrl}/tree/main/${appSource})`;
  const extra = app === "mail" ? ` · [Gmail](${hostUrl}/src/gmail) · [阿里邮箱](${hostUrl}/mail-alibaba)` : "";
  const desktop = `[zicode-studio-desktop](${desktopUrl}) · [宿主集成](${hostUrl}/src/${host})${extra}`;
  const links = role === "app" ? [application, desktop] : [desktop, application];
  const block = [marker, "### 代码仓库", "", `- 主要开发仓库 ${links[0]}`, `- 关联仓库 ${links[1]}`].join("\n");
  const body = issue.body.replaceAll("\r\n", "\n");
  if ((item.code && item.code.name !== repo) || (body.includes(marker) && !body.includes(block)))
    throw Error("Existing repository assignment differs. Review it before editing.");
  const next = body.includes(block) ? null : `${issue.body}\n\n${block}`;
  if (next && next.length > 65536) throw Error("Issue body too long");
  return { item: item.id, repo, block, next, setField: !item.code };
}

const query = `query Routes($number:Int!){
  repository(owner:"ax2",name:"zicode-studio-desktop"){issue(number:$number){
    id title state body projectItems(first:25){nodes{id isArchived project{id}
      module:fieldValueByName(name:"模块"){... on ProjectV2ItemFieldSingleSelectValue{name}}
      code:fieldValueByName(name:"代码仓库"){... on ProjectV2ItemFieldSingleSelectValue{name}}
    }}
  }}
  user(login:"ax2"){projectV2(number:4){id field(name:"代码仓库"){
    ... on ProjectV2SingleSelectField{id options{id name}}
  }}}
}`;
const graphql = (query, variables) => readGitHubJson(["api", "graphql", "--input", "-"], {query, variables});

async function routeIssue(number, role, apply = false) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error("Expected a desktop issue number");
  const { data } = await graphql(query, {number});
  const issue = data.repository.issue;
  const plan = planLinks(issue, role);
  const board = data.user.projectV2;
  const option = board.field?.options.find(o => o.name === plan.repo);
  if (board.id !== project || !option) throw Error("Missing repository option");
  if (apply && plan.setField) {
    await graphql(`mutation SetRepo($project:ID!,$item:ID!,$field:ID!,$option:String!){
      updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,
        value:{singleSelectOptionId:$option}}){projectV2Item{id}}
    }`, {project, item:plan.item, field:board.field.id, option:option.id});
  }
  if (apply && plan.next) {
    const {data:latest} = await graphql(query, {number});
    const current = latest.repository.issue;
    const confirmed = planLinks(current, role);
    if (confirmed.item !== plan.item || confirmed.setField || confirmed.next !== plan.next)
      throw Error("Issue changed during update");
    await graphql(`mutation LinkCode($id:ID!,$body:String!){
      updateIssue(input:{id:$id,body:$body}){issue{id}}
    }`, {id:issue.id,body:plan.next});
  }
  return plan;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [number, role, mode, ...rest] = process.argv.slice(2);
  if (!/^\d+$/.test(number) || rest.length || (mode && mode !== "--apply"))
    throw Error("Usage: node scripts/project-issue-repos.mjs NUMBER app|desktop [--apply]");
  const plan = await routeIssue(Number(number), role, mode === "--apply");
  console.log(plan.block);
}
