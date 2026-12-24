// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#379) : l'arrêt du tour (bouton Stop, pause du collègue IA, délai du tour) dans les
 * connecteurs qui parlent HTTP : Microsoft 365, Docs, Fichiers, Google Drive, collections Albert,
 * Grist et SearXNG. La messagerie a sa propre façon de faire (`messagerie.ts`, #317), que celle-ci
 * reprend.
 *
 * LA RÈGLE, la même pour chacun :
 *
 * - **Un appel déjà arrêté ne part pas.** Rien n'est demandé au fournisseur.
 * - **Une lecture en cours est coupée.** Le signal du tour rejoint le délai de chaque requête de
 *   lecture : la connexion est fermée tout de suite, que le fournisseur n'ait encore rien répondu ou
 *   qu'il soit au milieu de son corps. Sinon, l'appel attendait la fin de son délai (15 ou 30
 *   secondes par requête), et un appel en fait plusieurs.
 * - **Une écriture partie va à son terme.** La requête qui écrit ne reçoit que son délai : arrêtée en
 *   route, on ne saurait plus si elle a eu lieu chez le fournisseur, et la couper ne l'y défait pas.
 *   Ce qui la précède (les lectures de Grist avant d'écrire) est coupé, et rien n'est écrit. Une
 *   écriture en plusieurs requêtes (un dépôt dans Fichiers) va au bout de toutes, une fois la
 *   première partie. Un Stop ne laisse donc jamais une écriture à moitié faite.
 *
 * Après un Stop, personne ne lit cette réponse dans la conversation, puisque le tour est arrêté ; le
 * registre la garde, comme pour la messagerie. Coupée par une autre étape qui attend la personne
 * (#1995), elle entre dans la conversation : la personne et le collègue IA la lisent.
 */
import { APPEL_COUPE_PAR_UNE_ATTENTE } from "@openbot/shared/approval-outcomes";
import { coupeParUneAttente } from "@openbot/toolkit/run-stop";
import type { McpCallResult } from "./mcp";

/**
 * Le signal d'une requête de lecture : son délai, et l'arrêt du tour quand l'appel en porte un. Le
 * premier des deux qui tombe ferme la connexion.
 */
export function delaiOuArret(
  delaiMs: number,
  arret: AbortSignal | undefined,
): AbortSignal {
  return arret
    ? AbortSignal.any([AbortSignal.timeout(delaiMs), arret])
    : AbortSignal.timeout(delaiMs);
}

/**
 * Ce que dit un appel arrêté avec son tour, avant d'avoir abouti. Vrai pour une lecture coupée comme
 * pour une écriture qui n'est pas partie : une écriture partie n'est jamais coupée, donc jamais dite
 * ainsi. Escouade (#1995) : `arret` dit si le tour attend la personne sur une autre étape ; ce n'est
 * alors ni un Stop, ni une pause, ni un délai.
 */
export function phraseAppelArrete(
  fournisseur: string,
  arret: AbortSignal | undefined,
): string {
  if (coupeParUneAttente(arret)) return APPEL_COUPE_PAR_UNE_ATTENTE;
  return `L'appel a été arrêté avant d'aboutir, avec le tour du collègue IA (bouton Stop, pause ou délai du tour) : ${fournisseur} n'a rien rendu, et rien n'y a été écrit.`;
}

/**
 * La réponse d'un appel arrêté. `definitive` : les relances ne la rejouent jamais (le magasin lit
 * déjà le signal avant chaque nouvel essai, #350 ; ceci ne dépend pas de lui).
 */
export function appelArrete(
  fournisseur: string,
  arret: AbortSignal | undefined,
  identifiers?: McpCallResult["identifiers"],
): McpCallResult {
  return {
    text: phraseAppelArrete(fournisseur, arret),
    isError: true,
    truncated: false,
    definitive: true,
    ...(identifiers ? { identifiers } : {}),
  };
}

/**
 * Un appel annulé : avant d'avoir sa place, ou pendant une lecture, arrêtée (#317). Après un Stop,
 * personne ne lit cette réponse dans la conversation ; le registre la garde.
 */
export function messagerieAnnulee(
  arret: AbortSignal | undefined,
): McpCallResult {
  return {
    text: coupeParUneAttente(arret)
      ? APPEL_COUPE_PAR_UNE_ATTENTE
      : "L'appel a été annulé avant d'aboutir : la messagerie n'a rien rendu, et rien n'a été écrit ni envoyé.",
    isError: true,
    truncated: false,
  };
}

/**
 * Un appel d'outil sous l'arrêt du tour.
 *
 * - Arrêté avant de commencer : rien ne part, et la réponse le dit.
 * - `lecture` : une lecture qui échoue, ou lève, une fois l'arrêt tombé, a été coupée par lui (sa
 *   connexion fermée en route, son corps coupé) ; la réponse dit l'arrêt plutôt qu'un délai ou une
 *   panne, et garde les identifiants de ce qui était demandé, pour le registre. Une lecture qui a
 *   abouti avant l'arrêt est rendue telle quelle. Un refus reste un refus (`estUnRefus`, pour les
 *   connecteurs qui en lèvent : Albert, Grist) : décidé sur ce qui a été lu, il ne vient pas de
 *   l'arrêt.
 * - Une écriture rend ce qu'elle a fait : partie, elle n'a pas été coupée.
 *
 * `estUnRefus` est passé par l'appelant plutôt que lu ici : ce module est importé par
 * `google-drive-rest.ts`, que le catalogue importe, et `PluginRefusedError` vit dans le magasin, qui
 * importe le catalogue.
 */
export async function avecArret(
  arret: AbortSignal | undefined,
  fournisseur: string,
  lecture: boolean,
  appel: () => Promise<McpCallResult>,
  estUnRefus: (error: unknown) => boolean = () => false,
): Promise<McpCallResult> {
  if (arret?.aborted) return appelArrete(fournisseur, arret);
  if (!lecture) return await appel();
  let rendu: McpCallResult;
  try {
    rendu = await appel();
  } catch (error) {
    if (arret?.aborted && !estUnRefus(error))
      return appelArrete(fournisseur, arret);
    throw error;
  }
  return arret?.aborted && rendu.isError
    ? appelArrete(fournisseur, arret, rendu.identifiers)
    : rendu;
}
