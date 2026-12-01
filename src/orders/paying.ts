// src/orders/paying.ts
//
// How a customer pays the business for an order paid on delivery, on
// collection or at the table: its own M-Pesa till or Paybill, as it shows
// them on its menu and printed cards (Settings → QR code & link), else the
// M-Pesa details it takes payments with (Bookings → Payments). The money
// goes straight to the business; this service never handles it.

import { getBookingSettings, paymentOptionsOf } from "../booking/settings.ts";
import { getBusinessSettings } from "../businesses/settings.ts";

/** "M-Pesa Buy Goods till 5123456 (shows as Tapas Gold)", or null when the business hasn't set any. */
export async function payDetails(businessId: string): Promise<string | null> {
  const venue = (await getBusinessSettings(businessId))?.venuePayment ?? null;
  const shows = venue?.name ? ` (shows as ${venue.name})` : "";
  if (venue?.till) return `M-Pesa Buy Goods till ${venue.till}${shows}`;
  if (venue?.paybill) return `M-Pesa Paybill ${venue.paybill}${venue.account ? `, account ${venue.account}` : ""}${shows}`;
  const manual = paymentOptionsOf(await getBookingSettings(businessId)).mpesaManual;
  if (!manual) return null;
  return manual.type === "till" ? `M-Pesa Buy Goods till ${manual.number}` : `M-Pesa Paybill ${manual.number}${manual.account ? `, account ${manual.account}` : ""}`;
}
