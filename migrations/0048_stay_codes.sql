-- Codes for places to stay near the business (an Airbnb, a guest house, an
-- apartment block) that put up its poster: /q/<business>?stay=Nyali+Sunset.
-- Unlike a table's spot, a stay guest isn't at the business: Zaina offers
-- delivery (or a visit), never a table. The stay is kept on the chat and
-- written on its orders, and its scans are counted by day, so the business
-- sees which stays bring it guests and orders. Counts only: nothing about who.
-- The guest offer is the business's own words, printed on the poster and
-- told to Zaina so she can confirm it.
alter table chat_sessions add column stay text check (stay is null or char_length(stay) between 1 and 40);
alter table orders add column stay text check (stay is null or char_length(stay) between 1 and 40);
alter table business_settings add column stay_perk text check (stay_perk is null or char_length(stay_perk) between 2 and 100);

create table front_door_stays (
  business_id text not null references businesses (id) on delete cascade,
  day date not null,
  stay text not null check (char_length(stay) between 1 and 40),
  visits integer not null default 0 check (visits >= 0),
  primary key (business_id, day, stay)
);
alter table front_door_stays enable row level security;
create policy business_rows on front_door_stays to zaina_app using (business_id = app_business()) with check (business_id = app_business());
grant select, insert, update on front_door_stays to zaina_app;
