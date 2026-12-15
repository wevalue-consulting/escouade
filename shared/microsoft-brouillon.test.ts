// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  brouillonOutlookEnregistre,
  lireBrouillonOutlook,
} from "./microsoft-brouillon";

// #1543 : le texte que lit le modèle ne change pas ; le fil le relit tel qu'il est écrit.

const LIEN = "<https://outlook.example.test/mail/AAMk-1%3D>";

test("le brouillon enregistré garde le texte que lit le modèle, mot pour mot", () => {
  expect(brouillonOutlookEnregistre(false, LIEN, "AAMk-1=")).toBe(
    `Draft saved in Drafts: ${LIEN} (id: AAMk-1=). It has not been sent: the person reviews and sends it from Outlook.`,
  );
  expect(brouillonOutlookEnregistre(true, LIEN, "AAMk-2=")).toBe(
    `Reply draft saved in Drafts: ${LIEN} (id: AAMk-2=). It has not been sent: the person reviews and sends it from Outlook.`,
  );
  expect(brouillonOutlookEnregistre(false, null, undefined)).toBe(
    "Draft saved in Drafts. It has not been sent: the person reviews and sends it from Outlook.",
  );
  expect(brouillonOutlookEnregistre(true, null, undefined)).toBe(
    "Reply draft saved in Drafts. It has not been sent: the person reviews and sends it from Outlook.",
  );
});

test("chaque forme se relit, avec son lien et sans son identifiant", () => {
  for (const reponse of [false, true])
    for (const lien of [LIEN, null])
      for (const id of ["AAMk-1=", "id (avec) parenthèses", undefined])
        expect(
          lireBrouillonOutlook(brouillonOutlookEnregistre(reponse, lien, id)),
        ).toEqual({ reponse, lien });
});

test("un autre texte n'est pas un brouillon enregistré", () => {
  const phrase = brouillonOutlookEnregistre(false, LIEN, "x");
  expect(lireBrouillonOutlook(`${phrase} Something else.`)).toBeNull();
  expect(lireBrouillonOutlook(`Note. ${phrase}`)).toBeNull();
  // Un lien qui n'est pas celui du connecteur (http, ou nu) n'est pas relu.
  expect(
    lireBrouillonOutlook(
      brouillonOutlookEnregistre(false, "<http://outlook.example.test>", "x"),
    ),
  ).toBeNull();
  expect(
    lireBrouillonOutlook(
      brouillonOutlookEnregistre(false, "https://outlook.example.test", "x"),
    ),
  ).toBeNull();
  // Du texte entre le lien et l'identifiant.
  expect(
    lireBrouillonOutlook(
      `Draft saved in Drafts: ${LIEN} [voir ici](https://ailleurs.test) (id: x). It has not been sent: the person reviews and sends it from Outlook.`,
    ),
  ).toBeNull();
  expect(
    lireBrouillonOutlook(
      "Draft saved in Drafts (id: a\nb). It has not been sent: the person reviews and sends it from Outlook.",
    ),
  ).toBeNull();
});
