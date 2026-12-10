-- The studio's help chat inside a client's dashboard (src/studio/client-help.ts).
-- Each chat is one of the studio's own conversations (business 'bilamatata'),
-- tied here to the signed-in person and the business they opened it from.
-- Only the dashboard opens one (behind sign-in and that business's membership);
-- the studio's Zaina reads this row to know whose account she's helping with,
-- and it is checked again on every message: the chat's own words never decide
-- which business it is about.
create table client_help_sessions (
  session_id uuid primary key references chat_sessions (id) on delete cascade,
  business_id text not null references businesses (id) on delete cascade,
  client_business_id text not null references businesses (id) on delete cascade,
  user_id uuid not null references staff_users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index client_help_sessions_client on client_help_sessions (client_business_id, user_id, created_at desc);
alter table client_help_sessions enable row level security;
create policy business_rows on client_help_sessions to zaina_app using (business_id = app_business()) with check (business_id = app_business());
grant select, insert, delete on client_help_sessions to zaina_app;
