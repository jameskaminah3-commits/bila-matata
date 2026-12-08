-- Team alerts on WhatsApp (src/conversations/team-alerts.ts): a team member
-- whose number is linked (staff_whatsapp, 0035) can have urgent alerts sent
-- to it from the business's own WhatsApp number. Off until they turn it on.
--
-- Free: for 24 hours after they last wrote to the business's number, WhatsApp
-- lets the business write to them at no charge, so alerts go as plain
-- messages; an hour before that runs out they're reminded (free) to reply ON.
-- Paid, only if they chose it: after that, as the business's approved
-- template "team_alert", which Meta charges for. The last outcome is kept so
-- they can see whether it's working.
alter table staff_whatsapp
  add column whatsapp_alerts boolean not null default false,
  add column paid_alerts boolean not null default false,
  add column last_message_at timestamptz,
  add column renew_reminded_at timestamptz,
  add column alert_sent_at timestamptz,
  add column alert_error text check (alert_error is null or length(alert_error) <= 300),
  add column alert_error_at timestamptz;
