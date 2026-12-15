-- plan-guard: no-transaction
create index concurrently items_owner on items (owner);
