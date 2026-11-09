# SaharaFlow – Platform Deployment Notes

## Current implementation status

This release hardens environment-based startup and documents deployment boundaries.
It does **not** complete a database migration or make the current SQLite application fully portable across ephemeral hosts.

### Local development
- `npm start` runs HTTP on `PORT` (defaults to 3000).
- `npm run dev:https` runs local HTTPS using mkcert.
- Generate local certificates in the project root:
  `mkcert -key-file localhost-key.pem -cert-file localhost.pem localhost 127.0.0.1 ::1`
- Local certificate files are excluded from Git.

### Production startup
- Use `npm start`.
- Set `NODE_ENV=production`, `PORT` (provided by the host), and a unique random `JWT_SECRET` of at least 32 characters.
- If the app is behind a trusted reverse proxy, set `TRUST_PROXY=true` for one proxy hop, or set a numeric hop count appropriate to the actual proxy chain. Do not enable this blindly.
- The hosting platform or reverse proxy should terminate HTTPS. Do not use the local mkcert certificate in production.
- Set `APP_BASE_URL` to the public HTTPS origin for deployment documentation/integration configuration.

## Important database limitation

The current source code uses `better-sqlite3` and opens `data/sahara-crm.sqlite` directly. It does not read `DATABASE_URL`, and it does not currently support PostgreSQL/MySQL. SQLite on an ephemeral container filesystem can lose data on redeploy/restart, and a shared multi-instance deployment is not safe with a local SQLite file.

Before production on Render/Railway/other container platforms:
1. Either attach a durable persistent disk and run a single app instance (where supported), with verified backups; or
2. Complete a tested migration to a managed database (for example PostgreSQL), including schema/query conversion, data migration, transaction behavior, and validation.

Do not set `DATABASE_URL` and assume the app will use it. Database portability is not implemented in this release.

## Push notifications and scheduler limitation

The current source does not yet include a VAPID/web-push implementation or an independent reminder worker. VAPID variables in `.env.example` are reserved placeholders only. Implement and test push subscriptions and a separate reliable scheduler/worker before relying on background reminders in production.

## Security
- Never commit `.env`, SQLite databases, backups, `localhost-key.pem`, or private keys.
- Production startup now refuses to run without a strong `JWT_SECRET`.
- Rotate any secret that has previously been committed or shared.
- Use HTTPS at the hosting edge and configure trusted proxy hops only for known infrastructure.

## Deployment targets
Render, Railway, DigitalOcean App Platform, AWS, and VPS/Nginx can all host Node.js apps, but the database persistence strategy and proxy configuration must be chosen for each platform. VPS/Nginx deployments typically terminate TLS at Nginx using Let's Encrypt and proxy to the Node app over localhost.
