// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { outcomeForPerson as outcomeIn } from "@openbot/shared/approval-outcomes";
import { de } from "@openbot/shared/elision";
import { invalidToolCallForPerson as invalidIn } from "@openbot/shared/invalid-tool-call";
import {
  type RefusalPlace,
  providerRefusalForPerson as refusalIn,
} from "@openbot/shared/provider-refusal";
import type { MemorySource } from "@/lib/memory";
import { locale } from "./index";
import { ECHEC_DE_TACHE, modeleDuServeur } from "./server-templates";

/**
 * Escouade : ce que le serveur écrit en anglais et qu'une personne lit tel quel, redit dans la
 * langue de l'interface.
 *
 * Le serveur ne connaît pas la langue de la personne : ses phrases d'erreur et de refus restent en
 * anglais, et le collègue IA les lit ainsi. L'interface les traduit au moment de les montrer :
 * - l'issue d'une étape (validation refusée, étape non faite, refus par la politique du déploiement)
 *   par {@link outcomeForPerson}, qui s'appuie sur `shared/approval-outcomes.ts` et
 *   `shared/policy-refusal.ts`, là où ces phrases sont écrites ;
 * - les erreurs courantes des requêtes, par {@link serverWords}, appliqué par `client` ;
 * - les statuts, titres et détails de l'activité d'un collègue IA.
 *
 * Une phrase inconnue passe telle quelle : mieux vaut l'anglais exact qu'une traduction inventée.
 * `app/tests/interface-en-francais.test.ts` vérifie chaque phrase de ce fichier.
 *
 * Escouade (#196, spec 11 §1) : une réponse d'erreur d'une route porte un code, lu avant cette table
 * (`client`, `lib/i18n/person-messages.ts`). Une phrase quitte la table quand plus rien ne l'envoie
 * sans code ; restent les résultats d'outils, et les phrases des routes qui n'ont pas encore leurs
 * codes (#196, suite).
 */
const SERVER_WORDS_FR = new Map<string, string>([
  ["That request failed.", "La requête a échoué."],
  // Escouade (#1469) : deux issues d'un appel à l'ordinateur, lues dans le fil.
  ["That did not work.", "Cela n'a pas fonctionné."],
  [
    "That computer tool is not available.",
    "Cet outil de l'ordinateur du collègue IA n'est pas disponible.",
  ],
  [
    "Couldn't reach the backend just now. Try again.",
    "Le serveur ne répond pas pour le moment. Réessayez.",
  ],
  ["That request is too large.", "Cette demande est trop volumineuse."],
  // Le 403 de la garde de l'Enregistreur (`recorder/guard.ts`), encore sans code. Celui de la garde
  // (`auth/guards.ts`) a le sien, `auth.no_access`, comme `auth.sign_in_required` et `auth.admin_only`.
  [
    "Authorization required.",
    "Votre compte n'a pas encore accès : demandez à un administrateur.",
  ],
  ["There is no such Bot.", "Ce collègue IA n'existe pas."],
  ["Couldn't find that Bot.", "Ce collègue IA est introuvable."],
  ["Invalid Bot ID.", "L'identifiant du collègue IA n'est pas valide."],
  ["A Bot id is required.", "Il manque l'identifiant du collègue IA."],
  ["Couldn't find that conversation.", "Cette conversation est introuvable."],
  [
    "You're not in this conversation.",
    "Vous ne participez pas à cette conversation.",
  ],
  ["This person doesn't exist.", "Cette personne n'existe pas."],
  // Tâches programmées.
  [
    "A routine id is required.",
    "Il manque l'identifiant de la tâche programmée.",
  ],
  ["Say what the Bot should do.", "Dites ce que le collègue IA doit faire."],
  ["Choose when it runs.", "Choisissez quand elle s'exécute."],
  [
    "Choose a conversation for it to post in.",
    "Choisissez la conversation où elle publiera.",
  ],
  [
    "Choose a Bot for this routine.",
    "Choisissez un collègue IA pour cette tâche programmée.",
  ],
  ["That schedule could not be read.", "Cette fréquence est illisible."],
  ["That is not a timezone I know.", "Ce fuseau horaire est inconnu."],
  [
    "Routines may run at most every 15 minutes.",
    "Une tâche programmée s'exécute au plus toutes les 15 minutes.",
  ],
  // Validations (`server/src/approvals/service.ts`) : la route les porte avec leur code (#196), mais
  // l'action d'ordinateur refusée revient aussi au collègue IA comme résultat d'outil
  // (`failedComputerCall`), que sa carte montre par `outcomeForPerson`.
  [
    "Computer approvals are unavailable in this deployment.",
    "Les validations de l'ordinateur ne sont pas disponibles dans ce déploiement.",
  ],
  [
    "That tool cannot be called through this computer request.",
    "Cet outil ne peut pas être appelé par cette demande.",
  ],
  [
    "The action does not match an unanswered tool call in this conversation.",
    "Cette action ne correspond à aucune étape en attente dans cette conversation.",
  ],
  [
    "That action is no longer available for approval.",
    "Cette action n'attend plus de validation.",
  ],
  [
    "The approved action returned no result.",
    "L'action validée n'a renvoyé aucun résultat.",
  ],
  [
    "The approved action or resolved target has changed.",
    "L'action validée ou sa cible a changé entre-temps.",
  ],
  // Refus d'un outil (après « Refused. »).
  [
    "That tool is not registered in this deployment.",
    "Cet outil n'est pas enregistré dans ce déploiement.",
  ],
  [
    "That host tool is not available for this Bot right now.",
    "Cet outil n'est pas disponible pour ce collègue IA pour le moment.",
  ],
  // Escouade (#75) : la déconnexion d'un compte (`server/src/plugins/route-groups/connections.ts`).
  [
    "That account isn't connected. Reload the page.",
    "Ce compte n'est pas connecté. Rechargez la page.",
  ],
  [
    "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
    "Impossible de déconnecter ce compte. Appuyez de nouveau sur Déconnecter : vous pouvez recommencer sans risque. Prévenez l'administrateur si cela se reproduit.",
  ],
  [
    "That app doesn't connect this way.",
    "Cette application ne se connecte pas de cette façon.",
  ],
  // Escouade (#494) : « Révoquer » sur la page Identifiants, déjà révoqué ailleurs (`credentials.ts`).
  [
    "Credential was not found or already revoked",
    "Cet identifiant n'existe plus, ou il est déjà révoqué.",
  ],
  // Escouade (#2069) : l'ordinateur refuse d'agir, dans l'activité de son écran
  // (`agent-computer/src/control.ts`). Ces phrases sont écrites pour le collègue IA.
  [
    "A person has control or has been asked to take control. Wait for them to hand it back before acting.",
    "Une personne a la main, ou a été invitée à la prendre. Le collègue IA attend qu'elle la rende.",
  ],
  [
    "Take a fresh browser snapshot after handback before acting.",
    "La main vient d'être rendue. Le collègue IA doit relire la page avant d'agir.",
  ],
  [
    "A person's recording in this browser is still ending. Wait a moment before acting.",
    "Un enregistrement se termine dans ce navigateur. Le collègue IA doit attendre un instant.",
  ],
]);

/** Une phrase du serveur dans la langue de l'interface : traduite si elle est connue. */
export function serverWords(text: string): string {
  if (locale() !== "fr") return text;
  const lu = text.trim();
  if (lu.startsWith(ECHEC_DE_TACHE)) {
    const raison = lu.slice(ECHEC_DE_TACHE.length);
    return `Cette tâche programmée a échoué : ${providerRefusalForPerson(raison) ?? serverWords(raison)}`;
  }
  return SERVER_WORDS_FR.get(lu) ?? modeleDuServeur(lu) ?? text;
}

/**
 * Ce qu'une personne lit pour une étape que le collègue IA n'a pas faite, dans la langue de
 * l'interface. À utiliser partout dans l'application à la place de celle de `shared`.
 */
export function outcomeForPerson(text: string): string {
  return serverWords(outcomeIn(text, locale()));
}

/**
 * Escouade (#251) : un appel d'outil que la validation des entrées a refusé avant toute exécution,
 * dit à la personne dans la langue de l'interface, avec le texte exact du runtime à part pour un
 * détail replié. Undefined pour tout autre résultat, et, quand l'outil de l'étape est connu, pour le
 * refus d'un autre outil, qu'il aurait relayé. Voir `shared/invalid-tool-call.ts`.
 */
export function invalidToolCallForPerson(
  text: string,
  toolName?: string,
): { sentence: string; detail: string } | undefined {
  return invalidIn(text, locale(), toolName);
}

/**
 * Escouade (#322) : le refus du fournisseur du modèle qui termine un tour (clé refusée, plus de
 * crédit, trop de demandes, fournisseur en difficulté…), dans la langue de l'interface. Le serveur
 * l'écrit en anglais dans le RUN_ERROR ; undefined pour tout autre texte. Voir
 * `shared/provider-refusal.ts`.
 *
 * Escouade (#505) : `place` dit où la personne le lit. Dans un sujet, « trop long », « trop
 * volumineux » et les refus d'une image (#1831) parlent de nouveau sujet ; ailleurs, la phrase d'une conversation.
 */
export function providerRefusalForPerson(
  text: string,
  place: RefusalPlace = "conversation",
): string | undefined {
  return refusalIn(text, locale(), place);
}

/** Les états qu'écrit `server/src/activity/activity.ts`. */
const STATUS_FR: Readonly<Record<string, string>> = {
  scheduled: "prévu",
  running: "en cours",
  active: "actif",
  queued: "en attente",
  "waiting for you": "vous attend",
  stopped: "arrêté",
  delivered: "remis",
  done: "terminé",
  succeeded: "réussi",
  failed: "échec",
  skipped: "ignoré",
  cancelled: "annulé",
};

/** L'état d'un élément de l'activité, dans la langue de l'interface. */
export function activityStatus(status: string): string {
  if (locale() !== "fr") return status;
  return STATUS_FR[status] ?? status;
}

/**
 * Escouade (#188) : les états de lecture d'une source de Mémoire (`syncStatus`,
 * `server/src/memory/types.ts`). Le type exige un texte pour chaque état.
 */
const MEMORY_SOURCE_STATUS_FR: Readonly<
  Record<MemorySource["syncStatus"], string>
> = {
  idle: "Pas encore lue",
  running: "Lecture en cours",
  succeeded: "À jour",
  error: "Échec de la dernière lecture",
};

/** L'état de lecture d'une source de Mémoire, dans la langue de l'interface. */
export function memorySourceStatus(status: string): string {
  if (locale() !== "fr") return status;
  return Object.hasOwn(MEMORY_SOURCE_STATUS_FR, status)
    ? MEMORY_SOURCE_STATUS_FR[status as MemorySource["syncStatus"]]
    : status;
}

/**
 * Le titre d'un élément de l'activité : les titres de repli du serveur, en français.
 *
 * Escouade (#740) : « Delegated task » est le repli d'un relais sans texte de tâche
 * (`server/src/activity/activity.ts`) : un passage de relais, jamais une « Tâche confiée », qui est
 * la tâche démarrée depuis un point de suivi.
 */
export function activityTitle(title: string): string {
  if (locale() !== "fr") return title;
  if (title === "Delegated task") return "Passage de relais";
  if (title === "Follow-up") return "Relance";
  if (title === "Routine") return "Tâche programmée";
  if (title.startsWith("Run of ")) return `Exécution ${de(title.slice(7))}`;
  return title;
}

/**
 * Le détail d'un élément de l'activité, en français quand le serveur l'a écrit ou qu'il est connu.
 *
 * Escouade (#740) : le détail d'un relais s'accorde avec « Passage de relais », le libellé de sa
 * ligne : « Confié à … », « Demandé par … ».
 */
export function activityDetail(item: {
  detail: string | null;
  detailFr?: string;
}): string | null {
  if (locale() !== "fr" || item.detail === null) return item.detail;
  if (item.detailFr) return item.detailFr;
  if (item.detail.startsWith("Delegated to "))
    return `Confié à ${item.detail.slice(13)}`;
  if (item.detail.startsWith("Asked by "))
    return `Demandé par ${item.detail.slice(9)}`;
  return outcomeForPerson(item.detail);
}
