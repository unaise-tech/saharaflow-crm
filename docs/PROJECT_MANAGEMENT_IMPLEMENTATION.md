# SaharaFlow Project Management – Implementation Notes

This is an additive implementation on top of the original SaharaFlow Node.js / Express / SQLite application.

## Database safety
- Project Management tables are created automatically on application startup using `CREATE TABLE IF NOT EXISTS` and a version marker (`pm_schema_migrations`, version 1).
- Existing customer, lead, documentation, inventory, payment, incentive, user and staff records are not dropped or rewritten by this migration.
- The delivery ZIP intentionally excludes `data/`, `backups/`, WAL/SHM files and `node_modules/`. Keep the live database folder from your existing installation.
- Back up `data/sahara-crm.sqlite` before replacing application code.

## Implemented in this build
- Project ID generation (`SHP-YYYY-0001`).
- Manual project creation and project list/search.
- Solar / General project types and material entry mode selection.
- Project dashboard and financial totals based on project-linked entries.
- Consolidated material purchase entries.
- Structure work entries.
- Daily-rate and fixed-amount labour entries.
- Additional expense entries and categories.
- Inventory issue and return with stock quantity adjustment and project transaction history.
- Project status/progress tracking, close action and activity log.
- Initial source-link API for Sales Leads, Solar Leads and Solar Documentation with duplicate confirmation/reason support.
- Admin / Manager-only backend access, including the existing owner account policy.

## Current implementation boundary
This is the first integrated Project Management build, not yet the final completion of every item in the full 24-section specification. In particular, secure document upload, complete existing-payment reconciliation, incentive approval/payment linkage, material-mode conversion, reversal/adjustment UI, complete PDF/Excel exports, and full lead/documentation page-level "Create Project" buttons still require the next implementation pass. Do not treat those as completed features yet.

## Validation
- `node --check server.js` passed.
- The embedded frontend JavaScript passed `node --check`.
- Project Management migration SQL executed successfully against a copy of the existing backup schema.
- Runtime API/end-to-end testing could not be performed in this environment because the ZIP's bundled `better-sqlite3` native binary is Windows-built and cannot load in this Linux runtime. Install dependencies on the target server using the project's package files.

## Install
1. Back up the existing `data/` folder.
2. Extract the application source over the existing application, preserving `data/` and any existing uploads.
3. Run `npm install` on the target OS/runtime.
4. Start with `npm start`.
5. Confirm the Project Management menu appears for Admin and Manager users.

## Rollback
Restore the previous application code from backup. The new project tables can remain safely unused; do not delete them if project data has been entered.

## Section 4 – Project Type-Based Material Management (Build 2)

- Solar Installation projects are forced to consolidated material entry mode and support the two required categories: Solar Installation Material Cost and Structure Material Cost.
- General projects support the project's selected Consolidated or Individual Item-wise mode.
- Item-wise entries require material name, description, quantity, unit and unit price. The backend calculates the total as quantity × unit price and rejects mismatched client totals.
- Consolidated entries capture one purchase description and amount per purchase record.
- Material purchase records capture supplier, invoice number, purchase date, payment status, remarks and an attachment reference field.
- Project details display category-wise totals and individual purchase history.

Known limitation: the attachment field currently stores a reference string only; a secure file upload/storage workflow is not yet implemented. Inventory-cost de-duplication and conversion of an existing project's material mode remain later integration work.

## Section 5 – Structure Work Management

- Supports multiple structure work records per project.
- Tracks fabrication, installation, and transportation costs as separate values.
- Captures vendor/contractor, work date, attachment reference, and remarks.
- Calculates each record total and project structure-work total from non-reversed entries.
- Keeps structure work separate from structure material purchase costs.
- Rejects invalid/negative costs, empty descriptions, zero-total entries, malformed dates, and additions to closed projects.
- Writes an activity-log entry for each new structure work record.

Attachment field currently stores a document/reference string; secure binary upload is a separate implementation item.


## Section 6 – Labour Management (added)

- Supports Daily Rate × Days and Fixed Amount labour methods.
- Allows multiple labour entries for each project and multiple entries for each staff member.
- Uses existing active CRM users for staff selection, with contractor-name support for external workers.
- Captures work type, description, location, work date, remarks, days/rate or fixed amount.
- Shows staff-wise / contractor-wise totals and project labour total.
- Labour is kept separate from base and additional incentives.
- Closed projects reject new labour entries; backend validates all amounts and references.
- Uses the existing `project_labour` table; no new database migration is required.
