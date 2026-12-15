-- Step 1 of 3 to make pings.meters NOT NULL. New rows are checked from here on;
-- existing rows are not read, so the lock is brief.
set local lock_timeout = '2s';
alter table pings add constraint pings_meters_present check (meters is not null) not valid;
