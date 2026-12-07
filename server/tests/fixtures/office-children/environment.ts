// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Escouade (#571) : un enfant qui rend, en guise de texte, les variables d'environnement qu'il a
// reçues (noms et valeurs), dans la forme d'une lecture de document.
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    format: "docx",
    text: JSON.stringify({ ...process.env }),
    truncated: false,
  }),
);

export {};
