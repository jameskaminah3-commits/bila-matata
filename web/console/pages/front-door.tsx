// web/console/pages/front-door.tsx
//
// Settings → QR code & link: the business's own page on this service, for a
// business with no website (and a handy link for one that has): its address,
// the QR code that opens it, three things to print (a poster, table cards,
// stickers), posters for stays nearby (each with its own code, so the business
// sees which stays bring guests and orders), and how many people came through
// it and started a chat.
//
// What is printed is drawn here and shown only to the printer: the page's
// own print styles hide the dashboard and show the sheet.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, businessPath } from "../api.ts";
import { atLeast, type Role } from "../types.ts";
import { Button, ErrorLine, Field, Message, Toggle, useAction, useLoad } from "../ui.tsx";

/** The most numbered cards or stickers in one print run (Table 1 to 200); a bigger venue prints a second run from the next number. */
const MAX_NUMBERED = 200;
/** The most stays' posters in one print run: one page each. */
const MAX_STAYS = 50;
/** The most numbered stay posters in one run (Poster 1 to 200), for stays not chosen yet. */
const MAX_STAY_POSTERS = 200;
/** A poster printed before anyone knew which stay it would go to. */
const isNumberedPoster = (stay: string) => /^Poster \d{1,4}$/.test(stay);
/** A stay poster's words, each optional: the line above the headline, the headline, the line under it, up to three points, the call under the code. */
export type StayWords = { eyebrow?: string; headline?: string; subhead?: string; points?: string[]; call?: string; marker?: Marker };
/** How a numbered poster is marked for the team: No. 017, No. XVII, or the business's initials (TG-017). Never a place. */
type Marker = "number" | "roman" | "initials";

const roman = (value: number) => {
  let rest = value;
  let out = "";
  for (const [size, letters] of [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]] as const) {
    while (rest >= size) { out += letters; rest -= size; }
  }
  return out;
};

/** A numbered poster's mark, as printed at its foot: "No. 017", "No. XVII" (up to 3999), or "TG-017". */
export function posterMark(number: number, marker: Marker | undefined, name: string): string {
  const padded = String(number).padStart(3, "0");
  if (marker === "roman" && number <= 3999) return `No. ${roman(number)}`;
  if (marker === "initials") return `${lettersOf(name)}-${padded}`;
  return `No. ${padded}`;
}

/** A poster's number from what the team types: 17, 017, No. 17, XVII or TG-017. */
export function posterNumber(text: string): number | null {
  const clean = text.trim().replace(/^no\.?\s*/i, "");
  const digits = /(\d{1,4})\s*$/.exec(clean);
  if (digits) return Number(digits[1]) || null;
  if (!/^[ivxlcdm]+$/i.test(clean)) return null;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  const letters = clean.toUpperCase();
  let total = 0;
  for (let at = 0; at < letters.length; at++) {
    const value = values[letters[at]];
    total += at + 1 < letters.length && values[letters[at + 1]] > value ? -value : value;
  }
  // Only a well-formed numeral counts (IIII or VX don't).
  return total >= 1 && total <= 3999 && roman(total) === letters ? total : null;
}
/** One stay's poster: its code, and what it says. A numbered poster has no stay name yet, only its number. */
type StayPoster = { stay: string; svg: string; label: string | null; number: number | null };
/** A table's or a stay's name in a code: short and plain (the service checks it the same way). */
const PLAIN_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} #.\-\/']{0,29}$/u;

type Destination = "page" | "website" | "whatsapp";
export type Door = {
  url: string;
  scan_url: string;
  card_url: string;
  qr_svg: string;
  qr_classic_svg: string;
  card_qr_svg: string;
  destination: {
    chosen: Destination;
    effective: Destination;
    website: { url: string | null; problem?: string };
    whatsapp: { number: string | null; problem?: string };
  };
  card: CardDetails | null;
  pay: { till: string | null; paybill: string | null; account: string | null; name: string | null } | null;
  /** What the printed codes look like and say: the page's lettering, its light or dark, the business's kind, and whether it chats. */
  print?: { font_family: string; font_weight: number; font_url: string; menu_style: string; kind: string; chat: boolean };
  contact: { phone: string | null; email: string | null; website: string | null };
  open: boolean;
  live: boolean;
  name: string;
  tagline: string | null;
  assistant: string;
  role: string;
  color: string;
  on_color: string;
  logo_url: string | null;
  cover_url?: string | null;
  /** What guests who scan a stay's poster are offered, in the business's words. */
  stay_perk?: string | null;
  /** The words on its stay posters, in its own voice; missing ones take the defaults. */
  stay_poster?: StayWords | null;
  /** Whether the business has delivery areas set, so a stay's guest can order to their door. */
  delivers?: boolean;
  /** Each stay's scans, chats and orders over the last 30 days, best first. */
  stays?: Array<{ stay: string; place: string | null; scans: number; chats: number; orders: number }>;
  browse: string | null;
  stats: { days: number; qr: { visits: number; chats: number }; link: { visits: number; chats: number }; card: { visits: number; chats: number } };
};
export type CardDetails = { design: "signature" | "minimal" | "bold"; personName: string | null; personTitle: string | null; phone: string | null; email: string | null; website: string | null; address: string | null };
type Sheet = "poster" | "cards" | "stickers" | "stays" | "menu";
/** The business's menu as it stands, for the downloaded menu (GET front-door/menu). */
type MenuItem = { name: string; description: string | null; price: string | null; section: string | null; variants: Array<{ label: string; price: string | null }> };
type Menu = { title: string | null; sections: string[]; items: MenuItem[] };
/** The printed look: ivory for a daytime café, a dark lounge card for a dark menu. */
type Look = "ivory" | "lounge";

export const svgUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export function download(name: string, blob: Blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

/** The QR code as a PNG big enough to print well. */
export async function qrPng(svg: string, pixels = 2400): Promise<Blob> {
  const image = new Image();
  image.src = svgUri(svg);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = pixels;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0, pixels, pixels);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no picture"))), "image/png"));
}

export function FrontDoor(props: { businessId: string; role: Role }) {
  const loaded = useLoad(() => api<Door>("GET", businessPath(props.businessId, "/front-door")), [props.businessId]);
  const [door, setDoor] = useState<Door | null>(null);
  const [copied, setCopied] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  // The menu to download: fetched when asked for, laid out in pages, printed (or saved as a PDF).
  const [menuSheet, setMenuSheet] = useState<Menu | null>(null);
  // The print shop's file: each page on a larger sheet, 3 mm of bleed and crop marks around the A4 trim.
  const [menuShop, setMenuShop] = useState(false);
  const menuAction = useAction();
  // Numbered table cards: each with its own code, which tells Zaina where the customer is ("Table 5").
  const [numbering, setNumbering] = useState({ label: "Table", start: 1, count: 10 });
  const [numbered, setNumbered] = useState<Array<{ spot: string; svg: string }> | null>(null);
  const [look, setLook] = useState<Look | null>(null);
  const numberedAction = useAction();
  // Posters for stays nearby: one page each, each with its own code (?stay=Nyali+Sunset).
  const [stayNames, setStayNames] = useState("");
  // Named stays, or numbered posters ("Poster 1" to "Poster 200") for stays not chosen yet, placed and named later.
  const [stayMode, setStayMode] = useState<"named" | "numbered">("numbered");
  const [stayRun, setStayRun] = useState({ start: 1, count: 20 });
  const [perk, setPerk] = useState<string | null>(null);
  const [stayPosters, setStayPosters] = useState<StayPoster[] | null>(null);
  const stayAction = useAction();
  const [placing, setPlacing] = useState({ number: "", place: "" });
  // The poster's words as being edited (null: as saved), shown live in the preview.
  const [words, setWords] = useState<StayWords | null>(null);
  const wordsAction = useAction();
  const [fontsReady, setFontsReady] = useState(0);
  const placeAction = useAction();
  const [classic, setClassic] = useState(false);
  const action = useAction();
  const route = useAction();
  const canEdit = atLeast(props.role, "manager");
  useEffect(() => setDoor(loaded.data), [loaded.data]);
  // The preview uses the venue's own lettering, as the print does; it's refitted whenever it changes.
  useEffect(() => {
    if (door?.print) void loadPrintFont(door.print).then(() => setFontsReady((count) => count + 1));
  }, [door?.print?.font_url]);
  useEffect(() => fitPoster(".stay-preview .print-root"));
  // Print once the sheet is on the page, then put the dashboard back.
  useEffect(() => {
    if (!sheet) return;
    // A downloaded menu is named for the venue ("Tapas Gold — Menu.pdf").
    const title = document.title;
    // The paper for this print, set for the whole document while it prints: not every browser honours named pages,
    // and a print-shop sheet on A4 would spill across two pages.
    const restorePage = setPrintPage(sheet === "menu" ? (menuShop ? "size: 234mm 321mm; margin: 0" : "size: A4 portrait; margin: 0") : sheet === "stays" ? "size: A4 portrait; margin: 0" : null);
    if (sheet === "menu" && door) document.title = `${door.name} — Menu${menuShop ? " (print shop, 3 mm bleed)" : ""}`;
    const done = () => {
      document.title = title;
      restorePage();
      setSheet(null);
      setNumbered(null);
      setStayPosters(null);
      setMenuSheet(null);
      setMenuShop(false);
    };
    window.addEventListener("afterprint", done, { once: true });
    let cancelled = false;
    void (async () => {
      // The venue's own lettering and every picture are ready before the print window opens.
      await loadPrintFont(door?.print);
      // A menu's pages are laid out once its lettering has loaded.
      for (let wait = 0; wait < 60 && document.querySelector(".print-root .menu-measure"); wait++) await new Promise((resolve) => setTimeout(resolve, 50));
      await new Promise((resolve) => setTimeout(resolve, 120));
      await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>(".print-root img")).map((image) => image.decode().catch(() => undefined)));
      // Every logo cut out and seated before the print window opens (its load may have come first).
      await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>(".print-root .ps-logo img")).map((image) => (image.complete ? seatLogo(image) : Promise.resolve())));
      fitPoster();
      if (!cancelled) window.print();
    })();
    return () => {
      cancelled = true;
      document.title = title;
      restorePage();
      window.removeEventListener("afterprint", done);
    };
  }, [sheet]);
  if (!door) return <ErrorLine error={loaded.error} />;
  const file = props.businessId;
  const printLook: Look = look ?? (door.print?.menu_style === "dark" ? "lounge" : "ivory");
  // A stay's poster is dark lounge unless Ivory is chosen: matte charcoal and gold.
  const stayLook: Look = look ?? "lounge";
  const svg = classic ? door.qr_classic_svg : door.qr_svg;
  const where: Record<Destination, string> = {
    page: "your page here, with the chat open",
    website: "your website, with the chat open",
    whatsapp: "your WhatsApp, with a first message ready",
  };
  const scans = door.stats.qr.visits;
  const visits = door.stats.link.visits;
  const chats = door.stats.qr.chats + door.stats.link.chats + door.stats.card.chats;
  const offer = perk ?? door.stay_perk ?? "";
  const shownWords: StayWords = words ?? door.stay_poster ?? {};
  const marker: Marker = shownWords.marker ?? "number";
  const wordsChanged = words !== null && JSON.stringify(cleanWords(words)) !== JSON.stringify(door.stay_poster ?? null);
  const saveWords = async () => {
    const saved = cleanWords(words ?? {});
    await api("PATCH", businessPath(props.businessId, "/settings"), { stayPoster: saved });
    setDoor({ ...door, stay_poster: saved });
    setWords(null);
  };
  const setWord = (key: "eyebrow" | "headline" | "subhead" | "call", value: string) => setWords({ ...shownWords, [key]: value });
  const setPoint = (index: number, value: string) => {
    const points = [0, 1, 2].map((at) => (at === index ? value : shownWords.points?.[at] ?? ""));
    setWords({ ...shownWords, points });
  };
  const previewEntry: StayPoster = stayMode === "numbered"
    ? { stay: `Poster ${stayRun.start || 1}`, svg: door.qr_svg, label: null, number: stayRun.start || 1 }
    : { stay: "preview", svg: door.qr_svg, label: stayNames.split(/\n/).map((line) => line.trim()).find(Boolean) ?? null, number: null };

  return (
    <div className="stack">
      <section className="card">
        <h2>Your QR code and link</h2>
        <p className="muted">
          No website? This is your business's own page: your name, your logo and {door.assistant}, your {door.role}, ready to answer.
          Put the QR code where your customers are (the counter, the door, tables, receipts, flyers) and share the link on WhatsApp, Instagram or Facebook.
        </p>
        {!door.live ? <p className="message error">Customers can open this page once your business is live. You can print the code now: it won't change.</p> : null}
        {!door.open ? <p className="message error">Your page is closed: people who scan the code see "This page isn't available".</p> : null}
        <div className="door-grid">
          <div className="door-qr-col">
            <div className={`door-qr${classic ? "" : " premium"}`}><img src={svgUri(svg)} alt={`QR code for ${door.name}`} width={220} height={220} /></div>
            <div className="segmented" role="group" aria-label="Style">
              <button type="button" aria-pressed={!classic} onClick={() => setClassic(false)}>Branded</button>
              <button type="button" aria-pressed={classic} onClick={() => setClassic(true)}>Classic</button>
            </div>
          </div>
          <div className="door-side">
            <p className="door-link"><a href={door.url} target="_blank" rel="noreferrer">{door.url.replace(/^https?:\/\//, "")}</a></p>
            <div className="actions start">
              <Button small onClick={() => void navigator.clipboard.writeText(door.url).then(() => setCopied(true))}>{copied ? "Copied" : "Copy the link"}</Button>
              <Button small onClick={() => void qrPng(svg).then((blob) => download(`${file}-qr${classic ? "-classic" : ""}.png`, blob))}>Download PNG</Button>
              <Button small onClick={() => download(`${file}-qr${classic ? "-classic" : ""}.svg`, new Blob([svg], { type: "image/svg+xml" }))}>Download SVG</Button>
            </div>
            <p className="muted small">
              {classic ? "Classic is plain black and white: the most widely readable, for faxed, photocopied or very small prints." : "Branded carries your colour and your logo, and stays fully readable: the code is built to recover what the logo covers."}
              {" "}The code never changes, so anything you print stays good. PNG suits documents and social posts; SVG stays sharp at any size for a printer or designer. Print it at least 2 cm wide.
            </p>
            {canEdit ? (
              <Toggle
                checked={door.open}
                label={door.open ? "The page is open" : "The page is closed"}
                disabled={action.busy}
                onChange={(open) => void action.run(async () => {
                  await api("PATCH", businessPath(props.businessId, "/settings"), { frontDoor: open });
                  setDoor({ ...door, open });
                }, open ? "Your page is open." : "Your page is closed.")}
              />
            ) : null}
            <Message message={action.message} />
          </div>
        </div>
      </section>

      <section className="card">
        <h2>Where a scan goes</h2>
        <p className="muted">Wherever your {door.assistant} works for you. Change it any time: codes you've already printed follow your choice.</p>
        <fieldset className="choice">
          <legend className="visually-hidden">Where a scan goes</legend>
          {(["page", "website", "whatsapp"] as Destination[]).map((kind) => {
            const problem = kind === "website" ? door.destination.website.problem : kind === "whatsapp" ? door.destination.whatsapp.problem : undefined;
            const detail = kind === "page" ? door.url.replace(/^https?:\/\//, "") : kind === "website" ? door.destination.website.url : door.destination.whatsapp.number;
            return (
              <label className={`check destination${problem ? " unavailable" : ""}`} key={kind}>
                <input
                  type="radio"
                  name="destination"
                  disabled={!canEdit || Boolean(problem) || route.busy}
                  checked={door.destination.chosen === kind}
                  onChange={() => void route.run(async () => {
                    await api("PATCH", businessPath(props.businessId, "/settings"), { qrDestination: kind });
                    setDoor({ ...door, destination: { ...door.destination, chosen: kind, effective: kind } });
                  }, `Scans now go to ${where[kind]}.`)}
                />
                <span>
                  <strong>{kind === "page" ? "Your page here" : kind === "website" ? "Your website" : "Your WhatsApp"}</strong>
                  {detail ? <span className="muted small"> · {detail}</span> : null}
                  <br /><span className="muted small">{problem ?? `Opens ${where[kind]}.`}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {door.destination.chosen !== door.destination.effective ? <p className="message error">Your chosen destination isn't ready, so scans go to your page here for now.</p> : null}
        <Message message={route.message} />
      </section>

      <section className="card">
        <h2>Print it</h2>
        <p className="muted">Each prints on one A4 page, with your logo, colour and lettering. Choose "Save as PDF" in the print window to send it to a print shop.</p>
        <div className="print-look">
          <span className="small muted">Look</span>
          <div className="segmented" role="group" aria-label="Printed look">
            <button type="button" aria-pressed={printLook === "ivory"} onClick={() => setLook("ivory")}>Ivory</button>
            <button type="button" aria-pressed={printLook === "lounge"} onClick={() => setLook("lounge")}>Dark lounge</button>
          </div>
          <span className="small muted">{printLook === "lounge" ? "A dark card with your colour as the accent, for a lounge or a dark menu." : "Warm white, for a café, a daytime menu or a lighter print."}</span>
        </div>
        <div className="print-choices">
          <PrintChoice title="Poster" text="One A4 page for the door, the wall or the counter." onPrint={() => { setNumbered(null); setSheet("poster"); }} />
          <PrintChoice title="Table cards" text="Two to a page: cut along the line and stand them on tables." onPrint={() => { setNumbered(null); setSheet("cards"); }} />
          <PrintChoice title="Table stickers" text="Six 85 mm squares to a page, with trim marks: ready for matte vinyl." onPrint={() => { setNumbered(null); setSheet("stickers"); }} />
          {door.browse ? (
            <div className="print-choice menu-choice">
              <h3>Menu</h3>
              <p className="muted small">Your full {door.browse === "Browse Menu" ? "menu" : "list"} as it stands, on A4: a cover, then two columns in your colours and lettering, and your code to order. Choose "Save as PDF" in the print window.</p>
              <div className="segmented" role="group" aria-label="Menu look">
                <button type="button" aria-pressed={stayLook === "lounge"} onClick={() => setLook("lounge")}>Dark</button>
                <button type="button" aria-pressed={stayLook === "ivory"} onClick={() => setLook("ivory")}>Light</button>
              </div>
              <div className="actions start">
                {([false, true] as const).map((shop) => (
                  <Button key={String(shop)} small kind={shop ? "secondary" : "primary"} busy={menuAction.busy} onClick={() => void menuAction.run(async () => {
                    const menu = await api<Menu>("GET", businessPath(props.businessId, "/front-door/menu"));
                    if (!menu.items.length) throw new Error("Your menu is empty: add your items under Price list first.");
                    setNumbered(null);
                    setStayPosters(null);
                    setMenuShop(shop);
                    setMenuSheet(menu);
                    setSheet("menu");
                  })}>{shop ? "Print-shop PDF" : "Download the menu"}</Button>
                ))}
              </div>
              <p className="muted small">Download: A4, edge to edge, for sharing and office printers. Print-shop PDF: each page with 3 mm of bleed and crop marks, so the shop trims it to A4 with no white edges.</p>
              <Message message={menuAction.message} />
            </div>
          ) : null}
        </div>
        <form className="print-numbered" onSubmit={(event) => {
          event.preventDefault();
          const target: Sheet = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "stickers" ? "stickers" : "cards";
          const label = numbering.label.replace(/\s+/g, " ").trim();
          const count = Math.round(numbering.count);
          const start = Math.round(numbering.start);
          void numberedAction.run(async () => {
            if (!/^[\p{L}\p{N}][\p{L}\p{N} #.\-\/']{0,24}$/u.test(label)) throw new Error("Use a short word for the label, like Table, Room or Chair.");
            if (!(start >= 1 && start <= 9999)) throw new Error("Start from a number between 1 and 9999.");
            if (!(count >= 1 && count <= MAX_NUMBERED)) throw new Error(`Print 1 to ${MAX_NUMBERED} at a time. For more, print another run starting from the next number.`);
            // The codes are made ten at a time, so a long run stays gentle on a slow phone and on the service.
            const cards: Array<{ spot: string; svg: string }> = [];
            for (let first = 0; first < count; first += 10) {
              const batch = Array.from({ length: Math.min(10, count - first) }, async (_, offset) => {
                const spot = `${label} ${start + first + offset}`;
                const response = await fetch(`/c/${encodeURIComponent(props.businessId)}/qr.svg?spot=${encodeURIComponent(spot).replace(/%20/g, "+")}`);
                if (!response.ok) throw new Error("Couldn't make the codes. Please try again.");
                return { spot, svg: await response.text() };
              });
              cards.push(...await Promise.all(batch));
            }
            setNumbered(cards);
            setSheet(target);
          });
        }}>
          <h3>Numbered table cards and stickers</h3>
          <p className="muted small">Each card has its own code. When a customer scans {numbering.label || "Table"} 5's card, {door.assistant} knows they're at {numbering.label || "Table"} 5: an order is brought to them, with no address or delivery fee, and the team sees where.</p>
          <div className="form-grid">
            <Field label="Label"><input value={numbering.label} maxLength={25} onChange={(event) => setNumbering({ ...numbering, label: event.target.value })} placeholder="Table" /></Field>
            <Field label="Start at"><input type="number" min={1} max={9999} value={numbering.start} onChange={(event) => setNumbering({ ...numbering, start: Number(event.target.value) })} /></Field>
            <Field label="How many"><input type="number" min={1} max={MAX_NUMBERED} value={numbering.count} onChange={(event) => setNumbering({ ...numbering, count: Number(event.target.value) })} /></Field>
          </div>
          <Message message={numberedAction.message} />
          <div className="actions start">
            <button type="submit" value="cards" className="button primary small" disabled={numberedAction.busy}>Print numbered cards</button>
            <button type="submit" value="stickers" className="button secondary small" disabled={numberedAction.busy}>Print numbered stickers</button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2>Posters for stays near you</h2>
        <p className="muted">
          For Airbnbs, guest houses and apartments near you. Each stay's poster has its own code, so you see which stays bring you guests and orders.
          Guests who scan are offered {door.delivers ? "delivery to where they're staying" : "your menu"}, or to come over: never a table.
        </p>
        {door.delivers ? <p className="muted small">Put posters only in stays inside your delivery areas, by the fridge or the door, or in the welcome pack beside the Wi-Fi details.</p> : (
          <p className="message">You haven't set delivery areas yet. Guests can still see your menu and come over; add delivery areas under Orders so they can order to their door.</p>
        )}
        <div className="stays-layout">
        <div className="stays-main">
        <form className="print-numbered" onSubmit={(event) => {
          event.preventDefault();
          const names = [...new Set(stayNames.split(/\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean))];
          const wanted = offer.replace(/\s+/g, " ").trim();
          const count = Math.round(stayRun.count);
          const start = Math.round(stayRun.start);
          void stayAction.run(async () => {
            let entries: Array<{ stay: string; label: string | null; number: number | null }>;
            if (stayMode === "numbered") {
              if (!(start >= 1 && start <= 9999)) throw new Error("Start from a number between 1 and 9999.");
              if (!(count >= 1 && count <= MAX_STAY_POSTERS) || start + count - 1 > 9999) throw new Error(`Print 1 to ${MAX_STAY_POSTERS} at a time.`);
              entries = Array.from({ length: count }, (_, index) => ({ stay: `Poster ${start + index}`, label: null, number: start + index }));
            } else {
              if (!names.length) throw new Error("Write the name of at least one stay, one per line, or choose numbered posters.");
              if (names.length > MAX_STAYS) throw new Error(`Print up to ${MAX_STAYS} stays at a time.`);
              const odd = names.find((name) => !PLAIN_LABEL.test(name) || isNumberedPoster(name));
              if (odd) throw new Error(`"${odd}": use up to 30 letters, numbers and spaces (no & or emoji).`);
              entries = names.map((name) => ({ stay: name, label: name, number: null }));
            }
            if (wanted && (wanted.length < 2 || wanted.length > 100)) throw new Error("Keep the guest offer to 100 characters.");
            // The offer is printed and told to the assistant: saved first, so what guests read is what she confirms.
            const next = { ...door };
            if (canEdit && wanted !== (door.stay_perk ?? "")) {
              await api("PATCH", businessPath(props.businessId, "/settings"), { stayPerk: wanted || null });
              next.stay_perk = wanted || null;
            }
            // So are the words, so the next print (and the team) see the same poster.
            if (canEdit && wordsChanged) {
              const saved = cleanWords(words ?? {});
              await api("PATCH", businessPath(props.businessId, "/settings"), { stayPoster: saved });
              next.stay_poster = saved;
              setWords(null);
            }
            setDoor(next);
            // The codes are made ten at a time, so a long run stays gentle on a slow phone and on the service.
            const posters: StayPoster[] = [];
            for (let first = 0; first < entries.length; first += 10) {
              posters.push(...await Promise.all(entries.slice(first, first + 10).map(async (entry) => {
                const response = await fetch(`/c/${encodeURIComponent(props.businessId)}/qr.svg?stay=${encodeURIComponent(entry.stay).replace(/%20/g, "+")}`);
                if (!response.ok) throw new Error("Couldn't make the codes. Please try again.");
                return { ...entry, svg: await response.text() };
              })));
            }
            setNumbered(null);
            setStayPosters(posters);
            setSheet("stays");
          });
        }}>
          <div className="segmented" role="group" aria-label="Which stays">
            <button type="button" aria-pressed={stayMode === "numbered"} onClick={() => setStayMode("numbered")}>Numbered, no names needed</button>
            <button type="button" aria-pressed={stayMode === "named"} onClick={() => setStayMode("named")}>I know the stays</button>
          </div>
          {stayMode === "named" ? (
            <Field label="Stays, one per line" hint={`Up to ${MAX_STAYS}. Each gets its own page and code; ask your print shop for as many copies of each as you need.`} wide>
              <textarea rows={4} value={stayNames} onChange={(event) => setStayNames(event.target.value)} placeholder={"Nyali Sunset Apartments\nBahari Guest House"} />
            </Field>
          ) : (
            <>
              <p className="muted small">No stay names needed: each poster carries only a small mark for your team ({posterMark(17, marker, door.name)}) and its own code, and speaks to any guest staying nearby. Its scans count from day one. If you like, note where one went up below, and {door.assistant} uses that stay's name from then on.</p>
              <div className="segmented" role="group" aria-label="Mark on each poster">
                {(["number", "roman", "initials"] as const).map((kind) => (
                  <button key={kind} type="button" aria-pressed={marker === kind} disabled={!canEdit} onClick={() => setWords({ ...shownWords, marker: kind })}>{posterMark(17, kind, door.name)}</button>
                ))}
              </div>
              <div className="form-grid">
                <Field label="Start at"><input type="number" min={1} max={9999} value={stayRun.start} onChange={(event) => setStayRun({ ...stayRun, start: Number(event.target.value) })} /></Field>
                <Field label="How many"><input type="number" min={1} max={MAX_STAY_POSTERS} value={stayRun.count} onChange={(event) => setStayRun({ ...stayRun, count: Number(event.target.value) })} /></Field>
              </div>
            </>
          )}
          <Field label="Guest offer (optional)" hint={`Printed on the poster and told to ${door.assistant}, so she confirms it. For example: A free welcome shot with your first order.`} wide>
            <input value={offer} maxLength={100} disabled={!canEdit} onChange={(event) => setPerk(event.target.value)} placeholder="A free welcome shot with your first order" />
          </Field>
          <details className="poster-words" open={Boolean(door.stay_poster) || undefined}>
            <summary>Words on the poster</summary>
            <p className="muted small">In your own voice. Leave any line empty for ours. Only promise what you do: {door.assistant} answers guests from what you've set up, not from the poster.</p>
            <div className="form-grid">
              <Field label="Line above the headline" wide><input value={shownWords.eyebrow ?? ""} maxLength={60} disabled={!canEdit} onChange={(event) => setWord("eyebrow", event.target.value)} placeholder={previewEntry.label ? `For guests at ${previewEntry.label}` : "For guests staying nearby"} /></Field>
              <Field label="Headline" hint="Words after a dash (—) print in gold on a second line; otherwise the last word is gold." wide><input value={shownWords.headline ?? ""} maxLength={60} disabled={!canEdit} onChange={(event) => setWord("headline", event.target.value)} placeholder="Hungry tonight?" /></Field>
              <Field label="Line under the headline" wide><textarea rows={2} value={shownWords.subhead ?? ""} maxLength={180} disabled={!canEdit} onChange={(event) => setWord("subhead", event.target.value)} placeholder="Order on your phone and we'll bring it to your door. Or come over and join us." /></Field>
              {[0, 1, 2].map((index) => (
                <Field key={index} label={`Point ${index + 1}`} wide><input value={shownWords.points?.[index] ?? ""} maxLength={70} disabled={!canEdit} onChange={(event) => setPoint(index, event.target.value)} placeholder={["Delivered to your door", "The full menu and what's on tonight", `Ask ${door.assistant} anything, day or night`][index]} /></Field>
              ))}
              <Field label="Under the code"><input value={shownWords.call ?? ""} maxLength={24} disabled={!canEdit} onChange={(event) => setWord("call", event.target.value)} placeholder={door.delivers ? "Scan to order" : "Scan for menu"} /></Field>
            </div>
            {canEdit ? (
              <div className="actions start">
                <Button small kind="secondary" busy={wordsAction.busy} disabled={!wordsChanged} onClick={() => void wordsAction.run(saveWords, "The poster's words are saved.")}>Save the words</Button>
                <Button small busy={wordsAction.busy} disabled={!door.stay_poster && !words} onClick={() => { setWords({}); void wordsAction.run(async () => { await api("PATCH", businessPath(props.businessId, "/settings"), { stayPoster: null }); setDoor({ ...door, stay_poster: null }); setWords(null); }, "Back to our words."); }}>Use our words</Button>
              </div>
            ) : null}
            <Message message={wordsAction.message} />
          </details>
          <Message message={stayAction.message} />
          <div className="actions start">
            <button type="submit" className="button primary small" disabled={stayAction.busy}>Print stay posters</button>
          </div>
          <p className="muted small">Full-bleed A4: ask the print shop to print edge to edge on 250–300 gsm matte or satin card. It also prints well at A5 for a fridge or a welcome pack.</p>
        </form>
        </div>
        <figure className="stay-preview-wrap">
          <div className="stay-preview" data-fonts={fontsReady}>
            <div className={`print-root stays look-${stayLook} preview`} ref={(node) => printVars(node, door, stayLook, true)}>
              <StayPosterPage door={door} entry={previewEntry} words={shownWords} perk={offer.trim() || null} menu={door.browse === "Browse Menu" || door.print?.kind === "restaurant"} chat={door.print?.chat !== false} caption={captionFor(door.browse, door.print?.kind, door.print?.chat !== false)} address={door.url.replace(/^https?:\/\//, "")} />
            </div>
          </div>
          <figcaption className="muted small">Preview. Each printed poster gets its own code. Dark lounge unless you choose Ivory above.</figcaption>
        </figure>
        </div>
        {canEdit ? (
          <form className="place-poster" onSubmit={(event) => {
            event.preventDefault();
            const number = posterNumber(placing.number) ?? 0;
            void placeAction.run(async () => {
              if (!(number >= 1 && number <= 9999)) throw new Error(`Write the poster's mark as printed at its foot, like ${posterMark(17, marker, door.name)} or 17.`);
              const place = placing.place.replace(/\s+/g, " ").trim();
              await api("PUT", businessPath(props.businessId, "/front-door/stays"), { stay: `Poster ${number}`, place: place || null });
              const stay = `Poster ${number}`;
              const rest = (door.stays ?? []).filter((row) => row.stay !== stay);
              const row = (door.stays ?? []).find((entry) => entry.stay === stay) ?? { stay, place: null, scans: 0, chats: 0, orders: 0 };
              setDoor({ ...door, stays: place || row.scans || row.chats || row.orders ? [...rest, { ...row, place: place || null }] : rest });
              setPlacing({ number: "", place: "" });
            }, placing.place.trim() ? `${posterMark(number, marker, door.name)} is noted at ${placing.place.trim()}.` : `${posterMark(number, marker, door.name)} is no longer placed.`);
          }}>
            <h3 className="stays-heading">Note where a numbered poster went up</h3>
            <div className="place-row">
              <Field label="Poster"><input value={placing.number} maxLength={12} onChange={(event) => setPlacing({ ...placing, number: event.target.value })} placeholder={posterMark(17, marker, door.name)} /></Field>
              <Field label="Is at"><input value={placing.place} maxLength={60} onChange={(event) => setPlacing({ ...placing, place: event.target.value })} placeholder="Nyali Sunset Apartments" /></Field>
              <button type="submit" className="button secondary small" disabled={placeAction.busy}>Save</button>
            </div>
            <Message message={placeAction.message} />
          </form>
        ) : null}
        <h3 className="stays-heading">Which posters bring you guests</h3>
        <p className="muted small">The last {door.stats.days} days, by where each poster is (not who scanned it). Orders count those not cancelled; each order has the guest's own name, number and delivery location.</p>
        {door.stays?.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Stay</th><th scope="col" className="number">Scans</th><th scope="col" className="number">Chats</th><th scope="col" className="number">Orders</th></tr></thead>
              <tbody>{door.stays.map((row) => (
                <tr key={row.stay}>
                  <td>{row.place ?? (isNumberedPoster(row.stay) ? <span className="muted">Not placed yet</span> : row.stay)}{isNumberedPoster(row.stay) ? <span className="muted small"> · {posterMark(Number(row.stay.slice(7)), marker, door.name)}</span> : null}</td>
                  <td className="number">{row.scans}</td><td className="number">{row.chats}</td><td className="number">{row.orders}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="muted small">Nothing yet: each stay shows here after its poster's first scan, or once you note where a numbered poster went up.</p>}
      </section>

      <section className="card">
        <h2>Who came through it</h2>
        <p className="muted">The last {door.stats.days} days. Counts only: nothing about who.</p>
        <div className="kpis">
          <div className="kpi"><span className="kpi-label">QR code scans</span><span className="kpi-value">{scans}</span><span className="kpi-detail">Posters, table cards and stickers</span></div>
          <div className="kpi"><span className="kpi-label">Business card scans</span><span className="kpi-value">{door.stats.card.visits}</span><span className="kpi-detail">{door.stats.card.chats} started a chat on your page</span></div>
          <div className="kpi"><span className="kpi-label">Link visits</span><span className="kpi-value">{visits}</span><span className="kpi-detail">People who opened the link</span></div>
          <div className="kpi"><span className="kpi-label">Chats started</span><span className="kpi-value">{chats}</span><span className="kpi-detail">On your page: {door.stats.qr.chats} from codes, {door.stats.card.chats} from cards, {door.stats.link.chats} from the link</span></div>
        </div>
      </section>

      {sheet ? createPortal(<PrintSheet door={door} sheet={sheet} look={sheet === "stays" || sheet === "menu" ? stayLook : printLook} numbered={numbered} stays={stayPosters} menu={menuSheet} shop={menuShop} />, document.body) : null}
    </div>
  );
}

function PrintChoice(props: { title: string; text: string; onPrint: () => void; action?: string; busy?: boolean }) {
  return (
    <div className="print-choice">
      <h3>{props.title}</h3>
      <p className="muted small">{props.text}</p>
      <Button small kind="primary" busy={props.busy} onClick={props.onPrint}>{props.action ?? `Print ${props.title.toLowerCase()}`}</Button>
    </div>
  );
}

const lettersOf = (name: string) => {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
};

/** What goes to the printer: one A4 page in the business's own colours. */
const POWERED = "Powered by Bila Matata · bilamatata.com";

/** What a printed code invites people to do, in the words of the page it opens. */
export function callFor(browse: string | null, chat = true): string {
  if (browse === "Browse Menu") return "Scan to view our menu";
  if (browse === "Rooms & Rates") return "Scan for rooms & rates";
  if (browse === "Services & Prices") return "Scan for services & prices";
  if (!chat) return "Scan to view our page";
  return browse ? "Scan to browse & connect" : "Scan to chat with us";
}

/** The short line under a printed code: what scanning it opens. A restaurant's says "Scan for menu". */
export function captionFor(browse: string | null, kind: string | undefined, chat = true): string {
  if (browse === "Browse Menu" || kind === "restaurant") return "Scan for menu";
  if (browse === "Rooms & Rates") return "Scan for rooms";
  if (browse === "Services & Prices") return "Scan for prices";
  return chat ? "Scan to chat" : "Scan to view";
}

/**
 * Sets the paper for one print (an @page rule for the whole document), and
 * returns how to put it back. Named pages set it too, but some browsers
 * ignore them and print on A4 with margins, splitting a larger sheet.
 */
function setPrintPage(rule: string | null): () => void {
  if (!rule) return () => undefined;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`@page { ${rule} }`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((entry) => entry !== sheet);
    };
  } catch {
    // An older browser: the rule goes into the page's own stylesheet for the print.
    const own = Array.from(document.styleSheets).find((entry) => {
      try {
        return Boolean(entry.cssRules) && Boolean(entry.href?.includes("app.css"));
      } catch {
        return false;
      }
    });
    if (!own) return () => undefined;
    const index = own.insertRule(`@page { ${rule} }`, own.cssRules.length);
    return () => {
      try {
        own.deleteRule(index);
      } catch {
        // Already gone.
      }
    };
  }
}

/**
 * The poster always ends on its own page with its footer showing: a wide
 * lettering (Cinzel) or a long tagline can take two lines, so the code
 * shrinks a step at a time (never below 64mm, still easily scanned) until
 * everything fits.
 */
function fitPoster(root = ".print-root:not(.preview)"): void {
  for (const poster of Array.from(document.querySelectorAll<HTMLElement>(`${root} .print-poster, ${root} .print-stay`))) {
    const qr = poster.querySelector<HTMLElement>(".print-qr");
    if (!qr) continue;
    // A stay's poster starts from its own size (its code sits beside the points) and stays large enough for across a room.
    const stay = poster.classList.contains("print-stay");
    if (stay) {
      qr.style.width = qr.style.height = "";
      // Long words take smaller type, a step at a time, never below 76%: the page never overflows or overlaps.
      let fit = 1;
      poster.style.setProperty("--ps-fit", "1");
      while (poster.scrollHeight > poster.clientHeight + 1 && fit > 0.77) {
        fit = Math.round((fit - 0.04) * 100) / 100;
        poster.style.setProperty("--ps-fit", String(fit));
      }
    }
    let size = stay ? Math.round(qr.offsetWidth * 25.4 / 96) : 100;
    const least = stay ? 46 : 64;
    while (poster.scrollHeight > poster.clientHeight + 1 && size > least) {
      size -= 2;
      qr.style.width = qr.style.height = `${size}mm`;
    }
  }
}

/** The venue's own lettering (Playfair Display, Cinzel, Cormorant Garamond or Jost), loaded for the print; a serif stands in if it's slow. */
async function loadPrintFont(print: Door["print"]): Promise<void> {
  if (!print || typeof FontFace === "undefined") return;
  const load = async (family: string, url: string, weight: string) => {
    try {
      const face = new FontFace(family, `url(${url})`, { weight });
      document.fonts.add(await Promise.race([face.load(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("slow")), 2500))]));
    } catch {
      // The fallback prints.
    }
  };
  // With the studio's text face (Inter) for the stays' posters' small print; the system's sans stands in.
  await Promise.all([load("Print Display", print.font_url, String(print.font_weight)), load("Print Text", "/site/font-text.woff2", "100 900")]);
}

const channels = (hex: string): [number, number, number] => {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const value = match ? parseInt(match[1], 16) : 0x0f766e;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};
const luminance = (rgb: [number, number, number]) => {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

const toHsl = ([r, g, b]: [number, number, number]): [number, number, number] => {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const light = (max + min) / 2;
  if (max === min) return [0, 0, light];
  const delta = max - min;
  const sat = light > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  const hue = max === red ? (green - blue) / delta + (green < blue ? 6 : 0) : max === green ? (blue - red) / delta + 2 : (red - green) / delta + 4;
  return [hue * 60, sat, light];
};
const fromHsl = ([hue, sat, light]: [number, number, number]): [number, number, number] => {
  const chroma = (1 - Math.abs(2 * light - 1)) * sat;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - chroma / 2;
  const [r, g, b] = hue < 60 ? [chroma, x, 0] : hue < 120 ? [x, chroma, 0] : hue < 180 ? [0, chroma, x] : hue < 240 ? [0, x, chroma] : hue < 300 ? [x, 0, chroma] : [chroma, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
};

/**
 * A stay poster's (and the menu's) accent: the business's own colour, made
 * lighter on charcoal or deeper on ivory only as far as it takes to read
 * clearly (4.5:1), in lightness alone, so its hue stays its own. A gold
 * deepened for ivory turns towards antique bronze rather than olive.
 */
export function stayAccent(color: string, look: Look): string {
  const ground: [number, number, number] = look === "lounge" ? [17, 17, 17] : [248, 244, 236];
  let [hue, sat, light] = toHsl(channels(color));
  if (look === "ivory" && hue >= 38 && hue <= 66 && sat > 0.25) {
    hue = 38;
    sat = Math.max(sat, 0.66);
  }
  let accent = fromHsl([hue, sat, light]);
  for (let step = 0; step < 40 && contrast(accent, ground) < 4.5; step++) {
    light = look === "lounge" ? Math.min(0.97, light + 0.02) : Math.max(0.05, light - 0.02);
    accent = fromHsl([hue, sat, light]);
  }
  return toHex(accent);
}

/** The printed colours on a sheet: the business's, and its accent on paper. */
function printVars(node: HTMLElement | null, door: Door, look: Look, stays = false): void {
  if (!node) return;
  const accent = stays ? stayAccent(door.color, look) : printAccent(door.color, look);
  node.style.setProperty("--print-brand", door.color);
  node.style.setProperty("--print-on-brand", door.on_color);
  node.style.setProperty("--print-accent", accent);
  node.style.setProperty("--print-display-weight", String(door.print?.font_weight ?? 700));
}

/** The words as saved: tidy, the empty ones left out, null when none are left. */
function cleanWords(words: StayWords): StayWords | null {
  const tidy = (value?: string) => value?.replace(/^\s*[◆◇•·*\-–]+\s*/u, "").replace(/\s+/g, " ").trim() || undefined;
  const clean: StayWords = { eyebrow: tidy(words.eyebrow), headline: tidy(words.headline), subhead: tidy(words.subhead), call: tidy(words.call) };
  const points = (words.points ?? []).map((point) => tidy(point)).filter((point): point is string => Boolean(point));
  if (points.length) clean.points = points;
  if (words.marker && words.marker !== "number") clean.marker = words.marker;
  for (const key of Object.keys(clean) as Array<keyof StayWords>) if (clean[key] === undefined) delete clean[key];
  return Object.keys(clean).length ? clean : null;
}

/** "Staying in—or stepping out?": the words after the dash go in gold on their own line; otherwise the last word is gold. */
export function splitHeadline(text: string): { lead: string; accent: string; broken: boolean } {
  const dash = text.search(/[—–]/);
  if (dash > 0 && dash < text.trimEnd().length - 1) return { lead: text.slice(0, dash + 1).trim(), accent: text.slice(dash + 1).trim(), broken: true };
  const space = text.trimEnd().lastIndexOf(" ");
  return space > 0 ? { lead: `${text.slice(0, space)} `, accent: text.slice(space + 1).trim(), broken: false } : { lead: "", accent: text.trim(), broken: false };
}

/** The accent on paper: the business's colour where it reads, deepened on ivory, or gold on a dark card. */
export function printAccent(color: string, look: Look): string {
  const base = channels(color);
  if (look === "lounge") return contrast(base, [18, 18, 18]) >= 3 ? toHex(base) : "#c9a227";
  let accent = base;
  for (let step = 0; step < 6 && contrast(accent, [255, 255, 255]) < 3; step++) accent = accent.map((v) => v * 0.82) as [number, number, number];
  return toHex(accent);
}

/** "Pay with M-Pesa · Buy Goods till 5123456", or the Paybill and its account, for the printed cards and poster. */
function PrintPay(props: { pay: Door["pay"] }) {
  const pay = props.pay;
  if (!pay || (!pay.till && !pay.paybill)) return null;
  return (
    <p className="print-pay">
      <span className="print-pay-label">Pay with M-Pesa</span>
      {pay.till ? <span>Buy Goods till <b>{pay.till}</b></span> : <span>Paybill <b>{pay.paybill}</b>{pay.account ? <> · Account <b>{pay.account}</b></> : null}</span>}
      {pay.name ? <span className="print-pay-name">Shows as {pay.name}</span> : null}
    </p>
  );
}

/** Small marks outside a sticker's corners, for the cutter. */
const TrimMarks = () => <>{["tl", "tr", "bl", "br"].map((corner) => <i key={corner} className={`print-trim ${corner}`} aria-hidden="true" />)}</>;

function PrintSheet(props: { door: Door; sheet: Sheet; look: Look; numbered?: Array<{ spot: string; svg: string }> | null; stays?: StayPoster[] | null; menu?: Menu | null; shop?: boolean }) {
  const { door, sheet, look } = props;
  const chat = door.print?.chat !== false;
  const logo = <span className={`print-logo${door.logo_url ? "" : " letters"}`}>{door.logo_url ? <img src={door.logo_url} alt="" /> : lettersOf(door.name)}</span>;
  const address = door.url.replace(/^https?:\/\//, "");
  const call = callFor(door.browse, chat);
  const caption = captionFor(door.browse, door.print?.kind, chat);
  const menu = door.browse === "Browse Menu" || door.print?.kind === "restaurant";
  const sub = menu
    ? chat ? `Our menu, today's specials and what's on, and ${door.assistant}, our ${door.role}, to answer anything, day and night.` : "Our full menu, today's specials and what's on, on your phone."
    : chat ? `Ask a question, check what's available or book: ${door.assistant}, our ${door.role}, answers day and night.` : "Everything we offer, on your phone.";
  const frame = (svg: string) => <div className="print-frame"><img className="print-qr" src={svgUri(svg)} alt="" /><span className="print-caption">{caption}</span></div>;
  const numbered = props.numbered ?? null;
  const card = (key: number, entry?: { spot: string; svg: string }) => (
    <div className="print-card" key={key}>
      <div className="print-card-head">
        {logo}
        <div className="print-card-names"><p className="print-name">{door.name}</p>{door.tagline ? <p className="print-tagline">{door.tagline}</p> : null}</div>
      </div>
      <div className="print-card-main">
        <div className="print-card-copy">
          {entry ? <p className="print-spot">{entry.spot}</p> : null}
          <p className="print-call">{call}</p>
          <ol className="print-steps-row"><li><b>1</b>Scan</li><li><b>2</b>{door.browse ?? (chat ? `Ask ${door.assistant}` : "View")}</li><li><b>3</b>Enjoy</li></ol>
          <PrintPay pay={door.pay} />
        </div>
        {frame(entry ? entry.svg : door.qr_svg)}
      </div>
      <p className="print-powered">{POWERED}</p>
    </div>
  );
  const sticker = (key: number, entry?: { spot: string; svg: string }) => (
    <div className="print-sticker" key={key}>
      <TrimMarks />
      <div className="print-sticker-head">
        {logo}
        <p className="print-name">{door.name}</p>
      </div>
      {entry ? <p className="print-sticker-spot">{entry.spot}</p> : null}
      {frame(entry ? entry.svg : door.qr_svg)}
      <p className="print-credit">bilamatata.com</p>
    </div>
  );
  const chunk = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, index * size + size));
  return (
    <div
      className={`print-root ${sheet}${sheet === "menu" && props.shop ? " shop" : ""} look-${look}`}
      ref={(node) => printVars(node, door, look, sheet === "stays" || sheet === "menu")}
    >
      {sheet === "poster" ? (
        <div className="print-poster">
          <div className="print-poster-brand">
            {logo}
            <p className="print-name">{door.name}</p>
            {door.tagline ? <p className="print-tagline">{door.tagline}</p> : null}
          </div>
          <i className="print-rule" aria-hidden="true" />
          <p className="print-headline">{call}</p>
          <p className="print-sub">{sub}</p>
          {frame(door.qr_svg)}
          <p className="print-steps">1. Open your phone's camera&nbsp;&nbsp;·&nbsp;&nbsp;2. Point it at the code&nbsp;&nbsp;·&nbsp;&nbsp;3. Tap the link</p>
          <PrintPay pay={door.pay} />
          <div className="print-foot"><p className="print-address">{address}</p><p className="print-powered">{POWERED}</p></div>
        </div>
      ) : null}
      {sheet === "menu" && props.menu ? <MenuPages door={door} menu={props.menu} chat={chat} shop={Boolean(props.shop)} /> : null}
      {sheet === "stays" ? (props.stays ?? []).map((entry) => <StayPosterPage key={entry.stay} door={door} entry={entry} words={door.stay_poster} perk={door.stay_perk ?? null} menu={menu} chat={chat} caption={caption} address={address} />) : null}
      {sheet === "cards" ? (numbered ? chunk(numbered, 2) : [[undefined, undefined]]).map((pair, page) => (
        <div className="print-cards" key={page}>{pair.map((entry, index) => card(page * 2 + index, entry))}</div>
      )) : null}
      {sheet === "stickers" ? (numbered ? chunk(numbered, 6) : [Array.from({ length: 6 }, () => undefined)]).map((group, page) => (
        <div className="print-stickers" key={page}>{group.map((entry, index) => sticker(page * 6 + index, entry))}</div>
      )) : null}
    </div>
  );
}

/** A logo, cut out and seated: its plain ground taken away, trimmed to what it shows, and the tile colour that suits it. */
type Seat = { src: string; ground: string } | null;
const seats = new Map<string, Promise<Seat>>();

/**
 * Cuts a venue's logo out of its own plain ground (a white or coloured
 * margin, found from the corners and filled in from the edges, so white
 * lettering inside it stays), trims it to what it shows, and picks the
 * tile behind it: the poster's own ground, so the logo sits inside the
 * ring with no edge showing. Only thin lettering that would vanish there
 * (a black wordmark on charcoal) gets the opposite ground (ivory).
 */
function cutOut(image: HTMLImageElement, page: string): Seat {
  try {
    const scale = Math.min(1, 512 / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
    const w = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, w, h);
    const pixels = context.getImageData(0, 0, w, h);
    const data = pixels.data;
    const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4];
    if (corners.every((at) => data[at + 3] > 230)) {
      const ground = [0, 1, 2].map((channel) => corners.reduce((sum, at) => sum + data[at + channel], 0) / corners.length);
      const plain = (at: number) => data[at + 3] > 0 && Math.abs(data[at] - ground[0]) + Math.abs(data[at + 1] - ground[1]) + Math.abs(data[at + 2] - ground[2]) < 60;
      if (corners.every(plain)) {
        // The plain ground, from the edges inwards: cleared.
        const seen = new Uint8Array(w * h);
        const stack: number[] = [];
        for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
        for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
        while (stack.length) {
          const point = stack.pop()!;
          if (seen[point]) continue;
          seen[point] = 1;
          if (!plain(point * 4)) continue;
          data[point * 4 + 3] = 0;
          const x = point % w;
          if (x > 0) stack.push(point - 1);
          if (x < w - 1) stack.push(point + 1);
          if (point >= w) stack.push(point - w);
          if (point < (h - 1) * w) stack.push(point + w);
        }
      }
    }
    const surface = channels(page);
    let [left, top, right, bottom, inked, faint] = [w, h, -1, -1, 0, 0];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const at = (y * w + x) * 4;
        if (data[at + 3] < 128) continue;
        inked += 1;
        if (contrast([data[at], data[at + 1], data[at + 2]], surface) < 2.5) faint += 1;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    if (right < 0) return null;
    const [width, height] = [right - left + 1, bottom - top + 1];
    // A filled badge carries its own ground; thin lettering is judged by whether it reads on the page.
    const badge = inked / (width * height) >= 0.35;
    const lounge = luminance(surface) < 0.2;
    const ground = badge || faint / inked < 0.6 ? page : lounge ? "#f6f1e7" : "#111111";
    context.putImageData(pixels, 0, 0);
    const pad = Math.round(Math.max(width, height) * 0.04);
    const out = document.createElement("canvas");
    out.width = width + pad * 2;
    out.height = height + pad * 2;
    out.getContext("2d")!.drawImage(canvas, left, top, width, height, pad, pad, width, height);
    return { src: out.toDataURL("image/png"), ground };
  } catch {
    // A logo that can't be read is shown as it is, on the poster's own ground.
    return null;
  }
}

/** Seats a venue's logo in its tile (once per logo and look), and waits until the seated logo is ready to print. */
async function seatLogo(image: HTMLImageElement): Promise<void> {
  const tile = image.parentElement;
  if (!tile || image.dataset.seated === "1") return;
  const page = getComputedStyle(tile).getPropertyValue("--print-surface").trim() || "#111111";
  const key = `${image.currentSrc || image.src}|${page}`;
  if (!seats.has(key)) seats.set(key, Promise.resolve().then(() => cutOut(image, page)));
  const seat = await seats.get(key)!;
  tile.style.setProperty("--ps-logo-ground", seat?.ground ?? page);
  if (seat && image.dataset.seated !== "1") {
    image.dataset.seated = "1";
    image.src = seat.src;
    await image.decode().catch(() => undefined);
  }
}

/**
 * A stay's poster: full-bleed A4, a clean editorial layout in the venue's
 * voice. Matte charcoal (or ivory), one gold hairline frame; a compact
 * centred header (the line above, the logo or a monogram, the name and
 * tagline, a short gold rule); the headline and the line under it with
 * room to breathe; then, below a hairline, the points and the guest offer
 * on the left and the code on the right, sharing top and bottom edges.
 * A numbered poster names no place: only its mark for the team ("No. 017",
 * "No. XVII" or "TG-017"). The accent is the venue's own colour.
 */
function StayPosterPage(props: { door: Door; entry: StayPoster; words?: StayWords | null; perk: string | null; menu: boolean; chat: boolean; caption: string; address: string }) {
  const { door, entry, menu, chat } = props;
  const words = props.words ?? {};
  // What the venue wrote, tidied; a line left empty (even while it's being edited) takes ours.
  const said = (value?: string) => value?.replace(/^\s*[◆◇•·*\-–]+\s*/u, "").replace(/\s+/g, " ").trim() || undefined;
  const delivers = Boolean(door.delivers) && chat;
  const eyebrow = said(words.eyebrow) ?? (entry.label ? `For guests at ${entry.label}` : "For guests staying nearby");
  const headline = splitHeadline(said(words.headline) ?? (menu ? "Hungry tonight?" : "Staying nearby?"));
  const sub = said(words.subhead) ?? (delivers ? "Order on your phone and we'll bring it to your door. Or come over and join us." : menu ? "See our menu and what's on tonight, then come over and join us." : "See what we offer, then come over and see us.");
  const own = (words.points ?? []).map((point) => said(point)).filter((point): point is string => Boolean(point));
  const points = own.length ? own.slice(0, 3) : [
    delivers ? "Delivered to your door" : null,
    menu ? "The full menu and what's on tonight" : "Everything we offer, with prices",
    chat ? `Ask ${door.assistant} anything, day or night` : null,
    "Or come over and join us",
  ].filter((point): point is string => Boolean(point)).slice(0, 3);
  const call = said(words.call) ?? (delivers ? "Scan to order" : props.caption);
  // The stay's name moves to the foot when the venue wrote its own line above the headline.
  const where = entry.number ? posterMark(entry.number, words.marker, door.name) : said(words.eyebrow) && entry.label ? `For guests at ${entry.label}` : "";
  return (
    <section className="print-stay">
      <header className="ps-head">
        <p className="ps-eyebrow">{eyebrow}</p>
        <span className={`ps-logo${door.logo_url ? "" : " letters"}`}>{door.logo_url ? <img src={door.logo_url} alt="" onLoad={(event) => void seatLogo(event.currentTarget)} /> : lettersOf(door.name)}</span>
        <p className="ps-name">{door.name}</p>
        {door.tagline ? <p className="ps-tagline">{door.tagline}</p> : null}
        <i className="ps-rule" aria-hidden="true" />
      </header>
      <div className="ps-hero">
        <p className={`ps-headline${headline.broken ? " two" : ""}`}>{headline.lead}{headline.broken ? <br /> : null}<span className="ps-gold">{headline.accent}</span></p>
        <p className="ps-sub">{sub}</p>
      </div>
      <div className={`ps-split${props.perk ? "" : " no-offer"}`}>
        <div className="ps-left">
          <ul className="ps-points">{points.map((point, index) => <li key={index}>{point}</li>)}</ul>
          {props.perk ? <div className="ps-offer"><span className="ps-offer-label">Guest offer</span><span className="ps-offer-text">{props.perk}</span></div> : null}
        </div>
        <div className="ps-code">
          <img className="print-qr" src={svgUri(entry.svg)} alt="" />
          <span className="ps-call">{call}</span>
        </div>
      </div>
      <div className="ps-foot">
        <span>{props.address}</span>
        <span className="ps-no">{where}</span>
        <span>Powered by Bila Matata</span>
      </div>
    </section>
  );
}

type MenuBlock = { key: string; kind: "section"; title: string } | { key: string; kind: "item"; item: MenuItem } | { key: string; kind: "close" };
/** A menu page's two columns, each as tall as this (the page less its frame, head and foot). */
const MENU_COLUMN_MM = 241;

/**
 * The downloaded menu: a cover (the logo in its ring, the name, "Menu"),
 * then A4 pages of two columns, each section headed in the venue's
 * lettering and each item with its price in the venue's colour, and last
 * the code to order and how to pay. The pages are laid out by measuring
 * every heading and item in the venue's own lettering, so a heading is
 * never left at the foot of a column without its first item.
 */
function MenuPages(props: { door: Door; menu: Menu; chat: boolean; shop: boolean }) {
  const { door, menu, chat, shop } = props;
  const blocks = useMemo<MenuBlock[]>(() => {
    const order = [...menu.sections, ...new Set(menu.items.map((item) => item.section ?? "").filter((section) => !menu.sections.includes(section)))];
    const out: MenuBlock[] = [];
    for (const section of order) {
      const items = menu.items.filter((item) => (item.section ?? "") === section);
      if (!items.length) continue;
      if (section) out.push({ key: `s:${section}`, kind: "section", title: section });
      items.forEach((item, index) => out.push({ key: `i:${section}:${index}`, kind: "item", item }));
    }
    out.push({ key: "close", kind: "close" });
    return out;
  }, [menu]);
  // Prices all in one currency read cleaner without it on every line; it's said once at the foot.
  const { money, note } = useMemo(() => {
    const prices = menu.items.flatMap((item) => [item.price, ...item.variants.map((variant) => variant.price)]).filter((price): price is string => Boolean(price));
    const prefix = /^(KSh|KES|USD|US\$|\$)\s?/.exec(prices[0] ?? "")?.[0] ?? null;
    const common = prefix && prices.every((price) => price.startsWith(prefix)) ? prefix : null;
    const word = common?.trim() === "KSh" || common?.trim() === "KES" ? "Kenya shillings" : common?.trim() === "$" || common?.trim() === "USD" || common?.trim() === "US$" ? "US dollars" : null;
    return { money: (price: string) => (common ? price.slice(common.length) : price), note: word ? `Prices in ${word}` : "" };
  }, [menu]);
  const [pages, setPages] = useState<MenuBlock[][][] | null>(null);
  const measure = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let cancelled = false;
    setPages(null);
    void document.fonts.ready.then(() => {
      const box = measure.current;
      if (cancelled || !box) return;
      const heights = Array.from(box.children).map((child) => (child as HTMLElement).offsetHeight);
      const limit = (MENU_COLUMN_MM * 96) / 25.4;
      const laid: MenuBlock[][][] = [];
      let page: MenuBlock[][] = [[], []];
      let column = 0;
      let used = 0;
      blocks.forEach((block, index) => {
        // A heading keeps its first item with it.
        const need = block.kind === "section" && index + 1 < blocks.length ? heights[index] + heights[index + 1] : heights[index];
        if (used > 0 && used + need > limit) {
          column += 1;
          used = 0;
          if (column > 1) {
            laid.push(page);
            page = [[], []];
            column = 0;
          }
        }
        page[column].push(block);
        used += heights[index];
      });
      laid.push(page);
      setPages(laid);
    });
    return () => {
      cancelled = true;
    };
  }, [blocks]);

  const host = door.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const contact = [door.card?.address, door.contact.phone, host].filter(Boolean).join("  ·  ");
  const pay = door.pay && (door.pay.till || door.pay.paybill)
    ? door.pay.till ? `Buy Goods till ${door.pay.till}` : `Paybill ${door.pay.paybill}${door.pay.account ? `, account ${door.pay.account}` : ""}`
    : null;
  const title = menu.title && menu.title !== "Browse Menu" ? menu.title.replace(/^Browse\s+/i, "") : "Menu";
  const block = (entry: MenuBlock) => {
    if (entry.kind === "section") return <div className="mb mb-section" key={entry.key}><h2>{entry.title}</h2><i aria-hidden="true" /></div>;
    if (entry.kind === "item") {
      const { item } = entry;
      const sizes = item.variants.filter((variant) => variant.label);
      return (
        <div className="mb mb-item" key={entry.key}>
          <p className="mi-line"><span className="mi-name">{item.name}</span>{!sizes.length && item.price ? <><i className="mi-leader" aria-hidden="true" /><span className="mi-price">{money(item.price)}</span></> : null}</p>
          {item.description ? <p className="mi-desc">{item.description}</p> : null}
          {sizes.length ? <p className="mi-sizes">{sizes.map((size, index) => <span key={index}>{size.label}{size.price ? <b>{money(size.price)}</b> : null}</span>)}</p> : null}
        </div>
      );
    }
    return (
      <div className="mb mb-close" key={entry.key}>
        <i className="ps-rule" aria-hidden="true" />
        <div className="mc-code"><img className="print-qr" src={svgUri(door.qr_svg)} alt="" /><span className="ps-call">Scan for the live menu</span></div>
        <p className="mc-line">{chat ? `Today's menu, what's on, and ${door.assistant} to answer anything, day or night.` : "Today's menu and what's on, on your phone."}</p>
        {pay ? <p className="mc-pay"><span className="ps-offer-label">Pay with M-Pesa</span><span>{pay}</span>{door.pay?.name ? <span className="mc-pay-name">Shows as {door.pay.name}</span> : null}</p> : null}
        <p className="mc-powered">Powered by Bila Matata</p>
      </div>
    );
  };
  const sheets = [
    <section className="menu-page menu-cover" key="cover">
      <p className="mc-eyebrow">{door.tagline ?? ""}</p>
      <div className="mc-center">
        <span className={`ps-logo mc-logo${door.logo_url ? "" : " letters"}`}>{door.logo_url ? <img src={door.logo_url} alt="" onLoad={(event) => void seatLogo(event.currentTarget)} /> : lettersOf(door.name)}</span>
        <p className="mc-name">{door.name}</p>
        <i className="ps-rule" aria-hidden="true" />
        <p className="mc-title">{title}</p>
      </div>
      <p className="mc-foot">{contact}</p>
    </section>,
    ...(pages ?? []).map((page, number) => (
      <section className="menu-page" key={number}>
        <header className="menu-head"><span>{door.name}</span><i aria-hidden="true" /><span>{title}</span></header>
        <div className="menu-body">{page.map((column, index) => <div className="menu-col" key={index}>{column.map(block)}</div>)}</div>
        <footer className="menu-foot"><span>{note}</span><span className="menu-number">{number + 2}</span><span>{host}</span></footer>
      </section>
    )),
  ];
  return (
    <>
      {shop
        ? sheets.map((page, index) => (
          // The print shop's sheet: the A4 page at its trim, its ground carried 3 mm past it, crop marks in the margin.
          <div className="shop-sheet" key={index}>
            <i className="shop-bleed" aria-hidden="true" />
            {page}
            {["tl-h", "tl-v", "tr-h", "tr-v", "bl-h", "bl-v", "br-h", "br-v"].map((mark) => <i key={mark} className={`shop-mark ${mark}`} aria-hidden="true" />)}
            <p className="shop-slug">{door.name} — {title} · page {index + 1} of {sheets.length} · trim 210 × 297 mm · bleed 3 mm</p>
          </div>
        ))
        : sheets}
      {pages ? null : <div className="menu-measure" ref={measure}>{blocks.map(block)}</div>}
    </>
  );
}
