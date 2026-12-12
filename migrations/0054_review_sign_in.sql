-- Signing in for an app store's review (src/staff/two-step.ts): until this
-- moment, the account signs in with its password alone, without the emailed
-- code, because the store's reviewers can't receive it. Set only by the
-- platform's admins, only for the owner of exactly one business who isn't an
-- admin, for 7 to 30 days; it lapses by itself. Null for everyone else.
alter table staff_users add column review_sign_in_until timestamptz;
