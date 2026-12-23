# Surgery Video Uploader

Static, zero-install browser tool for uploading surgery MP4 videos directly to YouTube. Every video starts as **Public** and can be switched to **Unlisted** one video at a time before it uploads. After uploading, it sends each patient their video link by email from the signed-in Google account, one row at a time with **Send** or all at once with **Email Everyone**. Includes CSV export.

- **100% client-side:** No backend server and no database. Patient email addresses typed into the list stay in the page's memory only and are never saved in the browser. They go only to Google's Gmail API, as the recipient of that patient's email, after you confirm.
- **Direct to YouTube:** Videos stream straight from the browser to YouTube's official resumable upload API.
- **Send-only email:** The page asks for the `gmail.send` permission, which can send email but cannot read the inbox.

## One-time setup (Google OAuth Client ID)

1. Sign into [Google Cloud Console](https://console.cloud.google.com/) with the Google account that owns the YouTube channel, create a project, and enable **YouTube Data API v3** and **Gmail API**.
2. Under **Google Auth Platform → Data Access**, add the scopes `https://www.googleapis.com/auth/youtube.upload`, `https://www.googleapis.com/auth/gmail.send`, (optional, to show the chosen channel's name and photo) `https://www.googleapis.com/auth/youtube.readonly`, and (optional, to show the Gmail account) `https://www.googleapis.com/auth/userinfo.email` and `https://www.googleapis.com/auth/userinfo.profile`. Under **Audience**, add the channel's Google account under **Test users** (if in Testing mode).
3. Under **APIs & Services → Credentials → Create Credentials → OAuth client ID → Web application**, add the hosted page origin (for example `https://foggprojects.github.io`) under **Authorized JavaScript origins**, and add the exact page URL `https://foggprojects.github.io/fre-surgery-video-uploader/` under **Authorized redirect URIs**. Sign-in happens in the same tab (a redirect to Google and back), so no pop-ups are needed.
4. The **Client ID** is pre-filled in **Settings & Email Template**. Paste a different one there and click **Save settings** only if it changes.

## Usage

1. Click **Connect YouTube** and, when Google asks which channel to use, pick **Fogg Cataract Surgery** (@foggcataractsurgery). Click **Connect Gmail** for sending (defaults to stevenfoggmd@gmail.com). The top bar shows the connected channel and Gmail account. **Connect both YouTube and Gmail before dragging in videos**: connecting sends the tab to Google and back, which reloads the page and clears any videos already in the list (the page asks before doing that). Use **Switch** on the YouTube pill to pick a different channel. (Or enable **Demo mode** to test without uploading or sending.)
2. Drag and drop or select MP4 files, then click **Start upload**.
3. Before uploading, set any video's **Visibility** to Public if it should be public.
4. Check the subject and body in **Settings & Email Template** (use {{LINK}} where the video link goes). As videos finish, type each patient's email. Click **Send** on one row, or **Email Everyone** to send every finished row that has a valid email. You confirm the list (and the sending account) before anything is sent. Sent rows show **Sent ✓** and are never sent twice. **Download CSV** saves the list of links.
