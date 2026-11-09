# Phase 7 – Quotation to Project/Sale Incentive Attribution

- Approved quotations converted to Projects now retain the original Sales Lead or Solar Lead as the Project source when the quotation has a valid lead reference.
- The quotation itself remains recorded in `project_source_links`, preserving the quotation relationship separately from the originating lead.
- Converted Sales retain the originating lead in `quotation_sales.lead_source_module` and `quotation_sales.lead_source_id`.
- Conversion snapshots include the originating lead, lead generator, and beneficiary staff IDs where available.
- Conversion synchronizes the existing lead-based incentive record and adds an audit event. It does not create a second incentive record.
- Existing eligibility rules remain unchanged: completed work and fully verified customer payment are still required before approval. Conversion alone does not approve or pay an incentive.
- Existing quotations and sales are migrated additively; new columns are nullable. No existing financial or incentive records are deleted or rewritten.
