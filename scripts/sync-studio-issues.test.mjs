import assert from "node:assert/strict";
import { test } from "node:test";
import { sync } from "./sync-studio-issues.mjs";

const names = ["blog", "mail", "notes", "visual-assets", "browser", "tools"];
const repos = names.map(name => name === "tools" ? "zicode-tools" : `zicode-studio-${name}`);
const modules = ["博客", "邮箱", "笔记", "视觉资产", "浏览器", "工具"];
const field = (id, values) => ({ id, options: values.map((name) => ({ name, id: name })) });
const connection = (...nodes) => ({ nodes, pageInfo: { hasNextPage: false } });
const issue = (id) => ({
  id,
  number: 1,
  createdAt: "2027-01-01T00:00:00Z",
  projectItems: connection(),
  removals: connection(),
});

function fixture() {
  const board = {
    id: "PVT_kwHOACEdzs4BrZGU",
    viewerCanUpdate: true,
    closed: false,
    module: field("module", modules),
    repo: field(
      "repo",
      repos,
    ),
  };
  const issues = names.map(issue);
  const writes = [];
  function api(_query, args) {
    if (args.ids) {
      assert.equal(args.ids.length, names.length);
      assert.equal(args.ids[5], "R_kgDOWeM6rA");
      return {
        user: { projectV2: board },
        nodes: args.ids.map((id, i) => ({
          id,
          nameWithOwner: `ax2/${repos[i]}`,
          issues: connection(issues[i]),
        })),
      };
    }
    assert.equal(args.project, board.id);
    writes.push(args);
    if (args.issue) {
      const row = issues.find((i) => i.id === args.issue);
      assert.equal(row.projectItems.nodes.length, 0);
      const item = { project: board, id: `item-${row.id}` };
      row.projectItems.nodes.push(item);
      return { addProjectV2ItemById: { item } };
    }
    const item = issues.flatMap((i) => i.projectItems.nodes).find((i) => i.id === args.item);
    assert.ok(!item[args.field]);
    item[args.field] = { name: args.option };
    return { updateProjectV2ItemFieldValue: { projectV2Item: { id: item.id } } };
  }
  return { api, board, issues, writes };
}

test("preview is read-only and subsequent runs need no local state", () => {
  const { api, board, writes } = fixture();
  sync(api);
  assert.equal(writes.length, 0);
  assert.deepEqual(sync(api, true), { inspected: 6, added: 6, filled: 12, removed: 0 });
  assert.deepEqual(
    writes.filter((x) => x.field === "module").map((x) => x.option),
    modules,
  );
  assert.deepEqual(
    writes.filter((x) => x.field === "repo").map((x) => x.option),
    board.repo.options.map((o) => o.name),
  );
  assert.equal(sync(api, true).added, 0);
  assert.equal(writes.length, 18);
});

test("retry completes partial writes, respects archives, removals and manual routing", () => {
  const { api, board, issues, writes } = fixture();
  issues[0].projectItems = connection({
    project: board,
    id: "partial",
    module: { name: "manual" },
  });
  issues[1].projectItems = connection({ project: board, id: "archived", isArchived: true });
  issues[2].removals = connection({ project: board });
  issues[3].createdAt = "2026-12-23T00:21:59Z";
  issues[4].removals = connection({ project: { id: "another" } });
  assert.deepEqual(sync(api, true), { inspected: 6, added: 2, filled: 5, removed: 1 });
  assert.deepEqual(
    writes.map((x) => x.issue ?? x.field),
    ["repo", "browser", "module", "repo", "tools", "module", "repo"],
  );
  assert.equal(writes[0].item, "partial");
});

test("page a single repo up to the original cutover", () => {
  const { api, board, issues } = fixture();
  const calls = [];
  function paged(query, args) {
    calls.push(args.cursor);
    if (!args.cursor) {
      const result = api(query, args);
      result.nodes[4].issues.pageInfo = { hasNextPage: true, endCursor: "next" };
      return result;
    }
    assert.equal(args.ids.length, 1);
    return {
      user: { projectV2: board },
      nodes: [
        {
          id: args.ids[0],
          nameWithOwner: "ax2/zicode-studio-browser",
          issues: {
            nodes: [issues[4], { createdAt: "2020-01-01T00:00:00Z" }],
            pageInfo: { hasNextPage: true, endCursor: "old" },
          },
        },
      ],
    };
  }
  assert.equal(sync(paged).inspected, 8);
  assert.deepEqual(calls, [null, "next"]);
});

test("refuse unexpected repositories, incomplete history and missing permissions or fields", () => {
  for (const change of [
    (f) => {
      f.board.viewerCanUpdate = false;
    },
    (f) => {
      f.board.closed = true;
    },
    (f) => {
      f.board.id = "other";
    },
    (f) => {
      f.board.repo.options = [];
    },
    (f) => {
      f.issues[0].removals.pageInfo.hasNextPage = true;
    },
    (f) => {
      f.issues[0].projectItems.pageInfo.hasNextPage = true;
    },
    (f) => {
      const api = f.api;
      f.api = (...args) => {
        const result = api(...args);
        result.nodes[0].nameWithOwner = "other/repo";
        return result;
      };
    },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(
      () => sync(f.api, true),
      /Project #4|Missing option|Cannot verify|Unexpected repository/,
    );
    assert.equal(f.writes.length, 0);
  }
});
