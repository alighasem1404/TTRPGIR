(() => {
  const $ai = id => document.getElementById(id);
  const dialog = $ai('aiAssistant');
  if (!dialog) return;
  const settingsKey='ttrpg-book-ai-settings-v1', jobKey='ttrpg-book-ai-job-v1', issuesKey='ttrpg-book-ai-issues-v1', pairingKey='ttrpg-book-ai-hosted-pairing-v1';
  // Live Server keeps the user's existing preview and saved draft on its own
  // origin. Only the explicitly permitted local companion origin is used.
  const liveServer=/^http:\/\/(127\.0\.0\.1|localhost):55(00|01)$/.test(location.origin);
  const companionPage=location.origin==='http://127.0.0.1:5510';
  const testParams=new URLSearchParams(location.search);
  const hosted=(location.origin==='https://alighasem1404.github.io'&&location.pathname.startsWith('/TTRPGIR/'))||(location.protocol==='file:'&&testParams.has('smoke-test')&&testParams.has('hosted-ai-test'));
  const api=liveServer||hosted?'http://127.0.0.1:5510/api/bookmaker-ai':'/api/bookmaker-ai';
  let token='', connected=false, job=null, result=null, timer=null, connectionTimer=null, checking=false, busy=false, undo=null, repairModule=null;
  const readLocal=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))||fallback;}catch{return fallback;}};
  const writeLocal=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{}};
  if(hosted)token=readLocal(pairingKey,'');
  const settings=readLocal(settingsKey,{mode:'gpt',gptModel:'',claudeModel:''});
  $ai('aiMode').value=['gpt','claude','both'].includes(settings.mode)?settings.mode:'gpt';
  $ai('aiGptModel').value=settings.gptModel||'';$ai('aiClaudeModel').value=settings.claudeModel||'';
  job=readLocal(jobKey,null);
  const note=message=>{$ai('aiStatus').textContent=message;};
  const selected=()=>({mode:$ai('aiMode').value,gptModel:$ai('aiGptModel').value.trim(),claudeModel:$ai('aiClaudeModel').value.trim()});
  function syncSettings(){const s=selected();writeLocal(settingsKey,s);$ai('aiGptModelField').hidden=s.mode==='claude';$ai('aiClaudeModelField').hidden=s.mode==='gpt';
    const hostedCommand=`$setup = Join-Path $env:TEMP ('TTRPGIR-AI-'+[guid]::NewGuid()+'.ps1'); Invoke-WebRequest -UseBasicParsing -Uri 'https://alighasem1404.github.io/TTRPGIR/ai-runtime/install.ps1' -OutFile $setup -ErrorAction Stop; & powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $setup -Mode ${s.mode}`;
    $ai('aiStartCommand').textContent=hosted?hostedCommand:`.\\Start-Bookmaker-AI.cmd -Mode ${s.mode}`;
    $ai('aiHostedCommand').value=hostedCommand;
    $ai('aiHostedSetupNote').textContent=hosted?'Use this to set up another Windows computer, or restart the installation.':'Preview of the command shown to users on GitHub Pages. It requires the new hosted build to be deployed before it will work.';
  }
  for(const id of ['aiMode','aiGptModel','aiClaudeModel'])$ai(id).addEventListener('change',syncSettings);
  syncSettings();
  async function request(path,method='GET',body){
    const response=await fetch(api+path,{method,headers:{...(token&&(path!=='/status'||hosted)&&path!=='/pair'?{'X-Bookmaker-Token':token}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),...(path==='/status'?{signal:AbortSignal.timeout(5000)}:{}),cache:'no-store'});
    let data;try{data=await response.json();}catch{throw Error('Local AI companion is not available on this page.');}
    if(!response.ok)throw Error(data.error||`Request failed (${response.status})`);return data;
  }
  function controlState(){
    $ai('aiPrepare').disabled=!connected||busy||!state.source;
    $ai('aiRepair').disabled=!connected||busy||!state.entries.length||!$ai('aiInstruction').value.trim();
    $ai('aiDiagnose').disabled=!connected||busy;
    $ai('aiApply').disabled=!result||busy||Boolean(job?.applied)||result.kind==='repair'&&!result.changes?.length;
    $ai('aiUndo').hidden=!undo;
  }
  $ai('aiInstruction').addEventListener('input',controlState);
  async function connect(force=false){
    if(checking)return;
    clearTimeout(connectionTimer);checking=true;
    const wasConnected=connected;
    $ai('aiConnect').disabled=true;$ai('aiConnect').textContent='Checking…';
    // Do not flicker the green connection indicator during background checks.
    if(!wasConnected||force){$ai('aiConnection').classList.remove('connected');$ai('aiConnection').classList.add('checking');$ai('aiConnectionText').textContent='Checking local AI companion…';}
    try{
      const data=await request('/status');if(!data.connected)throw Error('No companion');
      if(hosted&&data.pairingRequired){
        connected=false;busy=false;token='';writeLocal(pairingKey,'');clearTimeout(timer);$ai('aiConnectionText').textContent='Companion online — pairing required';$ai('aiConnection').classList.remove('connected');$ai('aiConnection').classList.add('pairing');$ai('aiPairPanel').hidden=false;$ai('aiSetupHelp').hidden=true;$ai('aiUnpair').hidden=true;
      }else{
        if(hosted?!data.paired:!data.token)throw Error('Companion requires an update');
        if(!hosted)token=data.token;
        connected=true;$ai('aiConnectionText').textContent=hosted?'Connected & paired to your local AI companion':'Connected to local AI companion';$ai('aiConnection').classList.add('connected');$ai('aiConnection').classList.remove('pairing');$ai('aiSetupHelp').hidden=true;$ai('aiPairPanel').hidden=true;$ai('aiUnpair').hidden=!hosted;
      }
    }catch{
      connected=false;if(!hosted)token='';busy=false;clearTimeout(timer);timer=null;$ai('aiConnectionText').textContent='Offline — local AI companion not reachable';$ai('aiConnection').classList.remove('connected','pairing');$ai('aiSetupHelp').hidden=false;$ai('aiPairPanel').hidden=true;$ai('aiUnpair').hidden=true;
      $ai('aiSetupTitle').textContent=hosted?'One-time AI setup on this computer':'Start the companion from your Git checkout';
      $ai('aiSetupDescription').textContent=hosted?'Copy the command below into Windows PowerShell. It downloads only the small AI runtime, checks and offers to install selected requirements, and starts the service. No Git or second website copy is needed.':'Pull the latest Git version and run the startup command. It checks prerequisites and starts the service. Keep its terminal open.';
      $ai('aiSetupHint').textContent=hosted?'Keep this website open. Allow local network access if your browser asks; when the service starts, enter the pairing code shown in its terminal.':liveServer?'Keep this tab open. Once the startup command is running, this indicator will turn green automatically. No reload or draft transfer is needed.':companionPage?'Start the companion, then this indicator will reconnect automatically.':'Use the local Git checkout or the official hosted Bookmaker.';
      $ai('aiOpenLocal').hidden=hosted||liveServer||companionPage;
    }finally{
      checking=false;$ai('aiConnection').classList.remove('checking');$ai('aiConnect').disabled=false;$ai('aiConnect').textContent='Check connection';$ai('aiConnectionDetail').textContent=`Last checked ${new Date().toLocaleTimeString()}${liveServer||hosted?' · 127.0.0.1:5510':''}`;
      controlState();if(dialog.open)connectionTimer=setTimeout(()=>void connect(),5000);
    }
    if(connected&&job?.id&&(!wasConnected||force))await poll();
  }
  $ai('openAiAssistant').addEventListener('click',()=>{dialog.showModal();note('');controlState();void connect(true);});
  $ai('aiConnect').addEventListener('click',()=>void connect(true));
  $ai('aiCopyStart').addEventListener('click',async()=>{const command=$ai('aiStartCommand').textContent;try{await navigator.clipboard.writeText(command);$ai('aiCopyStart').textContent='Copied';setTimeout(()=>{$ai('aiCopyStart').textContent='Copy command';},1800);}catch{note(`Copy and run the displayed command in Windows PowerShell.`);}});
  $ai('aiCopyHosted').addEventListener('click',async()=>{const field=$ai('aiHostedCommand');try{await navigator.clipboard.writeText(field.value);$ai('aiCopyHosted').textContent='Copied';setTimeout(()=>{$ai('aiCopyHosted').textContent='Copy hosted setup command';},1800);}catch{field.focus();field.select();note('Command selected. Press Ctrl+C to copy it.');}});
  $ai('aiPairButton').addEventListener('click',async()=>{try{const code=$ai('aiPairCode').value.trim();if(!code)throw Error('Enter the code shown in the companion terminal.');if(!confirm('Authorize this hosted Bookmaker to connect to the AI service on this computer?'))return;$ai('aiPairButton').disabled=true;$ai('aiPairStatus').textContent='Pairing…';const r=await request('/pair','POST',{code,consented:true});if(!r.paired||!r.token)throw Error('Pairing unsuccessful.');token=r.token;writeLocal(pairingKey,token);$ai('aiPairCode').value='';$ai('aiPairStatus').textContent='Paired successfully.';await connect(true);}catch(e){$ai('aiPairStatus').textContent=e.message;}finally{$ai('aiPairButton').disabled=false;}});
  $ai('aiUnpair').addEventListener('click',async()=>{try{if(!confirm('Revoke hosted Bookmaker access to the local service?'))return;await request('/unpair','POST',{});token='';writeLocal(pairingKey,'');await connect(true);}catch(e){note(e.message);}});
  dialog.addEventListener('close',()=>{clearTimeout(timer);clearTimeout(connectionTimer);timer=null;connectionTimer=null;});
  const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).map(n=>n.toString(16).padStart(2,'0')).join('');
  const fingerprint=()=>digest(JSON.stringify({source:state.source,book:state.bookPackage,config:state.config,visual:state.visualEdits,palette:state.paletteMode,recovered:[...state.recoveredImages.keys()],bundled:[...state.bundledImages.keys()]}));
  async function module(){return repairModule ||= await import('./book-ai-repair.mjs');}
  function saveJob(value){job=value;writeLocal(jobKey,value);}
  async function start(kind){
    try{
      if(!connected||busy)return;
      if(kind==='prepare'&&!state.source)throw Error('Import the original Markdown first.');
      if(kind==='repair'&&!$ai('aiInstruction').value.trim())throw Error('Describe the correction first.');
      const s=selected(), provider=s.mode==='both'?'Claude and GPT':s.mode==='claude'?'Claude':'GPT';
      if(!confirm(`Send the ${kind==='prepare'?'original Markdown':'selected book content and instruction'} to ${provider} through your local subscription CLI? This consumes subscription usage.`))return;
      busy=true;result=null;$ai('aiReview').hidden=true;note('Starting local review…');controlState();
      const snapshot=await fingerprint(),scope=$ai('aiScope').value,current=state.currentPage;
      const common={...s,kind,title:state.bookPackage?.book?.title||'Book',consented:true};
      let data;
      if(kind==='prepare')data={...common,source:state.source};
      else{const lib=await module();data={...common,evidence:lib.repairEvidence(state.entries,scope,current),instruction:$ai('aiInstruction').value};}
      const accepted=await request('/jobs','POST',data);saveJob({...accepted,kind,snapshot,scope,current});
      note('Review is running on this computer. You can close this dialog and reopen it to see progress.');await poll();
    }catch(e){busy=false;note(e.message);controlState();}
  }
  $ai('aiPrepare').addEventListener('click',()=>void start('prepare'));
  $ai('aiRepair').addEventListener('click',()=>void start('repair'));
  function fmt(n){return Number(n||0).toLocaleString();}
  async function poll(){
    clearTimeout(timer);if(!connected||!job?.id)return;
    try{
      const s=await request(`/jobs/${job.id}`);busy=s.status==='running';
      $ai('aiJob').hidden=false;$ai('aiJobStatus').textContent=`${s.title} · ${s.mode} · ${s.status}${s.error?` — ${s.error}`:''}`;$ai('aiJobLog').textContent=s.log||'';
      $ai('aiProviderDetails').hidden=!s.providerDiagnostic;
      if(s.providerDiagnostic){$ai('aiProviderDetails').open=true;$ai('aiProviderLog').textContent=`${s.providerDiagnostic.path}\n\n${s.providerDiagnostic.text}`;}
      $ai('aiResume').hidden=!['failed','cancelled','interrupted','pending'].includes(s.status)||s.kind==='install';$ai('aiCancel').hidden=!busy;
      $ai('aiUsage').textContent=s.usage?`Recorded usage: GPT ${fmt(s.usage.gptTokens)} tokens; Claude ${fmt(s.usage.claudeOutput)} output, ${fmt(s.usage.claudeCacheRead)} cache-read, ${fmt(s.usage.claudeCacheCreated)} cache-created, ${fmt(s.usage.claudeInput)} input tokens. Provider logs are not exact subscription quota percentages.`:'';
      if(s.status==='ready'&&s.kind!=='install'){
        result=await request(`/jobs/${job.id}/result`);await renderResult();note(job.applied?'Changes applied. Use the saved issue list to request specific corrections.':'Candidate ready. Review it before applying.');
      }else if(s.kind==='install'&&s.status==='ready'){note(s.message||'Installation finished. Check diagnostics again.');}
      if(busy&&dialog.open)timer=setTimeout(()=>void poll(),2500);
    }catch(e){busy=false;note(e.message);}
    controlState();
  }
  $ai('aiResume').addEventListener('click',async()=>{try{if(!confirm('Resume the saved AI job using its original mode and models?'))return;await request(`/jobs/${job.id}/resume`,'POST',{consented:true});await poll();}catch(e){note(e.message);}});
  $ai('aiCancel').addEventListener('click',async()=>{try{if(!confirm('Stop the active local process? Saved checkpoints will remain.'))return;await request(`/jobs/${job.id}/cancel`,'POST',{});await poll();}catch(e){note(e.message);}});
  $ai('aiCopyProviderLog').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($ai('aiProviderLog').textContent);note('Provider diagnostics copied.');}catch{note('Select and copy the provider diagnostics text manually.');}});
  function makeItem(parent,label,reason){const item=document.createElement('div');item.className='ai-item';const strong=document.createElement('strong');strong.textContent=label;item.append(strong);if(reason){const p=document.createElement('p');p.textContent=reason;item.append(p);}parent.append(item);return item;}
  function addButton(parent,label,action){const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',action);parent.append(b);return b;}
  const bookIdentity=()=>digest(state.source||JSON.stringify(state.bookPackage?.book||{}));
  function targetTitle(issue,report){if(!issue.line||!report)return '';const rows=[...report.matchAll(/^\s*- H[12] (.+?) \(source (\d+)(?:, new title)?; output \d+\)/gm)].map(m=>({title:m[1],line:Number(m[2])})).sort((a,b)=>a.line-b.line);return rows.findLast(r=>r.line<=issue.line)?.title||'';}
  async function renderResult(){
    $ai('aiReview').hidden=false;$ai('aiSummary').textContent=result.summary||'Validated proposal';
    const changes=$ai('aiChanges'),issues=$ai('aiIssues');changes.replaceChildren();issues.replaceChildren();
    if(result.kind==='prepare'){
      makeItem(changes,'Prepared Markdown candidate','Read the full structural audit below. Import the candidate into the preview only after approval.');
      $ai('aiReportDetails').hidden=false;$ai('aiReport').textContent=result.review||'';$ai('aiDownload').hidden=false;
    }else{
      for(const change of result.changes||[])makeItem(changes,change.label,change.reason);
      if(!result.changes?.length)makeItem(changes,'No supported changes proposed','Review the unresolved issues; nothing will be applied.');
      $ai('aiReportDetails').hidden=true;$ai('aiDownload').hidden=true;
    }
    const saved=readLocal(issuesKey,null),identity=await bookIdentity();
    const sameBook=job?.applied?job.appliedIdentity===identity:job?.snapshot===await fingerprint();
    const queue=saved?.identity===identity?saved.issues:[];
    const combined=[...queue,...(result.issues||[]).map(i=>({...i,targetTitle:targetTitle(i,result.review)}))].filter((x,i,a)=>a.findIndex(y=>y.description===x.description&&y.line===x.line&&y.entryId===x.entryId)===i);
    if(!combined.length)makeItem(issues,'No issues reported','Inspect the result yourself before exporting.');
    for(const issue of combined){
      const item=makeItem(issues,issue.entryId?`Entry ${issue.entryId}`:`Source line ${issue.line}`,issue.description);
      if(!sameBook&&!queue.includes(issue))continue;
      const target=issue.entryId?Number(issue.entryId.slice(1))-1:state.entries.findIndex(e=>e.title===issue.targetTitle);
      addButton(item,'Use as repair instruction',()=>{$ai('aiInstruction').value=issue.description;$ai('aiScope').value=target>=0?'adjacent':'book';if(target>=0)goToPage(target);controlState();});
      if(target>=0)addButton(item,'Go to entry',()=>{goToPage(target);dialog.close();});
    }
    controlState();
  }
  $ai('aiDownload').addEventListener('click',()=>{if(!result?.markdown)return;const url=URL.createObjectURL(new Blob([result.markdown],{type:'text/markdown'})),a=document.createElement('a');a.href=url;a.download=`${(state.bookPackage?.book?.title||'Book').replace(/[<>:"/\\|?*]/g,'-')}.web.md`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
  $ai('aiApply').addEventListener('click',async()=>{
    try{
      if(!result||busy)return;
      if(job.snapshot!==await fingerprint())throw Error('The open book changed since this request. To protect your edits, start a new request; a Markdown candidate can still be downloaded.');
      if(result.kind==='prepare'){
        if(state.visualEdits||state.recoveredImages.size||state.bundledImages.size)throw Error('This preview has package edits or recovered images. Download the prepared Markdown and import it separately to avoid replacing your work.');
        if(!confirm('Replace the unedited Markdown preview with the prepared candidate? You can undo this change.'))return;
        const backup={kind:'prepare',book:state.bookPackage,source:state.source,config:state.config,sourceTheme:state.sourceTheme,paletteMode:state.paletteMode,page:state.currentPage};
        loadDocument(result.markdown,state.bookPackage.source?.fileName||'AI prepared.md',state.config);undo=backup;
      }else{
        if(!confirm(`Apply ${result.changes.length} audited block/heading changes to the current preview?`))return;
        const lib=await module(),evidence=lib.repairEvidence(state.entries,job.scope,job.current);
        if(await digest(JSON.stringify(evidence))!==result.sourceSha256)throw Error('The selected entries no longer match the reviewed snapshot.');
        const backup={kind:'repair',entries:state.entries,visual:state.visualEdits};
        const next=lib.applyRepairPlan(state.entries,evidence,result.plan);applyEditedEntries(next,{keepHeadingHistory:false});undo=backup;
      }
      undo.after=await fingerprint();
      if(result.kind==='prepare')writeLocal(issuesKey,{identity:await bookIdentity(),issues:(result.issues||[]).map(i=>({...i,targetTitle:targetTitle(i,result.review)}))});
      saveBookmakerDraft();saveJob({...job,applied:true,appliedIdentity:await bookIdentity()});await renderResult();note('AI changes applied to the preview. Select unresolved issues for focused repairs, or inspect the book before exporting.');controlState();
    }catch(e){note(e.message);}
  });
  $ai('aiUndo').addEventListener('click',async()=>{try{if(!undo)return;if(undo.after!==await fingerprint())throw Error('The book has changed since the AI edit. Undo is blocked to protect subsequent edits.');if(undo.kind==='repair'){applyEditedEntries(undo.entries,{keepHeadingHistory:false,preserveExistingData:true});state.visualEdits=undo.visual;}else{state.sourceTheme=undo.sourceTheme;state.paletteMode=undo.paletteMode;loadPackage(undo.book,undo.book.source?.fileName||'Restored book',undo.source,undo.config);goToPage(undo.page);}undo=null;saveBookmakerDraft();if(job?.applied)saveJob({...job,applied:false});note('Previous preview restored.');controlState();}catch(e){note(e.message);}});
  const docs={node:['Node.js','https://nodejs.org/en/download'],pwsh:['PowerShell 7','https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows'],winget:['Windows Package Manager','https://learn.microsoft.com/windows/package-manager/winget/'],claude:['Claude Code','https://code.claude.com/docs/en/setup'],gpt:['Codex CLI','https://developers.openai.com/codex/cli']};
  $ai('aiDiagnose').addEventListener('click',async()=>{try{note('Checking local requirements and subscription login…');const d=await request('/diagnostics'),box=$ai('aiRequirements');box.replaceChildren();for(const key of ['node','pwsh','winget','claude','gpt']){const info=d[key],item=document.createElement('div');item.className='ai-req';const name=document.createElement('strong');name.textContent=`${docs[key][0]} — ${info.installed?'Installed':'Not found'}`;item.append(name);if(info.version){const v=document.createElement('div');v.textContent=info.version;item.append(v);}if('signedIn'in info){const v=document.createElement('div');v.textContent=info.apiKeySet?'API key detected: remove it to use subscription billing.':info.signedIn?'Subscription login verified':'Subscription login needed';item.append(v);if(info.installed&&!info.signedIn){const cmd=document.createElement('code');cmd.textContent=key==='claude'?'claude auth login':'codex login';item.append(cmd);}}if(!info.installed){const a=document.createElement('a');a.href=docs[key][1];a.target='_blank';a.rel='noopener noreferrer';a.textContent='Official installation guide ↗';item.append(a);if(['pwsh','claude','gpt'].includes(key)&&((key==='gpt'&&d.pwsh.installed)||(key!=='gpt'&&d.winget.installed)))addButton(item,'Install',async()=>{try{if(!confirm(`Install ${docs[key][0]} using its fixed official installer command? This changes software on this computer.`))return;const r=await request('/install','POST',{requirement:key,confirmed:true});result=null;saveJob({id:r.id,kind:'install'});await poll();}catch(e){note(e.message);}});}box.append(item);}note('Diagnostics complete. Only the selected AI provider(s) are required.');}catch(e){note(e.message);}});
  window.bookAi={open:()=>{$ai('openAiAssistant').click();},settings:selected};
})();
