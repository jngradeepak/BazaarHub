# BazaarHub

A local buy & sell marketplace built with Node.js ES Modules (`Node v24`).

## Scripts

- `npm start` — Run the server (`node src/index.js`)
- `npm run dev` — Run in watch mode (`node --watch src/index.js`)
- `npm test` — Run tests (`node --test`)

## Environment & SMTP Setup (`.env`)

The server automatically loads `.env.local` and `.env` at startup (`src/env.js`).
Copy `.env.example` to `.env` (already created for local use and ignored by git) and fill in your SMTP details:

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-16-char-app-password
SMTP_FROM="BazaarHub <your-email@gmail.com>"
```

## Production Configuration

Set these environment variables in `.env` (or your host environment) before deploying with `NODE_ENV=production`:

- `NODE_ENV=production` — Enables strict startup checks, `Secure` session cookies, and hides dev password-reset codes from API responses.
- `PORT` — HTTP port (default `3000`).
- `DB_PATH` — Persistent SQLite database path (default `data/bazaarhub.db`).
- `SUPERADMIN_EMAIL` — Valid Superadmin login email (required in production).
- `SUPERADMIN_PASSWORD` — Strong non-default password of at least 10 characters (required in production).
- `SUPERADMIN_NAME` — Display name for Superadmin (optional).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — SMTP settings used to email Forgot Password verification codes.
- `EMAIL_WEBHOOK_URL` — Optional HTTP endpoint alternative to SMTP (`POST` JSON `{ type, to, name, code, expiresAt, subject, text }`).
- `EMAIL_WEBHOOK_SECRET` — Optional bearer token sent as `Authorization: Bearer <secret>` to `EMAIL_WEBHOOK_URL`.
- `TRUST_PROXY=true` — Enable when running behind a reverse proxy (Nginx / Caddy / Cloudflare) terminating HTTPS (`X-Forwarded-Proto`, `X-Forwarded-For`).
- `COOKIE_SECURE` — Optional override (`true` or `false`) for the `Secure` attribute on session cookies.
