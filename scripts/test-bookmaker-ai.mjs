import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { createAiService, validateRequest } from './bookmaker-ai-service.mjs';
import { repairEvidence, validateRepairPlan, applyRepairPlan } from '../book-ai-repair.mjs';
import { buildHostedRuntime, runtimeFiles } from './build-hosted-ai-runtime.mjs';
import { createHash } from 'node:crypto';

const project=fileURLToPath(new URL('../',import.meta.url)),exec=promisify(execFile);
const book=[{id:'first',title:'First',blocks:[{type:'heading',level:2,text:'First'},{type:'paragraph',text:'Keep this.'},{type:'image',assetId:'a'}]},{id:'second',title:'Second',blocks:[{type:'heading',level:2,text:'Second'},{type:'heading',level:3,text:'Details'},{type:'table',columns:['A'],rows:[['B']]},{type:'paragraph',statBlock:'s',text:'Protected'}]}];
const plan={status:'ready',summary:'Move the image and clarify the subsection.',moves:[{blockId:'E1B3',toEntryId:'E2',beforeBlockId:'E2B2',reason:'Belongs to second'}],headingEdits:[{blockId:'E2B2',level:4,title:'Details',reason:'Subsection'}],issues:[]};
async function temp(t){const root=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(root,'bookmaker-ai-test-'));t.after(async()=>{if(path.dirname(await fs.realpath(dir))===root&&path.basename(dir).startsWith('bookmaker-ai-test-'))await fs.rm(dir,{recursive:true,force:true});});return dir;}
const wait=async(service,id)=>{for(let i=0;i<300;i++){const s=await service.status(id);if(!['running','pending'].includes(s.status))return s;await new Promise(r=>setTimeout(r,30));}throw Error('Timed out waiting for mock AI job.');};

test('validates consent, provider modes, and model names without allowing command parameters',()=>{
  for(const mode of ['gpt','claude','both'])assert.equal(validateRequest({kind:'prepare',mode,consented:true,source:'## Test\nBody',gptModel:'gpt-6-luna',claudeModel:'sonnet'}).mode,mode);
  assert.throws(()=>validateRequest({kind:'prepare',mode:'both',source:'## Test'}));
  assert.throws(()=>validateRequest({kind:'prepare',mode:'gpt',consented:true,source:'## Test',gptModel:'foo; echo bad'}));
});
test('repair preserves all body blocks and rejects out-of-scope, stat-block, and navigation changes',()=>{
  const evidence=repairEvidence(book,'book',0),changes=validateRepairPlan(evidence,plan),result=applyRepairPlan(book,evidence,plan);
  assert.equal(changes.length,2);assert.deepEqual(result[0].blocks,book[0].blocks.slice(0,2));assert.equal(result[1].blocks[1],book[0].blocks[2]);assert.equal(result[1].blocks[2].level,4);assert.equal(result[1].blocks.at(-1),book[1].blocks.at(-1));assert.equal(result.flatMap(e=>e.blocks).length,book.flatMap(e=>e.blocks).length);
  assert.throws(()=>validateRepairPlan(repairEvidence(book,'entry',0),plan));
  for(const patch of [{...plan,moves:[{...plan.moves[0],blockId:'E2B4'}]},{...plan,moves:[{...plan.moves[0],beforeBlockId:'E2B1'}]},{...plan,headingEdits:[{...plan.headingEdits[0],blockId:'E1B1'}]},{...plan,moves:[{...plan.moves[0],beforeBlockId:'E2B4'}]}])assert.throws(()=>validateRepairPlan(evidence,patch));
});
test('companion stages each mode in a private workspace and publishes the selected validated stage',async t=>{
  const store=await temp(t),seen=[];
  const run=async({args})=>{
    const opt=k=>args[args.indexOf(k)+1],root=opt('-WorkspaceRoot'),job=opt('-JobId'),mode=opt('-Mode');seen.push(mode);
    const call=async(...a)=>JSON.parse((await exec(process.execPath,[path.join(project,'scripts','ai-structure-v2.mjs'),...a,'--root',root,'--job',job])).stdout);
    const prepared=await call('prepare'),chunks=JSON.parse(await fs.readFile(path.join(prepared.inputDir,'chunks.json'),'utf8'));
    const body={sourceSha256:prepared.job.sourceSha256,status:'ready',bookPurpose:'Fixture',architecture:`${mode} plan`,coverage:chunks.map(c=>({chunk:c.id,summary:'Fixture reviewed'})),headingEdits:[],insertions:[],moves:[],issues:[],reviewSummary:'Mock test'};
    const stages=mode==='both'?['claude','gpt-independent','gpt-final']:mode==='gpt'?['gpt-independent']:['claude'];
    for(const stage of stages){const candidate=path.join(root,stage+'.json');await fs.writeFile(candidate,JSON.stringify(body));await call('accept','--stage',stage,'--plan',candidate,'--workflow',prepared.workflow);}
    await call('publish','--mode',mode,'--workflow',prepared.workflow);
  };
  const service=createAiService({store,processRunner:run});
  for(const mode of ['gpt','claude','both']){
    const submitted=await service.submit({kind:'prepare',mode,consented:true,source:'## Fixture\nKeep this body.\n',title:'Independent fixture'});
    const state=await wait(service,submitted.id);assert.equal(state.status,'ready',state.error);
    const result=JSON.parse(await fs.readFile(path.join(service.jobDir(submitted.id),'result.json'),'utf8'));assert.equal(result.markdown,'## Fixture\nKeep this body.\n');assert.equal(result.summary,`${mode} plan`);
  }
  assert.deepEqual(seen,['gpt','claude','both']);
});
test('focused dual repair sends scoped evidence and validates the final proposal',async t=>{
  const store=await temp(t),seen=[];
  const service=createAiService({store,processRunner:async({args})=>{
    const opt=k=>args[args.indexOf(k)+1],provider=opt('-Provider'),dir=opt('-InputDirectory');seen.push(provider);
    if(provider==='gpt')assert.ok(await fs.access(path.join(dir,'previous-proposal.json')).then(()=>true,()=>false));
    const request=JSON.parse(await fs.readFile(path.join(dir,'request.json'),'utf8'));await fs.writeFile(opt('-Candidate'),JSON.stringify({...plan,sourceSha256:request.sourceSha256}));
  }});
  const job=await service.submit({kind:'repair',mode:'both',consented:true,instruction:'Move the image to Second',evidence:repairEvidence(book,'book',0),title:'Fixture'});
  const s=await wait(service,job.id);assert.equal(s.status,'ready',s.error);assert.deepEqual(seen,['claude','gpt']);
  const result=JSON.parse(await fs.readFile(path.join(service.jobDir(job.id),'result.json'),'utf8'));assert.equal(result.changes.length,2);
  await service.submit({kind:'repair',mode:'both',consented:true,instruction:'Move the image to Second',evidence:repairEvidence(book,'book',0),title:'Fixture'});assert.deepEqual(seen,['claude','gpt']);
});
test('companion rejects external hosts, origins, missing tokens, and private file reads',async()=>{
  const service=createAiService();
  const query=(url,headers={},method='GET')=>new Promise(resolve=>{const req=Readable.from([]);Object.assign(req,{url,method,headers:{host:'127.0.0.1:5510',...headers}});const res={headers:{},setHeader(key,value){this.headers[key]=value;},writeHead(code){this.code=code;},end(data){resolve({code:this.code,data,headers:this.headers});}};service.server.emit('request',req,res);});
  assert.equal((await query('/api/bookmaker-ai/status',{host:'evil.example'})).code,403);
  assert.equal((await query('/api/bookmaker-ai/status',{origin:'https://evil.example'})).code,403);
  assert.equal((await query('/api/bookmaker-ai/diagnostics')).code,403);
  assert.equal((await query('/api/bookmaker-ai/jobs',{'x-bookmaker-token':service.token},'POST')).code,403);
  assert.equal((await query('/ai-preprocess/manifest.json')).code,404);
  assert.equal((await query('/bookmaker.html')).code,200);
  assert.equal((await query('/api/bookmaker-ai/status')).code,200);
  for(const origin of ['http://127.0.0.1:5501','http://localhost:5500']){
    const status=await query('/api/bookmaker-ai/status',{origin});
    assert.equal(status.code,200);assert.equal(status.headers['Access-Control-Allow-Origin'],origin);assert.equal(JSON.parse(status.data).token,service.token);
    const options=await query('/api/bookmaker-ai/jobs',{origin,'access-control-request-private-network':'true'},'OPTIONS');
    assert.equal(options.code,204);assert.equal(options.headers['Access-Control-Allow-Origin'],origin);
  }
  assert.equal((await query('/api/bookmaker-ai/status',{origin:'http://127.0.0.1:9999'})).code,403);
  const hosted=await query('/api/bookmaker-ai/status',{origin:'https://alighasem1404.github.io'});
  assert.equal(hosted.code,200);assert.equal(JSON.parse(hosted.data).pairingRequired,true);assert.equal(JSON.parse(hosted.data).token,undefined);
  assert.equal((await query('/api/bookmaker-ai/jobs',{origin:'https://evil.example'},'OPTIONS')).code,403);
});

test('hosted Bookmaker must pair explicitly; the origin-scoped token persists across restart and can be revoked',async t=>{
  const store=await temp(t),origin='https://alighasem1404.github.io';
  let service=createAiService({store,diagnose:async()=>({gpt:{installed:true,signedIn:true}})});
  const query=(endpoint,headers={},method='GET',body)=>new Promise(resolve=>{
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);Object.assign(req,{url:'/api/bookmaker-ai'+endpoint,method,headers:{host:'127.0.0.1:5510',origin,...(body?{'content-type':'application/json'}:{}),...headers}});
    const res={headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(code){this.code=code;},end(data){resolve({code:this.code,data:data?JSON.parse(data):null,headers:this.headers});}};service.server.emit('request',req,res);
  });
  const first=await query('/status');assert.equal(first.data.pairingRequired,true);assert.equal(first.data.token,undefined);
  assert.equal((await query('/diagnostics',{'x-bookmaker-token':service.token})).code,403);
  assert.equal((await query('/pair',{},'POST',{code:'WRONG',consented:true})).code,403);
  const paired=await query('/pair',{},'POST',{code:service.getPairingCode(),consented:true});assert.equal(paired.code,200);assert.notEqual(paired.data.token,service.token);
  const key=paired.data.token,auth={'x-bookmaker-token':key};assert.equal((await query('/status',auth)).data.paired,true);assert.equal((await query('/diagnostics',auth)).code,200);
  assert.equal((await query('/pairing-code',auth)).code,403);
  assert.equal((await query('/diagnostics',{...auth,origin:'https://untrusted.example'})).code,403);
  assert.equal((await query('/diagnostics',{...auth,origin:'http://127.0.0.1:5501'})).code,403);
  service=createAiService({store,diagnose:async()=>({gpt:{installed:true}})});
  assert.equal((await query('/status',auth)).data.paired,true);assert.equal((await query('/diagnostics',auth)).code,200);
  assert.equal((await query('/unpair',auth,'POST',{})).code,200);assert.equal((await query('/diagnostics',auth)).code,403);assert.equal((await query('/status',auth)).data.pairingRequired,true);
});

test('hosted installer publishes only the minimal runtime with exact checksums, never books or application UI',async t=>{
  const dir=await temp(t),version=await buildHostedRuntime(dir),manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'));
  assert.equal(manifest.version,version);assert.deepEqual(manifest.files.map(x=>x.path),runtimeFiles);
  for(const f of manifest.files){assert.equal(createHash('sha256').update(await fs.readFile(path.join(dir,'files',f.path))).digest('hex'),f.sha256);assert.ok(!/bookmaker\.html|\/jobs\/|\/output\/|Test text|books\//.test(f.path));}
  assert.ok(await fs.access(path.join(dir,'install.ps1')).then(()=>true,()=>false));
});

test('Windows PowerShell stages the hosted runtime and restart launcher without touching read-only automatic variables',async t=>{
  if(process.platform!=='win32'){t.skip('Windows PowerShell installer test');return;}
  const dir=await temp(t),source=path.join(dir,'published'),target=path.join(dir,'installed');
  const version=await buildHostedRuntime(source),installer=path.join(project,'scripts','install-hosted-ai.ps1');
  assert.deepEqual(await fs.readFile(path.join(source,'install.ps1')),await fs.readFile(installer));
  const command=['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',installer,'-StageOnly','-SourceDirectory',source,'-InstallDirectory',target];
  const first=await exec('powershell.exe',command);assert.match(first.stdout,/Staged and verified all runtime files/);
  for(const file of runtimeFiles)assert.deepEqual(await fs.readFile(path.join(target,'versions',version,file)),await fs.readFile(path.join(source,'files',file)));
  const launcher=await fs.readFile(path.join(target,'Start-Bookmaker-AI.cmd'),'utf8');assert.match(launcher,/BOOKMAKER_AI_STORE=%~dp0data/);assert.ok(launcher.includes(`versions\\${version}\\scripts\\setup-bookmaker-ai.ps1`));
  assert.ok(await fs.access(path.join(target,'data')).then(()=>true,()=>false));
  // Re-running staging must reuse the verified files, not require a new setup.
  await exec('powershell.exe',command);
  const verified=await exec('powershell.exe',['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',installer,'-VerifyOnly','-SourceDirectory',source]);assert.match(verified.stdout,/Nothing installed/);
});

test('Windows PowerShell accepts successful Codex login text on stderr and rejects actual failed login probes',async t=>{
  if(process.platform!=='win32'){t.skip('Windows PowerShell native stderr test');return;}
  const result=await exec('powershell.exe',['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',path.join(project,'scripts','setup-bookmaker-ai.ps1'),'-VerifyAuthHandling']);
  assert.match(result.stdout,/Subscription probes passed/);
});

test('failed provider output is surfaced in job diagnostics, excluding ANSI and credentials',async t=>{
  const store=await temp(t);
  const service=createAiService({store,processRunner:async({logPath})=>{
    const attempt=path.join(path.dirname(logPath),'runner','attempt');await fs.mkdir(attempt,{recursive:true});
    await fs.writeFile(path.join(attempt,'provider.log'),'\x1b[31mERROR: Codex failed to start: mock sandbox error\x1b[0m\nBearer ABCDEFG123456\n');
    await fs.writeFile(logPath,'\x1b[31mMock wrapper error\x1b[0m');throw Error('Provider process stopped');
  }});
  const job=await service.submit({kind:'prepare',mode:'gpt',consented:true,source:'## Fixture\nOriginal body.\n',title:'Failure test'});
  const s=await wait(service,job.id);assert.equal(s.status,'failed');assert.match(s.providerDiagnostic.text,/Codex failed to start/);assert.doesNotMatch(s.providerDiagnostic.text,/\x1b|ABCDEFG123456/);assert.doesNotMatch(s.log,/\x1b/);
});
