// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";
import { deProduit, PRODUCT } from "@/lib/product-name";
import type { OwnDisconnection } from "./mutations";
import type { DisconnectRevocation } from "./queries";

/**
 * Escouade (#75) : ce que la page d'un connecteur OAuth personnel dit de sa déconnexion, avant que la
 * personne ne confirme et après.
 *
 * SELON LE FOURNISSEUR, parce que ce qui reste valable chez lui n'est pas le même partout : le
 * serveur le dit en un mot (`disconnect`, `disconnectRevocation`), jamais par l'adresse de
 * révocation. Une phrase qui promettrait une révocation que le fournisseur n'offre pas (Microsoft),
 * ou que ce déploiement ne fait pas (Docs sans `LASUITE_OIDC_REVOCATION_URL`), laisserait croire
 * l'accès coupé alors qu'il vit encore chez lui.
 */
/*
 * `vendor` est celui de l'entrée du catalogue (Google, Notion, Microsoft, La Suite) : un connecteur
 * OAuth personnel ne passe jamais par un courtier. Il s'écrit `connector.vendor`, comme la page
 * écrivait `entry.vendor` : un `${vendor}` nu est, pour `tests/no-composio-in-user-copy.test.ts`, le
 * nom du courtier.
 */
type Connector = { title: string; vendor: string };

/** La phrase du dialogue de confirmation, avant la déconnexion. */
export function disconnectConfirmation(
  connector: Connector,
  disconnect: DisconnectRevocation | null | undefined,
): string {
  const { title } = connector;
  switch (disconnect) {
    case "revoked":
      return t(
        `${PRODUCT} demande à ${connector.vendor} de révoquer son accès à votre compte ${title}, puis efface votre jeton. Les collègues IA ne pourront plus l’utiliser en votre nom.`,
        `${PRODUCT} asks ${connector.vendor} to revoke its access to your ${title} account, then deletes your token. Bots will no longer be able to use it as you.`,
      );
    case "revoked_session":
      return t(
        `${PRODUCT} demande à votre fournisseur d’identité de révoquer son accès à votre compte ${title}, puis efface votre jeton. Les collègues IA ne pourront plus l’utiliser en votre nom. La révocation peut aussi retirer les autres connexions à ${connector.vendor} faites depuis la même session de connexion : si une autre tombe avec, reconnectez-la.`,
        `${PRODUCT} asks your identity provider to revoke its access to your ${title} account, then deletes your token. Bots will no longer be able to use it as you. Revoking may also end any other ${connector.vendor} connection made from the same sign-in session: if one stops working, connect it again.`,
      );
    case "consent_page":
      return t(
        `${PRODUCT} efface votre jeton : les collègues IA ne pourront plus utiliser votre compte ${title} en votre nom. ${connector.vendor} ne permet pas à ${PRODUCT} de révoquer votre consentement : retirez-le vous-même dans « Mes applications » de votre compte ${connector.vendor}.`,
        `${PRODUCT} deletes your token: Bots will no longer be able to use your ${title} account as you. ${connector.vendor} doesn't let ${PRODUCT} revoke your consent: remove it yourself in "My Apps" in your ${connector.vendor} account.`,
      );
    case "expires":
      return t(
        `${PRODUCT} efface votre jeton : les collègues IA ne pourront plus utiliser votre compte ${title} en votre nom. Ce déploiement ne révoque pas le jeton chez ${connector.vendor} : il y reste valable jusqu’à son expiration.`,
        `${PRODUCT} deletes your token: Bots will no longer be able to use your ${title} account as you. This deployment doesn't revoke the token at ${connector.vendor}: it stays valid there until it expires.`,
      );
    default:
      return t(
        `${PRODUCT} efface votre jeton : les collègues IA ne pourront plus utiliser votre compte ${title} en votre nom.`,
        `${PRODUCT} deletes your token: Bots will no longer be able to use your ${title} account as you.`,
      );
  }
}

/**
 * La phrase de la page une fois la déconnexion faite. Un échec de la révocation l'emporte : le jeton
 * est effacé d'Escouade, mais l'accès peut rester valable chez le fournisseur, et la personne doit
 * savoir où le couper.
 */
export function disconnectOutcome(
  connector: Connector,
  outcome: OwnDisconnection,
): string {
  const said = disconnectOutcomeAlone(connector, outcome);
  /*
   * Escouade (#464) : l'autre connecteur de La Suite tombé avec, chez le fournisseur d'identité. Sa
   * page le dit retiré ; celle-ci dit pourquoi.
   */
  const ended = (outcome.alsoEnded ?? []).map((sibling) => sibling.title);
  if (ended.length === 0) return said;
  return `${said} ${t(
    `Votre connexion ${ended.join(", ")} est tombée avec : reconnectez-la si un collègue IA en a besoin.`,
    `Your ${ended.join(", ")} connection ended with it: connect it again if a Bot needs it.`,
  )}`;
}

function disconnectOutcomeAlone(
  connector: Connector,
  outcome: OwnDisconnection,
): string {
  const { title } = connector;
  if (outcome.vendorRevocationRequested) {
    return t(
      `Compte ${title} déconnecté. ${connector.vendor} a révoqué l’accès ${deProduit()}.`,
      `${title} account disconnected. ${connector.vendor} revoked ${PRODUCT}'s access.`,
    );
  }
  if (outcome.revocationFailure) {
    return t(
      `Compte ${title} déconnecté ${deProduit()}, mais ${connector.vendor} n’a pas confirmé la révocation : l’accès peut y rester valable jusqu’à son expiration. Pour le couper maintenant, retirez ${PRODUCT} des accès donnés à des applications dans votre compte ${connector.vendor}, ou demandez-le à l’administrateur.`,
      `${title} account disconnected from ${PRODUCT}, but ${connector.vendor} didn't confirm the revocation: access may stay valid there until it expires. To end it now, remove ${PRODUCT} from the apps with access to your ${connector.vendor} account, or ask an admin.`,
    );
  }
  if (outcome.disconnect === "consent_page") {
    return t(
      `Compte ${title} déconnecté. Pour retirer aussi votre consentement, ouvrez « Mes applications » de votre compte ${connector.vendor} et retirez ${PRODUCT}.`,
      `${title} account disconnected. To remove your consent too, open "My Apps" in your ${connector.vendor} account and remove ${PRODUCT}.`,
    );
  }
  if (outcome.disconnect === "expires") {
    return t(
      `Compte ${title} déconnecté. Votre jeton est effacé ${deProduit()} ; chez ${connector.vendor}, il reste valable jusqu’à son expiration.`,
      `${title} account disconnected. Your token is deleted from ${PRODUCT}; at ${connector.vendor} it stays valid until it expires.`,
    );
  }
  return t(`Compte ${title} déconnecté.`, `${title} account disconnected.`);
}
