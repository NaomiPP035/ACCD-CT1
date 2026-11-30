# Local development and Vercel deployment

## Local

1. Keep the real provider credentials in `.env.local` in this directory. The file is ignored by Git.
2. Install or run the Vercel CLI, then start the local Vercel runtime:

   ```powershell
   npx vercel dev
   ```

3. Open the local URL printed by the CLI. Use the site through this server so `/api/image` is available; opening `cat.html` directly as a `file://` URL will not run the serverless function.

## Deploy

1. Create a Vercel project and set its **Root Directory** to `CT3 W5/HW`.
2. Add `NASA_API_KEY`, `GIPHY_API_KEY`, `CAT_API_KEY`, and `DAILY_API_LIMIT` under the Vercel project's Environment Variables for the environments you will deploy. Enter credentials only in Vercel's settings, not in source files or deployment logs.
3. Deploy the project. The rewrite in `vercel.json` serves `cat.html` at `/`; the function is available at `/api/image`.

The function accepts only the fixed `nasa`, `giphy`, and `cat` sources, rejects cross-origin browser requests, limits each client to 12 requests per minute, and caps requests per warm function instance per UTC day. Vercel serverless instances do not share in-memory counters, so the daily cap is a per-instance safeguard, not a strict project-wide quota. Set usage alerts or hard limits with each API provider; use a shared rate-limit store if a strict global quota is required.
