// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#884) : le serveur MCP Judilibre en Streamable HTTP, sans session.
 *
 * Escouade ouvre un client neuf pour chaque listage et chaque appel (`withClient`,
 * `server/src/plugins/mcp.ts`) : un serveur sans session (`sessionIdGenerator` absent) lui convient,
 * et chaque requête reçoit son propre serveur MCP et son propre transport, comme le SDK le demande
 * dans ce mode.
 *
 * `/mcp` exige la clé d'accès (`Authorization: Bearer <JUDILIBRE_MCP_CLE>`), comparée en temps
 * constant : c'est le « jeton d'accès » qu'un administrateur donne à Escouade en ajoutant le serveur
 * par adresse. `/sante` répond sans clé et ne dit rien d'autre que « ok ».
 */
import { timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { DEFINITIONS, OUTILS } from "./outils";
import type { ClientPiste } from "./piste";

export const VERSION = "1.0.0";

function serveurMcp(piste: ClientPiste, journal: (ligne: string) => void) {
  const serveur = new Server(
    { name: "judilibre", title: "Judilibre", version: VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        "Décisions de la justice judiciaire française (Judilibre, Cour de cassation), en lecture seule. Données pseudonymisées, Licence Ouverte 2.0. Citez chaque décision par sa juridiction, sa date, son numéro et son lien officiel ; n'inventez jamais une référence.",
    },
  );
  serveur.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: DEFINITIONS.map((definition) => ({ ...definition })) as never,
  }));
  serveur.setRequestHandler(CallToolRequestSchema, async (requete) => {
    const outil = OUTILS[requete.params.name];
    if (!outil) {
      return {
        content: [
          { type: "text", text: `Outil inconnu : ${requete.params.name}.` },
        ],
        isError: true,
      };
    }
    const debut = Date.now();
    try {
      const resultat = await outil(piste, requete.params.arguments ?? {});
      journal(
        `outil ${requete.params.name} : ${resultat.isError ? "erreur" : "ok"} en ${Date.now() - debut} ms`,
      );
      return resultat;
    } catch {
      // Un message imprévu n'est ni journalisé ni rendu : il pourrait citer une adresse ou un corps.
      journal(`outil ${requete.params.name} : erreur imprévue`);
      return {
        content: [
          {
            type: "text",
            text: "Le connecteur Judilibre a rencontré une erreur imprévue. Réessayez plus tard ; ne répondez pas de mémoire à la place.",
          },
        ],
        isError: true,
      };
    }
  });
  return serveur;
}

function cleValide(entete: string | null, cle: string): boolean {
  const attendu = Buffer.from(`Bearer ${cle}`);
  const recu = Buffer.from(entete?.trim() ?? "");
  return recu.length === attendu.length && timingSafeEqual(recu, attendu);
}

export type OptionsServeur = {
  piste: ClientPiste;
  cleAcces: string;
  journal?: (ligne: string) => void;
};

/** Le gestionnaire HTTP, à passer à `Bun.serve` (ou à appeler directement dans les tests). */
export function gestionnaire(options: OptionsServeur) {
  const journal = options.journal ?? ((ligne) => console.log(ligne));
  return async (requete: Request): Promise<Response> => {
    const { pathname } = new URL(requete.url);
    if (pathname === "/sante" && requete.method === "GET") {
      return new Response("ok");
    }
    if (pathname !== "/mcp") {
      return new Response("Introuvable", { status: 404 });
    }
    if (!cleValide(requete.headers.get("authorization"), options.cleAcces)) {
      journal("requête MCP refusée : clé d'accès absente ou fausse");
      return new Response("Clé d'accès absente ou fausse", {
        status: 401,
        headers: { "WWW-Authenticate": "Bearer" },
      });
    }
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const serveur = serveurMcp(options.piste, journal);
    await serveur.connect(transport);
    try {
      return await transport.handleRequest(requete);
    } finally {
      // La réponse JSON est déjà complète : le serveur de cette requête peut se fermer.
      void serveur.close().catch(() => {});
    }
  };
}
