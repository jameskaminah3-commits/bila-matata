// src/studio/demo.ts
//
// The home page's demonstration: one conversation, seen from both sides at
// once. On the left, the phone; on the right, the business's side (what
// Zaina does behind the reply, the alert on the owner's phone, and the record
// in the dashboard). Four kinds of business (restaurant and club, hotel and
// stays, salon and clinic, shop and wholesale), each seen two ways: the
// guest's (browsing the menu or catalogue, booking or ordering, questions at
// any hour) and the owner's (a change made from WhatsApp, applied only on
// YES, and the team alert that arrives on WhatsApp for free). Each kind ends
// with a button that opens the same roleplay on the studio's real WhatsApp.
// It plays by itself, can be paused and replayed.
//
// It is a demonstration with example businesses, and says so. Everything
// in it is something Zaina does: she answers from the business's own
// information, quotes its price list, checks its calendar, books, sends
// the checkout, takes leads and hands over to a person. The real Zaina is
// the chat button on the same page.
//
// The page is complete without script: every step is in the HTML. The
// script (DEMO_JS) hides the steps and plays them back in order.

import { STUDIO, whatsappLink } from "./brand.ts";

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string
));

type Tone = "ok" | "warn" | "info";
/** A short list in a message: dishes, rooms, services or stock, each with its price. */
type Card = { items: Array<[string, string]>; foot?: string };
type Step =
  | { pane: "chat"; from: "customer" | "zaina" | "staff"; text: string; who?: string; pay?: string; card?: Card; after?: string }
  | { pane: "chat"; from: "note"; text: string }
  | { pane: "chat"; from: "alert"; title: string; text: string }
  | { pane: "work"; text: string }
  | { pane: "alert"; title: string; text: string }
  | { pane: "status"; text: string; tone: Tone }
  | { pane: "record"; kind: string; title: string; status: string; tone: Tone; lines: Array<[string, string]>; foot?: string };

type IndustryId = "restaurant" | "hotel" | "salon" | "shop";
type Scene = {
  id: string;
  industry: IndustryId;
  /** The guest's side of a conversation, or the owner running the business from WhatsApp. */
  side: "guest" | "owner";
  plan: "Starter" | "Full" | "Starter and Full";
  business: string;
  /** Her role on that business's team. */
  role: string;
  what: string;
  /** Who is writing: the customer, or "You" (the owner). */
  customer: string;
  /** Where the chat happens, as the dashboard shows it. */
  channel: string;
  time: string;
  result: string;
  steps: Step[];
};

/**
 * The four kinds of business, each with a roleplay a visitor can try on the
 * studio's real WhatsApp: the message arrives typed, ending where they add
 * their business's name, and the studio's Zaina plays it out (src/studio/roleplay.ts).
 */
export const DEMO_INDUSTRIES: Array<{ id: IndustryId; tab: string; kind: string; roleplay: string }> = [
  { id: "restaurant", tab: "Restaurant & Club", kind: "restaurant or club", roleplay: "Hi Zaina, I'd like to try the roleplay for my restaurant or club. Be my receptionist: I'll write as a guest asking about the menu and ordering, then as the owner changing a price. My business is called " },
  { id: "hotel", tab: "Hotel & Stays", kind: "hotel or stay", roleplay: "Hi Zaina, I'd like to try the roleplay for my hotel or stay. Be my receptionist: I'll write as a guest asking for a room, then as the owner closing some dates. My business is called " },
  { id: "salon", tab: "Salon & Clinic", kind: "salon or clinic", roleplay: "Hi Zaina, I'd like to try the roleplay for my salon or clinic. Be my receptionist: I'll write as a client booking an appointment, then as the owner adding a service. My business is called " },
  { id: "shop", tab: "Shop & Wholesale", kind: "shop or wholesale business", roleplay: "Hi Zaina, I'd like to try the roleplay for my shop or wholesale business. Be my receptionist: I'll write as a customer ordering with delivery, then as the owner changing a price. My business is called " },
];

/** The free team alert, as each owner scene ends: who got it on WhatsApp, and why it cost nothing. */
const freeAlert = (who: string) => ({ pane: "alert" as const, title: "Team alerts sent", text: `WhatsApp to you and your ${who}, free: both messaged the business number in the last 24 hours. Phone and email too.` });
const renewal = { pane: "work" as const, text: "An hour before a teammate's free 24 hours run out, Zaina reminds them to reply ON" };

const SCENES: Scene[] = [
  {
    id: "restaurant",
    industry: "restaurant",
    side: "guest",
    plan: "Full",
    business: "Tamarind Grill & Lounge",
    role: "Reservations & orders host",
    what: "A late-night guest browses the menu, orders to the table and asks what's on",
    customer: "Kevin",
    channel: "QR menu chat · table 12",
    time: "Saturday, 11:48 pm",
    result: "An order for the bar and kitchen near midnight, with nobody needed to take it.",
    steps: [
      { pane: "status", text: "Zaina is answering", tone: "info" },
      { pane: "chat", from: "customer", text: "Hi, are you still serving? What cocktails do you have?" },
      { pane: "work", text: "Found your hours: kitchen and bar open until 2 am on Saturdays" },
      { pane: "work", text: "Opened your live menu: 8 cocktails in stock tonight" },
      { pane: "chat", from: "zaina", text: "Hi Kevin, yes, we're serving until 2 am. Tonight's cocktails:", card: { items: [["Dawa", "KSh 650"], ["Passion mojito", "KSh 750"], ["Tamarind sour", "KSh 800"]], foot: "The full menu, with photos, is on our page." } },
      { pane: "chat", from: "customer", text: "2 passion mojitos and a nyama choma platter to table 12 please" },
      { pane: "work", text: "Found “Nyama choma platter” on your menu: KSh 2,400" },
      { pane: "work", text: "Placed the order for table 12: KSh 3,900 in total" },
      { pane: "chat", from: "zaina", text: "Done: 2 passion mojitos and a nyama choma platter for table 12, KSh 3,900 in total. The bar and kitchen have it now, and you can pay at the table." },
      { pane: "status", text: "Order placed", tone: "ok" },
      { pane: "alert", title: "A new order to prepare", text: "Table 12 · 2 passion mojitos, 1 nyama choma platter · KSh 3,900" },
      { pane: "chat", from: "customer", text: "Is there live music tonight?" },
      { pane: "work", text: "Found What's on: live band from 10 pm" },
      { pane: "chat", from: "zaina", text: "There is: the live band plays from 10 pm until late. Enjoy your night!" },
      {
        pane: "record", kind: "Order", title: "Table 12 · KSh 3,900", status: "Preparing", tone: "ok",
        lines: [["Items", "2 passion mojitos, 1 nyama choma platter"], ["Table", "12, from the QR menu"], ["Total", "KSh 3,900"], ["Payment", "At the table"]],
        foot: "On your Orders page, with the time it came in.",
      },
    ],
  },
  {
    id: "restaurant-owner",
    industry: "restaurant",
    side: "owner",
    plan: "Starter and Full",
    business: "Tamarind Grill & Lounge",
    role: "your assistant",
    what: "Change a price in one WhatsApp message, then get the next order on WhatsApp, free",
    customer: "You",
    channel: "WhatsApp · Manage from WhatsApp",
    time: "Saturday, 4:10 pm",
    result: "A price changed in one message, and the next order on the team's WhatsApp at no charge.",
    steps: [
      { pane: "status", text: "Zaina is your assistant", tone: "info" },
      { pane: "chat", from: "customer", text: "Change the price of the nyama choma platter to 2,600" },
      { pane: "work", text: "Matched “Nyama choma platter” on your menu: KSh 2,400 now" },
      { pane: "chat", from: "zaina", text: "Here's the change: Nyama choma platter, KSh 2,400 → KSh 2,600. It shows on your menu and in my answers at once. Reply YES to apply, or NO to cancel." },
      { pane: "status", text: "Waiting for your YES", tone: "warn" },
      { pane: "chat", from: "customer", text: "YES" },
      { pane: "work", text: "Applied, and noted who said YES and when" },
      { pane: "chat", from: "zaina", text: "Done: the nyama choma platter is now KSh 2,600, live on your menu." },
      { pane: "status", text: "Applied", tone: "ok" },
      { pane: "chat", from: "note", text: "Later: a guest orders at table 7" },
      { pane: "chat", from: "alert", title: "A new order to prepare", text: "Table 7 · 2 tamarind sours, 1 nyama choma platter · KSh 4,200" },
      freeAlert("floor supervisor"),
      renewal,
      {
        pane: "record", kind: "Change from WhatsApp", title: "Nyama choma platter · price", status: "Applied", tone: "ok",
        lines: [["Was", "KSh 2,400"], ["Now", "KSh 2,600"], ["Asked by", "You, on WhatsApp"], ["Confirmed", "YES at 4:11 pm"]],
        foot: "Every change made from WhatsApp is listed, with who said YES.",
      },
    ],
  },
  {
    id: "hotel",
    industry: "hotel",
    side: "guest",
    plan: "Full",
    business: "Palm Cove Stays",
    role: "Guest experience host",
    what: "A late-night enquiry becomes a confirmed, paid stay",
    customer: "Grace",
    channel: "WhatsApp · in your inbox",
    time: "Friday, 11:20 pm",
    result: "Booked and paid at 11 pm. Your team found it confirmed, with the deposit in, when they woke up.",
    steps: [
      { pane: "status", text: "Zaina is answering", tone: "info" },
      { pane: "chat", from: "customer", text: "Hello, do you have a room for 4 from 12th to 15th December? Two adults and two kids." },
      { pane: "work", text: "Found “Sea-view family room” on your rooms: sleeps 4, KSh 14,000 a night" },
      { pane: "work", text: "Checked 12–15 December against your bookings and your other calendars: free" },
      { pane: "chat", from: "zaina", text: "Hi, welcome to Palm Cove! For four of you, 12–15 December, these are free:", card: { items: [["Sea-view family room · sleeps 4", "KSh 14,000 a night"], ["Two garden doubles", "KSh 9,000 a night each"]] }, after: "The family room suits you best. For 3 nights it is KSh 42,000 in total, breakfast included. Shall I hold it for you?" },
      { pane: "chat", from: "customer", text: "Yes please. Is there parking? And what time is check-in?" },
      { pane: "work", text: "Found in your information: free parking, check-in from 2 pm" },
      { pane: "chat", from: "zaina", text: "There's free parking, and check-in is from 2 pm. May I have your name and a number to hold the room?" },
      { pane: "chat", from: "customer", text: "Grace Wambui, 0700 000 321" },
      { pane: "work", text: "Held the family room for 30 minutes (12–15 December)" },
      { pane: "work", text: "Sent your own payment link for the 30% deposit: KSh 12,600" },
      { pane: "chat", from: "zaina", text: "Thank you, Grace. The room is held for you. Pay the deposit to confirm it:", pay: "Pay KSh 12,600 · M-Pesa or card" },
      { pane: "chat", from: "note", text: "Grace paid KSh 12,600 by M-Pesa" },
      { pane: "status", text: "Booked", tone: "ok" },
      { pane: "alert", title: "New booking confirmed", text: "Grace Wambui · 12–15 Dec · Sea-view family room · KSh 12,600 deposit paid" },
      { pane: "chat", from: "zaina", text: "Payment received: you're confirmed for 12–15 December. We look forward to hosting you, Grace!" },
      {
        pane: "record", kind: "Booking", title: "Sea-view family room · 12–15 Dec", status: "Confirmed", tone: "ok",
        lines: [["Guest", "Grace Wambui · 0700 000 321"], ["Party", "2 adults, 2 children · 3 nights"], ["Total", "KSh 42,000"], ["Deposit", "KSh 12,600 paid by M-Pesa"], ["Balance", "KSh 29,400 on arrival"]],
        foot: "The room is blocked on your calendar. Paid straight to your own account.",
      },
    ],
  },
  {
    id: "hotel-owner",
    industry: "hotel",
    side: "owner",
    plan: "Starter and Full",
    business: "Palm Cove Stays",
    role: "your assistant",
    what: "Close dates in one WhatsApp message, then get the next booking on WhatsApp, free",
    customer: "You",
    channel: "WhatsApp · Manage from WhatsApp",
    time: "Monday, 9:00 am",
    result: "Sold-out dates closed in one message, and the next booking on the team's WhatsApp at no charge.",
    steps: [
      { pane: "status", text: "Zaina is your assistant", tone: "info" },
      { pane: "chat", from: "customer", text: "We're fully booked 24 to 26 December" },
      { pane: "work", text: "Checked 24–26 December: 3 rooms still showed as free" },
      { pane: "chat", from: "zaina", text: "Here's the change: close 24–26 December for every room. Guests asking for those dates will be offered the nearest free dates instead. Reply YES to apply, or NO to cancel." },
      { pane: "status", text: "Waiting for your YES", tone: "warn" },
      { pane: "chat", from: "customer", text: "YES" },
      { pane: "work", text: "Applied, and noted who said YES and when" },
      { pane: "chat", from: "zaina", text: "Done: 24–26 December are closed. I'll offer the 27th onwards to anyone who asks." },
      { pane: "status", text: "Applied", tone: "ok" },
      { pane: "chat", from: "note", text: "That evening: a guest books 27–30 December" },
      { pane: "chat", from: "alert", title: "New booking confirmed", text: "Daniel Mwangi · 27–30 Dec · Courtyard room · KSh 8,100 deposit paid" },
      freeAlert("front desk"),
      renewal,
      {
        pane: "record", kind: "Change from WhatsApp", title: "24–26 December · every room", status: "Closed", tone: "ok",
        lines: [["Before", "3 rooms free"], ["Now", "Fully booked"], ["Asked by", "You, on WhatsApp"], ["Confirmed", "YES at 9:01 am"]],
        foot: "Every change made from WhatsApp is listed, with who said YES.",
      },
    ],
  },
  {
    id: "salon",
    industry: "salon",
    side: "guest",
    plan: "Full",
    business: "Amani Hair Studio",
    role: "Client care host",
    what: "A late-night enquiry becomes a paid booking",
    customer: "Wanjiru",
    channel: "Website chat · in your inbox",
    time: "Saturday, 11:42 pm",
    result: "Booked and paid while the owner slept. Staff time spent: none.",
    steps: [
      { pane: "status", text: "Zaina is answering", tone: "info" },
      { pane: "chat", from: "customer", text: "Hi, do you have a slot for braids this Saturday? What do you charge?" },
      { pane: "work", text: "Opened your services: 3 kinds of braids, with prices and times" },
      { pane: "work", text: "Checked your calendar for Saturday: 10:00 am and 2:30 pm are free" },
      { pane: "chat", from: "zaina", text: "Hi! Saturday has 10:00 am and 2:30 pm free. Our braids:", card: { items: [["Knotless braids · about 4 hours", "KSh 3,500"], ["Box braids · about 5 hours", "KSh 4,000"], ["Cornrows · about 2 hours", "KSh 1,500"]] }, after: "Which style and time suits you?" },
      { pane: "chat", from: "customer", text: "Knotless at 10 am. Do you also do a wash before?" },
      { pane: "work", text: "Found the extra on your price list: Wash & treatment, KSh 500" },
      { pane: "chat", from: "zaina", text: "We do: a wash & treatment is KSh 500, and you can add it on the day. Shall I book 10:00 am for you? I just need your name and number." },
      { pane: "chat", from: "customer", text: "Yes please. Wanjiru, 0700 000 123" },
      { pane: "work", text: "Created the booking and held 10:00 am for 30 minutes" },
      { pane: "work", text: "Sent your own payment link for the KSh 1,000 deposit" },
      { pane: "chat", from: "zaina", text: "Done, Wanjiru. Saturday 10:00 am is held for you. Pay the deposit to confirm it:", pay: "Pay KSh 1,000 · M-Pesa or card" },
      { pane: "chat", from: "note", text: "Wanjiru paid KSh 1,000 by M-Pesa" },
      { pane: "status", text: "Booked", tone: "ok" },
      { pane: "alert", title: "New booking confirmed", text: "Wanjiru · Sat 10:00 am · Knotless braids · KSh 1,000 deposit paid" },
      { pane: "chat", from: "zaina", text: "Payment received. You're confirmed for Saturday at 10:00 am. See you then!" },
      {
        pane: "record", kind: "Booking", title: "Knotless braids · Sat 10:00 am", status: "Confirmed", tone: "ok",
        lines: [["Customer", "Wanjiru · 0700 000 123"], ["Total", "KSh 3,500"], ["Deposit", "KSh 1,000 paid by M-Pesa"], ["Balance", "KSh 2,500 on the day"]],
        foot: "Paid straight to your own account. It's in your bookings and on your calendar.",
      },
    ],
  },
  {
    id: "salon-owner",
    industry: "salon",
    side: "owner",
    plan: "Starter and Full",
    business: "Amani Hair Studio",
    role: "your assistant",
    what: "Add a service in one WhatsApp message, then hear on WhatsApp when a client needs you, free",
    customer: "You",
    channel: "WhatsApp · Manage from WhatsApp",
    time: "Tuesday, 7:45 am",
    result: "A new service bookable in one message, and the team told on WhatsApp the moment a client needed a person.",
    steps: [
      { pane: "status", text: "Zaina is your assistant", tone: "info" },
      { pane: "chat", from: "customer", text: "Add a new service: kids' braids, 1,500" },
      { pane: "work", text: "Checked your services: no kids' braids yet, so this is a new one under Braids" },
      { pane: "chat", from: "zaina", text: "Here's the change: a new service under Braids, Kids' braids, KSh 1,500. Clients can ask for it and book it at once. Reply YES to apply, or NO to cancel." },
      { pane: "status", text: "Waiting for your YES", tone: "warn" },
      { pane: "chat", from: "customer", text: "YES" },
      { pane: "work", text: "Applied, and noted who said YES and when" },
      { pane: "chat", from: "zaina", text: "Done: kids' braids, KSh 1,500, is on your services now." },
      { pane: "status", text: "Applied", tone: "ok" },
      { pane: "chat", from: "note", text: "Later: a client asks something only your team can answer" },
      { pane: "chat", from: "alert", title: "A customer is waiting for you", text: "Achieng asks if you can do braids for a bridal party of 6 on 20 December" },
      freeAlert("senior stylist"),
      renewal,
      {
        pane: "record", kind: "Change from WhatsApp", title: "Kids' braids · new service", status: "Added", tone: "ok",
        lines: [["Price", "KSh 1,500"], ["Section", "Braids"], ["Asked by", "You, on WhatsApp"], ["Confirmed", "YES at 7:46 am"]],
        foot: "Every change made from WhatsApp is listed, with who said YES.",
      },
    ],
  },
  {
    id: "shop",
    industry: "shop",
    side: "guest",
    plan: "Full",
    business: "Pwani Wholesalers",
    role: "Sales host",
    what: "A trader checks stock, orders with delivery and pays by M-Pesa before you open",
    customer: "Brian",
    channel: "WhatsApp · in your inbox",
    time: "Monday, 6:40 am",
    result: "A paid wholesale order before the doors opened, with the stock counted and delivery booked.",
    steps: [
      { pane: "status", text: "Zaina is answering", tone: "info" },
      { pane: "chat", from: "customer", text: "Morning. Do you have Golden Fry cooking oil 20L? I need 5." },
      { pane: "work", text: "Found it in your catalogue: Golden Fry 20L, KSh 4,500, 12 in stock" },
      { pane: "chat", from: "zaina", text: "Good morning! Yes, 12 are in stock. From the same shelf:", card: { items: [["Golden Fry cooking oil 20L", "KSh 4,500"], ["Pishori rice 25kg", "KSh 3,200"], ["Maize flour 2kg, bale of 12", "KSh 2,400"]] }, after: "5 jerricans of Golden Fry come to KSh 22,500. Collection or delivery?" },
      { pane: "chat", from: "customer", text: "Delivery to Kariakor market. Can I pay half now and half on delivery?" },
      { pane: "work", text: "Your delivery areas: Kariakor, KSh 300" },
      { pane: "work", text: "Searched your information: no part-payments listed. Not guessing: the team will confirm." },
      { pane: "work", text: "Placed the order, held 5 jerricans and sent your own payment link" },
      { pane: "chat", from: "zaina", text: "Delivery to Kariakor is KSh 300, so the total is KSh 22,800. Part-payments are agreed by the team, so I'll let them confirm rather than guess. The 5 jerricans are held for you; to confirm now, pay in full:", pay: "Pay KSh 22,800 · M-Pesa or card" },
      { pane: "chat", from: "note", text: "Brian paid KSh 22,800 by M-Pesa" },
      { pane: "status", text: "Paid", tone: "ok" },
      { pane: "alert", title: "An order was paid: prepare it", text: "Brian · 5 × Golden Fry 20L · delivery to Kariakor · KSh 22,800 paid" },
      { pane: "chat", from: "zaina", text: "Payment received, Brian. Your 5 jerricans go out to Kariakor after we open at 7." },
      {
        pane: "record", kind: "Order", title: "Brian · KSh 22,800", status: "Paid", tone: "ok",
        lines: [["Items", "5 × Golden Fry cooking oil 20L"], ["Delivery", "Kariakor · KSh 300"], ["Total", "KSh 22,800 paid by M-Pesa"], ["Stock", "7 left after this order"]],
        foot: "Paid straight to your own account. The stock count went down by itself.",
      },
    ],
  },
  {
    id: "shop-owner",
    industry: "shop",
    side: "owner",
    plan: "Starter and Full",
    business: "Pwani Wholesalers",
    role: "your assistant",
    what: "Change a price and check stock from WhatsApp, then get payments to check on WhatsApp, free",
    customer: "You",
    channel: "WhatsApp · Manage from WhatsApp",
    time: "Monday, 8:15 am",
    result: "A price changed and stock checked without opening a laptop, and the next payment on the team's WhatsApp at no charge.",
    steps: [
      { pane: "status", text: "Zaina is your assistant", tone: "info" },
      { pane: "chat", from: "customer", text: "Golden Fry 20L is now 4,700. How many are left?" },
      { pane: "work", text: "Matched “Golden Fry cooking oil 20L” in your catalogue: KSh 4,500, 7 in stock" },
      { pane: "chat", from: "zaina", text: "7 are left after this morning's orders. Here's the change: Golden Fry cooking oil 20L, KSh 4,500 → KSh 4,700. Reply YES to apply, or NO to cancel." },
      { pane: "status", text: "Waiting for your YES", tone: "warn" },
      { pane: "chat", from: "customer", text: "YES" },
      { pane: "work", text: "Applied, and noted who said YES and when" },
      { pane: "chat", from: "zaina", text: "Done: Golden Fry 20L is now KSh 4,700 in your catalogue and in my answers." },
      { pane: "status", text: "Applied", tone: "ok" },
      { pane: "chat", from: "note", text: "Later: a customer pays with an M-Pesa code" },
      { pane: "chat", from: "alert", title: "An M-Pesa code to check for an order", text: "Order PW-1042 · code QK7X3B2L9M · KSh 9,400" },
      freeAlert("shop manager"),
      renewal,
      {
        pane: "record", kind: "Change from WhatsApp", title: "Golden Fry cooking oil 20L · price", status: "Applied", tone: "ok",
        lines: [["Was", "KSh 4,500"], ["Now", "KSh 4,700"], ["Asked by", "You, on WhatsApp"], ["Confirmed", "YES at 8:16 am"]],
        foot: "Every change made from WhatsApp is listed, with who said YES.",
      },
    ],
  },
];

const BELL = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.500 7 2.500 7h-17S6 15 6 9ZM10 20a2 2 0 0 0 4 0"/></svg>`;
const TICK = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.500" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>`;

/** How long a step stays before the next, by what there is to read (milliseconds). */
const waitFor = (step: Step): number => {
  if (step.pane === "work") return 1100;
  if (step.pane === "status") return 350;
  if (step.pane === "alert") return 1700;
  if (step.pane === "record") return 2600;
  if (step.pane === "chat" && step.from === "alert") return 2400;
  const extra = step.pane === "chat" && "card" in step && step.card ? 900 + ("after" in step && step.after ? step.after.length * 18 : 0) : 0;
  return Math.min(4600, 1100 + step.text.length * 22 + extra);
};

function renderCard(card: Card): string {
  return `<span class="demo-card">${card.items.map(([name, price]) => `<span><b>${esc(name)}</b><i>${esc(price)}</i></span>`).join("")}${card.foot ? `<small>${esc(card.foot)}</small>` : ""}</span>`;
}

function renderScene(scene: Scene, first: boolean): string {
  const owner = scene.side === "owner";
  const industry = DEMO_INDUSTRIES.find((entry) => entry.id === scene.industry)!;
  const chat: string[] = [];
  const work: string[] = [];
  const alerts: string[] = [];
  const records: string[] = [];
  const statuses: Array<{ at: number; step: Extract<Step, { pane: "status" }> }> = [];
  scene.steps.forEach((step, at) => {
    const mark = `data-at="${at}" data-wait="${waitFor(step)}"`;
    if (step.pane === "chat" && step.from === "note") {
      chat.push(`<p class="demo-note" ${mark}>${TICK}${esc(step.text)}</p>`);
    } else if (step.pane === "chat" && step.from === "alert") {
      chat.push(`<p class="bubble wa-alert" ${mark} data-typing=""><small class="demo-who">${BELL}Team alert on WhatsApp · free</small><strong>${esc(step.title)}</strong> · ${esc(scene.business)}<br>${esc(step.text)}<span class="demo-link">Open it in your dashboard</span></p>`);
    } else if (step.pane === "chat") {
      const who = step.from === "staff" ? `<small class="demo-who">${esc(step.who ?? "The team")}</small>` : "";
      const card = "card" in step && step.card ? renderCard(step.card) : "";
      const after = "after" in step && step.after ? `<span class="demo-after">${esc(step.after)}</span>` : "";
      const pay = "pay" in step && step.pay ? `<span class="demo-pay">${esc(step.pay)}</span>` : "";
      chat.push(`<p class="bubble ${step.from === "customer" ? "them" : step.from === "staff" ? "staff" : "zaina"}" ${mark} data-typing="${step.from === "customer" ? "" : step.from}">${who}${esc(step.text)}${card}${after}${pay}</p>`);
    } else if (step.pane === "work") {
      work.push(`<li ${mark}>${TICK}<span>${esc(step.text)}</span></li>`);
    } else if (step.pane === "alert") {
      alerts.push(`<div class="demo-alert" ${mark} role="status"><span class="demo-bell">${BELL}</span><div><strong>${esc(step.title)}</strong><span>${esc(step.text)}</span></div></div>`);
    } else if (step.pane === "status") {
      statuses.push({ at, step });
    } else {
      records.push(`<div class="demo-record" ${mark}>
            <div class="demo-record-head"><span class="demo-kind">${esc(step.kind)}</span><span class="demo-chip ${step.tone}">${esc(step.status)}</span></div>
            <strong>${esc(step.title)}</strong>
            <dl>${step.lines.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>
            ${step.foot ? `<p>${esc(step.foot)}</p>` : ""}
          </div>`);
    }
  });
  // Without script the conversation's last status shows; the script shows each in its turn.
  const chips = statuses.map(({ at, step }, index) => {
    const until = statuses[index + 1]?.at;
    return `<span class="demo-chip ${step.tone}" data-at="${at}" data-wait="${waitFor(step)}"${until !== undefined ? ` data-until="${until}" hidden` : ""}>${esc(step.text)}</span>`;
  }).join("");
  const head = owner
    ? `<strong>${esc(scene.business)} on WhatsApp</strong><span>Zaina, ${esc(scene.role)} · ${esc(scene.time)}</span>`
    : `<strong>Zaina · ${esc(scene.role)}</strong><span>${esc(scene.business)} · ${esc(scene.time)}</span>`;
  return `<div class="demo-scene" id="demo-${scene.id}" data-scene="${scene.id}" data-industry="${scene.industry}" data-side="${scene.side}" data-steps="${scene.steps.length}" role="tabpanel" aria-labelledby="demo-tab-${scene.industry}"${first ? "" : " data-later"}>
      <p class="demo-what"><span class="demo-plan">${esc(scene.plan)} plan${scene.plan === "Starter and Full" ? "s" : ""}</span><span class="demo-side">${owner ? "Owner control & alerts" : "Guest experience"}</span>${esc(scene.what)}</p>
      <div class="demo-stage">
        <figure class="demo-phone" aria-label="${owner ? "What the owner sees on WhatsApp" : "What the customer sees"}">
          <figcaption>${owner ? "What you see on WhatsApp" : "What your customer sees"}</figcaption>
          <div class="demo-screen">
            <div class="chat-head"><span class="chat-face" aria-hidden="true"><img src="/site/zaina.svg" alt="" width="40" height="40" loading="lazy"></span><div>${head}</div></div>
            <div class="demo-chat" data-scroll>
              ${chat.join("\n              ")}
            </div>
            <div class="demo-input" aria-hidden="true"><span>Type a message…</span></div>
          </div>
        </figure>
        <figure class="demo-desk" aria-label="What the business sees">
          <figcaption>${owner ? "What you see behind it" : "What you see"}</figcaption>
          <div class="demo-panel" data-scroll>
            <div class="demo-row">
              <span class="chat-dot" aria-hidden="true">${esc(scene.customer[0])}</span>
              <div><strong>${esc(scene.customer)}</strong><span>${esc(scene.channel)}</span></div>
              <span class="demo-status">${chips}</span>
            </div>
            <div class="demo-block">
              <h4>What Zaina is doing</h4>
              <ul class="demo-work">
                ${work.join("\n                ")}
              </ul>
            </div>
            <div class="demo-block">
              <h4>On your phone</h4>
              ${alerts.join("\n              ")}
            </div>
            <div class="demo-block">
              <h4>In your dashboard</h4>
              ${records.join("\n              ")}
            </div>
            <p class="demo-result" data-at="${scene.steps.length - 1}" data-wait="0">${esc(scene.result)}</p>
          </div>
        </figure>
      </div>
      <div class="demo-try">
        <p><strong>Your turn.</strong> On our real WhatsApp, ${esc(STUDIO.whatsappDisplay)}, Zaina becomes your ${esc(industry.kind)}'s receptionist: you write as a customer, then as the owner.</p>
        <a class="btn btn-primary" href="${esc(whatsappLink(industry.roleplay))}" target="_blank" rel="noopener">Try this roleplay on your real WhatsApp</a>
      </div>
    </div>`;
}

/** The demonstration section of the home page: four kinds of business, each seen by its guests and by its owner. */
export function renderDemo(): string {
  return `<section class="demo band alt" id="demo" aria-labelledby="demo-title">
  <div class="wrap">
    <div class="section-head">
      <p class="eyebrow">See it work</p>
      <h2 id="demo-title">One conversation, both sides</h2>
      <p>Pick a business like yours. Watch what your guests see, then how you run it from WhatsApp: a price changed with one YES, and alerts to your team for free. Then try it yourself on our real WhatsApp.</p>
    </div>
    <div class="demo-bar">
      <div class="demo-tabs" role="tablist" aria-label="Kind of business">
        ${DEMO_INDUSTRIES.map((industry, index) => `<button type="button" role="tab" id="demo-tab-${industry.id}" aria-controls="demo-${industry.id}" aria-selected="${index === 0 ? "true" : "false"}" data-demo-tab="${industry.id}">${esc(industry.tab)}</button>`).join("\n        ")}
      </div>
      <div class="demo-controls" data-demo-controls hidden>
        <button type="button" data-demo-play aria-label="Pause">Pause</button>
        <button type="button" data-demo-replay>Replay</button>
      </div>
    </div>
    <div class="demo-modes" role="group" aria-label="Which side to watch" data-demo-modes hidden>
      <button type="button" data-demo-mode="guest" aria-pressed="true">Guest experience</button>
      <button type="button" data-demo-mode="owner" aria-pressed="false">Owner control &amp; alerts</button>
    </div>
    <div class="demo-progress" aria-hidden="true"><span data-demo-progress></span></div>
    ${SCENES.map((scene, index) => renderScene(scene, index === 0)).join("\n    ")}
    <p class="fine demo-fine">A demonstration with example businesses: the names, prices and times are examples. Want the real thing? <a href="#zaina" data-open-zaina>Chat with our own Zaina now</a>, message her on WhatsApp at <a href="${esc(whatsappLink("Hi Zaina, I'd like to see how you'd work for my business."))}" target="_blank" rel="noopener">${esc(STUDIO.whatsappDisplay)}</a>, or <a href="/start?service=zaina_full">get her for your business</a>.</p>
  </div>
</section>`;
}

export const DEMO_SCENES = SCENES.map((scene) => ({ id: scene.id, industry: scene.industry, side: scene.side, plan: scene.plan, steps: scene.steps.length }));

export const DEMO_CSS = String.raw`
/* ── The two-sided demonstration ──────────────────────────────────── */
.demo-bar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-top: 30px; }
.demo-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
@media (max-width: 760px) { .demo-tabs { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin-inline: -4px; padding: 2px 4px; max-width: 100%; } .demo-tabs::-webkit-scrollbar { display: none; } .demo-tabs button { flex: none; } .demo-bar { gap: 8px; } }
.chat-face { width: 40px; height: 40px; border-radius: 50%; overflow: hidden; flex: none; border: 2px solid var(--accent-soft); }
.chat-face img { width: 100%; height: 100%; display: block; }
.demo-tabs button, .demo-controls button { min-height: 42px; padding: 0 16px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); font: inherit; font-size: 0.93rem; font-weight: 600; cursor: pointer; }
.demo-tabs button[aria-selected="true"] { background: var(--ink); color: var(--bg); border-color: var(--ink); }
.demo-controls { display: flex; gap: 8px; }
.demo-controls button { background: transparent; color: var(--muted); }
.demo-progress { margin-top: 14px; height: 3px; border-radius: 3px; background: var(--line); overflow: hidden; }
.demo-progress span { display: block; height: 100%; width: 100%; background: var(--brand); transform-origin: left center; transform: scaleX(1); transition: transform 0.4s ease; }
.demo-scene { margin-top: 18px; }
.demo-scene + .demo-scene { margin-top: 44px; }
.demo-what { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-weight: 650; font-size: 1.05rem; }
.demo-plan { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; padding: 4px 10px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); }
/* The stage: dark slate, so the product itself is what lights up. The customer's phone stays bright; the owner's side is a dark dashboard. */
.demo-stage { display: grid; grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr); gap: clamp(16px, 3vw, 32px); margin-top: 16px; align-items: stretch; background: var(--stage); border: 1px solid var(--stage-line); border-radius: 28px; padding: clamp(14px, 3vw, 32px); box-shadow: 0 30px 60px -36px rgba(15, 23, 42, 0.55); }
@media (max-width: 860px) { .demo-stage { grid-template-columns: minmax(0, 1fr); } }
.demo-stage figure { margin: 0; min-width: 0; display: flex; flex-direction: column; }
.demo-stage figcaption { font-size: 0.78rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--stage-muted); margin-bottom: 10px; }
.demo-screen, .demo-panel { background: var(--surface); border: 1px solid var(--line); border-radius: 22px; min-width: 0; }
.demo-panel {
  --surface: rgba(255, 255, 255, 0.035); --surface-2: rgba(255, 255, 255, 0.06); --line: var(--stage-line);
  --ink: #f1f5f9; --body: var(--stage-ink); --muted: var(--stage-muted);
  --accent: var(--mint); --accent-soft: rgba(16, 185, 129, 0.14);
  --ok: var(--mint); --ok-soft: rgba(16, 185, 129, 0.14); --warm: #fbbf24; --warm-soft: rgba(217, 119, 6, 0.18);
  background: var(--stage-card); color: var(--body);
}
.demo-screen { display: flex; flex-direction: column; overflow: hidden; flex: 1; }
.demo-chat { display: flex; flex-direction: column; gap: 10px; padding: 16px; height: 430px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.demo-chat .bubble { max-width: 88%; }
.demo-chat .bubble.zaina { background: var(--surface-2); }
.demo-chat .bubble.staff { align-self: flex-start; background: var(--warm-soft); border-bottom-left-radius: 5px; }
.demo-who { display: block; font-size: 0.74rem; font-weight: 700; color: var(--warm); margin: 0 0 3px; opacity: 1; }
.demo-pay { display: block; margin-top: 8px; padding: 9px 12px; border-radius: 10px; background: var(--accent); color: var(--accent-ink); font-weight: 700; font-size: 0.88rem; text-align: center; }
.demo-note { align-self: center; display: inline-flex; align-items: center; gap: 6px; font-size: 0.8rem; font-weight: 600; color: var(--ok); background: var(--ok-soft); padding: 5px 12px; border-radius: 999px; }
.demo-note svg, .demo-work svg { width: 14px; height: 14px; flex: none; }
.demo-input { margin: 0 12px 12px; padding: 11px 14px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); font-size: 0.88rem; }
.demo-typing { align-self: flex-start; display: inline-flex; gap: 4px; padding: 12px 14px; border-radius: 16px; background: var(--surface-2); }
.demo-typing.staff { background: var(--warm-soft); }
.demo-typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); animation: demo-dot 1s infinite ease-in-out; }
.demo-typing i:nth-child(2) { animation-delay: 0.15s; }
.demo-typing i:nth-child(3) { animation-delay: 0.3s; }
@keyframes demo-dot { 0%, 60%, 100% { opacity: 0.3; transform: translateY(0); } 30% { opacity: 1; transform: translateY(-3px); } }
.demo-panel { padding: 16px; display: flex; flex-direction: column; gap: 16px; height: 520px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; flex: 1; }
@media (max-width: 860px) { .demo-panel { height: auto; max-height: 560px; } .demo-chat { height: 380px; } }
.demo-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 14px; background: var(--surface); border: 1px solid var(--line); }
.demo-row > div { flex: 1; min-width: 0; }
.demo-row strong { display: block; font-size: 0.95rem; line-height: 1.2; }
.demo-row > div span { font-size: 0.78rem; color: var(--muted); }
.demo-chip { display: inline-flex; align-items: center; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.04em; padding: 4px 10px; border-radius: 999px; white-space: nowrap; }
.demo-chip.ok { background: var(--ok-soft); color: var(--ok); }
.demo-chip.warn { background: var(--warm-soft); color: var(--warm); }
.demo-chip.info { background: rgba(2, 132, 199, 0.2); color: #7dd3fc; }
.demo-block h4 { margin: 0 0 8px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
.demo-work { margin: 0; padding: 0; list-style: none; display: grid; gap: 7px; }
.demo-work li { display: flex; gap: 8px; align-items: flex-start; font-size: 0.88rem; color: var(--ink); }
.demo-work svg { margin-top: 4px; color: var(--accent); }
.demo-alert { display: flex; gap: 10px; align-items: flex-start; padding: 11px 13px; border-radius: 14px; background: rgba(5, 150, 105, 0.16); border: 1px solid rgba(16, 185, 129, 0.32); color: var(--ink); }
.demo-alert + .demo-alert { margin-top: 8px; }
.demo-bell { width: 30px; height: 30px; border-radius: 9px; background: rgba(16, 185, 129, 0.22); color: var(--mint); display: grid; place-items: center; flex: none; }
.demo-bell svg { width: 16px; height: 16px; }
.demo-alert strong { display: block; font-size: 0.86rem; }
.demo-alert div span { font-size: 0.82rem; opacity: 0.82; }
.demo-record { padding: 13px 14px; border-radius: 14px; background: var(--surface); border: 1px solid var(--line); }
.demo-record-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.demo-kind { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
.demo-record > strong { font-size: 0.98rem; }
.demo-record dl { margin: 8px 0 0; display: grid; gap: 4px; }
.demo-record dl div { display: flex; gap: 10px; font-size: 0.85rem; }
.demo-record dt { color: var(--muted); flex: none; width: 5.500em; }
.demo-record dd { margin: 0; min-width: 0; }
.demo-record p { margin-top: 8px; font-size: 0.82rem; color: var(--muted); }
.demo-result { font-size: 0.9rem; font-weight: 650; color: var(--accent); padding-top: 12px; border-top: 1px dashed var(--line); margin-top: auto; }
.demo-fine { margin-top: 22px; }
.demo-modes { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.demo-modes button { min-height: 38px; padding: 0 14px; border-radius: 999px; border: 1px dashed var(--line); background: transparent; color: var(--muted); font: inherit; font-size: 0.88rem; font-weight: 650; cursor: pointer; }
.demo-modes button[aria-pressed="true"] { border-style: solid; border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
.demo-side { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); }
.demo-card { display: grid; gap: 5px; margin: 8px 0 2px; padding: 9px 11px; border-radius: 12px; background: var(--surface); border: 1px solid var(--line); }
.demo-card span { display: flex; justify-content: space-between; gap: 12px; font-size: 0.84rem; }
.demo-card b { font-weight: 600; min-width: 0; }
.demo-card i { font-style: normal; font-weight: 650; white-space: nowrap; color: var(--accent); }
.demo-card small { font-size: 0.76rem; color: var(--muted); }
.demo-after { display: block; margin-top: 8px; }
.demo-chat .bubble.wa-alert { align-self: flex-start; background: var(--ok-soft); border: 1px solid var(--ok); border-bottom-left-radius: 5px; }
.bubble.wa-alert .demo-who { display: flex; align-items: center; gap: 5px; color: var(--ok); }
.bubble.wa-alert .demo-who svg { width: 13px; height: 13px; }
.demo-link { display: block; margin-top: 6px; font-size: 0.8rem; font-weight: 650; color: var(--ok); text-decoration: underline; }
.demo-try { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 20px; margin-top: 16px; padding: 16px 18px; border-radius: 18px; border: 1px solid var(--line); background: var(--bg); }
.demo-try p { margin: 0; max-width: 62ch; min-width: 0; font-size: 0.95rem; }
@media (max-width: 560px) { .demo-try .btn { width: 100%; justify-content: center; } }
.demo [data-at].demo-in { animation: demo-in 0.32s ease both; }
@keyframes demo-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .demo [data-at].demo-in, .demo-typing i { animation: none; }
  .demo-progress span { transition: none; }
}
`;

export const DEMO_JS = String.raw`
(function () {
  var root = document.getElementById("demo");
  if (!root) return;
  var scenes = Array.prototype.slice.call(root.querySelectorAll(".demo-scene"));
  var tabs = Array.prototype.slice.call(root.querySelectorAll("[data-demo-tab]"));
  var modes = Array.prototype.slice.call(root.querySelectorAll("[data-demo-mode]"));
  var modeBar = root.querySelector("[data-demo-modes]");
  var side = "guest";
  var controls = root.querySelector("[data-demo-controls]");
  var playButton = root.querySelector("[data-demo-play]");
  var replayButton = root.querySelector("[data-demo-replay]");
  var progress = root.querySelector("[data-demo-progress]");
  if (!scenes.length || !controls) return;
  var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var active = scenes[0];
  var at = -1;          // the last step shown
  var playing = false;
  var visible = false;
  var timer = null;
  var typing = null;

  function steps(scene) { return Array.prototype.slice.call(scene.querySelectorAll("[data-at]")); }
  function total(scene) { return Number(scene.getAttribute("data-steps")) || 0; }
  function clearTyping() { if (typing && typing.parentNode) typing.parentNode.removeChild(typing); typing = null; }

  // Shows everything up to a step (and each status only until the next one replaces it).
  function show(scene, upTo, animate) {
    steps(scene).forEach(function (el) {
      var n = Number(el.getAttribute("data-at"));
      var until = el.getAttribute("data-until");
      var on = n <= upTo && (until === null || upTo < Number(until));
      if (on && el.hidden && animate && n === upTo) el.classList.add("demo-in"); else if (!on) el.classList.remove("demo-in");
      el.hidden = !on;
    });
    Array.prototype.forEach.call(scene.querySelectorAll("[data-scroll]"), function (box) { box.scrollTop = box.scrollHeight; });
    if (progress) progress.style.transform = "scaleX(" + (total(scene) ? Math.max(0, upTo + 1) / total(scene) : 1) + ")";
  }

  function setPlaying(on) {
    playing = on;
    playButton.textContent = on ? "Pause" : (at >= total(active) - 1 ? "Play again" : "Play");
    playButton.setAttribute("aria-label", playButton.textContent);
    if (!on) { clearTimeout(timer); timer = null; clearTyping(); }
  }

  function next() {
    timer = null;
    if (!playing || !visible) return;
    if (at >= total(active) - 1) { setPlaying(false); return; }
    var upcoming = active.querySelector('[data-at="' + (at + 1) + '"]');
    var who = upcoming ? upcoming.getAttribute("data-typing") : null;
    var reveal = function () {
      clearTyping();
      at += 1;
      show(active, at, true);
      var wait = upcoming ? Number(upcoming.getAttribute("data-wait")) || 900 : 900;
      timer = setTimeout(next, wait);
    };
    // Zaina and the team "type" before their message appears.
    if (who && !calm) {
      var chat = active.querySelector(".demo-chat");
      typing = document.createElement("span");
      typing.className = "demo-typing" + (who === "staff" ? " staff" : "");
      typing.setAttribute("aria-hidden", "true");
      typing.appendChild(document.createElement("i")); typing.appendChild(document.createElement("i")); typing.appendChild(document.createElement("i"));
      chat.appendChild(typing);
      chat.scrollTop = chat.scrollHeight;
      timer = setTimeout(reveal, 850);
    } else reveal();
  }

  function start(scene, fromStart) {
    clearTimeout(timer); timer = null; clearTyping();
    active = scene;
    scenes.forEach(function (other) { other.hidden = other !== scene; });
    side = scene.getAttribute("data-side") || "guest";
    tabs.forEach(function (tab) { tab.setAttribute("aria-selected", tab.getAttribute("data-demo-tab") === scene.getAttribute("data-industry") ? "true" : "false"); });
    modes.forEach(function (button) { button.setAttribute("aria-pressed", button.getAttribute("data-demo-mode") === side ? "true" : "false"); });
    if (fromStart) at = -1;
    show(scene, at, false);
    // With reduced motion nothing plays by itself: the whole conversation is shown, and Play steps through it.
    if (calm && fromStart && !playing) { at = total(scene) - 1; show(scene, at, false); setPlaying(false); return; }
    setPlaying(true);
    if (visible) timer = setTimeout(next, 500);
  }

  // A kind of business and a side (the guest's, or the owner's) name one scene.
  function sceneFor(industry, which) {
    return root.querySelector('.demo-scene[data-industry="' + industry + '"][data-side="' + which + '"]');
  }
  tabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      var scene = sceneFor(tab.getAttribute("data-demo-tab"), side);
      if (!scene) return;
      playing = !calm;
      start(scene, true);
    });
  });
  modes.forEach(function (button) {
    button.addEventListener("click", function () {
      var scene = sceneFor(active.getAttribute("data-industry"), button.getAttribute("data-demo-mode"));
      if (!scene) return;
      playing = !calm;
      start(scene, true);
    });
  });
  playButton.addEventListener("click", function () {
    if (playing) { setPlaying(false); return; }
    if (at >= total(active) - 1) at = -1;
    playing = true;
    show(active, at, false);
    setPlaying(true);
    timer = setTimeout(next, 300);
  });
  replayButton.addEventListener("click", function () { playing = true; start(active, true); });

  controls.hidden = false;
  if (modeBar) modeBar.hidden = false;
  start(active, true);
  // It plays while it is on screen, and waits while it isn't.
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible && playing && !timer) timer = setTimeout(next, 400);
      if (!visible) { clearTimeout(timer); timer = null; clearTyping(); }
    }, { threshold: 0.25 }).observe(root);
  } else { visible = true; if (playing) timer = setTimeout(next, 400); }
})();
`;
