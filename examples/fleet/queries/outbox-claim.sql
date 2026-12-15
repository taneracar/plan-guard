-- title: Claim the next 50 unsent notifications
-- params: []
-- budget: 200
-- why: Only 1 row in 500 is unsent. A partial index holds just those rows, already in send order, and shrinks as they are sent. Most of the remaining pages are the 50 row locks.
select id, driver_id, title
from push_outbox
where sent_at is null
order by created_at, id
limit 50
for update skip locked
