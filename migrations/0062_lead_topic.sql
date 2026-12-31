-- 0062_lead_topic.sql
--
-- What a passed-on request is about: order, arrangement or unlisted (empty
-- for a lead left with the customer's details). A chat's open lead is added
-- to only by a request about the same thing: a room request and a food
-- order in one chat stay two leads, and the team hears of each.
alter table leads add column topic text check (topic is null or topic in ('order', 'arrangement', 'unlisted'));
