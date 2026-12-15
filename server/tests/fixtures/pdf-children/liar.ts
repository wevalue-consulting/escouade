// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui annonce un succès hors des limites qu'on lui a données. Le mensonge est choisi par le
// « PDF » reçu (`%PDF-lie:<nom>`), et il est assez court pour passer sous le plafond de sortie : seule
// la vérification de la réponse peut le rejeter.
const limits = JSON.parse(process.argv[2] ?? "{}") as {
  maxCharacters: number;
  maxPages: number;
};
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
  // Escouade (#1591) : une page sans texte que l'enfant n'a pas lue.
  "without-text-beyond": {
    ok: true,
    text: "x",
    pages: 3,
    pagesRead: 2,
    truncated: "characters",
    pagesWithoutText: [3],
  },
  // Des pages sans texte dans le désordre.
  "without-text-unsorted": {
    ok: true,
    text: "x",
    pages: 3,
    pagesRead: 3,
    truncated: false,
    pagesWithoutText: [3, 2],
  },
  // Toutes les pages lues sans texte : un tel PDF est refusé comme scanné, il n'est pas « lu ».
  "without-text-all": {
    ok: true,
    text: "x",
    pages: 2,
    pagesRead: 2,
    truncated: false,
    pagesWithoutText: [1, 2],
  },
  // Pas une liste de numéros de page.
  "without-text-shape": {
    ok: true,
    text: "x",
    pages: 2,
    pagesRead: 2,
    truncated: false,
    pagesWithoutText: ["2"],
  },
  // Un refus que l'enfant n'a pas le droit de donner : c'est au parent de dire « trop gros ».
  refusal: { ok: false, reason: "too-large" },
  // Escouade (#108) : un PDF scanné de plus de pages que l'enfant n'a le droit d'en lire. Ce nombre
  // ouvrirait l'OCR pour un PDF dont la fin n'a pas été lue.
  "scanned-beyond-pages": {
    ok: false,
    reason: "scanned",
    pages: limits.maxPages + 1,
  },
  // Le même, tout juste dans la limite : il est cru.
  "scanned-within-pages": {
    ok: false,
    reason: "scanned",
    pages: limits.maxPages,
  },
};
await Bun.write(Bun.stdout, JSON.stringify(lies[lie] ?? {}));

export {};
