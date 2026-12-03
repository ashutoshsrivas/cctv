import assert from "node:assert/strict";
import test from "node:test";

import { isGesture, resolveClasses } from "../app/lib/classes.ts";

test("the current two-class model maps to sos and thumbs up", () => {
  const roles = resolveClasses(["thumbs up", "sos"]);
  assert.equal(roles.sos, "sos");
  assert.equal(roles.thumb, "thumbs up");
  assert.equal(roles.neutral, null);
  assert.deepEqual(roles.ordered, [
    { label: "sos", role: "sos" },
    { label: "thumbs up", role: "clear" },
  ]);
});

test("a third background class is recognised and listed last", () => {
  const roles = resolveClasses(["thumbs up", "sos", "background"]);
  assert.equal(roles.sos, "sos");
  assert.equal(roles.thumb, "thumbs up");
  assert.equal(roles.neutral, "background");
  assert.deepEqual(roles.ordered.map((c) => c.label), ["sos", "thumbs up", "background"]);
  assert.equal(roles.ordered.at(-1)?.role, "neutral");
});

test("the neutral class is found wherever it sits in labels.txt", () => {
  const roles = resolveClasses(["nothing", "thumbs up", "sos"]);
  assert.equal(roles.sos, "sos");
  assert.equal(roles.thumb, "thumbs up");
  assert.equal(roles.neutral, "nothing");
});

test("other wordings for the neutral class still match", () => {
  for (const word of ["Background", "no gesture", "empty room", "neutral", "idle"]) {
    const roles = resolveClasses(["thumbs up", "sos", word]);
    assert.equal(roles.neutral, word, `expected ${word} to read as neutral`);
  }
});

test("a leftover class with an unrecognised name is still treated as neutral", () => {
  const roles = resolveClasses(["thumbs up", "sos", "class 3"]);
  assert.equal(roles.neutral, "class 3");
  assert.equal(roles.ordered.at(-1)?.role, "neutral");
});

test("extra classes beyond the third all count as neutral", () => {
  const roles = resolveClasses(["thumbs up", "sos", "background", "walking past"]);
  assert.equal(roles.neutral, "background");
  assert.deepEqual(
    roles.ordered.filter((c) => c.role === "neutral").map((c) => c.label),
    ["background", "walking past"],
  );
});

test("renamed gesture classes are matched on wording", () => {
  const roles = resolveClasses(["ok sign", "help me", "background"]);
  assert.equal(roles.sos, "help me");
  assert.equal(roles.thumb, "ok sign");
  assert.equal(roles.neutral, "background");
});

test("unhinted gesture classes fall back to Teachable Machine's export order", () => {
  const roles = resolveClasses(["class a", "class b"]);
  assert.equal(roles.thumb, "class a");
  assert.equal(roles.sos, "class b");
  assert.equal(roles.neutral, null);
});

test("no class is ever given two roles", () => {
  const roles = resolveClasses(["thumbs up", "sos", "background"]);
  const used = [roles.sos, roles.thumb, roles.neutral].filter(Boolean);
  assert.equal(new Set(used).size, used.length);
  assert.equal(new Set(roles.ordered.map((c) => c.label)).size, roles.ordered.length);
});

test("isGesture separates the acted-on classes from the rest", () => {
  const roles = resolveClasses(["thumbs up", "sos", "background"]);
  assert.equal(isGesture("sos", roles), true);
  assert.equal(isGesture("thumbs up", roles), true);
  assert.equal(isGesture("background", roles), false);
});
