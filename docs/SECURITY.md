# Security and privacy review (phases 2 to 7)

What was checked on everything added in phases 2 to 7, and how each risk is
handled. Re-read this before adding a public address or anything that
talks to a client's system.

## Public addresses

| Address | Who can use it | Protection |
|---|---|---|
| `/act/:token` (one-tap Accept or Decline) | Whoever holds the link from an alert email | HMAC-signed for one person, one booking and one action; three days; opening changes nothing (only the button does); refused once answered or when the person leaves the team; strict page policy (no scripts, no framing, no referrer); 60 requests per visitor per 10 minutes |
| `/c/:business`, `/q/:business`, `/k/:business` (QR page and printed codes) | Anyone | Only what the business chose to publish; 120 requests per visitor per minute |
| `/status`, `/v1/status` | Anyone | Working or not, per part; no client names or numbers |
| `/v1/sessions` with `customer_token` | A business's own site | Token checked with that business's connection secret; at most 24 hours; ignored when wrong |

## Zaina talking to a client's system

- **Only public https**, port 443, checked when saved (the name must not
  point into a private network) and again at every connection with our
  own DNS lookup, so a name can't answer one address to the check and
  another to the request. No redirects followed.
- **Signed both ways**: HMAC-SHA256 over timestamp and body, a fresh
  request id each time; events to the client signed the same way.
- **Limits**: 6 seconds, 256 KB, JSON only.
- **What comes back is data**: kept to the contract's fields, strings cut
  to size, links https only. The instructions tell Zaina it's never
  instructions. Links in replies are allowed only when that system
  returned exactly that link in this turn.
- **The secret** is a business secret, encrypted at rest, shown once,
  replaced on demand (the old one stops at once), deleted on disconnect.
- **Writes off** until the business turns them on; the studio's switch
  overrides everything.

## Customers' details

- Zaina sends a client's system only details the customer typed, or that
  the client's own site vouched for (a signed-in customer).
- Order status needs the reference **and** the phone or email the
  customer typed (or a signed-in customer), and the contract tells the
  client to answer only when they match.
- Requests and callbacks keep only what the customer typed.
- Review notes and onboarding notes are studio-only (platform admins).
- Call logs to a client's system keep the action, result and time, never
  the content, and are deleted after 30 days.

## Roles

- Connecting a system, the setup interview, "We're full": managers and
  owners.
- Review queue, pilot report, onboarding tracker, health details, the
  studio's switch: platform admins only.
- Every business table keeps row-level security: a query runs as the
  restricted role, scoped to one business.
- Owners: managers and owners, the plan, WhatsApp (Connect with Facebook)
  and websites for the widget. Secrets (keys for systems Zaina uses, a
  WhatsApp token pasted by hand) and API keys for a business's own system:
  the studio's admins only; an owner can't see even their names.
- Sign-in for an app store's review (Bila Matata → Businesses → Review):
  the studio's admins only, for the owner of exactly one business who isn't
  an admin, for 7, 14 or 30 days; that account signs in with its password
  alone, and the emailed code comes back by itself. Each use is logged; the
  row shows it while it's on (`signsInWithoutCode`, migration 0054).
- The daily AI allowance: the studio's admins only (`PATCH
  /v1/platform/businesses/:id { daily_token_cap }`), 100,000 to
  1,000,000,000 tokens, never unlimited.

## The studio's Zaina and client accounts

Ask Zaina (dashboard → Help & support) and the studio's WhatsApp know a
client's business only when it's proven who is asking
(`src/studio/client-help.ts`):

- In the dashboard, only from the sign-in: each chat is tied to that person
  and that business (`client_help_sessions`), checked on every message;
  another business or person using a chat's id gets a chat of its own, and
  someone outside a business is told "not found".
- On WhatsApp, only from a number the person linked to their team with the
  `LINK` code from their own dashboard (`linkedTeamsOf`): WhatsApp vouches
  for the sender's number, the code proved it's theirs. Look-ups only there;
  a number linked to more than one team gets general help.
- Membership is checked on every message: a removed person, or an unlinked
  number, loses it at once.
- She sees counts and settings, never a customer's details or a secret, and
  each role gets only what its dashboard shows (figures and changes for
  managers and owners).
- She changes nothing herself: a prepared change applies once, within 30
  minutes, when a manager taps Apply; other help is a button from a fixed
  list, each an ordinary request with the person's own rights.

## Team alerts and earlier pictures

- WhatsApp team alerts go only to the business's own team members, to a
  number each proved with the `LINK` code, from the business's own number.
- Photos of removed or changed items (`catalogue_image_library`) stay inside
  the business under row-level security, are served only to its signed-in
  team, and are cleared once older than 90 days (when the next photo is
  kept), or beyond 40 MB a business, oldest first.

## Rules that are checked by tests

No other AI product named, no card numbers or PINs asked for, no internals
shown, only the business's own phone numbers and listed amounts:
`src/eval/checks.ts`, run on the real model with `npm run eval`.

Who may see and do what, end to end: `test/e2e/client-help.test.ts` (Ask
Zaina: sign-in only, roles, no taking over a chat, removal, buttons, the
allowance), `test/e2e/owner-whatsapp.test.ts` (free alerts, ON and OFF, the
studio's WhatsApp recognising linked numbers only) and
`test/e2e/catalogue-orders.test.ts` (earlier pictures never cross
businesses).

## Known limits

- The health monitor runs inside the service, so it can't report the
  service being down: use an outside uptime monitor on `/v1/status`
  (DEPLOY.md, section 8).
- Rate limits count per visitor address; a determined attacker with many
  addresses is slowed by the per-business chat limits and the daily AI
  budget, not stopped.
