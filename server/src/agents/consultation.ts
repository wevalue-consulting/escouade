// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#82) : ce qu'un spécialiste consulté par son chef d'équipe peut faire. Lire, et rien
 * d'autre (spec 01, « Ce qu'on ajoute », 3).
 *
 * UNE LISTE BLANCHE, COMME POUR UN POINT DE SUIVI, AVEC UN AUTRE CRITÈRE. Le tour du spécialiste
 * porte l'initiateur `consultation`, que lisent deux portes :
 *  - `restrictToolsForRun` (`proactive/restriction.ts`), qui ne propose que la liste blanche et
 *    revérifie chaque outil à son exécution ;
 *  - la porte de chaque appel (`plugins/plugin-store/calls.ts`), qui refuse tout autre appel avant la
 *    règle, le coffre et le fournisseur, et écrit `mcp.call_rejected` au registre.
 *
 * Les outils d'application admis sont ceux que `reviewedRead` admet : l'entrée de catalogue nomme
 * l'outil dans ses lectures revues, aucune liste d'écritures ne le nomme, et il ne détruit rien. Ni
 * `classifyTool` ni `labelledRead`, qui croient un courtier ou le serveur lui-même. Et pas la
 * condition `ownCredential` d'un point de suivi : une application à clé de service, comme Grist
 * (spec 05), est admise si son entrée nomme ses lectures.
 *
 * Les outils intégrés sont admis par leur nom, jamais par leur ref (la raison est celle de
 * `PROACTIVE_OWN_READS`) : trois lectures, et rien d'autre. Un outil intégré ajouté plus tard est
 * refusé tant qu'on ne l'admet pas ici.
 *
 * LE WEB PUBLIC RESTE FERMÉ. Décision de Félix du 4 décembre 2026 (retour du pilotage sur la PR 72) :
 * un spécialiste consulté ne cherche pas sur le web en v1, parce qu'une requête écrite après un
 * contenu tiers partirait vers les moteurs. SearXNG n'a pas de lectures revues, mais Exa et Firecrawl
 * en ont : les entrées de recherche sur le web (`RESEARCH_TOOLS`) sont donc refusées par leur nom,
 * quelles que soient leurs listes.
 *
 * LÉGIFRANCE, OUTIL PAR OUTIL (#1785, spec 25 question 13). Lire un article et vérifier des références
 * sont admis : leurs champs ont une forme fixe, vérifiée avant l'envoi. `search_texts` envoie des mots
 * libres vers PISTE et la DILA : il est fermé seul ({@link motsLibresVersLExterieur}), aux deux endroits
 * qui ferment le web, la porte de chaque appel ({@link luEnConsultation}) et la liste de ce qu'un
 * spécialiste peut lire ({@link createConsultationScope}). Pas par `RESEARCH_TOOLS` : y ranger
 * Légifrance fermerait ses trois outils, et en ferait un fournisseur de recherche sur le web.
 *
 * Ce module n'importe que le catalogue et des types : la porte de chaque appel le lit aussi.
 */

import { RESEARCH_TOOLS } from "@openbot/shared/research";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { type CatalogueEntry, reviewedRead } from "../plugins/catalogue";

/** L'initiateur d'une consultation. */
export type ConsultationInitiator = Extract<
  AuditInitiator,
  { kind: "consultation" }
>;

/**
 * L'initiateur du tour d'un spécialiste consulté : l'identifiant du tour du chef d'équipe, et ce qui
 * a lancé la demande. `origin` est toujours la racine, comme pour un relais (`handoffInitiator`) :
 * un chef d'équipe qui tourne pour un relais passe l'origine de ce relais, pas le relais.
 */
export function consultationInitiator(
  chefRunId: string,
  source: AuditInitiator | undefined,
): ConsultationInitiator {
  const origin =
    source?.kind === "handoff" || source?.kind === "consultation"
      ? source.origin
      : source;
  return origin
    ? { kind: "consultation", id: chefRunId, origin }
    : { kind: "consultation", id: chefRunId };
}

/** Le tour est-il celui d'un spécialiste consulté. */
export function isConsultationInitiator(
  initiator: AuditInitiator | undefined | null,
): initiator is ConsultationInitiator {
  return initiator?.kind === "consultation";
}

/**
 * Les outils intégrés qu'un spécialiste consulté peut appeler, par leur nom : lire la mémoire de la
 * personne, chercher parmi les outils déjà proposés, dire qu'une application n'est pas connectée.
 */
export const CONSULTATION_OWN_READS: ReadonlySet<string> = new Set([
  "recall_personal_memory",
  "search_tools",
  "show_app_access",
]);

/** Une entrée de recherche sur le web public, fermée à une consultation quelles que soient ses listes. */
export function rechercheSurLeWeb(serverId: string): boolean {
  return Object.hasOwn(RESEARCH_TOOLS, serverId);
}

/** Les lectures revues qui envoient des mots libres hors du déploiement, par ref (#1785). */
const MOTS_LIBRES_VERS_L_EXTERIEUR: ReadonlySet<string> = new Set([
  "legifrance/search_texts",
]);

/** Escouade (#1785) : un outil fermé seul à une consultation, quand le reste de son application est admis. */
export function motsLibresVersLExterieur(ref: string): boolean {
  return MOTS_LIBRES_VERS_L_EXTERIEUR.has(ref);
}

/**
 * Un outil d'application qu'une consultation peut appeler : une lecture revue (`reviewedRead`), hors
 * recherche sur le web public et hors outil qui envoie des mots libres (#1785).
 */
export function luEnConsultation(
  entry: CatalogueEntry | null,
  serverId: string,
  toolName: string,
  tool: { destructive: boolean; unclassified?: boolean },
): boolean {
  if (motsLibresVersLExterieur(`${serverId}/${toolName}`)) return false;
  return !rechercheSurLeWeb(serverId) && reviewedRead(entry, toolName, tool);
}

/**
 * Ce que lit le spécialiste qui appelle un outil hors de la liste blanche, derrière `Refused.`. Le même
 * texte, sans la marque, dans son fil.
 */
export function refusHorsConsultation(outil: string): string {
  return `${outil} n'est pas disponible pendant une consultation, qui ne fait que lire. Si une action est utile, propose-la dans ta réponse.`;
}

/** Les outils d'application qu'une consultation peut appeler, par ref. */
export type ConsultationReads = ReadonlySet<string>;

/**
 * Ce qu'un spécialiste consulté peut lire pour cette personne, demandé à chaque fois : au chargement,
 * avant chaque appel. Une liste revue modifiée entre deux appels compte au suivant.
 */
export type ConsultationScope = (
  ownerUserId: string,
  agentId: string,
) => Promise<ConsultationReads>;

/** Un serveur tel que le magasin le liste, pour ce que la portée en lit. */
export type ConsultationScopeServer = {
  id: string;
  tools: readonly { ref: string; reviewedRead: boolean }[];
};

export function createConsultationScope(deps: {
  catalogue: { listServers(): Promise<readonly ConsultationScopeServer[]> };
}): ConsultationScope {
  return async () => {
    const reads = new Set<string>();
    for (const server of await deps.catalogue.listServers()) {
      if (rechercheSurLeWeb(server.id)) continue;
      for (const tool of server.tools) {
        if (motsLibresVersLExterieur(tool.ref)) continue;
        if (tool.reviewedRead) reads.add(tool.ref);
      }
    }
    return reads;
  };
}
