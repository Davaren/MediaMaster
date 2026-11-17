import assert from "node:assert/strict";
import test from "node:test";
import { libraryFilter, parseSearchHub } from "./searchGrammar.js";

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

test("parseSearchHub does not invent peopleAny from of-clauses", () => {
  const f = parseSearchHub("photos of darren downtain");
  assert.equal(f.peopleAny, undefined);
});

const now = new Date(Date.UTC(2026, 5, 1));

test("libraryFilter rated photos and last year", () => {
  const rated = libraryFilter("Find images rated 5", now);
  assert.equal(rated.kind, "photo");
  assert.equal(rated.ratingMin, 5);
  assert.equal(rated.ratingMax, 5);
  const last = libraryFilter("Videos from last year", now);
  assert.equal(last.kind, "video");
  assert.equal(new Date(last.dateFrom!).getUTCFullYear(), 2025);
});

test("libraryFilter resolves person ids when people provided", () => {
  const people = [{ id: "d1", name: "Darren Downtain", photoCount: 12 }];
  const filter = libraryFilter("photos of Darren Downtain", { people, now });
  assert.deepEqual(filter.personIds, ["d1"]);
  assert.equal(filter.kind, "photo");
  assert.equal(filter.text, undefined);
});

test("libraryFilter lowercase person query resolves via NL", () => {
  const people = [{ id: "d1", name: "Darren Downtain", photoCount: 12 }];
  const filter = libraryFilter("photos of darren downtain", { people, now });
  assert.deepEqual(filter.personIds, ["d1"]);
  assert.equal(filter.kind, "photo");
  assert.equal(filter.text, undefined);
});

test("libraryFilter parses rank 4+ and alone", () => {
  const people = [{ id: "s1", name: "Sarah", photoCount: 3 }];
  const filter = libraryFilter("photos of Sarah alone rank 4+", { people, now });
  assert.deepEqual(filter.personIds, ["s1"]);
  assert.equal(filter.ratingMin, 4);
  assert.equal(filter.alone, true);
  assert.equal(filter.mappedPeopleCount, 1);
});

test("libraryFilter bare person name keeps text for broad search", () => {
  const people = [{ id: "b1", name: "Barbie", photoCount: 4 }];
  const filter = libraryFilter("Barbie", { people, now });
  assert.deepEqual(filter.personIds, ["b1"]);
  assert.equal(filter.text?.toLowerCase(), "barbie");
});

test("libraryFilter photos of person stays people-only without text", () => {
  const people = [{ id: "b1", name: "Barbie", photoCount: 4 }];
  const filter = libraryFilter("photos of Barbie", { people, now });
  assert.deepEqual(filter.personIds, ["b1"]);
  assert.equal(filter.text, undefined);
});

test("libraryFilter unresolved bare text becomes filter.text", () => {
  const filter = libraryFilter("sunset", { people: [], now });
  assert.equal(filter.personIds, undefined);
  assert.equal(filter.text?.toLowerCase(), "sunset");
});
