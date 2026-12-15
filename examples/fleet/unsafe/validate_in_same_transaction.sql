-- The right two statements, but in one transaction: the first one's lock is
-- still held while the second one reads the table.
set local lock_timeout = '2s';
alter table pings add constraint pings_meters_present check (meters is not null) not valid;
alter table pings validate constraint pings_meters_present;
