# FRE Surgery Video Uploader

A small web page that uploads a week's worth of cataract-surgery MP4s (45–55 at a time, there is no 15-video cap) from the USB drive straight to YouTube as **unlisted** videos. It then gives you one-click tools to email or text each patient their video link and the survey link.

- **100% static:** HTML, CSS and JavaScript (ES modules). There is no install, no build step and no server-side code. It runs from GitHub Pages or any static file server.
- **No patient information anywhere.** The app only knows the machine-generated video number (e.g. `10428`). It never asks for, stores or sends patient names, emails or phone numbers. The "Draft Email" button opens your email program with **no recipient**. You add the patient's address there, from your paper list.
- **One outside dependency:** Google Identity Services (`https://accounts.google.com/gsi/client`) for "Sign in with Google". There are no other CDNs, fonts, analytics or libraries.
- Videos go **directly from the browser to YouTube** using Google's resumable upload API. They are sent in 8 MB pieces, one video at a time, with automatic retry. You can pause and resume.

## Run it

ES modules do **not** work from `file://`. Serve the folder over `http://` (or `https://`):

```sh
cd fre-surgery-video-uploader
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

Or publish it with **GitHub Pages**: Settings → Pages → deploy from the branch, root folder. It will be at `https://<github-user>.github.io/<repo>/`.

## Weekly workflow

1. Plug in the USB drive. Open the page and **Sign in with Google** (Dr. Fogg's YouTube account).
2. Drag all the MP4s from the USB drive onto the drop zone, or click **Choose video files** and select them all (Ctrl+A).
   - Each file's number becomes its YouTube title (`10428.mp4` → `10428`). You can edit a title before its upload starts.
   - Click **Remove** on anything you don't want to upload. Files already in the list are skipped if you add them again.
3. Click **Start upload**. Videos upload one at a time. Keep the tab open; the browser reads straight from the USB drive.
   - **Pause** stops after the 8 MB piece currently uploading. **Resume** continues from that exact byte.
   - Brief network drops, `429` and `5xx` errors are retried automatically with increasing waits (1 s, 2 s, 4 s … up to 64 s, 8 tries).
   - If Google sign-in expires mid-batch (tokens last about an hour), uploads pause and a red bar appears. Click **Sign in again** and the batch continues from the interrupted video and byte.
   - If a video fails for good (e.g. quota used up), its row says why and the next video starts. Click **Retry** on that row later.
4. When a row shows **Done ✓**, use its buttons:
   - **Draft Email**: opens a new email with the subject and body already filled in (video link and survey link). Type the patient's address and send.
   - **Copy Text**: copies a short SMS-ready message, for patients with only a phone number.
   - **Copy Link**: copies just the YouTube link.
   - **Sent ✓**: a checkbox to track your progress. It is not saved; it clears when the page is closed.
5. Click **Download CSV** to keep a record (`video_title,filename,youtube_url,status,uploaded_at`). The list itself is **not saved** when you close the tab, and the browser warns you before closing if there are uploaded videos not marked as sent.

### Settings

Open **Settings** to change:
- the Google OAuth Client ID
- the Survey URL
- the email subject and body
- the SMS text
- an optional default video description
- the privacy setting: **Unlisted** (default) or **Private**

`{{VIDEO_URL}}` and `{{SURVEY_URL}}` in the templates are replaced automatically. Settings are saved in this browser's `localStorage` and contain no patient information. **Public is never offered.** Note that patients cannot open **Private** videos unless the video is shared with their Google account, so keep **Unlisted** for patient links.

## Demo Mode (try it before setting up Google)

Tick **Demo mode** in the top bar. A yellow **DEMO MODE — no real YouTube upload** banner appears, and nothing leaves the computer.

- Click **Add sample demo videos** to add `10428.mp4`, `20915.mp4` and `33771.mp4`. These are synthetic, with no real video data. You can also drop real local MP4s; their bytes are read, but nothing is uploaded.
- **Start upload**, **Pause**/**Resume**, progress bars, **Draft Email**, **Copy Text**, **Copy Link**, **Sent ✓**, **Clear** and **Download CSV** all work.
- Demo mode runs the *same* upload engine against a fake YouTube server in the page. The links (`https://youtu.be/demo0000001` …) are fake and marked "(demo)" in the table and the CSV.
- Demo mode can only be switched while nothing is uploading or paused.

## 3-minute Google Cloud OAuth setup

Do this once, signed in as the Google account that owns the YouTube channel (or one that manages it).

1. **Create a project and enable the API.** In <https://console.cloud.google.com/>, create (or pick) a project. Then go to **APIs & Services → Library**, search **YouTube Data API v3**, and click **Enable**.

2. **Check the upload quota — please verify this yourself.** Look at **APIs & Services → YouTube Data API v3 → Quotas & System Limits**, and the current [quota cost table](https://developers.google.com/youtube/v3/determine_quota_cost).
   - **Not verified:** I could not open Google's documentation while building this (web access was blocked), so I can't confirm the current numbers.
   - The long-standing model is a 10,000 unit/day default per project, reset at midnight Pacific time. `videos.insert` has been listed at **1,600 units** for years, which works out to about **6 uploads/day**. At that rate Madi's 45–55/week would need several days or a quota increase (free, via the "YouTube API Services – Audit and Quota Extension Form").
   - The brief for this project says `videos.insert` costs **100 units** (about 100 uploads/day). It also says Google changed the quota model for projects created after **December 2025**, possibly giving `videos.insert` its own default daily limit (for example 100 calls/day). If either is true, 45–55/week fits easily.
   - **Trust what your project's Quotas page shows**, not this README. If you hit the limit, affected rows show `403 quotaExceeded`; click **Retry** after midnight Pacific.
   - **Also important:** Google's docs (as of this writing) say videos uploaded through **unverified API projects created after 28 July 2020 are locked to private** until the project passes a YouTube API compliance audit. Private videos can't be opened from patient links. The app detects this: if YouTube reports a privacy setting different from what you asked for, the row shows a yellow warning. If you see it, submit the audit form from step 2 before relying on the links.

3. **OAuth consent screen.** In **Google Auth Platform / APIs & Services → OAuth consent screen**, choose **External** and fill in the app name and support email. Leaving it in **Testing** mode is fine. Under **Test users**, add Dr. Fogg's Google account (the YouTube channel owner). In Testing mode, sign-in may ask you to re-approve about every 7 days.

4. **Create the Client ID.** In **Credentials → Create credentials → OAuth client ID**, choose **Web application**. Under **Authorized JavaScript origins**, add exactly where the page runs (no trailing slash, no path), for example:
   - `https://foggprojects.github.io` (GitHub Pages)
   - `http://localhost:8000` (local)

   No redirect URI is needed. Copy the **Client ID** (`…apps.googleusercontent.com`), paste it into **Settings → Google OAuth Client ID**, and click **Save settings**. The Client ID is stored only in your browser; it is never committed to this repo. There is no client secret.

Then turn Demo mode off and click **Sign in with Google**. Allow pop-ups for the page if the browser blocks them.

## What is verified vs. not verified yet

**Verified (automated, `node --test`, 55 tests):**
- Filename → title parsing.
- 8 MB / 256 KB chunk math.
- Session initiation headers and metadata, including `unlisted` and never `public`.
- Multi-chunk `PUT` with `Content-Range`, `308` handling and the final `200`/`201` video ID.
- Retry with exponential backoff on `429`, `5xx` and network errors, with `bytes */total` probing and `Range` offset recovery.
- `401` → pause → re-auth → resume from the exact chunk with the new token.
- Pause/resume and one-at-a-time sequencing.
- Failure handling and Retry; the Demo Mode flow.
- Templates and `mailto:` encoding (no recipient).
- CSV escaping and formula-injection protection.
- A static security audit: no `innerHTML`/`outerHTML`/`insertAdjacentHTML`, no `console` logging, no external URLs except Google sign-in and YouTube API endpoints, no secrets or client IDs.

**Verified manually (headless Chrome against `python3 -m http.server`):**
- In Demo Mode: add the samples, edit a title, start, pause at 46%, resume, all 3 done, links shown, Draft Email `mailto:` built, action buttons present, Sent ✓ works.
- Settings persist to `localStorage` (non-PHI keys only).
- The file picker adds a real local file.
- Start without a Client ID prompts for one.
- With a Client ID set, the Google sign-in script loads under the page's Content Security Policy and builds the correct OAuth request for the `youtube.upload` scope. (The headless browser blocked the pop-up, and the app showed its "allow pop-ups" message.)

**NOT verified yet:**
- **Live Google OAuth sign-in** with a real Client ID and Dr. Fogg's Google account.
- **Live YouTube upload** to Dr. Fogg's channel: the real server's responses, CORS exposure of the `Range` header on `308`, the actual quota numbers, and whether the API project needs the audit to get unlisted videos.
- Copy-to-clipboard in Madi's actual browser.
- Drag-and-drop and reading 50+ files directly off the USB drive on the office PC.
- How the clinic network handles long uploads, and how the office mail client handles long `mailto:` links.
- Whether office IT allows `accounts.google.com` and `www.googleapis.com`.

## Project layout

```
index.html            page markup (+ Content-Security-Policy)
css/style.css         styles
js/app.js             DOM wiring (createElement/textContent only)
js/uploader.js        resumable-upload state machine + sequential queue (injected fetch/sleep/token/slice)
js/mock-fetch.js      Demo Mode fake YouTube upload server + synthetic sample files
js/chunks.js          chunk math / Content-Range / Range parsing
js/filename.js        filename → title
js/templates.js       email/SMS templates, mailto:, YouTube links
js/csv.js             CSV export with formula-injection protection
js/settings.js        localStorage settings (non-PHI)
tests/*.test.mjs      node --test suites (no npm dependencies)
```

Run the tests with Node 18+: `node --test`

Security notes:
- The OAuth access token is kept only in memory. It is never written to `localStorage` and never logged.
- The page's CSP allows scripts only from itself and Google Identity Services, and network connections only to `www.googleapis.com` and Google's sign-in endpoint.
- `style-src` includes `'unsafe-inline'` because the Google sign-in script injects inline styles.
