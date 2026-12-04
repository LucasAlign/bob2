# Bob 2.0

A voice-first Windows pilot for finding and opening files, checking your schedule, and drafting email. It also handles the original proposal follow-up from file search through meeting suggestions and a saved task.

## Run the pilot

Install Node.js 24 or later and open PowerShell in this checkout.

```powershell
pnpm install --frozen-lockfile
node --env-file-if-exists=.env server.mjs
```

## Try browser use

Choose **Try a browser task** or ask Bob to find and fill a registration form. The practice form starts with example details. Click **Fill practice form** to let Bob open it in a separate browser and return a review. The run stops before submission. The practice site is served inside the browser session and makes no external requests. Use **Stop browser** to interrupt an active run.

The pilot uses an installed Chrome or Edge browser. If neither is available, install the optional Playwright browser with `pnpm exec playwright install chromium`.

You can also ask Bob to open a public HTTPS link. Bob inspects the page and offers the supported fields for a separate preview. The preview uses a copy of the page with scripts and form submission disabled. Sign-in pages, script-driven forms, and PDF applications can use pasted questions in Grants instead.

## Prepare a grant application

Say “Help me fill out a grant application,” choose the prompt suggestion, or open **Tools → Grants**. Add an organization, enter facts you want Bob to reuse, and save the profile. Switch between organizations using the profile picker.

Paste the application questions one per line and choose **Prepare answers**. Bob starts with facts from the selected organization and flags questions that need your input. Edit or copy any answer. Choose **Remember this answer** to reuse the edited text for the same question on the same organization’s future applications. Manage remembered answers below the profile. Profiles and remembered answers are stored in the current browser. An API key is optional.

For a public application page, paste its link under **Prepare answers** and choose **Inspect application**. When Bob finds supported fields, choose **Use saved facts**, review the entries, and choose **Fill preview**. Use the original link to complete and submit the actual application.

### Autofill the actual browser tab

In desktop Chrome or Edge, open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, then choose **Load unpacked** and select this checkout’s `extension` folder. Reload Bob at `http://localhost:3210`. Keep Bob and the application in the same browser window.

1. Say or type **“Help me fill out this grant”** in Bob. Choose the organization and select **Prepare autofill**.
2. Switch to the application and open **Bob Grant Autofill** from the browser toolbar or Extensions menu. Review the destination and the proposed values, uncheck anything you want to skip, then choose **Autofill this tab**.
3. Review the fields on the original application before you submit. Reopen the extension for the next page in the same window while the 15-minute session is active. Choose **End grant session** to clear it early.

The extension reads supported blank fields in the top-level page after you open it on the application tab. It can work on signed-in forms with standard HTML fields, including forms rendered by scripts. Existing answers, sensitive fields, embedded forms, and PDFs require manual entry. A site may save changes as fields are edited. The extension leaves the submission controls to you. No model key is needed.

## Teach Bob your wording

Say or type “When I say check my day, I mean open my calendar.” Review the mapping and click **Remember phrase**. Bob will recognize the phrase in this browser, including when you say it aloud. Use “Show my learned phrases” to review or forget what you taught it. You can also teach a phrase when Bob gets stuck or after a browser run.

Open [Bob 2.0](http://localhost:3210) in Chrome or Edge. Other browsers can use the text fields or keyboard dictation. Browser voice recognition may use the browser vendor's speech service, depending on the browser.

The home page starts with one prompt box for typing or talking, with Calendar open underneath. Try “Open my calendar,” “Add an event called Project review tomorrow at 2 p.m.,” “Move Project review to Friday at 3 p.m.,” or “Open File Manager.” Bob opens an event editor for review before saving any calendar changes. Use **Tools** to jump to Calendar or open Quick links, Saved work, and Connections.

**Calendar** opens to 30 days starting today. Switch to **Week** for an hourly timeline and use the navigation buttons to move between periods. Click a day, a time slot, or **+** to add an event. Click an event for its details. Drag an editable event to a new date or time, or change its start and end in the editor on touch devices. Demo edits are saved in Bob. With Google connected, changes go to your primary calendar.

**Edit links** lets you add, change, and remove shortcuts. Email, Calendar, and Notes are included to start. Shortcuts are saved in the current browser.

**File Manager** opens the companion’s paired folder in Windows Explorer on the PC. Keep the companion running and pair it again after updating its script.

1. In **Connections**, click **Pair Windows**. Copy the one-time pairing code.
2. In a second PowerShell window in this checkout, run:

   ```powershell
   .\companion\BobCompanion.ps1
   ```

   Enter the path to a small local folder containing proposals, then paste the code. Leave the companion window open. If you downloaded the script from your Bob instance, review it and use `Unblock-File -LiteralPath .\BobCompanion.ps1` if Windows marked it as downloaded. Follow your organization's execution policy if it blocks scripts.
3. For a test without Google credentials, enable **Demo mode**. Create a text file named `Acme Proposal.txt` in the shared folder if you need a sample.
4. Tap **Talk to Bob**, or type a request and press Enter. Try “Open my Acme Proposal,” “What’s on my calendar tomorrow?”, “Draft an email to Alex at example dot com about Friday saying I can make it,” or “Find the latest proposal and follow up with Alex at example dot com.”
5. For a file request, choose **Open on Windows** next to the result. For an email, edit and save the draft. Bob may ask for an email address or what the message should say. You can answer with **Talk to Bob** again. Saved drafts and follow-ups appear under **Saved work**. Expand a demo draft to reopen it.

## Enable Gmail and Google Calendar

The pilot operator does this once. Testers then use **Connect Google** and approve the account permissions.

1. In a Google Cloud project, enable the Google Calendar API. Enable the Gmail API too if you want Bob to save drafts in Gmail.
2. Configure the OAuth consent screen and add pilot testers if the app is in Testing. Create a **Web application** OAuth client with authorized redirect URI `http://localhost:3210/auth/callback`.
3. Copy `.env.example` to `.env`, fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then restart Bob.
4. In **Connections**, choose **Connect Google Calendar** for calendar-only access or **Connect Gmail and Calendar** if you want Gmail drafts too. Once connected, Bob starts in live mode. Use the **Demo mode** checkbox to switch back to sample events at any time. If you connected before calendar editing was added, reconnect so Bob can request permission to edit events on calendars you own.

Bob checks the primary calendar and attempts to check the recipient's free/busy calendar. When sharing is unavailable it labels suggestions as availability from your calendar. Slots are weekdays from 9 a.m. to 5 p.m. in the browser timezone, within the next seven days. Google authorization is kept in server memory and needs reconnecting after expiration or restart.

## Windows and phone

The companion searches only the selected folder and its subfolders and skips links and junctions. It returns filenames, relative subfolder names, and modification times. File contents stay on the PC. **Open on Windows** uses the file's default app on the paired PC. Bob pairs one Windows companion per browser session. Restart and pair the updated companion after upgrading from the proposal pilot or restarting the server.

With no API key, Bob uses browser speech, built-in request patterns, and your dictated wording. File search uses names, common file types, and a yesterday filter. The proposal workflow uses a template.

## Enable GPT-5.4 mini

Add your OpenAI API key as `OPENAI_API_KEY` in the server’s `.env` and restart Bob. Leave the setting blank to use the built-in parser and drafting flow. Bob also falls back to those when the model is unavailable. In **Connections**, Bob shows whether model assistance is configured.

When enabled, Bob sends the current request text or dictated email notes to the OpenAI API, including in demo mode. The server keeps the key out of the browser. The model interprets requests and suggests draft text. Bob asks for missing addresses, shows file matches for selection, and saves an email only after you review it. Keep the keyed instance private to your test group.

The default server binds to loopback. For a phone pilot, run Bob behind a trusted HTTPS reverse proxy, preserve the public Host header, register the HTTPS OAuth callback, and set `BOB_ORIGIN` to that public origin. Keep the Node port behind the proxy. Open the HTTPS link on the phone, generate the pairing code on the phone, then start the Windows script with `-Server https://your-bob-host` and paste that code. The paired PC must be online for local searches. Use a private test deployment. Sessions and saved follow-ups are browser-specific in this pilot.

## Checks

Run `node --test` on Windows. The integration test launches Bob and the actual PowerShell companion against a temporary fixture folder. Google behavior is tested separately with controlled responses.
