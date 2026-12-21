# Surgery Video Uploader

Static, zero-install browser tool for uploading surgery MP4 videos directly to YouTube as **Unlisted**, with one-click email drafts, SMS text copy, and CSV export.

- **100% client-side:** No backend server, no database, and no patient information entered or stored anywhere.
- **Direct to YouTube:** Videos stream straight from the browser to YouTube's official resumable upload API.

## One-time setup (Google OAuth Client ID)

1. Sign into [Google Cloud Console](https://console.cloud.google.com/) with the Google account that owns the YouTube channel, create a project, and enable **YouTube Data API v3**.
2. Under **APIs & Services → OAuth consent screen**, add the scope `https://www.googleapis.com/auth/youtube.upload` and add the channel's Google account under **Test users** (if in Testing mode).
3. Under **APIs & Services → Credentials → Create Credentials → OAuth client ID → Web application**, add the hosted page origin (for example `https://foggprojects.github.io`) under **Authorized JavaScript origins**.
4. Open the app, open **Settings**, paste the **Client ID** and your **Survey URL**, and click **Save settings**.

## Usage

1. Click **Sign in with Google** (or enable **Demo mode** to test without uploading).
2. Drag and drop or select MP4 files, then click **Start upload**.
3. Use **Draft Email**, **Copy Text**, **Copy Link**, or **Download CSV** as videos finish.
