# SaharaFlow – Master Documentation

**Product:** SaharaFlow – Leads, Sales & Service Management  
**Scope:** Consolidation of the 10 Markdown documents supplied by the user.

## 1. How to use this package

Start with this file. The `docs/` directory preserves all 10 source documents individually. Their detailed implementation notes and limitations are retained. This package consolidates documentation only; it does not change application code or database contents.

## 2. Document index

| File | Purpose |
|---|---|
| `docs/README.md` | Product overview, modules, login, setup, PWA, service workflows, backup/restore |
| `docs/PROJECT_STRUCTURE.md` | Folder structure, installation, run commands, data safety |
| `docs/GLOBAL_ROLE_PERMISSION_POLICY.md` | Shared Admin/Manager permissions and Staff restrictions |
| `docs/ACCESS_CONTROL_OWNER_INCENTIVE_UPDATE.md` | Owner account's combined access and incentive self-approval restriction |
| `docs/INCENTIVE_IMPLEMENTATION.md` | Base and Additional Incentive workflows, APIs, migrations and limitations |
| `docs/PROJECT_MANAGEMENT_IMPLEMENTATION.md` | Projects, materials, structure work, labour, expenses and inventory |
| `docs/SECTION_7_UPDATE.md` | Additional Expenses update |
| `docs/SECTION_8_UPDATE.md` | Project inventory return/reversal and stock adjustment |
| `docs/LOCAL_HTTPS_SETUP.md` | Windows local HTTPS setup using mkcert |
| `docs/DEPLOYMENT_GUIDE.md` | Production startup, database persistence and security boundaries |

## 3. Runtime and installation

The supplied notes specify Node.js 20+ and npm. `PROJECT_STRUCTURE.md` documents `npm ci` and `npm start`; the README also documents installation and local startup. The default local port is 3000 unless overridden by the environment.

Local HTTPS is optional and intended for development. Generate mkcert certificates locally; never commit or deploy the private key. Production HTTPS should terminate at the hosting platform or trusted reverse proxy.

## 4. Roles and access

The Global Role Permission Policy describes Admin and Manager as one management authorization group, with equal management access including Project Management. Ordinary Staff permissions remain separate, and Project Management is unavailable to Staff.

The Owner Account update describes the existing `users.id = 2` account as retaining combined Admin + Staff application permissions while its stored database role remains `staff`. The owner must not approve an incentive allocation that benefits their own account; another authorized administrator must approve it.

Use the detailed access-control documents for exact behavior and deployment checks.

## 5. Incentive management

The incentive notes describe Base Incentive and Additional Incentive workflows, creator/beneficiary attribution, multiple beneficiaries, integer-paise calculations, work and payment verification, eligibility, approval, hold/reject, partial/full payouts, audit history and monthly closing snapshots.

The system is documented as disabled by default and requires Admin configuration. The notes also identify incomplete Shop Service payment verification integration and other follow-up work. Verify the live source before relying on these features.

## 6. Project Management

The supplied implementation notes describe project creation, project types, consolidated or item-wise materials, structure work, labour, additional expenses, inventory issue/return/reversal, progress tracking and activity logs.

The implementation notes explicitly state that this is an incremental build, not completion of every item in the broader specification. Attachment reference fields are not secure file uploads. Some payment reconciliation, incentive linkage, exports, reversal/adjustment UI and lead/documentation entry points are identified as incomplete or future work.

## 7. Database and data safety

The supplied documents describe a SQLite database and additive startup migrations. Back up the database before code replacement, deployment or schema changes. Keep the database and its WAL/SHM sidecars together while the application is running. Preserve timestamped backups.

Do not replace the live `data/` directory during a source-code deployment unless a deliberate database restore or migration is intended. Verify SQLite integrity and foreign-key relationships after restore or cleanup.

## 8. Production deployment and security

`DEPLOYMENT_GUIDE.md` explicitly states that the described release opens a local SQLite file directly, does not read `DATABASE_URL`, and does not support PostgreSQL/MySQL. SQLite on an ephemeral container filesystem risks data loss on restart/redeploy; a shared multi-instance deployment is not safe with a local SQLite file.

Before production, use durable persistent storage with a single app instance and verified backups, or complete and test a managed-database migration. Configure a unique strong `JWT_SECRET` of at least 32 characters, trusted proxy hops only for known infrastructure, and HTTPS at the hosting edge.

The deployment notes also state that VAPID/web-push and an independent reminder worker are not implemented in that release. Do not rely on background push reminders until implemented and tested.

## 9. Conflicts requiring verification against the live source

The supplied documents contain version-dependent or conflicting statements. Do not silently choose one; verify against the exact `server.js`, `public/index.html`, `package.json` and active database intended for deployment.

1. **Database filename:** `PROJECT_STRUCTURE.md` and `DEPLOYMENT_GUIDE.md` identify `data/sahara-crm.sqlite`; the supplied README identifies `data/saharaflow-crm.sqlite`. Confirm the filename opened by the current code.
2. **Login method:** The README contains earlier email/password setup instructions, while a later section says both login screens use numeric User ID and password. Confirm the current login UI and API.
3. **Password recovery:** The README describes SMTP verification-code recovery, then later says password recovery and SMTP are deferred. Verify the current implementation.
4. **Inventory:** The README describes an Inventory module, while Project Management notes describe project-linked inventory issue/return. Confirm whether a standalone Inventory navigation module exists in the current build.
5. **Project Management completeness:** The implementation notes list specific features that remain incomplete. Do not infer they are complete merely because the module exists.
6. **Owner archive limitation:** The Owner Account update says Project Management was absent from that particular uploaded source archive. The global policy describes intended access, not proof that every archive contains the module.
7. **Testing scope:** Some notes report syntax and migration checks but explicitly say full live API/browser/mobile end-to-end testing was not completed.

## 10. Deployment checklist

- [ ] Take and verify a full database backup.
- [ ] Confirm the active SQLite filename from the current source.
- [ ] Preserve `data/`, uploads and backup history.
- [ ] Install dependencies using the lockfile (`npm ci`) on the target OS.
- [ ] Set a unique strong `JWT_SECRET` and required environment variables.
- [ ] Choose durable database storage or complete a tested managed-database migration.
- [ ] Configure production HTTPS; do not deploy local mkcert keys.
- [ ] Verify Admin and Manager have matching management access.
- [ ] Verify ordinary Staff cannot access Project Management or management-only APIs.
- [ ] Verify the owner account's combined access and self-incentive approval restriction.
- [ ] Test incentive, project, inventory, service and backup/restore workflows.
- [ ] Run API/browser/mobile regression tests in the target environment.
- [ ] Verify database integrity and foreign-key relationships after migration or restore.

## 11. Demo-data cleanup is separate

This documentation merge does not modify application source code or database contents. If all entered business records are demo data, perform cleanup as a separate database operation after a verified backup. Preserve user accounts, staff profiles, credentials, permissions, system settings, configuration and master data. Remove transactional and dependent history records in a controlled order, then verify foreign-key integrity.

---

**Disclaimer:** This package is a consolidation of the supplied notes. It is not a code release, database migration, security audit, or proof that every described feature exists in the currently running application.
