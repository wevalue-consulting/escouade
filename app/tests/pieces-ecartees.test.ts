// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, describe, expect, test } from "bun:test";
import type { PieceEcartee } from "@openbot/shared/pieces-ecartees";
import { avisPiecesEcartees } from "@/lib/copilot/pieces-ecartees";
import { setLocale } from "@/lib/i18n";

const dire = (
  pieces: PieceEcartee[],
  total = pieces.reduce((somme, piece) => somme + piece.nombre, 0),
  place: "subject" | "conversation" = "subject",
) => avisPiecesEcartees({ pieces, total, limitBytes: 32 * 1024 * 1024 }, place);

afterEach(() => setLocale("en"));

describe("l'avis des pièces jointes qui ne partent plus (#1838)", () => {
  test("une pièce : son nom, la raison et quoi faire", () => {
    setLocale("fr");
    expect(dire([{ nom: "plan-1.png", nombre: 1 }])).toBe(
      "Ce sujet dépasse 32 Mo de pièces jointes : le collègue IA ne reçoit plus « plan-1.png ». Pour en reparler, joignez-la de nouveau, ou commencez un nouveau sujet avec les seules pièces utiles.",
    );
  });

  test("plusieurs : trois noms au plus, et le compte de celles qui sont plus haut", () => {
    setLocale("fr");
    const trois = ["c.png", "d.png", "e.png"].map((nom) => ({
      nom,
      nombre: 1,
    }));
    const suite =
      "Pour en reparler, joignez de nouveau celles qu'il vous faut, ou commencez un nouveau sujet avec les seules pièces utiles.";
    expect(dire(trois)).toBe(
      `Ce sujet dépasse 32 Mo de pièces jointes : le collègue IA ne reçoit plus « c.png », « d.png » et « e.png ». ${suite}`,
    );
    expect(dire(trois, 4)).toContain(
      "« c.png », « d.png », « e.png » et une autre plus haut dans le sujet.",
    );
    expect(dire(trois, 9)).toContain(
      "« c.png », « d.png », « e.png » et 6 autres plus haut dans le sujet.",
    );
  });

  test("quand une pièce du même nom est partie, le conseil reste, vrai que ce soit la même ou une autre", () => {
    setLocale("fr");
    expect(dire([{ nom: "plan-1.png", nombre: 1, precedent: true }])).toBe(
      "Ce sujet dépasse 32 Mo de pièces jointes : le collègue IA ne reçoit plus « plan-1.png » (envoi précédent). Si votre question porte sur cet envoi, joignez le fichier de nouveau, ou commencez un nouveau sujet avec les seules pièces utiles.",
    );
    // Des captures collées, toutes différentes, portent toutes ce nom.
    expect(dire([{ nom: "image.png", nombre: 2, precedent: true }])).toBe(
      "Ce sujet dépasse 32 Mo de pièces jointes : le collègue IA ne reçoit plus « image.png » (2 envois précédents). Si votre question porte sur l'un de ces envois, joignez le fichier de nouveau, ou commencez un nouveau sujet avec les seules pièces utiles.",
    );
    setLocale("en");
    expect(dire([{ nom: "image.png", nombre: 2, precedent: true }])).toBe(
      'This topic has more than 32 MB of attachments: the Bot no longer receives "image.png" (2 sent earlier). If your question is about one of those earlier files, attach it again, or start a new topic with only the files you need.',
    );
    setLocale("fr");
    // Une pièce sans homonyme manque aussi : le conseil porte sur elle.
    expect(
      dire([
        { nom: "plan-2.png", nombre: 1 },
        { nom: "image.png", nombre: 3, precedent: true },
      ]),
    ).toBe(
      "Ce sujet dépasse 32 Mo de pièces jointes : le collègue IA ne reçoit plus « plan-2.png » et « image.png » (3 envois précédents). Pour en reparler, joignez de nouveau celles qu'il vous faut, ou commencez un nouveau sujet avec les seules pièces utiles.",
    );
  });

  test("des pièces de même nom, ou sans nom, sont comptées", () => {
    setLocale("fr");
    expect(dire([{ nom: "image.png", nombre: 2 }])).toContain(
      "« image.png » (2 fichiers).",
    );
    expect(dire([{ nombre: 1 }])).toContain("une pièce sans nom.");
    expect(dire([{ nombre: 2 }])).toContain("2 pièces sans nom.");
  });

  test("dans la conversation d'une tâche confiée, pas de nouveau sujet à commencer", () => {
    setLocale("fr");
    expect(dire([{ nom: "a.pdf", nombre: 1 }], 1, "conversation")).toBe(
      "Cette conversation dépasse 32 Mo de pièces jointes : le collègue IA ne reçoit plus « a.pdf ». Pour en reparler, joignez-la de nouveau.",
    );
  });

  test("en anglais", () => {
    expect(
      dire(
        [
          { nom: "a.png", nombre: 1 },
          { nom: "b.png", nombre: 1, precedent: true },
        ],
        3,
      ),
    ).toBe(
      'This topic has more than 32 MB of attachments: the Bot no longer receives "a.png", "b.png" (sent earlier), and one more above. To discuss them, attach the ones you need again, or start a new topic with only the files you need.',
    );
  });
});
