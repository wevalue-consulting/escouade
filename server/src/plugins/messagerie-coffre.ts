// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AuditStore } from "../audit";
import {
  type CredentialSecretReader,
  type CredentialStore,
  createCredential,
  decryptCredentialForUse,
  revokeCredential,
} from "../credentials";

/**
 * L'accès de chaque personne à sa boîte, dans le coffre du déploiement (#5, point 5).
 *
 * UN ACCÈS PAR PERSONNE, chiffré sous `KEY_ENCRYPTION_KEY` dans la table `credentials`, comme tout
 * ce que le déploiement détient : `kind = mcp_user_token` (l'accès d'une personne à un serveur
 * d'outils), `provider = messagerie`, `key_id` = l'identifiant de la personne. Aucune migration :
 * c'est la forme que le coffre donne déjà au jeton de chaque personne pour Docs ou Microsoft 365. Le
 * retrait d'une personne (`retireConnectionsFor`) et celui de l'application (`removeServer`)
 * révoquent donc aussi ces accès, sans code de plus.
 *
 * JAMAIS MONTRÉ AU MODÈLE. L'accès est lu ici par le seul transport `messagerie.ts`, pour la
 * personne que la session désigne (`connection.actorId`), jamais pour une personne qu'un argument
 * nommerait : aucun outil n'en prend. Il n'est écrit dans aucun résultat, aucun refus, aucune ligne
 * du registre (le registre dit qu'un accès a été posé ou révoqué, pour qui, jamais sa valeur), et
 * les métadonnées de la ligne, que l'écran des clés montre, n'en portent rien.
 *
 * POSÉ PAR L'EXPLOITANT, par `scripts/messagerie-acces.ts`, qui lit l'identifiant et le mot de
 * passe sur son entrée standard. Aucun écran ne le demande encore à la personne.
 */

/** Où l'accès d'une personne est rangé dans le coffre. `keyId` est l'identifiant de la personne. */
export const COFFRE_MESSAGERIE = Object.freeze({
  kind: "mcp_user_token" as const,
  provider: "messagerie",
});

export type AccesMessagerie = {
  /** Le nom de connexion IMAP et SMTP : souvent l'adresse, parfois `DOMAINE\nom`. */
  identifiant: string;
  motDePasse: string;
  /** L'adresse d'expéditeur des envois et des brouillons : celle de la personne, jamais choisie par le modèle. */
  adresse: string;
};

/**
 * Une adresse nue : une partie locale, un `@`, un domaine ; ni nom affiché, ni chevrons, ni groupe,
 * ni espace, ni caractère de contrôle. La même règle pour l'adresse du coffre et les destinataires.
 *
 * NI `%` NI `!` DANS LA PARTIE LOCALE. `bob%externe.example@ministere.example` a l'air interne, et
 * Postfix (`allow_percent_hack = yes` par défaut, sous Zimbra comme sous BlueMind) ou sendmail le
 * réécrivent en `bob@externe.example` : la messagerie de l'organisation le ferait partir dehors.
 * `!` est la même route, à la manière d'UUCP (`externe.example!bob@…`). Une route source
 * (`@a,@b:x@y`) est déjà refusée par `@`, `,` et `:`.
 */
const ADRESSE_NUE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on refuse.
  /^[^\s\u0000-\u001f\u007f@<>()",;:\\[\]%!]{1,64}@[^\s\u0000-\u001f\u007f@<>()",;:\\[\]%!]{1,253}$/;

export function estAdresseNue(valeur: string): boolean {
  return ADRESSE_NUE.test(valeur);
}

/** Des caractères imprimables, ni retour à la ligne ni caractère de contrôle. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on refuse.
const IMPRIMABLE = /^[^\u0000-\u001f\u007f]+$/;

/** Pourquoi cet accès ne peut pas servir, ou null s'il le peut. Ne recopie jamais une valeur. */
export function accesRefuse(acces: unknown): string | null {
  if (!acces || typeof acces !== "object" || Array.isArray(acces))
    return "L'accès n'est pas lisible.";
  const { identifiant, motDePasse, adresse } = acces as Record<string, unknown>;
  if (
    typeof identifiant !== "string" ||
    identifiant.length > 320 ||
    !IMPRIMABLE.test(identifiant)
  )
    return "L'identifiant doit être une ligne de texte de 320 caractères au plus.";
  if (
    typeof motDePasse !== "string" ||
    motDePasse.length > 1024 ||
    !IMPRIMABLE.test(motDePasse)
  )
    return "Le mot de passe doit être une ligne de texte de 1 024 caractères au plus.";
  if (typeof adresse !== "string" || !estAdresseNue(adresse))
    return "L'adresse d'envoi doit être une adresse nue, comme agent@ministere.example.";
  return null;
}

/** Ce que le transport demande au coffre : l'accès de cette personne, ou null s'il n'y en a pas. */
export type LecteurAccesMessagerie = (
  personne: string,
) => Promise<AccesMessagerie | null>;

let lecteur: LecteurAccesMessagerie | null = null;

/**
 * Branché au démarrage par `index.ts`, avec le coffre et la clé du déploiement ; `null` le retire
 * (les tests). Sans lui, le transport refuse tout appel : il n'a aucun autre chemin vers un accès.
 */
export function installerCoffreMessagerie(
  dependances: {
    store: Pick<CredentialStore, "findLiveByKey"> & CredentialSecretReader;
    encryptionKey: string;
  } | null,
): void {
  if (!dependances) {
    lecteur = null;
    return;
  }
  const { store, encryptionKey } = dependances;
  lecteur = async (personne) => {
    if (!personne) return null;
    const ligne = await store.findLiveByKey({
      ...COFFRE_MESSAGERIE,
      keyId: personne,
    });
    if (!ligne) return null;
    const clair = await decryptCredentialForUse(encryptionKey, store, ligne.id);
    let lu: unknown;
    try {
      lu = JSON.parse(clair);
    } catch {
      return null;
    }
    return accesRefuse(lu) === null ? (lu as AccesMessagerie) : null;
  };
}

/**
 * L'accès de cette personne, `null` si le coffre n'en a pas, `"coffre-absent"` si le coffre n'est
 * pas branché. Pour le seul transport.
 */
export async function accesMessagerieDe(
  personne: string,
): Promise<AccesMessagerie | null | "coffre-absent"> {
  if (!lecteur) return "coffre-absent";
  return lecteur(personne);
}

type ServiceCoffre = {
  encryptionKey: string;
  store: CredentialStore;
  auditStore: AuditStore;
};

/**
 * Pose (ou remplace) l'accès d'une personne. Le registre inscrit `credential.created` ou
 * `credential.rotated` avec la personne, jamais la valeur.
 */
export async function poserAccesMessagerie(
  service: ServiceCoffre,
  personne: string,
  acces: AccesMessagerie,
  par?: string,
): Promise<{ id: string }> {
  if (!personne) throw new Error("L'accès doit nommer une personne.");
  const refus = accesRefuse(acces);
  if (refus) throw new Error(refus);
  const pose = await createCredential(service, {
    ...COFFRE_MESSAGERIE,
    keyId: personne,
    metadata: { server: COFFRE_MESSAGERIE.provider },
    plaintext: JSON.stringify({
      identifiant: acces.identifiant,
      motDePasse: acces.motDePasse,
      adresse: acces.adresse,
    }),
    ...(par ? { actorUserId: par } : {}),
  });
  return { id: pose.id };
}

/** Révoque l'accès d'une personne. Faux s'il n'y en avait aucun. */
export async function retirerAccesMessagerie(
  service: ServiceCoffre,
  personne: string,
  par?: string,
): Promise<boolean> {
  const ligne = await service.store.findLiveByKey({
    ...COFFRE_MESSAGERIE,
    keyId: personne,
  });
  if (!ligne) return false;
  await revokeCredential(service, ligne.id, par);
  return true;
}

/**
 * Pourquoi `scripts/messagerie-acces.ts` refuse de lire son entrée standard, ou null.
 *
 * Une entrée qui est un terminal affiche ce qu'on y tape : le mot de passe resterait à l'écran et
 * dans tout journal du terminal. L'accès passe donc par un tube, le mot de passe lu sans écho par
 * `read -rs`. Le script refuse avant de lire quoi que ce soit.
 */
export function entreeRefusee(
  estUnTerminal: boolean | undefined,
): string | null {
  if (!estUnTerminal) return null;
  return [
    "L'entrée standard est un terminal : le mot de passe s'y afficherait en clair. Rien n'a été lu.",
    "Passez l'identifiant et le mot de passe par un tube, le mot de passe lu sans écho :",
    `  read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\\n%s\\n' "$IDENTIFIANT" "$MOT_DE_PASSE" | bun scripts/messagerie-acces.ts poser <adresse>`,
    "(guide des administrateurs, « Brancher la messagerie (IMAP et SMTP) »).",
  ].join("\n");
}

/**
 * L'identifiant puis le mot de passe, une ligne chacun, tels que `scripts/messagerie-acces.ts` les
 * lit sur son entrée standard. Un retour chariot final est retiré ; rien d'autre n'est touché.
 */
export function accesLuSurEntree(
  texte: string,
  adresse: string,
): AccesMessagerie {
  const lignes = texte.split("\n").map((ligne) => ligne.replace(/\r$/, ""));
  const [identifiant = "", motDePasse = ""] = lignes;
  if (lignes.slice(2).some((ligne) => ligne !== ""))
    throw new Error(
      "L'entrée doit porter deux lignes : l'identifiant, puis le mot de passe.",
    );
  const acces = { identifiant, motDePasse, adresse };
  const refus = accesRefuse(acces);
  if (refus) throw new Error(refus);
  return acces;
}
