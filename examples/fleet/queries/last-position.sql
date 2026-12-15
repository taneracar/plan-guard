-- title: Last known position of every vehicle
-- params: []
-- budget: 2500
-- why: DISTINCT ON sorts every ping to keep one per vehicle. A lateral join asks the index for the newest ping of each vehicle and stops.
select v.id as vehicle_id, p.recorded_at, p.lat, p.lng
from vehicles v
cross join lateral (
  select recorded_at, lat, lng
  from pings
  where vehicle_id = v.id
  order by recorded_at desc, id desc
  limit 1
) p
order by v.id
