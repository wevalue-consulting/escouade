// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { callTool, documentPart } from "../src/plugins/lasuite-docs";
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";
import { vendorAnswer } from "../src/plugins/tools";
import { startFakeLaSuite } from "./support/fake-lasuite";
import {
  VISIO_NOMMEE,
  VISIO_NOMMEE_TITRE,
} from "./support/transcriptions-docs";

/**
 * Escouade (#1616) : un long document Docs qui n'est pas une transcription (un compte rendu
 * précédent, un ordre du jour) se lit en entier, par parts, avec `startCharacter`. Avant, il
 * s'arrêtait à `MAX_RESULT_CHARS`, sans suite possible.
 *
 * Par le chemin réel : `callTool` contre le faux Docs, et la réponse telle que le modèle la lit
 * (`vendorAnswer`, l'enveloppe des contenus extérieurs puis la note).
 */

const LONG = "aaaaaaaa-1616-4616-8616-aaaaaaaaaaaa";
const COURT = "aaaaaaaa-1617-4617-8617-aaaaaaaaaaaa";
const VIDE = "aaaaaaaa-1618-4618-8618-aaaaaaaaaaaa";
const VISIO = "aaaaaaaa-1619-4619-8619-aaaaaaaaaaaa";
const SANS_LIGNE = "aaaaaaaa-1620-4620-8620-aaaaaaaaaaaa";

/** Un compte rendu d'environ 60 000 caractères : titres, listes, un tableau, des accents. */
function compteRendu(): string {
  const morceaux: string[] = ["# Comité de pilotage", ""];
  for (let point = 1; point <= 120; point += 1) {
    morceaux.push(
      `## Point ${point} : état d'avancement du lot ${point}`,
      "",
      `Le comité a examiné le lot ${point}. Les échanges ont porté sur le calendrier, le budget et les risques identifiés lors de la précédente séance ; chacun a pu s'exprimer.`,
      "",
      `- Décision ${point}.1 : valider le jalon intermédiaire.`,
      `- Décision ${point}.2 : reporter l'arbitrage budgétaire à la séance suivante.`,
      "",
      "| Action | Responsable | Échéance |",
      "| --- | --- | --- |",
      `| Relancer le prestataire ${point} | Équipe projet | 2027-01-${String((point % 28) + 1).padStart(2, "0")} |`,
      `| Mettre à jour le registre ${point} | Secrétariat | 2027-02-${String((point % 28) + 1).padStart(2, "0")} |`,
      "",
    );
  }
  morceaux.push("## Relevé final", "", "Fin du compte rendu : DERNIÈRE LIGNE.");
  return morceaux.join("\n");
}
const TEXTE_LONG = compteRendu();
/** Un texte sans fin de ligne, dont un caractère hors du plan de base tombe à chaque frontière. */
const TEXTE_SANS_LIGNE = "é😀".repeat(25_000);

const fake = startFakeLaSuite({
  documents: [
    {
      id: LONG,
      title: "Compte rendu du comité de pilotage",
      content: TEXTE_LONG,
      readers: ["alice"],
      editors: ["alice"],
      updatedAt: "2026-12-14T09:00:00Z",
    },
    {
      id: COURT,
      title: "Ordre du jour",
      content: "1. Accueil\n2. Budget\n3. Questions diverses",
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: VIDE,
      title: "Brouillon",
      content: null,
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: VISIO,
      title: VISIO_NOMMEE_TITRE,
      content: VISIO_NOMMEE,
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: SANS_LIGNE,
      title: "Texte d'un seul tenant",
      content: TEXTE_SANS_LIGNE,
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const ENVIRONMENT = fake.environment();
const alice = () => ({
  url: fake.docsApiUrl,
  token: fake.issueAccessToken("alice"),
});

afterAll(() => {
  fake.stop();
  expect(fake.forbiddenRequests).toEqual([]);
});

const lire = (args: Record<string, unknown>) =>
  callTool(alice(), "read_document", args, ENVIRONMENT);

/** Le texte du document dans un résultat : ce qui suit l'en-tête (lien, dates, documentId). */
function texteDe(resultat: string, id: string): string {
  const entete = `documentId: ${id}\n\n`;
  const debut = resultat.indexOf(entete);
  expect(debut).toBeGreaterThan(-1);
  return resultat.slice(debut + entete.length);
}

/** Le départ que la note donne pour la suite, ou null quand elle n'en donne pas. */
function suiteDe(note: string | undefined): number | null {
  const trouve = note?.match(/startCharacter (\d+)\b/);
  return trouve ? Number(trouve[1]) : null;
}

/** Lit un document part après part, en suivant la note de chacune. */
async function lireEnEntier(id: string) {
  const parts: string[] = [];
  const notes: string[] = [];
  let depart: number | null = 1;
  while (depart !== null) {
    const resultat = await lire(
      depart === 1
        ? { documentId: id }
        : { documentId: id, startCharacter: depart },
    );
    expect(resultat.isError).toBe(false);
    expect(resultat.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    parts.push(texteDe(resultat.text, id));
    notes.push(resultat.note ?? "");
    // La note est la nôtre, jamais dans le texte du tiers.
    expect(resultat.text).not.toContain("startCharacter");
    const suivant = suiteDe(resultat.note);
    if (suivant !== null) expect(suivant).toBeGreaterThan(depart);
    depart = suivant;
    expect(parts.length).toBeLessThan(20);
  }
  return { parts, notes };
}

describe("#1616 · un long document Docs se lit en entier, par parts", () => {
  test("le piège est armé : le compte rendu dépasse largement un résultat", () => {
    expect(TEXTE_LONG.length).toBeGreaterThan(3 * MAX_RESULT_CHARS);
  });

  test("un compte rendu de 60 000 caractères : parts bout à bout égales au texte, sans trou ni doublon", async () => {
    const { parts, notes } = await lireEnEntier(LONG);
    expect(parts.length).toBeGreaterThanOrEqual(4);
    expect(parts.join("")).toBe(TEXTE_LONG);
    // Chaque part suivie d'une autre finit à une fin de ligne : une ligne du tableau reste entière.
    for (const part of parts.slice(0, -1))
      expect(part.endsWith("\n")).toBe(true);
    expect(parts.at(-1)?.endsWith("DERNIÈRE LIGNE.")).toBe(true);
    // La première note dit où reprendre, la dernière que le document finit là.
    expect(notes[0]).toBe(
      `[truncated: characters 1 to ${parts[0]?.length} of the ${TEXTE_LONG.length} characters of this document's text were read. To read on, call read_document with the same documentId and startCharacter ${(parts[0]?.length ?? 0) + 1}.]`,
    );
    expect(notes.at(-1)).toBe(
      `[Characters ${TEXTE_LONG.length - (parts.at(-1)?.length ?? 0) + 1} to ${TEXTE_LONG.length} of the ${TEXTE_LONG.length} characters of this document's text were read: the document ends there.]`,
    );
  });

  test("la réponse que lit le modèle : le texte dans l'enveloppe, la note après elle", async () => {
    const resultat = await lire({ documentId: LONG });
    expect(resultat.truncated).toBe(true);
    const reponse = vendorAnswer(resultat);
    const note = resultat.note ?? "";
    expect(note).not.toBe("");
    expect(reponse.endsWith(`\n\n${note}`)).toBe(true);
    expect(reponse.indexOf(note)).toBeGreaterThan(
      reponse.indexOf("Point 1 : état"),
    );
  });

  test("un texte sans fin de ligne : aucune paire de substitution coupée, rien de perdu", async () => {
    const { parts } = await lireEnEntier(SANS_LIGNE);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.join("")).toBe(TEXTE_SANS_LIGNE);
    for (const part of parts) expect(part.isWellFormed()).toBe(true);
  });

  test("un court document se lit comme avant : en entier, sans note", async () => {
    const resultat = await lire({ documentId: COURT });
    expect(resultat.isError).toBe(false);
    expect(resultat.truncated).toBe(false);
    expect(resultat.text).toContain("3. Questions diverses");
    expect("note" in resultat).toBe(false);
  });

  test("startCharacter 1 sur un court document : la même lecture", async () => {
    const sans = await lire({ documentId: COURT });
    const avec = await lire({ documentId: COURT, startCharacter: 1 });
    expect(avec).toEqual(sans);
  });

  test("un départ après la fin est refusé, avec la taille du texte", async () => {
    const resultat = await lire({
      documentId: COURT,
      startCharacter: 500,
    });
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toBe(
      "This document's text has 42 characters: startCharacter 500 is past its end, so there is nothing more to read.",
    );
  });

  test("un départ qui n'est pas un entier à partir de 1 est refusé avant le réseau", async () => {
    for (const startCharacter of [0, -3, 2.5, "douze", Number.NaN, 2_000_001]) {
      const avant = fake.requests.length;
      const resultat = await lire({ documentId: LONG, startCharacter });
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toBe(
        "startCharacter must be a whole character number, from 1, as given by the note of the previous part.",
      );
      expect(fake.requests.length).toBe(avant);
    }
  });

  test("une transcription se lit par passages : startCharacter y est refusé", async () => {
    const resultat = await lire({ documentId: VISIO, startCharacter: 2 });
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toBe(
      "startCharacter does not apply to a meeting transcription from Visio or Transcripts: read it by passages, with fromPassage.",
    );
  });

  test("un document sans contenu : rien à lire après le début", async () => {
    const resultat = await lire({ documentId: VIDE, startCharacter: 2 });
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toBe(
      "This document has no text to read on from: Docs returned no content for it.",
    );
  });
});

describe("#1616 · documentPart", () => {
  test("une part finit à la dernière fin de ligne de sa seconde moitié", () => {
    const texte = `${"a".repeat(70)}\n${"b".repeat(20)}\n${"c".repeat(50)}`;
    expect(documentPart(texte, 1, 100)).toEqual({
      from: 1,
      to: 92,
      total: 142,
    });
    expect(documentPart(texte, 93, 100)).toEqual({
      from: 93,
      to: 142,
      total: 142,
    });
  });

  test("sans fin de ligne dans la seconde moitié, la part va jusqu'à la limite", () => {
    const texte = `${"a".repeat(10)}\n${"b".repeat(200)}`;
    expect(documentPart(texte, 1, 100)).toEqual({
      from: 1,
      to: 100,
      total: 211,
    });
  });

  test("une paire de substitution n'est jamais coupée", () => {
    const texte = `${"a".repeat(99)}😀${"b".repeat(10)}`;
    expect(documentPart(texte, 1, 100)).toEqual({
      from: 1,
      to: 99,
      total: 111,
    });
  });

  test("un départ après la fin", () => {
    expect(documentPart("abc", 4, 100)).toEqual({ beyond: 3 });
  });
});
