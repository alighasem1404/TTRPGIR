// Bookmaker's chat bridge transfers revisions and review feedback, not AI calls.
(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const storageKey = "ttrpg-bookmaker-chat-sync-v1";
  const settings = globalThis.BOOK_SYNC_CONFIG || {};
  const localhost = ["localhost", "127.0.0.1"].includes(location.hostname) || location.protocol === "file:";
  const defaultUrl = settings.serviceUrl || (localhost ? "http://127.0.0.1:5520" : "");
  let session = null, meta = null, polling = false, working = false, timer, autoEnabled = true, initialized = false;
  let connectionFailed = false, readyBase = "";
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (saved?.session?.id && saved?.session?.ownerToken && saved?.session?.chatCode) {
      saved.session.base = normalizeUrl(saved.session.base);
      session = saved.session;
      autoEnabled = saved.autoEnabled !== false;
    }
  } catch {}
  const persist = () => {
    try {
      if (session) localStorage.setItem(storageKey, JSON.stringify({session, autoEnabled}));
      else localStorage.removeItem(storageKey);
    } catch { status("Browser storage is unavailable. Keep this tab open to retain the private session."); }
  };
  function normalizeUrl(raw) {
    const url = new URL(String(raw || "").trim());
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
        (url.protocol !== "https:" && !(localhost && url.protocol === "http:" && ["localhost","127.0.0.1"].includes(url.hostname)))) {
      throw Error("Enter the sync service's HTTPS origin (local HTTP is supported for development only).");
    }
    return url.origin;
  }
  function selectedBase() {
    try { return normalizeUrl(session?.base || el("syncUrl").value); } catch { return ""; }
  }
  function isLocalSetup() {
    return localhost && ["http://127.0.0.1:5520", "http://localhost:5520"].includes(selectedBase());
  }
  const route = () => "/sync/v1/sessions/" + session.id;
  async function request(base, path, {method = "GET", body, token, timeout = 20000} = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(normalizeUrl(base) + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(timeout)
    });
    let result;
    try { result = await response.json(); } catch { throw Error("The sync service returned an invalid response."); }
    if (!response.ok) throw Error(result.error || "Sync service request failed (" + response.status + ").");
    return result;
  }
  function connection(kind, message, detail = "") {
    el("syncConnection").className = "ai-connection " + kind;
    el("syncConnectionText").textContent = message;
    el("syncConnectionDetail").textContent = detail;
  }
  function status(message) { el("syncStatus").textContent = message; }
  function snapshot() {
    return JSON.stringify({
      source: state.source, book: state.bookPackage, config: state.config,
      palette: state.paletteMode, visual: !!state.visualEdits,
      recovered: [...state.recoveredImages.keys()], bundled: [...state.bundledImages.keys()]
    });
  }
  async function sha256(value) {
    if (!globalThis.crypto?.subtle) throw Error("A secure browser context is required to verify revisions.");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  }
  function editingReason() {
    if (window.bookEditing?.active || [...document.querySelectorAll("dialog[open]")].some(d => d.id !== "chatSync")) return "Finish the open editing task first.";
    if (!el("removePdf").hidden) return "A PDF is attached. Finish image recovery and detach the PDF before replacing the preview.";
    if (state.visualEdits || state.recoveredImages.size || state.bundledImages.size || state.paletteMode !== "source") return "The preview has local edits, images, or a custom palette.";
    return "";
  }
  async function protection() {
    const reason = editingReason();
    if (reason) return reason;
    if (session?.applied && await sha256(snapshot()) !== session.applied.fingerprint) return "The preview changed since the last synced revision.";
    return "";
  }
  function render() {
    const paired = !!session, latest = meta?.latestRevision || 0, applied = session?.applied?.version || 0;
    const pending = paired && latest > applied;
    el("syncSetup").hidden = paired;
    el("syncPair").hidden = !paired;
    el("syncRefresh").disabled = working || polling;
    el("syncRefresh").textContent = polling ? "Checking…" : "Check now";
    el("syncRefresh").setAttribute("aria-busy", String(polling));
    el("syncCreate").disabled = working || polling || !readyBase || readyBase !== selectedBase();
    el("syncLocalHelp").hidden = !isLocalSetup();
    el("syncSetupHint").textContent = isLocalSetup() ? "Local test only: use the PowerShell setup above. A real ChatGPT Action requires a public HTTPS service." : selectedBase() ? "Connect to the shared service; no local software installation is required." : "No public sync service is configured yet. Enter its HTTPS URL to test.";
    el("syncDelete").disabled = working || polling;
    el("syncForget").hidden = !paired || !connectionFailed;
    el("syncForget").disabled = working || polling;
    el("syncAuto").checked = autoEnabled;
    el("syncCode").value = paired ? session.chatCode : "";
    el("syncSessionTitle").textContent = paired ? (meta?.title || session.title || "Private book session") : "";
    el("syncGptStatus").textContent = isLocalSetup() ? "Local test session only. Real ChatGPT publishing requires a public HTTPS service and a configured Bookmaker GPT." : el("syncOpenGpt").hidden ? "The Bookmaker GPT link is not configured yet. The site owner must finish Custom GPT setup." : "Open the Bookmaker GPT and paste your private chat code into the conversation.";
    const item = meta?.revisions?.at(-1);
    el("syncRevision").textContent = latest ? "Revision " + latest + " received" + (item ? " · " + item.filename : "") +
      (applied ? " · preview: revision " + applied : " · not yet previewed") : "Waiting for a published Markdown file.";
    el("syncPreview").disabled = !pending || working;
    el("syncDownload").disabled = !latest || working;
    el("syncFeedbackContext").textContent = applied ? "Feedback is for revision " + applied + " in this session." : "Review a revision, then describe the changes for your chat.";
    el("syncSendFeedback").disabled = !paired || !applied || working || !el("syncFeedback").value.trim();
    el("syncCopyRequest").disabled = !paired;
    el("openChatSync").textContent = !paired ? "Live Chat Sync" : pending ? "Chat Sync · new revision" : "Chat Sync · " + (applied ? "rev " + applied : "waiting");
    const rows = (meta?.feedback || []).slice().reverse().map(item => {
      const row = document.createElement("div");
      row.className = "ai-item";
      const title = document.createElement("strong");
      title.textContent = "Revision " + item.revision + (item.entry ? " · " + item.entry : "");
      const body = document.createElement("div");
      body.textContent = item.text;
      row.append(title,body);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("p"); empty.className = "ai-small"; empty.textContent = "No feedback sent yet."; rows.push(empty);
    }
    el("syncFeedbackList").replaceChildren(...rows);
  }
  async function getLatest() {
    if (!session || !meta?.latestRevision) throw Error("No revision is available yet.");
    const revision = await request(session.base, route() + "/revisions/" + meta.latestRevision, {token: session.ownerToken});
    if (typeof revision.markdown !== "string" || revision.version !== meta.latestRevision ||
        await sha256(revision.markdown) !== revision.sha256 ||
        revision.sha256 !== meta.revisions?.at(-1)?.sha256) throw Error("The received revision failed its integrity check.");
    return revision;
  }
  async function apply(automatic = false) {
    if (!session || working || !meta?.latestRevision || meta.latestRevision <= (session.applied?.version || 0)) return;
    working = true; render();
    try {
      const before = snapshot(), reason = await protection();
      if (reason) {
        if (automatic) {
          el("syncProtection").textContent = reason + " Automatic update paused. Your current work is unchanged.";
          return;
        }
        if (window.bookEditing?.active || !el("removePdf").hidden || [...document.querySelectorAll("dialog[open]")].some(d => d.id !== "chatSync")) {
          throw Error(reason);
        }
        if (!confirm(reason + "\n\nExport your current book (ZIP if it includes local images) before replacing it. The next revision replaces the entire preview; local edits are not merged. Have you saved a copy and want to continue?")) {
          status("Preview kept. Export current work or download the incoming revision."); return;
        }
      }
      if (automatic && (!session.applied || !state.bookPackage || !autoEnabled)) return;
      const revision = await getLatest();
      if (snapshot() !== before || window.bookEditing?.active || !el("removePdf").hidden ||
          [...document.querySelectorAll("dialog[open]")].some(d => d.id !== "chatSync")) {
        throw Error("The current preview or editing state changed while the revision was being received. Review it again before applying.");
      }
      // Cancel any pending demo/import load before applying a verified revision.
      ++importVersion;
      const sameBook = !!session.applied;
      loadDocument(revision.markdown, revision.filename, sameBook && !reason ? state.config : standardConversionConfig());
      const baseline = snapshot();
      session.applied = {version: revision.version, fingerprint: await sha256(baseline)};
      persist();
      el("syncProtection").textContent = "Revision " + revision.version + " loaded. Local edits or image replacements will pause automatic updates.";
      status("Preview updated to revision " + revision.version + ".");
      if (automatic) showNotice("ChatGPT revision " + revision.version + " is ready in your preview.");
    } catch (error) { status(error.message); }
    finally { working = false; render(); }
  }
  async function poll(manual = false) {
    if (polling || working || !initialized) return;
    polling = true; render();
    const current = session;
    const checkedAt = () => "Last checked " + new Date().toLocaleTimeString();
    if (manual) status("Checking connection…");
    connection("checking", "Checking sync service…", selectedBase() || "No service URL configured.");
    try {
      if (!current) {
        const base = el("syncUrl").value.trim();
        readyBase = "";
        if (!base) { connection("", "Sync service not configured.", "The site owner needs to deploy the shared service. " + checkedAt()); if (manual) status("Enter a service URL under Sync service settings."); return; }
        connection("checking", "Checking sync service…");
        const health = await request(base, "/health", {timeout:5000});
        if (health.service !== "bookmaker-chat-sync") throw Error("Not a Bookmaker Chat Sync service.");
        if (normalizeUrl(base) !== selectedBase()) return;
        readyBase = normalizeUrl(base);
        if (connectionFailed || manual) status("Sync service connected successfully.");
        connectionFailed = false;
        el("syncInviteField").hidden = !health.requiresInvite;
        connection("connected", "Sync service ready.", "Create a private session to begin. " + checkedAt());
        return;
      }
      const fresh = await request(current.base, "/sync/v1/sessions/" + current.id, {token: current.ownerToken, timeout:5000});
      if (session !== current) return;
      meta = fresh;
      if (connectionFailed || manual) status("Private chat session connected successfully.");
      connectionFailed = false;
      connection("connected", "Private chat session connected.", checkedAt());
      if (meta.latestRevision > (current.applied?.version || 0)) {
        if (current.applied && autoEnabled && state.bookPackage && !document.hidden) await apply(true);
        else el("syncProtection").textContent = !current.applied ? "The first revision is ready. Select Preview latest revision to open it." : !autoEnabled ? "Auto-update is off. Preview the new revision when ready." : "A new revision is ready; automatic preview will resume when this tab is active.";
      }
    } catch (error) {
      readyBase = "";
      connectionFailed = true;
      if (isLocalSetup()) {
        el("syncLocalHelp").open = true;
        connection("", "Local sync service not connected.", "No response from " + selectedBase() + ". " + checkedAt());
        status("Start the server in PowerShell. Wait for 'Bookmaker Chat Sync listening', keep the window open, then click Check now. Your book is unchanged.");
      } else {
        connection("", "Not connected.", error.message + " · " + checkedAt());
        status("Sync paused. Your book remains available; retry when the service is reachable.");
      }
    } finally { polling = false; render(); }
  }
  function schedule() {
    clearTimeout(timer);
    if (session || el("chatSync").open) timer = setTimeout(async () => { await poll(); schedule(); }, 4000);
  }
  async function create() {
    if (working || polling || session || !readyBase || readyBase !== selectedBase()) return;
    let base;
    try { base = normalizeUrl(el("syncUrl").value); } catch (error) { status(error.message); return; }
    if (!confirm("Create a private session on " + base + "? Published Markdown revisions and feedback will be stored by this service. No current book is uploaded now.")) return;
    working = true; render();
    try {
      const result = await request(base, "/sync/v1/sessions", {method:"POST", body:{title:el("syncTitle").value, consented:true, invite:el("syncInvite").value}});
      if (!/^[a-f0-9]{32}$/.test(result.id) || !/^[a-f0-9]{64}$/.test(result.ownerToken) ||
          !new RegExp("^" + result.id + "\\.[a-f0-9]{64}$").test(result.chatCode)) throw Error("The service returned invalid session credentials.");
      session = {base, id:result.id, ownerToken:result.ownerToken, chatCode:result.chatCode, title:result.title, applied:null};
      el("syncInvite").value = "";
      meta = result; persist();
      status("Session created. Copy the chat code and paste it into your Bookmaker GPT conversation.");
    } catch (error) { status(error.message); }
    finally { working = false; render(); await poll(); schedule(); }
  }
  async function copy(value, fallback = "Clipboard unavailable. Select and copy the code from Show private chat code.") {
    if (!value) return;
    try { await navigator.clipboard.writeText(value); status("Copied."); }
    catch { status(fallback); }
  }
  async function sendFeedback() {
    if (!session?.applied || working) return;
    const text = el("syncFeedback").value.trim();
    if (!text) return;
    const entry = el("syncEntry").checked ? (state.entries[state.currentPage]?.title || "") : "";
    working = true; render();
    try {
      const item = await request(session.base, route() + "/feedback", {method:"POST",token:session.ownerToken,body:{revision:session.applied.version,entry,text}});
      if (meta) meta.feedback = [...(meta.feedback||[]),item];
      el("syncFeedback").value = "";
      status("Feedback sent. Ask the same ChatGPT conversation to read it and publish the next revision.");
    } catch (error) {status(error.message);}
    finally {working=false; render(); await poll(); schedule();}
  }
  async function download() {
    if (working) return; working=true; render();
    try {
      const revision=await getLatest(), url=URL.createObjectURL(new Blob([revision.markdown],{type:"text/markdown;charset=utf-8"}));
      const a=document.createElement("a"); a.href=url; a.download=revision.filename; a.click(); setTimeout(()=>URL.revokeObjectURL(url),10000);
    } catch (error) {status(error.message);}
    finally {working=false;render();}
  }
  async function remove() {
    if (!session||working||polling||!confirm("Permanently delete the cloud session, all its revisions and feedback? Your current Bookmaker preview will stay open.")) return;
    working=true;render();
    try {await request(session.base,route(),{method:"DELETE",token:session.ownerToken});session=null;meta=null;connectionFailed=false;persist();status("Cloud session deleted. Current preview unchanged.");}
    catch(error){status(error.message);}
    finally{working=false;render();await poll();schedule();}
  }
  document.addEventListener("DOMContentLoaded", () => {
    initialized = true;
    el("syncUrl").value = session?.base || defaultUrl;
    el("syncAdvanced").open = !defaultUrl && !session;
    el("syncLocalHelp").open = isLocalSetup() && !session;
    try { const gpt = new URL(settings.gptUrl); if (gpt.protocol === "https:" && gpt.hostname === "chatgpt.com") {el("syncOpenGpt").href = gpt.href;el("syncOpenGpt").hidden = false;} } catch {}
    el("openChatSync").addEventListener("click", async () => {
      if (!session) el("syncTitle").value = state.bookPackage?.book?.title || "";
      el("chatSync").showModal(); render(); await poll(); schedule();
    });
    el("chatSync").addEventListener("close", schedule);
    el("syncRefresh").addEventListener("click", async () => {await poll(true);schedule();});
    el("syncUrl").addEventListener("input", () => {
      readyBase = "";
      el("syncInviteField").hidden = true;
      if (isLocalSetup()) el("syncLocalHelp").open = true;
      connection("", "Service URL changed.", "Check the connection before creating a session.");
      render(); schedule();
    });
    el("syncCopyLocalCommand").addEventListener("click", () => copy(el("syncLocalCommand").value, "Clipboard unavailable. Select and copy the PowerShell command above."));
    el("syncCreate").addEventListener("click", create);
    el("syncCopyCode").addEventListener("click", () => copy(session?.chatCode));
    el("syncCopyRequest").addEventListener("click", () => copy("Read the latest feedback in our Bookmaker session using readBookmakerFeedback. Revise the complete Markdown in this same conversation, preserve all untouched content, and publish the next revision with publishBookmakerRevision after my approval."));
    el("syncAuto").addEventListener("change", async () => {autoEnabled=el("syncAuto").checked;persist();await poll();schedule();});
    el("syncFeedback").addEventListener("input",render);
    el("syncSendFeedback").addEventListener("click",sendFeedback);
    el("syncPreview").addEventListener("click",()=>apply());
    el("syncDownload").addEventListener("click",download);
    el("syncDelete").addEventListener("click",remove);
    el("syncForget").addEventListener("click",async()=>{
      if(!session||working||polling||!confirm("Forget the disconnected session on this browser? This does not delete its cloud data, and you will lose the browser credential needed to resume it. Your current book stays open."))return;
      session=null;meta=null;connectionFailed=false;persist();status("Session forgotten locally. Create a new session when the service is reachable.");render();await poll();schedule();
    });
    window.addEventListener("focus",()=>{if(session||el("chatSync").open)poll().then(schedule);});
    render(); if(session){poll().then(schedule);}
  });
})();
