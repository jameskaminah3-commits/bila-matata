-- 0060_whatsapp_shared_line.sql
--
-- Bila Matata's own WhatsApp number as a business's team line, until the
-- business connects its own number. Granted by a platform admin only. A
-- team member links their number with the code from their own dashboard,
-- sent to Bila Matata's number; their messages then reach their business's
-- team assistant (the shop book, owner commands), and their alerts come
-- from Bila Matata's number, headed with the business's name. When the
-- business connects its own number, that one is used instead: the links
-- are kept (staff_whatsapp is per business), so nobody links again.

create table whatsapp_shared_line (
  business_id text primary key references businesses (id) on delete cascade,
  granted_by uuid references staff_users (id) on delete set null,
  granted_at timestamptz not null default now()
);
alter table whatsapp_shared_line enable row level security;
create policy business_rows on whatsapp_shared_line to zaina_app using (business_id = app_business());
-- Read inside the business; granted and taken away only by an admin (the owner connection).
grant select on whatsapp_shared_line to zaina_app;

-- A number on more than one team of the same line: the one chosen last (SWITCH) answers.
alter table staff_whatsapp add column line_chosen_at timestamptz;
