// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@ag-ui/client";
import { avecLesVoisines } from "../src/approvals/un-seul-tour";

/*
 * Escouade (#1845) : les messages d'une reprise qui réunit plusieurs cartes, sans base. La reprise
 * elle-même est dans `deux-cartes.integration.test.ts`.
 */
const personne: Message = { id: "p", role: "user", content: "Écris-leur." };
const appels = (id: string, ...ids: string[]): Message => ({
  id,
  role: "assistant",
  toolCalls: ids.map((appel) => ({
    id: appel,
    type: "function",
    function: { name: "envoyer", arguments: "{}" },
  })),
});
const reponse = (toolCallId: string, content = "Fait."): Message => ({
  id: `r-${toolCallId}`,
  role: "tool",
  toolCallId,
  content,
});
const voisine = (toolCallId: string, messages: Message[]) => ({
  approvalId: `demande-${toolCallId}`,
  toolCallId,
  messages,
  content: `Résultat de ${toolCallId}.`,
});
const inseree = (toolCallId: string): Message => ({
  id: `approval:demande-${toolCallId}`,
  role: "tool",
  toolCallId,
  content: `Résultat de ${toolCallId}.`,
});

describe("les résultats des autres cartes dans la reprise", () => {
  test("après l'appel et les réponses qui le suivent déjà", () => {
    const messages = [personne, appels("m", "a", "b", "c"), reponse("c")];
    expect(avecLesVoisines(messages, "b", [voisine("a", messages)])).toEqual([
      ...messages,
      inseree("a"),
    ]);
  });

  test("un appel déjà répondu, ou celui de la dernière carte, garde sa réponse", () => {
    const messages = [personne, appels("m", "a", "b"), reponse("a", "Déjà.")];
    expect(
      avecLesVoisines(messages, "b", [
        voisine("a", messages),
        voisine("b", messages),
      ]),
    ).toEqual(messages);
  });

  test("un appel que la dernière carte ne connaissait pas est repris de sa voisine", () => {
    const messages = [personne, appels("m", "b")];
    // Sous le même message.
    expect(
      avecLesVoisines(messages, "b", [
        voisine("a", [personne, appels("m", "a")]),
      ]),
    ).toEqual([personne, appels("m", "b", "a"), inseree("a")]);
    // Sous un autre : après celui de la dernière carte et ses réponses.
    expect(
      avecLesVoisines([personne, appels("m", "c", "b"), reponse("c")], "b", [
        voisine("a", [personne, appels("autre", "a")]),
      ]),
    ).toEqual([
      personne,
      appels("m", "c", "b"),
      reponse("c"),
      appels("autre", "a"),
      inseree("a"),
    ]);
  });

  test("les messages reçus ne sont pas modifiés", () => {
    const messages = [personne, appels("m", "b")];
    const avant = structuredClone(messages);
    avecLesVoisines(messages, "b", [voisine("a", [appels("m", "a")])]);
    expect(messages).toEqual(avant);
  });
});

/**
 * Le branchement du serveur, que ces tests ne montent pas. Sans lui, tout passe ailleurs et rien ne
 * tient en service.
 */
test("le serveur lit l'état des appels à l'entrée de chaque tour, et attend la fin du run", () => {
  const index = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");
  expect(index).toContain(
    "const threadPlatform = filsAvecEtat(filsEnregistres, etatDesAppels);",
  );
  expect(index).toMatch(
    /decisionWaits: createDecisionWaits\(database\),\s+etatDesAppels,/,
  );
  expect(index).toContain(
    "runEnCours: (run) => durableRunner.runEnCours(run),",
  );
  // Une carte Grist que la conversation ne montre plus ne retient pas le tour.
  expect(index).toContain(
    "createEtatDesAppels(database, gristOrganizationsOf)",
  );
  expect(index).toMatch(
    /createApprovalStore\(database, \{[^}]*\sgristOrganizationsOf,/,
  );
  // L'écran lit le même état que le collègue IA (`GET /api/approvals/results`).
  expect(index).toMatch(
    /createServerApprovalService\(\{\s+gristOrganizationsOf,\s+resultatsDuFil: createResultatsDuFil\(database, etatDesAppels\),/,
  );
  expect(
    readFileSync(join(import.meta.dir, "../src/approvals/wiring.ts"), "utf8"),
  ).toContain("resultatsDuFil: deps.resultatsDuFil,");
  // Escouade (#1848) : un refus compte ce que la personne avait déjà écrit.
  expect(index).toContain(
    "parolesDepuis: createParolesDepuis(filsEnregistres, durableRunner),",
  );
  expect(
    readFileSync(join(import.meta.dir, "../src/approvals/wiring.ts"), "utf8"),
  ).toContain("parolesDepuis: deps.parolesDepuis,");
  // `intelligence` : ce que prend chaque tour du serveur.
  expect(index).not.toMatch(/intelligence: filsEnregistres/);
});
