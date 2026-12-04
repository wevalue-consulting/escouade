// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui rend, en guise de texte, les noms des variables d'environnement qu'il a reçues.
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: JSON.stringify(Object.keys(process.env)),
    pages: 1,
    pagesRead: 1,
    truncated: false,
  }),
);

export {};
