// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { parseAgentInput } from "../src/agents/routes";

const lire = (chemin: string) =>
  Bun.file(new URL(chemin, import.meta.url)).text();

const GUIDE = "../../docs/guide/preparation-budgetaire.md";

async function consigneDuGuide(): Promise<string> {
  const bloc = (await lire(GUIDE)).match(
    /^## Consigne à copier pour la direction des finances\n\n```text\n([\s\S]+?)^```$/m,
  );
  if (!bloc) throw new Error("Bloc de consigne introuvable dans le guide.");
  return bloc[1];
}

// La limite lue là où elle est posée : le champ Consignes du dialogue de création. Le navigateur
// coupe un collage plus long sans prévenir, et la fin de la consigne porte « Ne publie et ne
// transmets rien ».
async function limiteDuDialogue(): Promise<number> {
  const champ = (
    await lire("../../app/src/components/agents/new-bot-sheet.tsx")
  ).match(/id="new-bot-instructions"\s+maxLength=\{(\d+)\}/);
  if (!champ)
    throw new Error(
      "maxLength du champ Consignes introuvable dans le dialogue.",
    );
  return Number(champ[1]);
}

test("la consigne copiée du guide tient dans le champ du collègue IA", async () => {
  const consigne = await consigneDuGuide();
  // maxLength compte les unités UTF-16, sauts de ligne compris.
  expect(consigne.length).toBeLessThanOrEqual(await limiteDuDialogue());
  const profil = parseAgentInput({
    name: "Préparation budgétaire",
    title: "",
    roleDescription: consigne,
    visibility: "private",
  });
  expect(profil).toMatchObject({
    ok: true,
    value: { roleDescription: consigne.trimEnd() },
  });
});

// Raccourcir la consigne pour la faire tenir ne doit en perdre aucun (#579).
test("la consigne garde chacun de ses garde-fous", async () => {
  const consigne = (await consigneDuGuide()).replace(/\s+/g, " ");
  for (const gardeFou of [
    "Pour chaque montant, écart et taux, cite le classeur, l'onglet et la cellule.",
    "Reprends du tableur les écarts",
    "écris « taux non calculable »",
    "Cite le total du tableur. S'il manque, demande une copie recalculée.",
    "Si deux sources se contredisent, cite-les et demande laquelle fait foi.",
    "Cite le nom et la page du PDF.",
    "Une action passée ne suffit pas à expliquer une variation du nouvel exercice.",
    "Écris « à vérifier » pour toute donnée, cause, hypothèse ou orientation manquante, illisible ou sans source, et pour les totaux qui en dépendent.",
    "Demande la pièce qui manque.",
    "Distingue hypothèses et arbitrages",
    "Ne publie et ne transmets rien.",
  ]) {
    expect(consigne).toContain(gardeFou);
  }
});

test("le guide des collègues IA dit « à l'essai » tant que la page le dit", async () => {
  const aLEssai = /^\*\*À l'essai\.\*\*/m.test(await lire(GUIDE));
  const lien = /\]\(preparation-budgetaire\.md\)\s+\(à l'essai, #579\)/.test(
    await lire("../../docs/guide/agents.md"),
  );
  expect(lien).toBe(aLEssai);
});
