# SaharaFlow — Leads, Sales & Service Management

A full-stack CRM starter application with Express API, SQLite database, JWT authentication, role-based access, CRUD modules, reporting, CSV export and admin JSON backup.

## Requirements
- Node.js 20+
- npm

## Setup
1. Extract this project.
2. Copy `.env.example` to `.env`.
3. Set a unique `JWT_SECRET` and a strong `ADMIN_PASSWORD` in `.env`.
4. Install dependencies: `npm install`
5. Start: `npm start`
6. Open `http://localhost:3000`

## Initial login
Defaults (only if you do not configure `.env`):
- Email: `admin@saharainfotech.local`
- Password: `ChangeThisPassword123!`

Change these credentials and `JWT_SECRET` before exposing the application to a network.

## Modules
Dashboard, Customers, Sales & Leads, Solar Leads, Service Tickets, My Field Tasks, Field Visits, Inventory, Invoices, Staff, Reports.

## Data and permissions
- SQLite database is created at `data/saharaflow-crm.sqlite`.
- Admin can create user accounts through `POST /api/auth/users` or Admin Settings → Users & Permissions.
- To enable staff login, create an active Staff directory record with an email address, then create a user account and select that staff member in **Link staff member**. The login email must match the Staff record email.
- Admin/Manager can delete module records; staff can create and update.
- Admin-only JSON backup endpoint: `GET /api/backup`.
- JWT expires after 12 hours.

## Important production hardening
This is a functional full-stack baseline, not a security-audited production deployment. Before production use:
- Serve only behind HTTPS and set a strong secret in environment variables.
- Add rate limiting, password reset, MFA, session revocation, and stricter audit coverage.
- Configure automated database backups and restore testing.
- Review access policies and data retention.
- Use PostgreSQL and managed deployment for multi-branch / multi-user scale if required.


## Progressive Web App (PWA)

The CRM includes a web app manifest, install icons, and a service worker for app-shell caching. Deploy it over HTTPS (or run on localhost), open it in Chrome/Edge, then choose **Install app** or **Add to Home screen**. API requests and live CRM data require an internet connection; offline mode only loads the app shell and does not queue data changes. After updating files, refresh the app; the service worker will update its cached shell.


### Solar Leads
Solar Leads are maintained separately from general Sales & Leads, with their own status workflow: New, Contacted, Qualified, Won, Lost, Documentation, Installation, and Final Submission. Staff assignment and inline status updates are available in the Solar Leads table.


### Field Service Management
- Admins and managers can create field tasks directly from a service ticket using **Fieldwork**.
- A task can be assigned to one or multiple active staff members.
- Assigned staff can update task status (Assigned, In Progress, Blocked, Completed), progress percentage, and notes from **My Field Tasks**.
- Task assignments and timestamps are stored for progress tracking.
- Staff can close a service ticket after completing an assigned task; admins and managers can close tickets directly.
- Staff access is matched to staff-directory records by email address. Ensure each CRM staff login email matches the corresponding Staff record email.

### Service Ticket Staff Assignment
- Service Tickets include a multi-select staff assignment control on ticket creation and editing, plus an **Assign Staff** action in the ticket list.
- Assignment changes are stored in the `ticket_assignments` table. Active selected staff members are shown on each ticket.
- Newly assigned staff receive an in-app notification when their Staff directory email matches an active CRM user account. Ensure each staff login email matches the Staff record email.
- Removing a staff member deactivates their assignment record rather than deleting its history.

### Configurable Lead Statuses and Permissions
- Admin Settings includes **Lead Statuses** to add, edit, deactivate, reorder, and delete statuses independently for Sales Leads and Solar Leads.
- Status names are validated by the API. Renaming a status updates existing leads using that status. A status in use cannot be deleted; deactivate it instead.
- Admin Settings includes **Users & Permissions**. Admins can change user roles, enable/disable accounts, and set per-module View, Create, Edit, and Delete permissions.
- Explicit per-user permissions override role defaults. Admin accounts retain full access.
- Module-level permission checks are enforced by the API, not only by the interface.


### Staff Logins and Assignment Notifications
- Staff members sign in with the user account created by an administrator and the password set during account creation.
- In Admin Settings → Users & Permissions → Create user, choose the Staff directory record under **Link staff member**. The form fills the name and email; the account email must match the Staff record email so the account maps to assigned fieldwork.
- Admins and managers can assign one or multiple staff members directly to a Service Ticket. Newly assigned staff with an active CRM login matching their Staff directory email automatically receive an in-app notification. Reassignments notify only newly added staff; already assigned staff are not notified again. The notification bell shows unread counts; staff can open notifications, mark them read, and navigate to My Field Tasks.
- Ticket assignment notifications are linked to the service ticket; selecting one opens the ticket assignment panel. Notifications are persisted in SQLite and scoped to the receiving user. The application requires an active session to view them.

## In-app notifications and task reassignment

- The CRM header includes a notification bell with an unread count.
- Staff receive in-app notifications when fieldwork is assigned initially or reassigned to them (their active CRM login must be linked to the Staff directory email).
- Selecting a notification opens its related service ticket and fieldwork details.
- Each notification can be marked Read or Unread; the bell count updates accordingly. “Mark all read” is also available.
- Managers/admins can use **Reassign staff** from a ticket's Fieldwork panel. Removed assignees are retained in assignment history as inactive; newly assigned staff receive a notification.


## Field Service Item Tracking
Items are recorded against each field task and service ticket. Assigned staff can add and update item name, quantity, serial/model, details, warranty status, and work status (Taken, Used / Installed, Returned, Unused). Admins and managers can review item records from the ticket's Fieldwork view. There is no separate Inventory Management module in the navigation.


## Shop Service Management
- Register customer service items under separate **Shop Service** and **Send Service** categories.
- Capture customer, item, model, optional serial number, complaint, and current status.
- Open any item to view its complete, date-wise service history and activity notes.
- Authorized staff can edit item details and append service status updates; every status change is recorded as a history event.
- Shop service data and history are included in the JSON backup.

## Shop Service Management (expanded workflow)

The Shop Service module supports both **Shop Service** and **Send Service** categories. Each item has its own service record and append-only activity trail.

- Registration and customer/item/complaint details, priority, warranty and due date.
- Technician assignment from the active Staff directory. Staff logins are matched to Staff records by email; staff can view and update only service items assigned to their matching Staff record. Admins and managers can view and manage all service records.
- Status lifecycle: Registered, Inspection, Waiting for Parts, In Progress, Sent to Service Center, Received from Service Center, Ready for Delivery, Completed and Cancelled.
- Diagnosis and service activity notes; every status, assignment, detail, parts, operations and delivery event is timestamped and attributed to the logged-in user.
- External service-centre name/reference, dispatch and return dates, dispatch notes, estimated cost and actual labour cost.
- Parts/material records with quantity, unit cost, supplier and notes.
- Manager-controlled delivery confirmation, receiver name and delivery remarks.
- Service reports for status, category, technician workload, overdue items and cost totals.
- Shop Service tables are included in the admin JSON backup.

New API routes include `/api/shop-services/:id/assignment`, `/activity`, `/operations`, `/parts`, `/delivery`, `/api/shop-service-summary` and `/api/shop-service-reports`. Existing database files are upgraded automatically with additive Shop Service columns/tables on startup.

## Shop Service registration permissions
- Admin, Manager and Technician/Staff accounts can register new Shop Service or Send Service items (unless an administrator has explicitly removed the permission).
- The registering user's account ID is stored as `created_by`; registration activity is appended to the service history with server timestamp and user identity.
- Technician/Staff users can see and update service items they registered or that are assigned to their linked staff email. Admin and Manager can view all service records.
- The service list displays the registering user's name. Existing databases are compatible; no schema migration is required for this permission update.


## Sales Lead enhancements
- Admin-managed Sales Lead service categories are available under Admin Settings → Service Categories.
- Existing Sales Lead records gain `next_follow_up` and `last_contact_date` fields through additive startup migrations.
- Lead history records creation, field edits, status changes, follow-up updates, customer contact notes, timestamps and the staff account that made the change.
- Existing records receive a clearly labelled baseline history entry; previous interactions are not fabricated.
- Database backups include `lead_history` and `lead_service_categories`.


## Solar Lead enhancements
- Solar Leads now share the configurable Service Category list managed in Admin Settings.
- Solar Leads include Next Follow-up Date and Last Contact Date.
- Solar Lead history records creation, status changes, follow-up changes, edited fields and customer contact notes with timestamp and staff name.
- Solar Lead contact and history endpoints are separate from Sales Lead records.
- Existing Solar Leads receive a clearly labelled baseline history entry; no past contact events are fabricated.
- Backups include the `solar_lead_history` table.


## Solar Lead payment options
- Solar Lead service category is restricted to `On-Grid Solar`; Sales Lead categories remain independently configurable.
- Solar Leads include required Payment Type selection: `Loan` or `Direct Payment`.
- Selecting `Loan` reveals and requires Loan Amount; selecting `Direct Payment` clears Loan Amount.
- Payment Type and Loan Amount are saved in the Solar Lead record, included in change history, and displayed in the Solar Leads dashboard.
- Existing Solar Lead records are preserved by additive startup migrations.


## Authentication and password recovery

- The login screen provides separate **Admin Login** and **Staff Login** choices. Admin accounts must use Admin Login. Staff and Manager accounts use Staff Login.
- The server checks the account's active status and role on every login. Admin-only API routes remain protected by the existing role and permission middleware.
- Passwords are stored using bcrypt hashes. Login tokens expire after 12 hours.
- **Forgot Password** uses a one-time 6-digit verification code sent to the account's registered email address. Codes expire after 10 minutes and are limited to five verification attempts.
- Configure SMTP before enabling password recovery. Copy `.env.example` to `.env` and enter the SMTP host, port, username, password, sender address, and a long random `JWT_SECRET`. Restart the server after editing `.env`.
- If SMTP is not configured, password recovery is disabled safely and users are directed to contact the administrator. No reset code is shown in the browser or server response.
- Do not share `.env` or SMTP credentials. Keep the `data` folder backed up.


### User ID login

- Admin and Staff sign in with the existing numeric **User ID** (`users.id`) and password.
- The User ID is the account's existing database ID. It is not a new username, and no user records are created or modified by this change.
- Admin Login accepts only accounts with the `admin` role. Staff Login accepts non-admin accounts (`staff` and `manager`), with the existing permissions enforced after login.
- Password recovery continues to verify the account through its registered email address.


## Current login setup

- The current login page provides only **Admin Login** and **Staff Login**.
- Both use the existing numeric User ID (`users.id`) and password.
- Password recovery and SMTP email configuration are intentionally deferred to a later update.

## Backup & Restore

Administrators can open **Management → Backup & Restore** to create a full SQLite database backup, download it, review backup history, and restore a previously downloaded `.sqlite` backup. Restore validates SQLite integrity, required SaharaFlow tables, and foreign-key relationships before replacing the live database. A safety backup is created immediately before restore. After a successful restore the application server exits so the service can be restarted and reopen the restored database. Keep backup files securely; they contain customer, staff, login, and business data.
