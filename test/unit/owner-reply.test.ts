// The team assistant's reply on WhatsApp: only the message for them, never the model's own notes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { messageOnly } from "../../src/owner/assistant.ts";

test("the model's notes to itself are cut, the message kept", () => {
  // As a counter got it: the notes, then the question, run together.
  assert.equal(messageOnly("The user gave two quantities for Pork (34kg and 6.9kg). Usually close asks one item at a time or total. Let's ask for the cash counted in the drawer.Pork imebaki ngapi yote pamoja? (Total kg ya pork?)"),
    "Pork imebaki ngapi yote pamoja? (Total kg ya pork?)");
  assert.equal(messageOnly("The user is unclear. Let's ask."), "");
  // A plain reply is left as it is, "let's" and all.
  assert.equal(messageOnly("Sawa! Let's start with the morning count: send MORNING."), "Sawa! Let's start with the morning count: send MORNING.");
  assert.equal(messageOnly("  Beef is KSh 750 per kg today.  "), "Beef is KSh 750 per kg today.");
});
