insert into items select g, g % 2000, 'note ' || g from generate_series(1, 20000) g;
