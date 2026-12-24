// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import {
  PARENT_A_LA_CORBEILLE,
  PARENT_NON_RELU,
  SOUS_PARENT_INTERDIT,
} from "@openbot/shared/lasuite-docs";
import {
  callTool,
  documentALaCorbeille,
  readBeforeApproval,
} from "../src/plugins/lasuite-docs";
import { startFakeLaSuite } from "./support/fake-lasuite";

/**
 * Escouade (#2183) : lister ou créer sous un document à la corbeille de Docs. Docs v6.1.1 rend encore
 * le document à son propriétaire, avec `deleted_at`, puis refuse (403) ses sous-pages et n'y permet
 * plus de création. Avant, le collègue IA lisait un droit manquant ou un réglage de l'instance.
 * Vérifié contre un vrai Docs v6.1.1 (`docker/lasuite/`).
 */

const SUPPRIME = "cccccccc-1111-4111-8111-cccccccccccc";
const DESSOUS = "cccccccc-2222-4222-8222-cccccccccccc";
const OUVERT = "cccccccc-3333-4333-8333-cccccccccccc";
const LECTURE = "cccccccc-4444-4444-8444-cccccccccccc";
const DATE = "2026-12-24T22:49:55.024821Z";

const fake = startFakeLaSuite({
  documents: [
    {
      id: SUPPRIME,
      title: "Comités",
      content: "Supprimé.",
      readers: ["alice", "bruno"],
      editors: ["alice"],
      deletedAt: DATE,
    },
    {
      id: DESSOUS,
      title: "Comité de décembre",
      content: "Sous le document supprimé.",
      readers: ["alice"],
      editors: ["alice"],
      parentId: SUPPRIME,
    },
    {
      id: OUVERT,
      title: "Comités ouverts",
      content: "Ouvert.",
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: LECTURE,
      title: "Archives",
      content: "En lecture.",
      readers: ["bruno", "alice"],
      editors: ["bruno"],
    },
  ],
});
const ENVIRONMENT = fake.environment();
const compte = (personne: string) => ({
  url: fake.docsApiUrl,
  token: fake.issueAccessToken(personne),
});
const lister = (personne: string, documentId: string) =>
  callTool(
    compte(personne),
    "list_child_documents",
    { documentId },
    ENVIRONMENT,
  );
const creer = (
  parentId: string,
  reprise?: { answeredCreation: { partial: boolean; mayHaveCreated: boolean } },
) =>
  readBeforeApproval(
    "create_document",
    { title: "Compte rendu", content: "Texte.", parentId },
    async () => ({ ...compte("alice"), ...reprise }),
    ENVIRONMENT,
  );

afterAll(() => {
  fake.stop();
  expect(fake.forbiddenRequests).toEqual([]);
});

test("les sous-pages d'un document à la corbeille, ou d'une page dessous : la corbeille, avec sa date", async () => {
  for (const [id, restaurable] of [
    [SUPPRIME, true],
    [DESSOUS, false],
  ] as const) {
    const result = await lister("alice", id);
    expect(result.isError).toBe(true);
    expect(result.text).toBe(documentALaCorbeille(DATE, restaurable));
    expect(result.text).not.toContain("EXTERNAL_API");
  }
});

test("une page supprimée avec son parent : c'est lui qui se restaure, à la liste comme à la lecture", async () => {
  for (const outil of ["list_child_documents", "read_document"]) {
    const { text } = await callTool(
      compte("alice"),
      outil,
      { documentId: DESSOUS },
      ENVIRONMENT,
    );
    expect(text).toContain("deleted with a document above it");
    expect(text).toContain("(deleted on 2026-12-24)");
    expect(text).toContain("restore that document from the trash");
  }
});

test("créer sous un document à la corbeille, ou sous une page dessous : refusé avant la carte, avec la vraie raison", async () => {
  for (const id of [SUPPRIME, DESSOUS])
    expect(await creer(id)).toEqual({ refusal: PARENT_A_LA_CORBEILLE });
});

test("une création déjà partie, dont le parent est supprimé depuis : jamais « rien n'a été créé »", async () => {
  const refus = await creer(SUPPRIME, {
    answeredCreation: { partial: false, mayHaveCreated: true },
  });
  expect(refus).toEqual({
    refusal: expect.stringContaining(PARENT_NON_RELU),
  });
  expect(JSON.stringify(refus)).not.toContain("nothing was asked");
});

test("hors de la corbeille, rien ne change : une liste s'ouvre, un droit manquant garde sa raison", async () => {
  expect((await lister("alice", OUVERT)).isError).toBe(false);
  expect(await creer(LECTURE)).toEqual({ refusal: SOUS_PARENT_INTERDIT });
  const refus = await lister("bruno", OUVERT);
  expect(refus.text).toContain("EXTERNAL_API");
  expect(refus.text).not.toContain("trash");
  // Une autre personne n'apprend pas que le document est à la corbeille.
  expect((await lister("bruno", SUPPRIME)).text).toBe(
    "Docs has no document with this id that the person can open.",
  );
});
