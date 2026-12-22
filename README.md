# Surgery Video Uploader

Static, zero-install browser tool for uploading surgery MP4 videos directly to YouTube. Every video starts as **Unlisted** and can be switched to **Public** one video at a time before it uploads. Includes one-click Gmail drafts, email drafts, SMS text copy, and CSV export.

- **100% client-side:** No backend server and no database. Patient email addresses typed into the list stay in the page's memory only and are never saved in the browser or sent anywhere except into the Gmail draft you open.
- **Direct to YouTube:** Videos stream straight from the browser to YouTube's official resumable upload API.

## One-time setup (Google OAuth Client ID)

1. Sign into [Google Cloud Console](https://console.cloud.google.com/) with the Google account that owns the YouTube channel, create a project, and enable **YouTube Data API v3**.
2. Under **APIs & Services → OAuth consent screen**, add the scope `https://www.googleapis.com/auth/youtube.upload` and add the channel's Google account under **Test users** (if in Testing mode).
3. Under **APIs & Services → Credentials → Create Credentials → OAuth client ID → Web application**, add the hosted page origin (for example `https://foggprojects.github.io`) under **Authorized JavaScript origins**.
4. Open the app, open **Settings**, paste the **Client ID** and your **Survey URL**, and click **Save settings**.

## Usage

1. Click **Sign in with Google** (or enable **Demo mode** to test without uploading).
2. Drag and drop or select MP4 files, then click **Start upload**.
3. Before uploading, set any video's **Visibility** to Public if it should be public.
4. Paste your subject and body into **Email Template** once (use {{LINK}} where the video link goes). As videos finish, type the patient's email if you have it and click **Open in Gmail** to open a pre-filled draft. **Draft Email**, **Copy Text**, **Copy Link**, and **Download CSV** are also available.
