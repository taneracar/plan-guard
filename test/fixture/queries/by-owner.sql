-- params: [7]
-- budget: 30
select id from items where owner = $1 order by id
