-- title: Page 101 of a campaign's ping feed
-- params: [7, "2026-11-11T17:05:06Z", 100035]
-- budget: 80
-- why: OFFSET has to produce the 5,000 rows it skips. Continuing from the last row of the previous page starts at the right place in the index.
select id, vehicle_id, recorded_at, meters
from pings
where campaign_id = $1 and (recorded_at, id) < ($2::timestamptz, $3::bigint)
order by recorded_at desc, id desc
limit 50
