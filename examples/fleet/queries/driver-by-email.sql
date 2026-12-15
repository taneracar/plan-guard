-- title: Driver sign-in by email
-- params: ["DRIVER1500@example.com"]
-- budget: 10
-- why: The lookup ignores case, so an index on email cannot serve it. A unique index on lower(email) can, and it also stops two accounts that differ only in case.
select id, full_name from drivers where lower(email) = lower($1)
