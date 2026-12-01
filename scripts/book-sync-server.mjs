// ChatGPT -> Bookmaker revision bridge. This service transfers files and
// feedback only; it never invokes an AI provider or local coding agent.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const project=fileURLToPath(new URL('../',import.meta.url));
const idPattern=/^[a-f0-9]{32}$/;
const keyPattern=/^[a-f0-9]{64}$/;
const prefix='/sync/v1';
const maxFile=8*1024*1024, maxSessionBytes=64*1024*1024, maxRevisions=30, maxFeedback=100, ttl=30*24*60*60*1000;
const sha=value=>createHash('sha256').update(value).digest('hex');
const json=value=>JSON.stringify(value,null,2)+'\n';
const exists=async file=>fs.access(file).then(()=>true,()=>false);
const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const problem=(message,status=400)=>Object.assign(new Error(message),{statusCode:status});
const safeEqual=(digest,key)=>typeof digest==='string'&&typeof key==='string'&&keyPattern.test(key)&&keyPattern.test(digest)&&timingSafeEqual(Buffer.from(digest,'hex'),Buffer.from(sha(key),'hex'));
async function atomicJson(file,value){
  const tmp=file+'.'+randomUUID().slice(0,12)+'.tmp';await fs.writeFile(tmp,json(value),{flag:'wx',mode:0o600});
  try{for(let i=0;;i++){try{await fs.rename(tmp,file);return;}catch(e){if(i>=8||!['EPERM','EACCES','EBUSY'].includes(e.code))throw e;await new Promise(r=>setTimeout(r,30*(i+1)));}}}
  finally{if(await exists(tmp))await fs.unlink(tmp);}
}
function decodeMarkdown(bytes){
  if(!Buffer.isBuffer(bytes))bytes=Buffer.from(bytes);
  if(!bytes.length||bytes.length>maxFile)throw problem('Markdown revision must be between 1 byte and 8 MB.');
  let markdown;try{markdown=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw problem('Revision must be valid UTF-8 Markdown.');}
  if(!markdown.trim()||markdown.includes('\u0000'))throw problem('Revision must be nonempty text, not a binary file.');
  return markdown;
}
export function validateFileReference(refs){
  if(!Array.isArray(refs)||refs.length!==1)throw problem('Attach exactly one generated Markdown or text file from the conversation.');
  const ref=refs[0];
  if(!ref||typeof ref.name!=='string'||!/^.{1,220}\.(?:md|markdown|txt)$/i.test(ref.name)||/[\\/\x00-\x1f]/.test(ref.name))throw problem('Use a Markdown (.md, .markdown) or text (.txt) file.');
  let url;try{url=new URL(ref.download_link);}catch{throw problem('The action needs a valid ChatGPT file reference.');}
  // OpenAI's documented action-file endpoint. No arbitrary fetch URL,
  // redirects, credentials, local addresses or nonstandard ports.
  if(url.protocol!=='https:'||url.hostname!=='files.oaiusercontent.com'||url.port||url.username||url.password||url.hash)throw problem('Only the documented ChatGPT conversation-file download host is accepted.');
  return {name:ref.name,url:url.href};
}
async function downloadChatFile(url){
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(25000)}).catch(()=>{throw problem('Could not retrieve the ChatGPT file. Ask ChatGPT to publish a fresh file reference.',502);});
  if(!response.ok)throw problem('ChatGPT file download expired or failed. Publish a fresh reference.',502);
  if(Number(response.headers.get('content-length')||0)>maxFile)throw problem('Revision exceeds 8 MB.',413);
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>maxFile)throw problem('Revision exceeds 8 MB.',413);chunks.push(Buffer.from(chunk));}
  return Buffer.concat(chunks);
}

export function actionSchema(publicUrl){
  const syncCode={type:'string',description:'The private Bookmaker chat sync code supplied by the user. Keep it in this conversation; do not share it elsewhere.'};
  const integer={type:'integer'},str={type:'string'},bool={type:'boolean'};
  const revision={type:'object',properties:{version:integer,filename:str,sha256:str,bytes:integer,createdAt:integer,note:str}};
  const feedbackItem={type:'object',properties:{id:integer,revision:integer,entry:str,text:str,createdAt:integer}};
  const reply=(description,properties)=>({description,content:{'application/json':{schema:{type:'object',properties}}}});
  return {openapi:'3.1.0',info:{title:'Bookmaker Chat Sync',version:'1.0.0',description:'Publish edited Markdown and read review feedback in a private Bookmaker session. No AI compute on this server.'},servers:[{url:publicUrl.replace(/\/$/,'')}],paths:{
    [`${prefix}/actions/publish`]:{post:{operationId:'publishBookmakerRevision',summary:'Publish one complete edited Markdown file',description:'After the user approves the revision, send the actual generated .md/.txt file from this conversation to Bookmaker. Use the latest revision number as baseRevision (0 for the first file). Do not paste a giant Markdown string.', 'x-openai-isConsequential':true,requestBody:{required:true,content:{'application/json':{schema:{type:'object',additionalProperties:false,required:['syncCode','baseRevision','openaiFileIdRefs'],properties:{syncCode,baseRevision:{type:'integer',minimum:0},note:{type:'string',maxLength:1000},openaiFileIdRefs:{type:'array',items:{type:'string'},minItems:1,maxItems:1,description:'Exactly one complete edited Markdown or TXT file generated by Code Interpreter or attached in this conversation.'}}}}}},responses:{'200':reply('Published revision number and SHA-256',{published:bool,latestRevision:integer,revision,note:str}),'409':reply('Stale base revision; read the current status first',{error:str})}}},
    [`${prefix}/actions/feedback`]:{post:{operationId:'readBookmakerFeedback',summary:'Read the active revision and user feedback',description:'Read the user’s Bookmaker feedback and current revision number before further editing. Does not alter any book.', 'x-openai-isConsequential':false,requestBody:{required:true,content:{'application/json':{schema:{type:'object',additionalProperties:false,required:['syncCode'],properties:{syncCode,afterId:{type:'integer',minimum:0,description:'Only return feedback after this ID, if supplied.'}}}}}},responses:{'200':reply('Session title, latest revision and feedback list',{title:str,latestRevision:integer,latestFile:{anyOf:[revision,{type:'null'}]},feedback:{type:'array',items:feedbackItem},hasMore:bool,expiresAt:integer})}}}
  }};
}

export function createBookSync({store=process.env.BOOK_SYNC_STORE||path.join(project,'book-sync-data'),publicUrl=process.env.BOOK_SYNC_PUBLIC_URL||'http://127.0.0.1:5520',createKey=process.env.BOOK_SYNC_CREATE_KEY||'',fetchFile=downloadChatFile,now=Date.now,extraOrigins=[]}={}){
  const root=path.resolve(store),locks=new Map(),creations=new Map();
  const origins=new Set(['https://alighasem1404.github.io','http://127.0.0.1:5500','http://127.0.0.1:5501','http://localhost:5500','http://localhost:5501','http://127.0.0.1:5510',...extraOrigins]);
  const sessionDir=id=>{if(!idPattern.test(id||''))throw problem('Invalid session.',404);return path.join(root,id);};
  const expiry=()=>now()+ttl;
  async function locked(id,fn){
    const previous=locks.get(id)||Promise.resolve();let release;const gate=new Promise(r=>{release=r;});const queue=previous.catch(()=>{}).then(()=>gate);locks.set(id,queue);await previous.catch(()=>{});
    try{return await fn();}finally{release();if(locks.get(id)===queue)locks.delete(id);}
  }
  async function load(id){try{const s=await readJson(path.join(sessionDir(id),'session.json'));if(s.expiresAt<=now())throw problem('Session expired.',410);return s;}catch(e){if(e.code==='ENOENT')throw problem('Session not found.',404);throw e;}}
  async function owner(id,key){const s=await load(id);if(!safeEqual(s.ownerHash,key))throw problem('Invalid browser session credential.',403);return s;}
  function chatCredentials(code){const m=String(code||'').match(/^([a-f0-9]{32})\.([a-f0-9]{64})$/);if(!m)throw problem('Enter the Bookmaker chat sync code.',403);return {id:m[1],key:m[2]};}
  async function chat(code){const {id,key}=chatCredentials(code),s=await load(id);if(!safeEqual(s.chatHash,key))throw problem('Invalid chat sync code.',403);return s;}
  const view=s=>({id:s.id,title:s.title,latestRevision:s.revisions.at(-1)?.version||0,revisions:s.revisions,feedback:s.feedback,expiresAt:s.expiresAt});
  async function createSession(title,client='local'){
    const recent=(creations.get(client)||[]).filter(time=>now()-time<3600000);if(recent.length>=8)throw problem('Session creation limit reached. Try again later.',429);
    await fs.mkdir(root,{recursive:true});
    // Expired session directories are cleaned on creation; no arbitrary path
    // can be supplied to removal. User can also explicitly delete a session.
    const dirs=await fs.readdir(root,{withFileTypes:true});
    let count=0;for(const item of dirs){if(!item.isDirectory()||!idPattern.test(item.name))continue;try{const d=sessionDir(item.name),s=await readJson(path.join(d,'session.json'));if(path.dirname(d)===root&&s.expiresAt<=now()&&!locks.has(item.name)){await fs.rm(d,{recursive:true,force:true});continue;}}catch{}count++;}
    if(count>=200)throw problem('The sync service has reached its prototype session capacity.',503);
    const id=randomBytes(16).toString('hex'),ownerToken=randomBytes(32).toString('hex'),chatToken=randomBytes(32).toString('hex'),dir=sessionDir(id);
    await fs.mkdir(dir,{mode:0o700});
    const s={id,title:String(title||'Untitled book').trim().slice(0,160)||'Untitled book',ownerHash:sha(ownerToken),chatHash:sha(chatToken),createdAt:now(),expiresAt:expiry(),revisions:[],feedback:[]};
    await atomicJson(path.join(dir,'session.json'),s);recent.push(now());creations.set(client,recent);
    return {...view(s),ownerToken,chatCode:`${id}.${chatToken}`};
  }
  async function publish(body){
    const s=await chat(body?.syncCode),ref=validateFileReference(body?.openaiFileIdRefs);
    if(!Number.isInteger(body.baseRevision)||body.baseRevision<0)throw problem('Provide the latest base revision number.');
    // Fetch only after authentication and initial limits; never persist the expiring signed URL.
    if(s.revisions.length>=maxRevisions)throw problem('Revision limit reached. Create a new session or delete this one.',413);
    const bytes=await fetchFile(ref.url),markdown=decodeMarkdown(bytes),digest=sha(Buffer.from(markdown,'utf8'));
    return locked(s.id,async()=>{
      const current=await chat(body.syncCode),last=current.revisions.at(-1),base=last?.version||0;
      if(last?.sha256===digest)return {published:false,revision:last,latestRevision:base,note:'Identical revision already received.'};
      if(base!==body.baseRevision)throw problem(`Version conflict: current revision is ${base}. Read feedback before publishing again.`,409);
      const size=Buffer.byteLength(markdown,'utf8');if(current.revisions.length>=maxRevisions||current.revisions.reduce((sum,r)=>sum+r.bytes,0)+size>maxSessionBytes)throw problem('Session revision storage limit reached.',413);
      const revision={version:base+1,filename:ref.name,sha256:digest,bytes:size,createdAt:now(),note:String(body.note||'').slice(0,1000)};
      const target=path.join(sessionDir(current.id),`revision-${revision.version}.md`);
      if(await exists(target)){if(!(await fs.readFile(target)).equals(Buffer.from(markdown)))throw problem('Incomplete previous write conflicts with this revision. Contact the service owner.',409);}else await fs.writeFile(target,markdown,{flag:'wx',mode:0o600});
      current.revisions.push(revision);current.expiresAt=expiry();await atomicJson(path.join(sessionDir(current.id),'session.json'),current);
      return {published:true,revision,latestRevision:revision.version};
    });
  }
  async function addFeedback(id,key,body){return locked(id,async()=>{const s=await owner(id,key);const text=typeof body?.text==='string'?body.text.trim():'';if(!text||text.length>5000)throw problem('Feedback must contain 1–5000 characters.');if(!Number.isInteger(body.revision)||body.revision<0||body.revision>(s.revisions.at(-1)?.version||0))throw problem('Invalid feedback revision.');if(s.feedback.length>=maxFeedback)throw problem('Feedback limit reached. Start a new session.',413);const item={id:s.feedback.length+1,revision:body.revision,entry:String(body.entry||'').slice(0,250),text,createdAt:now()};s.feedback.push(item);s.expiresAt=expiry();await atomicJson(path.join(sessionDir(id),'session.json'),s);return item;});}
  async function feedback(body){const s=await chat(body?.syncCode),after=Number.isInteger(body.afterId)&&body.afterId>=0?body.afterId:0;return {title:s.title,latestRevision:s.revisions.at(-1)?.version||0,latestFile:s.revisions.at(-1)||null,feedback:s.feedback.filter(f=>f.id>after).slice(0,10),hasMore:s.feedback.filter(f=>f.id>after).length>10,expiresAt:s.expiresAt};}
  async function getRevision(id,key,version){const s=await owner(id,key),r=s.revisions.find(x=>x.version===version);if(!r)throw problem('Revision not found.',404);const markdown=decodeMarkdown(await fs.readFile(path.join(sessionDir(id),`revision-${version}.md`)));if(sha(Buffer.from(markdown))!==r.sha256)throw problem('Stored revision checksum mismatch.',500);return {...r,markdown};}
  async function remove(id,key){return locked(id,async()=>{await owner(id,key);const dir=sessionDir(id);if(path.dirname(dir)!==root)throw problem('Invalid session path.');await fs.rm(dir,{recursive:true,force:true});return {deleted:true};});}
  async function bodyJson(req){if(!String(req.headers['content-type']||'').includes('application/json'))throw problem('Expected JSON request.');const parts=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>64*1024)throw problem('Request too large.',413);parts.push(chunk);}try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw problem('Invalid JSON.');}}
  const send=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(data));};
  const server=http.createServer(async(req,res)=>{try{
    const pathname=new URL(req.url,'http://sync.invalid').pathname,origin=req.headers.origin;
    if(origin&&!origins.has(origin))throw problem('Browser origin not allowed.',403);
    if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization');res.setHeader('Access-Control-Allow-Methods','GET, POST, DELETE, OPTIONS');if(req.headers['access-control-request-private-network']==='true')res.setHeader('Access-Control-Allow-Private-Network','true');}
    if(req.method==='OPTIONS'){if(!origin)throw problem('Origin required.',403);res.writeHead(204);return res.end();}
    if(req.method==='GET'&&pathname==='/health')return send(res,200,{service:'bookmaker-chat-sync',version:1,requiresInvite:!!createKey});
    if(req.method==='GET'&&pathname==='/openapi.json')return send(res,200,actionSchema(publicUrl));
    if(req.method==='GET'&&pathname==='/privacy'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end('Bookmaker Chat Sync stores the Markdown revisions and feedback explicitly submitted to private sessions. Session keys control access; no AI inference or account credentials are stored. Sessions expire after 30 days of inactivity and can be deleted by their owner. Expired files are cleared when new sessions are created. The service operator controls its hosting and backups.');}
    if(req.method==='POST'&&pathname===`${prefix}/actions/publish`)return send(res,200,await publish(await bodyJson(req)));
    if(req.method==='POST'&&pathname===`${prefix}/actions/feedback`)return send(res,200,await feedback(await bodyJson(req)));
    if(req.method==='POST'&&pathname===`${prefix}/sessions`){if(!origin||!origins.has(origin))throw problem('Use Bookmaker to create a private session.',403);const body=await bodyJson(req);if(body.consented!==true)throw problem('Confirm private cloud storage before creating a session.');if(createKey&&(typeof body.invite!=='string'||!timingSafeEqual(Buffer.from(sha(body.invite),'hex'),Buffer.from(sha(createKey),'hex'))))throw problem('Enter the private pilot access code supplied by the Bookmaker owner.',403);return send(res,201,await createSession(body.title,req.socket?.remoteAddress||'local'));}
    const m=pathname.match(/^\/sync\/v1\/sessions\/([a-f0-9]{32})(?:\/(feedback|revisions)(?:\/(\d+))?)?$/);
    if(m){const[,id,action,version]=m,key=String(req.headers.authorization||'').replace(/^Bearer /,'');
      if(!origin||!origins.has(origin))throw problem('Use the authorized Bookmaker browser.',403);
      if(req.method==='GET'&&!action)return send(res,200,view(await owner(id,key)));
      if(req.method==='GET'&&action==='revisions'&&version)return send(res,200,await getRevision(id,key,Number(version)));
      if(req.method==='POST'&&action==='feedback'&&!version)return send(res,201,await addFeedback(id,key,await bodyJson(req)));
      if(req.method==='DELETE'&&!action)return send(res,200,await remove(id,key));
    }
    throw problem('Not found.',404);
  }catch(e){send(res,e.statusCode||500,{error:e.statusCode?e.message:'Local sync service failed. Contact its owner.'});}});
  return {server,createSession,publish,feedback,addFeedback,getRevision,owner,remove};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const port=Number(process.env.PORT||5520),host=process.env.BOOK_SYNC_BIND||'127.0.0.1';
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid port.');
  if(host!=='127.0.0.1'&&!/^https:\/\//.test(process.env.BOOK_SYNC_PUBLIC_URL||''))throw Error('Hosted service requires its public HTTPS URL.');
  if(host!=='127.0.0.1'&&(process.env.BOOK_SYNC_CREATE_KEY||'').length<16)throw Error('Hosted pilot requires BOOK_SYNC_CREATE_KEY of at least 16 characters.');
  const sync=createBookSync();
  sync.server.on('error',error=>{
    if(error.code==='EADDRINUSE')console.error(`Port ${port} is already in use. If Bookmaker Chat Sync is already running, keep that window open and click Check now in Bookmaker. Otherwise close the conflicting application or ask the project owner to resolve the port conflict.`);
    else console.error(`Bookmaker Chat Sync could not start at ${host}:${port}: ${error.message}`);
    process.exitCode=1;
  });
  sync.server.listen(port,host,()=>console.log(`Bookmaker Chat Sync listening at ${host}:${port}; no model calls.`));
}
