import http from 'node:http';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { makeContext } from './ai-structure-v2.mjs';
import { validateRepairPlan } from '../book-ai-repair.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const api = '/api/bookmaker-ai';
const hash = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const readJson = async file => JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const exists = async p => fs.access(p).then(()=>true,()=>false);
const exec = promisify(execFile);
const error = (message, code=400) => Object.assign(new Error(message), { statusCode:code });
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/;
const validId = /^[a-f0-9]{24}$/;
const modes = ['gpt','claude','both'];
export const hostedOrigin='https://alighasem1404.github.io';
const selectedProviders = mode => mode === 'both' ? ['claude','gpt'] : [mode];
const powershell = ['-NoProfile','-NonInteractive'];
const publicFiles = new Set(['bookmaker.html','index.html','styles.css','app.js','app-version.js','book-contents.js','book-editing.js','book-field-ids.js','book-reprocessing.js','book-restore.js','book-stat-restore.js','book-archive.js','image-recovery.js','image-viewer.js','pdf-import.js','reader.js','book-format.schema.json','book-ai.js','book-ai-repair.mjs','Test text/Euphoria Demo.txt','books/euphoria-demo/conversion.json','books/euphoria-demo/book.json','books/euphoria-demo/book-fa.json','vendor/jszip-3.10.1/jszip.min.js','vendor/jszip-3.10.1/LICENSE.markdown']);
const types = { '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.txt':'text/plain; charset=utf-8' };
async function atomicJson(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(tmp,json(value),{mode:0o600,flag:'wx'});
  try{
    // Windows can temporarily lock the old state file while the browser polls.
    // Retry the atomic rename; never remove the last good checkpoint first.
    for(let i=0;;i++){
      try{await fs.rename(tmp,file);return;}
      catch(e){if(i>=9||!['EPERM','EACCES','EBUSY'].includes(e.code))throw e;await new Promise(r=>setTimeout(r,30*(i+1)));}
    }
  }finally{if(await exists(tmp))await fs.unlink(tmp);}
}

export function validateRequest(body) {
  if (!body || !modes.includes(body.mode) || !['prepare','repair'].includes(body.kind)) throw error('Invalid AI mode or task.');
  const settings = { kind:body.kind, mode:body.mode, claudeModel:body.claudeModel || '', gptModel:body.gptModel || '' };
  for (const model of [settings.claudeModel,settings.gptModel]) if (typeof model !== 'string' || (model && !modelPattern.test(model))) throw error('Invalid model ID.');
  if (body.consented !== true) throw error('Confirm sending the selected book material to the chosen AI provider(s).');
  if (body.kind === 'prepare') {
    if (typeof body.source !== 'string' || !body.source.trim() || Buffer.byteLength(body.source)>8*1024*1024) throw error('Import a Markdown source of at most 8 MB.');
    return { ...settings, source:body.source, sourceSha256:hash(body.source), title:String(body.title || 'Book').slice(0,200) };
  }
  if (typeof body.instruction!=='string' || !body.instruction.trim() || body.instruction.length>5000 || !Array.isArray(body.evidence) || !body.evidence.length) throw error('Enter an instruction and select book entries.');
  const entryIds=new Set(), blockIds=new Set();
  for(const e of body.evidence){
    if(!e || typeof e.title!=='string' || !/^E[1-9]\d*$/.test(e.id) || entryIds.has(e.id) || !Array.isArray(e.blocks)) throw error('Invalid selected entry.');
    entryIds.add(e.id);
    for(const b of e.blocks){if(!b || !new RegExp(`^${e.id}B[1-9]\\d*$`).test(b.id) || blockIds.has(b.id) || !b.data || typeof b.data.type!=='string') throw error('Invalid selected block.');blockIds.add(b.id);}
  }
  const serialized=JSON.stringify(body.evidence);
  if (Buffer.byteLength(serialized)>8*1024*1024) throw error('Selected content exceeds 8 MB; choose a smaller scope.');
  return {...settings,instruction:body.instruction.trim(),evidence:body.evidence,sourceSha256:hash(serialized),title:String(body.title||'Book').slice(0,200)};
}

async function probe(command,args,timeout=12000) {
  try { const r=await exec(command,args,{windowsHide:true,timeout,maxBuffer:1024*1024});return {ok:true,text:String(r.stdout)+'\n'+String(r.stderr)}; }
  catch(e){return {ok:false,text:String(e.stdout||'')+'\n'+String(e.stderr||''),missing:e.code==='ENOENT'};}
}
export async function diagnostics() {
  const pwsh=await probe('pwsh',[...powershell,'-Command','$PSVersionTable.PSVersion.ToString()']);
  const winget=process.platform==='win32' ? await probe('winget',['--version']) : {ok:false};
  const requirements={node:{installed:true,version:process.version},pwsh:{installed:pwsh.ok,version:pwsh.text.trim().slice(0,70)},winget:{installed:winget.ok}};
  for(const provider of ['claude','gpt']){
    const command=provider==='claude'?'claude':'codex';
    const installed=pwsh.ok ? await probe('pwsh',[...powershell,'-Command',`$c=Get-Command ${command} -ErrorAction SilentlyContinue; if (!$c) { exit 1 }; & ${command} --version; exit $LASTEXITCODE`]) : {ok:false,text:''};
    let signedIn=false;
    if(installed.ok){const auth=await probe('pwsh',[...powershell,'-Command',provider==='claude'?'& claude auth status; exit $LASTEXITCODE':'& codex login status; exit $LASTEXITCODE']);if(provider==='claude'){try{signedIn=auth.ok&&JSON.parse(auth.text.trim()).authMethod==='claude.ai';}catch{}}else signedIn=auth.ok&&/Logged in using ChatGPT/i.test(auth.text);}
    requirements[provider]={installed:installed.ok,version:installed.text.trim().split(/\r?\n/)[0]?.slice(0,100)||'',signedIn,apiKeySet:Boolean(process.env[provider==='claude'?'ANTHROPIC_API_KEY':'OPENAI_API_KEY'])};
  }
  return requirements;
}

async function stageWorkspace(dir, request) {
  const root=path.join(dir,'workspace','ai-preprocess'), jobId='book-'+request.sourceSha256.slice(0,16), sourceDir=path.join(root,'jobs',jobId);
  await fs.mkdir(sourceDir,{recursive:true});
  for(const name of ['STRUCTURE-REVIEW-V2.md','STRUCTURE-PLAN-SCHEMA.json']) await fs.copyFile(path.join(project,'ai-preprocess',name),path.join(root,name));
  for(const name of ['MD_TO_WEB_POLICY.md','BOOK_FORMAT.md']) await fs.copyFile(path.join(project,name),path.join(root,'..',name));
  const job={id:jobId,relative:'book.md',sourceSha256:request.sourceSha256,lineCount:request.source.split(/\r\n|\n|\r/).length,headingCount:0};
  const ctx=makeContext(job,Buffer.from(request.source),[]), outline=ctx.anchors.filter(a=>a.kind==='heading').map(a=>({line:a.line,old:a.text,level:a.level,title:a.title,protected:a.protected}));
  job.headingCount=outline.length;
  await fs.writeFile(path.join(sourceDir,'source.md'),request.source,{flag:'wx'});
  await fs.writeFile(path.join(sourceDir,'job.json'),json(job));
  await fs.writeFile(path.join(sourceDir,'outline.json'),json(outline));
  await fs.writeFile(path.join(root,'manifest.json'),json([job]));
  return {root,jobId};
}
function modelArgs(request){return [...(request.claudeModel?['-ClaudeModel',request.claudeModel]:[]),...(request.gptModel?['-GptModel',request.gptModel]:[])];}
async function scanUsage(dir){
  const total={gptTokens:0,claudeInput:0,claudeCacheCreated:0,claudeCacheRead:0,claudeOutput:0,recordedCalls:0};
  async function walk(p){for(const f of await fs.readdir(p,{withFileTypes:true})){const q=path.join(p,f.name);if(f.isDirectory()){if(!['inputs','workspace-source'].includes(f.name))await walk(q);continue;}if(f.name==='provider.log'){const s=await fs.readFile(q,'utf8');const matches=[...s.matchAll(/tokens used\s*\r?\n\s*([\d,]+)/gi)];if(matches.length){total.gptTokens+=Number(matches.at(-1)[1].replaceAll(',',''));total.recordedCalls++;}}else if(f.name==='response.txt'){try{const u=(await readJson(q)).usage;if(u){total.claudeInput+=u.input_tokens||0;total.claudeCacheCreated+=u.cache_creation_input_tokens||0;total.claudeCacheRead+=u.cache_read_input_tokens||0;total.claudeOutput+=u.output_tokens||0;total.recordedCalls++;}}catch{}}}}
  await walk(dir);return total;
}
const cleanLog=s=>String(s).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\bBearer\s+[A-Za-z0-9._~-]+/gi,'Bearer [redacted]').replace(/sk-[A-Za-z0-9_-]{12,}/g,'[redacted]');
async function latestProviderDiagnostic(dir){
  let latest=null;
  async function walk(p){for(const f of await fs.readdir(p,{withFileTypes:true})){const q=path.join(p,f.name);if(f.isDirectory()){if(f.name!=='inputs')await walk(q);}else if(f.name==='provider.log'){const s=await fs.stat(q);if(!latest||s.mtimeMs>latest.mtime){latest={file:q,mtime:s.mtimeMs,size:s.size};}}}}
  await walk(dir);
  if(!latest)return null;
  const handle=await fs.open(latest.file,'r');let tail;
  try{const size=Math.min(latest.size,32*1024),bytes=Buffer.alloc(size);const r=await handle.read(bytes,0,size,latest.size-size);tail=cleanLog(bytes.subarray(0,r.bytesRead).toString('utf8'));}finally{await handle.close();}
  const lines=tail.split(/\r?\n/).filter(x=>x.trim()&&x.length<=1200),errors=lines.filter(x=>/error|failed|denied|limit|unavailable|timeout|timed out|not supported|not found|exception|invalid|unable|blocked/i.test(x));
  return {path:path.relative(dir,latest.file),text:(errors.length?errors.slice(-15):lines.slice(-10)).map(x=>x.slice(0,550)).join('\n')||'Provider did not write a readable diagnostic.'};
}

export function createAiService({store=process.env.BOOKMAKER_AI_STORE||path.join(project,'ai-preprocess','local-ai'),port=5510,processRunner,diagnose=diagnostics,reportPairing=()=>{}}={}){
  const token=randomBytes(32).toString('hex'),origin=`http://127.0.0.1:${port}`,active=new Map();
  // Only the Git checkout's known local development origins may connect.
  // A hosted site or arbitrary origin must never receive the local CLI token.
  const trustedOrigins=new Set([origin,'http://127.0.0.1:5500','http://127.0.0.1:5501','http://localhost:5500','http://localhost:5501',hostedOrigin]);
  const extra=process.env.BOOKMAKER_AI_FRONTEND_ORIGIN;
  if(extra && /^http:\/\/(127\.0\.0\.1|localhost):\d{4,5}$/.test(extra))trustedOrigins.add(extra);
  // A hosted site must prove explicit user pairing; never reveal the local
  // token to a remote origin. The separate paired key persists on this PC.
  const pairingFile=path.join(store,'hosted-pairing.json');
  let pairingCode=randomBytes(5).toString('hex').toUpperCase(),failures=[],pairingBusy=false;
  const formatCode=()=>pairingCode.slice(0,5)+'-'+pairingCode.slice(5);
  async function hostedKey(){try{const p=await readJson(pairingFile);return p.origin===hostedOrigin&&/^[a-f0-9]{64}$/.test(p.token)?p.token:null;}catch{return null;}}
  async function pair(body){
    failures=failures.filter(t=>Date.now()-t<60000);
    if(failures.length>=5)throw error('Too many attempts. Wait one minute and check the code in the local terminal.',429);
    if(pairingBusy)throw error('Pairing in progress.',409);
    const code=String(body?.code||'').replace(/[^a-zA-Z0-9]/g,'').toUpperCase();
    if(body?.consented!==true||code!==pairingCode){failures.push(Date.now());throw error('Incorrect pairing code. Check the companion terminal.',403);}
    pairingBusy=true;
    try{const key=randomBytes(32).toString('hex');await fs.mkdir(store,{recursive:true});await atomicJson(pairingFile,{origin:hostedOrigin,token:key});pairingCode=randomBytes(5).toString('hex').toUpperCase();failures=[];reportPairing(formatCode());return key;}finally{pairingBusy=false;}
  }
  const jobDir=id=>{if(!validId.test(id))throw error('Invalid job ID.');return path.join(store,'jobs',id);};
  async function saveState(dir,state){await atomicJson(path.join(dir,'state.json'),state);}
  async function runChild(id,command,args,dir,logPath){
    if(active.get(id)?.cancelled)throw new Error('Cancelled');
    if(processRunner)return processRunner({id,command,args,dir,logPath});
    const child=spawn(command,args,{cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const record=active.get(id);if(record)record.child=child;
    const output=createWriteStream(logPath,{flags:'a'});child.stdout.pipe(output,{end:false});child.stderr.pipe(output,{end:false});
    await new Promise((resolve,reject)=>{child.once('error',e=>{output.end();reject(e);});child.once('close',code=>{output.end(()=>code===0?resolve():reject(new Error(`Local process stopped (exit ${code}). See its progress log.`)));});});
  }
  async function finishPreparation(id,dir,request){
    const ws=path.join(dir,'workspace','ai-preprocess'),jobId='book-'+request.sourceSha256.slice(0,16);
    const runsDir=path.join(ws,'v2','jobs',jobId,'runs');
    let workflow='';if(await exists(runsDir)){const dirs=await fs.readdir(runsDir,{withFileTypes:true});workflow=dirs.find(f=>f.isDirectory()&&/^[a-f0-9]{16}$/.test(f.name))?.name||'';}
    const args=[...powershell,'-File',path.join(project,'scripts','run-ai-structure.ps1'),'-WorkspaceRoot',ws,'-JobId',jobId,'-Mode',request.mode,...modelArgs(request),...(workflow?['-ResumeWorkflow',workflow]:[])];
    await runChild(id,'pwsh',args,project,path.join(dir,'progress.log'));
    const output=path.join(ws,'v2','output');const markdown=await fs.readFile(path.join(output,'book.web.md'),'utf8'),review=await fs.readFile(path.join(output,'book.review.md'),'utf8');
    const runs=await fs.readdir(runsDir);const run=workflow||runs.find(x=>/^[a-f0-9]{16}$/.test(x));
    const stage=request.mode==='both'?'gpt-final':request.mode==='gpt'?'gpt-independent':'claude';
    const stageDir=path.join(runsDir,run,'stages',stage),receipt=await readJson(path.join(stageDir,'accepted.json')),plan=await readJson(path.join(stageDir,receipt.planHash,'plan.json'));
    return {kind:'prepare',sourceSha256:request.sourceSha256,markdown,review,issues:plan.issues||[],summary:plan.architecture||'Validated structural candidate'};
  }
  async function finishRepair(id,dir,request){
    let prior=null;
    for(const provider of selectedProviders(request.mode)){
      const providerDir=path.join(dir,'repair',provider);await fs.mkdir(providerDir,{recursive:true});
      let plan=null;
      for(const attempt of (await fs.readdir(providerDir)).sort().reverse()){
        try{const candidate=await readJson(path.join(providerDir,attempt,'candidate.json'));if(candidate.sourceSha256!==request.sourceSha256)continue;validateRepairPlan(request.evidence,candidate);plan=candidate;break;}catch{}
      }
      if(!plan){const attempt=path.join(providerDir,randomUUID()),inputs=path.join(attempt,'inputs');await fs.mkdir(inputs,{recursive:true});
        await fs.writeFile(path.join(inputs,'request.json'),json({sourceSha256:request.sourceSha256,instruction:request.instruction,entries:request.evidence}));
        await fs.copyFile(path.join(project,'ai-preprocess','BOOK-REPAIR-SCHEMA.json'),path.join(inputs,'BOOK-REPAIR-SCHEMA.json'));
        if(prior)await fs.writeFile(path.join(inputs,'previous-proposal.json'),json(prior));
        const candidate=path.join(attempt,'candidate.json'),model=provider==='claude'?request.claudeModel:request.gptModel;
        await fs.appendFile(path.join(dir,'progress.log'),`\n${provider}: reviewing selected blocks\n`);
        await runChild(id,'pwsh',[...powershell,'-File',path.join(project,'scripts','bookmaker-ai-cli.ps1'),'-Provider',provider,'-InputDirectory',inputs,'-Candidate',candidate,...(model?['-Model',model]:[])],project,path.join(dir,'progress.log'));
        plan=await readJson(candidate);if(plan.sourceSha256!==request.sourceSha256)throw error('Repair candidate refers to a different snapshot.');validateRepairPlan(request.evidence,plan);
      }
      prior=plan;
    }
    return {kind:'repair',sourceSha256:request.sourceSha256,plan:prior,changes:validateRepairPlan(request.evidence,prior),issues:prior.issues,summary:prior.summary};
  }
  async function start(id,dir,request){
    if(active.has(id))return;
    if(active.size)throw error('Another local AI job is running. Finish or cancel it first.',409);
    if(await exists(path.join(dir,'result.json')))return;
    active.set(id,{child:null,cancelled:false});await saveState(dir,{status:'running',updatedAt:Date.now()});
    void(async()=>{try{const result=request.kind==='prepare'?await finishPreparation(id,dir,request):await finishRepair(id,dir,request);if(active.get(id)?.cancelled)throw new Error('Cancelled');await fs.writeFile(path.join(dir,'result.json'),json(result),{flag:'wx'});await saveState(dir,{status:'ready',updatedAt:Date.now(),usage:await scanUsage(dir)});}catch(e){await saveState(dir,{status:active.get(id)?.cancelled?'cancelled':'failed',error:e.message,updatedAt:Date.now(),usage:await scanUsage(dir).catch(()=>null)});}finally{active.delete(id);}})();
  }
  async function submit(body){const request=validateRequest(body),id=hash(JSON.stringify(request)).slice(0,24),dir=jobDir(id);await fs.mkdir(dir,{recursive:true});if(!await exists(path.join(dir,'request.json'))){if(request.kind==='prepare')await stageWorkspace(dir,request);await fs.writeFile(path.join(dir,'request.json'),json(request),{flag:'wx'});}await start(id,dir,request);return{id,sourceSha256:request.sourceSha256};}
  async function status(id){const dir=jobDir(id);if(!await exists(path.join(dir,'request.json')))throw error('Unknown job.',404);const req=await readJson(path.join(dir,'request.json'));let s=await readJson(path.join(dir,'state.json')).catch(()=>({status:'pending'}));if(s.status==='running'&&!active.has(id))s={status:'interrupted',error:'Service restarted. Resume to reuse saved work.'};const log=await fs.readFile(path.join(dir,'progress.log'),'utf8').catch(()=> '');const providerDiagnostic=['failed','interrupted'].includes(s.status)?await latestProviderDiagnostic(dir).catch(()=>null):null;return{id,kind:req.kind,title:req.title,mode:req.mode,sourceSha256:req.sourceSha256,...s,log:cleanLog(log).slice(-10000),providerDiagnostic};}
  async function install(body){
    if(body.confirmed!==true||process.platform!=='win32')throw error('Windows installation requires explicit confirmation.');
    const commands={pwsh:['winget',['install','--id','Microsoft.PowerShell','--exact','--accept-package-agreements','--accept-source-agreements']],claude:['winget',['install','--id','Anthropic.ClaudeCode','--exact','--accept-package-agreements','--accept-source-agreements']],gpt:['pwsh',[...powershell,'-Command','& npm install -g @openai/codex; exit $LASTEXITCODE']]};
    if(!Object.hasOwn(commands,body.requirement))throw error('Unsupported installer.');
    if(active.size)throw error('Wait for the active job to finish.',409);
    const [command,args]=commands[body.requirement];const id=hash(`install:${body.requirement}:${Date.now()}`).slice(0,24),dir=jobDir(id);await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'request.json'),json({kind:'install',title:`Install ${body.requirement}`,mode:'setup'}));active.set(id,{child:null,cancelled:false});await saveState(dir,{status:'running'});
    void(async()=>{try{await runChild(id,command,args,project,path.join(dir,'progress.log'));await saveState(dir,{status:'ready',message:'Installation finished. Restart the companion if PATH changed, then check diagnostics.'});}catch(e){await saveState(dir,{status:'failed',error:e.message});}finally{active.delete(id);}})();return{id};
  }
  async function bodyJson(req){if(!String(req.headers['content-type']||'').includes('application/json'))throw error('Expected JSON.');let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>12*1024*1024)throw error('Request too large.',413);parts.push(chunk);}try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw error('Invalid JSON.');}}
  const send=(res,code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
  const server=http.createServer(async(req,res)=>{try{
    if(req.headers.host!==`127.0.0.1:${port}`)throw error('Local companion only.',403);
    const url=new URL(req.url,origin),pathname=decodeURIComponent(url.pathname);
    if(pathname.startsWith(api+'/')){
      const caller=req.headers.origin;
      if(caller&&!trustedOrigins.has(caller))throw error('Cross-origin request rejected.',403);
      if(caller){
        res.setHeader('Access-Control-Allow-Origin',caller);
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type, X-Bookmaker-Token');
        if(req.headers['access-control-request-private-network']==='true')res.setHeader('Access-Control-Allow-Private-Network','true');
      }
      if(req.method==='OPTIONS'){if(!caller||!trustedOrigins.has(caller))throw error('Origin required.',403);res.writeHead(204);return res.end();}
      const hosted=caller===hostedOrigin;
      if(req.method==='GET'&&pathname===api+'/status'){
        if(hosted){const key=await hostedKey();const paired=Boolean(key&&req.headers['x-bookmaker-token']===key);return send(res,200,{connected:true,version:2,paired,pairingRequired:!paired,platform:process.platform});}
        return send(res,200,{connected:true,version:2,token,platform:process.platform});
      }
      if(req.method==='POST'&&pathname===api+'/pair'){
        if(!hosted)throw error('Pairing is for the approved hosted Bookmaker only.',403);
        return send(res,200,{paired:true,token:await pair(await bodyJson(req))});
      }
      const expected=hosted?await hostedKey():token;
      if(!expected||req.headers['x-bookmaker-token']!==expected)throw error('Companion token required.',403);
      if(req.method==='GET'&&pathname===api+'/pairing-code'){
        if(hosted)throw error('Pairing code is available only to the local setup terminal.',403);
        return send(res,200,{code:formatCode()});
      }
      if(req.method==='POST'&&(!caller||!trustedOrigins.has(caller)))throw error('Trusted local browser origin required.',403);
      if(req.method==='POST'&&pathname===api+'/unpair'){
        if(!hosted)throw error('Not a hosted pairing.',403);await bodyJson(req);await fs.unlink(pairingFile);pairingCode=randomBytes(5).toString('hex').toUpperCase();reportPairing(formatCode());return send(res,200,{paired:false});
      }
      if(req.method==='GET'&&pathname===api+'/diagnostics')return send(res,200,await diagnose());
      if(req.method==='POST'&&pathname===api+'/jobs')return send(res,202,await submit(await bodyJson(req)));
      if(req.method==='POST'&&pathname===api+'/install')return send(res,202,await install(await bodyJson(req)));
      const match=pathname.match(/^\/api\/bookmaker-ai\/jobs\/([a-f0-9]{24})(?:\/(result|resume|cancel))?$/);
      if(match){const[,id,action]=match,dir=jobDir(id);
        if(req.method==='GET'&&!action)return send(res,200,await status(id));
        if(req.method==='GET'&&action==='result')return send(res,200,await readJson(path.join(dir,'result.json')));
        if(req.method==='POST'&&action==='resume'){const request=await readJson(path.join(dir,'request.json'));if(!['prepare','repair'].includes(request.kind))throw error('Only AI jobs can resume.');if((await bodyJson(req)).consented!==true)throw error('Confirm resume.');await start(id,dir,request);return send(res,202,{id});}
        if(req.method==='POST'&&action==='cancel'){await bodyJson(req);const item=active.get(id);if(item){item.cancelled=true;if(item.child){if(process.platform==='win32')await probe('taskkill.exe',['/PID',String(item.child.pid),'/T','/F']);else item.child.kill('SIGTERM');}}return send(res,200,{id});}
      }throw error('Unknown companion endpoint.',404);
    }
    if(req.method!=='GET'&&req.method!=='HEAD')throw error('Not found.',404);
    const name=pathname==='/'?'bookmaker.html':pathname.slice(1);
    if(!publicFiles.has(name))throw error('Not found.',404);
    const bytes=await fs.readFile(path.join(project,name));res.writeHead(200,{'Content-Type':types[path.extname(name)]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(req.method==='HEAD'?undefined:bytes);
  }catch(e){send(res,e.statusCode|| (e.code==='ENOENT'?404:500),{error:e.message});}});
  return {server,submit,status,token,origin,active,jobDir,getPairingCode:formatCode};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const port=Number(process.env.BOOKMAKER_AI_PORT||5510);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port.');
  if(Number(process.versions.node.split('.')[0])<24)throw Error('Node.js 24 or newer is required.');
  const service=createAiService({port,reportPairing:code=>console.log(`New one-time hosted pairing code: ${code}`)});service.server.listen(port,'127.0.0.1',()=>{const url=`${service.origin}/bookmaker.html`;console.log(`Bookmaker AI service: ${service.origin}`);console.log(`Hosted Bookmaker: ${hostedOrigin}/TTRPGIR/bookmaker.html`);console.log(`One-time hosted pairing code: ${service.getPairingCode()} (enter this only in your Bookmaker AI panel)`);if(process.argv.includes('--open')&&process.platform==='win32'){const browser=spawn('explorer.exe',[url],{detached:true,stdio:'ignore'});browser.on('error',()=>console.log(`Open ${url} manually.`));browser.unref();}});
}
