// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  brouillonEnregistre,
  courrielAbsent,
  courrielDeplace,
  lireBrouillonEnregistre,
  lireCourrielAbsent,
  lireCourrielDeplace,
  NOM_NETTOYE,
} from "./messagerie-ecriture";

// #1542 : le texte que lit le modèle ne change pas ; le fil le relit tel qu'il est écrit.

test("le brouillon enregistré garde le texte que lit le modèle, et se relit", () => {
  expect(brouillonEnregistre("Brouillons", false, 12, 2)).toBe(
    "Draft saved in Brouillons (uid 12), to 2 recipient(s). It is NOT sent: the person reviews and sends it from their own mail client.",
  );
  expect(brouillonEnregistre("X", true, undefined, 1)).toBe(
    `Draft saved in X [${NOM_NETTOYE}], to 1 recipient(s). It is NOT sent: the person reviews and sends it from their own mail client.`,
  );
  expect(
    lireBrouillonEnregistre(brouillonEnregistre("Brouillons", false, 12, 2)),
  ).toEqual({ dossier: "Brouillons", nettoye: false, destinataires: 2 });
  expect(
    lireBrouillonEnregistre(brouillonEnregistre("X", true, undefined, 1)),
  ).toEqual({ dossier: "X", nettoye: true, destinataires: 1 });
  expect(lireBrouillonEnregistre("Draft saved in Drafts.")).toBeNull();
});

test("le déplacement et l'absence gardent leur texte, et se relisent", () => {
  expect(courrielDeplace(3, "INBOX", "Archives")).toBe(
    "Moved the message with uid 3 from INBOX to Archives.",
  );
  expect(courrielAbsent(3, "INBOX")).toBe(
    "There is no message with uid 3 in INBOX, so nothing was moved.",
  );
  expect(lireCourrielDeplace(courrielDeplace(3, "INBOX", "Archives"))).toEqual({
    uid: "3",
    dossier: "INBOX",
    destination: "Archives",
  });
  // Deux découpes possibles : aucune n'est choisie.
  expect(lireCourrielDeplace(courrielDeplace(3, "A to B", "C"))).toBeNull();
  expect(lireCourrielAbsent(courrielAbsent(3, "INBOX"))).toEqual({
    uid: "3",
    dossier: "INBOX",
  });
});
