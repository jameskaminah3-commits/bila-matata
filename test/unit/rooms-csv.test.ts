// Room types pasted the ways people really paste them: cells copied from
// Excel or Google Sheets, a CSV saved with semicolons or Excel's start mark,
// curly quotes, headings in plain words and amounts like "KSh 5,000".

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv, roomsFromCsv } from "../../src/booking/offerings.ts";

const KSH = (amount: number) => amount * 100;
const inputs = (text: string) => {
  const parsed = roomsFromCsv(text);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed;
};

test("cells copied from Excel or Google Sheets (tabs between them) read like the CSV", () => {
  const csv = 'name,units,max_guests,nightly,booking_mode,description\nExecutive Suite,3,2,5000,request,"Garden view, work desk"\n';
  const tabs = "name\tunits\tmax_guests\tnightly\tbooking_mode\tdescription\r\nExecutive Suite\t3\t2\t5000\trequest\tGarden view, work desk\r\n";
  const expected = [{ name: "Executive Suite", units: 3, max_guests: 2, booking_mode: "request", description: "Garden view, work desk", pricing: { nightly: KSH(5000) } }];
  assert.deepEqual(inputs(csv).rooms.map((room) => room.input), expected);
  assert.deepEqual(inputs(tabs).rooms.map((room) => room.input), expected);
});

test("a CSV saved with semicolons, Excel's start mark and curly quotes", () => {
  assert.deepEqual(parseCsv("\uFEFFname;units;max_guests;nightly\nTwin;4;2;4500\n"), [["name", "units", "max_guests", "nightly"], ["Twin", "4", "2", "4500"]]);
  assert.deepEqual(parseCsv("name,description\nTwin,\u201CTwo beds, a desk\u201D\n"), [["name", "description"], ["Twin", "Two beds, a desk"]]);
  assert.deepEqual(parseCsv('name,description\nTwin, "Two beds, a desk"\n'), [["name", "description"], ["Twin", "Two beds, a desk"]], "a space before the quote");
});

test("headings in plain words, amounts as people write them, and booking words", () => {
  const parsed = inputs("Room type,Rooms,Sleeps,Price per night (KSh),Weekend price,How it's booked,Breakfast\nFamily Room,2 rooms,4,\"KSh 5,000\",Ksh. 6000,On request,Not included\nRoad View,6,2,2500/night,,book now,\n");
  assert.deepEqual(parsed.rooms.map((room) => room.input), [
    { name: "Family Room", units: 2, max_guests: 4, booking_mode: "request", pricing: { nightly: KSH(5000), weekend_nightly: KSH(6000) } },
    { name: "Road View", units: 6, max_guests: 2, booking_mode: "instant", pricing: { nightly: KSH(2500) } },
  ]);
  assert.deepEqual(parsed.ignored, ["Breakfast"], "a column it doesn't know is left out and named");
  assert.deepEqual(inputs("KSh a night,Room,Guests,Units\n3500,Garden View,2,5\n").rooms[0].input, { name: "Garden View", units: 5, max_guests: 2, pricing: { nightly: KSH(3500) } });
});

test("what still can't be read is named, with the line", () => {
  assert.match((roomsFromCsv("Room type,Rooms,Price\nTwin,4,4500\n") as { error: string }).error, /needs a "max_guests" column \(or "Sleeps"\)\. It has: Room type, Rooms, Price/);
  assert.match((roomsFromCsv("name,units,max_guests,nightly\nTwin,2-4,2,4500\n") as { error: string }).error, /Line 2: units "2-4" isn't a whole number/);
  assert.match((roomsFromCsv("name,units,max_guests,nightly,price\nTwin,4,2,4500,4500\n") as { error: string }).error, /Two columns mean "nightly"/);
  assert.match((roomsFromCsv("name,units,max_guests,nightly\nTwin,4,2,ask us\n") as { error: string }).error, /Line 2: nightly "ask us" isn't an amount/);
});

test("the Nice Digital City file as it is in the pack", () => {
  const pack = `name,units,max_guests,nightly,booking_mode,description
Executive Suite,3,2,5000,request,"Garden-view suite with a living area and a work desk. Bed and breakfast. 24-hour room service, Wi-Fi, TV, pool, gym, secure parking and car wash."
Family Room,2,4,5000,request,"A spacious room for a family. Bed only: breakfast KSh 500 per person. Wi-Fi, TV, pool, gym, secure parking and car wash."
`;
  const parsed = inputs(pack);
  assert.equal(parsed.rooms.length, 2);
  assert.match(String(parsed.rooms[0].input.description), /^Garden-view suite.*car wash\.$/);
  const copied = pack.split("\n").map((line) => parseCsv(line)[0]?.join("\t") ?? "").join("\n");
  assert.deepEqual(inputs(copied).rooms.map((room) => room.input), parsed.rooms.map((room) => room.input), "the same rows copied out of Excel");
});
