# SaharaFlow Staff Incentive Management – Core Integration

## Included
- Additive SQLite migrations for lead ownership, project work verification, customer payment verification, incentive settings, incentive records, incentive payouts, audit history and monthly closing snapshots.
- New Solar/Sales lead creation stores the creating non-admin user's account ID as `lead_generated_by`.
- Legacy lead attribution is backfilled from original `audit_log` create events where possible. Unattributed legacy leads can be corrected by Admin from Incentive Management.
- Admin-only global percentage configuration with effective date. Rate snapshots are refreshed only for records that have not yet reached first eligibility; approved/paid records are not recalculated.
- Admin-only Project Work and Customer Payment verification. Only verified payments count; existing advance-payment ledger totals are included without double counting the legacy aggregate.
- Eligibility requires attributed staff, enabled/effective incentive settings, completed work and full verified customer payment.
- Decimal-safe currency calculations use integer paise.
- Admin approval, hold/reject with reason, partial/full incentive payouts, payout history and monthly immutable closing snapshots.
- Staff My Incentives endpoint is server-filtered to the signed-in user's own records.
- Admin and Staff navigation entries under Management.

## API endpoints
- `GET/PUT /api/incentives/settings` (Admin)
- `GET /api/incentives/projects` (Admin sees all; Staff sees own)
- `POST /api/incentives/projects/:type/:id/work` (Admin)
- `POST /api/incentives/projects/:type/:id/payments` (Admin)
- `POST /api/incentives/projects/:type/:id/payments/:paymentId/status` (Admin; payment verification/reversal)
- `POST /api/incentives/projects/:type/:id/owner` (Admin; audited attribution correction)
- `GET /api/incentives` (Admin all; Staff own)
- `POST /api/incentives/:id/approve` (Admin)
- `POST /api/incentives/:id/decision` (Admin; Hold/Reject)
- `POST /api/incentives/:id/payments` (Admin; partial/full payout)
- `GET /api/incentives/:id/audit` (Admin or record owner)
- `GET/POST /api/incentives/closings` and `GET /api/incentives/closings/:id` (Admin)

## Important operating notes
- Incentive System is migrated as **disabled by default**. Admin must enable it and set the global rate/effective date in Incentive Management.
- For new leads, original creator is saved automatically (admin-created leads require Admin to assign the original staff owner).
- For legacy leads, ownership is backfilled only when a matching create audit record exists; otherwise Admin must correct it.
- Customer payment entries entered in this module are treated as verified by Admin. The additional-payment prompt explicitly excludes advances already recorded in the CRM. Admin can subsequently change a payment to Pending, Reversed, Refunded or Failed; eligibility is recalculated.
- Work amount is confirmed by Admin in the Project Work section. Marking work Completed is the completion verification action.
- Existing database records are preserved; migrations are additive and run on server startup.

## Validation performed
- `node --check server.js` passed.
- Frontend inline JavaScript syntax check passed.
- SQLite migration tested on a copy of the supplied database; all new tables created and `PRAGMA foreign_key_check` returned no violations.
- ZIP integrity checked.
- Full live API/browser/Android end-to-end testing was not possible in this environment because project npm dependencies are not installed here. Please verify on the target PC after `npm install`.


## Multi-staff lead attribution enhancement
- Added `entered_by_user_id` on Sales and Solar leads to retain who entered the record.
- Added `lead_beneficiaries` relationship to hold one or multiple actual lead generators; empty beneficiary selection is recorded as Office Lead – No Staff Incentive.
- Lead form now has a searchable multi-select field independent of the existing Assigned Staff field.
- New leads do not automatically credit the user who entered the lead. Explicit beneficiary selection is required.
- Added `incentive_allocations` to split total incentive among selected beneficiaries using integer paise. Any rounding remainder is assigned to the final beneficiary so allocations sum exactly to the total.
- Staff My Incentives is now filtered by allocation ownership on the server; admin/manager views show all allocations.
- Lead lists, Solar mobile cards, Solar details, reports and Incentive Management show lead beneficiary and entered-by information.
- Attribution edits to pending incentives are synchronized. Changes to approved/paid incentives require Admin's explicit attribution-correction endpoint and mandatory reason; the existing approved/paid financial history is retained and the record is flagged Adjustment Required.
- Added allocation audit history and included new incentive/attribution tables in the Admin backup.
- Admin approval displays the per-staff allocation breakdown and approves the full set together. Approval writes individual approved allocations and retains a separate payout workflow.
- Incentive API listing now synchronizes eligibility before rendering, which also fixes stale/missing Approve action visibility when completed work and verified payments meet the conditions.

## Additional endpoints
- `GET /api/incentives/staff-options` – active staff/manager beneficiary choices.
- `POST /api/incentives/projects/:type/:id/owner` – pending lead beneficiary update.
- `POST /api/incentives/projects/:type/:id/attribution-correction` – Admin-only correction for already approved/paid attribution; mandatory reason.
- `GET /api/reports/summary` now includes role-filtered `leadsByGenerator`.


## Lead creator vs. lead beneficiaries
- `entered_by_user_id` is a separate immutable-at-create field recording the signed-in account that entered the lead.
- `lead_beneficiaries` is the independent many-to-many relationship for actual business generators. The existing `assigned_to` field and technician/work assignment modules are unchanged.
- An explicit Office Lead choice is stored as a beneficiary row with `office_no_incentive=1`; no incentive record is created for a lead without selected staff.
- Legacy single-staff ownership is migrated from `lead_generated_by` and, where needed, from the existing incentive's `staff_user_id`.
- `incentive_allocations.active` marks the current attribution set. Removed allocations are retained as inactive historical records; attribution changes are additionally recorded in `incentive_allocation_audit` and the main incentive audit.
- Approved/paid attribution corrections require the Admin-only correction endpoint and a mandatory reason. The prior approval/payout records remain unchanged and the master incentive is flagged `Adjustment Required`.

## Approval visibility and workflow
- `GET /api/incentives` refreshes eligibility from verified work and customer payment records before returning rows.
- Admin Incentive Management groups each lead's beneficiary allocations into one row, displays the combined total, and offers one Approve action for the full allocation set.
- Approval verifies `Eligible for Approval` server-side, writes the master approval and per-staff approved allocations in one transaction, and records the Admin identity and timestamp.
- Partial/full incentive payouts are recorded separately and allocated against each active beneficiary's approved amount.


## Runtime stability patch – November 2026
- Incentive synchronization now revalidates beneficiary accounts against current active Staff/Manager accounts.
- If a beneficiary account has since been deactivated or changed to a non-staff role, the stale lead-beneficiary link is excluded and its current allocation is marked inactive; historical financial records remain in place.
- This prevents stale legacy attribution from throwing `One or more selected staff accounts are invalid or inactive` and taking down `GET /api/incentives/projects`.
- Admin-entered leads are not automatically credited to the Admin account.


## Additional Incentive module – November 2026 integration update

### Implemented in this update
- Added separate Additional Incentive master, staff allocation, payment and audit tables using additive SQLite migrations.
- Added Admin work search across existing Solar Leads, Sales Leads and completed Shop Service records; work records are referenced by their existing type and ID and are not duplicated.
- Work lookup displays existing customer, category, description, amount where available, completion status, verified payment status, lead generators, assigned staff, creation date and completion date.
- Admin can create a Draft or submit an Additional Incentive for approval, linked to one selected work record.
- Supports multiple active Staff/Manager allocations on one Additional Incentive, each with its own amount and mandatory reason; unequal allocations are supported.
- Submission requires completed work and verified full customer payment by default. Admin eligibility override requires a reason and is audited.
- Added separate Additional Incentive approval, hold, rejection, draft submission, and cancellation status handling.
- Approved Additional Incentive amounts are snapshotted per staff allocation. Payments are separately recorded per allocation, support partial payouts, prevent overpayment and reject exact duplicate transaction details.
- Staff API responses are filtered to the signed-in staff member's own allocations and payment records.
- Added Additional Incentive audit API and month/year staff-wise Additional Incentive report API.
- Additional Incentive records and totals are included in monthly closing snapshots; added separate additional and combined approved/paid/pending totals to closing records.
- Added Additional Incentive form, work lookup, dynamic per-staff allocation rows, total calculation, approval actions, payout actions and payment history to the existing Incentive Management / My Incentives page.
- Retained the existing Base Incentive calculation and approval workflow separately.

### New API endpoints
- `GET /api/incentives/additional/work-search?q=...` – Admin work lookup.
- `GET /api/incentives/additional/staff-options` – active Staff/Manager options for Admin.
- `GET /api/incentives/additional` – Admin all records; Staff own allocations only.
- `POST /api/incentives/additional` – create Draft or submit for approval.
- `POST /api/incentives/additional/:id/decision` – submit Draft, approve, hold, reject or cancel.
- `POST /api/incentives/additional/:id/payments` – allocation-specific partial/full payout.
- `GET /api/incentives/additional/:id/audit` – Admin full audit; Staff own allocation audit only.
- `GET /api/incentives/additional/reports?month=MM&year=YYYY` – Admin company and staff-wise report; Staff own report only.

### Important integration limitation
- The existing Shop Service schema has completion/delivery fields but does not contain verified customer payment transactions. The Additional Incentive work selector can reference completed Shop Service records, but it does not assume payment has been received. An Admin must use the audited eligibility override with a reason until a verified Shop Service payment source is integrated.
- This update does not yet provide PDF/Excel export screens, a dedicated full Reports navigation section, manager-configurable incentive permissions, reopening/adjustment workflows for closed months, or complete regression/E2E testing. These remain follow-up implementation items from the full specification.
- Existing data files and the original `node_modules` folder are retained in the delivered ZIP. Do not replace the live `data` folder during installation.
