import assert from "node:assert/strict";
import { realpathSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

assert(process.env.RUNNER_TEMP && process.argv.length === 3, "isolated runner profile is required");
const target = resolve(realpathSync(process.env.RUNNER_TEMP), "studio-check-mail", "profile");
const file = realpathSync(join(process.argv[2], "data", "mail", "mail.sqlite3"));
assert.equal(file.toLowerCase(), join(target,"data","mail","mail.sqlite3").toLowerCase());
assert.equal(statSync(file).nlink, 1);
const db = new DatabaseSync(file);
try {
  db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
  const accounts = db.prepare("SELECT scope, id, address, provider FROM accounts ORDER BY address").all();
  assert.deepEqual(accounts.map(a=>a.address), ["mailprobe-a@example.test", "mailprobe-b@example.test"]);
  assert(accounts.every(a=>a.provider==="gmail" && a.scope===accounts[0].scope));
  assert.equal(db.prepare("SELECT count(*) AS n FROM gmail_cache").get().n,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM drafts").get().n,0);
  const insert = db.prepare("INSERT INTO gmail_cache(workspace,account,kind,cache_key,value) VALUES (?,?,?,?,?)");
  for (const [index, account] of accounts.entries()) {
    const key = index ? "B" : "A";
    const put = (kind, cacheKey, value) => insert.run(account.scope, account.id, kind, cacheKey, JSON.stringify(value));
    const messages = [
      ["target", "fixture", "2026-10-15", false],
      ["sender", "decoy", "2026-10-15", false],
      ["older", "fixture", "2026-01-12", false],
      ["archive", "fixture", "2026-10-15", true],
    ].map(([keyPart, sender, date, starred]) => {
      const id = key + keyPart;
      const from = sender + "@example.test";
      const subject = "Probe " + key + " " + keyPart;
      const item = { id, from, subject, date, unread: false, starred, sentAtMs: Date.parse(date+"T10:30Z"), snippet:"Private synthetic body " + id,
        reply: { recipient: from, subject: "Re: " + subject, thread: "thread" + id, parent: "<"+id+"@example.test>", references: [] } };
      put("body", id, {...item, plainText:item.snippet, attachments:[]});
      return item;
    });
    put("page", "20:", {items:messages.slice(0,3), nextCursor:null});
    put("page", "label:Label_Archive:20:", {items:messages.slice(3), nextCursor:null});
    put("labels", "", [{id:"INBOX", name:"Inbox", type:"system"}, {id:"Label_Archive",name:"Archive",type:"user"}]);
  }
  db.exec("COMMIT");
  console.log("Seeded synthetic mail for two isolated accounts and two labels.");
} finally { db.close(); }
