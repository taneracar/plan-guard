-- title: Fleet totals for one local day
-- params: ["2026-11-01"]
-- budget: 250
-- why: Converting every timestamp to a local date hides the column from any index. Converting the day to its two boundary instants does not, and it still gets the 25-hour day right. No new index: Postgres 18 and later can skip through the campaign index by date.
select count(*)::int as pings, sum(meters)::int as meters, min(recorded_at) as first, max(recorded_at) as last
from pings
where recorded_at >= ($1::date::timestamp at time zone 'America/Los_Angeles')
  and recorded_at < (($1::date + 1)::timestamp at time zone 'America/Los_Angeles')
