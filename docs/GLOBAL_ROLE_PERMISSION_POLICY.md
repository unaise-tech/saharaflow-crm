# SaharaFlow – Global Admin & Manager Permission Policy

Implemented in this update:

- Admin and Manager are treated as one management authorization group in backend role gates.
- Both roles bypass per-user module permission overrides and receive the same full management access, including Project Management.
- The same management group controls management navigation visibility in the web client.
- Staff permissions remain unchanged; Project Management remains unavailable to Staff.
- User ID `2` (Muhammed Unaise) retains the existing combined Admin + Staff behavior through the immutable owner-account checks. The account remains stored as `staff`, preserving Staff eligibility and features.
- Incentive approval remains restricted to Admin/Manager. An approver cannot approve an incentive when they are its beneficiary, whether represented by the primary beneficiary field or an active allocation. The same beneficiary check applies to approval of additional incentives.
- Admin/Manager access to incentive audit history and monthly additional-incentive reports is consistent with the shared management role.
- Existing audit-history writes and approval metadata are preserved.

## Deployment

1. Back up the production database before deployment.
2. Replace the application source with this package (or deploy the changed `server.js` and `public/index.html`).
3. Run `npm install` if dependencies are not already installed.
4. Restart the Node.js application.
5. Sign in separately with an Admin and Manager account and verify that their management navigation and API access match.
6. Verify that an ordinary Staff account cannot access Project Management or management-only APIs.
7. Verify that Muhammed Unaise can access both management and Staff features and remains incentive-eligible.
8. Test that an Admin/Manager who is an incentive beneficiary is blocked from approving their own incentive; a different authorized Admin/Manager can approve it.

No database schema migration is required for this permission-policy update.
