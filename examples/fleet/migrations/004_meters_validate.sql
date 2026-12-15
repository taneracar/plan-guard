-- Step 2 of 3. Reads the whole table, under a lock that lets reads and writes continue.
-- It has to be its own transaction: see unsafe/validate_in_same_transaction.sql.
alter table pings validate constraint pings_meters_present;
