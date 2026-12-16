// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  APPROVAL_CARD_DEPTH,
  APPROVAL_CARD_ENTRIES,
} from "@openbot/shared/approval-card-limits";
import {
  CONTENU_NON_MONTRE,
  PARENT_INVALIDE,
} from "@openbot/shared/lasuite-docs";
import { DOSSIER_NON_MONTRE } from "@openbot/shared/lasuite-drive";
import { INVITATION_REASON } from "@openbot/shared/microsoft-event";
import { type CatalogueEntry, catalogueEntry } from "../plugins/catalogue";
import { MAX_STRING_LENGTH } from "../plugins/content-governance";
import {
  documentIdSegment,
  lienDeDocument,
  longDocsPreview,
} from "../plugins/lasuite-docs-card";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalCandidate,
  type ApprovalPolicyOutcome,
  shownWhole,
} from "./types";

/**
 * La règle par défaut des actions qui partent chez d'autres dès qu'elles existent : elles sont
 * soumises à la personne à chaque fois.
 *
 * Aujourd'hui quatre : créer un événement Microsoft 365 (`microsoft-365/create_event`), parce
 * qu'Outlook envoie l'invitation aux invités au moment même où l'événement est créé ; créer un
 * document Docs (`lasuite-docs/create_document`), écrit à son nom et visible tout de suite de ceux
 * qui ont accès au document parent ; ajouter ou mettre à jour des enregistrements Grist
 * (`grist/add_records`, `grist/update_records`), aussitôt visibles de tous ceux qui ont accès au
 * document, et soumis même Vigilance renforcée désactivée (spec 05). La liste vit dans l'entrée du
 * catalogue (`alwaysAsk`), relue à chaque décision, avec la phrase de la carte quand ce n'est pas une
 * invitation (`alwaysAskReasons`).
 *
 * Ce que la règle garantit, et que ses tests et ses mutants vérifient :
 * - elle demande, avec ou sans invités, quel que soit l'effet déclaré de l'outil ;
 * - elle est fermée (`closed`) : la carte n'offre que « Autoriser une fois » et « Refuser », jamais
 *   « Toujours autoriser » ni « Pour cette conversation » ;
 * - aucune autorisation ne la contourne : ni règle personnelle, ni réponse donnée dans la
 *   conversation, ni règle d'équipe, ni la relecture automatique, ni « Ne pas demander avant les
 *   modifications ». `decideAction` la consulte avant toutes celles-là ;
 * - seule une décision plus stricte l'emporte : une règle ou un réglage d'administrateur qui laisse
 *   l'action à la personne (`hand_off`) ;
 * - elle ne touche que les outils nommés : le brouillon (`create_draft`) n'est pas concerné.
 */
export const ALWAYS_ASK_REASON = INVITATION_REASON;

export function alwaysAsks(
  candidate: Pick<ApprovalCandidate, "toolRef">,
): ApprovalPolicyOutcome | undefined {
  const slash = candidate.toolRef.indexOf("/");
  if (slash <= 0) return undefined;
  const entry = catalogueEntry(candidate.toolRef.slice(0, slash));
  const tool = candidate.toolRef.slice(slash + 1);
  if (!entry?.alwaysAsk?.includes(tool)) return undefined;
  return {
    behaviour: "ask",
    source: "safety",
    kind: "sending",
    closed: true,
    // Escouade : la phrase propre à l'outil quand l'entrée en donne une (Docs), celle de
    // l'invitation sinon.
    reason: entry.alwaysAskReasons?.[tool] ?? ALWAYS_ASK_REASON,
  };
}

/**
 * Escouade : le refus, avant la carte, d'un appel toujours soumis que la carte ne montrerait pas en
 * entier alors que d'autres le verraient dès sa création. `null` quand l'appel peut être soumis.
 *
 * L'entrée nomme, par outil, l'argument qui rend la création visible à d'autres
 * (`shownWholeWhen` : le parent d'un document Docs, les invités d'un événement Microsoft 365). Quand
 * il est donné, les arguments doivent passer tels quels sur la carte (`shownWhole`) : sinon la
 * personne validerait un texte coupé ou masqué. Le refus vient avant la carte, pour qu'elle n'ait
 * jamais à valider ce qui serait refusé ensuite.
 */
export function notShownWholeRefusal(
  entry: CatalogueEntry | null | undefined,
  tool: string,
  args: unknown,
): string | null {
  const argument = entry?.shownWholeWhen?.[tool];
  if (!argument || !args || typeof args !== "object") return null;
  const value = (args as Record<string, unknown>)[argument];
  // Une liste vide d'invités n'envoie l'événement à personne : comme l'argument absent.
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  )
    return null;
  if (shownWhole(args)) return null;
  // #1439 : les phrases de Docs et de Fichiers sont écrites dans `shared/`, où la conversation les
  // reconnaît pour les dire à la personne dans sa langue (`outcomeForPerson`).
  if (entry?.key === "lasuite-docs" && tool === "create_document") {
    // #1749 : un parent qui n'est ni un identifiant ni le lien d'un document est refusé pour ce
    // qu'il est, comme le ferait la lecture d'avant la carte. Refusé aussi : rien n'est relâché.
    if (!documentIdSegment(value) && !lienDeDocument(value))
      return PARENT_INVALIDE;
    if (longDocsPreview(args)) return null;
    return `${CONTENU_NON_MONTRE.debut}${MAX_STRING_LENGTH}${CONTENU_NON_MONTRE.fin}`;
  }
  // #1057. Retirer folderId changerait la destination du dépôt.
  if (entry?.key === "lasuite-drive" && tool === "upload_file")
    return `${DOSSIER_NON_MONTRE.debut}${APPROVAL_PREVIEW_CHARS}${DOSSIER_NON_MONTRE.fin}`;
  return `Refused before asking the person: with ${argument}, what ${tool} creates is visible to other people at once, so the person must read all of it on the approval card. The card shows each text up to ${APPROVAL_PREVIEW_CHARS} characters, at most ${APPROVAL_CARD_ENTRIES} fields, at most ${APPROVAL_CARD_ENTRIES} entries in a list and at most ${APPROVAL_CARD_DEPTH} levels of nesting (anything nested deeper is left out), and hides anything that looks like a password, a key or a token. Shorten it, flatten what is nested and leave such values out, or leave ${argument} out.`;
}

/**
 * Escouade (#232, point 2, tranché le 7 décembre 2026) : le refus, avant la carte, d'un envoi que la
 * porte des validations reconnaît (`recognizedSend` dans policy.ts) et dont la carte masquerait un
 * secret (`hidesSecret` dans types.ts). Même contrat que {@link notShownWholeRefusal} : la personne
 * ne valide jamais ce qu'elle n'a pas pu lire, et « Autoriser une fois » n'envoie jamais en clair ce
 * que la carte cachait. Un texte long n'est pas refusé : la carte le montre en entier dans Escouade.
 *
 * Escouade (#482) : la phrase est écrite dans `shared/approval-outcomes.ts`, à côté de ce qu'en lit
 * la personne (`outcomeForPerson`, colonne « Décision » du registre), et reprise ici.
 *
 * Escouade (#485, suite de #232) : de même, le refus d'un envoi reconnu que sa carte ne montrerait
 * pas en entier (`shownWholeOnSendCard` dans types.ts) : plus d'éléments dans une liste, ou plus de
 * champs, qu'elle n'en montre, ou une imbrication plus profonde. `CUT_ON_CARD` dit ces limites, lues
 * à la même source que la carte (`shared/approval-card-limits.ts`).
 */
export {
  CUT_ON_CARD,
  SECRET_HIDDEN_ON_CARD,
} from "@openbot/shared/approval-outcomes";
