import assert from "node:assert/strict";
import { test } from "node:test";
import { sync } from "./sync-studio-issues.mjs";

const names = ["blog", "mail", "notes", "visual-assets", "browser"];
const modules = ["博客", "邮箱", "笔记", "视觉资产", "浏览器"];
const field = (id, values) => ({id, options: values.map(name => ({name, id:name}))});
const board = {
  id:"PVT_kwHOACEdzs4BrZGU",
  module:field("module", modules),
  repo:field("repo", names.map(name => "zicode-studio-" + name)),
};
const issue = id => ({id, number:1, createdAt:"2027-01-01T00:00:00Z",
  projectItems:{nodes:[],pageInfo:{hasNextPage:false}}});
function result(ids) {
  return {user:{projectV2:board},nodes:ids.map((id,i)=>({id, nameWithOwner:"ax2/zicode-studio-"+names[i],
    issues:{nodes:[issue(id+"-1")],pageInfo:{hasNextPage:false}}}))};
}

test("new issues in all five repos get one project entry and both routing fields", () => {
  const seen = new Map(), writes = [];
  function api(query, args) {
    if (args.ids) return result(args.ids);
    assert.equal(args.project, board.id);
    writes.push(args);
    if (args.issue) return {addProjectV2ItemById:{item:{id:args.issue}}};
  }
  assert.equal(sync(api,seen,()=>{},false),0);
  assert.equal(writes.length,0);
  assert.equal(sync(api,seen,()=>{},true),5);
  assert.deepEqual(writes.filter(x=>x.field==="module").map(x=>x.option),modules);
  assert.deepEqual(writes.filter(x=>x.field==="repo").map(x=>x.option),board.repo.options.map(o=>o.name));
  // Do not re-add an item the user removed later.
  assert.equal(sync(api,seen,()=>{},true),0);
  assert.equal(writes.length,15);
});

test("resume a partial add, preserving manual fields, archived and historical items", () => {
  const seen = new Map(), updates = [];
  function api(query,args) {
    if (args.ids) {
      const response=result(args.ids);
      for (const {issues} of response.nodes) {
        issues.nodes[0].projectItems.nodes.push({project:board});
        issues.nodes.push({...issue("old"),createdAt:"2020-01-01T00:00:00Z"});
      }
      seen.set(args.ids[0]+"-1","pending");
      seen.set(args.ids[1]+"-1","pending");
      return response;
    }
    if (args.issue) return {addProjectV2ItemById:{item:{id:args.issue,module:{},isArchived:args.issue.startsWith("R_kgDOWcx")}}};
    updates.push(args.field);
  }
  sync(api,seen,()=>{},true);
  assert.deepEqual(updates,["repo"]);
  assert.ok(!seen.has("old"));
});
