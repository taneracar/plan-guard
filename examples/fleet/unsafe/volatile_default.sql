-- A constant default is stored once in the catalog. A volatile one has to be
-- written into every row.
set local lock_timeout = '2s';
alter table pings add column received_at timestamptz not null default clock_timestamp();
