-- The database as it is in production before today's change.
-- A fictional fleet of wrapped cars that report their position for ad campaigns.
create table campaigns (
  id int primary key,
  name text not null
);

create table vehicles (
  id int primary key,
  campaign_id int not null references campaigns (id),
  plate text not null unique
);

create table drivers (
  id int primary key,
  email text not null,
  full_name text not null
);

create table pings (
  id bigint primary key,
  vehicle_id int not null references vehicles (id),
  campaign_id int not null,
  recorded_at timestamptz not null,
  lat double precision not null,
  lng double precision not null,
  meters int,
  impressions int not null
);

create table push_outbox (
  id bigint primary key,
  driver_id int not null,
  title text not null,
  created_at timestamptz not null,
  sent_at timestamptz
);
