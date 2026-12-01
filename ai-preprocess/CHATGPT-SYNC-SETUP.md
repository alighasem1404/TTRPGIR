# ChatGPT-first Bookmaker sync prototype

The new **Live Chat Sync** panel replaces the CLI workflow for this pilot. It is independent of the existing optional Local AI Assistant. The actual book analysis, editing and revision generation take place inside the same Custom GPT conversation. The sync server does not call a model and does not need an OpenAI API key. Normal ChatGPT subscription and file/model limits still apply.

## Tested locally without GPT usage

From the project checkout:

```powershell
node --test scripts/test-book-sync.mjs
node scripts/smoke-pages.mjs --source-file --chat-sync-only
```

These tests use the entire app Demo Markdown, test HTTPS action-shaped requests and simulate the Bookmaker browser update loop at desktop and mobile sizes. They check exact file transfer, revision versioning, feedback, the private credentials, and preservation of local image replacements. No AI provider is contacted.

To check the actual local connection indicator, open the existing local Bookmaker (port 5500 or 5501), choose **Live Chat Sync → Local connection setup (PowerShell)**, and copy the displayed startup command. Open a new Windows PowerShell window from the Start menu (no VS Code or administrator privileges are necessary), paste the command, and enter the path to your local TTRPGIR project folder when prompted. Node.js 24 or newer is needed. Keep the PowerShell window open and click **Check now** in Bookmaker. The default developer service URL is `http://127.0.0.1:5520`. A remote ChatGPT action **cannot** access that local address. Hosted users do not need a local checkout or startup command once the public HTTPS service is deployed.

## Owner-only setup for the browser-only pilot

GitHub Pages is static, so it cannot receive ChatGPT's generated files or hold private sessions. Deploy the lightweight Node.js sync service once at an internet-accessible **HTTPS origin**, with persistent private storage. Users do not install anything on their systems.

1. Use the checked-in `Dockerfile.chat-sync` for a container host, or run `node scripts/book-sync-server.mjs` on a managed Node.js 24 server. Set the following server environment variables (not in Bookmaker's public JS):

   | Variable | Value |
   |---|---|
   | `BOOK_SYNC_PUBLIC_URL` | Actual public HTTPS origin, e.g. `https://sync.example.com` (not a subpath) |
   | `BOOK_SYNC_BIND` | `0.0.0.0` |
   | `PORT` | Host-provided port, or `5520` |
   | `BOOK_SYNC_STORE` | Private persistent directory/volume; `/data` for the Dockerfile |
   | `BOOK_SYNC_CREATE_KEY` | Owner-generated, private random pilot invitation (at least 16 characters); share only with testers |

   Terminate TLS at the hosting platform; run one service instance against its private persistent volume. Set host request/storage limits and don't log request bodies or signed file URLs. Restrict the pilot to trusted testers; this is not yet a general public multi-user service. Hosting may have its own charges. The container needs outbound HTTPS access to ChatGPT's documented conversation-file download host. No source book needs to be published or committed.

2. Verify the deployed `/health` returns the Bookmaker Chat Sync service and `/openapi.json` contains the correct public HTTPS origin. The privacy statement is available at `/privacy`; review it and the hosting provider's privacy/data retention terms before sharing the service.

3. Open the [Custom GPT editor](https://chatgpt.com/gpts/editor). Create a GPT named **TTRPGIR Bookmaker**. Copy the contents of [CHATGPT-BOOKMAKER-GPT.md](CHATGPT-BOOKMAKER-GPT.md) into its Instructions. Attach `MD_TO_WEB_POLICY.md` and `BOOK_FORMAT.md` as Knowledge. Enable Code Interpreter & Data Analysis so the GPT can work on files and create complete Markdown. Add an Action and import the service's HTTPS `/openapi.json`; set Action authentication to **None** (each action takes its private session-specific code in the request). Use the service's `/privacy` URL where a privacy policy is requested. Save for your own testing first. The Action supports the `openaiFileIdRefs` file reference field. See [OpenAI's file transfer documentation](https://platform.openai.com/docs/actions/sending-files). No automatic action approval is expected.

4. In `book-sync-config.js`, fill in the deployed `serviceUrl` and the Custom GPT's `gptUrl`. Commit and deploy the normal GitHub Pages site. The URLs are public, not secrets. You can test first by entering the service origin directly under Live Chat Sync → Sync service settings without rebuilding.

## First real test (GPT only)

1. Open the hosted Bookmaker and choose **Live Chat Sync**. Check connection, enter the private pilot access code (if required), and create a session named Demo.
2. Copy the chat code. Open the Bookmaker GPT, attach the original `Test text/Euphoria Demo.txt`, and paste the code with: "Analyze the whole book using our web-structure rules. Create the complete edited Markdown. I will review the analysis and approve publication to Bookmaker."
3. Approve the publish action. The first revision appears in Bookmaker. Click **Preview latest revision**; review it. New revisions auto-update a clean active preview, even with the dialog closed.
4. Enter a specific correction in Bookmaker and click **Send feedback**. Use **Copy revision request for chat** and paste it into the same GPT conversation. Approve the next published revision after the GPT verifies it.
5. Check that revision 2 arrives without downloading/importing a file. Repeat until satisfied. Do any remaining manual edits and image replacement in Bookmaker, then export the final package.

### Important boundaries

- Bookmaker sends only the feedback you explicitly submit, with revision and optional entry title. It does not automatically send local edits or images. The GPT acts when you ask it in the chat; feedback itself does not trigger a model call.
- Local changes, including image replacements, custom palette and an attached PDF, pause automatic replacement. Export existing work before deliberately replacing an edited preview. Updated Markdown does not merge local Bookmaker edits. You may also download the waiting revision and keep the current preview. The browser stores separate private session credentials; use the same browser/profile and chat. Deleting the session deletes remote revisions and feedback, not the open preview.
- The server accepts one UTF-8 Markdown or text file (up to 8 MB) per revision. It retains up to 30 revisions (64 MB total) and 100 feedback items per session. Sessions expire after 30 days of inactivity; expired sessions are cleared as new sessions are created. The user may delete a session at any time.
- This prototype verifies transmission and consistency, not whether the GPT's editorial judgment is correct or whether it can fully review a 500-page book in one turn. Review in chunks within the conversation when necessary and verify the output against the original. The first actual GPT-file Action test needs the deployed public service and Custom GPT; local mocks do not establish real account-side Action compatibility.
