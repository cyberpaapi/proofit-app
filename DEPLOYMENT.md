# ProofIT AI — Vercel deployment

Deploy the **entire source folder**, not only `dist` and not only `Editor.tsx`.

## Important plan note

Vercel Hobby is free but restricted by Vercel to personal, non-commercial use. It is suitable for a private test deployment. A client/business production deployment requires Vercel Pro under Vercel's current terms.

## 1. Create deployment secrets

From this project folder run:

```powershell
npm install
npm run setup:secrets
```

Store `WORKSPACE_PASSWORD` in a password manager. It is the password used on the ProofIT login screen. Add `APP_PASSWORD_HASH` and `SESSION_SECRET` to Vercel; do not add `WORKSPACE_PASSWORD`.

## 2. Put the source in GitHub

Create a private GitHub repository and upload the full project source. Do not commit `.env`, `node_modules`, or `dist`.

## 3. Import into Vercel

1. In Vercel, choose **Add New > Project**.
2. Import the GitHub repository.
3. Vercel should detect **Vite** automatically.
4. Build command: `npm run build`.
5. Output directory: `dist`.

## 4. Add private storage

1. Open the Vercel project.
2. Go to **Storage** and create a **Blob** store.
3. Select **Private** access.
4. Connect it to this project. Vercel adds `BLOB_READ_WRITE_TOKEN` automatically.

Private access cannot be changed after the Blob store is created, so verify it says **Private** before continuing.

## 5. Add environment variables

In **Project Settings > Environment Variables**, add these for Production, Preview, and Development:

- `APP_PASSWORD_HASH` — generated in step 1
- `SESSION_SECRET` — generated in step 1
- `GEMINI_API_KEY` — required for PDF report import; or use `OPENAI_API_KEY` for text/DOCX imports
- `GEMINI_MODEL` — optional; defaults to `gemini-3-flash-preview`

The AI keys are server-only and are no longer compiled into browser JavaScript.

## 6. Deploy and verify

Click **Deploy**, then verify:

1. The password screen appears.
2. Create a blank report and type in several fields.
3. Upload 30+ photos and confirm focus stays in the active field.
4. Return to the dashboard and refresh; the report should remain.
5. Open the deployed URL on a second device, sign in, and confirm the same report appears.
6. Add two documents, select them with a report, and use **Download together**. The ZIP should contain the documents and a generated PDF.

## Existing browser data

On the old installation, use **PDF branding & backup > Export backup**. On the deployed app, use **Import backup**. The import uploads all saved report records to the private cloud workspace.

## Local development

`npm run dev` runs the front end in local-only mode. To test login, API routes, Blob, and AI locally, install/login to the Vercel CLI, link the project, pull environment variables, then run:

```powershell
npx vercel link
npx vercel env pull .env.local
npm run dev:cloud
```

## How cloud saves are protected

- Every cloud save of a report is written as a new file under `proofit/reports/<reportId>/`; saved files are never overwritten in place.
- The shared index (`proofit/workspace.json`) stores a revision number per report. A save is accepted only if the computer was working from the current revision. A save from an out-of-date copy is refused, kept as a "Not merged" copy, and the user is asked to load the latest version.
- Index writes are compare-and-swap (ETag), so two computers saving at the same time cannot drop each other's changes.
- Opening a report always loads the newest revision. Edits on a computer that never reached the cloud are uploaded automatically if nobody else changed the report, or kept as a "Not merged" copy if someone did.
- Dashboard → View → **Previous versions** lists the saved copies (up to 5, one per editing session per 15 minutes, plus up to 5 "Not merged" copies) with a Restore button. Limits are constants at the top of `src/lib/cloud-workspace.ts`.
- After deploying a change to the cloud data layout, bump `CLIENT_VERSION` / `MIN_CLIENT_VERSION`; tabs still running old code are refused and show "Reload to keep saving".

## Photos are stored once

- In the browser a report still keeps its photos inline. The copy sent to the cloud does not: each photo is uploaded once to `proofit/assets/<fingerprint>.<ext>` and the report file holds a short reference to it (`proofit-asset:<fingerprint>.<ext>`). See `src/lib/cloud-assets.ts`.
- A save therefore uploads the text plus any photos the cloud does not have yet, instead of the whole report. Saved versions of a report share their photos.
- Opening a report downloads the small report file, reuses photos already on the computer and downloads the rest. If any photo cannot be fetched the report does not open (it never opens incomplete).
- Reports saved before this change (photos inside the file) still open and are converted on their next save.
- Photo files are never deleted automatically. If storage is moved to another account, copy `proofit/assets/` together with `proofit/reports/` and `proofit/workspace.json`.
- Pages announce their version (`x-proofit-client`). Pages older than `MIN_CLIENT_VERSION` are refused and told to reload, because they would misread reports whose photos are stored separately.
