-- KO-11: receipt reading.
--
-- receipt_data: everything read from a receipt that has no column of its own,
-- for the review screen (KO-13): time, line items, subtotal, tax breakdown,
-- payment method, お預り / お釣り, and the arithmetic checks (検算) with their
-- results. NULL for expenses from statements or manual entry.
--
-- Capped in size so a malformed result cannot bloat the row.

alter table public.expenses
  add column receipt_data jsonb
    check (
      receipt_data is null
      or (jsonb_typeof(receipt_data) = 'object' and pg_column_size(receipt_data) <= 65536)
    );
