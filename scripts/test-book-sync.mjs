import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBookSync, validateFileReference, actionSchema } from "./book-sync-server.mjs";
import { Readable } from "node:stream";

const demo=await fs.readFile(new URL("../Test text/Euphoria Demo.txt",import.meta.url));
const ref=(name="Demo.md",url="https://files.oaiusercontent.com/file-demo?sig=mock")=>[{name,id:"file-demo",mime_type:"text/markdown",download_link:url}];
const origin="https://alighasem1404.github.io";
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"book-sync-test-"));
  t.after(async()=>{if(path.dirname(root)===path.resolve(os.tmpdir())&&path.basename(root).startsWith("book-sync-test-"))await fs.rm(root,{recursive:true,force:true});});
  let source=demo,clock=Date.now(),downloads=0;
  const sync=createBookSync({store:root,publicUrl:"https://sync.example.com",now:()=>clock,fetchFile:async()=>{downloads++;return source;}});
  return {sync,root,setSource:bytes=>{source=Buffer.from(bytes);},advance:ms=>{clock+=ms;},get downloads(){return downloads;}};
}
// Exercise actual HTTP routing without opening a port or calling a provider.
async function http(sync,method,url,{body,token,from=origin}={}){
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);
  req.method=method;req.url=url;req.headers={...(from?{origin:from}:{}),...(token?{authorization:"Bearer "+token}:{}),...(body!==undefined?{"content-type":"application/json"}:{})};req.socket={remoteAddress:"127.0.0.1"};
  return new Promise((resolve,reject)=>{
    const headers={};let status;
    const res={setHeader:(k,v)=>{headers[k.toLowerCase()]=v;},writeHead:(code,extra={})=>{status=code;Object.assign(headers,extra);return res;},end(data){try{resolve({status,headers,body:data&&String(data).startsWith("{")?JSON.parse(data):data});}catch(e){reject(e);}}};
    sync.server.emit("request",req,res);
  });
}
test("complete Demo transfer, feedback and versioned revisions via HTTP routes",async t=>{
  const f=await fixture(t),{sync}=f;
  const create=await http(sync,"POST","/sync/v1/sessions",{body:{title:"Demo",consented:true}});
  assert.equal(create.status,201);const s=create.body,base="/sync/v1/sessions/"+s.id;
  const publish=(n)=>http(sync,"POST","/sync/v1/actions/publish",{body:{syncCode:s.chatCode,baseRevision:n,openaiFileIdRefs:ref()},from:null});
  assert.equal((await http(sync,"GET",base,{token:s.ownerToken})).body.latestRevision,0);
  const first=await publish(0);assert.equal(first.status,200);assert.equal(first.body.latestRevision,1);
  const received=await http(sync,"GET",base+"/revisions/1",{token:s.ownerToken});
  assert.equal(received.status,200);assert.deepEqual(Buffer.from(received.body.markdown),demo);
  assert.equal((await publish(0)).body.published,false,"Duplicate transfer is idempotent");
  const sent=await http(sync,"POST",base+"/feedback",{token:s.ownerToken,body:{revision:1,entry:"Introduction",text:"Separate the locations."}});
  assert.equal(sent.status,201);
  const feedback=await http(sync,"POST","/sync/v1/actions/feedback",{body:{syncCode:s.chatCode},from:null});
  assert.equal(feedback.body.feedback[0].text,"Separate the locations.");assert.equal(feedback.body.latestRevision,1);
  f.setSource(Buffer.concat([demo,Buffer.from("\n## New section\nOriginal text moved here.\n")]));
  assert.equal((await publish(0)).status,409);assert.equal((await publish(1)).body.latestRevision,2);
  assert.deepEqual(Buffer.from((await http(sync,"GET",base+"/revisions/1",{token:s.ownerToken})).body.markdown),demo);
  assert.equal((await http(sync,"GET",base+"/revisions/2",{token:s.ownerToken})).body.markdown.endsWith("Original text moved here.\n"),true);
  const stored=await fs.readFile(path.join(f.root,s.id,"session.json"),"utf8");
  assert.ok(!stored.includes(s.ownerToken)&&!stored.includes(s.chatCode)&&!stored.includes("sig=mock"));
  assert.equal((await http(sync,"DELETE",base,{token:s.ownerToken})).status,200);
  assert.equal((await http(sync,"GET",base,{token:s.ownerToken})).status,404);
});
test("unauthorized access, wrong origins, invalid and malformed file references are rejected",async t=>{
  const f=await fixture(t),{sync}=f;
  assert.equal((await http(sync,"POST","/sync/v1/sessions",{body:{consented:true},from:"https://other.example"})).status,403);
  assert.equal((await http(sync,"POST","/sync/v1/sessions",{body:{consented:false}})).status,400);
  const s=await sync.createSession("Private");
  assert.equal((await http(sync,"GET","/sync/v1/sessions/"+s.id,{token:s.chatCode})).status,403);
  assert.equal((await http(sync,"POST","/sync/v1/actions/feedback",{body:{syncCode:s.id+"."+s.ownerToken},from:null})).status,403);
  assert.equal((await http(sync,"GET","/sync/v1/sessions/"+s.id,{token:s.ownerToken,from:"https://other.example"})).status,403);
  const publish=(refs,code=s.chatCode)=>http(sync,"POST","/sync/v1/actions/publish",{body:{syncCode:code,baseRevision:0,openaiFileIdRefs:refs},from:null});
  for(const url of ["http://files.oaiusercontent.com/file","https://example.com/file","https://files.oaiusercontent.com.example.com/file"]){
    assert.equal((await publish(ref("Book.md",url))).status,400);
  }
  assert.equal((await publish(ref("Book.pdf"))).status,400);
  assert.equal((await publish(ref(),"wrong")).status,403);
  assert.equal(f.downloads,0);
  f.setSource(Buffer.from([0,255,252]));assert.equal((await publish(ref())).status,400);
  assert.equal((await sync.owner(s.id,s.ownerToken)).revisions.length,0);
});
test("expired sessions stop serving revisions and are removed on creation",async t=>{
  const f=await fixture(t),s=await f.sync.createSession("Old");
  f.advance(31*24*60*60*1000);
  await assert.rejects(f.sync.owner(s.id,s.ownerToken),{statusCode:410});
  await f.sync.createSession("New");
  await assert.rejects(fs.access(path.join(f.root,s.id)),{code:"ENOENT"});
});
test("GPT action schema uses the documented file reference field",()=>{
  const schema=actionSchema("https://sync.example.com");
  assert.equal(schema.servers[0].url,"https://sync.example.com");
  const publish=schema.paths["/sync/v1/actions/publish"].post;
  assert.equal(publish.operationId,"publishBookmakerRevision");
  assert.equal(publish["x-openai-isConsequential"],true);
  assert.deepEqual(publish.requestBody.content["application/json"].schema.properties.openaiFileIdRefs.items,{type:"string"});
  assert.equal(schema.paths["/sync/v1/actions/feedback"].post.operationId,"readBookmakerFeedback");
  assert.throws(()=>validateFileReference(["file-id"]));
});
test("a hosted pilot can require an owner-supplied creation invitation",async t=>{
  const f=await fixture(t);
  const sync=createBookSync({store:f.root,createKey:"test-private-invite-1234"});
  assert.equal((await http(sync,"GET","/health")).body.requiresInvite,true);
  assert.equal((await http(sync,"POST","/sync/v1/sessions",{body:{title:"Pilot",consented:true,invite:"wrong"}})).status,403);
  assert.equal((await http(sync,"POST","/sync/v1/sessions",{body:{title:"Pilot",consented:true,invite:"test-private-invite-1234"}})).status,201);
});
