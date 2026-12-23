-- The shop book for people at the counter: replies in Kiswahili or English,
-- and a reminder when the day isn't closed.
--
--   staff_whatsapp.language   the language of the shop book's replies to this person
--                             ('sw' or 'en'; null until they choose or write in Kiswahili)
--   shop_books.remind_at      the local time after which an open day with sales is reminded
--   shop_days.reminded_at     when that reminder went out (once a day)

alter table staff_whatsapp add column language text check (language in ('en', 'sw'));
alter table shop_books add column remind_at time not null default '21:00';
alter table shop_days add column reminded_at timestamptz;
