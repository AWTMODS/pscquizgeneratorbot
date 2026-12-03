# Kerala PSC Telegram Quiz Bot (`@kerala_pscquiz`) — Vercel Edition

A **100% free** Telegram webhook + scheduled Quiz Bot hosted on **Vercel**.  
It scrapes real Malayalam Kerala PSC previous-year & mock-test MCQs and posts native Telegram **Anonymous Quiz** polls (`sendPoll` with `type: "quiz"`, `is_anonymous: true`) to `@kerala_pscquiz`.

## Endpoints
- `GET /api/health` (and `/`) — Health check JSON
- `POST /api/webhook` (and `/webhook`) — Telegram Bot Webhook endpoint
- `GET /api/cron` — Scrapes & posts Kerala PSC quiz poll(s) to `@kerala_pscquiz`

## Webhook Commands
- `/start` or `/help` — Show bot status & commands
- `/quiz` — Send an interactive Kerala PSC quiz right in the current chat
- `/post [1-5]` — Scrape & post 1–5 quizzes immediately to `@kerala_pscquiz` (admin only)
- `/scrape` — Scrape the next batch of Kerala PSC papers into the pool (admin only)
- `/stats` — Check pool size, posted count, and archive progress
- `/reset` — Clear posted history (admin only)

---

## 1. Prerequisites
1. **Create a Bot** with [@BotFather](https://t.me/BotFather) (`/newbot`) and copy the token.
2. **Add the Bot as Admin to `@kerala_pscquiz`**:
   - Open `@kerala_pscquiz` -> **Administrators** -> **Add Admin** -> select your bot.
   - Enable **Post Messages**.
3. **Push this repository to GitHub** and sign up for a free **Vercel** Hobby account.

---

## 2. Deploy on Vercel (Free)
1. In Vercel Dashboard, click **Add New -> Project** and import your GitHub repo (`pscquizgeneratebort`).
2. Add **Environment Variables** in **Settings -> Environment Variables**:
   - `TELEGRAM_BOT_TOKEN` = your BotFather token *(Required)*
   - `TELEGRAM_WEBHOOK_SECRET` = any random secret string *(Recommended)*
   - `CHANNEL_ID` = `@kerala_pscquiz` *(Default)*
   - `CRON_SECRET` = any random secret string *(Recommended to secure `/api/cron`)*
   - `ADMIN_CHAT_IDS` = your Telegram numeric user ID from `@userinfobot` *(Optional)*
   - `POSTS_PER_CRON` = `1` *(Optional, 1–5 quizzes per cron trigger)*
3. *(Optional, Recommended for zero duplicates)* Add **Free Upstash Redis**:
   - In Vercel Project -> **Storage** -> **Marketplace** -> add **Upstash Redis** (Free tier).
   - Vercel automatically injects `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`). Both naming schemes are supported automatically.
4. Click **Deploy** (or run `npx vercel --prod` from CLI).

---

## 3. Register the Telegram Webhook
Once deployed (e.g., `https://pscquizgeneratebort.vercel.app`), run:

```powershell
$env:TELEGRAM_BOT_TOKEN="YOUR_BOT_TOKEN"
$env:TELEGRAM_WEBHOOK_SECRET="YOUR_WEBHOOK_SECRET"
node scripts/setup-webhook.ts https://pscquizgeneratebort.vercel.app/api/webhook
```

Now message `/start`, `/quiz`, or `/post` to your bot in Telegram!

---

## 4. Automatic Posting Schedule (Free Options)
- **Option A — Built-in Vercel Daily Cron (`vercel.json`)**: Already configured to run once daily (`30 3 * * *` = 9:00 AM IST), which is the free Hobby plan cron limit.
- **Option B — Post Every 2 Hours for Free (GitHub Actions)**:
  Included in [`.github/workflows/post-quiz.yml`](.github/workflows/post-quiz.yml).
  In your GitHub repo **Settings -> Secrets and variables -> Actions**:
  - Add **Variable** `VERCEL_CRON_URL` = `https://pscquizgeneratebort.vercel.app/api/cron`
  - Add **Secret** `CRON_SECRET` = same value as Vercel's `CRON_SECRET`
- **Option C — Free External Cron (`cron-job.org`)**: Point a free schedule to `GET https://pscquizgeneratebort.vercel.app/api/cron` with header `Authorization: Bearer <CRON_SECRET>`.

---

## Local Testing

```bash
npm install
npm test
npm run typecheck
npm run scrape:preview
```
