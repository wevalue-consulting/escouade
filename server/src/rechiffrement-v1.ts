// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#390) : rechiffrer en version 2, liée à sa place, chaque valeur encore en version 1.
 *
 * C'est l'étape 3 du retrait de la lecture de la version 1 (guide du RSSI, « Les valeurs chiffrées
 * et leur place »). Depuis #363, le serveur écrit la version 2, et une valeur de version 1 passe en
 * version 2 à sa prochaine écriture ; celles qu'on ne réécrit jamais (une clé de modèle posée une
 * fois, un secret qu'on ne change pas) restaient à l'ancien format. SQL ne peut pas les reprendre,
 * il faut la clé : c'est ce module, lancé par l'exploitant (`server/scripts/rechiffrer-v1.ts`).
 *
 * Les règles :
 * - **Seule la version 1 est lue et réécrite.** Une valeur de version 2, absente ou qui n'est pas une
 *   enveloppe est comptée, jamais déchiffrée ni écrite. Une seconde passe ne change donc rien.
 * - **Chaque valeur est relue à sa place, comme le serveur la lit**, puis chiffrée pour cette place :
 *   les fonctions de place sont celles du serveur (`credentialPlace`, `ssoConfigPlace`,
 *   `savedLoginPlace`, `organizationSessionPlace`). Une configuration SSO passe par la lecture de
 *   l'adaptateur (`resealSsoConfigVersion1`), avec sa garde de forme.
 * - **Chaque valeur s'écrit seule, si la colonne la garde encore** : une seule instruction, qui ne
 *   touche la ligne que si la valeur lue y est toujours. Une valeur que le serveur a réécrite entre
 *   la lecture et l'écriture reste la sienne (`changees`). Le serveur peut donc tourner pendant le
 *   passage, et deux passages en même temps ne réécrivent pas deux fois la même valeur.
 * - **Une valeur qui ne se lit pas est laissée telle quelle**, comptée et signalée par sa place
 *   (table, champ, ligne), avec un code, jamais par son contenu ; le passage continue. De même pour
 *   une écriture que la base refuse : signalée par le code SQLSTATE seul, car le message du pilote
 *   peut citer une valeur liée à l'instruction.
 * - **Les lignes révoquées du coffre sont rechiffrées aussi**, et comptées à part. C'est le choix qui
 *   ne supprime rien ; les vider reste à décider (#390, point 2).
 * - **Rien de déchiffré ne sort d'ici**, ni la clé : le bilan ne porte que des comptes, des places et
 *   des codes.
 */
import { and, asc, eq, gt } from "drizzle-orm";
import {
  type EncryptedField,
  resealSsoConfigVersion1,
} from "./auth/encrypt-sso-config";
import {
  credentialPlace,
  decryptSecret,
  type EnvelopePlace,
  encryptSecret,
  envelopeVersion,
} from "./credentials";
import type { Database } from "./db/client";
import {
  credentials,
  recorderConnectCodes,
  recorderConnections,
  savedLogins,
  ssoProviders,
} from "./db/schema";
import { savedLoginPlace } from "./passwords/service";
import { organizationSessionPlace } from "./recorder/wiring";

/** Chaque table et champ dont le bilan dit les comptes, dans l'ordre où il les dit. */
export const PLACES_DU_RECHIFFREMENT = [
  "credentials.encrypted_value",
  "credentials.encrypted_value (lignes révoquées)",
  "sso_providers.oidc_config",
  "sso_providers.saml_config",
  "saved_logins.encrypted_password",
  "recorder_connect_codes.organization_session",
  "recorder_connections.organization_session",
] as const;

export type PlaceDuRechiffrement = (typeof PLACES_DU_RECHIFFREMENT)[number];

/** Les comptes d'une table et d'un champ. Une valeur absente (`null`, vide) n'est pas comptée. */
export type Compte = {
  /** Lues en version 1 et réécrites en version 2 ; à l'essai, celles qui le seraient. */
  reecrites: number;
  /** Déjà en version 2 : ni lues ni écrites. */
  version2: number;
  /** Ni version 1 ni version 2 (une configuration SSO en clair, par exemple) : laissées. */
  autres: number;
  /** En version 1, mais elles ne se lisent pas à leur place : laissées en version 1, signalées. */
  illisibles: number;
  /** En version 1 et lues, mais la base a refusé l'écriture : laissées en version 1, signalées. */
  echecs: number;
  /** Changées entre la lecture et l'écriture, par le serveur ou un autre passage : laissées. */
  changees: number;
};

/** Une valeur laissée en version 1 : sa place et un code, jamais son contenu. */
export type Signalement = {
  place: PlaceDuRechiffrement;
  /** La ligne, par sa clé : `id=…`, `provider_id=…` ou `code_hash=…`. */
  ligne: string;
  raison: string;
};

export type Bilan = {
  essai: boolean;
  comptes: Record<PlaceDuRechiffrement, Compte>;
  signalements: Signalement[];
};

/** La taille d'un paquet de lignes lues à la fois. */
export const TAILLE_PAQUET = 200;

/** Une valeur rechiffrée pour sa place, ou le code qui dit pourquoi elle ne l'est pas. */
type Rechiffrage = { nouvelle: string } | { raison: string };

type ValeurLue = {
  place: PlaceDuRechiffrement;
  ligne: string;
  valeur: string | null;
  /** Appelée pour une valeur de version 1 seulement. */
  rechiffrer: (cle: string, valeur: string) => Promise<Rechiffrage>;
  /** Écrit la nouvelle valeur si la colonne garde l'ancienne ; dit si elle l'a écrite. */
  ecrire: (ancienne: string, nouvelle: string) => Promise<boolean>;
};

/** Une table : ses lignes par paquets, dans l'ordre de leur clé, et les valeurs de chacune. */
type Source = {
  table: string;
  paquet: (
    apres: string | null,
    taille: number,
  ) => Promise<{ cle: string; valeurs: ValeurLue[] }[]>;
};

/**
 * Une enveloppe de version 1 du coffre, d'un mot de passe ou d'une session : relue, puis chiffrée
 * pour sa place. La version 1 se lit sans place (`decryptSecret`), d'où qu'elle vienne.
 */
async function rechiffrerEnveloppe(
  cle: string,
  valeur: string,
  place: EnvelopePlace,
): Promise<Rechiffrage> {
  let clair: string;
  try {
    clair = await decryptSecret(cle, valeur, place);
  } catch {
    return { raison: "decrypt-failed" };
  }
  return { nouvelle: await encryptSecret(cle, clair, place) };
}

/** Une configuration SSO, par la lecture de l'adaptateur (`resealSsoConfigVersion1`). */
async function rechiffrerConfiguration(
  cle: string,
  valeur: string,
  field: EncryptedField,
  providerId: string,
): Promise<Rechiffrage> {
  const resultat = await resealSsoConfigVersion1(
    cle,
    field,
    valeur,
    providerId,
  );
  if (resultat.kind === "resealed") return { nouvelle: resultat.value };
  return {
    raison: resultat.kind === "unreadable" ? resultat.reason : "not-version-1",
  };
}

function sourceDuCoffre(database: Database): Source {
  return {
    table: "credentials",
    paquet: async (apres, taille) => {
      const lignes = await database
        .select({
          id: credentials.id,
          valeur: credentials.encryptedValue,
          revoquee: credentials.revokedAt,
        })
        .from(credentials)
        .where(apres === null ? undefined : gt(credentials.id, apres))
        .orderBy(asc(credentials.id))
        .limit(taille);
      return lignes.map((ligne) => ({
        cle: ligne.id,
        valeurs: [
          {
            place: ligne.revoquee
              ? "credentials.encrypted_value (lignes révoquées)"
              : "credentials.encrypted_value",
            ligne: `id=${ligne.id}`,
            valeur: ligne.valeur,
            rechiffrer: (cle, valeur) =>
              rechiffrerEnveloppe(cle, valeur, credentialPlace(ligne.id)),
            ecrire: async (ancienne, nouvelle) =>
              (
                await database
                  .update(credentials)
                  .set({ encryptedValue: nouvelle })
                  .where(
                    and(
                      eq(credentials.id, ligne.id),
                      eq(credentials.encryptedValue, ancienne),
                    ),
                  )
                  .returning({ id: credentials.id })
              ).length === 1,
          },
        ],
      }));
    },
  };
}

const COLONNES_SSO = {
  oidcConfig: {
    place: "sso_providers.oidc_config",
    colonne: ssoProviders.oidcConfig,
  },
  samlConfig: {
    place: "sso_providers.saml_config",
    colonne: ssoProviders.samlConfig,
  },
} as const;

function sourceDesFournisseurs(database: Database): Source {
  return {
    table: "sso_providers",
    paquet: async (apres, taille) => {
      const lignes = await database
        .select({
          id: ssoProviders.id,
          providerId: ssoProviders.providerId,
          oidcConfig: ssoProviders.oidcConfig,
          samlConfig: ssoProviders.samlConfig,
        })
        .from(ssoProviders)
        .where(apres === null ? undefined : gt(ssoProviders.id, apres))
        .orderBy(asc(ssoProviders.id))
        .limit(taille);
      return lignes.map((ligne) => ({
        cle: ligne.id,
        valeurs: (["oidcConfig", "samlConfig"] as const).map((field) => ({
          place: COLONNES_SSO[field].place,
          ligne: `provider_id=${ligne.providerId}`,
          valeur: ligne[field],
          rechiffrer: (cle, valeur) =>
            rechiffrerConfiguration(cle, valeur, field, ligne.providerId),
          ecrire: async (ancienne, nouvelle) =>
            (
              await database
                .update(ssoProviders)
                .set({ [field]: nouvelle })
                .where(
                  and(
                    eq(ssoProviders.id, ligne.id),
                    eq(COLONNES_SSO[field].colonne, ancienne),
                  ),
                )
                .returning({ id: ssoProviders.id })
            ).length === 1,
        })),
      }));
    },
  };
}

function sourceDesMotsDePasse(database: Database): Source {
  return {
    table: "saved_logins",
    paquet: async (apres, taille) => {
      const lignes = await database
        .select({
          id: savedLogins.id,
          ownerUserId: savedLogins.ownerUserId,
          origin: savedLogins.origin,
          username: savedLogins.username,
          valeur: savedLogins.encryptedPassword,
        })
        .from(savedLogins)
        .where(apres === null ? undefined : gt(savedLogins.id, apres))
        .orderBy(asc(savedLogins.id))
        .limit(taille);
      return lignes.map((ligne) => ({
        cle: ligne.id,
        valeurs: [
          {
            place: "saved_logins.encrypted_password",
            ligne: `id=${ligne.id}`,
            valeur: ligne.valeur,
            rechiffrer: (cle, valeur) =>
              rechiffrerEnveloppe(
                cle,
                valeur,
                savedLoginPlace(
                  ligne.ownerUserId,
                  ligne.origin,
                  ligne.username,
                ),
              ),
            ecrire: async (ancienne, nouvelle) =>
              (
                await database
                  .update(savedLogins)
                  .set({ encryptedPassword: nouvelle })
                  .where(
                    and(
                      eq(savedLogins.id, ligne.id),
                      eq(savedLogins.encryptedPassword, ancienne),
                    ),
                  )
                  .returning({ id: savedLogins.id })
              ).length === 1,
          },
        ],
      }));
    },
  };
}

function sourceDesCodesDuRecorder(database: Database): Source {
  return {
    table: "recorder_connect_codes",
    paquet: async (apres, taille) => {
      const lignes = await database
        .select({
          codeHash: recorderConnectCodes.codeHash,
          userId: recorderConnectCodes.userId,
          valeur: recorderConnectCodes.organizationSession,
        })
        .from(recorderConnectCodes)
        .where(
          apres === null ? undefined : gt(recorderConnectCodes.codeHash, apres),
        )
        .orderBy(asc(recorderConnectCodes.codeHash))
        .limit(taille);
      return lignes.map((ligne) => ({
        cle: ligne.codeHash,
        valeurs: [
          {
            place: "recorder_connect_codes.organization_session",
            ligne: `code_hash=${ligne.codeHash}`,
            valeur: ligne.valeur,
            rechiffrer: (cle, valeur) =>
              rechiffrerEnveloppe(
                cle,
                valeur,
                organizationSessionPlace(ligne.userId),
              ),
            ecrire: async (ancienne, nouvelle) =>
              (
                await database
                  .update(recorderConnectCodes)
                  .set({ organizationSession: nouvelle })
                  .where(
                    and(
                      eq(recorderConnectCodes.codeHash, ligne.codeHash),
                      eq(recorderConnectCodes.organizationSession, ancienne),
                    ),
                  )
                  .returning({ codeHash: recorderConnectCodes.codeHash })
              ).length === 1,
          },
        ],
      }));
    },
  };
}

function sourceDesConnexionsDuRecorder(database: Database): Source {
  return {
    table: "recorder_connections",
    paquet: async (apres, taille) => {
      const lignes = await database
        .select({
          id: recorderConnections.id,
          userId: recorderConnections.userId,
          valeur: recorderConnections.organizationSession,
        })
        .from(recorderConnections)
        .where(apres === null ? undefined : gt(recorderConnections.id, apres))
        .orderBy(asc(recorderConnections.id))
        .limit(taille);
      return lignes.map((ligne) => ({
        cle: ligne.id,
        valeurs: [
          {
            place: "recorder_connections.organization_session",
            ligne: `id=${ligne.id}`,
            valeur: ligne.valeur,
            rechiffrer: (cle, valeur) =>
              rechiffrerEnveloppe(
                cle,
                valeur,
                organizationSessionPlace(ligne.userId),
              ),
            ecrire: async (ancienne, nouvelle) =>
              (
                await database
                  .update(recorderConnections)
                  .set({ organizationSession: nouvelle })
                  .where(
                    and(
                      eq(recorderConnections.id, ligne.id),
                      eq(recorderConnections.organizationSession, ancienne),
                    ),
                  )
                  .returning({ id: recorderConnections.id })
              ).length === 1,
          },
        ],
      }));
    },
  };
}

/**
 * Chaque table qui garde des valeurs chiffrées par `KEY_ENCRYPTION_KEY`. Les valeurs scellées qui
 * voyagent dans une adresse n'ont pas de ligne : rien à reprendre.
 */
export function sourcesDuRechiffrement(database: Database): Source[] {
  return [
    sourceDuCoffre(database),
    sourceDesFournisseurs(database),
    sourceDesMotsDePasse(database),
    sourceDesCodesDuRecorder(database),
    sourceDesConnexionsDuRecorder(database),
  ];
}

/**
 * La lecture d'une table a échoué : le passage s'arrête. Ce qui a été réécrit avant l'est, et un
 * nouveau passage reprend le reste. Le message nomme la table et le code de la base, rien d'autre.
 */
export class LectureRefuseeError extends Error {
  constructor(table: string, code: string) {
    super(
      `La lecture de ${table} a échoué (${code}). Ce qui a été réécrit avant l'est ; relancer le script reprend le reste.`,
    );
    this.name = "LectureRefuseeError";
  }
}

/**
 * Ce qu'on peut dire d'une erreur de la base sans rien citer : le code SQLSTATE (`errno` du pilote),
 * ou à défaut le code du pilote, s'il a la forme d'un code. Jamais le message : celui de drizzle
 * porte l'instruction et ses valeurs, et celui de Postgres peut citer une valeur
 * (`invalid input syntax for type uuid: "…"`).
 */
export function codeDeLaBase(error: unknown): string {
  for (const porteur of [(error as { cause?: unknown } | null)?.cause, error]) {
    if (!porteur || typeof porteur !== "object") continue;
    for (const champ of ["errno", "code"] as const) {
      const code = (porteur as Record<string, unknown>)[champ];
      if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) {
        return code;
      }
    }
  }
  return "sans code";
}

function bilanVide(essai: boolean): Bilan {
  return {
    essai,
    comptes: Object.fromEntries(
      PLACES_DU_RECHIFFREMENT.map((place) => [
        place,
        {
          reecrites: 0,
          version2: 0,
          autres: 0,
          illisibles: 0,
          echecs: 0,
          changees: 0,
        },
      ]),
    ) as Record<PlaceDuRechiffrement, Compte>,
    signalements: [],
  };
}

async function traiter(
  bilan: Bilan,
  cle: string,
  lue: ValeurLue,
): Promise<void> {
  if (lue.valeur === null || lue.valeur === "") return;
  const compte = bilan.comptes[lue.place];
  const version = envelopeVersion(lue.valeur);
  if (version === 2) {
    compte.version2 += 1;
    return;
  }
  if (version !== 1) {
    compte.autres += 1;
    return;
  }
  const rechiffrage = await lue.rechiffrer(cle, lue.valeur);
  if ("raison" in rechiffrage) {
    compte.illisibles += 1;
    bilan.signalements.push({
      place: lue.place,
      ligne: lue.ligne,
      raison: rechiffrage.raison,
    });
    return;
  }
  if (bilan.essai) {
    compte.reecrites += 1;
    return;
  }
  let ecrite: boolean;
  try {
    ecrite = await lue.ecrire(lue.valeur, rechiffrage.nouvelle);
  } catch (error) {
    compte.echecs += 1;
    bilan.signalements.push({
      place: lue.place,
      ligne: lue.ligne,
      raison: `write-failed ${codeDeLaBase(error)}`,
    });
    return;
  }
  if (ecrite) compte.reecrites += 1;
  else compte.changees += 1;
}

/**
 * Le passage entier : chaque table, par paquets de `taillePaquet` lignes dans l'ordre de leur clé.
 * À l'essai (`essai`), rien n'est écrit : chaque valeur de version 1 est relue et rechiffrée en
 * mémoire, et comptée comme elle le serait.
 */
export async function rechiffrerLaVersion1(
  database: Database,
  cle: string,
  options: { essai?: boolean; taillePaquet?: number } = {},
): Promise<Bilan> {
  const bilan = bilanVide(options.essai === true);
  const taille = options.taillePaquet ?? TAILLE_PAQUET;
  for (const source of sourcesDuRechiffrement(database)) {
    let apres: string | null = null;
    for (;;) {
      let paquet: Awaited<ReturnType<Source["paquet"]>>;
      try {
        paquet = await source.paquet(apres, taille);
      } catch (error) {
        throw new LectureRefuseeError(source.table, codeDeLaBase(error));
      }
      for (const ligne of paquet) {
        for (const lue of ligne.valeurs) await traiter(bilan, cle, lue);
      }
      const derniere = paquet.at(-1);
      if (paquet.length < taille || !derniere) break;
      apres = derniere.cle;
    }
  }
  return bilan;
}

/** Si quelque chose reste en version 1 parce qu'il n'a pas pu être lu ou écrit. */
export function bilanEnErreur(bilan: Bilan): boolean {
  return bilan.signalements.length > 0;
}

function nombre(n: number, singulier: string, pluriel: string): string {
  return `${n} ${n > 1 ? pluriel : singulier}`;
}

/**
 * Le bilan tel que le script l'affiche : une ligne par table et champ, puis chaque valeur laissée,
 * par sa place et son code. Rien d'autre : ni valeur, ni enveloppe, ni clé.
 */
export function lignesDuBilan(bilan: Bilan): string[] {
  const reecrites = bilan.essai
    ? (n: number) => nombre(n, "à réécrire", "à réécrire")
    : (n: number) => nombre(n, "réécrite", "réécrites");
  const lignes = [
    bilan.essai
      ? "Rechiffrement des valeurs de version 1 (#390), à l'essai : rien n'est écrit."
      : "Rechiffrement des valeurs de version 1 (#390).",
  ];
  const total = { reecrites: 0, illisibles: 0, echecs: 0, changees: 0 };
  for (const place of PLACES_DU_RECHIFFREMENT) {
    const compte = bilan.comptes[place];
    const parties = [
      `${reecrites(compte.reecrites)} en version 2`,
      `${compte.version2} déjà en version 2`,
    ];
    if (compte.autres)
      parties.push(
        nombre(
          compte.autres,
          "autre, pas une enveloppe",
          "autres, pas des enveloppes",
        ),
      );
    if (compte.illisibles)
      parties.push(nombre(compte.illisibles, "illisible", "illisibles"));
    if (compte.echecs)
      parties.push(
        nombre(compte.echecs, "échec d'écriture", "échecs d'écriture"),
      );
    if (compte.changees)
      parties.push(
        nombre(compte.changees, "changée entre-temps", "changées entre-temps"),
      );
    lignes.push(`${place} : ${parties.join(", ")}`);
    total.reecrites += compte.reecrites;
    total.illisibles += compte.illisibles;
    total.echecs += compte.echecs;
    total.changees += compte.changees;
  }
  for (const signalement of bilan.signalements) {
    lignes.push(
      `Laissée en version 1 : ${signalement.place}, ${signalement.ligne} (${signalement.raison}).`,
    );
  }
  lignes.push(
    `Total : ${reecrites(total.reecrites)}, ${nombre(total.illisibles, "illisible", "illisibles")}, ${nombre(total.echecs, "échec d'écriture", "échecs d'écriture")}, ${nombre(total.changees, "changée entre-temps", "changées entre-temps")}.`,
  );
  if (total.changees)
    lignes.push(
      "Une valeur changée entre-temps a été réécrite par le serveur : un nouveau passage la reprend si elle est encore en version 1.",
    );
  if (bilan.signalements.length)
    lignes.push(
      "Les codes sont expliqués dans le guide du RSSI, « Les valeurs chiffrées et leur place ».",
    );
  return lignes;
}

/**
 * Pourquoi une clé ne peut pas servir, ou `null`. Comme le serveur (`config.ts`) : 32 octets en
 * base64, écrits tels que base64 les écrit. Le message ne cite jamais la valeur.
 */
export function refusDeLaCle(cle: string): string | null {
  const decodee = Buffer.from(cle, "base64");
  return decodee.byteLength === 32 && decodee.toString("base64") === cle
    ? null
    : "KEY_ENCRYPTION_KEY doit être la clé du serveur : 32 octets en base64.";
}
