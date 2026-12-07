// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Escouade (#571) : un enfant qui ment sur ce qu'il a lu. Le mensonge est choisi par le test, écrit
// après la signature d'une archive : `PK\x03\x04lie:<mensonge>`. Chaque réponse tient sous le
// plafond de sortie : c'est la vérification de la réponse, et elle seule, qui doit la rejeter.
const lie = (await Bun.stdin.text()).split("lie:")[1]?.trim() ?? "";
const limits = JSON.parse(process.argv[2] ?? "{}") as { maxCharacters: number };
const answers: Record<string, unknown> = {
  characters: {
    ok: true,
    format: "docx",
    text: "x".repeat(limits.maxCharacters + 1),
    truncated: false,
  },
  format: { ok: true, format: "xlsx", text: "x", truncated: false },
  truncated: {
    ok: true,
    format: "docx",
    text: "x",
    truncated: { readPercent: 101 },
  },
  refusal: { ok: false, reason: "busy" },
  shape: { ok: true, format: "docx", text: 42, truncated: false },
};
await Bun.write(Bun.stdout, JSON.stringify(answers[lie] ?? {}));

export {};
