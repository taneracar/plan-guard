-- plan-guard: no-transaction
create index concurrently pings_campaign_time on pings (campaign_id, recorded_at, id) include (meters, impressions);
create index concurrently pings_vehicle_time on pings (vehicle_id, recorded_at desc, id desc);
