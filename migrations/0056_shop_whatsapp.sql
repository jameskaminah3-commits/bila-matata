-- The shop book from WhatsApp (src/shop/whatsapp.ts): a sale, a count, a
-- delivery, money paid out or the evening close, prepared from the team
-- member's message and saved only when they tap YES, like every other change.
alter table owner_changes drop constraint owner_changes_kind_check;
alter table owner_changes add constraint owner_changes_kind_check
  check (kind in ('price', 'stock', 'new_item', 'closed_days', 'delivery_area', 'whats_on', 'shop'));
