// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { approvalDetails } from "@openbot/shared/tool-name";
import { approvalFields } from "../src/delivery/opentag";

/**
 * Escouade (#493, relevé par la PR 477) : l'intitulé d'une ligne de ce qu'une validation enverrait
 * est tiré du nom de l'argument. La table des sigles (« URL », « ID ») était lue sans
 * `Object.hasOwn` : un argument nommé `constructor` prenait pour intitulé le texte d'une fonction
 * de JavaScript, « Function Object() { [native code] } », sur la carte comme sur Slack et Teams.
 * Un nom qui est aussi celui d'une propriété héritée garde un intitulé tiré de son nom.
 */

/**
 * Les arguments tels qu'ils arrivent d'un appel d'outil : du JSON, où `__proto__` est un nom
 * d'argument comme un autre, et non le prototype de l'objet.
 */
const args = JSON.parse(
  '{"constructor":"a","toString":"b","__proto__":"c","hasOwnProperty":"d","valueOf":"e","url":"https://exemple.test","id":"42"}',
);

const ATTENDU = [
  { label: "Constructor", value: "a" },
  { label: "To string", value: "b" },
  { label: "Proto", value: "c" },
  { label: "Has own property", value: "d" },
  { label: "Value of", value: "e" },
  // Les sigles de la table restent en capitales.
  { label: "URL", value: "https://exemple.test" },
  { label: "ID", value: "42" },
];

test("un argument nommé comme une propriété héritée garde un intitulé tiré de son nom", () => {
  expect(approvalDetails(args)).toEqual(ATTENDU);
  for (const { label } of approvalDetails(args))
    expect(label).not.toMatch(/function|native code/i);
});

test("en français aussi, pour une application comme pour un outil du produit", () => {
  expect(approvalDetails(args, "fr", "microsoft-365/upload_file")).toEqual(
    ATTENDU,
  );
  expect(
    approvalDetails(args, "fr", "computer_type").map(({ label }) => label),
  ).toEqual([
    "Constructor",
    "To string",
    "Proto",
    "Has own property",
    "Value of",
    "URL",
    "ID",
  ]);
});

test("la carte Slack et Teams reprend les mêmes intitulés", () => {
  expect(approvalFields(args).map(({ label }) => label)).toEqual(
    ATTENDU.map(({ label }) => label),
  );
});
