-- Earlier pictures of a business's items (src/prices/library.ts): when an
-- item with a photo is removed (one at a time, or by replacing the whole
-- list), or its photo is changed or taken off, the photo is kept here under
-- the item's name, inside the business (row-level security), so the team can
-- choose it again or put pictures back on items with the same name. Kept for
-- 90 days and at most 40 MB per business (the newest first), so the database
-- stays small; the same photo is kept once, and leaves here when it's used again.
-- Photos the team adds many at once wait here too until they're matched.

create table catalogue_image_library (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  item_name text not null check (length(item_name) between 1 and 200),
  item_section text check (item_section is null or length(item_section) <= 200),
  content_type text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp')),
  bytes bytea not null check (octet_length(bytes) between 1 and 1048576),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  kept_at timestamptz not null default now(),
  unique (business_id, sha256)
);
create index catalogue_image_library_newest on catalogue_image_library (business_id, kept_at desc);
alter table catalogue_image_library enable row level security;
create policy business_rows on catalogue_image_library to zaina_app using (business_id = app_business()) with check (business_id = app_business());
grant select, insert, update, delete on catalogue_image_library to zaina_app;

-- Keeps one photo. Never stops the change that called it: on any problem
-- (or while the business itself is being removed) the photo just isn't kept.
create or replace function keep_item_picture(b text, n text, s text, ct text, img bytea, sha text) returns void
  language plpgsql
  set search_path = public, pg_temp
  as $$
  begin
    if n is null or length(trim(n)) = 0 or not exists (select 1 from businesses where id = b) then return; end if;
    insert into catalogue_image_library (business_id, item_name, item_section, content_type, bytes, sha256)
      values (b, left(n, 200), left(s, 200), ct, img, sha)
      on conflict (business_id, sha256) do update set item_name = excluded.item_name, item_section = excluded.item_section, kept_at = now();
    delete from catalogue_image_library where business_id = b and kept_at < now() - interval '90 days';
    delete from catalogue_image_library where business_id = b and id in
      (select id from (select id, sum(octet_length(bytes)) over (order by kept_at desc, id) as running
                         from catalogue_image_library where business_id = b) t
        where running > 41943040);
  exception when others then
    return;
  end $$;
grant execute on function keep_item_picture(text, text, text, text, bytea, text) to zaina_app;

-- An item with a photo is removed: keep its photo under its name.
create or replace function keep_picture_of_removed_item() returns trigger
  language plpgsql
  set search_path = public, pg_temp
  as $$
  begin
    if old.image_version is not null then
      perform keep_item_picture(c.business_id, old.name, old.section, c.content_type, c.bytes, c.sha256)
        from catalogue_images c where c.business_id = old.business_id and c.item_id = old.id;
    end if;
    return old;
  exception when others then
    return old;
  end $$;
create trigger keep_picture before delete on price_items
  for each row execute function keep_picture_of_removed_item();

-- An item's photo is changed or taken off: keep the one it had. (When the
-- item itself is being removed, the trigger above has kept it already.)
create or replace function keep_replaced_picture() returns trigger
  language plpgsql
  set search_path = public, pg_temp
  as $$
  declare
    n text;
    s text;
  begin
    if tg_op = 'UPDATE' and new.sha256 = old.sha256 then return new; end if;
    begin
      select name, section into n, s from price_items where business_id = old.business_id and id = old.item_id;
      if found then perform keep_item_picture(old.business_id, n, s, old.content_type, old.bytes, old.sha256); end if;
    exception when others then
      null;
    end;
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end $$;
create trigger keep_picture before update or delete on catalogue_images
  for each row execute function keep_replaced_picture();
