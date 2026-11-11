# SaharaFlow Demo Administrator

This patch adds a dedicated `is_demo` account marker. The demo account uses the existing
Manager UI role for broad module compatibility, while server-side `requireRole('admin')`
routes remain blocked for demo accounts. Demo accounts can use Admin Login.

## Provisioning (run on a test copy first)

1. Start the updated app once so the additive SQLite migration adds `users.is_demo`.
2. Set a unique password in the shell environment (do not commit it or put it in source):
   - `export DEMO_EMAIL='demo@saharaflowcrm.com'`
   - `export DEMO_PASSWORD='Use-A-Unique-Strong-Password-Here'`
   - `node scripts/create-demo-account.js`
3. Remove the password from shell history/environment after provisioning.
4. Test with a non-production database before deploying.

The script does not reset or delete any records. It creates/updates only the designated
demo user and never prints the password.

## Access boundaries

- Demo users receive manager-level access to operational modules and project management.
- Routes protected by `requireRole('admin')` are denied to demo users (user administration,
  admin settings/status configuration, backup/restore, data reset, etc.).
- Company Details editing remains Admin-only.
- Demo accounts are blocked from incentive administration, approvals, payments, settings, and monthly closings. Beneficiary views are limited to records linked to the demo user.\n- Demo access is not a separate database. Do not use this account with real customer data
  unless the business explicitly accepts that demo users can create/edit operational records.
