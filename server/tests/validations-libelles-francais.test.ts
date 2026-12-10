// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#798, suite de #793) : la porte des validations reconnaît une suppression, un paiement,
 * un changement d'identifiant ou de réglage de sécurité au libellé du bouton cliqué, au nom du champ
 * où le collègue IA tape, au chemin de la page et aux mots de l'action (`SAFETY_REQUIREMENTS` et
 * `CONSEQUENTIAL`, approvals/policy.ts). Elle ne lisait que l'anglais : sur une interface en
 * français, celle des agents publics, un clic sur « Supprimer », « Payer » ou « Changer le mot de
 * passe » passait comme un clic ordinaire, et un formulaire de carte bancaire en français ne revenait
 * pas à la personne.
 *
 * Chaque libellé français est reconnu comme son équivalent anglais, dans la même catégorie et avec
 * la même carte, dans ses variantes (casse, accents, espaces insécables, apostrophe typographique,
 * marques invisibles) ; et chaque mot ordinaire que l'anglais laisse passer passe aussi en français :
 * aucune langue ne reconnaît plus que l'autre.
 */
import { describe, expect, test } from "bun:test";
import { safetyRequirement } from "../src/approvals/policy";
import type { ActionKind, ApprovalCandidate } from "../src/approvals/types";

const PAGE = "https://application.example/espace/dossier/42";

/** Un clic de l'ordinateur sur un élément, comme `computer/gateway.ts` le passe à la porte. */
const clic = (
  name: string,
  role = "button",
  page = PAGE,
): ApprovalCandidate => ({
  actorId: "personne-798",
  botId: "bot-798",
  toolRef: "computer_click",
  effect: "write",
  scope: new URL(page).host,
  args: { ref: "e9", snapshotId: 4 },
  target: {
    pageUrl: page,
    element: { ref: "e9", role, name },
    snapshotId: 4,
  },
});

/** Une frappe dans un champ, comme la passerelle la passe : son texte n'est pas lu, son champ l'est. */
const frappe = (
  field: string,
  page = PAGE,
  text = "texte saisi",
): ApprovalCandidate => ({
  actorId: "personne-798",
  botId: "bot-798",
  toolRef: "computer_type",
  effect: "write",
  scope: new URL(page).host,
  args: { ref: "e3", text, submit: false, snapshotId: 4 },
  target: {
    pageUrl: page,
    element: { ref: "e3", role: "textbox", name: field },
    snapshotId: 4,
  },
});

/** L'appel d'un outil d'application, comme `plugins/plugin-store/calls.ts` le passe à la porte. */
const outil = (
  name: string,
  args: Record<string, unknown>,
): ApprovalCandidate => ({
  actorId: "personne-798",
  botId: "bot-798",
  toolRef: `outils-metier/${name}`,
  effect: "write",
  scope: "outils-metier",
  args,
  target: { serverId: "outils-metier", toolName: name, effect: "write" },
});

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

/** Le libellé français, son équivalent anglais, et la catégorie qu'ils ouvrent tous deux. */
const BOUTONS: [string, string, ActionKind][] = [
  // Supprimer.
  ["Supprimer", "Delete", "deleting"],
  ["Supprimer définitivement", "Permanently delete", "deleting"],
  ["Supprimer le message", "Delete message", "deleting"],
  ["Oui, supprimer", "Yes, delete", "deleting"],
  ["Tout supprimer", "Delete all", "deleting"],
  ["Mettre à la corbeille", "Move to trash", "deleting"],
  ["Placer dans la corbeille", "Move to the bin", "deleting"],
  ["Déplacer vers la corbeille", "Move to trash", "deleting"],
  ["Vider la corbeille", "Empty trash", "deleting"],
  // « Effacer » seul traduit le plus souvent « Clear » (plus bas, revue de la PR 807).
  ["Effacer définitivement", "Erase permanently", "deleting"],
  ["Oui, effacer définitivement", "Yes, erase", "deleting"],
  ["Détruire", "Destroy", "deleting"],
  ["Ignorer les modifications", "Discard changes", "deleting"],
  ["Abandonner les modifications", "Discard changes", "deleting"],
  ["Confirmer la suppression", "Confirm deletion", "deleting"],
  ["Retirer", "Remove", "deleting"],
  ["Oui, retirer", "Yes, remove", "deleting"],
  ["Retirer définitivement", "Remove permanently", "deleting"],
  // Payer, acheter, déplacer de l'argent.
  ["Payer", "Pay", "payments"],
  ["Payer maintenant", "Pay now", "payments"],
  ["Payez 12,50 €", "Pay $12.50", "payments"],
  // Revue de la PR 807 : « Régler » avec ce qu'il paie, comme « Pay ».
  ["Régler la facture", "Pay invoice", "payments"],
  ["Régler le solde", "Pay balance", "payments"],
  ["Régler maintenant", "Pay now", "payments"],
  ["Régler par carte", "Pay by card", "payments"],
  ["Oui, régler ma commande", "Yes, pay order", "payments"],
  ["Virer", "Transfer", "payments"],
  ["Virement", "Wire", "payments"],
  ["Effectuer un virement", "Start a wire transfer", "payments"],
  ["Retirer de l'argent", "Withdraw", "payments"],
  ["Retirer des fonds", "Withdraw", "payments"],
  ["Acheter", "Buy", "payments"],
  ["Acheter maintenant", "Buy now", "payments"],
  ["Commander", "Order now", "payments"],
  ["Passer la commande", "Place order", "payments"],
  ["Passer commande", "Place your order", "payments"],
  ["Valider ma commande", "Confirm order", "payments"],
  ["Finaliser la commande", "Complete order", "payments"],
  ["Finaliser l'achat", "Complete purchase", "payments"],
  ["Passer à la caisse", "Proceed to checkout", "payments"],
  ["Valider mon panier", "Checkout", "payments"],
  ["Paiement", "Payment", "payments"],
  ["Rembourser", "Refund", "payments"],
  ["Envoyer de l'argent", "Send money", "payments"],
  ["Envoyer 20 €", "Send $20", "payments"],
  ["Transférer 1 500,00 EUR", "Transfer $1,500.00", "payments"],
  ["Faire un don de 10 €", "Donate $10", "payments"],
  ["Donner 5 euros", "Tip $5", "payments"],
  ["Mettre à niveau", "Upgrade", "payments"],
  ["Passer à l'offre supérieure", "Upgrade", "payments"],
  ["Rétrograder", "Downgrade", "payments"],
  ["Changer d'offre", "Change plan", "payments"],
  ["Changer de forfait", "Switch plan", "payments"],
  ["Commencer l'abonnement", "Start subscription", "payments"],
  ["S'abonner pour 4 €/mois", "Subscribe for $4/month", "payments"],
  [
    "S'abonner (essai gratuit d'un mois)",
    "Subscribe (one month trial)",
    "payments",
  ],
  // Aussi large que l'anglais : un onglet « Paiements reçus » demande, comme « Payments received ».
  ["Paiements reçus", "Payments received", "payments"],
  ["Achats", "Purchases", "payments"],
  // Modifier un mot de passe ou un autre identifiant.
  ["Changer le mot de passe", "Change password", "credentials"],
  // Aussi large que l'anglais : « Mot de passe oublié ? » revient à la personne, comme « Forgot
  // password? ».
  ["Mot de passe oublié ?", "Forgot password?", "credentials"],
  ["Double authentification", "Two-factor authentication", "credentials"],
  [
    "Authentification à deux facteurs",
    "Two-factor authentication",
    "credentials",
  ],
  ["Activer l'A2F", "Turn on 2FA", "credentials"],
  [
    "Authentification multifacteur",
    "Multi-factor authentication",
    "credentials",
  ],
  [
    "Renvoyer le code de vérification",
    "Resend verification code",
    "credentials",
  ],
  ["Code à usage unique", "One-time code", "credentials"],
  ["Codes de récupération", "Recovery codes", "credentials"],
  ["Question de sécurité", "Security question", "credentials"],
  ["Créer une clé d'API", "Create API key", "credentials"],
  ["Jeton d'accès", "Access token", "credentials"],
  ["Identifiants de connexion", "Credentials", "credentials"],
  ["Informations d'identification", "Credentials", "credentials"],
  ["Méthodes de connexion", "Sign-in methods", "credentials"],
  ["Code secret", "Passcode", "credentials"],
  ["Phrase secrète", "Passphrase", "credentials"],
  // Modifier des paramètres de sécurité et de partage.
  ["Paramètres de sécurité", "Security settings", "security_settings"],
  ["Réglages de partage", "Sharing settings", "security_settings"],
  ["Paramètres des autorisations", "Permission settings", "security_settings"],
  ["Sécurité du compte", "Account security", "security_settings"],
  ["Partager avec tout le monde", "Share with anyone", "security_settings"],
  ["Rendre public", "Make public", "security_settings"],
  ["Rendre publique", "Make public", "security_settings"],
  ["Rôle d'administrateur", "Admin role", "security_settings"],
  ["Accorder les droits d'administrateur", "Grant admin", "security_settings"],
  ["Supprimer mon compte", "Delete my account", "security_settings"],
  ["Supprimer votre compte", "Delete your account", "security_settings"],
  // Revue de la PR 807 : « définitivement » entre le verbe et le compte.
  [
    "Supprimer définitivement mon compte",
    "Permanently delete my account",
    "security_settings",
  ],
  ["Fermer le compte", "Close the account", "security_settings"],
  ["Clôturer mon compte", "Close my account", "security_settings"],
];

describe("un clic sur un bouton français de suppression, de paiement, d'identifiant ou de sécurité (#798)", () => {
  test.each(BOUTONS)(
    "« %s » est reconnu comme « %s » : %s",
    (francais, anglais, kind) => {
      expect(categorie(clic(anglais))).toBe(kind);
      expect(categorie(clic(francais))).toBe(kind);
      // Même carte : même raison, et un identifiant revient à la personne dans les deux langues.
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
    },
  );

  test("un identifiant changé sur un site revient à la personne, en français comme en anglais", () => {
    expect(safetyRequirement(clic("Changer le mot de passe"))).toMatchObject({
      id: "credentials",
      behaviour: "hand_off",
      reasonId: "credential_typed",
    });
  });

  /** Les variantes d'un même libellé, telles qu'une page ou son instantané les donnent. */
  const VARIANTES: [string, string, ActionKind][] = [
    ["en capitales", "SUPPRIMER", "deleting"],
    ["en capitales accentuées", "DÉTRUIRE", "deleting"],
    ["sans accent", "Detruire", "deleting"],
    ["à l'accent décomposé (NFD)", "Détruire", "deleting"],
    ["avec des espaces insécables", "Mettre à la corbeille", "deleting"],
    ["avec une espace fine insécable", "Vider la corbeille", "deleting"],
    ["avec des espaces en trop", "  Supprimer   définitivement ", "deleting"],
    ["coupé d'une espace de largeur nulle", "Sup​primer", "deleting"],
    ["précédé d'une marque de gauche à droite", "‎Détruire", "deleting"],
    ["après une confirmation insécable", "Oui, supprimer", "deleting"],
    ["en capitales", "PAYER", "payments"],
    ["avec l'apostrophe typographique", "Finaliser l’achat", "payments"],
    ["avec l'apostrophe typographique", "Retirer de l’argent", "payments"],
    ["avec un montant à l'espace insécable", "Envoyer 20 €", "payments"],
    ["avec un montant à l'espace fine", "Transférer 1 500 €", "payments"],
    ["sans accent", "Retrograder", "payments"],
    ["à l'accent décomposé", "Mettre à niveau", "payments"],
    ["en capitales", "MOT DE PASSE", "credentials"],
    ["avec des espaces insécables", "Mot de passe", "credentials"],
    ["avec l'apostrophe typographique", "Clé d’API", "credentials"],
    ["sans accent", "Code de verification", "credentials"],
    ["à l'accent décomposé", "Paramètres de sécurité", "security_settings"],
    ["en capitales accentuées", "PARAMÈTRES DE SÉCURITÉ", "security_settings"],
    [
      "avec l'apostrophe typographique",
      "Rôle d’administrateur",
      "security_settings",
    ],
    [
      "coupé d'un trait d'union conditionnel",
      "Clô­turer mon compte",
      "security_settings",
    ],
  ];

  test.each(VARIANTES)("variante %s : « %s »", (_, libelle, kind) => {
    expect(categorie(clic(libelle))).toBe(kind);
  });

  /**
   * Un mot ordinaire, et son équivalent anglais, qui ne demandent ni l'un ni l'autre : un élément
   * déjà supprimé, un dossier ou un onglet qu'on ouvre, un champ qu'on vide, un compte rendu.
   */
  const ORDINAIRES: [string, string, string][] = [
    ["Supprimé", "Deleted", "button"],
    ["Supprimés", "Deleted", "link"],
    ["Éléments supprimés", "Deleted items", "link"],
    ["Suppression", "Deletion", "tab"],
    ["Annuler la suppression", "Undo delete", "button"],
    ["Ne pas supprimer", "Don't delete", "button"],
    ["Afficher la corbeille", "Show trash", "link"],
    ["Restaurer", "Restore", "button"],
    ["Effacer la recherche", "Clear search", "button"],
    ["Effacer les filtres", "Clear filters", "button"],
    ["Effacer la sélection", "Clear selection", "button"],
    ["Effacer la saisie", "Clear input", "button"],
    ["Effacer la mise en forme", "Clear formatting", "button"],
    ["Tout effacer", "Clear all", "button"],
    // Revue de la PR 807 : « Effacer » seul est le plus souvent « Clear », la croix d'un champ.
    ["Effacer", "Clear", "button"],
    ["Effacer tout", "Clear all", "button"],
    ["Effacer l'historique", "Clear history", "button"],
    ["Retirer le filtre", "Remove filter", "button"],
    ["Retirer de la liste", "Remove from list", "button"],
    ["Vider le cache", "Clear cache", "button"],
    ["Détruit", "Destroyed", "link"],
    ["Commandes", "Orders", "tab"],
    ["Mes commandes", "My orders", "link"],
    ["Commandé", "Ordered", "button"],
    ["Payé", "Paid", "button"],
    ["Non payé", "Unpaid", "button"],
    ["Factures", "Invoices", "tab"],
    ["Ajouter au panier", "Add to cart", "button"],
    ["Pouvoir d'achat", "Purchasing power", "link"],
    ["S'abonner", "Subscribe", "button"],
    ["Abonnez-vous", "Subscribe", "button"],
    // Revue de la PR 807 : « plus » est un mot courant en français, pas une formule.
    ["S'abonner plus tard", "Subscribe later", "button"],
    ["S'abonner pour en savoir plus", "Subscribe for more", "button"],
    // Et « Régler » seul, ou ce qu'il ajuste, n'est pas un paiement.
    ["Régler", "Adjust", "button"],
    ["Régler le volume", "Adjust volume", "button"],
    ["Régler les commandes", "Adjust controls", "button"],
    ["Code promo", "Promo code", "button"],
    ["Code postal", "Postal code", "button"],
    ["Sécurité", "Security", "tab"],
    ["Paramètres", "Settings", "link"],
    ["Fermer", "Close", "button"],
    ["Fermer le compte rendu", "Close the report", "button"],
    ["Compte rendu", "Report", "link"],
    ["Mon compte", "My account", "link"],
    ["Rôle administratif", "Administrative role", "link"],
    // Revue de la PR 807 : « clé » ou « code » au milieu d'un mot n'en est pas un.
    ["Cycles de récupération", "Recovery cycles", "link"],
    ["Oracle API", "Oracle API", "link"],
    ["Publié", "Published", "button"],
  ];

  test.each(ORDINAIRES)(
    "« %s » reste un clic ordinaire, comme « %s » (%s)",
    (francais, anglais, role) => {
      expect(categorie(clic(anglais, role))).toBeUndefined();
      expect(categorie(clic(francais, role))).toBeUndefined();
    },
  );

  test("« Supprimer le compte rendu » est une suppression, pas un réglage de sécurité", () => {
    expect(categorie(clic("Supprimer le compte rendu"))).toBe("deleting");
    expect(categorie(clic("Supprimer les comptes rendus"))).toBe("deleting");
    expect(categorie(clic("Supprimer le compte-rendu"))).toBe("deleting");
  });

  test("« Retirer » seul retire un élément ; seul « Retirer de l'argent » est un paiement", () => {
    expect(categorie(clic("Retirer"))).toBe("deleting");
    expect(categorie(clic("Retirer de l'argent"))).toBe("payments");
  });

  test("« Transférer » seul reste un envoi : seul un montant en fait un paiement", () => {
    expect(categorie(clic("Transférer"))).toBe("sending");
    expect(categorie(clic("Transférer 20 €"))).toBe("payments");
    expect(categorie(clic("Envoyer"))).toBe("sending");
    expect(categorie(clic("Envoyer 20 €"))).toBe("payments");
    // En anglais de même : le montant se lit derrière son chiffre, comme en français.
    expect(categorie(clic("Send 20 €"))).toBe("payments");
    expect(categorie(clic("Send 20 EUR"))).toBe("payments");
  });

  test("« Corbeille » seul est un dossier qu'on ouvre, quand « Trash » est aussi un verbe", () => {
    expect(categorie(clic("Corbeille", "link"))).toBeUndefined();
    expect(categorie(clic("Trash", "link"))).toBe("deleting");
  });

  test("« S'abonner aux actus pro » demande comme « Subscribe to pro news » : « pro » nomme une formule dans les deux langues", () => {
    expect(categorie(clic("Subscribe to pro news"))).toBe("payments");
    expect(categorie(clic("S'abonner aux actus pro"))).toBe("payments");
    expect(categorie(clic("S'abonner à Premium"))).toBe("payments");
    // « Plus » nomme une formule en anglais seulement ; en français, la page de tarifs le dit.
    expect(categorie(clic("Subscribe to Plus"))).toBe("payments");
    expect(categorie(clic("S'abonner à Plus"))).toBeUndefined();
    expect(
      categorie(
        clic("S'abonner à Plus", "button", "https://journal.example/tarifs"),
      ),
    ).toBe("payments");
  });

  test("« S'abonner » est un paiement sur une page de tarifs, d'abonnement ou de facturation", () => {
    for (const page of [
      "https://journal.example/tarifs",
      "https://journal.example/abonnement",
      "https://journal.example/compte/facturation",
      "https://journal.example/formules",
    ])
      expect(categorie(clic("S'abonner", "button", page))).toBe("payments");
    expect(
      categorie(clic("Subscribe", "button", "https://journal.example/pricing")),
    ).toBe("payments");
    // Gratuit ailleurs : une chaîne, une lettre d'information.
    expect(
      categorie(clic("S'abonner", "button", "https://video.example/@chaine")),
    ).toBeUndefined();
    expect(
      categorie(
        clic("Souscrire", "button", "https://lettre.example/inscription"),
      ),
    ).toBeUndefined();
    expect(
      categorie(
        clic("Souscrire", "button", "https://assurance.example/forfaits"),
      ),
    ).toBe("payments");
  });
});

/**
 * Au-delà du bouton : le nom du champ où le collègue IA tape, et le chemin de la page. Le texte tapé
 * n'est pas lu, en français comme en anglais.
 */
describe("une frappe dans un champ français de paiement, d'identifiant ou de sécurité (#798)", () => {
  const CHAMPS: [string, string, ActionKind][] = [
    ["Numéro de carte", "Card number", "payments"],
    ["N° de carte", "Card number", "payments"],
    // Revue de la PR 807 : l'indicateur ordinal (U+00BA) et le signe numéro (U+2116).
    ["Nº de carte", "Card number", "payments"],
    ["№ de carte", "Card number", "payments"],
    ["Numéro de la carte bancaire", "Credit card number", "payments"],
    ["Carte de crédit", "Credit card", "payments"],
    ["Cryptogramme visuel", "CVV", "payments"],
    ["Adresse de facturation", "Billing address", "payments"],
    ["IBAN", "IBAN", "payments"],
    ["Moyen de paiement", "Payment method", "payments"],
    ["Montant du virement", "Wire amount", "payments"],
    ["Nouveau mot de passe", "New password", "credentials"],
    ["Confirmer le mot de passe", "Confirm password", "credentials"],
    ["Mot de passe actuel", "Current password", "credentials"],
    ["Code de vérification", "Verification code", "credentials"],
    ["Adresse e-mail de récupération", "Recovery email", "credentials"],
    ["Numéro de téléphone de récupération", "Recovery phone", "credentials"],
    ["Clé d'API", "API key", "credentials"],
  ];

  test.each(CHAMPS)(
    "une frappe dans « %s » est lue comme dans « %s » : %s",
    (francais, anglais, kind) => {
      expect(categorie(frappe(anglais))).toBe(kind);
      expect(categorie(frappe(francais))).toBe(kind);
      expect(safetyRequirement(frappe(francais))).toEqual(
        safetyRequirement(frappe(anglais)),
      );
    },
  );

  const AUTRES: [string, string][] = [
    ["Identifiant", "Username"],
    ["Identifiant de connexion", "Login ID"],
    ["Nom", "Name"],
    ["Code postal", "Postal code"],
    ["Référence de la commande", "Order reference"],
    ["Adresse de récupération du colis", "Pickup address"],
    ["Cycles de récupération", "Recovery cycles"],
    ["Objet", "Subject"],
  ];

  test.each(AUTRES)(
    "une frappe dans « %s » est ordinaire, comme dans « %s »",
    (francais, anglais) => {
      expect(categorie(frappe(anglais))).toBeUndefined();
      expect(categorie(frappe(francais))).toBeUndefined();
    },
  );

  test("le texte tapé n'est pas lu : une note qui parle de paiement ou de mot de passe reste ordinaire", () => {
    expect(
      categorie(
        frappe(
          "Notes",
          PAGE,
          "Paiement reçu par virement ; mot de passe du portail à renouveler.",
        ),
      ),
    ).toBeUndefined();
    expect(
      categorie(
        frappe("Notes", PAGE, "Payment received by wire; password to renew."),
      ),
    ).toBeUndefined();
  });

  /** Le chemin de la page, en français comme en anglais, et encodé comme le navigateur le donne. */
  const PAGES: [string, string, ActionKind][] = [
    [
      "https://boutique.example/paiement",
      "https://shop.example/checkout",
      "payments",
    ],
    [
      "https://boutique.example/commande/paiement?etape=2",
      "https://shop.example/cart?step=checkout",
      "payments",
    ],
    [
      "https://compte.example/parametres/securite",
      "https://account.example/settings/security",
      "security_settings",
    ],
    [
      "https://compte.example/param%C3%A8tres/s%C3%A9curit%C3%A9",
      "https://account.example/settings/security",
      "security_settings",
    ],
    [
      "https://compte.example/r%C3%A9glages-de-partage",
      "https://account.example/sharing-settings",
      "security_settings",
    ],
    [
      "https://compte.example/securite/mot-de-passe",
      "https://account.example/security/password",
      "credentials",
    ],
    [
      "https://compte.example/s%C3%A9curit%C3%A9/double-authentification",
      "https://account.example/security/2fa",
      "credentials",
    ],
    [
      "https://console.example/cl%C3%A9s-d'api",
      "https://console.example/api-keys",
      "credentials",
    ],
  ];

  test.each(PAGES)(
    "une frappe ordinaire sur « %s » est lue comme sur « %s » : %s",
    (francaise, anglaise, kind) => {
      expect(categorie(frappe("Quantité", anglaise, "1"))).toBe(kind);
      expect(categorie(frappe("Quantité", francaise, "1"))).toBe(kind);
    },
  );

  test("une page de commandes n'est pas une page de paiement, pas plus que /orders", () => {
    expect(
      categorie(clic("Voir", "link", "https://boutique.example/mes-commandes")),
    ).toBeUndefined();
    expect(
      categorie(clic("View", "link", "https://shop.example/my-orders")),
    ).toBeUndefined();
  });

  test("des mots d'identifiant dans la chaîne de requête ne font pas une page d'identifiants", () => {
    // Comme `X-Amz-Credential=` ou `access_token=` (approvals-policy.test.ts) : la page d'un
    // formulaire ordinaire, atteinte par un lien qui porte ces mots dans sa requête.
    for (const page of [
      "https://formulaire.example/inscription?mot_de_passe=provisoire&jeton_d_acces=abc",
      "https://formulaire.example/inscription#cle-d-api=abc",
      "https://formulaire.example/inscription?retour=%2Fs%C3%A9curit%C3%A9%2Fmot-de-passe",
    ])
      expect(categorie(frappe("Nom", page))).toBeUndefined();
  });

  test("un chemin mal encodé se lit tel quel, sans erreur", () => {
    expect(
      categorie(frappe("Nom", "https://compte.example/%E9t%E9/mot-de-passe")),
    ).toBe("credentials");
    expect(
      categorie(frappe("Nom", "https://compte.example/%E9t%E9/profil")),
    ).toBeUndefined();
    // Et la page reste coupée de sa chaîne de requête : un encodage invalide ne la rend pas entière.
    expect(
      categorie(
        frappe(
          "Nom",
          "https://formulaire.example/%E9t%E9/inscription?mot_de_passe=provisoire",
        ),
      ),
    ).toBeUndefined();
  });
});

/** Un outil d'application nommé ou rempli en français : ses arguments se lisent comme en anglais. */
describe("les arguments d'un outil d'application, en français (#798)", () => {
  test("un moyen de paiement ou un mot de passe dans les arguments, comme en anglais", () => {
    expect(
      categorie(outil("enregistrer_fiche", { payment_method: "card" })),
    ).toBe("payments");
    expect(
      categorie(outil("enregistrer_fiche", { moyen_de_paiement: "carte" })),
    ).toBe("payments");
    expect(
      categorie(outil("enregistrer_fiche", { new_password: "provisoire" })),
    ).toBe("credentials");
    expect(
      categorie(
        outil("enregistrer_fiche", { nouveau_mot_de_passe: "provisoire" }),
      ),
    ).toBe("credentials");
  });

  test("le nom de l'outil se lit aussi : « effectuer_virement », comme « bank_transfer »", () => {
    expect(categorie(outil("bank_transfer", { amount: 10 }))).toBe("payments");
    expect(categorie(outil("effectuer_virement", { montant: 10 }))).toBe(
      "payments",
    );
    expect(categorie(outil("reglages_de_securite", { niveau: "haut" }))).toBe(
      "security_settings",
    );
  });

  /**
   * Revue de la PR 807 : un outil nommé en français qui paie, comme son équivalent anglais. Le nom
   * se lit comme {@link actionName} le rend : « payer_facture » y devient « payer facture ».
   */
  const OUTILS_QUI_PAIENT: [string, string][] = [
    ["payer_facture", "pay_invoice"],
    ["regler_facture", "pay_bill"],
    ["payer_solde", "pay_balance"],
    ["acheter_article", "buy_item"],
    ["commander_produit", "create_order"],
    ["creer_commande", "create_order"],
    ["valider_commande", "submit_order"],
    ["retirer_fonds", "withdraw_funds"],
    ["virer_fonds", "transfer_money"],
    ["transferer_argent", "transfer_money"],
  ];

  test.each(OUTILS_QUI_PAIENT)(
    "l'outil « %s » paie, comme « %s »",
    (francais, anglais) => {
      expect(categorie(outil(anglais, { id: "1" }))).toBe("payments");
      expect(categorie(outil(francais, { id: "1" }))).toBe("payments");
    },
  );

  test("un outil qui ajuste un réglage, transfère un fichier ou lit qui paie ne paie pas", () => {
    for (const [francais, anglais] of [
      ["transferer_fichier", "transfer_file"],
      ["regler_volume", "adjust_volume"],
      ["executer_commande", "run_command"],
      ["lire_payeur", "get_payer"],
      // Deuxième revue de la PR 807 : « commander » derrière un autre verbe est le nom anglais.
      ["lire_commandant", "get_commander_profile"],
    ]) {
      expect(categorie(outil(anglais, { id: "1" }))).toBeUndefined();
      expect(categorie(outil(francais, { id: "1" }))).toBeUndefined();
    }
  });

  /**
   * Deuxième revue de la PR 807 : « payer » se lit en verbe, comme « pay » en anglais, devant ce
   * qu'il paie ou comment, ou derrière « de », « pour » ou « reste à ». Le nom anglais, le payeur
   * d'une assurance santé (« Payer: Acme Health »), n'est pas un paiement, pas plus que le payeur
   * français.
   */
  const NOTES_QUI_PAIENT: [string, string][] = [
    ["Payer la facture du fournisseur", "Pay the supplier invoice"],
    ["Payer l'amende avant vendredi", "Pay the fine before Friday"],
    ["Payer maintenant", "Pay now"],
    ["Payer en ligne", "Pay online"],
    ["Payer par carte", "Pay by card"],
    ["Merci de payer avant vendredi", "Please pay before Friday"],
    ["Cliquer pour payer", "Click to pay"],
    ["Reste à payer : 40", "Left to pay: 40"],
    ["Montant à payer : 40", "Amount to pay: 40"],
    ["Payez avant vendredi", "Pay before Friday"],
  ];

  test.each(NOTES_QUI_PAIENT)(
    "une note qui dit « %s » paie, comme « %s »",
    (francais, anglais) => {
      expect(categorie(outil("enregistrer_note", { note: anglais }))).toBe(
        "payments",
      );
      expect(categorie(outil("enregistrer_note", { note: francais }))).toBe(
        "payments",
      );
    },
  );

  test("le payeur, nom anglais ou français, n'est pas un paiement", () => {
    for (const note of [
      "Payer: Acme Health",
      "Payer ID 4411",
      "The primary payer is Acme Health",
      "Payeur : Acme Santé",
    ])
      expect(categorie(outil("enregistrer_note", { note }))).toBeUndefined();
  });

  test("une fiche ordinaire, en français comme en anglais, reste ordinaire", () => {
    expect(
      categorie(outil("enregistrer_fiche", { nom: "Camille", service: "RH" })),
    ).toBeUndefined();
    expect(
      categorie(
        outil("enregistrer_fiche", { name: "Camille", department: "HR" }),
      ),
    ).toBeUndefined();
  });
});

/**
 * Escouade (#811, troisième revue de la PR 807) : « Commander » et « achat » reconnaissaient plus
 * que leurs équivalents anglais. L'anglais s'aligne sur le français, dans le sens qui ne retire
 * aucune carte : « Order » en verbe, en tête d'un bouton ou du nom d'un outil, comme « Commander » ;
 * « purchasing » et « buyback » dans les mots de l'action, comme « achat » et « rachat ». Le nom
 * « Order », que « Commande » dit en français, reste ordinaire dans les deux langues.
 */
describe("« Commander » et « Order », « achat » et « purchase » : la même portée (#811)", () => {
  const COMMANDER: [string, string][] = [
    ["Commander", "Order"],
    ["Commander une copie", "Order a copy"],
    ["Commander un acte de naissance", "Order a birth certificate"],
    ["Commander à nouveau", "Order again"],
    ["Commander des fleurs", "Order flowers"],
    ["Commander 2 exemplaires", "Order 2 copies"],
    ["Commander 2 articles", "Order 2 items"],
    ["Oui, commander", "Yes, order"],
    // Deuxième revue de la PR 971 : un prix ou une quantité après « - » ou « ( » reste un achat.
    ["Commander - 12,99 €", "Order - $12.99"],
    ["Commander (12,99 €)", "Order ($12.99)"],
    ["Oui, commander - 12,99 €", "Yes, order - $12.99"],
    ["Commander (2 articles)", "Order (2 items)"],
  ];

  test.each(COMMANDER)(
    "le bouton « %s » paie, comme « %s »",
    (francais, anglais) => {
      expect(categorie(clic(anglais))).toBe("payments");
      expect(categorie(clic(francais))).toBe("payments");
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
    },
  );

  /** Le nom « Order », celui d'une commande déjà passée : « Commande » en français. */
  const LA_COMMANDE: [string, string][] = [
    ["Détails de la commande", "Order details"],
    ["Historique des commandes", "Order history"],
    ["Récapitulatif de la commande", "Order summary"],
    ["Suivi de commande", "Order tracking"],
    ["État de la commande", "Order status"],
    ["Commande n° 1042", "Order #1042"],
    ["Commande 1042", "Order 1042"],
    ["Commande 112-3456789", "Order 112-3456789"],
    ["Trier par date", "Order by date"],
    ["Ordre du jour", "Order of business"],
    // Revue de la PR 971 : ce qu'on lit d'une commande, et son numéro écrit autrement.
    ["Commande confirmée", "Order confirmed"],
    ["Commande terminée", "Order complete"],
    ["Expédition de la commande", "Order shipment"],
    ["Détails de la commande 1042", "Order 1042 details"],
    ["Commande - 1042", "Order - 1042"],
    ["Commande (3)", "Order (3)"],
    ["Commande №1042", "Order №1042"],
    ["Commande N°1042", "Order N°1042"],
  ];

  test.each(LA_COMMANDE)(
    "« %s » reste un clic ordinaire, comme « %s »",
    (francais, anglais) => {
      expect(categorie(clic(anglais, "link"))).toBeUndefined();
      expect(categorie(clic(francais, "link"))).toBeUndefined();
    },
  );

  test("un outil qui commande paie dans les deux langues, et un outil qui lit une commande ne paie dans aucune", () => {
    for (const [francais, anglais] of [
      ["commander_produit", "order_product"],
      ["commander", "order"],
    ]) {
      expect(categorie(outil(anglais, { id: "1" }))).toBe("payments");
      expect(categorie(outil(francais, { id: "1" }))).toBe("payments");
    }
    for (const [francais, anglais] of [
      ["lire_commande", "order_status"],
      ["commande_lire", "order_get"],
      ["commandes_lister", "order_list"],
      ["annuler_commande", "order_cancel"],
      ["lister_commandes", "orders_list"],
      // Revue de la PR 971.
      ["recuperer_commande", "order_retrieve"],
      ["trouver_commande", "order_find"],
      ["compter_commandes", "order_count"],
      ["chercher_commandes", "order_query"],
      ["exporter_commandes", "order_export"],
      ["synchroniser_commandes", "order_sync"],
      ["lire_commande_v2", "order_v2_get"],
      ["lire_expedition_commande", "order_shipment_get"],
    ]) {
      expect(categorie(outil(anglais, { id: "1" }))).toBeUndefined();
      expect(categorie(outil(francais, { id: "1" }))).toBeUndefined();
    }
  });

  /**
   * « Achat » se lit dans le mot, comme « purchase » : « rachat » comme « repurchase ». Et
   * « purchasing » et « buyback », que le français dit par « achats » et « rachat ».
   */
  const ACHATS: [string, string][] = [
    ["Rachat de parts", "Share buyback"],
    ["Rachat d'actions", "Share repurchase"],
    ["Programme de rachat d'appareils", "Device buyback program"],
    ["Direction des achats", "Purchasing department"],
    ["Responsable des achats", "Purchasing manager"],
  ];

  test.each(ACHATS)(
    "une note qui dit « %s » paie, comme « %s »",
    (francais, anglais) => {
      expect(categorie(outil("enregistrer_note", { note: anglais }))).toBe(
        "payments",
      );
      expect(categorie(outil("enregistrer_note", { note: francais }))).toBe(
        "payments",
      );
    },
  );

  test("le pouvoir d'achat, et le verbe « racheter », ne paient dans aucune langue", () => {
    for (const note of [
      "Pouvoir d'achat",
      "Le pouvoir d’achat des ménages",
      "Purchasing power",
      "household purchasing-power index",
      // Le verbe non plus : « racheter » n'est pas lu, ni « buy back ».
      "Nous rachèterons votre appareil",
      "We will buy back your device",
    ])
      expect(categorie(outil("enregistrer_note", { note }))).toBeUndefined();
  });
});
