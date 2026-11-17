import assert from "node:assert/strict";
import test from "node:test";
import { parseLibrarySearchInput } from "./parseLibrarySearchInput.js";
import { librarySearchStateToQueryFilter } from "./toQueryFilter.js";
import type { SearchPerson } from "./types.js";

const PEOPLE: SearchPerson[] = [
  { id: "p1", name: "Sarah", photoCount: 10 },
];

test("resolves person names", () => {
  const state = parseLibrarySearchInput("photos of Sarah", { people: PEOPLE });
  assert.deepEqual(state.personIds, ["p1"]);
  assert.equal(state.search, undefined);
});

test("parses nsfw only intent", () => {
  const state = parseLibrarySearchInput("nsfw photos", { people: PEOPLE });
  assert.equal(state.nsfwOnly, true);
});

test("parses kind and limit together", () => {
  const state = parseLibrarySearchInput("most recent 20 videos", { people: PEOPLE });
  assert.equal(state.kind, "video");
  assert.equal(state.resultLimit, 20);
  assert.equal(state.recencyIntent, true);
});

test("parses rating filter", () => {
  const state = parseLibrarySearchInput("photos of Sarah rank 4+", { people: PEOPLE });
  assert.deepEqual(state.personIds, ["p1"]);
  assert.equal(state.minRating, 4);
  assert.equal(state.search, undefined);
});

test("parses alone as mappedPeopleCount 1", () => {
  const state = parseLibrarySearchInput("photos of Sarah alone", { people: PEOPLE });
  assert.equal(state.mappedPeopleCount, 1);
});

test("parses multi-person and as personMatch all", () => {
  const people = [
    { id: "d", name: "Darren", photoCount: 10 },
    { id: "t", name: "Tammara", photoCount: 25 },
  ];
  const state = parseLibrarySearchInput("photos of darren and tammara", { people });
  assert.deepEqual(state.personIds, ["d", "t"]);
  assert.equal(state.personMatch, "all");
});

test("parses multi-person or as personMatch any", () => {
  const people = [
    { id: "d", name: "Darren", photoCount: 10 },
    { id: "t", name: "Tammara", photoCount: 25 },
  ];
  const state = parseLibrarySearchInput("photos of darren or tammara", { people });
  assert.deepEqual(state.personIds, ["d", "t"]);
  assert.equal(state.personMatch, "any");
});

test("maps LibrarySearchState to QueryFilter", () => {
  const state = parseLibrarySearchInput("photos of Sarah rank 4+", { people: PEOPLE });
  const filter = librarySearchStateToQueryFilter(state, PEOPLE);
  assert.deepEqual(filter.personIds, ["p1"]);
  assert.equal(filter.ratingMin, 4);
  assert.equal(filter.kind, "photo");
  assert.deepEqual(filter.peopleAny ?? filter.peopleAll, ["Sarah"]);
});

test("sets disambiguation when name matches multiple people", () => {
  const people = [
    { id: "c1", name: "Chris One", photoCount: 5 },
    { id: "c2", name: "Chris Two", photoCount: 5 },
  ];
  const state = parseLibrarySearchInput("photos of Chris", { people });
  assert.equal(state.personIds, undefined);
  assert.equal(state.personDisambiguation?.query, "Chris");
  assert.deepEqual(state.personDisambiguation?.optionIds, ["c1", "c2"]);
});
