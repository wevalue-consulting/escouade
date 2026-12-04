// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Remplit la voie `reader` du lecteur de PDF du serveur (`extractPdfText`) : `maxPerReader` lectures
 * en cours ou en attente. Une lecture de plus dans cette voie reçoit alors « occupé », pendant
 * qu'une autre voie passe. C'est ce qui montre, de l'extérieur, qu'un appelant nomme bien la voie de
 * sa personne (`PDF_LIMITS` dans `src/documents/pdf-text.ts`).
 *
 * LA PREMIÈRE LECTURE EST LENTE (300 pages pleines, plusieurs centaines de millisecondes) : la voie
 * reste pleine tant qu'elle n'a pas fini, le temps qu'un test fasse passer sa requête par une route,
 * un faux Graph ou un tour complet. Avec des lectures rapides, la voie pourrait se libérer avant, et
 * le test passer par hasard.
 *
 * Attendre la promesse rendue avant la fin du test : les lectures tournent jusqu'au bout.
 */
import { extractPdfText, PDF_LIMITS } from "../../src/documents/pdf-text";
import { pdfFixtures } from "../fixtures/pdf";

export function fillPdfLane(reader: string): Promise<unknown> {
  const slow = pdfFixtures.manyPages(
    PDF_LIMITS.maxPages,
    "Une ligne assez longue pour remplir la page et ralentir sa lecture. ".repeat(
      10,
    ),
  );
  return Promise.all(
    Array.from({ length: PDF_LIMITS.maxPerReader }, (_, index) =>
      extractPdfText(index === 0 ? slow : pdfFixtures.text(), { reader }),
    ),
  );
}
