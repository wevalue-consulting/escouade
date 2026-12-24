// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { REFUS_DEPOT } from "@openbot/shared/lasuite-drive";
import {
  callTool,
  listTools,
  readBeforeApproval,
} from "../src/plugins/lasuite-drive";
import { MAX_RESULT_CHARS, type McpCallResult } from "../src/plugins/mcp";
import { vendorAnswer } from "../src/plugins/tools";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

const folderId = randomUUID();
const file = (index: number) => ({
  id: randomUUID(),
  title: `devis-${index}.txt`,
  type: "file" as const,
  readers: ["alice"],
  editors: ["alice"],
});

let fake: ReturnType<typeof startFakeLaSuiteDrive>;

function setup(length: number, pageSize = 20, atTop = false) {
  fake = startFakeLaSuiteDrive({
    pageSize,
    items: [
      {
        id: folderId,
        title: "Culture",
        type: "folder",
        readers: ["alice"],
        editors: ["alice"],
      },
      ...Array.from({ length }, (_, i) => ({
        ...file(i + 1),
        parentId: atTop ? undefined : folderId,
      })),
    ],
  });
  const connection = {
    url: fake.driveApiUrl,
    actorId: "alice",
    token: fake.issueAccessToken("alice"),
  };
  return {
    list: (args: Record<string, unknown> = {}, tool = "list_folder") =>
      callTool(
        connection,
        tool,
        tool === "list_folder" ? { folderId, ...args } : args,
        fake.environment(),
      ),
    check: (filename = "autre.txt") =>
      readBeforeApproval(
        "upload_file",
        { folderId, filename, content: "Contenu" },
        async () => connection,
        fake.environment(),
      ),
  };
}

afterEach(() => {
  fake.stop();
  expect(fake.elsewhereRequests).toEqual([]);
  expect(fake.forbiddenRequests).toEqual([]);
  expect(
    fake.requests.every((r) => r.owner === "alice" && r.method === "GET"),
  ).toBe(true);
});

function continuation(result: McpCallResult) {
  expect(result).toMatchObject({ isError: false, truncated: true });
  const text = vendorAnswer(result);
  expect(text).toContain("Partial Drive list");
  expect(text).not.toContain("secret-de-suite");
  expect(text).not.toContain(fake.elsewhereOrigin);
  const cursor = result.note?.match(/cursor "([^"]+)"/)?.[1];
  if (!cursor) throw new Error("La suite manque.");
  return cursor;
}

describe("Fichiers, la suite de la liste (#1081)", () => {
  test("25 éléments, deux pages du service et aucun appel de trop", async () => {
    const { list } = setup(25);
    for (const tool of await listTools({ url: fake.driveApiUrl })) {
      if (["list_files", "list_folder", "search_files"].includes(tool.name)) {
        expect(tool.inputSchema).toMatchObject({
          properties: { cursor: { type: "string" } },
        });
      }
    }
    const result = await list();
    expect(result.truncated).toBe(false);
    expect(result.note).toBeUndefined();
    expect(result.identifiers?.fileIds).toHaveLength(25);
    expect(fake.requests.map((r) => r.query)).toEqual([{}, { page: "2" }]);
  });

  for (const [tool, fallback] of [
    ["list_files", false],
    ["search_files", false],
    ["search_files", true],
  ] as const) {
    test(`${tool} conserve le périmètre et le filtre (repli ${fallback})`, async () => {
      const { list } = setup(26, 20, true);
      fake.setSearchOpen(!fallback);
      const query = tool === "search_files" ? { query: "devis" } : {};
      const first = await list(query, tool);
      const cursor = continuation(first);
      expect(first.identifiers?.fileIds).toHaveLength(
        tool === "search_files" ? 25 : 24,
      );
      const before = fake.requests.length;
      fake.setSearchOpen(true);
      const last = await list({ ...query, cursor }, tool);
      expect(last.truncated).toBe(false);
      expect(last.text).toContain("devis-26.txt");
      expect(last.text.includes("top-level")).toBe(fallback);
      const root = fallback || tool === "list_files";
      const path = root
        ? "/external_api/v1.0/items/"
        : "/external_api/v1.0/items/search/";
      const params: Record<string, string> = {};
      if (root) params.ordering = "-updated_at";
      if (tool === "search_files") params.title = "devis";
      expect(fake.requests.slice(before).map((r) => [r.path, r.query])).toEqual(
        [
          [path, params],
          [path, { ...params, page: "2" }],
        ],
      );
    });
  }

  test("un repère ne passe ni à une autre recherche, ni à un autre compte, ni à un autre outil", async () => {
    const { list } = setup(26);
    const cursor = continuation(await list({ query: "devis" }, "search_files"));
    const before = fake.requests.length;
    expect((await list({ cursor }, "list_files")).isError).toBe(true);
    expect(
      (await list({ query: "autre", cursor }, "search_files")).isError,
    ).toBe(true);
    const crossed = await callTool(
      {
        url: fake.driveApiUrl,
        actorId: "bruno",
        token: fake.issueAccessToken("bruno"),
      },
      "search_files",
      { query: "devis", cursor },
      fake.environment(),
    );
    expect(crossed.isError).toBe(true);
    expect(fake.requests.length).toBe(before);
  });

  test("un tableau sans pagination se parcourt et une restriction inaccessible ne révèle rien", async () => {
    const { list } = setup(0);
    const real = globalThis.fetch;
    try {
      const rows = Array.from({ length: 25 }, (_, i) => file(i));
      const target = {
        id: randomUUID(),
        title: "dossier confidentiel",
        can_access: false,
      };
      globalThis.fetch = (async () =>
        Response.json([
          ...rows,
          { id: randomUUID(), type: "restriction", target },
        ])) as unknown as typeof fetch;
      const cursor = continuation(await list());
      const last = await list({ cursor });
      expect(last.truncated).toBe(true);
      expect(last.note).not.toContain("cursor");
      expect(last.text).not.toContain("empty");
      expect(JSON.stringify(last)).not.toContain(target.title);
      expect(JSON.stringify(last)).not.toContain(target.id);
    } finally {
      globalThis.fetch = real;
    }
  });

  test("une réponse de 26 éléments coupée localement, un changement de titre, puis une perte de droits", async () => {
    const { list } = setup(26, 50);
    const cursor = continuation(await list());
    expect((await list({ cursor })).text).toContain("devis-26.txt");
    expect(fake.requests.map((r) => r.query)).toEqual([{}, {}]);
    const child = [...fake.items.values()].find((i) => i.parentId === folderId);
    if (!child) throw new Error("Dossier vide");
    child.title = "Modifié";
    expect((await list({ cursor })).isError).toBe(true);
    const folder = fake.items.get(folderId);
    if (!folder) throw new Error("Dossier absent");
    folder.readers = [];
    const denied = await list({ cursor });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("403");
    expect(denied.text).not.toContain("devis");
  });

  test("une réponse longue reprend sur une ligne entière, sans perte d'identifiant", async () => {
    const { list } = setup(25);
    for (const item of fake.items.values()) item.mimetype = "a".repeat(900);
    const first = await list();
    const last = await list({ cursor: continuation(first) });
    expect(first.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(last.truncated).toBe(false);
    expect([
      ...(first.identifiers?.fileIds ?? []),
      ...(last.identifiers?.fileIds ?? []),
    ]).toEqual([...fake.items.keys()].slice(1));
  });

  test("une suite invalide reste hors du réseau et la liste vide reste distincte", async () => {
    const { list } = setup(0);
    for (const cursor of [
      null,
      2,
      "https://ailleurs.test/?page=2",
      "list-100-0123456789abcdef01234567",
    ]) {
      expect((await list({ cursor })).isError).toBe(true);
    }
    expect(fake.requests).toHaveLength(0);
    expect(await list()).toMatchObject({
      text: "This folder is empty.",
      isError: false,
      truncated: false,
    });
  });

  test("à la borne, le contrôle pour la carte signale le doute sans transmettre le nom proposé", async () => {
    const { list, check } = setup(101);
    let result = await list();
    for (let i = 0; i < 3; i++)
      result = await list({ cursor: continuation(result) });
    expect(result.truncated).toBe(true);
    expect(result.note).toContain("limit");
    expect(result.note).not.toContain("cursor");
    const before = fake.requests.length;
    expect(await check()).toMatchObject({
      args: { folderCheck: expect.stringContaining("Vérification partielle") },
    });
    expect(fake.requests.length - before).toBe(6);
    expect(JSON.stringify(fake.requests)).not.toContain("autre.txt");
    expect(await check("devis-100.txt")).toMatchObject({
      refusal: REFUS_DEPOT.doublon,
    });
  });

  test("la carte ne dit « modifiés en dernier » que si Fichiers a suivi l'ordre demandé (#2161)", async () => {
    const { check } = setup(101);
    const lire = async () => {
      const carte = await check();
      if (!carte || !("args" in carte)) throw new Error("Carte attendue.");
      return String(carte.args.folderCheck);
    };
    expect(await lire()).toContain(
      "Aucun des 100 éléments modifiés en dernier",
    );
    expect(
      fake.requests.find((r) => r.path.endsWith("/children/"))?.query,
    ).toEqual({ ordering: "-updated_at" });
    fake.setOrderingIgnored(true);
    let jour = 0;
    for (const item of fake.items.values())
      item.updatedAt = new Date(Date.UTC(2026, 0, ++jour)).toISOString();
    expect(await lire()).toBe(
      "Vérification partielle. Un élément du même nom peut déjà exister. Vérifiez le dossier dans Fichiers avant d'autoriser le dépôt.",
    );
  });

  test("un élément modifié pendant la lecture décale la suite : la liste est relue une fois (#2161)", async () => {
    const { check } = setup(60);
    const real = globalThis.fetch;
    /** Combien de lectures un changement vient encore déranger. */
    const deranger = async (fois: number) => {
      let jour = 0;
      globalThis.fetch = (async (input: URL, init: RequestInit) => {
        const reponse = await real(input, init);
        if (
          input.pathname.endsWith("/children/") &&
          !input.searchParams.has("page") &&
          fois-- > 0
        ) {
          const dernier = [...fake.items.values()].at(-1);
          if (dernier)
            dernier.updatedAt = new Date(
              Date.UTC(2027, 0, ++jour),
            ).toISOString();
        }
        return reponse;
      }) as unknown as typeof fetch;
      try {
        return await check();
      } finally {
        globalThis.fetch = real;
      }
    };
    expect(await deranger(1)).toMatchObject({
      args: { filename: "autre.txt" },
    });
  });

  test("à la racine, la carte dit aussi les éléments modifiés en dernier, et ne promet rien d'un nom illisible (#2161)", async () => {
    setup(120, 20, true);
    const carte = async () =>
      await readBeforeApproval(
        "upload_file",
        { filename: "autre.txt", content: "Contenu" },
        async () => ({
          url: fake.driveApiUrl,
          actorId: "alice",
          token: fake.issueAccessToken("alice"),
        }),
        fake.environment(),
      );
    expect(await carte()).toMatchObject({
      args: {
        folderCheck:
          "Vérification partielle. Aucun des 100 éléments modifiés en dernier à la racine de Fichiers ne porte ce nom. Un élément plus ancien peut le porter : vérifiez la racine de Fichiers avant d'autoriser le dépôt.",
      },
    });
    const premier = [...fake.items.values()][1];
    if (!premier) throw new Error("Élément attendu.");
    premier.title = "";
    expect(await carte()).toMatchObject({
      args: {
        folderCheck: expect.stringContaining("peut déjà exister"),
      },
    });
  });

  test("aucun repli sur 403 en cours de recherche, ni liste vide en cas de coupure ou de page incohérente", async () => {
    const { list, check } = setup(26);
    const real = globalThis.fetch;
    const repeated = file(1);
    const partial = {
      results: [repeated],
      count: 2,
      next: "https://ailleurs.test/?page=49",
    };
    const responses = [
      () => new Response(null, { status: 403 }),
      () => {
        throw new Error("network lost");
      },
      () => Response.json({ results: [repeated], count: 2, next: null }),
      () => Response.json({ results: [file(2)], count: 3, next: null }),
      () => Response.json({ results: [], count: 2, next: null }),
      () => Response.json({ results: [null], count: 2, next: null }),
      () =>
        Response.json({
          results: [file(2)],
          count: 2,
          next: "https://ailleurs.test/",
        }),
      () => Response.json({ unexpected: [] }),
    ];
    try {
      for (const next of responses) {
        const paths: string[] = [];
        globalThis.fetch = (async (input: URL, init: RequestInit) => {
          if (
            !input.pathname.endsWith("/children/") &&
            !input.pathname.endsWith("/search/")
          )
            return real(input, init);
          paths.push(input.href);
          return input.searchParams.has("page")
            ? next()
            : Response.json(partial);
        }) as unknown as typeof fetch;
        const result = await list({ query: "devis" }, "search_files");
        expect(result.isError).toBe(true);
        expect(result.text).not.toContain("ailleurs");
        expect(paths).toEqual([
          `${fake.driveApiUrl}/items/search/?title=devis`,
          `${fake.driveApiUrl}/items/search/?title=devis&page=2`,
        ]);
        expect(await check()).toMatchObject({
          refusal: expect.stringContaining("could not be verified"),
        });
      }
    } finally {
      globalThis.fetch = real;
    }
  });
});
