// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#469) : les codes des refus de connexion qu'Escouade pose elle-même.
 *
 * Un refus pendant le retour d'un fournisseur (OAuth, OIDC ou SAML) n'est pas une réponse JSON :
 * Better Auth renvoie le navigateur vers la page de connexion avec le code dans l'adresse
 * (`/sign?error=<code>`). La page lit ce code et écrit sa phrase, en français ou en anglais
 * (`app/src/lib/i18n/sign-in-refusals.ts`) ; elle n'écrit jamais le texte de l'adresse, que
 * n'importe qui peut fabriquer.
 *
 * UNE DÉCLARATION, LUE DES DEUX CÔTÉS : le serveur pose ces codes (`server/src/auth/`), la page les
 * traduit, et le type de sa table l'oblige à les avoir tous. Un code de Better Auth lui-même
 * (`account_not_linked`…) n'est pas ici : la page le connaît par sa table, et un code qu'elle ne
 * connaît pas donne une phrase générique.
 *
 * Même famille que `sso_required`, des codes de redirection à la manière de Better Auth : ce n'est
 * pas le catalogue des réponses d'erreur des routes (`{ error, code }`, spec 11, #196).
 */
export const SIGN_IN_REFUSAL_CODES = {
  /** L'adresse n'est pas d'un domaine admis (`SIGNIN_ALLOWED_EMAIL_DOMAINS`). */
  emailDomainNotAdmitted: "email_domain_not_admitted",
  /** L'adresse n'est pas dans la liste des adresses admises (`SIGNIN_ALLOWED_EMAILS`, #633). */
  emailAddressNotAdmitted: "email_address_not_admitted",
  /** Un administrateur a retiré l'accès de cette adresse. */
  accessRemoved: "access_removed",
  /** Le déploiement exige le fournisseur de l'organisation (`validateUserInfo`). */
  ssoRequired: "sso_required",
  /** Un compte d'un autre émetteur tient déjà cette identité sous ce fournisseur (#459). */
  accountIssuerConflict: "account_issuer_conflict",
} as const;

export type SignInRefusalCode =
  (typeof SIGN_IN_REFUSAL_CODES)[keyof typeof SIGN_IN_REFUSAL_CODES];
