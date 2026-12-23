-- Online orders in the shop book (src/shop/online.ts): what Zaina sells online
-- is in the same day's book as the counter's sales, takes its stock, and
-- counts its money where it went.
--
--   shop_sell_options.price_item_id   the online menu item this way of selling is
--                                     (one each), so an order takes the book's stock
--   shop_sales.channel                'counter' or 'online'
--   shop_sales.order_id / order_reference   the online order it is (once each)
--   shop_sales.payment                adds 'online' (paid by the payment link or bank:
--                                     in neither the drawer nor the till) and
--                                     'on_delivery' (to collect, until marked cash or M-Pesa)
--   shop_sales.order_cancelled_at     its order was cancelled after the day closed
--                                     (the managers are told once; a reopen cancels the sale)
--   shop_books.online_from            orders confirmed before this aren't brought in
--                                     (reset each time the book is switched on)

alter table shop_sell_options add column price_item_id uuid references price_items (id) on delete set null;
create unique index shop_sell_options_price_item on shop_sell_options (business_id, price_item_id) where price_item_id is not null;

alter table shop_sales add column channel text not null default 'counter' check (channel in ('counter', 'online'));
alter table shop_sales add column order_id uuid;
alter table shop_sales add column order_reference text check (order_reference is null or order_reference ~ '^ORD-[0-9A-F]{6}$');
alter table shop_sales add column order_cancelled_at timestamptz;
create unique index shop_sales_order on shop_sales (business_id, order_id) where order_id is not null;
alter table shop_sales drop constraint shop_sales_payment_check;
alter table shop_sales add constraint shop_sales_payment_check check (payment in ('cash', 'mpesa', 'credit', 'online', 'on_delivery'));

alter table shop_books add column online_from timestamptz not null default now();
