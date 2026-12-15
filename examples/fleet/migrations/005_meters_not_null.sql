-- Step 3 of 3. Postgres sees the validated check and skips its own scan.
set local lock_timeout = '2s';
alter table pings alter column meters set not null;
alter table pings drop constraint pings_meters_present;
