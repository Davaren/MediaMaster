import assert from "node:assert/strict";
import test from "node:test";
import { textFromAttributedBody } from "./attributedBody.js";

test("textFromAttributedBody extracts length-prefixed UTF-8 after NSString", () => {
  const text = "Hello from iMessage";
  const blob = Buffer.concat([
    Buffer.from("streamtyped"),
    Buffer.from([0x00, 0x01]),
    Buffer.from("NSString"),
    Buffer.from([0x01, text.length]),
    Buffer.from(text, "utf8"),
    Buffer.from([0x00]),
  ]);
  assert.equal(textFromAttributedBody(blob), text);
});

test("textFromAttributedBody returns null for empty input", () => {
  assert.equal(textFromAttributedBody(null), null);
  assert.equal(textFromAttributedBody(Buffer.alloc(0)), null);
});
