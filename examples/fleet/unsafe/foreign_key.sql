-- Blocks writes on both tables, including the one that is not being altered.
set local lock_timeout = '2s';
alter table pings add foreign key (campaign_id) references campaigns (id);
