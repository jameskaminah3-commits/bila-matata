// src/shop/reminders.ts
//
// A day left open: once the shop's reminder time passes (21:00 unless a
// manager changes it, in Set up) and today has sales but isn't closed, the
// owners and managers are told (the team's alerts: phone, email, WhatsApp),
// and whoever sold today gets a free WhatsApp nudge to send CLOSE, where
// WhatsApp's free 24 hours are open. Once a day, never twice.

import { everyBusiness } from "../businesses/registry.ts";
import type { WhatsappContext } from "../channels/whatsapp/context.ts";
import { shopBooksOn } from "../db/platform-scope.ts";
import { inBusiness } from "../db/tenant.ts";
import { nudgeTeam } from "../owner/assistant.ts";
import { ksh, tell } from "./notify.ts";
import { getBook, localDay } from "./store.ts";

/** Today's open day with sales, claimed for its one reminder; null if there's nothing to remind. */
async function claim(businessId: string, day: string): Promise<{ count: number; totalMinor: number; sellers: string[] } | null> {
  return inBusiness(async (_db, client) => {
    const { rows: [row] } = await client.query<{ id: string }>(
      `update shop_days d set reminded_at = now()
       where d.business_id = $1 and d.day = $2 and d.closed_at is null and d.reminded_at is null
         and exists (select 1 from shop_sales s where s.day_id = d.id and s.voided_at is null)
       returning d.id`, [businessId, day]);
    if (!row) return null;
    const { rows: [sums] } = await client.query<{ count: number; total: string; sellers: string[] }>(
      `select count(*)::int as count, coalesce(sum(total_minor), 0) as total, coalesce(array_agg(distinct sold_by) filter (where sold_by is not null), '{}') as sellers
       from shop_sales where day_id = $1 and voided_at is null`, [row.id]);
    return { count: sums.count, totalMinor: Number(sums.total), sellers: sums.sellers };
  }, businessId);
}

export async function remindOpenDays(ctx: WhatsappContext | null, now = new Date()): Promise<number> {
  const on = await shopBooksOn();
  if (!on.size) return 0;
  let reminded = 0;
  for (const business of await everyBusiness()) {
    if (!on.has(business.id) || business.status === "paused") continue;
    try {
      const book = await getBook(business.id);
      const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: business.timeZone });
      if (!book.enabled || time < book.remindAt) continue;
      const day = localDay(business.timeZone, now);
      const open = await claim(business.id, day);
      if (!open) continue;
      tell(business, {
        what: "not_closed", day, urgent: true,
        summary: `${open.count} sale${open.count === 1 ? "" : "s"} so far (${ksh(open.totalMinor)}), and today isn't closed yet. The attendant sends CLOSE on WhatsApp and answers a few questions, or closes it in the dashboard; you get the day's report then.`,
      });
      if (ctx) {
        await nudgeTeam(ctx, business, open.sellers, (staff) => staff.lang === "sw"
          ? "Ni wakati wa kufunga siku. Tuma FUNGA, nitakuuliza hatua moja moja."
          : "Time to close the day. Send CLOSE and I'll ask you one step at a time.");
      }
      reminded += 1;
    } catch (error) {
      console.error(`[shop] ${business.id}: the closing reminder failed:`, error);
    }
  }
  return reminded;
}
