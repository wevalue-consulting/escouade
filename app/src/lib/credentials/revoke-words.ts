// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { de } from "@openbot/shared/elision";
import { revocationNotRecorded } from "@/lib/audit/not-recorded-words";
import { t } from "@/lib/i18n";
import type { DisconnectRevocation } from "@/lib/plugins/queries";
import { deProduit, PRODUCT } from "@/lib/product-name";

/**
 * Escouade (#494) : ce que la page Identifiants dit de « Révoquer », avant que l'administrateur ne
 * confirme et après.
 *
 * Le jeton d'une personne pour un connecteur OAuth du catalogue est d'abord révoqué chez le
 * fournisseur, quand il le permet (#464). Ce que le fournisseur a répondu ne se lisait que dans le
 * registre et dans la réponse JSON : la page le dit désormais, selon le fournisseur, comme la page
 * d'une personne le dit de sa déconnexion (`lib/plugins/disconnect-words.ts`). Un échec l'emporte :
 * le jeton est révoqué dans Escouade, mais l'accès peut rester valable chez le fournisseur, et
 * l'administrateur doit savoir où le couper.
 *
 * Le serveur nomme le connecteur (`connector`) et dit en un mot ce qu'il sait révoquer
 * (`disconnect`), jamais par l'adresse de révocation.
 */

/** Ce que la route `POST /api/admin/credentials/:id/revoke` répond. */
export type CredentialRevocation = {
  credential?: { id: string; revokedAt: string | null };
  /** Présent pour le jeton d'une personne pour un connecteur OAuth du catalogue seulement. */
  vendorRevocation?: {
    vendorRevocationRequested: boolean;
    revocationFailure?: string;
  };
  connector?: { key: string; title: string; vendor: string };
  disconnect?: DisconnectRevocation | null;
  /**
   * #522 : l'autre connecteur de La Suite de la personne, éprouvé après la révocation comme la
   * déconnexion par la personne l'éprouve (#464), et tombé avec. Sa clé et son titre.
   */
  alsoEnded?: { key: string; title: string }[];
  /** #522 : révoqué, mais le registre n'a pas pu l'inscrire. */
  notRecorded?: true;
};

/*
 * `vendor` est celui de l'entrée du catalogue (Google, Notion, Microsoft, La Suite) : il s'écrit
 * `connector.vendor`. Un `${vendor}` nu est, pour `tests/no-composio-in-user-copy.test.ts`, le nom du
 * courtier.
 */

/**
 * La phrase du dialogue de confirmation, avant la révocation.
 *
 * Escouade (#522) : le connecteur par son titre et la personne par son nom, quand le serveur les
 * donne (`providerName`, `ownerName`) ; la clé et « une personne » sinon.
 */
export function revokeConfirmation(credential: {
  kind: string;
  provider: string;
  providerName?: string;
  ownerName?: string;
}): string {
  if (credential.kind === "mcp_user_token") {
    const connector = credential.providerName ?? credential.provider;
    const owner = credential.ownerName;
    // Revue de la PR 541 : « d'Anne », « de Dana », par la règle d'élision du nom du produit.
    return t(
      `C'est le jeton ${owner ? de(owner) : "d'une personne"} pour ${connector}. Si cette application le permet, ${PRODUCT} demande d'abord au fournisseur de le révoquer, puis le révoque dans ${PRODUCT} : les collègues IA ne pourront plus utiliser ce compte, et la personne devra se reconnecter. La révocation ne s'annule pas.`,
      `This is ${owner ? `${owner}'s` : "a person's"} token for ${connector}. If this connector allows it, ${PRODUCT} first asks the vendor to revoke it, then revokes it in ${PRODUCT}: Bots will no longer be able to use this account, and the person will have to connect again. Revoking can't be undone.`,
    );
  }
  return t(
    `Une fois révoqué, cet identifiant ne sert plus : ce qui l'utilise s'arrête jusqu'à ce qu'un nouvel identifiant soit enregistré. La révocation ne s'annule pas.`,
    `Once revoked, this credential stops working: whatever uses it stops until a new credential is saved. Revoking can't be undone.`,
  );
}

/**
 * La phrase de la page une fois la révocation faite, puis, à part, le registre qui n'a pas pu
 * l'inscrire (#522).
 */
export function revokeOutcome(outcome: CredentialRevocation): string {
  const said = revokeOutcomeAlone(outcome);
  return outcome.notRecorded ? `${said} ${revocationNotRecorded()}` : said;
}

function revokeOutcomeAlone(outcome: CredentialRevocation): string {
  const { connector, vendorRevocation } = outcome;
  if (!connector || !vendorRevocation) {
    return t("Identifiant révoqué.", "Credential revoked.");
  }
  const { title } = connector;
  if (vendorRevocation.vendorRevocationRequested) {
    const said = t(
      `Jeton révoqué. ${connector.vendor} a révoqué l'accès ${deProduit()} au compte ${title} de cette personne.`,
      `Token revoked. ${connector.vendor} revoked ${PRODUCT}'s access to this person's ${title} account.`,
    );
    /*
     * Escouade (#522) : l'autre connecteur de La Suite tombé avec, chez le fournisseur d'identité,
     * éprouvé comme la déconnexion par la personne l'éprouve (#464). Avant, la page disait seulement
     * qu'il avait « pu » tomber. Rien n'est dit de lui s'il répond encore, ou s'il n'était pas
     * connecté.
     */
    const ended = (outcome.alsoEnded ?? []).map((sibling) => sibling.title);
    if (ended.length === 0) return said;
    return `${said} ${t(
      `Sa connexion ${ended.join(", ")} est tombée avec : elle devra la reconnecter si un collègue IA en a besoin.`,
      `Their ${ended.join(", ")} connection ended with it: they'll need to connect it again if a Bot needs it.`,
    )}`;
  }
  if (vendorRevocation.revocationFailure) {
    return t(
      `Jeton révoqué dans ${PRODUCT}, mais ${connector.vendor} n'a pas confirmé la révocation : l'accès au compte ${title} de cette personne peut y rester valable jusqu'à son expiration. Le registre l'inscrit « Non abouti ». Pour le couper maintenant, la personne peut retirer ${PRODUCT} des accès donnés à des applications dans son compte ${connector.vendor}.`,
      `Token revoked in ${PRODUCT}, but ${connector.vendor} didn't confirm the revocation: access to this person's ${title} account may stay valid there until it expires. The audit log records it as not done. To end it now, the person can remove ${PRODUCT} from the apps with access to their ${connector.vendor} account.`,
    );
  }
  if (outcome.disconnect === "consent_page") {
    return t(
      `Jeton révoqué dans ${PRODUCT}. ${connector.vendor} ne permet pas à ${PRODUCT} de révoquer le consentement de cette personne : elle peut le retirer dans « Mes applications » de son compte ${connector.vendor}.`,
      `Token revoked in ${PRODUCT}. ${connector.vendor} doesn't let ${PRODUCT} revoke this person's consent: they can remove it in "My Apps" in their ${connector.vendor} account.`,
    );
  }
  if (outcome.disconnect === "expires") {
    return t(
      `Jeton révoqué dans ${PRODUCT}. Ce déploiement ne le révoque pas chez ${connector.vendor} : il y reste valable jusqu'à son expiration.`,
      `Token revoked in ${PRODUCT}. This deployment doesn't revoke it at ${connector.vendor}: it stays valid there until it expires.`,
    );
  }
  return t(`Jeton révoqué dans ${PRODUCT}.`, `Token revoked in ${PRODUCT}.`);
}
