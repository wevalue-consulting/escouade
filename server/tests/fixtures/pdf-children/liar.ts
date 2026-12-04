// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui annonce un succès hors des limites qu'on lui a données. Le mensonge est choisi par le
// « PDF » reçu (`%PDF-lie:<nom>`), et il est assez court pour passer sous le plafond de sortie : seule
// la vérification de la réponse peut le rejeter.
const limits = JSON.parse(process.argv[2] ?? "{}") as { maxCharacters: number };
const lie = (await Bun.stdin.text()).replace(/^%PDF-lie:/, "").trim();
const lies: Record<string, unknown> = {
  // Un caractère de plus que permis.
  characters: {
    ok: true,
    text: "x".repeat(limits.maxCharacters + 1),
    pages: 1,
    pagesRead: 1,
    truncated: false,
  },
  // Plus de pages lues que le PDF n'en a.
  pages: { ok: true, text: "x", pages: 1, pagesRead: 5, truncated: false },
  // Une coupe qui n'existe pas.
  truncated: {
    ok: true,
    text: "x",
    pages: 1,
    pagesRead: 1,
    truncated: "everything",
  },
  // Un refus que l'enfant n'a pas le droit de donner : c'est au parent de dire « trop gros ».
  refusal: { ok: false, reason: "too-large" },
};
await Bun.write(Bun.stdout, JSON.stringify(lies[lie] ?? {}));

export {};
