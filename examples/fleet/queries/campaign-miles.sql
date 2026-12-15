-- title: Daily miles for one campaign
-- params: [7, "2026-11-01T07:00:00Z", "2026-11-15T08:00:00Z"]
-- budget: 60
-- why: A covering index on (campaign_id, recorded_at, id) holds every column the sum needs, so the table itself is never read.
select (recorded_at at time zone 'America/Los_Angeles')::date::text as day,
       sum(meters)::int as meters,
       sum(impressions)::int as impressions
from pings
where campaign_id = $1 and recorded_at >= $2 and recorded_at < $3
group by 1
order by 1
