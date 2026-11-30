-- Where a numbered stay poster went up. A business can print posters before
-- it knows which stays will take them ("Poster 17"), then note where each
-- one went ("Nyali Sunset Apartments") once it's up. Its scans count from
-- the start, and Zaina uses the place once it's known. Also usable to give
-- any stay's code a clearer name. Staff-written, plain text only.
create table front_door_stay_places (
  business_id text not null references businesses (id) on delete cascade,
  stay text not null check (char_length(stay) between 1 and 40),
  place text not null check (char_length(place) between 2 and 60),
  updated_at timestamptz not null default now(),
  primary key (business_id, stay)
);
alter table front_door_stay_places enable row level security;
create policy business_rows on front_door_stay_places to zaina_app using (business_id = app_business()) with check (business_id = app_business());
grant select, insert, update, delete on front_door_stay_places to zaina_app;
