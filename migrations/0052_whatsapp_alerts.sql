-- Team alerts on WhatsApp (src/conversations/team-alerts.ts): a team member
-- whose number is linked (staff_whatsapp, 0035) can have urgent alerts sent
-- to it from the business's own WhatsApp number, as the business's approved
-- template "team_alert". Off until they turn it on themselves; the last
-- outcome is kept so they can see whether it's working.
alter table staff_whatsapp
  add column whatsapp_alerts boolean not null default false,
  add column alert_sent_at timestamptz,
  add column alert_error text check (alert_error is null or length(alert_error) <= 300),
  add column alert_error_at timestamptz;
