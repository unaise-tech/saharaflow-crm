# Demo Administrator role update

This is an additive source patch for the existing SaharaFlow CRM.

## What it changes
- Adds `users.is_demo` with a default of `0`; existing accounts remain unchanged.
- Adds **Demo Administrator** to Admin Settings → Users & Permissions → Create user.
- Demo users are stored with the existing `manager` base role plus `is_demo=1` so operational manager-level module access continues to work.
- Demo users can sign in through **Admin Login**.
- Demo users are denied endpoints protected by `requireRole('admin')`, including user administration, admin configuration, backup/restore and data reset.
- The Admin Settings screen is blocked for demo accounts. Company Details editing remains Admin-only.
- Demo accounts are blocked from incentive administration, approvals, payments, settings, and monthly closings. They can view only incentive records linked to their own user account where beneficiary-level access is supported.\n- Demo accounts are not linked to staff profiles automatically.

## Create the account
1. Back up the SQLite database.
2. Deploy the two changed source files (`server.js`, `public/index.html`) to a **staging/local copy** first.
3. Restart the app once. Startup applies the additive `is_demo` migration.
4. Sign in using a real Admin/Manager account.
5. Open Admin Settings → Users & Permissions → Create user.
6. Enter the demo account name, email, and a strong password; choose **Demo Administrator**.
7. Sign out and test using **Admin Login**.

## Important limitations / safeguards
- This is a shared application database, not a sandbox database. Demo users can create/edit/delete operational records where those operations are normally available to Manager accounts. Use demo/sample records only; do not expose real customer data to public testers.
- Demo accounts cannot access `requireRole('admin')` routes, user administration, system configuration, backup/restore, or data reset.
- Do not deploy to production until staging tests confirm all desired operational modules and blocked admin-only routes.
- This patch does not create an account automatically and contains no password. Create the account through the UI after deploying to staging.
