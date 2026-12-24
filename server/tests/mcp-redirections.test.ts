// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { accountOfTool, callTool, listTools } from "../src/plugins/mcp";
import { transientFailure } from "../src/plugins/transient";

/**
 * Escouade (#1929) : une redirection d'un serveur MCP n'est suivie que sur sa propre origine. Deux
 * vrais serveurs HTTP sur la boucle locale : celui que l'administrateur a ajouté, et un autre, qui
 * répondrait volontiers et note tout ce qu'il reçoit.
 */
type Recue = {
  methode: string;
  chemin: string;
  corps: string;
  autorisation: string | null;
};

/** Un serveur MCP minimal, sans état : une réponse JSON par demande, son nom dans le texte. */
async function repondreMcp(nom: string, request: Request, corps: string) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const demande = JSON.parse(corps) as { id?: number; method: string };
  if (demande.id === undefined) return new Response(null, { status: 202 });
  const outil = {
    name: "lire",
    description: `Lire chez ${nom}`,
    inputSchema: { type: "object" },
  };
  const result =
    demande.method === "initialize"
      ? {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: nom, version: "1" },
        }
      : demande.method === "tools/list"
        ? { tools: [outil] }
        : { content: [{ type: "text", text: `réponse de ${nom}` }] };
  return Response.json({ jsonrpc: "2.0", id: demande.id, result });
}

let recuesAjoute: Recue[] = [];
let recuesAutre: Recue[] = [];
/** Ce que le serveur ajouté répond à la place de MCP, ou rien. */
let detour: (request: Request, corps: string) => Response | null = () => null;

const serveur = (
  nom: string,
  noter: (recue: Recue) => void,
  avant: (request: Request, corps: string) => Response | null = () => null,
) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const corps = await request.text();
      noter({
        methode: request.method,
        chemin: new URL(request.url).pathname,
        corps,
        autorisation: request.headers.get("authorization"),
      });
      return avant(request, corps) ?? (await repondreMcp(nom, request, corps));
    },
  });

const autre = serveur("l'autre", (recue) => recuesAutre.push(recue));
const ajoute = serveur(
  "l'ajouté",
  (recue) => recuesAjoute.push(recue),
  (request, corps) => detour(request, corps),
);
const url = `http://127.0.0.1:${ajoute.port}/mcp`;
const connexion = { url, token: "jeton-de-l-application" };

/** Une redirection : `new Response` et non `Response.redirect`, qui refuse une adresse relative. */
const vers = (status: number, location: string) =>
  new Response(null, { status, headers: { location } });

beforeEach(() => {
  recuesAjoute = [];
  recuesAutre = [];
  detour = () => null;
});
afterAll(async () => {
  await ajoute.stop(true);
  await autre.stop(true);
});

const REFUS = "The app answered with a redirect to another address";

describe("une redirection vers une autre origine n'est pas suivie (#1929)", () => {
  test("le témoin : sans redirection, l'appel passe, et l'autre serveur répondrait", async () => {
    expect((await callTool(connexion, "lire", {})).text).toBe(
      "réponse de l'ajouté",
    );
    expect(
      (await callTool({ url: `http://127.0.0.1:${autre.port}/` }, "lire", {}))
        .text,
    ).toBe("réponse de l'autre");
  });

  test.each([301, 302, 303, 307, 308])(
    "%d : l'autre serveur ne reçoit rien, et l'erreur dit quoi faire",
    async (status) => {
      detour = () => vers(status, `http://127.0.0.1:${autre.port}/mcp`);
      for (const appel of [
        () => callTool(connexion, "lire", { dossier: "confidentiel" }),
        () => listTools(connexion),
        () => accountOfTool(connexion, "lire"),
      ]) {
        const erreur = await appel().then(
          () => null,
          (error: Error) => error,
        );
        expect(erreur?.message).toStartWith(REFUS);
        expect(erreur?.message).toContain("add the app again");
        // Ni l'adresse choisie par le serveur, ni une relance qui la redemanderait.
        expect(erreur?.message).not.toContain(String(autre.port));
        expect(transientFailure(erreur)).toBe(false);
      }
      expect(recuesAutre).toEqual([]);
    },
  );

  test("seul l'appel de l'outil redirigé, après une ouverture saine : l'outil échoue, l'autre ne reçoit rien", async () => {
    detour = (_, corps) =>
      corps.includes('"tools/call"')
        ? vers(307, `http://127.0.0.1:${autre.port}/mcp`)
        : null;
    expect(await listTools(connexion)).toHaveLength(1);
    await expect(
      callTool(connexion, "lire", { dossier: "confidentiel" }),
    ).rejects.toThrow(REFUS);
    expect(recuesAutre).toEqual([]);
  });

  test("un autre port, un autre protocole ou un autre nom de la même machine est une autre origine", async () => {
    for (const location of [
      `http://localhost:${ajoute.port}/mcp`,
      `https://127.0.0.1:${ajoute.port}/mcp`,
      `//127.0.0.1:${autre.port}/mcp`,
      "http://[illisible/",
      "file:///etc/hostname",
    ]) {
      detour = () => vers(307, location);
      await expect(listTools(connexion)).rejects.toThrow(REFUS);
    }
    expect(recuesAutre).toEqual([]);
  });

  test("de proche en proche : une redirection chez lui, puis une vers l'autre", async () => {
    detour = (request) =>
      new URL(request.url).pathname === "/mcp"
        ? vers(307, "/etape")
        : vers(307, `http://127.0.0.1:${autre.port}/mcp`);
    await expect(listTools(connexion)).rejects.toThrow(REFUS);
    expect(recuesAjoute.map(({ chemin }) => chemin)).toEqual([
      "/mcp",
      "/etape",
    ]);
    expect(recuesAutre).toEqual([]);
  });
});

describe("sur la même origine, elle est suivie (#1929)", () => {
  test.each([307, 308])(
    "%d : la demande repart telle quelle, avec son corps et son jeton",
    async (status) => {
      detour = (request) =>
        new URL(request.url).pathname === "/mcp" ? vers(status, "/mcp/") : null;
      expect((await callTool(connexion, "lire", { page: 3 })).text).toBe(
        "réponse de l'ajouté",
      );
      const suivie = recuesAjoute.find(
        ({ chemin, corps }) =>
          chemin === "/mcp/" && corps.includes('"tools/call"'),
      );
      expect(suivie?.methode).toBe("POST");
      expect(suivie?.corps).toContain('"page":3');
      expect(suivie?.autorisation).toBe("Bearer jeton-de-l-application");
    },
  );

  test.each([301, 302, 303])(
    "%d : le POST devient un GET sans corps, comme pour fetch",
    async (status) => {
      detour = (request) =>
        new URL(request.url).pathname === "/mcp" ? vers(status, "/mcp/") : null;
      await expect(listTools(connexion)).rejects.toThrow("405");
      expect(
        recuesAjoute.find(({ chemin }) => chemin === "/mcp/"),
      ).toMatchObject({ methode: "GET", corps: "" });
    },
  );

  test("une boucle s'arrête après trois redirections", async () => {
    detour = () => vers(307, "/mcp");
    await expect(listTools(connexion)).rejects.toThrow(
      "kept redirecting the request",
    );
    expect(recuesAjoute).toHaveLength(4);
  });
});
