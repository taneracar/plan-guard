-- Synthetic data. Plain arithmetic instead of random(), so every run and every
-- Postgres version gets the same rows.
insert into campaigns select g, 'Campaign ' || g from generate_series(1, 40) g;

-- The last three vehicles never reported a position.
insert into vehicles select g, g % 40 + 1, 'PLT-' || lpad(g::text, 4, '0') from generate_series(1, 403) g;

insert into drivers
select g, case when g % 3 = 0 then 'Driver' else 'driver' end || g || '@example.com', 'Driver ' || g
from generate_series(1, 20000) g;

-- One ping every 9 seconds for 31 days from midnight in Los Angeles on November 1, 2026,
-- the day clocks go back.
insert into pings
select g, v.id, v.campaign_id,
       timestamptz '2026-11-01 07:00:00+00' + (g - 1) * interval '9 seconds',
       34.05 + (g % 977) / 5000.0, -118.24 + (g % 1009) / 5000.0,
       (g * 31) % 250, (g * 17) % 12
from generate_series(1, 300000) g
join vehicles v on v.id = (g * 7919::bigint) % 400 + 1
order by g;

insert into push_outbox
select g, g % 20000 + 1, 'Shift reminder',
       timestamptz '2026-11-01 07:00:00+00' + g * interval '20 seconds',
       case when g % 500 <> 0 then timestamptz '2026-11-01 07:00:05+00' + g * interval '20 seconds' end
from generate_series(1, 100000) g;
