begin;

-- Mtrace verifies live source rows and their recorded product metadata before submitting.
grant select (id, date, type, origin, lot, weight, prod_id, is_stock_adjust, raw, updated_at, deleted_at)
  on public.transactions to service_role;

-- Only the server records attempts and results. No deletion or new client access.
grant select (id, source_key, provider, report_type, status, last_error, request_snapshot,
              source_fingerprint, idempotency_key, updated_at),
      insert (provider, report_type, source_key, idempotency_key, source_fingerprint,
              status, request_snapshot, attempt_count, last_attempted_at),
      update (status, response_snapshot, last_error, completed_at, updated_at)
  on public.trace_submission_registry to service_role;

notify pgrst, 'reload schema';

commit;
