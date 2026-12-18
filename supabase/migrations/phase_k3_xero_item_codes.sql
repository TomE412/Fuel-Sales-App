-- phase_k3_xero_item_codes
--
-- Puts Xero's own product code onto each fuel type, so an invoice line
-- arrives already filed against the right item in Xero's Products &
-- Services list and the accountant never re-codes it by hand.
--
-- The codes below were read live out of Skelsee's Xero on 18 Dec 2026
-- (xero-lookup, what:"items"), NOT typed from memory. Each one's own
-- sales account in Xero already matches the account_code we post to:
--   D001 -> 200-001    P001 -> 200-002    PA01 -> 200-003
--
-- Re-runnable.

alter table xero_product_accounts
  add column if not exists item_code text;

comment on column xero_product_accounts.item_code is
  'Xero Products & Services code. Sent as ItemCode on the invoice line. '
  'Must match Xero exactly - an unknown code makes Xero refuse the invoice.';

update xero_product_accounts set item_code = 'D001' where fuel_type = 'Diesel';
update xero_product_accounts set item_code = 'P001' where fuel_type = 'Petrol';
update xero_product_accounts set item_code = 'PA01' where fuel_type = 'Paraffin';

-- CHECK: expect exactly 3 rows, every item_code filled in.
select fuel_type, item_code, account_code, tax_type
  from xero_product_accounts
 order by fuel_type;
