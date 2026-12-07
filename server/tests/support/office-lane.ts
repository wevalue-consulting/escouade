// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : remplit la voie `reader` du lecteur de documents du serveur
 * (`extractOfficeText`) : `maxPerReader` lectures en cours ou en attente. Une lecture de plus dans
 * cette voie reçoit alors « occupé », pendant qu'une autre voie passe. C'est ce qui montre, de
 * l'extérieur, qu'un appelant nomme bien la voie de sa personne. Le pendant de `pdf-lane.ts`.
 *
 * LA PREMIÈRE LECTURE EST LENTE : 40 Mo de paragraphes vides, que l'archive tient en quelques
 * dizaines de kilo-octets, à analyser jusqu'au bout. La voie reste pleine le temps qu'un test fasse
 * passer sa requête par une route ou un faux connecteur.
 *
 * Attendre la promesse rendue avant la fin du test : les lectures tournent jusqu'au bout.
 */
import {
  extractOfficeText,
  OFFICE_LIMITS,
} from "../../src/documents/office-text";
import { docx, wp } from "../fixtures/office";

export function fillOfficeLane(reader: string): Promise<unknown> {
  const slow = docx("<w:p/>".repeat(7 * 1024 * 1024));
  const quick = docx(wp("x"));
  return Promise.all(
    Array.from({ length: OFFICE_LIMITS.maxPerReader }, (_, index) =>
      extractOfficeText(index === 0 ? slow : quick, { reader }),
    ),
  );
}
