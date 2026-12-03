import assert from "node:assert/strict";
import test from "node:test";
import { deliverClaimedCard, remainingCardAttempts } from "../supabase/functions/_shared/discovery-delivery.ts";
import { deliveryProblemText, discoveryHealthText, emptyDiscoveryOutcome } from "../supabase/functions/_shared/scout-policy.ts";
import { AmbiguousTelegramError } from "../supabase/functions/_shared/telegram.ts";

test("failed and uncertain sends both consume a slot in the run's five-card limit", () => {
  assert.equal(remainingCardAttempts(5, 2, { deliveryFailed: 1, deliveryUnknown: 1 }), 1);
  assert.equal(remainingCardAttempts(5, 2, { deliveryFailed: 1, deliveryUnknown: 2 }), 0);
  assert.equal(remainingCardAttempts(5, 0, { deliveryFailed: 0, deliveryUnknown: 5 }), 0);
});

test("definite failure and uncertain delivery are recorded separately, each with one send", async () => {
  for (const scenario of [
    { issue: new Error("Telegram rejected the card"), status: "failed" },
    { issue: new AmbiguousTelegramError("Timeout after sending"), status: "unknown" },
  ]) {
    let sends = 0;
    const writes: unknown[][] = [];
    const result = await deliverClaimedCard(() => {
      sends += 1;
      return Promise.reject(scenario.issue);
    }, (...args) => { writes.push(args); return Promise.resolve(); });
    assert.equal(sends, 1);
    assert.deepEqual(result, { status: scenario.status, recorded: true });
    assert.deepEqual(writes, [[scenario.status, null, scenario.issue.message]]);
  }
});

test("a confirmed Telegram send counts as sent even if its database write fails", async () => {
  let sends = 0;
  const writes: unknown[][] = [];
  const result = await deliverClaimedCard(() => {
    sends += 1;
    return Promise.resolve(27);
  }, (...args) => {
    writes.push(args);
    return Promise.reject(new Error("Test database unavailable"));
  });
  assert.deepEqual(result, { status: "sent", recorded: false });
  assert.deepEqual(writes, [["sent", 27, null]]);
  assert.equal(sends, 1);
});

test("scheduled reports explain delivery failures before mentioning previously seen matches", () => {
  assert.equal(emptyDiscoveryOutcome({ deliveryFailed: 1 }, 1, 6), "Telegram could not send 1 card. Waiting to send: 1.");
  assert.equal(emptyDiscoveryOutcome({}, 2, 0), "Waiting to send: 2.");
  assert.match(emptyDiscoveryOutcome({ deliveryUnknown: 2 }, 0, 0), /unconfirmed for 2 cards.*retry is off/);
  assert.match(emptyDiscoveryOutcome({}, 0, 6), /6 matches were already seen/);
  assert.match(emptyDiscoveryOutcome({}, 0, 0), /No new suitable opportunities/);
});

test("health reports send problems independently from search problems and handles older runs", () => {
  const time = "2026-12-02T03:00:00Z";
  const metrics = { sent: 1, queued: 1, deliveryFailed: 1, deliveryUnknown: 2, deliveryRecordErrors: 1 };
  const health = discoveryHealthText({
    id: "fake", scheduled: true, status: "partial", started_at: time, finished_at: time, metrics, error_message: null,
  }, new Date(time));
  assert.match(health, /Cards sent: 1. Waiting to send: 1/);
  assert.match(health, /Telegram could not send 1 card/);
  assert.match(health, /unconfirmed for 2 cards/);
  assert.match(health, /Could not record 1 delivery result/);
  assert.equal(deliveryProblemText({ sent: 2 }), "");
});
