// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { ApprovalReasonId } from "@openbot/shared/approval-reasons";
import {
  GRIST_ADD,
  GRIST_UPDATE,
  GRIST_WRITE_REASON,
} from "@openbot/shared/grist-update";
import {
  eventReason,
  MICROSOFT_EVENT,
  NO_INVITATION_REASON,
} from "@openbot/shared/microsoft-event";
import type { ActionKind } from "@/lib/approvals";
import { locale, t } from "./index";

/**
 * Escouade (#255, spec 11 §1) : la raison qu'une carte de validation montre sous son titre, dans la
 * langue de l'interface.
 *
 * Le serveur écrit la raison en anglais (`reason`), que lisent le modèle, le registre, Slack et Teams,
 * et qui ne change pas ; il pose à côté son identifiant (`reasonId`, `shared/approval-reasons.ts`) et
 * la catégorie de l'action (`kind`). En français, la carte écrit le texte de l'identifiant, comme la
 * carte d'aide de l'ordinateur (`handoff-words.ts`, #188). Le type exige un texte pour chaque
 * identifiant.
 */

/** Une catégorie d'action, en sujet d'une phrase : « Supprimer quelque chose vous est soumis… ». */
const CATEGORIES_FR: Readonly<Record<ActionKind, string>> = {
  deleting: "Supprimer quelque chose",
  sending: "Envoyer quelque chose à d'autres personnes",
  sharing: "Partager quelque chose avec d'autres personnes",
  publishing: "Publier ou diffuser quelque chose",
  payments: "Payer, acheter ou déplacer de l'argent",
  credentials: "Changer un mot de passe ou un autre identifiant de connexion",
  security_settings:
    "Changer des paramètres de sécurité, de partage ou d'accès",
};

const minuscule = (phrase: string) =>
  phrase.charAt(0).toLowerCase() + phrase.slice(1);

/** Escouade (#1006) : ce que la porte ne sait pas d'une combinaison de touches qu'elle ne lit pas. */
const ELEMENT_INCONNU =
  "Cette combinaison presse ses touches l'une après l'autre, et l'élément qui reçoit les suivantes n'est pas connu.";

/** Le texte de chaque identifiant : une phrase, ou une phrase qui nomme la catégorie. */
const RAISONS_FR: Readonly<
  Record<ApprovalReasonId, string | ((categorie: string) => string)>
> = {
  kind_asks_first: (categorie) => `${categorie} vous est soumis d'abord.`,
  kind_asks_every_time: (categorie) =>
    `${categorie} vous est soumis à chaque fois.`,
  kind_asks_every_time_set: (categorie) =>
    `${categorie} vous est soumis à chaque fois. Votre administrateur l'a réglé ainsi.`,
  kind_yours_set: (categorie) =>
    `${categorie} : c'est à vous de le faire. Votre administrateur l'a réglé ainsi.`,
  credential_typed:
    "Changer un mot de passe ou un autre identifiant de connexion sur un site demande de le saisir : c'est à vous de le faire.",
  app_marks_destructive:
    "L'application indique que cette action supprime ou remplace quelque chose : elle vous est soumise d'abord.",
  reviewer_found_kind: (categorie) =>
    `La relecture automatique a reconnu que cette action revient à ${minuscule(categorie)} : elle vous est soumise d'abord.`,
  rule_hands_off: "Une règle vous laisse la main pour ce type d'action.",
  rule_asks: "Une règle demande votre validation avant ce type d'action.",
  rule_needs_request:
    "Une règle n'autorise cette action que si vous l'avez demandée vous-même, et ce n'est pas le cas ici.",
  review_changes:
    "Vigilance renforcée : vous avez demandé à valider chaque modification avant qu'elle soit faite.",
  task_asks:
    "Une tâche lancée depuis un point de suivi demande votre validation avant chaque modification.",
  // Escouade (#1006) : une combinaison de touches dont l'élément qui reçoit les suivantes est inconnu.
  key_element_unknown: (categorie) =>
    `${categorie} vous est soumis à chaque fois. ${ELEMENT_INCONNU}`,
  key_element_unknown_yours: (categorie) =>
    `${ELEMENT_INCONNU} Il pourrait s'agir ${/^[aeiouyéè]/i.test(categorie) ? "d'" : "de "}${minuscule(categorie)}, que votre administrateur vous laisse faire vous-même : c'est à vous de le faire.`,
};

const estUneRaison = (id: unknown): id is ApprovalReasonId =>
  typeof id === "string" && Object.hasOwn(RAISONS_FR, id);

const estUneCategorie = (kind: unknown): kind is ActionKind =>
  typeof kind === "string" && Object.hasOwn(CATEGORIES_FR, kind);

/**
 * La raison d'une carte, dans la langue de l'interface.
 *
 * Pour un événement sans invités, corriger la promesse d'envoi comme dans le profil, quelle
 * que soit la langue. Sinon, en anglais, `reason` tel quel. En français, le texte de son
 * identifiant, suivi de ce que le serveur y a ajouté (`reasonMore` : les sites qu'autoriser ouvrira,
 * déjà en français). Sans identifiant connu (une carte enregistrée avant #255, une raison écrite par
 * la relecture automatique, ou déjà en français), ou sans la catégorie que la phrase nomme : `reason`
 * tel quel, pour ne jamais rien cacher de ce que la personne doit lire avant de valider.
 */
export function approvalReasonForPerson(
  policy: Raison & {
    /** Escouade (#2207) : dite en premier, pour qu'une carte identique à la première s'en distingue. */
    dejaRefusee?: unknown;
  },
  action?: { toolRef: string; args?: unknown },
): string {
  const raison = raisonDeLaCarte(policy, action);
  return policy.dejaRefusee === true
    ? `${t("Vous avez déjà refusé cette action dans cette conversation.", "You already denied this action in this conversation.")} ${raison}`
    : raison;
}

type Raison = {
  reason: string;
  reasonId?: unknown;
  reasonMore?: unknown;
  kind?: unknown;
};

function raisonDeLaCarte(
  policy: Raison,
  action?: { toolRef: string; args?: unknown },
): string {
  if (action?.toolRef === GRIST_ADD && policy.reason === GRIST_WRITE_REASON)
    return t(
      "Les lignes seront immédiatement ajoutées au document. Leur visibilité dépend des droits dans Grist. Chaque ajout demande votre accord.",
      "The rows will be added to the document immediately. Grist permissions determine who can see them. Each addition needs your approval.",
    );
  if (action?.toolRef === GRIST_UPDATE && policy.reason === GRIST_WRITE_REASON)
    return t(
      "La modification sera immédiatement visible par toutes les personnes qui ont accès au document. Chaque modification demande votre accord.",
      "Everyone with access to the document will see the change immediately. Each change needs your approval.",
    );
  if (action?.toolRef === MICROSOFT_EVENT) {
    // Le profil reçoit la raison déjà corrigée, sans les arguments de la carte.
    const reason = eventReason(policy.reason, action.args);
    if (reason?.startsWith(NO_INVITATION_REASON))
      return reason.replace(
        NO_INVITATION_REASON,
        t(
          NO_INVITATION_REASON,
          "Creating an event always requires your approval. Outlook won't send any invitations.",
        ),
      );
  }
  if (locale() !== "fr" || !estUneRaison(policy.reasonId)) return policy.reason;
  const texte = RAISONS_FR[policy.reasonId];
  let phrase: string;
  if (typeof texte === "string") phrase = texte;
  else if (estUneCategorie(policy.kind))
    phrase = texte(CATEGORIES_FR[policy.kind]);
  else return policy.reason;
  return typeof policy.reasonMore === "string" && policy.reasonMore
    ? `${phrase} ${policy.reasonMore}`
    : phrase;
}
