import assert from "node:assert/strict";
import test from "node:test";

import { initialAlarmState, step, type AlarmEvent, type Frame, type RuleConfig } from "../app/lib/alarmRule.ts";

const config: RuleConfig = {
  sosLabel: "sos",
  thumbLabel: "thumbs up",
  threshold: 0.9,
  hold: 3,
};

const sos = (confidence = 0.99): Frame => ({ label: "sos", confidence });
const thumb = (confidence = 0.99): Frame => ({ label: "thumbs up", confidence });

/** Feed frames in order, collecting the events they produced. */
function run(frames: Frame[], state = initialAlarmState) {
  const events: AlarmEvent[] = [];
  for (const frame of frames) {
    const result = step(state, frame, config);
    state = result.state;
    if (result.event) events.push(result.event);
  }
  return { state, events };
}

test("a confident SOS held for the hold count raises the alarm", () => {
  const { state, events } = run([sos(), sos(), sos()]);
  assert.equal(state.alarming, true);
  assert.deepEqual(events, ["raise"]);
});

test("an SOS short of the hold count does not raise the alarm", () => {
  const { state, events } = run([sos(), sos()]);
  assert.equal(state.alarming, false);
  assert.deepEqual(events, []);
});

test("a broken streak has to start over", () => {
  const { state, events } = run([sos(), sos(), thumb(), sos(), sos()]);
  assert.equal(state.alarming, false);
  assert.deepEqual(events, []);
});

test("low-confidence SOS frames never raise the alarm", () => {
  const { state } = run([sos(0.6), sos(0.7), sos(0.89), sos(0.5)]);
  assert.equal(state.alarming, false);
});

test("only a thumbs up clears the alarm", () => {
  const raised = run([sos(), sos(), sos()]).state;
  assert.equal(raised.alarming, true);

  // More SOS, and low-confidence thumbs up, leave the buzzer sounding.
  const stubborn = run([sos(), sos(), sos(), sos(), thumb(0.5), thumb(0.8)], raised);
  assert.equal(stubborn.state.alarming, true);
  assert.deepEqual(stubborn.events, []);

  const cleared = run([thumb(), thumb(), thumb()], stubborn.state);
  assert.equal(cleared.state.alarming, false);
  assert.deepEqual(cleared.events, ["clear"]);
});

test("a thumbs up with no alarm sounding does nothing", () => {
  const { state, events } = run([thumb(), thumb(), thumb(), thumb()]);
  assert.equal(state.alarming, false);
  assert.deepEqual(events, []);
});

test("the alarm can be raised again after being cleared", () => {
  const { state, events } = run([
    sos(), sos(), sos(),       // raise
    thumb(), thumb(), thumb(), // clear
    sos(), sos(), sos(),       // raise again
  ]);
  assert.equal(state.alarming, true);
  assert.deepEqual(events, ["raise", "clear", "raise"]);
});

test("clearing needs the full hold, not leftover credit from before the alarm", () => {
  // Two thumbs frames, then the alarm fires, then a single thumbs frame.
  const { state, events } = run([
    thumb(), thumb(),
    sos(), sos(), sos(),
    thumb(),
  ]);
  assert.equal(state.alarming, true);
  assert.deepEqual(events, ["raise"]);
  assert.equal(state.thumbStreak, 1);
});

test("an unknown label breaks both streaks", () => {
  const { state } = run([sos(), sos(), { label: "something else", confidence: 1 }]);
  assert.equal(state.sosStreak, 0);
  assert.equal(state.thumbStreak, 0);
  assert.equal(state.alarming, false);
});

/* --- with a three-class model (thumbs up / sos / background) -------------- */

const nothing = (confidence = 0.99): Frame => ({ label: "background", confidence });

test("a background frame breaks a forming SOS streak", () => {
  const { state, events } = run([sos(), sos(), nothing(), sos(), sos()]);
  assert.equal(state.alarming, false);
  assert.deepEqual(events, []);
});

test("a confident background class never clears a sounding alarm", () => {
  const raised = run([sos(), sos(), sos()]).state;
  const held = run([nothing(), nothing(), nothing(), nothing(), nothing()], raised);
  assert.equal(held.state.alarming, true);
  assert.deepEqual(held.events, []);
});

test("an empty scene between the SOS and the thumbs up changes nothing", () => {
  const { state, events } = run([
    sos(), sos(), sos(),          // raise
    nothing(), nothing(),         // the person lowers their hand
    thumb(), thumb(), thumb(),    // clear
  ]);
  assert.equal(state.alarming, false);
  assert.deepEqual(events, ["raise", "clear"]);
});

test("background frames interrupting a clear mean starting the hold again", () => {
  const raised = run([sos(), sos(), sos()]).state;
  const { state, events } = run(
    [thumb(), thumb(), nothing(), thumb(), thumb()],
    raised,
  );
  assert.equal(state.alarming, true);
  assert.deepEqual(events, []);
  assert.equal(state.thumbStreak, 2);
});
