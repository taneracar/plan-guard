-- plan-guard: no-transaction
create unique index concurrently drivers_email_lower on drivers (lower(email));
create index concurrently push_outbox_unsent on push_outbox (created_at, id) where sent_at is null;
