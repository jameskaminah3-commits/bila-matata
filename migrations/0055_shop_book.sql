-- The shop book (src/shop): the counter's day, for a business with people
-- behind it. What it holds and counts (stock items), the ways it sells each
-- (retail, wholesale, cooked, cut to size), the morning and evening counts,
-- what came in and went to waste, every sale and how it was paid, the day's
-- expenses, and the cash counted at close. From these the day is reckoned:
-- stock that left without a sale, cash short or over, and profit.
--
-- Off for every business until it is turned on (shop_books.enabled), so a
-- business that doesn't use it sees and stores nothing. Each table is the
-- business's own, like every other: row-level security on business_id.
-- Quantities are numeric (meat is sold by the kilo, glass by the square foot).

create table shop_books (
  business_id text primary key references businesses (id) on delete cascade,
  enabled boolean not null default false,
  -- The cash left in the drawer each morning for change.
  opening_float_minor bigint not null default 0 check (opening_float_minor >= 0),
  updated_at timestamptz not null default now()
);

create table shop_stock_items (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  unit text not null check (length(unit) between 1 and 16),
  -- What one unit costs the business to buy (the latest price paid, or typed in).
  cost_minor bigint check (cost_minor is null or cost_minor >= 0),
  -- Warn when the stock left falls under this.
  low_level numeric(12, 3) check (low_level is null or low_level >= 0),
  active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index shop_stock_items_business on shop_stock_items (business_id, position);

create table shop_sell_options (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  -- What it draws from; none for a service (cutting, delivery).
  stock_item_id uuid references shop_stock_items (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  -- Retail, wholesale, cooked, service: the business's own words, for its reports.
  kind text not null default 'retail' check (length(kind) between 1 and 24),
  unit text not null check (length(unit) between 1 and 16),
  price_minor bigint not null check (price_minor >= 0),
  -- How much stock one unit sold uses: 1 for a kilo of beef sold by the kilo, 0.25 for a plate of cooked beef.
  uses numeric(12, 4) not null default 1 check (uses >= 0),
  -- Wholesale prices are agreed at the counter: the attendant may change the price, and the report shows it.
  price_open boolean not null default false,
  active boolean not null default true,
  position integer not null default 0
);
create index shop_sell_options_business on shop_sell_options (business_id, position);

create table shop_days (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  day date not null,
  opening_float_minor bigint not null default 0,
  closed_at timestamptz,
  closed_by uuid references staff_users (id) on delete set null,
  cash_counted_minor bigint check (cash_counted_minor is null or cash_counted_minor >= 0),
  -- What the M-Pesa statement says came into the till today, if someone checked it.
  till_reported_minor bigint check (till_reported_minor is null or till_reported_minor >= 0),
  note text check (note is null or length(note) <= 500),
  unique (business_id, day)
);

create table shop_counts (
  business_id text not null references businesses (id) on delete cascade,
  day_id uuid not null references shop_days (id) on delete cascade,
  stock_item_id uuid not null references shop_stock_items (id) on delete cascade,
  kind text not null check (kind in ('opening', 'closing')),
  quantity numeric(12, 3) not null check (quantity >= 0),
  counted_by uuid references staff_users (id) on delete set null,
  counted_at timestamptz not null default now(),
  primary key (day_id, stock_item_id, kind)
);

-- Stock in and out that isn't a sale: deliveries, waste, the staff's own meal.
create table shop_moves (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  day_id uuid not null references shop_days (id) on delete cascade,
  stock_item_id uuid not null references shop_stock_items (id) on delete cascade,
  kind text not null check (kind in ('received', 'waste', 'own_use')),
  quantity numeric(12, 3) not null check (quantity > 0),
  -- For a delivery: what was paid for it in all, and from where (cash from the drawer changes the cash expected).
  cost_minor bigint check (cost_minor is null or cost_minor >= 0),
  paid_from text check (paid_from is null or paid_from in ('cash', 'mpesa', 'owner', 'credit')),
  supplier text check (supplier is null or length(supplier) <= 80),
  note text check (note is null or length(note) <= 200),
  recorded_by uuid references staff_users (id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index shop_moves_day on shop_moves (business_id, day_id);

create table shop_sales (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  day_id uuid not null references shop_days (id) on delete cascade,
  sold_by uuid references staff_users (id) on delete set null,
  sold_at timestamptz not null default now(),
  payment text not null check (payment in ('cash', 'mpesa', 'credit')),
  mpesa_code text check (mpesa_code is null or mpesa_code ~ '^[A-Z0-9]{8,12}$'),
  -- Who owes it, for a sale on credit (wholesale).
  customer text check (customer is null or length(customer) <= 80),
  total_minor bigint not null check (total_minor >= 0),
  -- The till screen's own id for the sale, so a retried save is never counted twice.
  client_ref text check (client_ref is null or length(client_ref) <= 64),
  voided_at timestamptz,
  voided_by uuid references staff_users (id) on delete set null,
  void_reason text check (void_reason is null or length(void_reason) between 3 and 200),
  unique (business_id, client_ref)
);
create index shop_sales_day on shop_sales (business_id, day_id, sold_at);
-- One M-Pesa payment pays for one sale: an old confirmation message can't be shown twice.
create unique index shop_sales_mpesa_code on shop_sales (business_id, mpesa_code) where mpesa_code is not null and voided_at is null;

create table shop_sale_lines (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  sale_id uuid not null references shop_sales (id) on delete cascade,
  sell_option_id uuid references shop_sell_options (id) on delete set null,
  -- As sold, so a later change to the option never rewrites history.
  name text not null,
  kind text not null,
  unit text not null,
  quantity numeric(12, 3) not null check (quantity > 0),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  -- The option's own price when the attendant agreed another.
  list_price_minor bigint not null check (list_price_minor >= 0),
  total_minor bigint not null check (total_minor >= 0),
  stock_item_id uuid references shop_stock_items (id) on delete set null,
  stock_used numeric(12, 4) not null default 0 check (stock_used >= 0)
);
create index shop_sale_lines_sale on shop_sale_lines (business_id, sale_id);

create table shop_expenses (
  id uuid primary key default gen_random_uuid(),
  business_id text not null references businesses (id) on delete cascade,
  day_id uuid not null references shop_days (id) on delete cascade,
  category text not null check (length(category) between 1 and 40),
  amount_minor bigint not null check (amount_minor > 0),
  paid_from text not null check (paid_from in ('cash', 'mpesa', 'owner')),
  note text check (note is null or length(note) <= 200),
  recorded_by uuid references staff_users (id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index shop_expenses_day on shop_expenses (business_id, day_id);

alter table shop_books enable row level security;
alter table shop_stock_items enable row level security;
alter table shop_sell_options enable row level security;
alter table shop_days enable row level security;
alter table shop_counts enable row level security;
alter table shop_moves enable row level security;
alter table shop_sales enable row level security;
alter table shop_sale_lines enable row level security;
alter table shop_expenses enable row level security;
create policy business_rows on shop_books to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_stock_items to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_sell_options to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_days to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_counts to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_moves to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_sales to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_sale_lines to zaina_app using (business_id = app_business()) with check (business_id = app_business());
create policy business_rows on shop_expenses to zaina_app using (business_id = app_business()) with check (business_id = app_business());
grant select, insert, update on shop_books to zaina_app;
grant select, insert, update on shop_stock_items to zaina_app;
grant select, insert, update on shop_sell_options to zaina_app;
grant select, insert, update on shop_days to zaina_app;
grant select, insert, update, delete on shop_counts to zaina_app;
grant select, insert, delete on shop_moves to zaina_app;
-- A sale is never deleted: it is voided, with a reason, and the owner hears about it.
grant select, insert, update on shop_sales to zaina_app;
grant select, insert on shop_sale_lines to zaina_app;
grant select, insert, delete on shop_expenses to zaina_app;
