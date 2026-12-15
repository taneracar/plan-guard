-- params: []
select distinct on (vehicle_id) vehicle_id, recorded_at, lat, lng
from pings
order by vehicle_id, recorded_at desc, id desc
