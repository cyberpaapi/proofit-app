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
