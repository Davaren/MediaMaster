import assert from "node:assert/strict";
import test from "node:test";
import { parseSearchHub } from "./searchGrammar.js";

test("parseSearchHub photos preset", () => {
  assert.equal(parseSearchHub("photos").kind, "photo");
});

test("parseSearchHub rating and tag", () => {
  const f = parseSearchHub("rating:>=4 tag:vacation beach");
  assert.equal(f.ratingMin, 4);
  assert.deepEqual(f.tagsAny, ["vacation"]);
  assert.equal(f.text, "beach");
});

test("parseSearchHub christmas", () => {
  const f = parseSearchHub("christmas", new Date(Date.UTC(2024, 0, 1)));
  assert.equal(f.dateFrom, Date.UTC(2024, 11, 25));
});
