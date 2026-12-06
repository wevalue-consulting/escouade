// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";

/**
 * Escouade (#324) : l'id_token d'un compte, chiffré en base comme ses jetons d'accès et de
 * rafraîchissement.
 *
 * Better Auth 1.7.1 garde l'id_token de la dernière connexion dans `accounts.id_token`, et c'est de
 * là que sa route `/sign-out` le reprend pour l'`id_token_hint` de la déconnexion ProConnect. Son
 * option `encryptOAuthTokens` ne chiffre que les deux autres jetons : l'id_token restait en clair.
 *
 * Même chiffrement qu'eux, par la même fonction (`setTokenUtil`, clé `BETTER_AUTH_SECRET`), posé
 * en deux endroits parce que Better Auth n'en offre pas un seul :
 * - à l'écriture, par les hooks de base de Better Auth sur les comptes (`create.before`,
 *   `update.before`). Ils passent par toutes les écritures, y compris la création d'une personne à
 *   sa première connexion, que Better Auth fait dans une transaction : une transaction court-circuite
 *   l'adaptateur enveloppé, pas les hooks ;
 * - à la lecture, par l'adaptateur (`decryptIdTokensOnRead`) : `/sign-out` lit les comptes et passe
 *   la colonne telle quelle à la déconnexion du fournisseur.
 *
 * Un id_token déjà en base en clair, écrit avant ce chiffrement, se lit tel quel ; il est chiffré à
 * la connexion suivante, qui le remplace.
 */

/** Le contexte de Better Auth, tel que ses fonctions de jetons le prennent. */
export type TokenContext = Parameters<typeof decryptOAuthToken>[1];

/**
 * Un id_token en clair. Un JWT compact (JWS ou JWE) a toujours des points ; ce que chiffre Better
 * Auth (de l'hexadécimal, ou `$ba$<version>$<hexadécimal>`) n'en a jamais.
 */
export function isPlainIdToken(value: unknown): value is string {
  return typeof value === "string" && value.includes(".");
}

/** Une écriture de compte, l'id_token chiffré s'il arrive en clair ; `undefined` s'il n'y a rien à faire. */
export async function sealIdToken<T extends { idToken?: unknown }>(
  data: T,
  context: () => Promise<TokenContext>,
): Promise<T | undefined> {
  if (!isPlainIdToken(data.idToken)) return undefined;
  return {
    ...data,
    idToken: await setTokenUtil(data.idToken, await context()),
  };
}

type Rowish = Record<string, unknown>;

async function openIdToken<T>(
  row: T,
  context: () => Promise<TokenContext>,
): Promise<T> {
  if (!row || typeof row !== "object") return row;
  const value = (row as Rowish).idToken;
  if (typeof value !== "string" || !value || isPlainIdToken(value)) return row;
  try {
    return {
      ...(row as Rowish),
      idToken: await decryptOAuthToken(value, await context()),
    } as T;
  } catch {
    /*
     * Un id_token que cette instance ne sait plus lire : `BETTER_AUTH_SECRET` a changé depuis qu'il
     * a été chiffré. Il est laissé de côté plutôt que rendu chiffré : la déconnexion part alors sans
     * `id_token_hint`. La ligne ne porte ni le jeton ni le compte.
     */
    console.error(
      JSON.stringify({
        type: "id-token-decrypt-failed",
        note: "A stored id_token cannot be read with this BETTER_AUTH_SECRET. Provider logout goes without id_token_hint until the next sign-in replaces it.",
      }),
    );
    return { ...(row as Rowish), idToken: null } as T;
  }
}

type AdapterMethod = (data: never) => Promise<unknown>;
type AdapterLike = { findOne: AdapterMethod; findMany: AdapterMethod };
type ReadMethods = Record<
  "findOne" | "findMany",
  (data: Rowish) => Promise<unknown>
>;

/** Escouade (#357) : la transaction de l'adaptateur, telle que `runWithTransaction` l'appelle. */
type Transaction = (
  callback: (transactionAdapter: AdapterLike) => Promise<unknown>,
) => Promise<unknown>;

const ACCOUNT_MODEL = "account";

/**
 * L'adaptateur de Better Auth, l'id_token des comptes rendu en clair à la lecture.
 *
 * Seules les lectures de la table des comptes changent ; tout le reste de l'adaptateur passe tel
 * quel (comme `encryptSsoConfig`).
 *
 * Escouade (#357) : sauf `transaction`, qui passe à son rappel un adaptateur enveloppé de la même
 * façon. `runWithTransaction` range cet adaptateur comme adaptateur courant, et ce qui lit les
 * comptes par lui (`getCurrentAdapter`) lisait l'id_token chiffré. Placé autour de
 * `encryptSsoConfig`, il reçoit l'adaptateur que celui-ci a déjà enveloppé : la transaction a les
 * deux.
 */
export function decryptIdTokensOnRead<Options, Adapter extends AdapterLike>(
  createAdapter: (options: Options) => Adapter,
  context: () => Promise<TokenContext>,
): (options: Options) => Adapter {
  return (options) => wrapReads(createAdapter(options), context);
}

function wrapReads<T extends AdapterLike>(
  adapter: T,
  context: () => Promise<TokenContext>,
): T {
  const inner = adapter as unknown as ReadMethods;
  const wrapped: ReadMethods & { transaction?: Transaction } = {
    findOne: async (data) => {
      const row = await inner.findOne(data);
      return data.model === ACCOUNT_MODEL ? openIdToken(row, context) : row;
    },
    findMany: async (data) => {
      const rows = await inner.findMany(data);
      if (data.model !== ACCOUNT_MODEL || !Array.isArray(rows)) return rows;
      return Promise.all(rows.map((row) => openIdToken(row, context)));
    },
  };
  const transaction = (adapter as { transaction?: Transaction }).transaction;
  if (typeof transaction === "function") {
    wrapped.transaction = (callback) =>
      transaction.call(adapter, (transactionAdapter) =>
        callback(wrapReads(transactionAdapter, context)),
      );
  }
  return { ...adapter, ...wrapped } as unknown as T;
}
