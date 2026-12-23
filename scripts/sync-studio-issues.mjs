// The runner is disposable. Project membership and GitHub's removal events
// are the durable record, so a retry needs no local files or Actions cache.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const project = "PVT_kwHOACEdzs4BrZGU";
const apps = [
  ["R_kgDOWcvFjA", "blog", "博客"],
  ["R_kgDOWcxJ8g", "mail", "邮箱"],
  ["R_kgDOWc3QaQ", "notes", "笔记"],
  ["R_kgDOWc5k3Q", "visual-assets", "视觉资产"],
  ["R_kgDOWc8PNg", "browser", "浏览器"],
  ["R_kgDOWeM6rA", "tools", "工具"],
];
// This file also runs alone on the project sync runner.
const repository = app => app === "tools" ? "zicode-tools" : `zicode-studio-${app}`;
// Preserve the original cutover. Older transferred issues are already in the project.
const since = "2026-12-23T00:22:00Z";

function graphql(query, variables) {
  const result = JSON.parse(
    execFileSync("gh", ["api", "--hostname", "github.com", "graphql", "--input", "-"], {
      input: JSON.stringify({ query, variables }),
      encoding: "utf8",
      timeout: 45000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    }),
  );
  if (result.errors?.length) throw Error("Incomplete GitHub response");
  return result.data;
}

const field = "{...on ProjectV2SingleSelectField{id options{id name}}}";
const itemFields = `id isArchived project{id}
  module:fieldValueByName(name:"模块"){__typename}
  repo:fieldValueByName(name:"代码仓库"){__typename}`;
const inspect = `query Inspect($ids:[ID!]!,$cursor:String){
  user(login:"ax2"){projectV2(number:4){id closed viewerCanUpdate
    module:field(name:"模块")${field} repo:field(name:"代码仓库")${field}
  }}
  nodes(ids:$ids){...on Repository{id nameWithOwner issues(first:50,after:$cursor,orderBy:{field:CREATED_AT,direction:DESC}){
    pageInfo{endCursor hasNextPage}
    nodes{id number createdAt
      projectItems(first:20,includeArchived:true){pageInfo{hasNextPage} nodes{${itemFields}}}
      removals:timelineItems(first:20,itemTypes:[REMOVED_FROM_PROJECT_V2_EVENT]){
        pageInfo{hasNextPage} nodes{... on RemovedFromProjectV2Event{project{id}}}
      }
    }
  }}}
}`;
const add = `mutation Add($project:ID!,$issue:ID!){
  addProjectV2ItemById(input:{projectId:$project,contentId:$issue}){item{${itemFields}}}
}`;
const assign = `mutation Assign($project:ID!,$item:ID!,$field:ID!,$option:String!){
  updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){
    projectV2Item{id}
  }
}`;

export function sync(api, apply = false) {
  const stats = { inspected: 0, added: 0, filled: 0, removed: 0 };
  function page(targets, cursor = null) {
    const { user, nodes } = api(inspect, { ids: targets.map(([id]) => id), cursor });
    const board = user?.projectV2;
    if (board?.id !== project || board.closed || !board.viewerCanUpdate)
      throw Error("Project #4 requires an account token with project write permission");
    if (nodes.length !== targets.length) throw Error("Incomplete repository list");
    for (const [index, repo] of nodes.entries()) {
      const [id, app, module] = targets[index];
      const name = repository(app);
      if (repo?.id !== id || repo.nameWithOwner !== `ax2/${name}`)
        throw Error("Unexpected repository");
      const fields = [
        ["module", module],
        ["repo", name],
      ].map(([key, value]) => {
        const field = board[key];
        const option = field?.options.find((entry) => entry.name === value);
        if (!option) throw Error(`Missing option for ${name}`);
        return [key, field.id, option.id];
      });
      const { nodes: issues, pageInfo } = repo.issues;
      stats.inspected += issues.length;
      for (const issue of issues) {
        if (issue.createdAt < since) break;
        let item = issue.projectItems.nodes.find((row) => row.project?.id === project);
        if (!item) {
          if (issue.removals.nodes.some((event) => event?.project?.id === project)) {
            stats.removed++;
            continue;
          }
          if (issue.projectItems.pageInfo.hasNextPage || issue.removals.pageInfo.hasNextPage)
            throw Error("Cannot verify project membership or manual removal");
          console.log(`${apply ? "Adding" : "Would add"} ${app}#${issue.number}`);
          if (!apply) continue;
          item = api(add, { project, issue: issue.id }).addProjectV2ItemById.item;
          if (item?.project?.id !== project) throw Error("Unexpected item");
          stats.added++;
        }
        // A previous run may have stopped between adding the item and setting a field.
        if (item.isArchived || !apply) continue;
        for (const [key, field, option] of fields) {
          if (item[key]) continue;
          const update = api(assign, { project, item: item.id, field, option });
          if (update.updateProjectV2ItemFieldValue.projectV2Item.id !== item.id)
            throw Error("Project field update failed");
          stats.filled++;
        }
      }
      if (pageInfo.hasNextPage && issues.at(-1)?.createdAt >= since) {
        if (!pageInfo.endCursor || pageInfo.endCursor === cursor)
          throw Error("Missing page cursor");
        page([targets[index]], pageInfo.endCursor);
      }
    }
  }
  page(apps);
  return stats;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === "--check-sources") {
    const { nodes } = graphql(
      `query Sources($ids:[ID!]!){
      nodes(ids:$ids){...on Repository{id nameWithOwner hasIssuesEnabled issues{totalCount}}}
    }`,
      { ids: apps.map(([id]) => id) },
    );
    for (const [id, app] of apps) {
      const repo = nodes.find((row) => row?.id === id);
      if (!repo?.hasIssuesEnabled || repo.nameWithOwner !== `ax2/${repository(app)}`)
        throw Error(`Unavailable issue source: ${app}`);
      console.log(repo.nameWithOwner, repo.issues.totalCount);
    }
  } else {
    const apply = process.argv[2] === "--apply";
    console.log(apply ? "Sync" : "Preview", sync(graphql, apply));
  }
}
