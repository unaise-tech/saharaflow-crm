# SaharaFlow Access Control & Owner Incentive Update

- The existing immutable account `users.id = 2` (`Muhammed Unaise`, `unaise0895@gmail.com`) is treated as the owner account.
- No user was created, duplicated, renamed, or had credentials/password fields changed.
- The database role remains `staff`; effective permissions are combined (`admin` + `staff`) in application authorization. Login response and `/api/auth/me` expose both roles.
- Owner can use Admin Login or Staff Login. Admin UI and My Incentives UI are separately accessible.
- Admin-only incentive management APIs accept the owner account; personal incentive history endpoints can be scoped with `?scope=mine`.
- Owner is included in staff beneficiary validation and incentive staff selectors, including legacy beneficiary/allocation cleanup.
- Owner cannot approve a Base or Additional Incentive allocation that benefits their own account; another administrator must approve it.
- Existing global percentage, eligibility checks, approval, payment and audit workflows are retained.
- Project Management is not present in this uploaded source archive (no project UI or `/api/projects` endpoints). A backend access guard and `project_management` permission check are prepared for `/api/projects`; actual Project Management screens/APIs and role-based navigation cannot be tested or enabled until that module is integrated.
- SQLite database file was not modified by this patch. Keep the existing `data` directory during deployment.
