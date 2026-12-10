// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { approvalDetails, followedAddress } from "@openbot/shared/tool-name";
import { approvalFields, shownWholeInChat } from "../src/delivery/opentag";

/**
 * Escouade (#819) : la carte d'un lien suivi montre l'adresse qu'il ouvrira.
 *
 * Un lien suivi (`computer_click` sur un lien vers une autre page) s'ouvre comme une navigation
 * (`click`, `server/src/computer/gateway.ts`), et sa carte est celle de `computer_navigate`. Son
 * appel ne porte que `ref` et `snapshotId`, que la carte cache : elle n'avait aucune ligne, et
 * l'adresse n'était que dans sa cible (`target.pageUrl`). Les lignes de la carte la montrent
 * maintenant en premier, dans Escouade comme dans Slack et Teams (`approvalFields`), et la carte
 * de la messagerie la compte pour dire si elle montre tout (`shownWholeInChat`).
 */

const ADRESSE = "https://achats.example.test/commandes/102";
const CLIC = { ref: "e7", snapshotId: 3 };
const cible = (pageUrl: unknown) => ({
  pageUrl,
  element: { ref: "e7", role: "link", name: "PO 102", type: "" },
  snapshotId: 3,
});

test("un lien suivi : une ligne « URL », l'adresse de sa cible, en anglais comme en français", () => {
  for (const language of ["en", "fr"] as const)
    expect(
      approvalDetails(
        CLIC,
        language,
        "computer_navigate",
        undefined,
        cible(ADRESSE),
      ),
    ).toEqual([{ label: "URL", value: ADRESSE }]);
});

test("l'adresse passe avant les autres lignes, et l'appel sans arguments la montre aussi", () => {
  expect(
    approvalDetails(
      { ...CLIC, note: "x" },
      "en",
      "computer_navigate",
      undefined,
      cible(ADRESSE),
    ),
  ).toEqual([
    { label: "URL", value: ADRESSE },
    { label: "Note", value: "x" },
  ]);
  expect(
    approvalDetails(
      undefined,
      "en",
      "computer_navigate",
      undefined,
      cible(ADRESSE),
    ),
  ).toEqual([{ label: "URL", value: ADRESSE }]);
});

test("une adresse qu'un argument montre déjà n'est pas répétée", () => {
  // Une navigation demandée par le modèle.
  expect(
    approvalDetails({ url: ADRESSE }, "fr", "computer_navigate", undefined, {
      pageUrl: ADRESSE,
    }),
  ).toEqual([{ label: "URL", value: ADRESSE }]);
  // Un lien suivi sans conversation : l'action elle-même, avec `targetUrl`.
  expect(
    approvalDetails(
      { ...CLIC, targetUrl: ADRESSE },
      "en",
      "computer_navigate",
      undefined,
      cible(ADRESSE),
    ),
  ).toEqual([{ label: "Target URL", value: ADRESSE }]);
});

test("rien pour une autre action, ni pour une cible sans adresse", () => {
  // Un clic qui reste un clic agit sur la page déjà ouverte : la carte la nomme par son site.
  expect(
    approvalDetails(CLIC, "en", "computer_click", undefined, cible(ADRESSE)),
  ).toEqual([]);
  expect(approvalDetails(CLIC, "en", "computer_navigate")).toEqual([]);
  for (const pageUrl of [undefined, "", "   ", 42])
    expect(
      approvalDetails(
        CLIC,
        "en",
        "computer_navigate",
        undefined,
        cible(pageUrl),
      ),
    ).toEqual([]);
  expect(followedAddress(CLIC, "computer_navigate", ADRESSE)).toBeUndefined();
  expect(followedAddress(CLIC, undefined, cible(ADRESSE))).toBeUndefined();
});

test("la carte Slack et Teams montre la même ligne", () => {
  expect(
    approvalFields(CLIC, "computer_navigate", undefined, cible(ADRESSE)),
  ).toEqual([{ label: "URL", value: ADRESSE }]);
});

test("la carte Slack et Teams ne montre tout que si l'adresse y tient en entier, sans masque", () => {
  expect(
    shownWholeInChat(CLIC, "computer_navigate", undefined, cible(ADRESSE)),
  ).toBe(true);
  // Au-delà de 300 caractères, la carte de la messagerie la couperait.
  const longue = `${ADRESSE}?suivi=${"a".repeat(300)}`;
  expect(
    shownWholeInChat(CLIC, "computer_navigate", undefined, cible(longue)),
  ).toBe(false);
  // Un jeton dans l'adresse serait masqué : la carte ne la montrerait pas telle qu'elle s'ouvre.
  const masquee = "https://achats.example.test/sortie?token=zq81x9t4kd02";
  expect(
    shownWholeInChat(CLIC, "computer_navigate", undefined, cible(masquee)),
  ).toBe(false);
  // Sans la cible, comme avant : l'appel du clic seul tient sur la carte.
  expect(shownWholeInChat(CLIC, "computer_navigate")).toBe(true);
});
