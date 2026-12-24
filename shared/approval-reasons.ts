// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#255, spec 11 §1) : les raisons fixes qu'une carte de validation montre sous son titre,
 * par leur identifiant.
 *
 * La porte des validations (`server/src/approvals/policy.ts`, et `TASK_ASKS` de `service.ts`) écrit
 * chaque raison en anglais dans `reason`, que lisent le modèle, le registre, Slack et Teams et les
 * tests : elle ne change pas. Elle pose à côté son identifiant, `reasonId`, et la catégorie de
 * l'action, `kind`, pour les raisons qui la nomment. L'interface écrit alors la phrase dans sa langue
 * (`app/src/lib/i18n/approval-reasons.ts`), comme la carte d'aide de l'ordinateur
 * (`app/src/lib/i18n/handoff-words.ts`, #188). Un identifiant ne change pas de sens ; un sens nouveau
 * prend un identifiant nouveau.
 *
 * Ici, la liste seule : le serveur et l'interface la partagent, et le type de la table française
 * exige un texte pour chacun.
 */
export const APPROVAL_REASON_IDS = [
  /** « {Catégorie} asks you first. » : une catégorie que l'administrateur a ouverte. */
  "kind_asks_first",
  /** « {Catégorie} asks you every time. » : une catégorie fermée par défaut (#177). */
  "kind_asks_every_time",
  /** « {Catégorie} asks you every time. Your admin set this. » */
  "kind_asks_every_time_set",
  /** « {Catégorie} is yours to do. Your admin set this. » */
  "kind_yours_set",
  /** Un identifiant de connexion à saisir sur un site : il revient à la personne. */
  "credential_typed",
  /** L'application marque l'outil comme supprimant ou écrasant quelque chose. */
  "app_marks_destructive",
  /** La relecture automatique a reconnu la catégorie (identifiants, sécurité, paiement). */
  "reviewer_found_kind",
  /** Escouade (#820) : l'action est trop longue pour que la relecture automatique l'ait lue en entier. */
  "reviewer_action_cut",
  /** Une règle laisse ce type d'action à la personne. */
  "rule_hands_off",
  /** Une règle demande avant ce type d'action. */
  "rule_asks",
  /** Une règle « Agir si c'est déjà autorisé », et la demande de ce run ne l'a pas demandée. */
  "rule_needs_request",
  /** Vigilance renforcée : la personne valide chaque modification. */
  "review_changes",
  /** Une tâche lancée depuis un point de suivi demande avant chaque modification. */
  "task_asks",
  /**
   * Escouade (#1006) : « {Catégorie} asks you every time. » et l'élément inconnu : une combinaison de
   * touches que la porte ne sait pas lire, dont l'élément qui reçoit les touches après la première
   * n'est pas connu.
   */
  "key_element_unknown",
  /**
   * Escouade (#1006) : la même combinaison, et l'élément inconnu pourrait être d'une catégorie que
   * l'administrateur a laissée aux membres, nommée par `kind` : elle revient à la personne.
   */
  "key_element_unknown_yours",
] as const;

export type ApprovalReasonId = (typeof APPROVAL_REASON_IDS)[number];
