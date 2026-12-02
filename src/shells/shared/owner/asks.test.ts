import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fillsClipboard, mayOpen, opening, pairingCode } from "./asks.ts";

describe("what the owner's page does itself", () => {
  it("opens an app, or a link from a reply, and leaves the rest to Mayfly", () => {
    assert.deepEqual(opening({ type: "open", name: "lunch" }), { kind: "app", name: "lunch" });
    assert.deepEqual(opening({ type: "open-link", url: "https://example.com/" }), { kind: "link", url: "https://example.com/" });
    assert.equal(opening({ type: "remove", name: "lunch" }), undefined);
  });

  it("arms the clipboard for copying the sign-in and for a new random password of the owner's, and nothing else", () => {
    assert.equal(fillsClipboard({ type: "copy", what: "password" }), true);
    assert.equal(fillsClipboard({ type: "new-password" }), true);
    assert.equal(fillsClipboard({ type: "new-password", password: "typed by hand" }), false);
    assert.equal(fillsClipboard({ type: "new-password", email: "ana@example.com" }), false);
    assert.equal(fillsClipboard({ type: "show-password" }), false);
  });

  it("takes the code from a pairing link pasted whole, as on an iPhone's Home Screen, and nothing from a recovery code", () => {
    assert.equal(pairingCode(" https://pond.tail1a2b.ts.net:38099/#pair=aB3_x-9 "), "aB3_x-9");
    assert.equal(pairingCode("ABCDE-FGHJK-LMNPQ-RSTVW-XYZ23"), undefined);
    assert.equal(pairingCode("https://pond.tail1a2b.ts.net:38099/"), undefined);
  });

  it("opens web pages and email drafts, and nothing that runs or reads a file", () => {
    assert.equal(mayOpen("https://lunch.example/"), "page");
    assert.equal(mayOpen("http://localhost:18100/"), "page");
    assert.equal(mayOpen("mailto:ana@example.com?subject=Hi"), "mail");
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "not a url"]) assert.equal(mayOpen(url), false, url);
  });
});
