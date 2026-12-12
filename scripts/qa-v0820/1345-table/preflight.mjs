import {readFileSync as read,writeFileSync as write,openSync,closeSync,existsSync,mkdirSync,readdirSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {WASI} from 'node:wasi';
import assert from 'node:assert/strict';
const home=import.meta.dirname;
const repo=resolve(home,'../../..');
const pin='349609cc4de60c851fc6d17019c60c892b740e0c';
const sha=b=>createHash('sha256').update(b).digest('hex');
const digest=b=>({bytes:b.length,sha256:sha(b)});
const git=path=>execFileSync('git',['show',pin+':'+path],{cwd:repo});
const path='tests/fixtures/devtools-windows-file-tools/table-merge-file-0.1.0-candidate-01';
const pkg=join(repo,path);
const info=JSON.parse(git(path+'-verification.json'));
assert.deepEqual(git(path+'-verification.json'),read(pkg+'-verification.json'));
assert.equal(info.directoryIndexSha256,'b07279a2d8c10034f33bedd25033dca737450cbf7e4190acdf9da1ce6a525917');
assert.equal(sha(JSON.stringify(info.files)),info.directoryIndexSha256);
assert.equal(info.files.length,8);
assert.equal(info.files.reduce((sum,f)=>sum+f.size,0),399286);
assert.deepEqual(readdirSync(pkg,{recursive:true}).filter(f=>lstatSync(join(pkg,f)).isFile()).map(f=>f.replaceAll('\\','/')).sort(),info.files.map(f=>f.path).sort());
for(const f of info.files){
  const blob=read(join(pkg,f.path));
  assert.deepEqual(blob,git(path+'/'+f.path));
  assert.equal(blob.length,f.size); assert.equal(sha(blob),f.sha256);
}
const manifest=JSON.parse(read(join(pkg,'plugin.json')));
const mod=read(join(pkg,'runtime/tools.wasm'));
assert.equal(sha(mod),'55f1cae161693917de9246c173809be2260d1d11d7eeab572a283a115d02981d');
assert.deepEqual(manifest.permissions.required.map(i=>i.name),['resource.read']);
assert.deepEqual(manifest.permissions.optional,[]);
assert.equal(manifest.id,'com.zicode.devtools.table-merge-file');
const caps=['left','inner','append','columns'];
assert.deepEqual(manifest.contributes.capabilities.map(c=>c.id).sort(),caps.map(n=>'devtools.table-merge-file.'+n).sort());
for(const c of manifest.contributes.capabilities){
  assert.equal(c.resourceInputMin,2); assert.equal(c.resourceInputMax,2);
  assert.equal(c.executionProfile,'resource.wasi.table-merge.v1');
}
const json=o=>JSON.stringify(o,(_,x)=>typeof x==='bigint'?JSON.rawJSON(x.toString()):x);
const delimited=(rows,sep=',')=>rows.map(row=>row.map(v=>v===null?'':String(v)).join(sep)+'\n').join('');
const leftHeader=['id','name'], rightHeader=['id','value','note'];
const left=Array.from({length:192},(_,i)=>['key-'+String(i).padStart(3,'0'),'left snapshot'.repeat(5)]);
const right=left.map(([key],i)=>[i%2===0?key:'unmatched-'+i,18446744073709551615n,'data'.repeat(25)]);
right.push(['key-000',-9223372036854775808n,'重复键']);
const appendRight=left.map(([key],i)=>[key,'右表'+String(i).padStart(3,'0')+'甲'.repeat(24)]);
const fields=['id','name','id_right1','value','note'];
const joined=keep=>left.flatMap(l=>{
  const rows=right.filter(r=>r[0]===l[0]);
  return rows.length ? rows.map(r=>[...l,...r]):keep?[[...l,null,null,null]]:[];
});
const src={
 'left.csv':Buffer.from(delimited([leftHeader,...left])),
 'right-equal.json':Buffer.from(json({headers:rightHeader,rows:right.slice(0,left.length)})),
 'right.json':Buffer.from(json({headers:rightHeader,rows:right})),
 'right.tsv':Buffer.from(delimited([leftHeader,...appendRight],'\t')),
 'oversized.csv':Buffer.from('id,name\n1,'+'x'.repeat(65526)+'\n'),
 'old-draft.csv':Buffer.from('id,name\n001,草稿甲\n002,草稿乙\n'),
 'occupied.csv':Buffer.from('unchanged-existing-csv\n'),
 'occupied.json':Buffer.from('{"occupied":true}\n'),
};
assert.equal(src['oversized.csv'].length,65537);
const cases={left:[fields,joined(true)],inner:[fields,joined(false)],append:[leftHeader,[...left,...appendRight]],columns:[fields,left.map((l,i)=>[...l,...right[i]])]};
const dir=join(home,'synthetic');
mkdirSync(dir,{recursive:true});
function preserve(file,b){
 if (!existsSync(file))write(file,b,{flag:'wx'});
 assert.deepEqual(read(file),b,'Changed bytes: '+file);
}
for(const [name,b] of Object.entries(src))preserve(join(dir,name),b);
const bin=process.argv[2];
if(bin){assert.match(process.argv[3]??'',/^[0-9a-f]{64}$/);assert.equal(sha(read(bin)),process.argv[3]);}
const audit={pin,runner:bin?'Windows Studio Worker':'Node WASI ABI only',binarySha256:process.argv[3],directoryIndex:info.directoryIndexSha256,wasm:sha(mod),files:info.files.length,bytes:info.totalBytes,inputs:Object.fromEntries(Object.entries(src).map(([n,b])=>[n,digest(b)])),results:{}};
async function run(mode,raw,format,negative=false){
 const inputs=raw.map((b,i)=>({resourceId:randomUUID(),contentVersion:sha(b),mimeType:i?(format==='json'?'application/json':'text/tab-separated-values'):'text/csv',byteLength:b.length}));
 const options={leftFormat:'csv',rightFormat:format,...(['left','inner'].includes(mode)?{leftKey:'id',rightKey:'id'}:{})};
 const req={pluginId:manifest.id,sceneId:'programming',capabilityId:'devtools.table-merge-file.'+mode,commandId:null,input:options,resourceOutputProfile:manifest.runtime.resourceOutputProfile};
 if(bin){
  const header=Buffer.from(json({profile:manifest.runtime.resourceInputProfile,request:{...req,executionProfile:'resource.wasi.table-merge.v1',workerPath:'',workerKind:'wasi'},resources:inputs,module:{byteLength:mod.length,sha256:sha(mod)}}));
  const n=Buffer.alloc(4);n.writeUInt32LE(header.length);
  const frame=Buffer.concat([Buffer.from('ZIRW\0\0\0\x02'),n,header,mod,...raw]);
  const job=spawnSync(bin,['--zicode-plugin-worker'],{input:frame,timeout:15000,windowsHide:true,maxBuffer:1500000});
  assert.ifError(job.error);
  if(negative){assert.equal(job.status,1);const err=JSON.parse(job.stdout);assert.equal(err.ok,false);assert.equal(err.error,'resource_input_too_large');return err.error;}
  assert.equal(job.status,0,job.stdout.subarray(0,180).toString());
  const b=job.stdout;assert.equal(b.subarray(0,8).toString(),'ZIWO\0\0\0\x01');
  let cursor=12+b.readUInt32LE(8);const hdr=JSON.parse(b.subarray(12,cursor));
  assert.equal(hdr.profile,req.resourceOutputProfile);
  const files=hdr.resources.map((r,i)=>{let f=b.subarray(cursor,cursor+r.byteLength);cursor+=r.byteLength;assert.equal(sha(f),r.contentVersion);assert.equal(r.index,i);assert.equal(r.mimeType,['text/csv','application/json'][i]);return f;});
  assert.equal(cursor,b.length);return [hdr.result,files];
 }
 const stdin=join(home,'abi-stdin.json'), stdout=join(home,'abi-stdout.json');
 write(stdin,json({...req,resourceInputProfile:manifest.runtime.resourceInputProfile,resources:inputs.map((r,index)=>({index,...r}))}));
 const fdIn=openSync(stdin,'r'),fdOut=openSync(stdout,'w');
 const wasi=new WASI({version:'preview1',stdin:fdIn,stdout:fdOut,returnOnExit:true,args:[],env:{},preopens:{}});
 const out=[];let instance;
 const bytes=(at,count)=>Buffer.from(instance.exports.memory.buffer,at,count);
 try {
  instance=new WebAssembly.Instance(new WebAssembly.Module(mod),{
   ...wasi.getImportObject(),
   zicode_resource_input_draft1:{size:i=>BigInt(raw[i].length),read(i,offset,at,count){return raw[i].copy(bytes(at,count),0,Number(offset),Number(offset)+count);}},
   zicode_resource_output_draft1:{
    create(mime,len){assert.equal(mime,[23,28][out.length]);assert.ok(len<=262144n);out.push({len:Number(len),b:Buffer.alloc(0)});return out.length-1;},
    write(i,at,count){assert.ok(!out[i].sealed&&count>0&&count<=65536);out[i].b=Buffer.concat([out[i].b,bytes(at,count)]);return count;},
    finish(i){assert.equal(out[i].len,out[i].b.length);out[i].sealed=true;return 0;}
   }
  });
  assert.equal(wasi.start(instance),0);
 } finally {closeSync(fdIn);closeSync(fdOut);}
 assert.ok(out.every(r=>r.sealed));return [JSON.parse(read(stdout)),out.map(r=>r.b)];
}
for(const [mode,[headers,rows]] of Object.entries(cases)){
 const fmt=mode==='append'?'tsv':'json';
 const raw=[src['left.csv'],src[mode==='columns'?'right-equal.json':'right.'+fmt]];
 assert.ok(raw.every(b=>b.length>8192&&b.length<=65536));
 const expected=[Buffer.from(delimited([headers,...rows])),Buffer.from(json({headers,rows}))];
 const [result,got]=await run(mode,raw,fmt);
 assert.equal(result.ok,true,json(result));assert.equal(result.data.outputRows,rows.length);
 assert.deepEqual(result.data.sourceByteCounts,raw.map(b=>b.length));
 assert.equal(got.length,2);
 for(const [i,b] of got.entries()){
   const first=b.findIndex((v,j)=>v!==expected[i][j]);assert.ok(b.equals(expected[i]),json({mode,i,first,sample:b.toString('utf8',Math.max(0,first-20),first+90),expected:expected[i].toString('utf8',Math.max(0,first-20),first+90)}));
   preserve(join(dir,mode+'.expected.'+(i?'json':'csv')),expected[i]);
 }
 audit.results[mode]={rows:rows.length,csv:digest(got[0]),json:digest(got[1])};
}
const [rejected,none]=await run('columns',[src['left.csv'],src['right.json']],'json');
assert.equal(rejected.ok,false);assert.equal(rejected.error.code,'TABLE_MERGE_FAILED');assert.equal(none.length,0);audit.unequalRows={error:rejected.error.code,resources:none.length};
if(bin)audit.oversized=await run('left',[src['oversized.csv'],src['right.json']],'json',true);
for(const [name,b] of Object.entries(src))assert.deepEqual(read(join(dir,name)),b);
write(join(home,bin?'worker-report.json':'abi-report.json'),JSON.stringify(audit,null,2)+'\n');console.log(audit);
