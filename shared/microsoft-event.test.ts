// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { eventReceipt, outlookEventUrl } from "./microsoft-event";

const host = "outlook.office365.com";
const id = "AAMk/AB+01=";
const item = "AAMk%2FAB%2B01%3D";
const original = `https://${host}/owa/?itemid=${item}&exvsurl=1&path=/calendar/item`;
const current = `https://${host}/calendar/item/${item}`;

test("#1270, rouvrir le même événement dans la version actuelle d’Outlook", () => {
  for (const name of [host, "outlook.live.com"] as const) {
    for (const form of [original, current]) {
      const receipt = eventReceipt(id, form.replace(host, name));
      expect(receipt).toEqual({ id, host: name });
      expect(outlookEventUrl(receipt)).toBe(current.replace(host, name));
    }
  }
});

test("#1270, aucun autre événement, hôte, paramètre ou message libre", () => {
  for (const value of [
    undefined,
    null,
    { webLink: original },
    `Event created: ${original}`,
    original.replace(host, `${host}.example.test`),
    original.replace(host, `${host}@example.test`),
    original.replace("https:", "http:"),
    original.replace(item, "autre"),
    `${original}&itemid=autre`,
    `${current}#autre`,
    `${current}?retour=ailleurs`,
  ]) {
    const receipt = eventReceipt(id, value);
    expect(receipt).toEqual({ id });
    expect(outlookEventUrl(receipt)).toBeUndefined();
  }
  for (const value of [
    undefined,
    {},
    [id],
    "",
    "..",
    "x?y",
    "x%2Fy",
    "x\ny",
    "a".repeat(2049),
  ]) {
    expect(outlookEventUrl({ host, id: value })).toBeUndefined();
    expect(eventReceipt(value, original)).toBeUndefined();
  }
  expect(outlookEventUrl({ host: "example.test", id })).toBeUndefined();
  expect(outlookEventUrl({ id, host, webLink: "https://example.test/" })).toBe(
    current,
  );
});
