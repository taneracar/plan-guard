set local lock_timeout = '2s';
alter table pings alter column meters set not null;
