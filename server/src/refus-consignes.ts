// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#749) : les refus que le registre consigne, et ce que « Pourquoi ? » en dit.
 *
 * Un module sans autre dépendance que le vocabulaire partagé de « Ce qui se passerait » : le
 * lecteur (`what-if.ts`) et l'écrivain (`plugins/plugin-store/calls.ts`) l'importent tous deux,
 * sans que l'écrivain tire le lecteur et tout ce qu'il importe.
 */
import type { WhatIfLayerId } from "@openbot/shared/what-if";

/**
 * A refusal recorded before or after the policy, by what the row calls it.
 *
 * Escouade (#749) : le catalogue des codes qu'une ligne refusée peut porter. Ses clés font le type
 * {@link RecordedRefusal}, le seul que `plugin-store/calls.ts` accepte sur une ligne
 * `mcp.call_rejected` : un code nouveau sans sa phrase ici ne compile pas. Seize codes y
 * manquaient, et « Pourquoi ? » lisait leurs lignes « Every control let it through. ».
 */
export const REFUSALS = {
  not_granted: {
    layer: "grant",
    summary: "The Bot hadn't been given this tool.",
  },
  check_in_not_a_read: {
    layer: null,
    summary:
      "A check-in tried something other than reading, which a check-in can't do.",
  },
  unknown_account: {
    layer: null,
    summary: "It named an account that wasn't the person's.",
  },
  sensitive_tool_arguments: {
    layer: null,
    summary: "What it would have sent held a password or a key.",
  },
  // Escouade : un connecteur dont le fournisseur n'est pas ouvert (OPENBOT_WEB_RESEARCH_VENDORS,
  // OPENBOT_CATALOGUE_APPS pour Google Drive et Notion, #205, OPENBOT_PUBLIC_SOURCES pour les
  // sources publiques de l'État, #873 ; et les clés de PISTE pour Légifrance, #1785).
  vendor_closed: {
    layer: null,
    summary: "This deployment hasn't opened the app's vendor.",
  },
  private_share_pending: {
    layer: null,
    summary:
      "It would have shared private information, and was waiting for the owner.",
  },
  // Escouade (#511, point 5) : le propriétaire a répondu ; l'envoi part à la reprise de son accord.
  private_share_awaiting_resume: {
    layer: null,
    summary:
      "It would have shared private information that the owner had already allowed, and that goes out when the permission is carried out, not from this call.",
  },
  private_share_denied: {
    layer: null,
    summary: "The owner didn't let it share private information.",
  },
  // Escouade (#441) : personne n'a refusé ce partage privé.
  private_share_no_run: {
    layer: null,
    summary:
      "It would have shared private information, and nothing in that send could ask the owner.",
  },
  private_share_withdrawn: {
    layer: null,
    summary:
      "It would have shared private information, and its request was withdrawn before the owner answered.",
  },
  private_share_not_carried_out: {
    layer: null,
    summary:
      "It would have shared private information that the owner allowed, and the permission could not be used.",
  },
  // Escouade (#217) : refusé avant la carte, qui ne l'aurait pas montré en entier.
  private_share_not_shown_whole: {
    layer: null,
    summary:
      "It would have shared private information too long for its approval card, or holding a password, a key or a token.",
  },
  // Escouade (#232) : un envoi reconnu dont la carte aurait masqué un secret, refusé avant elle.
  secret_hidden_on_card: {
    layer: null,
    summary:
      "What it would have sent held a password, a key or a token that its approval card would have hidden.",
  },
  // Escouade (#485) : un envoi reconnu dont la carte n'aurait pas tout montré, refusé avant elle.
  cut_on_card: {
    layer: null,
    summary:
      "What it would have sent had more entries or more nesting than its approval card shows.",
  },
  shared_audience: {
    layer: null,
    summary: "More people can reach this Bot than the shared account allows.",
  },
  person_declined: {
    layer: "approvals",
    summary: "The person declined it when asked.",
  },
  approval: {
    layer: "approvals",
    summary:
      "The person had already declined the same thing in that conversation, or it was already waiting.",
  },
  // Escouade (#749) : les seize codes que « Pourquoi ? » lisait comme autorisés.
  // #1196 : l'accès de la personne, relu au moment de l'appel.
  actor_removed: {
    layer: null,
    summary: "The person it acted for no longer had access to this deployment.",
  },
  actor_unverified: {
    layer: null,
    summary:
      "This deployment couldn't check that the person it acted for still had access.",
  },
  // #601 : un appel ne part que sur le compte de la personne qui demande.
  another_persons_account: {
    layer: null,
    summary:
      "It would have used another person's account, and an app only works with the account of the person asking.",
  },
  /*
   * Le cloisonnement par service : à l'appel, à la reprise d'un accord, et à la remise d'un
   * résultat Grist dont le fil a perdu le service. La phrase ne dit pas si un appel approuvé avait
   * déjà eu lieu.
   */
  other_service: {
    layer: null,
    summary:
      "The app, or what it returned, couldn't be shown to be open to the services the person was working for in that conversation.",
  },
  // #82 : un collègue consulté ne fait que lire.
  consultation_not_a_read: {
    layer: null,
    summary:
      "A Bot being consulted tried something other than a reviewed read, which a consultation can't do.",
  },
  // #5 : la messagerie et l'agenda ne servent que pendant que la personne parle au collègue IA.
  outside_session: {
    layer: null,
    summary:
      "It tried to use an app that only works while the person is in the conversation, from a run they weren't in.",
  },
  /*
   * Un code d'étape, pas de cause : les vérifications d'avant la carte (Grist, spec 05 : droits de
   * lecture, état de la carte, ce que seule l'application sait), refaites à la reprise. La ligne ne
   * garde pas laquelle a refusé, et un reçu Grist refusé à la reprise suit une écriture faite.
   */
  before_approval: {
    layer: null,
    summary:
      "Refused by the checks made before its approval card, which run again when an approval is carried out. The row doesn't say which check, nor whether an approved call had already gone through.",
  },
  // Un effet aussitôt visible à d'autres doit tenir en entier sur la carte.
  not_shown_whole: {
    layer: null,
    summary: "Its approval card couldn't show all of it, so it was refused.",
  },
  /*
   * #73 : un code d'étape, la préparation de ce que la carte montre (une lecture avec le compte de
   * la personne, ou la seule vérification des arguments), refaite à la reprise. Un dépôt Fichiers
   * refusé à la reprise a pu se faire.
   */
  before_approval_read: {
    layer: null,
    summary:
      "Refused while preparing what its approval card shows, before the card or when an approval was carried out. The row doesn't say whether an approved call had already gone through.",
  },
  // #1439 : la même lecture, refaite à la reprise d'une création approuvée.
  after_approval_read: {
    layer: null,
    summary:
      "It had been approved, and reading again what its card showed, with the person's account, failed or showed it could no longer be done.",
  },
  shared_steering: {
    layer: null,
    summary:
      "It would have used a shared account from a run where nobody could tell who was steering it.",
  },
  // Un accord déjà exécuté, repris après le retrait de la connexion : le reçu n'est pas remis.
  connection_removed: {
    layer: null,
    summary:
      "It had already been carried out, and the person's connection to the app had since been removed, so its result wasn't handed back and it wasn't done again.",
  },
  connection_unchanged: {
    layer: null,
    summary:
      "The app still needed the person to connect again, so it wasn't tried again.",
  },
  // #1338 : une transcription Docs relue dont la portée a changé.
  docs_scope_changed: {
    layer: null,
    summary:
      "The Docs transcript it would have read again was no longer available as it had been read.",
  },
  calendar_access_denied: {
    layer: null,
    summary:
      "The calendar had already refused this read, so it wasn't tried again.",
  },
  calendar_timeout: {
    layer: null,
    summary:
      "The calendar had already run out of time on this read, so it wasn't tried again.",
  },
} satisfies Record<string, { layer: WhatIfLayerId | null; summary: string }>;

/** A code a refused row may carry: one "Why?" reads as a refusal, with its own sentence. */
export type RecordedRefusal = keyof typeof REFUSALS;

/** Every code {@link REFUSALS} has a sentence for. */
export const RECORDED_REFUSALS = Object.keys(REFUSALS) as RecordedRefusal[];

/**
 * Escouade (#749) : what "Why?" says about a refused row whose code it has no sentence for, or that
 * carries no code and no refusing decision. Never "allowed": the row says it was refused.
 */
export const UNNAMED_REFUSAL =
  "It was refused, for a reason this page can't describe.";
