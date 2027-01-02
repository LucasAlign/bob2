# Bob 2.0

A voice-first Windows pilot for finding and opening files, checking your schedule, and drafting email. It also handles the original proposal follow-up from file search through meeting suggestions and a saved task.

## Run the pilot

Install Node.js 22.13 or later and open PowerShell in this checkout.

```powershell
pnpm install --frozen-lockfile
node --env-file-if-exists=.env server.mjs
```

### Run a demo in Replit

Import `LucasAlign/bob2` and use Node.js 22.13 or newer (the included `.replit` selects Node 22). Install dependencies with `pnpm install --frozen-lockfile` and set the run command to `pnpm start`. Set these values in the Replit environment:

| Variable | Value |
| --- | --- |
| `BOB_HOST` | `0.0.0.0` |
| `BOB_PORT` | `3000` (match the internal port in Replit Networking) |
| `BOB_ORIGIN` | The exact HTTPS address of the Replit preview, for example `https://<your-preview>.replit.dev` |

Open the preview address in its own browser tab and start with demo mode. Google and AI credentials (`ANTHROPIC_API_KEY` for Claude, or `OPENAI_API_KEY`) are optional and belong in Replit Secrets. If you connect Google, add the Replit address plus `/auth/callback` to the OAuth client's authorized redirects. Using a custom domain for the published app? Add `BOB_PUBLIC_ORIGIN` (for example `https://bob.example.com`) to Replit Secrets and add that address plus `/auth/callback` to the redirects too.

Use fictional data for the hosted preview. The browser extension's current connection is scoped to local Bob on port 3210. Hosted browser previews also need Chromium installed on the server. Schedules run while Bob's process is running, and server-side pilot data uses SQLite, saved to Object Storage when published (see below).

### Keep your data when you publish

Replit gives a published app an empty file system every time you publish, so everything in `data/` (the invite list and each person's database) would be lost. Published Bob keeps it in Replit Object Storage instead:

- Every 5 minutes, and when publishing stops the old copy, Bob copies each database to the bucket under `bob/latest/`. It uploads only the databases that changed.
- When Bob starts with an empty `data/` folder, it copies the latest snapshot back before anyone signs in. If it can't reach the bucket, it stops rather than start empty.
- The first snapshot of each day is also kept under `bob/daily/` for 14 days.
- If Bob crashes without warning, changes from the last 5 minutes or less can be lost.

Before publishing:

1. Open the **Object Storage** tool in the workspace and create a bucket. Bob uses the workspace's default bucket (or `BOB_BACKUP_BUCKET`).
2. In **Secrets**, add `BOB_SECRET` (a long random string) and `BOB_VAPID_PRIVATE_KEY` (generate one with the command below). Published Bob won't start without them. Never change either one afterwards: `BOB_SECRET` decides which database belongs to which person and unlocks saved Google sign-ins, and `BOB_VAPID_PRIVATE_KEY` keeps phones signed up for reminders.

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();console.log(e.getPrivateKey('base64url'))"
```

The first line makes a `BOB_SECRET`, the second a `BOB_VAPID_PRIVATE_KEY`. The key files in `data/` are never copied to the bucket, and every database is encrypted with `BOB_SECRET` before it is copied, so the bucket alone shows nothing. Keep a copy of `BOB_SECRET` somewhere safe, such as a password manager: without it the backups can't be opened. (Copies made before encryption was added are still readable and are gone from the bucket after 14 days of use.) `BOB_BACKUP=off` turns snapshots off. `BOB_BACKUP_DIR` uses a local folder instead of Object Storage, for testing.

## Try browser use

Choose **Try a browser task** or ask Bob to find and fill a registration form. The practice form starts with example details. Click **Fill practice form** to let Bob open it in a separate browser and return a review. The run stops before submission. The practice site is served inside the browser session and makes no external requests. Use **Stop browser** to interrupt an active run.

The pilot uses an installed Chrome or Edge browser. If neither is available, install the optional Playwright browser with `pnpm exec playwright install chromium`.

You can also ask Bob to open a public HTTPS link. Bob inspects the page and offers the supported fields for a separate preview. The preview uses a copy of the page with scripts and form submission disabled. Sign-in pages, script-driven forms, and PDF applications can use pasted questions in Grants instead.

## Prepare a grant application

Say “Help me fill out a grant application,” choose the prompt suggestion, or open **Tools → Grants**. Add an organization, enter facts you want Bob to reuse, and save the profile. Switch between organizations using the profile picker.

Paste the application questions one per line and choose **Prepare answers**. Bob starts with facts from the selected organization and flags questions that need your input. Edit or copy any answer. Choose **Remember this answer** to reuse the edited text for the same question on the same organization’s future applications. Manage remembered answers below the profile. Profiles and remembered answers are stored in the current browser. An API key is optional.

Under **Past applications and reports**, add a PDF with selectable text, DOCX, XLSX, CSV, TXT, or Markdown file. Bob suggests matching excerpts with a filename and page, paragraph, or row. Review historical details before reusing them. Files are read in the browser, which keeps the extracted excerpts with the selected organization. Scanned PDFs need a text export.

Use **New grant** to save the name, application link, deadline, status, and attachment checklist. Choose that grant before preparing answers to save your edits automatically. Check **Use this answer in browser autofill** on the drafts you have reviewed. The tracker shows which attachments and draft questions still need attention.

For a public application page, paste its link under **Prepare answers** and choose **Inspect application**. When Bob finds supported fields, choose **Use saved facts**, review the entries, and choose **Fill preview**. Use the original link to complete and submit the actual application.

### Autofill the actual browser tab

In desktop Chrome or Edge, open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, then choose **Load unpacked** and select this checkout’s `extension` folder. Reload Bob at `http://localhost:3210`. Keep Bob and the application in the same browser window.

1. Say or type **“Help me fill out this grant”** in Bob. Choose the organization and select **Prepare autofill**.
2. Switch to the application and open **Bob Grant Autofill** from the browser toolbar or Extensions menu. Review the destination and the proposed values, uncheck anything you want to skip, then choose **Autofill this tab**.
3. Review the fields on the original application before you submit. Reopen the extension for the next page in the same window while the 15-minute session is active. Choose **End grant session** to clear it early.

For a tracked grant, select **Resume browser autofill** in Grants. When you fill a page, Bob saves the fields it verified on that page. Later, open the saved application link and return to the same form page. Bob offers to restore those values in blank fields. Drafts and saved browser pages are kept per grant in this browser. Entries you type directly into the grant site are saved by that site according to its own behavior. Reload the extension from the browser’s Extensions page after updating Bob.

The extension reads supported blank fields in the top-level page after you open it on the application tab. It can work on signed-in forms with standard HTML fields, including forms rendered by scripts. Existing answers, sensitive fields, embedded forms, and PDFs require manual entry. A site may save changes as fields are edited. The extension leaves the submission controls to you. No model key is needed.

## Find my stuff

Ask the way you'd ask a person: “I wrote an article last week but now I can't find it,” “Where's my budget spreadsheet?”, “Find the email from Mark about the roof,” or “Find this email from Mark a month ago.” Bob looks on your computer, in Gmail, and in Google Drive at the same time, then shows up to three large results with where each one is, when it changed, and a short preview. Press **Open it** to open a file on your PC or **Open this email** to read an email in Bob. If it's not right, choose **Look further back**, **Only emails**, **Only files**, or **Try different words**. When nothing turns up, Bob says so and offers those choices instead of guessing.

Bob understands fuzzy dates such as last week, a month ago, two weeks ago, in October, last year, and around Christmas, and kinds such as article, letter, resume, spreadsheet, photo, and slides. It looks a little wider than you said, because people rarely remember the exact day.

**On the computer.** Run the updated companion (version 4). Press Enter at the first question to let Bob search Documents, Desktop, Downloads, and Pictures, or type one folder path. Bob matches words in file names and inside .txt, .md, and .docx files, and shows a preview of documents. File contents are read on the PC; only the name, folder, date, and a short preview are sent to Bob.

**The whole computer.** Under **Connections → Files on my computer**, press **Let Bob use all my files** (it's also offered after setup and when a search finds nothing). A Yes/No window appears on the computer itself, and nothing changes until someone presses Yes there. Then Bob can:

- **Search every drive** in the computer, looking in the usual folders first. It stops after about a minute and says so if it didn't get through everything. USB sticks and network drives aren't searched.
- **Read a file:** press **Read it here**, or ask “what does the roof estimate say?” PDF, Word, Excel, PowerPoint, OpenDocument, and text files up to 6 MB. Not scans, photos, or old .doc and .xls files.
- **Move a file:** press **Move** and pick a folder, or say “move it to Taxes”. **Undo** puts it back, until the helper restarts. A file with the same name is never replaced; the moved one becomes “Letter (2)”.
- **Delete a file,** only after the approval question. It goes to the Recycle Bin. If Windows would erase it for good instead (bin turned off, too small, or missing on that drive), Bob leaves it alone.

Bob stays out of Windows and program folders, hidden folders, browser and program data (`AppData`), and other people's folders. It can find a file whose name suggests passwords, but never reads it or shows a preview. Only files that came up in a search can be read, moved, or deleted. It works with documents, spreadsheets, slides, and photos, not programs, music, or videos. **Go back to only searching my usual folders** takes the permission back, and so does **Disconnect Windows**. The helper checks the permission itself (`Test-FileAccess`), so the server can't skip it. The words in a file are sent to Bob, and to the AI provider when the AI answers; Bob doesn't store the file.

**In email.** An open email has big buttons: **Reply**, **Reply to everyone**, **Forward**, **Star**, **Mark as read**, **Move out of inbox**, **Move to a folder**, **Spam**, and **Delete**, plus a button for each attached file. You can also say “reply”, “star it”, “delete it”, or “mark it as read”. Everything except sending has **Undo**. To send, press **Send…**, then **Yes, send it** on the question that names who gets it; **Save as a draft** keeps it in Drafts instead. **Add Cc or Bcc** is in the email form. Deleting asks first and moves the email to the Trash; Bob never empties the Trash.

**Attaching files.** Press **Attach a file** in the email form and pick one or more files, or drag them onto the form. On a phone this also offers photos and the camera. **Forward** keeps the files from the original email. The question before sending names the file, or how many there are. One email can carry up to 18 MB in up to 20 files, because most email services stop at about 25 MB and files grow by a third on the way. Files wait in the server's memory only, for up to 12 hours, and are dropped once the email is sent or saved. If Bob restarts in between, it asks for them again and sends nothing without them. Attaching isn't available for Outlook on a Windows PC.

Demo mode includes sample files and emails, so you can try all of this without Google or the companion.

## Talk to Bob and let it remember you

Bob keeps the current conversation in the browser tab, so follow-ups such as “Move it to Friday at 3” or “Make that shorter” build on what you just asked. Choose **New conversation** to start over.

Tell Bob things about you, such as “My name is Bryant” or “Remember that my sister Jo lives in Denver.” Ask “What do you know about me?” to review them, or “Forget that Jo lives in Denver” to remove one. Facts appear under **Memory → About you**, are stored in this browser, and travel with linked workspaces. Without a model key, Bob uses them to sign and tidy email drafts. With a model key, Bob also sends the recent conversation and your saved facts with each request so it can resolve references, personalize drafts, and answer general questions in its own words.

## Reminders and check-ins

Say "remind me to call Mom at 5" or "remind me to take my pills tomorrow morning" and Bob sets a reminder right away. When it is due, a card shows on the home page with Done, In 1 hour and Tomorrow. When you mention something coming up ("I have the dentist Thursday"), Bob quietly plans a friendly follow-up and later asks how it went. Bob greets you by name with a small personal touch each day.

Reminders and check-ins are listed under Memory, where you can pause, resume, or remove them, and see whether each reminder reached your phone.

## Notifications and sorted email

Bob offers **Turn on notifications** on the main screen, and **Tools → Notifications** has a switch for each kind, a test button, and the list of devices. Notifications are sent by Bob's server (Web Push), so they arrive with every Bob tab closed. On iPhone, add Bob to the Home Screen first (Share → Add to Home Screen) and open it from there. "Sent" means the phone's notification service accepted it, not that you saw it. Set `BOB_VAPID_PRIVATE_KEY` in production secrets so phones stay signed up across redeploys. See [docs/milestone-1.md](docs/milestone-1.md).

Bob can tell you about:

- **Reminders** you asked for (always on), retried if the notification service is down and never sent twice.
- **Important email**, with a one-line summary. Tapping it opens the email.
- **A morning roundup** after 8 am of what needs you and what can wait. Email that arrives between 9 pm and 8 am waits for it.
- **Calendar events** on your Google and Outlook calendars, about 15 minutes before they start. Calendars you can't change, events marked free, and invitations you declined stay quiet.
- **Bob's check-ins**, such as "How did the dentist go?"

**Tools → Sorted email** (or "Sort my email") lists new email under Needs you, Can wait, and You can skip these. *Skip this sender* and *This sender matters* teach Bob about a sender. Likely scams are flagged and never sent as important. Sorting only reads: it never sends, moves, deletes, or marks an email. While notifications are on, Bob checks every two minutes and sends the text of new unread email to the configured AI to sort it; turn off both email switches to stop that. One-line summaries are kept in your own database for 14 days. Without an AI key, Bob only separates obvious mass mail. Outlook read from your own Windows PC isn't sorted yet.

## Show Bob a photo or a link

Tap the 📷 button next to the microphone to show Bob a photo, such as a letter, a bill, a medicine label, or something on your screen. Bob explains what it says in plain words and warns you if it looks like a scam. Photos are shrunk in the browser, used only for that one answer, and never saved.

Paste a web link into your message ("what does this say? https://…") and Bob reads the page and sums it up. Bob only opens public HTTPS pages (plain http links are tried over HTTPS), never private network addresses. Saying "open https://…" or asking to fill in a grant form there still uses the browser helper.

## Bob gets to know you

- **One ongoing conversation.** Bob keeps your conversation in your own database, so it's still there tomorrow, on another device, and after a restart. **Clear conversation** clears the screen, and Bob still remembers what it learned.
- **Getting to know you.** The first time someone uses Bob, it asks five friendly questions: name, important people, what they enjoy, health or routine, and what they want help with. Every question can be skipped.
- **Learns as you talk.** When the model is on, Bob notices lasting things you mention, like "My granddaughter Lily started college", saves them under a topic, and shows "🧠 I'll remember: … [Undo]". It never keeps anything that looks like a password, PIN, card, or Social Security number.
- **What Bob knows about you** (Memory) shows that knowledge as topic pages (About me, Family & friends, Health, Home, Work & money, Hobbies & interests, Likes & preferences, Plans & dates), with when and how Bob learned each item. You can move, change, or forget anything, or **Forget everything about me**.
- **A kind tone.** Bob talks like a patient friend in plain words. If someone sounds hopeless or in danger, it responds warmly and points to 988 or 911.

## Let Bob look around and plan

With a model key, Bob runs as an agent. For each request it can check your calendar, search Gmail and Drive (when those searches are connected), look for open meeting times, and read a summary of your open tasks, projects, notes, and grant deadlines. Then it answers and proposes a plan. Choose **What I checked** to see what it looked at.

Bob never sends, saves, books, moves, or deletes anything on its own. Every proposed email, event, task, or note opens for your review first, and emails are always drafts you approve. The only thing Bob saves directly is a fact it remembers about you, and the answer offers **Undo** for that.

**Choosing a model.** Bob uses a quick model (`BOB_FAST_MODEL`, default Claude Sonnet 5.5 `claude-sonnet-5-5`, or `gpt-5.4-mini` on OpenAI) for simple requests and a deeper one (`BOB_STRONG_MODEL`, default Claude Opus 5.5 `claude-opus-5-5`, or `gpt-5.4`) for multi-step or judgment-heavy requests. An override is only used if it matches the AI in use (a `claude-` name for Claude). If the quick model can't finish or is unsure, Bob retries once with the deeper one.

**Tuning itself.** Saving a proposed draft, opening a proposed step, and the 👍/👎 buttons are recorded for each kind of request. When the quick model keeps missing for a kind of request, Bob switches to the deeper one, and it occasionally rechecks the quick model. When the quick model keeps working, Bob stops paying for the deeper one. A 👎 with a note is saved as a preference, and Bob follows it from then on. **Memory → How Bob is tuning itself** shows the numbers.

**Heads up.** The home page opens with a short look ahead: overdue and due tasks, waiting items, and close grant deadlines. With a model key, Bob also checks your calendar and inbox and suggests next steps. It refreshes at most every 30 minutes.

## Your work is backed up automatically

Projects, tasks, notes, facts, phrases, and grant records live in your browser. Bob also backs them up to its own server about once a minute when something changes, and when you leave the tab. If this browser's Bob data is ever cleared, for example by Safari's storage limits, Bob offers to restore the latest backup when you open it again. The backup is tied to this browser's Bob sign-in cookie. To move work to another browser, use **Linked devices**.

## Teach Bob your wording

Say or type “When I say check my day, I mean open my calendar.” Review the mapping and click **Remember phrase**. Bob will recognize the phrase in this browser, including when you say it aloud. Use “Show my learned phrases” to review or forget what you taught it. You can also teach a phrase when Bob gets stuck or after a browser run.

## Plan your day and run projects

Ask **“What needs my attention today?”** for tasks, project and grant deadlines, calendar events, waiting tasks, and recent drafts. Switch to **Next 7 days** for the week ahead. From the home prompt, ask **“Open the first item”** to pick up the first next action. **“Remind me to get the budget on Thursday”** opens a task with the date filled in. Saving it puts it on Today when due.

In **Projects & tasks**, save a project with its notes and next actions. Give each task a due date, an owner, and a status. Ask **“Who am I waiting on?”** for tasks marked Waiting. Tracked grants appear under Projects and on Today when a deadline is in range.

Try **“Search my work for the budget”** to search saved projects, tasks, grants, and draft information. The same results screen can search filenames through the paired Windows companion. **“Get my Friday update ready”** creates an editable summary from completed work, upcoming deadlines, and waiting tasks.

Ask **“What did you change?”** to see Activity and undo a recent project or task change. **“Undo that calendar move”** restores the previous time for the latest move in the active browser tab, using the event version to protect newer edits. Projects, tasks, and activity are stored in the current browser.

### Connected search, notes, and workflows

Connect **Google email and calendar** and **Google Drive search** in Connections. Search Work shows matching results with links to the original app. To search only one provider, ask **“Search Gmail for the budget”** or **“Search Google Drive for the budget.”** **“Check my inbox”** shows unread or starred messages. Choose **Track follow-up** to open a task draft. The Drive connection is separate from email and calendar. Enable both APIs on your Google Cloud project and configure the additional read-only scopes for your OAuth consent screen.

Use **Notes** or **“Take a note: Ask Jamie about the budget”** for text you want to find later. Under **Workflows**, save a named checklist. **“Run workflow monthly close”** opens a new project with those steps ready for review and saving.

### Continue from another device

Open **Linked devices**, create a workspace, and invite another browser with the single-use link. Both browsers must use the same Bob address. For phone access, run your private Bob instance behind an HTTPS reverse proxy that preserves the configured Host, set `BOB_ORIGIN` to that HTTPS address, and open it on both devices. Localhost is suitable for testing with separate browser profiles on the same computer.

Use **Sync now** to publish or retrieve the latest copy. If both devices changed the workspace, Bob asks which copy to keep and offers a backup first. The linked workspace includes tasks, projects, activity, notes, workflows, and organization and grant records. Google permissions, Windows pairing, and the browser extension remain specific to each browser. Choose **Download this device’s backup** and **Restore a workspace backup** to transfer a copy without linking devices.

### Schedule checks and review background work

Ask **“Every Monday at 9 a.m., check grant deadlines and attachments”** or open **Work queue**. Review the weekday, local time, time zone, and how far ahead to look, then save the schedule. Bob can run it with the browser closed while its server is running. It uses grant headings, deadlines, and attachment checklists last saved to the server by this browser. Results appear in the queue, and unread reports with deadlines appear on Today. You can run a check on demand or pause the schedule.

Choose **Prepare application packet** from a tracked grant and select a budget source. Bob queues the work, then shows the draft answers, source references, budget excerpts, and attachment checklist for review. Mark it ready to download a print-ready HTML document. Open it in a browser to print or save it as PDF. To include original files, choose them on the queue page and download the packet ZIP. Bob builds that ZIP in the current browser.

Ask **“What do you remember?”** to open Memory. Edit or remove phrases and remembered grant answers. Select a working organization to use its scoped phrases. An organization phrase takes precedence over the same global phrase only while you’re working with that organization. Grant facts still open in the organization profile.

Open [Bob 2.0](http://localhost:3210) in Chrome or Edge. Other browsers can use the text fields or keyboard dictation. Browser voice recognition may use the browser vendor's speech service, depending on the browser.

The home page starts with one prompt box for typing or talking, a short heads-up, and a few suggestions. Choose **Show calendar** to keep the calendar open under the prompt. Try “Open my calendar,” “Add an event called Project review tomorrow at 2 p.m.,” “Move Project review to Friday at 3 p.m.,” or “Open File Manager.” Bob opens an event editor for review before saving any calendar changes. Use **Tools** to jump to Calendar or open Quick links, Saved work, and Connections.

**Calendar** opens to 30 days starting today. Switch to **Week** for an hourly timeline and use the navigation buttons to move between periods. Click a day, a time slot, or **+** to add an event. Click an event for its details. Drag an editable event to a new date or time, or change its start and end in the editor on touch devices. Demo edits are saved in Bob. Connected Google and Outlook calendars show together, and a new event asks which calendar to use when there is more than one. Shared calendars you can only read are shown but can't be changed. **Delete event** always asks first. Adding, changing, or deleting an event with **Guests** asks first too, because the guests are emailed. An invitation from someone else has **Yes**, **Maybe**, and **No**. Editing a repeating event changes that one date.

**Edit links** lets you add, change, and remove shortcuts. Email, Calendar, and Notes are included to start. Shortcuts are saved in the current browser.

**File Manager** opens the companion’s paired folder in Windows Explorer on the PC. Keep the companion running and pair it again after updating its script.

**Easiest way:** right after someone connects Gmail, Bob shows a big **One more step** card with a **Download the helper** button (it's also under **Connections → Set up my computer**, and on any search that couldn't look at the computer). The download is a small `Bob helper setup.cmd` file with a one-time pairing code built in, good for 15 minutes. Opening it saves the companion to `%LOCALAPPDATA%\Bob`, connects to Bob, and searches Documents, Desktop, Downloads, and Pictures with nothing to type. Windows SmartScreen may say it protected the PC; the card tells the user to click **More info**, then **Run anyway**. The setup window closes by itself, and the helper then runs in the background.

- **Starts by itself:** a **Bob helper** shortcut in the person's own Startup folder starts it at each Windows sign-in. It gets the current version from Bob first.
- **Easy to see and stop:** right-click the **red stapler** by the clock to open Bob, see recent problems, stop until the next sign-in, or stop it for good.
- **Never as administrator:** Outlook refuses programs that run at a different permission level (error 80080005), and the helper needs no special rights. Even if the setup file is opened as administrator, the background helper is started at the normal level.

The card watches for the helper and says when the computer is connected. **Not now** hides the automatic prompt for a week.

To pair by hand instead:

1. In **Connections**, click **Pair with a code instead**. Copy the one-time pairing code.
2. In a second PowerShell window in this checkout, run:

   ```powershell
   .\companion\BobCompanion.ps1
   ```

   Enter the path to a small local folder containing proposals, then paste the code. Leave the companion window open. If you downloaded the script from your Bob instance, review it and use `Unblock-File -LiteralPath .\BobCompanion.ps1` if Windows marked it as downloaded. Follow your organization's execution policy if it blocks scripts.
3. For a test without Google credentials, enable **Demo mode**. Create a text file named `Acme Proposal.txt` in the shared folder if you need a sample.
4. Tap **Talk to Bob**, or type a request and press Enter. Try “Open my Acme Proposal,” “What’s on my calendar tomorrow?”, “Draft an email to Alex at example dot com about Friday saying I can make it,” or “Find the latest proposal and follow up with Alex at example dot com.”
5. For a file request, choose **Open on Windows** next to the result. For an email, edit and save the draft. Bob may ask for an email address or what the message should say. You can answer with **Talk to Bob** again. Saved drafts and follow-ups appear under **Saved work**. Expand a demo draft to reopen it.


## Privacy and security

**What goes to the AI.** Only what is listed under "Turn on Bob's AI", plus, while notifications are on or someone opens Sorted email, the sender, subject, and first 1,800 characters of new email. It goes from Bob's server straight to one AI company over an encrypted connection. The contents of files on a paired computer are not sent.

**Training.** Bob uses the paid business API, not a consumer chat app. [Anthropic](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training) and [OpenAI](https://developers.openai.com/api/docs/guides/your-data) both say they don't train on API data unless the account owner opts in. That isn't the same as never keeping it: [Anthropic deletes API inputs and outputs within 30 days](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), and keeps ones flagged for breaking its rules for up to 2 years. Zero retention needs an agreement with their sales team.

**Voice.** The microphone button uses the browser's own speech recognition. [In some browsers](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) that means the audio goes to a web service, usually the browser maker's (Google, for Chrome), to be turned into text. Bob only receives the text.

**What the internet can reach.** The sign-in page and Bob's own program files, which hold nobody's data. Everything else needs a login or a paired computer's token. Bob asks search engines not to list it.

**What the admin can see.** Admins can open **Tools → What people ask** (`/admin/requests`) to see what people asked, who asked, and whether it worked, so they know what to add. It lists the abilities Bob was asked for and doesn't have, most wanted first.

- **Kept:** the request itself and how it turned out. It sits in that person's own database (`asks.mjs`) and is read from there.
- **Not kept:** Bob's answers, photos, what emails, files, and calendars say, and replies to Bob's own questions, such as the text of an email. If someone puts that into the request itself ("email Jo saying I'm ill"), it is part of the request and is kept.
- **Hidden:** passwords, codes, long numbers, and email addresses, when Bob spots them. This is pattern matching, so it can miss some.
- **Deleted:** after 30 days, or right away with **Forget everything about me** in Memory. Encrypted daily backups keep a copy for up to 14 days more.
- **Told:** everyone sees a note on their home screen until they press OK, and it stays written in Connections. Without Google sign-in there is no admin, so nothing is logged.

**What is stored.** One database per person. Email and calendar sign-ins are encrypted inside it, passwords are kept only as salted hashes, and backups are encrypted as a whole. The live database file itself is not, so whoever controls the Replit account can read it, and anyone who controls the Replit, GitHub, or domain account can change what Bob does. Turn on two-step sign-in for all of them.

**Tricky emails.** Email text is treated as information, not orders. The AI has no tool that sends, deletes, or changes anything, risky actions wait for the person's Yes, and when Bob has read something this turn it only saves a new "fact" if it is in the person's own words. No AI is immune to being fooled, so read what an approval says before pressing Yes.

## Everyone gets their own Bob

When Google is set up (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`), people sign in with a big **Sign in with Google** button and stay signed in on that device for 30 days. Each person gets their own SQLite file at `data/users/<key>/bob.sqlite`. Their Google connections, paired computer, tasks, memory backups, and the agent's self-tuning all live there, and nothing is shared. The key is derived from the Google account with the server secret, so the folder name doesn't reveal the email address.

- **Invite-only:** only invited people can sign in. Anyone else sees a friendly "you haven't been invited yet" message.
- **Who's in charge:** set `BOB_ADMIN_EMAILS` to the admins' emails (comma-separated). If it isn't set, the plain emails in `BOB_ALLOWED_EMAILS` are the admins. These people always stay admins and can only be changed in the server settings. Until at least one admin is set, nobody can sign in.
- **Inviting people:** admins open **Tools → Who can use Bob** (or `/admin`) to invite someone by their Google email, make them an admin too, or remove them. Removing someone signs them out everywhere right away and disconnects their paired computer; their own data is kept in case they're invited back. Bob doesn't email invitations; the page gives you a message to copy and send yourself. The list is stored in `data/access.sqlite` (emails or names, roles, and password hashes only).
- **People without a Google account:** on the same page, **Add someone without a Google account** makes a login with a name and a password, no email needed. Bob makes an easy password (or type your own, 10 characters or more) and shows it once with a message to copy. **New password** replaces a forgotten one and signs them out everywhere. These people can't be admins. After 10 wrong tries for a name, that name waits 15 minutes. Adding a removed name again opens that name's old information, so use a different name for a different person.
- **Whole domains:** an entry starting with `@` in `BOB_ALLOWED_EMAILS`, like `@myfamily.org`, still lets everyone at that domain in.
- **Google "Testing" mode:** while the Google app is in Testing, each invited person must also be added as a test user in Google Cloud (OAuth consent screen → Audience → Test users).
- **Shared computers:** when someone else signs in on the same browser, Bob puts the previous person's local work away (it's already backed up to their own account) and brings the new person's work back automatically.
- **Sign out** is at the top of **Connections**.
- **Without Google** (local demo), each browser quietly gets its own private guest account. On Replit, set `BOB_DEMO=1` to force this even when the Google secrets are set.
- **Google Cloud setup:** sign-in uses the `openid`, `email`, and `profile` scopes on the same OAuth client and the same `/auth/callback` redirect URI. Add those scopes on the consent screen.
- Data from the old single `data/bob.sqlite` isn't moved over. Browser work comes back through each person's automatic backup.

## How approval works

Sending email, deleting email, events, or files on the computer, answering invitations, and any calendar change that emails guests go through one step on the server (`approvals.mjs`):

1. The route doesn't act. It saves the exact action, sealed, in the person's own database and answers `{ approval: { id, title, lines, yes } }`.
2. The page shows that question in the server's words (`public/approvals.js`).
3. Only `POST /api/approvals/approve` with that id runs what was saved. It works once, for ten minutes, for that person only. Anything sent along with the yes is ignored, and an email or event that changed in the meantime is left alone.

The AI can only look things up and propose. It has no way to answer an approval. To add a new risky action, return `approvals.ask(...)` from its route and add what it runs to `approvedActions` in `server.mjs`. `GET /api/approvals` lists the last 50 questions and how they ended.

## Several Google accounts

Once Google is connected, **Connections → Add another Google account** adds more, each with its email and calendars. The first one stays the main account.

- Finding, sorting, and alerts cover every account, and emails show which one they are in. Calendars appear together, and an event both accounts were invited to shows once.
- A reply goes out from the account the email came to. For a new email, **From** in the email form picks the address; the main one is the default. With more than one address, the question before sending names the one it goes out from.
- If Google ends one connection, the others keep working and **Reconnect** appears next to that account.
- Google Drive search uses the one account chosen under **Connect Google Drive search**.
- While the Google app is in **Testing**, every extra address must also be added under **Audience → Test users**, or Google shows “Access blocked”. Google also ends each connection after seven days. Bob then says which account it lost on the main screen, in Connections, and next to search results, with a **Reconnect** button. A work or school account may need its administrator to allow Bob.

The main account lives in `google_tokens`. The others are linked accounts (`gmail-box.mjs`) with the same methods as Outlook and IMAP mailboxes.

## Other email: Outlook, Yahoo, iCloud, AOL, and more

In **Connections → Outlook and other email**, people press **Connect Outlook** or **Add a different email**. This works for everyone who can sign in to Bob, including people with a name and password.

- **Outlook, Hotmail, Live, and Microsoft 365** use a Microsoft sign-in, which needs this one-time setup by the person who runs Bob:
  1. Sign in to the [Microsoft Entra admin center](https://entra.microsoft.com). Microsoft only lets you register an app from a directory. If it says you don't have one, create an [Azure account](https://azure.microsoft.com/free) first.
  2. Open **App registrations → New registration**. Name it `Bob`. Under **Supported account types**, choose **Accounts in any organizational directory and personal Microsoft accounts**.
  3. Under **Redirect URI**, choose **Web** and enter `https://your-bob-address/auth/microsoft/callback`. Then press **Register**.
  4. Copy the **Application (client) ID** into the `MICROSOFT_CLIENT_ID` secret.
  5. Open **Certificates & secrets → New client secret**. Copy its **Value** (not the Secret ID) into `MICROSOFT_CLIENT_SECRET`. It is shown only once, and it lasts at most 24 months, so note when it runs out.
  6. Restart or republish Bob.

  Bob asks each person for `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, and `offline_access` when they connect. An Outlook account connected before the calendar was added keeps working for email; press **Connect Outlook** again to add its calendar. A work or school account may also need approval from the person who manages that organization's Microsoft 365.
- **Yahoo, iCloud, AOL** use IMAP and SMTP with an *app password*. Bob shows the steps in plain words, plus a button that opens the provider's app-password page. **Something else** asks for the incoming and outgoing server names too. Bob checks the login before saving it.
- Each linked account is stored in that person's own database, with the password or token sealed by the server secret. Find searches Gmail and every linked mailbox together. Reading, attachments, starring, marking read, archiving, moving to folders, spam, deleting, replying, and forwarding work the same way, and **sending and deleting always ask first**.
- **Calendars:** Outlook calendars come with the Outlook sign-in. Yahoo, iCloud, and AOL calendars aren't connected yet, only their email.

### Outlook on a Windows PC, without a Microsoft key

**Connections → Use Outlook on my computer** uses the mail and calendar already in the classic Outlook program (such as Outlook 2019) through the Bob helper. It needs no Microsoft setup.

1. On the PC that has Outlook, sign in to Bob and press **Use Outlook on my computer**. If the helper isn't running yet, Bob walks through setting it up first.
2. A question from Bob appears on that PC, naming the mailboxes and the Bob account. Press **Yes**. No answer within two minutes counts as No.
3. Ask Bob something like "find the email from Dana about the roof."

- **Email:** Bob can search, read, star, archive, move, reply, save drafts, send, and move an email to Deleted Items. It never empties Deleted Items.
- **Calendar:** the helper can list, add, change, move, and delete events in each account's main calendar, and answer invitations. Events other people organize can only be answered or removed. Guests on a repeating event have to be changed in Outlook. So does taking a guest off an event.
- **A Yes given before Bob could make changes** still covers reading only. Press **Use Outlook on my computer** again to see the new question. The helper itself checks this, not just the server.
- **Undoing a delete** puts the email back in its old folder, or in the Inbox if the helper has restarted since.
- **If the helper stops halfway through a change,** Bob says it isn't sure whether the change happened. It never tries it a second time by itself.
- **What is searched:** the person's own accounts in Outlook, in every mail folder except Deleted, Junk, and Drafts. Shared mailboxes and archive files are left out. Matching emails are sent to that person's Bob to show them, and to the AI provider when the AI answers. Bob doesn't store them.
- **The PC has to be on** with the helper running (the **red stapler** by the clock). Bob says so when it can't reach it.
- **Not supported:** the "new Outlook" and Outlook in a web browser.
- **If Outlook asks whether a program may access email information,** press **Allow**. Outlook normally only asks when it thinks the antivirus is off or out of date. Bob does not go around that question.
- **If Windows can't connect Bob to Outlook,** Outlook is stuck, or one of the two was opened with "Run as administrator". Restart the PC and open both the normal way. If Windows says the class isn't registered (80040154), run a Quick Repair of Office. For anything unexpected, Bob shows what Windows said, and so does the helper window.
- **To stop:** press **Disconnect** next to the account in Connections.
- **Updating an older helper:** press **Set up my computer** and open the new file. After that it updates itself each time Windows starts.

The helper code is tested against a pretend Outlook when PowerShell 7 is installed (`BOB_TEST_PWSH` can point to it); otherwise those tests are skipped.

## Enable Gmail and Google Calendar

The pilot operator does this once. Testers then use **Connect Google** and approve the account permissions.

1. In a Google Cloud project, enable the Google Calendar API. Enable the Gmail API too for email.
2. Configure the OAuth consent screen. Under **Data Access**, add the scopes `gmail.modify`, `calendar.events`, `calendar.events.freebusy`, `calendar.calendarlist.readonly`, and (for Drive search) `drive.metadata.readonly`. Add pilot testers if the app is in Testing. In Testing, Google ends each connection after seven days, so people have to reconnect weekly; **Audience → Publish app** stops that. An app Google hasn't verified shows a warning page when connecting and is limited to 100 people. Create a **Web application** OAuth client with authorized redirect URI `http://localhost:3210/auth/callback`.
3. Copy `.env.example` to `.env`, fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then restart Bob.
4. In **Connections**, choose **Connect Google email and calendar**, and tick every box Google shows. (**Connect only Google Calendar** and **Connect only Gmail** ask for less.) Once connected, Bob starts in live mode. Use the **Demo mode** checkbox to switch back to sample events at any time. If you connected before Bob could change everything, Connections shows **Reconnect Google**; until then the older permissions keep working.

Bob checks the primary calendar and attempts to check the recipient's free/busy calendar. When sharing is unavailable it labels suggestions as availability from your calendar. Slots are weekdays from 9 a.m. to 5 p.m. in the browser timezone, within the next seven days. Google sign-ins stay connected across restarts. Bob saves them encrypted in its database and renews them automatically. Set `BOB_SECRET` to a long random value to choose the encryption key yourself; otherwise Bob creates `secret.key` next to the database. Choose **Disconnect** to remove a saved sign-in. If you connected before this change, connect once more so Google grants renewal.

## Texting Bob

Bob can answer texts on a Twilio number. Someone texts the number, Bob runs the same agent as the chat for that person, and texts the answer back. Only the phone numbers listed in `BOB_SMS_CONTACTS` get an answer; texts from any other number are ignored, so strangers can't run up the bill. Anything that sends, saves or deletes still needs a tap in Bob, so a text only says what Bob would do and links to Bob.

1. In Replit **Secrets**, add `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` (Twilio console, Account info), `TWILIO_PHONE_NUMBER` (for example `+14842184699`) and `BOB_SMS_CONTACTS`: each phone and the email or name that person signs in to Bob with, like `+16105550100=you@example.com`, separated by commas. Optional: `BOB_SMS_TIME_ZONE` (default `America/New_York`).
2. In Twilio, open the number, and under Messaging set **A message comes in** to Webhook, `https://bob.lucasalign.com/sms/twilio`, HTTP POST.
3. Publish Bob. Texting stays off until all four secrets are set.

US carriers block texts from a local (10DLC) number until the number is registered for A2P 10DLC (a brand and a campaign), so Bob can receive texts before that but its replies won't arrive. Bob checks Twilio's signature on every incoming text, keeps the last few texts of each conversation in memory only (they start fresh after six quiet hours or a restart), and answers at most 30 texts an hour per phone.

## Windows and phone

Until the person allows the whole computer, the companion searches only the selected folder and its subfolders. It skips links and junctions, and returns filenames, folder names, modification times, and a short preview of text and Word files. **Open on Windows** uses the file's default app on the paired PC. Bob pairs one Windows companion per browser session. Pairing survives a Bob restart: the server keeps only a hash of the helper's token, and the helper saves its token for the Windows user (encrypted with DPAPI) under `%LOCALAPPDATA%\Bob`, so reopening the helper reconnects without a new code. **Disconnect Windows** removes the pairing for good. Pair again after upgrading from the proposal pilot.

With no API key, Bob uses browser speech, built-in request patterns, and your dictated wording. File search uses names, common file types, and a yesterday filter. The proposal workflow uses a template.

## Turn on Bob's AI (Claude)

Add your Anthropic API key as `ANTHROPIC_API_KEY` (in Replit Secrets, or the server's `.env`) and restart Bob. Bob then runs on Claude: Claude Sonnet 5.5 for quick requests and Claude Opus 5.5 for harder ones, including photos and shared links. If a request is ever declined by Claude's safety checks, the API hands it to another Claude model automatically. An OpenAI key (`OPENAI_API_KEY`) still works instead; if both are set Bob uses Claude unless `BOB_AI_PROVIDER=openai`. With no key, Bob uses the built-in parser and drafting flow, and falls back to those when the AI is unavailable. In **Connections**, Bob shows which AI is on.

When enabled, Bob sends the current request text or dictated email notes, any photo you share, the last few turns of the conversation, your saved facts, a summary of your open tasks, projects, notes, and grants, and the results of any calendar, Gmail, or Drive lookups it makes to the AI provider (Anthropic or OpenAI), including in demo mode. The server keeps the key out of the browser. The model interprets requests and suggests draft text. Bob asks for missing addresses, shows file matches for selection, and saves an email only after you review it. Keep the keyed instance private to your test group.

The default server binds to loopback. For a phone pilot, run Bob behind a trusted HTTPS reverse proxy, preserve the public Host header, register the HTTPS OAuth callback, and set `BOB_ORIGIN` to that public origin. Keep the Node port behind the proxy. Open the HTTPS link on the phone, generate the pairing code on the phone, then start the Windows script with `-Server https://your-bob-host` and paste that code. The paired PC must be online for local searches. Use a private test deployment. Sessions and saved follow-ups are browser-specific in this pilot.

## Checks

Run `node --test` on Windows. The integration test launches Bob and the actual PowerShell companion against a temporary fixture folder. Google behavior is tested separately with controlled responses.
