// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui rend, en guise de texte, les variables d'environnement qu'il a reçues (noms et
// valeurs).
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: JSON.stringify({ ...process.env }),
    pages: 1,
    pagesRead: 1,
    truncated: false,
  }),
);

export {};
