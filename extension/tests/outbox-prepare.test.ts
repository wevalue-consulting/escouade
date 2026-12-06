// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// prepareOutboxEvent on its own: the form in which the keeper (offscreen/keeper.ts) stores every event of a recording.
// Escouade (#139) took the transport away, and with it the suite that went through this function on the way to the
// gateway: these tests read it directly.
import { expect, test } from "bun:test";
import {
  type CapturedEvent,
  type JsonValue,
  MAX_EVENT_BYTES,
  MAX_TIMESTAMP_MS,
} from "@openbot/shared/recorder-masking";
import { prepareOutboxEvent } from "../src/offscreen/outbox";

const QUEUED_AT = 1_700_000_000_000;

const event = (
  value: JsonValue,
  over: Partial<CapturedEvent> = {},
): CapturedEvent => ({
  type: "CUSTOM",
  name: "recorder.click",
  timestamp: 1_699_999_999_000,
  value,
  ...over,
});

const bytesOf = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;

test("a record value keeps its fields with its seq, its timestamp, and the bytes it is stored in", () => {
  const prepared = prepareOutboxEvent(
    event({ label: "Save", count: 2 }),
    7,
    QUEUED_AT,
  );
  expect(prepared).not.toBeNull();
  expect(prepared?.event).toEqual({
    type: "CUSTOM",
    name: "recorder.click",
    timestamp: 1_699_999_999_000,
    value: { label: "Save", count: 2, seq: 7 },
  });
  expect(prepared?.bytes).toBe(bytesOf(prepared?.event));
});

test("a value that is not a record, or a record with a seq of its own, is wrapped under data", () => {
  expect(
    prepareOutboxEvent(event(["a", 1]), 3, QUEUED_AT)?.event.value,
  ).toEqual({ data: ["a", 1], seq: 3 });
  expect(prepareOutboxEvent(event("text"), 4, QUEUED_AT)?.event.value).toEqual({
    data: "text",
    seq: 4,
  });
  expect(
    prepareOutboxEvent(event({ seq: 99, label: "own" }), 5, QUEUED_AT)?.event
      .value,
  ).toEqual({ data: { seq: 99, label: "own" }, seq: 5 });
});

test("the name is cut to 200 code points, never in the middle of one", () => {
  const prepared = prepareOutboxEvent(
    event({}, { name: "😀".repeat(250) }),
    1,
    QUEUED_AT,
  );
  expect(prepared?.event.name).toBe("😀".repeat(200));
});

test("an impossible timestamp is replaced by when the event was queued", () => {
  for (const timestamp of [0, -1, Number.NaN, MAX_TIMESTAMP_MS + 1])
    expect(
      prepareOutboxEvent(event({}, { timestamp }), 1, QUEUED_AT)?.event
        .timestamp,
    ).toBe(QUEUED_AT);
  expect(
    prepareOutboxEvent(event({}, { timestamp: MAX_TIMESTAMP_MS }), 1, QUEUED_AT)
      ?.event.timestamp,
  ).toBe(MAX_TIMESTAMP_MS);
});

test("no NUL and no lone surrogate is stored, in a value or in a key", () => {
  const prepared = prepareOutboxEvent(
    event({ "k\u0000ey": "a\u0000b\uD800c" }, { name: "n\uDC00" }),
    1,
    QUEUED_AT,
  );
  expect(prepared?.event.name).toBe("n�");
  expect(prepared?.event.value).toEqual({ "k�ey": "a�b�c", seq: 1 });
});

test("an oversize event is trimmed to fit, and keeps its seq", () => {
  const prepared = prepareOutboxEvent(
    event({ url: "https://crm.example.test/deals", note: "x".repeat(40_000) }),
    8,
    QUEUED_AT,
  );
  expect(prepared).not.toBeNull();
  expect(prepared?.bytes).toBeLessThanOrEqual(MAX_EVENT_BYTES);
  expect(prepared?.event.value).toEqual({
    trimmed: true,
    url: "https://crm.example.test/deals",
    seq: 8,
  });
});

test("an event still too large once trimmed is not kept", () => {
  const url = `https://crm.example.test/${"deal/".repeat(4_000)}`;
  expect(prepareOutboxEvent(event({ url }), 1, QUEUED_AT)).toBeNull();
});
