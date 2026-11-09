# Quotation Edit & Update

- Quotation Register now provides an Edit action.
- Existing quotation data is loaded into the same quotation form, including customer details, item rows, quantity, quotation-specific unit prices, discount, GST, additional charges, dates and notes.
- Saving an existing quotation uses `PUT /api/quotations/:id`; creating a new quotation continues to use the existing POST endpoint.
- The quotation number and current status are retained during edits.
- Every edit stores a complete pre-edit snapshot (quotation header, item rows and additional charges) in `quotation_revision_snapshots`.
- The History action also displays saved pre-edit revision entries.
- Access follows the existing quotation visibility rule: Admin/Manager access all quotations; Staff can edit their own quotations.
- Existing database data is preserved. The new snapshot table is created additively on server startup.
