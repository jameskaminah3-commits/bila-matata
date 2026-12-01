-- The words on a business's posters for stays, in its own voice: the line
-- above the headline, the headline, the line under it, up to three points
-- and the call under the code ({ eyebrow, headline, subhead, points, call },
-- each optional; null for the defaults). Staff-written, plain text only.
alter table business_settings add column stay_poster jsonb;
