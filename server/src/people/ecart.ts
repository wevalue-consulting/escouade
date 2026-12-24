// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import type { PeopleStore } from "./store";

/**
 * Escouade (#645, spec 17, suite de #633) : UNE PERSONNE ÉCARTÉE N'AGIT PLUS, MÊME SANS ÉCRAN.
 *
 * Le retrait de l'accès ferme ses sessions et refuse sa connexion suivante (`people/store.ts`,
 * `revoke`, ou l'annuaire par SCIM, `auth/scim.ts`). Une tâche programmée, elle, agit « en tant
 * que » la personne, sans session : elle tournait encore, avec ses données et en son nom. Elle lit
 * donc ceci avant d'agir, en base, au moment même, jamais d'après une copie.
 *
 * La même lecture que les réponses par les canaux de remise (`delivery/scope.ts`) :
 * - la personne, par `people.find`, qui lit `revoked_access` ; absente, elle est écartée aussi ;
 * - son rôle, par `actorFor`, celui que le tour lui-même lit (`index.ts`) : il lève {@link SansRole}
 *   quand la personne n'en a plus.
 *
 * UNE PANNE N'EST PAS UNE RÉPONSE (revue de la PR 662). Toute autre erreur, une base indisponible
 * par exemple, remonte telle quelle : lue comme « pas de rôle », elle aurait clos pour de bon la
 * décision d'une personne qui en a un. L'appelant échoue alors fermé, sans rien clore : le lanceur
 * saute ce passage, la boucle des reprises rend la reprise et la retente.
 */
export type Ecart = "person_removed" | "no_role";

/**
 * Escouade (#645) : ce que lève `actorFor` quand la personne n'a plus de rôle. Une classe à part,
 * pour que la vérification ne prenne pas une autre erreur pour celle-là.
 */
export class SansRole extends Error {
  override name = "SansRole";
}

/** #1144 : sous verrou, les deux lectures empruntent la connexion du départ.
 * Reprendre une connexion du pool pourrait bloquer tous les travailleurs. */
export type EcartDeLaPersonne = (
  userId: string,
  connection?: Pick<Database, "select">,
) => Promise<Ecart | null>;

export function createEcartDeLaPersonne(deps: {
  people: Pick<PeopleStore, "find">;
  actorFor: (
    userId: string,
    connection?: Pick<Database, "select">,
  ) => Promise<AgentActor>;
}): EcartDeLaPersonne {
  return async (userId, connection) => {
    const person = await deps.people.find(userId, connection);
    if (!person || person.revoked) return "person_removed";
    try {
      await deps.actorFor(userId, connection);
    } catch (error) {
      if (error instanceof SansRole) return "no_role";
      throw error;
    }
    return null;
  };
}

/**
 * Escouade (#663) : ce qui tourne au nom de la personne, sans écran, et dont un passage peut être
 * sauté : une tâche programmée (#645), le run d'un objectif, un réveil.
 */
export type Passage = "routine" | "goal" | "follow-up";

const NOM_DU_PASSAGE: Record<Passage, string> = {
  routine: "the routine",
  goal: "the goal",
  "follow-up": "the follow-up",
};

/**
 * Escouade (#645) : la raison d'un passage sauté, sur la ligne du passage (`routine_runs.error`),
 * que la page des tâches programmées montre. Le style de `BOT_PAUSED_REASON`.
 *
 * Escouade (#663) : la même phrase pour le run d'un objectif (`responsibility_runs.error`) et pour
 * un réveil (son issue), chacun nommé.
 */
export function passageSauteParce(ecart: Ecart, passage: Passage): string {
  const quoi = NOM_DU_PASSAGE[passage];
  return ecart === "person_removed"
    ? `Its owner's access was removed, so ${quoi} did not run.`
    : `Its owner has no role on this deployment any more, so ${quoi} did not run.`;
}

/**
 * Escouade (#645) : la raison d'un passage que la vérification n'a pas pu lire (une panne de la
 * base). Sauté, sans tour : le passage suivant relit.
 */
export function passageIllisible(passage: Passage): string {
  return `Its owner's access could not be checked, so ${NOM_DU_PASSAGE[passage]} did not run.`;
}

/** Escouade (#645) : {@link passageIllisible} d'une tâche programmée. */
export const ECART_ILLISIBLE = passageIllisible("routine");

/**
 * Escouade (#663) : la raison d'une réponse à une question que la boucle des réponses ne reprend
 * pas, gardée sur sa ligne de file (`last_error`) pour l'exploitant. La personne ne la lit pas :
 * elle n'a plus accès.
 */
export function reponseNonRepriseParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "The access of the person who answered was removed, so the answer was not picked up."
    : "The person who answered has no role on this deployment any more, so the answer was not picked up.";
}

/**
 * Escouade (#1856) : la raison d'un travail que rien ne reprend après une connexion à un site. Sur la
 * ligne de file, et sur le passage de routine ou le run d'objectif qui attendait la connexion.
 */
export function connexionNonRepriseParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "The access of the person asked to sign in was removed, so the work was not picked up."
    : "The person asked to sign in has no role on this deployment any more, so the work was not picked up.";
}

/** Escouade (#1868) : la même chose pour un travail arrêté sur une demande d'aide dans le navigateur. */
export function aideNonRepriseParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "The access of the person this work is for was removed, so the work was not picked up."
    : "The person this work is for has no role on this deployment any more, so the work was not picked up.";
}

/** Escouade (#2021) : la même chose pour une tâche programmée arrêtée sur un compte à connecter. */
export const compteNonReprisParce = aideNonRepriseParce;

/**
 * Escouade (#663) : la raison d'une réponse que la vérification n'a pas pu lire. Rendue sans essai
 * compté : la boucle la reprend plus tard, et relit.
 */
export const REPONSE_NON_VERIFIEE =
  "The access of the person who answered could not be checked, so the answer was not picked up yet.";

/**
 * Escouade (#663) : la raison de l’arrêt des tours de groupe, même si un collègue a déjà répondu, gardée sur sa
 * ligne de file (`last_error`) pour l'exploitant. Rien n'est écrit dans la conversation : tous ses
 * membres la lisent, et n'ont pas à apprendre que l'accès d'une personne a été retiré.
 */
export function tourDeGroupeSauteParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "The access of the person this turn runs for was removed, so no further Bot turn was started."
    : "The person this turn runs for has no role on this deployment any more, so no further Bot turn was started.";
}

/**
 * Escouade (#663) : ce que lit le modèle quand un sous-agent, ou une consultation, n'est pas lancé
 * parce que la personne est écartée, ou que la vérification n'a pas pu lire. Après le marqueur de
 * refus, comme les autres refus de l'outil (`agents/subagent.ts`).
 */
export function sousAgentRefuseParce(ecart: Ecart | "illisible"): string {
  switch (ecart) {
    case "person_removed":
      return "No subagent was started: the access of the person you work for was removed. Stop here.";
    case "no_role":
      return "No subagent was started: the person you work for has no role on this deployment any more. Stop here.";
    case "illisible":
      return "No subagent was started: the access of the person you work for could not be checked. Stop here.";
  }
}

/**
 * Escouade (#645, revue de la PR 662) : ce qu'est devenue l'action validée quand la suite s'arrête,
 * lu sur la demande. `faite` : consommée, avec un résultat sans erreur. `peut-etre` : consommée sans
 * résultat, ou avec une erreur (l'action a commencé). `pas-faite` : jamais consommée.
 */
export type EtatDeLAction = "faite" | "peut-etre" | "pas-faite";

export function etatDeLAction(request: {
  consumedAt: Date | null;
  result?: { content: string; error?: string } | null;
}): EtatDeLAction {
  if (!request.consumedAt) return "pas-faite";
  return request.result && !request.result.error ? "faite" : "peut-etre";
}

/**
 * Escouade (#645, revue de la PR 662) : la raison du passage d'une routine, ou du run d'un
 * objectif, qui attendait une décision et s'arrête parce que la personne est écartée. Elle dit ce
 * qu'est devenue l'action : une action faite lue « pas faite » serait refaite, une fois l'accès
 * rendu.
 */
export function suiteArreteeParce(ecart: Ecart, etat: EtatDeLAction): string {
  const cause =
    ecart === "person_removed"
      ? "its owner's access was removed"
      : "its owner has no role on this deployment any more";
  switch (etat) {
    case "faite":
      return `The approved action was done, but ${cause}, so it did not carry on after it.`;
    case "peut-etre":
      return `The approved action may have been done, but ${cause}, so it did not carry on after it. Check before doing it again.`;
    case "pas-faite":
      return `The action was not done, and ${cause}, so it did not carry on.`;
  }
}

/**
 * Escouade (#645) : la raison d'une décision close sans rien faire, enregistrée sur la demande
 * comme son résultat. Ni l'action ni la suite de la conversation ne sont parties.
 */
export function repriseFermeeParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "Not carried out: the access of the person it belongs to was removed."
    : "Not carried out: the person it belongs to has no role on this deployment any more.";
}
