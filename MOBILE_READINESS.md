# SaharaFlow Mobile Update

Applied to the newly uploaded `sahara_flow_crm_V4 - test` project.

## Change made
- Corrected the mobile CSS rule that hid every `.tablewrap` across the CRM.
- Scoped the hidden table behavior to the Sales Leads / Solar Leads table wrapper, which already has dedicated mobile card renderers.
- Kept other module tables visible with horizontal touch scrolling.
- Added mobile sizing for forms, inputs, selects, toolbars, modals, tabs, quotation register, quotation item rows, and action groups.
- All new responsive rules are limited to mobile breakpoints; desktop behavior remains unchanged.
- No server API, database schema, authentication, or business logic was changed.

## Verification
- Backend JavaScript syntax: PASS
- Service worker syntax: PASS
- Quotation page inline JavaScript syntax: PASS
- SQLite integrity check: `ok` (71 tables)
- Chromium CSS smoke test at 360, 390, 430, 768, and 1440 px: PASS

A full authenticated end-to-end test of every CRM workflow and physical-device test were not performed.
