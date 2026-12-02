import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { notificationOf } from "./push-shown.ts";

describe("a notification of the Pond's", () => {
  it("shows what the Pond sent, in place of an earlier one about the same", () => {
    assert.deepEqual(notificationOf('{"title":"Disk","body":"3% free.","tag":"pond:Disk"}'), { title: "Disk", options: { body: "3% free.", tag: "pond:Disk", icon: "icon.png" } });
  });

  it("still shows something for what it can't read, since a browser wants every push shown", () => {
    for (const data of [undefined, "", "hello", "7", "null", '{"title":7}']) assert.deepEqual(notificationOf(data), { title: "Your Pond", options: { body: "Open Mayfly to see what it needs.", icon: "icon.png" } }, String(data));
  });
});
