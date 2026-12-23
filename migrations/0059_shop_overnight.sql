-- Stock gone overnight (src/shop/stock.ts): this morning's count against last
-- night's. The figures last told to the owner (null: nothing gone), so a
-- re-saved count that changes nothing doesn't tell them twice.
alter table shop_days add column overnight_told text;
