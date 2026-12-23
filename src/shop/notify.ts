// src/shop/notify.ts
//
// Telling the people who run the business about the counter: the day's
// close (its takings, and anything short) and a cancelled sale, by the
// team's own alerts (src/conversations/team-alerts.ts: the phone, email,
// and WhatsApp for those who turned it on). Used by the dashboard's routes
// and by WhatsApp (whatsapp.ts) alike.

import { alertTeam } from "../conversations/team-alerts.ts";
import type { Business } from "../db/schema.ts";
import type { DayView } from "./store.ts";

export const ksh = (minor: number) => `KSh ${Math.round(minor / 100).toLocaleString("en-US")}`;
export const amount = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 3 });

/** The day's online orders, in a line: how many, and the money that's in neither the drawer nor the till. */
export function onlineLine(r: DayView["reckoning"], lang: "en" | "sw" = "en"): string {
  const online = r.sales.byChannel.online;
  if (!online.count) return "";
  const parts = [
    r.sales.byPayment.online ? (lang === "sw" ? `${ksh(r.sales.byPayment.online)} zimelipwa mtandaoni` : `${ksh(r.sales.byPayment.online)} paid online`) : "",
    r.sales.byPayment.on_delivery ? (lang === "sw" ? `${ksh(r.sales.byPayment.on_delivery)} za kukusanya wakati wa kupeleka` : `${ksh(r.sales.byPayment.on_delivery)} to collect on delivery`) : "",
  ].filter(Boolean);
  return lang === "sw"
    ? `Oda za mtandaoni: ${online.count}, ${ksh(online.totalMinor)}${parts.length ? ` (${parts.join(", ")})` : ""}.`
    : `Online orders: ${online.count}, ${ksh(online.totalMinor)}${parts.length ? ` (${parts.join(", ")})` : ""}.`;
}

export function closingSummary(view: DayView): { summary: string; anything: boolean } {
  const r = view.reckoning;
  const parts = [`Sales ${ksh(r.sales.totalMinor)} (cash ${ksh(r.sales.byPayment.cash)}, M-Pesa ${ksh(r.sales.byPayment.mpesa)}${r.sales.byPayment.credit ? `, credit ${ksh(r.sales.byPayment.credit)}` : ""}).`];
  const online = onlineLine(r);
  if (online) parts.push(online);
  const cash = r.cash.differenceMinor;
  if (cash !== null) parts.push(cash === 0 ? "Cash matches." : cash < 0 ? `Cash short ${ksh(-cash)}.` : `Cash over ${ksh(cash)}.`);
  const mpesa = r.mpesa.differenceMinor;
  if (mpesa !== null && mpesa !== 0) parts.push(mpesa < 0 ? `M-Pesa short ${ksh(-mpesa)}.` : `M-Pesa over ${ksh(mpesa)}.`);
  const overnight = r.items.filter((item) => (item.overnight ?? 0) > 0);
  if (overnight.length) parts.push(`Gone overnight, before the morning count: ${overnight.map((item) => `${item.name} ${amount(item.overnight!)} ${item.unit}${item.overnightMinor ? ` (${ksh(item.overnightMinor)})` : ""}`).join(", ")}.`);
  const missing = r.items.filter((item) => (item.unrecorded ?? 0) > 0);
  if (missing.length) parts.push(`Stock gone without a sale: ${missing.map((item) => `${item.name} ${amount(item.unrecorded!)} ${item.unit}${item.unrecordedMinor ? ` (${ksh(item.unrecordedMinor)})` : ""}`).join(", ")}.`);
  const noMorning = r.items.filter((item) => item.opening === null).map((item) => item.name);
  if (noMorning.length) parts.push(`No morning count for ${noMorning.join(", ")}.`);
  const low = r.items.filter((item) => item.low).map((item) => item.name);
  if (low.length) parts.push(`Running low: ${low.join(", ")}.`);
  if (r.sales.voided.count) parts.push(`${r.sales.voided.count} sale${r.sales.voided.count === 1 ? "" : "s"} cancelled (${ksh(r.sales.voided.totalMinor)}).`);
  if (view.closedByName) parts.push(`Closed by ${view.closedByName}.`);
  return { summary: parts.join(" "), anything: r.toExplainMinor > 0 };
}

export function tell(business: Business, event: { what: "closed" | "voided" | "not_closed" | "overnight"; day: string; summary: string; urgent: boolean }) {
  void alertTeam(business, { kind: "shop", ...event }).catch((error) => console.error(`[shop] ${business.id} alert failed:`, error));
}

