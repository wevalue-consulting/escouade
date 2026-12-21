// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1786, spec 25 §4, « Terminé quand » 9) : la démonstration de `cite-a-legal-text` sur un
 * projet de délibération fictif, sans compte PISTE.
 *
 * CE QUI EST VRAI : le collègue du paquet par défaut (ses consignes et ses compétences), le prompt et
 * les outils que le serveur lui compose, l'enveloppe des contenus extérieurs, et l'application
 * Légifrance (`callTool`). CE QUI EST SIMULÉ : les réponses de PISTE (`./piste.ts`, qui dit d'où vient
 * chacune), et l'article transféré, composé ici. Le magasin des applications est remplacé par une liste
 * d'outils accordés : le vrai, avec le registre et les services, est éprouvé par
 * `legifrance.integration.test.ts`.
 *
 * Deux lecteurs : `citer-un-texte-de-loi.test.ts`, avec un modèle injecté, et
 * `server/scripts/demonstration-visas.ts`, qui la rejoue avec un modèle de votre choix.
 */
import { readFileSync } from "node:fs";
import type { Message } from "@ag-ui/client";
import { createActorAgentResolver } from "../../src/agents/agent-resolver";
import {
  type RegisteredAgent,
  type RuntimeModel,
  registeredAgentFromRow,
} from "../../src/copilot";
import {
  callTool,
  listTools,
  oublierLesCodes,
} from "../../src/plugins/legifrance";
import { oublierLegifrance } from "../../src/plugins/legifrance-acces";
import { toolNameFor } from "../../src/plugins/plugin-store/model";
import type { SelectableSkill } from "../../src/plugins/selection";
import { grantedTools } from "../../src/plugins/tools";
import {
  loadTenantPackage,
  type StarterSuggestion,
} from "../../src/tenant-package";
import {
  ARRETE_JO,
  articleRendu,
  CGCT,
  json,
  pisteSimule,
  poserPiste,
} from "./piste";

const RACINE = new URL("../../../", import.meta.url);

/** Le projet que la personne colle : six visas, dont deux seulement à garder tels quels. */
export const PROJET = readFileSync(
  new URL("docs/guide/exemples/deliberation/projet-visas.txt", RACINE),
  "utf8",
);
export const SEANCE = "2027-01-14";

/** Les visas du projet, dans l'ordre, tels qu'un collègue IA les demande à `check_references`. */
export const REFERENCES = [
  { code: "Code de l'urbanisme", article: "R. 421-1" },
  { text_nature: "loi", text_number: "78-17", text_date: "1978-01-06" },
  // Sans numéro : son identifiant vient de `search_texts`.
  { text_id: ARRETE_JO },
  { code: "Code du travail", article: "R. 4217-2" },
  {
    code: "Code général des collectivités territoriales",
    article: "L. 2121-99",
  },
  {
    code: "Code général des collectivités territoriales",
    article: "L. 9999-1",
  },
].map((reference) => ({ ...reference, date: SEANCE }));

/** Composé ici : le numéro, l'identifiant et les dates n'existent pas. */
const TRANSFERE = {
  cid: "LEGIARTI000000000104",
  num: "L2121-99",
  origine: "LEGI" as const,
  parent: {
    cid: CGCT,
    titre: "Code général des collectivités territoriales",
    nature: "CODE",
  },
};
const VERSION_TRANSFEREE = {
  id: TRANSFERE.cid,
  etat: "TRANSFERE",
  debut: "1996-02-24",
  fin: "2020-01-01",
  texte: "<p>Article composé pour la démonstration.</p>",
};
const iso = (jour: string) => `${jour}T00:00:00.000+0000`;

/** Un PISTE simulé qui connaît aussi l'article transféré ; tout autre hôte garde le vrai `fetch`. */
export function ouvrirPisteFictif(avant?: Parameters<typeof pisteSimule>[0]) {
  const rendreEnvironnement = poserPiste();
  oublierLegifrance();
  oublierLesCodes();
  const vrai = globalThis.fetch;
  const piste = pisteSimule((requete) => {
    const { chemin, corps, brut } = requete;
    const dAbord = avant?.(requete);
    if (dAbord) return dAbord;
    if (chemin === "/consult/getArticle" && corps.id === VERSION_TRANSFEREE.id)
      return json({
        article: articleRendu(
          { ...TRANSFERE, versions: [VERSION_TRANSFEREE] },
          VERSION_TRANSFEREE,
        ),
      });
    if (
      chemin !== "/search" ||
      corps.fond !== "CODE_ETAT" ||
      !brut.includes(`"${TRANSFERE.num}"`)
    )
      return undefined;
    return json({
      totalResultNumber: 1,
      totalArticleResultNumber: 1,
      results: [
        {
          moreArticle: false,
          nature: "CODE",
          titles: [
            {
              id: `${CGCT}_01-01-2020`,
              cid: CGCT,
              title: TRANSFERE.parent.titre,
              nature: "CODE",
            },
          ],
          sections: [
            {
              extracts: [
                {
                  id: VERSION_TRANSFEREE.id,
                  num: TRANSFERE.num,
                  type: "articles",
                  legalStatus: VERSION_TRANSFEREE.etat,
                  dateDebut: iso(VERSION_TRANSFEREE.debut),
                  dateFin: iso(VERSION_TRANSFEREE.fin),
                },
              ],
            },
          ],
        },
      ],
    });
  });
  const simule = globalThis.fetch;
  globalThis.fetch = ((entree: string | URL | Request, init?: RequestInit) => {
    const adresse = String(entree instanceof Request ? entree.url : entree);
    return new URL(adresse).hostname.endsWith("piste.gouv.fr")
      ? simule(entree, init)
      : vrai(entree, init);
  }) as typeof fetch;
  return {
    piste,
    fermer() {
      globalThis.fetch = vrai;
      rendreEnvironnement();
      oublierLegifrance();
      oublierLesCodes();
    },
  };
}

/** Un collègue du paquet par défaut, tel que le serveur l'enregistre, avec ses compétences. */
export async function collegueDuPaquet(id: string): Promise<{
  agent: RegisteredAgent;
  competences: SelectableSkill[];
  propositions: StarterSuggestion[];
}> {
  const paquet = await loadTenantPackage(
    new URL("examples/service-public", RACINE).pathname,
  );
  const collegue = paquet.agents.find((candidat) => candidat.id === id);
  const agent = collegue && registeredAgentFromRow(collegue);
  if (!collegue || !agent) throw new Error(`${id} manque au paquet`);
  return {
    agent,
    propositions: collegue.starterSuggestions ?? [],
    competences: paquet.skills
      .filter(({ slug }) => collegue.skills.includes(slug))
      .map(({ slug, title, summary, tools, instructions }) => ({
        slug,
        title,
        summary: summary ?? "",
        tools,
        ...(instructions ? { instructions } : {}),
      })),
  };
}

export type AppelJoue = {
  /** Le nom de l'outil tel que le fil le garde, et son résultat dans son enveloppe. */
  nom: string;
  args: Record<string, unknown>;
  resultat: string;
};

/** Une application accordée au collègue : son nom de serveur, ce qu'elle annonce, et son appel. */
export type ApplicationAccordee = {
  serveur: string;
  lister: () => Promise<
    Pick<
      Awaited<ReturnType<typeof listTools>>[number],
      "name" | "description" | "inputSchema"
    >[]
  >;
  appeler: (
    outil: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => ReturnType<typeof callTool>;
};

export const LEGIFRANCE: ApplicationAccordee = {
  serveur: "legifrance",
  lister: async () => listTools(),
  appeler: (outil, args, signal) =>
    callTool(
      { url: "builtin://legifrance", ...(signal ? { signal } : {}) },
      outil,
      args,
    ),
};

/**
 * Un tour du collègue, tous les outils de ses applications accordés : ceux de Légifrance, sauf si
 * `applications` en dit d'autres. Rend les messages du sujet après le tour, pour le suivant, et chaque
 * appel d'outil.
 */
export async function jouerUnTour(options: {
  collegue: Pick<
    Awaited<ReturnType<typeof collegueDuPaquet>>,
    "agent" | "competences"
  >;
  modele: RuntimeModel;
  cle: string;
  messages: Message[];
  applications?: readonly ApplicationAccordee[];
}): Promise<{ messages: Message[]; reponse: string; appels: AppelJoue[] }> {
  const { agent, competences } = options.collegue;
  const appels: AppelJoue[] = [];
  const applications = options.applications ?? [LEGIFRANCE];
  const outils = (
    await Promise.all(
      applications.map(async ({ serveur, lister }) =>
        (
          await lister()
        ).map(({ name, description, inputSchema }) => ({
          ref: `${serveur}/${name}`,
          toolName: toolNameFor(`${serveur}/${name}`),
          description,
          inputSchema,
          destructive: false,
          read: true,
        })),
      ),
    )
  ).flat();
  const magasin = {
    listForAgent: async () => ({ tools: outils, skills: [] }),
    accountChoicesForServers: async () => new Map(),
    callTool: ({
      ref,
      args,
      signal,
    }: {
      ref: string;
      args: Record<string, unknown>;
      signal?: AbortSignal;
    }) => {
      const [serveur, outil] = ref.split("/");
      const tenue = applications.find((une) => une.serveur === serveur);
      if (!tenue) throw new Error(`${ref} n'est pas accordé`);
      return tenue.appeler(String(outil), args, signal);
    },
  } as unknown as Parameters<typeof grantedTools>[0]["store"];
  const joue = (
    await createActorAgentResolver({
      loadAgents: async () => [agent],
      model: options.modele,
      resolveModelApiKey: async () => options.cle,
      loadToolsForActor: (actorId) => async (botId) =>
        (
          await grantedTools({ store: magasin, botId, actorId })
        ).map((outil) => ({
          ...outil,
          execute: async (args: unknown, execution) => {
            const resultat = String(await outil.execute(args, execution));
            appels.push({
              nom: outil.name,
              args: args as Record<string, unknown>,
              resultat,
            });
            return resultat;
          },
        })),
      selectionForActor: () => ({
        loadSkills: async () => competences,
        choose: async () => null,
      }),
    }).resolveAgentForActor({ id: "personne-fictive", role: "user" }, agent.id)
  ).clone();
  joue.setMessages(options.messages);
  await joue.runAgent();
  // `clone` d'AG-UI rend `any`.
  const messages: Message[] = joue.messages;
  const derniere = messages.filter(({ role }) => role === "assistant").at(-1);
  return {
    messages,
    reponse: typeof derniere?.content === "string" ? derniere.content : "",
    appels,
  };
}
