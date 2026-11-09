# SaharaFlow Project Structure

SaharaFlow – Leads, Sales & Service Management

## Main folders

- `server.js` – Express application, API routes, authentication, and database initialization.
- `public/` – Browser application assets served by Express. `public/index.html` is the active application entry point.
- `data/` – Active SQLite database and SQLite WAL/SHM sidecar files. Keep the database and its sidecars together while the application is running.
- `backups/` – Timestamped SQLite backups and backup history.
- `package.json` / `package-lock.json` – Direct dependencies and reproducible dependency lock.
- `.env.example` – Environment variable template; copy to `.env` and fill secrets locally.
- `README.md`, deployment and implementation notes – project documentation.

## Install

Requires Node.js 20 or later.

```bash
npm ci
```

## Run

```bash
npm start
```

For development:

```bash
npm run dev
```

For local HTTPS, follow `LOCAL_HTTPS_SETUP.md`. Keep private certificate/key files local and do not commit them.

## Data safety

- Do not delete or replace `data/sahara-crm.sqlite`.
- Keep `sahara-crm.sqlite-wal` and `sahara-crm.sqlite-shm` with the database while the app is running.
- Preserve timestamped backup files in `backups/`.
- Before deployment or schema changes, stop the server and take a verified backup.
- Never run `npm audit fix --force` or remove direct dependencies without feature-level verification.

## Cleanup notes

- `node_modules/` is intentionally excluded from the cleaned source package. Run `npm ci` to restore the exact dependency tree from the lockfile.
- All six declared direct dependencies are referenced by `server.js`; none was removed.
- The root `index.html` is retained as a legacy/alternate HTML artifact because it is not byte-identical to `public/index.html`; the Express server serves `public/index.html`.
- All database files, WAL/SHM sidecars, and timestamped backups are retained.
