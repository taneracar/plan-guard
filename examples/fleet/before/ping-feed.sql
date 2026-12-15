-- params: [7]
select id, vehicle_id, recorded_at, meters
from pings
where campaign_id = $1
order by recorded_at desc, id desc
limit 50 offset 5000
