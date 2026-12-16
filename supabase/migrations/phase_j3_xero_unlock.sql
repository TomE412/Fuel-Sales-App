-- PHASE J3 - unlocking a sale that has already been written into a Xero file
--
-- Until now a sale locked the moment it was exported: xero_exported_at went
-- from null to a timestamp, and the delivery note and invoice number became
-- read-only. That is right for live use, but it is absolute - a test row, or
-- a genuine mistake, could never be taken back out.
--
-- The lock is NOT undone by clearing xero_exported_at. That would throw away
-- the record of when the sale went to Xero and who sent it, which is exactly
-- the fact an auditor asks for. Instead a second column says "this one has
-- been let back out", and the app treats
--      locked = xero_exported_at is not null AND xero_unlocked_at is null
-- Re-locking sets xero_unlocked_at back to null, which restores the original
-- export stamp untouched. A fresh export overwrites both.

alter table sales add column if not exists xero_unlocked_at timestamptz;
alter table sales add column if not exists xero_unlocked_by text;

-- CHECK - both must come back true
select
  (select count(*) from information_schema.columns
     where table_name = 'sales' and column_name = 'xero_unlocked_at') = 1
    as has_unlocked_at,
  (select count(*) from information_schema.columns
     where table_name = 'sales' and column_name = 'xero_unlocked_by') = 1
    as has_unlocked_by;
