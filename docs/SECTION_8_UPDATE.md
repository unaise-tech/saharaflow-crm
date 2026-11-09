# Section 8 – Project Inventory Integration Update

- Added a return workflow from project inventory issue records.
- Return quantity is validated against the remaining unreturned quantity.
- Returns restore the existing inventory stock and reduce project material cost.
- Added a reason-required full reversal workflow for remaining quantities on an issue.
- Reversals restore stock, are recorded as linked transactions, and reduce project material cost.
- Return and reversal actions are blocked for closed projects.
- Added Admin/Manager-only stock adjustment API with mandatory reason and an audit table.
- Inventory issue/return/reversal transactions remain linked to Project ID and record the performing user.
- Existing inventory valuation is retained: issue cost uses the inventory item's current unit price at issue time.
- Warehouse/branch selection is not implemented because the current inventory schema has no warehouse or branch field.
