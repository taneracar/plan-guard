-- params: ["2026-11-01"]
select count(*)::int as pings, sum(meters)::int as meters, min(recorded_at) as first, max(recorded_at) as last
from pings
where (recorded_at at time zone 'America/Los_Angeles')::date = $1::date
