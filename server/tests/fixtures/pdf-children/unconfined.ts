// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Escouade (#609) : un enfant dont l'isolement échoue, sur tout système. Il appelle la vraie
// fermeture (`closeTheNetwork`) avec un isolement qui lève, comme `confineTheReader` sur un noyau
// sans Landlock. Il ne doit jamais arriver plus loin : s'il y arrive, il lit son entrée et rend un
// texte, que le test ne doit pas voir. Il sert au lanceur des PDF comme à celui des documents.
import { closeTheNetwork } from "../../../src/documents/pdf-child-sandbox";

closeTheNetwork(() => {
  throw new Error(
    "Isolement de la lecture impossible : Landlock absent de ce noyau (errno 38).",
  );
});

const lu = await Bun.stdin.text();
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: `lu sans isolement : ${lu.length} octets`,
    pages: 1,
    pagesRead: 1,
    truncated: false,
  }),
);
