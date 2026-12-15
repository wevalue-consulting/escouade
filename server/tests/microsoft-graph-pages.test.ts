// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { callTool, listTools } from "../src/plugins/microsoft-graph";
import {
  type FakeFile,
  type FakeMessage,
  startFakeMicrosoft,
} from "./support/fake-microsoft";

/**
 * Escouade (#1567) : les recherches et listes de Microsoft 365, page par page.
 *
 * Graph rend 25 fichiers ou courriels par page. Avant, seule la première était lue, sans le dire :
 * une recherche « compte rendu » qui trouvait plus de 25 fichiers pouvait cacher celui de la
 * réunion, et le collègue IA concluait qu'il n'existait pas.
 */

const TROUVES = 26;

const compteRendu = (rang: number): FakeFile => ({
  driveId: "drive-alice",
  itemId: `item-${String(rang).padStart(2, "0")}`,
  name: `Compte rendu n° ${rang}.txt`,
  mimeType: "text/plain",
  content: "Compte rendu de réunion.",
});

const courriel = (rang: number): FakeMessage => ({
  id: `AAMkReunion-${String(rang).padStart(2, "0")}=`,
  subject: `Réunion n° ${rang}`,
  from: "collegue@example.test",
  to: ["alice@example.test"],
  body: "Suite de la réunion.",
  receivedDateTime: "2026-12-01T09:00:00Z",
  folderId: "inbox-alice",
});

const fake = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: Array.from({ length: TROUVES }, (_, index) =>
        courriel(index + 1),
      ),
      events: [],
      files: [
        ...Array.from({ length: TROUVES }, (_, index) =>
          compteRendu(index + 1),
        ),
        {
          driveId: "drive-alice",
          itemId: "item-budget",
          name: "Budget.txt",
          mimeType: "text/plain",
          content: "Le budget.",
        },
      ],
    },
  },
});
const alice = { url: fake.graphUrl, token: fake.issueAccessToken("alice") };

afterAll(() => {
  // L'adresse de page suivante que rend Graph n'est jamais suivie.
  expect(fake.requests.map((request) => request.path)).not.toContain(
    "/me/pagesuivante",
  );
  expect(fake.sendingRequests()).toEqual([]);
  fake.stop();
});

describe("search_files au-delà de 25 fichiers (#1567)", () => {
  test("la première page dit que la recherche continue", async () => {
    const result = await callTool(alice, "search_files", {
      query: "compte rendu",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Compte rendu n° 1.txt");
    expect(result.text).toContain("Compte rendu n° 25.txt");
    expect(result.text).not.toContain("Compte rendu n° 26.txt");
    expect(result.truncated).toBe(true);
    expect(result.note).toBe(
      "Partial OneDrive and SharePoint search. Do not assume a file is absent. This is page 1 of about 2 (Microsoft 365 estimates 26 files in all). To read on, call search_files with the same arguments and page 2.",
    );
    expect(fake.requests.at(-1)?.body).toMatchObject({
      requests: [{ from: 0, size: 25 }],
    });
  });

  test("la page suivante rend le 26ᵉ, sans note", async () => {
    const result = await callTool(alice, "search_files", {
      query: "compte rendu",
      page: 2,
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Compte rendu n° 26.txt");
    expect(result.text).not.toContain("Compte rendu n° 25.txt");
    expect(result.identifiers).toEqual({ files: ["drive-alice/item-26"] });
    expect(result.truncated).toBe(false);
    expect(result.note).toBeUndefined();
    expect(fake.requests.at(-1)?.body).toMatchObject({
      requests: [{ from: 25, size: 25 }],
    });
  });

  test("une recherche d'une page ne porte aucune note", async () => {
    const result = await callTool(alice, "search_files", { query: "budget" });
    expect(result.text).toContain("Budget.txt");
    expect(result.truncated).toBe(false);
    expect(result.note).toBeUndefined();
  });

  test("une page au-delà de la fin le dit, sans conclure à l'absence", async () => {
    const result = await callTool(alice, "search_files", {
      query: "compte rendu",
      page: 3,
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Page 3 of this search has no file");
    expect(result.text).toContain("without page");
  });

  test("un numéro de page hors bornes est refusé sans requête", async () => {
    for (const page of [0, -1, 41, 1.5, "deux", "1e1", true, { page: 2 }]) {
      const before = fake.requests.length;
      const result = await callTool(alice, "search_files", {
        query: "compte rendu",
        page,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        "page must be a whole number from 1 to 40, as given by the note of the previous page.",
      );
      expect(fake.requests.length).toBe(before);
    }
  });

  test("la page 40 dit que la suite se cherche dans OneDrive ou SharePoint", async () => {
    // Le faux Graph n'a pas 1 000 fichiers : la note de la dernière page se lit sur une réponse
    // qui annonce encore une suite.
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          value: [
            {
              hitsContainers: [
                {
                  hits: [{ resource: { id: "x", name: "Un fichier" } }],
                  total: 5000,
                  moreResultsAvailable: true,
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    try {
      const result = await callTool(alice, "search_files", {
        query: "compte rendu",
        page: 40,
      });
      expect(result.note).toBe(
        "Partial OneDrive and SharePoint search. Do not assume a file is absent. This is page 40 of about 200 (Microsoft 365 estimates 5000 files in all). No further page is read here: the person checks the rest in OneDrive or SharePoint.",
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("search_mail et list_recent_mail au-delà de 25 courriels (#1567)", () => {
  for (const [tool, args, path] of [
    ["search_mail", { query: "réunion" }, "/me/messages"],
    ["list_recent_mail", {}, "/me/mailFolders/inbox/messages"],
  ] as const) {
    test(`${tool} : la première page dit que la liste continue`, async () => {
      const result = await callTool(alice, tool, { ...args });
      expect(result.isError).toBe(false);
      expect(result.text).toContain("Réunion n° 1");
      expect(result.text).toContain("Réunion n° 25");
      expect(result.text).not.toContain("Réunion n° 26");
      expect(result.text).not.toContain("pagesuivante");
      expect(result.truncated).toBe(true);
      expect(result.note).toBe(
        `Partial Outlook list. Do not assume a message is absent. This is page 1. To read on, call ${tool} with the same arguments and page 2.`,
      );
      const last = fake.requests.at(-1);
      if (!last) throw new Error("le faux Graph n'a reçu aucune requête");
      expect(last.path).toBe(path);
      expect(last.query.$top).toBe("25");
      // La première page part sans `$skip`.
      expect(Object.hasOwn(last.query, "$skip")).toBe(false);
    });

    test(`${tool} : la page suivante rend le 26ᵉ, sans note, sur le même chemin`, async () => {
      const result = await callTool(alice, tool, { ...args, page: 2 });
      expect(result.isError).toBe(false);
      expect(result.text).toContain("Réunion n° 26");
      expect(result.text).not.toContain("Réunion n° 25");
      expect(result.identifiers).toEqual({ messageIds: ["AAMkReunion-26="] });
      expect(result.truncated).toBe(false);
      expect(result.note).toBeUndefined();
      const last = fake.requests.at(-1);
      expect(last?.path).toBe(path);
      expect(last?.query).toMatchObject({ $top: "25", $skip: "25" });
    });

    test(`${tool} : une page au-delà de la fin le dit`, async () => {
      const result = await callTool(alice, tool, { ...args, page: 3 });
      expect(result.isError).toBe(false);
      expect(result.text).toContain("Page 3 of this list has no message");
    });

    test(`${tool} : un numéro de page hors bornes est refusé sans requête`, async () => {
      for (const page of [0, 41, "2.5", -3]) {
        const before = fake.requests.length;
        const result = await callTool(alice, tool, { ...args, page });
        expect(result.isError).toBe(true);
        expect(result.text).toContain(
          "page must be a whole number from 1 to 40",
        );
        expect(fake.requests.length).toBe(before);
      }
    });
  }

  test("une recherche d'une page ne porte aucune note", async () => {
    const result = await callTool(alice, "search_mail", {
      query: "Réunion n° 7",
    });
    expect(result.text).toContain("Réunion n° 7");
    expect(result.truncated).toBe(false);
    expect(result.note).toBeUndefined();
  });

  test("une page vide qui annonce une suite ne dit pas « rien trouvé »", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          value: [],
          "@odata.nextLink": "https://graph.example.test/suite",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    try {
      const result = await callTool(alice, "search_mail", {
        query: "réunion",
        page: 2,
      });
      expect(result.text).toBe("No message could be shown on this page.");
      expect(result.note).toContain("Do not assume a message is absent.");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("le numéro de page écrit en chiffres est lu", async () => {
    const result = await callTool(alice, "list_recent_mail", { page: "2" });
    expect(result.text).toContain("Réunion n° 26");
  });
});

test("les trois outils annoncent l'argument page (#1567)", async () => {
  const tools = await listTools({ url: fake.graphUrl });
  for (const name of ["search_files", "search_mail", "list_recent_mail"]) {
    const tool = tools.find((candidate) => candidate.name === name);
    expect(tool?.inputSchema).toMatchObject({
      properties: { page: { type: "integer" } },
    });
  }
});
