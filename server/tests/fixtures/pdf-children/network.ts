// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui ferme le réseau comme le vrai, puis essaie quand même : il rend « fermé » si l'appel
// a été refusé par la coupure, « ouvert » s'il est parti (même vers un port fermé).
import { closeTheNetwork } from "../../../src/documents/pdf-child-sandbox";

closeTheNetwork();
let verdict = "ouvert";
try {
  await fetch("http://127.0.0.1:9/");
} catch (error) {
  if ((error as Error).message === "Pas de réseau dans la lecture d'un PDF.")
    verdict = "fermé";
}
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: verdict,
    pages: 1,
    pagesRead: 1,
    truncated: false,
  }),
);
