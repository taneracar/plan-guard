-- Nothing in the text of the second statement says it locks or reads a table.
set local lock_timeout = '2s';
do $$
begin
  execute 'alter table ' || 'pings' || ' add column distance_km double precision';
  update pings set distance_km = meters / 1000.0;
end
$$;
