// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { callTool, listTools } from "../src/plugins/lasuite-docs";
import { type FakeDocument, startFakeLaSuite } from "./support/fake-lasuite";

/**
 * Escouade (#1539) : les listes de Docs, page par page.
 *
 * Docs 6.1.1 pagine ses listes. Sous un parent, il rend les sous-pages de la plus ancienne à la plus
 * récente : sans la suite, le dernier compte rendu d'un parent bien rempli n'apparaissait jamais, et
 * rien ne disait au collègue IA que la liste continuait.
 */

const PARENT = "cccccccc-0000-4000-8000-cccccccccccc";
/** Le 3ᵉ groupe d'un identifiant de test, sur quatre chiffres : 0001, 0002… */
const sousPage = (rang: number) =>
  `cccccccc-${String(rang).padStart(4, "0")}-4000-8000-cccccccccccc`;
const racine = (rang: number) =>
  `eeeeeeee-${String(rang).padStart(4, "0")}-4000-8000-eeeeeeeeeeee`;

const SOUS_PAGES = 27;
const RACINES = 26;

const documents: FakeDocument[] = [
  {
    id: PARENT,
    title: "Comités Atlas",
    content: "Les comptes rendus du comité.",
    readers: ["alice"],
    editors: ["alice"],
    updatedAt: "2026-12-14T09:00:00Z",
  },
  ...Array.from({ length: SOUS_PAGES }, (_, index) => ({
    id: sousPage(index + 1),
    title: `Compte rendu n° ${index + 1}`,
    content: `Comité n° ${index + 1}.`,
    readers: ["alice"],
    editors: ["alice"],
    parentId: PARENT,
  })),
  ...Array.from({ length: RACINES }, (_, index) => ({
    id: racine(index + 1),
    title: `Note ${index + 1}`,
    content: "Une note.",
    readers: ["bruno"],
    editors: ["bruno"],
    // Du plus récent (Note 1) au plus ancien (Note 26).
    updatedAt: `2026-11-${String(30 - index).padStart(2, "0")}T09:00:00Z`,
  })),
];

const fake = startFakeLaSuite({ documents });
const ENVIRONMENT = fake.environment();
const alice = () => ({
  url: fake.docsApiUrl,
  token: fake.issueAccessToken("alice"),
});
const bruno = () => ({
  url: fake.docsApiUrl,
  token: fake.issueAccessToken("bruno"),
});

afterAll(() => {
  fake.stop();
  expect(fake.forbiddenRequests).toEqual([]);
});

describe("les sous-pages d'un parent bien rempli (#1539)", () => {
  test("la première page dit que la liste continue, et où sont les plus récentes", async () => {
    const result = await callTool(
      alice(),
      "list_child_documents",
      { documentId: PARENT },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Compte rendu n° 1");
    expect(result.text).toContain("Compte rendu n° 25");
    // La plus récente n'est pas sur cette page.
    expect(result.text).not.toContain("Compte rendu n° 27");
    expect(result.identifiers?.documentIds).toHaveLength(25);
    expect(result.truncated).toBe(true);
    expect(result.note).toBe(
      "Partial Docs list. Do not assume a document is absent. This is page 1 of 2 (27 documents in all). Docs lists sub-pages from the oldest to the most recent: the most recent are on page 2. To read on, call list_child_documents with the same arguments and page 2.",
    );
    // La taille et le numéro de page sont demandés ; l'adresse `next` de Docs n'est jamais suivie.
    expect(fake.requests.at(-1)).toMatchObject({
      method: "GET",
      path: `/external_api/v1.0/documents/${PARENT}/children/`,
      query: { page_size: "25", page: "1" },
      owner: "alice",
    });
  });

  test("la page suivante rend la sous-page la plus récente, sans note", async () => {
    const result = await callTool(
      alice(),
      "list_child_documents",
      { documentId: PARENT, page: 2 },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Compte rendu n° 26");
    expect(result.text).toContain("Compte rendu n° 27");
    expect(result.text).not.toContain("Compte rendu n° 25");
    expect(result.identifiers).toEqual({
      documentIds: [sousPage(26), sousPage(27)],
    });
    expect(result.note).toBeUndefined();
    expect(result.truncated).toBe(false);
    expect(fake.requests.at(-1)?.query).toEqual({
      page_size: "25",
      page: "2",
    });
  });

  test("une page au-delà de la fin le dit, sans parler d'un document introuvable", async () => {
    const result = await callTool(
      alice(),
      "list_child_documents",
      { documentId: PARENT, page: 3 },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "This list has no page 3: it ends before. Call list_child_documents again without page to read it from the start. Do not assume a document is absent.",
    );
  });

  test("un parent inconnu reste « introuvable », à la première page", async () => {
    const result = await callTool(
      alice(),
      "list_child_documents",
      { documentId: "99999999-0000-4000-8000-999999999999" },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Docs has no document with this id that the person can open.",
    );
  });
});

describe("les listes à la racine (#1539)", () => {
  test("les plus récents d'abord, et la suite annoncée sans phrase sur l'ordre des sous-pages", async () => {
    const result = await callTool(
      bruno(),
      "list_recent_documents",
      {},
      ENVIRONMENT,
    );
    expect(result.text).toContain("[Note 1]");
    expect(result.text).not.toContain("[Note 26]");
    expect(result.note).toBe(
      "Partial Docs list. Do not assume a document is absent. This is page 1 of 2 (26 documents in all). To read on, call list_recent_documents with the same arguments and page 2.",
    );
    const suite = await callTool(
      bruno(),
      "list_recent_documents",
      { page: 2 },
      ENVIRONMENT,
    );
    expect(suite.identifiers).toEqual({ documentIds: [racine(26)] });
    expect(suite.note).toBeUndefined();
  });

  test("une recherche qui trouve plus d'une page garde ses arguments dans la note", async () => {
    const result = await callTool(
      bruno(),
      "search_documents",
      { query: "note" },
      ENVIRONMENT,
    );
    expect(result.note).toContain(
      "To read on, call search_documents with the same arguments and page 2.",
    );
    expect(fake.requests.at(-1)?.query).toEqual({
      title: "note",
      ordering: "-updated_at",
      page_size: "25",
      page: "1",
    });
    const suite = await callTool(
      bruno(),
      "search_documents",
      { query: "note", page: "2" },
      ENVIRONMENT,
    );
    expect(suite.identifiers).toEqual({ documentIds: [racine(26)] });
  });

  test("une liste qui tient dans une page ne porte aucune note", async () => {
    const result = await callTool(
      alice(),
      "list_recent_documents",
      {},
      ENVIRONMENT,
    );
    expect(result.identifiers).toEqual({ documentIds: [PARENT] });
    expect(result.note).toBeUndefined();
    expect(result.truncated).toBe(false);
  });

  test("une page impossible est refusée avant le réseau", async () => {
    for (const page of [0, -1, 1.5, 41, "deux", "", true]) {
      const before = fake.requests.length;
      const result = await callTool(
        alice(),
        "list_recent_documents",
        { page },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        "page must be a whole number from 1 to 40, as given by the note of the previous page.",
      );
      expect(fake.requests.length).toBe(before);
    }
  });

  test("les trois listes annoncent l'argument page", async () => {
    const tools = await listTools({ url: fake.docsApiUrl });
    for (const name of [
      "search_documents",
      "list_recent_documents",
      "list_child_documents",
    ]) {
      const schema = tools.find((tool) => tool.name === name)?.inputSchema as {
        properties?: Record<string, { type?: string }>;
      };
      expect(schema.properties?.page?.type).toBe("integer");
    }
  });
});
