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
import { estAdresseNue } from "./messagerie-coffre";

/**
 * L'accès de chaque personne à son agenda CalDAV, dans le coffre du déploiement (#1051).
 *
 * Même forme que l'accès à la messagerie (`messagerie-coffre.ts`) : `kind = mcp_user_token`,
 * `provider = agenda` (la clé de l'entrée du catalogue, donc l'id de sa ligne de serveur),
 * `key_id` = l'identifiant de la personne, chiffré sous `KEY_ENCRYPTION_KEY`. Le retrait de
 * l'application (`removeServer`) révoque donc aussi ces accès.
 *
 * CE QUE L'ON Y RANGE. Un identifiant et un secret, envoyés en Basic au seul serveur de
 * `AGENDA_CALDAV_URL` :
 * - OX App Suite (La Suite de l'État) : l'adresse de la boîte et un mot de passe d'application de
 *   type `caldav` délivré par La Régie (dimail) ;
 * - Calendars (Suite territoriale) : l'adresse et le jeton d'un « channel » de portée `user`
 *   (`<channel_id><token>`), avec les portées `calendars:read`, `events:read`, `events:write`.
 *
 * Et l'adresse de la personne, qui sert d'organisateur d'une invitation quand le serveur ne la
 * donne pas (`calendar-user-address-set`). Jamais choisie par le modèle.
 *
 * JAMAIS MONTRÉ AU MODÈLE, ni écrit au registre, ni dans un refus. Lu ici par le seul transport
 * `caldav.ts`, pour la personne de la session (`connection.actorId`).
 *
 * POSÉ PAR L'EXPLOITANT, par `scripts/agenda-acces.ts`, sur l'entrée standard.
 */

export const COFFRE_AGENDA = Object.freeze({
  kind: "mcp_user_token" as const,
  provider: "agenda",
});

export type AccesAgenda = {
  identifiant: string;
  motDePasse: string;
  /** L'adresse de la personne : l'organisateur d'une invitation, à défaut de celle du serveur. */
  adresse: string;
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on refuse.
const IMPRIMABLE = /^[^\u0000-\u001f\u007f]+$/;

/** Pourquoi cet accès ne peut pas servir, ou null. Ne recopie jamais une valeur. */
export function accesAgendaRefuse(acces: unknown): string | null {
  if (!acces || typeof acces !== "object" || Array.isArray(acces))
    return "L'accès n'est pas lisible.";
  const { identifiant, motDePasse, adresse } = acces as Record<string, unknown>;
  if (
    typeof identifiant !== "string" ||
    identifiant.length > 320 ||
    !IMPRIMABLE.test(identifiant) ||
    identifiant.includes(":")
  )
    return "L'identifiant doit être une ligne de texte de 320 caractères au plus, sans deux-points.";
  if (
    typeof motDePasse !== "string" ||
    motDePasse.length > 1024 ||
    !IMPRIMABLE.test(motDePasse)
  )
    return "Le secret doit être une ligne de texte de 1 024 caractères au plus.";
  if (typeof adresse !== "string" || !estAdresseNue(adresse))
    return "L'adresse de la personne doit être une adresse nue, comme agent@ministere.example.";
  return null;
}

export type LecteurAccesAgenda = (
  personne: string,
) => Promise<AccesAgenda | null>;

let lecteur: LecteurAccesAgenda | null = null;

/** Branché au démarrage par `index.ts` ; `null` le retire (les tests). */
export function installerCoffreAgenda(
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
      ...COFFRE_AGENDA,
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
    return accesAgendaRefuse(lu) === null ? (lu as AccesAgenda) : null;
  };
}

/** Pour les tests : un lecteur posé directement. */
export function installerLecteurAgenda(nouveau: LecteurAccesAgenda | null) {
  lecteur = nouveau;
}

/** L'accès de cette personne, `null` sans accès, `"coffre-absent"` sans coffre branché. */
export async function accesAgendaDe(
  personne: string,
): Promise<AccesAgenda | null | "coffre-absent"> {
  if (!lecteur) return "coffre-absent";
  return lecteur(personne);
}

type ServiceCoffre = {
  encryptionKey: string;
  store: CredentialStore;
  auditStore: AuditStore;
};

/** Pose (ou remplace) l'accès d'une personne. Le registre ne garde jamais la valeur. */
export async function poserAccesAgenda(
  service: ServiceCoffre,
  personne: string,
  acces: AccesAgenda,
  par?: string,
): Promise<{ id: string }> {
  if (!personne) throw new Error("L'accès doit nommer une personne.");
  const refus = accesAgendaRefuse(acces);
  if (refus) throw new Error(refus);
  const pose = await createCredential(service, {
    ...COFFRE_AGENDA,
    keyId: personne,
    metadata: { server: COFFRE_AGENDA.provider },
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
export async function retirerAccesAgenda(
  service: ServiceCoffre,
  personne: string,
  par?: string,
): Promise<boolean> {
  const ligne = await service.store.findLiveByKey({
    ...COFFRE_AGENDA,
    keyId: personne,
  });
  if (!ligne) return false;
  await revokeCredential(service, ligne.id, par);
  return true;
}

/** Pourquoi le script refuse de lire son entrée standard (un terminal), ou null. */
export function entreeAgendaRefusee(
  estUnTerminal: boolean | undefined,
): string | null {
  if (!estUnTerminal) return null;
  return [
    "L'entrée standard est un terminal : le secret s'y afficherait en clair. Rien n'a été lu.",
    "Passez l'identifiant et le secret par un tube, le secret lu sans écho :",
    `  read -r IDENTIFIANT && read -rs SECRET && printf '%s\\n%s\\n' "$IDENTIFIANT" "$SECRET" | bun scripts/agenda-acces.ts poser <adresse>`,
    "(guide des administrateurs, « Brancher l'agenda (CalDAV) »).",
  ].join("\n");
}

/** L'identifiant puis le secret, une ligne chacun. */
export function accesAgendaLuSurEntree(
  texte: string,
  adresse: string,
): AccesAgenda {
  const lignes = texte.split("\n").map((ligne) => ligne.replace(/\r$/, ""));
  const [identifiant = "", motDePasse = ""] = lignes;
  if (lignes.slice(2).some((ligne) => ligne !== ""))
    throw new Error(
      "L'entrée doit porter deux lignes : l'identifiant, puis le secret.",
    );
  const acces = { identifiant, motDePasse, adresse };
  const refus = accesAgendaRefuse(acces);
  if (refus) throw new Error(refus);
  return acces;
}
