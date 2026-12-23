// User-local scheduled job. Only calls GitHub, with the current gh login.
// No imports from a working tree, credentials on disk or issue content in commands.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const project = "PVT_kwHOACEdzs4BrZGU";
const apps = [
  ["R_kgDOWcvFjA", "blog", "博客"],
  ["R_kgDOWcxJ8g", "mail", "邮箱"],
  ["R_kgDOWc3QaQ", "notes", "笔记"],
  ["R_kgDOWc5k3Q", "visual-assets", "视觉资产"],
  ["R_kgDOWc8PNg", "browser", "浏览器"],
];
const since = "2026-12-23T00:22:00Z";
const state = new URL("./studio-issue-sync.json", import.meta.url);
function graphql(query, variables = {}) {
  const cli = process.platform === "win32" ? "C:\\Program Files\\GitHub CLI\\gh.exe" : "gh";
  const result = JSON.parse(execFileSync(cli, ["api", "--hostname", "github.com", "graphql", "--input", "-"], {
    input: JSON.stringify({query, variables}), encoding:"utf8", timeout:45000, windowsHide:true,
  }));
  if (result.errors?.length) throw Error("Incomplete GitHub response");
  return result.data;
}

const field = "{...on ProjectV2SingleSelectField{id options{id name}}}";
const inspect = `query($ids:[ID!]!,$cursor:String){
  user(login:"ax2"){projectV2(number:4){id closed
    module:field(name:"模块")${field} repo:field(name:"代码仓库")${field}
  }}
  nodes(ids:$ids){...on Repository{id nameWithOwner issues(first:50,after:$cursor,orderBy:{field:CREATED_AT,direction:DESC}){
    pageInfo{endCursor hasNextPage}
    nodes{id number createdAt projectItems(first:50,includeArchived:true){pageInfo{hasNextPage} nodes{project{id}}}}
  }}}
}`;
const add = `mutation($project:ID!,$issue:ID!){
  addProjectV2ItemById(input:{projectId:$project,contentId:$issue}){
    item{id isArchived module:fieldValueByName(name:"模块"){__typename} repo:fieldValueByName(name:"代码仓库"){__typename}}
  }
}`;
const assign = `mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){
  updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){
    projectV2Item{id}
  }
}`;

export function sync(api, seen, save, apply) {
  let count = 0;
  function page(targets, cursor = null) {
    const {user, nodes} = api(inspect, {ids:targets.map(([id])=>id),cursor});
    const board = user.projectV2;
    if (board.id !== project || board.closed || nodes.length !== targets.length) throw Error("Unexpected issue source");
    for (const [index, repo] of nodes.entries()) {
      const [id, app, module] = targets[index];
      const name = `zicode-studio-${app}`;
      if (repo.id !== id || repo.nameWithOwner !== `ax2/${name}`) throw Error("Unexpected repository");
      const {nodes:issues, pageInfo} = repo.issues;
      for (const issue of issues) {
        if (issue.createdAt < since) break;
        if (seen.get(issue.id) === "done") continue;
        const items = issue.projectItems;
        if (!items.nodes.some(item => item.project?.id === project)) {
          if (items.pageInfo.hasNextPage) throw Error("Incomplete project membership");
          console.log(`${app}#${issue.number}`);
          if (!apply) continue;
          seen.set(issue.id, "pending");
          save();
        }
        if (!apply) continue;
        if (seen.get(issue.id) === "pending") {
          const item = api(add,{project, issue:issue.id}).addProjectV2ItemById.item;
          for (const [key,value] of [["module",module],["repo",name]]) {
            if (item.isArchived || item[key]) continue;
            const field = board[key];
            const option = field.options.find(entry=>entry.name === value);
            if (!option) throw Error("Missing option for " + name);
            api(assign,{project,item:item.id,field:field.id,option:option.id});
          }
          count++;
        }
        seen.set(issue.id,"done");
        save();
      }
      if (pageInfo.hasNextPage && issues.at(-1)?.createdAt >= since) {
        if (!pageInfo.endCursor || pageInfo.endCursor === cursor) throw Error("Missing page cursor");
        page([targets[index]],pageInfo.endCursor);
      }
    }
  }
  page(apps);
  return count;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const apply = process.argv[2] === "--apply";
  const seen = new Map(existsSync(state) ? JSON.parse(readFileSync(state,"utf8")) : []);
  const save = () => {
    const tmp = new URL(state.href + ".tmp");
    writeFileSync(tmp, JSON.stringify([...seen]));
    renameSync(tmp,state);
  };
  console.log("Added",sync(graphql,seen,save,apply));
}
