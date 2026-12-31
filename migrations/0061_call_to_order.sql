-- 0061_call_to_order.sql
--
-- How customers order when the chat doesn't take orders (the Starter plan):
-- they call the business. { phone, upfront, note }: the number to call (the
-- contact phone when null), whether it asks for M-Pesa payment before an
-- order goes out (its own till or Paybill, from venue_payment), and a short
-- note in its own words. Zaina quotes the menu, then tells them how to order.
alter table business_settings add column call_to_order jsonb;
