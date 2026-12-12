import {strict as assert} from "node:assert";

import {createHash} from "node:crypto";
import {existsSync,readFileSync,readdirSync,lstatSync,mkdirSync,writeFileSync,copyFileSync,constants} from "node:fs";
import {join,dirname,resolve,relative} from "node:path";
import {PaperTradingLedger} from "../../../extensions/finance/paper-trading.ts";
const base=import.meta.dirname;
const mode=process.argv[2];
assert(["stage","verify"].includes(mode));
const read=path=>readFileSync(path,"utf8");
const sha=b=>createHash("sha256").update(b).digest("hex");
const digest=file=>sha(readFileSync(file));
const rows=[];
const cases=["A","B"];
const relativeFile=join("system","scenes",sha("finance").slice(0,32),"agent","finance","paper-accounts.json");
for (const key of cases) {
  const profile=join(base,"profile-"+key);
  const seed=join(base,"seed-"+key,"paper-accounts.json");
  if(!existsSync(seed)) {
    assert.equal(mode,"stage");mkdirSync(dirname(seed));
    let count=0;
    const ledger=new PaperTradingLedger({filePath:seed,now:()=>new Date("2026-12-01T08:00:00Z"),createId:()=>key+"-"+(++count)});
    for (const i of [1,2,3]){
      const {id}=ledger.createAccount({name:i===3?"独立账户-"+key:"同名模拟账户",initialCash:10000+i});
      const symbol="SYN-"+key+"-"+i;
      ledger.placeLimitOrder({accountId:id,symbol,side:"buy",quantity:1,limitPrice:20,feeBps:0});
      ledger.processLimitOrders({accountId:id,quotes:[{symbol,price:10,asOf:"2026-12-01T08:01:00Z",source:"Synthetic"}]});
      ledger.placeLimitOrder({accountId:id,symbol,side:"buy",quantity:2,limitPrice:8,feeBps:0});
    }
  }
  const target=join(profile,relativeFile);
  if(mode!=="check"){
    for(let dir=dirname(target);dir!==base;dir=dirname(dir)) {
      assert(!relative(base,dir).startsWith(".."));
      if(existsSync(dir))assert(lstatSync(dir).isDirectory());
    }
    const marker=join(profile,"profile.json");
    assert(lstatSync(marker).isFile());
    assert.equal(read(marker),'{"schemaVersion":1,"kind":"zicode-isolated-desktop"}\n');
    if(mode==="stage" && !existsSync(target)){
      mkdirSync(dirname(target),{recursive:true});
      copyFileSync(seed,target,constants.COPYFILE_EXCL);
    }
    assert(lstatSync(target).isFile() && lstatSync(target).nlink===1);
    assert.equal(digest(target),digest(seed));
  }
  const file=mode==="check"?seed:target;
  const before=digest(file);
  const reader=new PaperTradingLedger({filePath:file});
  const accounts=reader.listAccounts();
  assert.equal(accounts.length,3);assert.equal(accounts[0].name,accounts[1].name);assert.notEqual(accounts[1].name,accounts[2].name);
  assert.equal(new Set(accounts.map(a=>a.id)).size,3);
  for (const [idx,a] of accounts.entries()){
    const d=reader.getAccount(a.id);
    assert.deepEqual(d.orders.map(o=>o.status),["filled","pending"]);
    assert.equal(d.fills.length,1);assert.equal(d.orders[0].fillId,d.fills[0].id);assert.equal(d.fills[0].symbol,"SYN-"+key+"-"+(idx+1));
  }
  assert.equal(digest(file),before);
  rows.push({key,sha256:before,accounts:accounts.length,orders:6,fills:3});
}
writeFileSync(join(base,mode+".json"),JSON.stringify(rows,null,2),{flag:"wx"});
