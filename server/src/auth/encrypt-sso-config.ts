/**
 * The client secret a company's identity provider gave us, encrypted at rest.
 *
 * `sso_providers.oidc_config` is a JSON blob Better Auth's SSO plugin writes, and inside it is the
 * OAuth client secret for that company's directory. `saml_config` is the same shape and holds the
 * signing material. The plugin stores both as plaintext text columns, which is out of step with the
 * rest of this deployment: every other secret it keeps goes through `KEY_ENCRYPTION_KEY`, and a
 * database backup, a read replica, or anybody with SELECT on one table should not be one query away
 * from a customer's directory.
 *
 * The plugin gives no hook for this, so the seam is the adapter. Better Auth reads and writes every
 * row through one, so wrapping it is the only place that catches all of them: the register route, the
 * sign-in path that reads the config back, and any listing.
 *
 * Only two fields on one model. Everything else passes through untouched, because a wrapper that
 * tried to be general would be a second, worse copy of the adapter.
 *
 * Reading tolerates plaintext. A deployment that registered a provider before this existed has
 * plaintext in the column, and refusing to read it would lock that company out of their own sign-in
 * at the moment they upgraded. The value is re-encrypted the next time it is written.
 *
 * Escouade (#345) : les transactions de Better Auth passaient à côté de l'enveloppe.
 * `runWithTransaction` donne à son rappel l'adaptateur que rend `adapter.transaction` : l'adaptateur
 * interne tel quel sans SCIM (`createAsIsTransaction`), un adaptateur neuf sur la transaction
 * Postgres avec SCIM. Le plugin SSO y lit et écrit `sso_providers` : `/sso/update-provider`,
 * `/sso/delete-provider` et le retour d'une connexion, qui verrouille la ligne avant de lier le
 * compte. Il y lisait donc l'enveloppe chiffrée comme si c'était la configuration : la connexion
 * par un fournisseur enregistré échouait (`SSO_PROVIDER_CHANGED`), et `/sso/update-provider`
 * écrivait sa mise à jour en clair par-dessus l'enveloppe, avant de répondre 500. L'adaptateur de
 * chaque transaction est maintenant enveloppé comme les autres.
 *
 * Une ligne ainsi écrite peut déjà être en base. Elle se lit comme la mise à jour qu'elle portait
 * (l'ancienne configuration, déchiffrée, sous ce que la mise à jour a écrit, secret client
 * compris), et toute écriture suivante de la ligne la rechiffre, comme une configuration restée en
 * clair : le verrou que pose chaque connexion suffit. Sans migration. Une enveloppe écrasée qui n'a
 * pas cette forme est illisible (voir `openValue`).
 *
 * Escouade (#357) : chaque configuration a sa place, la ligne de son fournisseur (`providerId`) et
 * sa colonne (`ssoConfigPlace`). Une enveloppe de version 2 recopiée dans la ligne d'un autre
 * fournisseur, dans l'autre colonne, ou venue d'une autre table du même `KEY_ENCRYPTION_KEY` (un
 * jeton du coffre, par exemple) ne se déchiffre plus : la configuration est illisible, et rien de
 * déchiffré n'arrive au plugin ni à son journal. Une enveloppe de version 1, sans place, se lit,
 * si ce qu'elle contient a la forme d'une configuration. Depuis #363, la version 2 s'écrit
 * (`ENVELOPE_WRITE_VERSION`) : une configuration de version 1 est rechiffrée pour sa place à la
 * prochaine écriture de la ligne, le verrou de la connexion suivante ou `/sso/update-provider`.
 */
import {
  decryptSecret,
  ENVELOPE_WRITE_VERSION,
  type EnvelopePlace,
  encryptSecret,
} from "../credentials";

/** The model and fields this touches. Named once so nothing drifts. */
const SSO_MODEL = "ssoProvider";
const ENCRYPTED_FIELDS = ["oidcConfig", "samlConfig"] as const;
export type EncryptedField = (typeof ENCRYPTED_FIELDS)[number];

/** Escouade (#357) : la colonne de chaque champ, telle que la base la nomme. */
const COLUMNS: Record<EncryptedField, string> = {
  oidcConfig: "oidc_config",
  samlConfig: "saml_config",
};

/**
 * Escouade (#357) : la place d'une configuration, le fournisseur et la colonne.
 *
 * `providerId` plutôt que `id` : c'est lui que le plugin nomme dans toutes ses écritures, il est
 * unique, et aucune route ne le change. L'`id` n'est pas toujours dans ce qu'écrit le plugin.
 */
export function ssoConfigPlace(
  field: EncryptedField,
  providerId: string,
): EnvelopePlace {
  return { table: "sso_providers", field: COLUMNS[field], row: [providerId] };
}

/**
 * The narrow slice of the adapter this wraps.
 *
 * Typed structurally rather than imported: Better Auth's `DBAdapter` is generic over the whole
 * options object, and naming it here would tie this file to a type that changes shape between minor
 * versions for reasons that have nothing to do with two string fields.
 */
type Rowish = Record<string, unknown>;

type AdapterMethod = (data: never) => Promise<unknown>;

type AdapterLike = {
  create: AdapterMethod;
  update: AdapterMethod;
  updateMany?: AdapterMethod;
  findOne: AdapterMethod;
  findMany: AdapterMethod;
};

/** The four methods, seen as this file needs to see them rather than as Better Auth declares them. */
type RowishAdapter = Record<
  "create" | "update" | "updateMany" | "findOne" | "findMany",
  ((data: Rowish) => Promise<unknown>) | undefined
>;

/** Escouade (#345) : la transaction de l'adaptateur, telle que `runWithTransaction` l'appelle. */
type Transaction = (
  callback: (transactionAdapter: AdapterLike) => Promise<unknown>,
) => Promise<unknown>;

/**
 * Escouade (#345) : ce que garde la colonne, reconnu à sa forme entière plutôt qu'à son début.
 * - `sealed` : une enveloppe de `encryptSecret`, ses trois clés et rien d'autre.
 * - `overwritten` : une enveloppe sur laquelle l'ancien `/sso/update-provider` a écrit sa mise à
 *   jour en clair. Il prenait l'enveloppe lue dans sa transaction pour la configuration, y
 *   fusionnait la mise à jour et écrivait le tout sans le chiffrer : la chaîne commence encore par
 *   `{"version":1`, et l'ancien test par le début la déchiffrait en l'ancienne configuration, en
 *   laissant le nouveau secret en clair à côté.
 * - `plain` : une configuration en clair, écrite avant ce chiffrement ou par un chemin qui le
 *   contournait.
 */
type Stored =
  | { kind: "sealed"; envelope: string; version: 1 | 2 }
  | { kind: "overwritten"; envelope: string; written: Rowish }
  | { kind: "overwritten-bound" }
  | { kind: "plain" };

/**
 * Escouade (#357) : une enveloppe liée à sa place (version 2) n'a jamais été écrasée par l'ancien
 * chemin, qui date d'avant elle. Des champs en clair à côté d'elle ne viennent pas de lui : la ligne
 * est illisible (`overwritten-bound`).
 */
function classify(value: string): Stored {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { kind: "plain" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "plain" };
  }
  const { version, iv, ciphertext, ...written } = parsed as Rowish;
  if (
    (version !== 1 && version !== 2) ||
    typeof iv !== "string" ||
    typeof ciphertext !== "string"
  ) {
    return { kind: "plain" };
  }
  const envelope = JSON.stringify({ version, iv, ciphertext });
  if (Object.keys(written).length === 0) {
    return { kind: "sealed", envelope, version };
  }
  return version === 2
    ? { kind: "overwritten-bound" }
    : { kind: "overwritten", envelope, written };
}

/**
 * Escouade (#357, #363) : une enveloppe déjà au format que ce code écrit (`ENVELOPE_WRITE_VERSION`,
 * la version 2 depuis #363) reste telle quelle, à l'écriture comme au verrou : un adaptateur
 * enveloppé deux fois ne chiffre pas une seconde fois celle que l'autre vient d'écrire. Une
 * enveloppe de version 1 n'est pas gardée : elle est rechiffrée pour sa place.
 */
function keptAsWritten(stored: Stored): boolean {
  return stored.kind === "sealed" && stored.version >= ENVELOPE_WRITE_VERSION;
}

/**
 * Escouade (#345) : pourquoi une valeur est laissée de côté. Un code, jamais le message d'une
 * erreur : celui de `JSON.parse` cite le texte déchiffré.
 */
export type Unreadable =
  | "decrypt-failed"
  | "not-a-config"
  | "no-place"
  | "overwritten-without-own-secret"
  | "overwritten-saml"
  | "overwritten-bound";

const UNREADABLE_NOTES: Record<Unreadable, string> = {
  "decrypt-failed":
    "The stored identity provider config cannot be read here: it was encrypted with another KEY_ENCRYPTION_KEY, or for another provider or column.",
  "no-place":
    "The row does not say which provider it belongs to, and a config is only read for its own provider.",
  "overwritten-bound":
    "Plaintext fields were written beside an envelope bound to its place, which nothing in this deployment writes.",
  "not-a-config":
    "The stored envelope does not hold an identity provider config.",
  "overwritten-without-own-secret":
    "Plaintext fields were written over the stored envelope without a client secret of their own, which the old update path never did. They are not trusted to send the decrypted secret anywhere.",
  "overwritten-saml":
    "Plaintext fields were written over a stored SAML envelope, which the old update path never did.",
};

/**
 * A row this deployment cannot read.
 *
 * The usual cause is a changed `KEY_ENCRYPTION_KEY`, and the honest answer is to leave the field out
 * rather than hand the plugin ciphertext it will try to parse as JSON. Sign-in through that provider
 * then fails with the plugin's own "not configured" error, which is true, and this line says why.
 *
 * Escouade (#345) : la ligne ne porte que le code, le champ, le fournisseur et le nom de l'erreur.
 */
function unreadable(
  field: string,
  providerId: unknown,
  reason: Unreadable,
  error?: unknown,
): null {
  console.error(
    JSON.stringify({
      type: "sso-config-decrypt-failed",
      field,
      ...(typeof providerId === "string" ? { providerId } : {}),
      reason,
      ...(error instanceof Error ? { errorName: error.name } : {}),
      note: `${UNREADABLE_NOTES[reason]} Sign-in through that provider will fail until it is removed and registered again.`,
    }),
  );
  return null;
}

/**
 * Escouade (#345) : la configuration en clair, sous quelque forme que la colonne la garde ; `null`
 * quand elle ne peut pas être lue sans risque.
 *
 * Une enveloppe écrasée ne se lit que si elle a la forme que l'ancien `/sso/update-provider`
 * écrivait : une configuration OIDC dont la partie en clair porte son propre secret client. Ce
 * chemin ne pouvait rien écrire sans lui (le plugin exige `clientSecret` hors `private_key_jwt`,
 * qu'Escouade ne configure pas), et il ne pouvait rien écrire en SAML (il levait sur l'enveloppe
 * avant d'écrire). Elle se lit alors comme la mise à jour voulue : l'ancienne configuration,
 * déchiffrée, sous les champs écrits en clair, son secret compris. Le secret déchiffré est donc
 * toujours remplacé : une enveloppe posée par une écriture directe en base, avec des adresses en
 * clair à côté, ne peut pas l'envoyer ailleurs (une enveloppe d'avant #357, la seule que l'ancien
 * chemin ait pu écraser, n'est liée ni à la ligne ni au champ). Toute autre enveloppe écrasée est
 * illisible.
 *
 * Deux champs restent tels que l'ancien chemin les a écrits : `pkce` (vrai s'il n'était pas dans la
 * mise à jour) et `issuer` (celui de la ligne, qui peut différer au caractère près de celui de la
 * découverte, une barre finale par exemple).
 */
async function openValue(
  key: string,
  field: EncryptedField,
  value: string,
  providerId: unknown,
): Promise<string | null> {
  const read = await readValue(key, field, value, providerId);
  return "clear" in read
    ? read.clear
    : unreadable(field, providerId, read.unreadable, read.error);
}

/**
 * Escouade (#390) : la lecture d'`openValue`, sans sa ligne de journal. Ce qui ne se lit pas rend
 * son code, et l'erreur seulement pour son nom.
 */
async function readValue(
  key: string,
  field: EncryptedField,
  value: string,
  providerId: unknown,
): Promise<{ clear: string } | { unreadable: Unreadable; error?: unknown }> {
  const stored = classify(value);
  if (stored.kind === "plain") return { clear: value };
  if (stored.kind === "overwritten-bound") {
    return { unreadable: "overwritten-bound" };
  }
  if (stored.kind === "overwritten") {
    if (field !== "oidcConfig") {
      return { unreadable: "overwritten-saml" };
    }
    const ownSecret = stored.written.clientSecret;
    if (typeof ownSecret !== "string" || !ownSecret) {
      return { unreadable: "overwritten-without-own-secret" };
    }
  }
  // Escouade (#357) : sans fournisseur, pas de place, et rien ne se déchiffre hors de sa place.
  if (typeof providerId !== "string" || !providerId) {
    return { unreadable: "no-place" };
  }
  let clear: string;
  try {
    clear = await decryptSecret(
      key,
      stored.envelope,
      ssoConfigPlace(field, providerId),
    );
  } catch (error) {
    return { unreadable: "decrypt-failed", error };
  }
  /*
   * Escouade (#357) : ce qui se déchiffre n'arrive au plugin que s'il a la forme d'une configuration
   * (un objet JSON, et pour OIDC un `clientId`). Une enveloppe de version 1 se lit sans place : celle
   * d'un jeton du coffre, recopiée ici, se déchiffre encore, et le plugin citerait son texte dans son
   * journal en échouant à le lire (`safeJsonParse`, « Failed to parse JSON »). Pour SAML, la garde
   * ne demande qu'un objet : un objet du coffre de version 1 la passe, et le plugin le refuse (400,
   * `idpMetadata.entityID` manquant) sans le citer (#363, guide du RSSI).
   */
  let config: unknown;
  try {
    config = JSON.parse(clear);
  } catch (error) {
    return { unreadable: "not-a-config", error };
  }
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    (field === "oidcConfig" && typeof (config as Rowish).clientId !== "string")
  ) {
    return { unreadable: "not-a-config" };
  }
  if (stored.kind === "sealed") return { clear };
  return {
    clear: JSON.stringify({ ...(config as Rowish), ...stored.written }),
  };
}

/** Escouade (#390) : ce que le rechiffrement fait d'une configuration SSO. */
export type SsoConfigResealing =
  | { kind: "not-version-1" }
  | { kind: "resealed"; value: string }
  | { kind: "unreadable"; reason: Unreadable };

/**
 * Escouade (#390) : une configuration encore en version 1, rechiffrée pour sa place
 * (`server/scripts/rechiffrer-v1.ts`).
 *
 * Elle se lit comme le serveur la lit (`readValue`, la lecture d'`openValue`) : une enveloppe de
 * version 1 scellée, ou écrasée par l'ancien `/sso/update-provider` sous la forme qu'il écrivait, et
 * ce qu'elle contient doit avoir la forme d'une configuration. Ce que le serveur ne lirait pas reste
 * tel quel, avec son code (`unreadable`) : rechiffré pour cette place, un jeton du coffre recopié ici
 * y serait lié pour de bon. Rien n'est écrit au journal, et rien de déchiffré n'est rendu hors de la
 * nouvelle enveloppe. Une valeur qui n'est pas de version 1 (déjà liée, en clair, absente) n'est pas
 * lue : `not-version-1`.
 */
export async function resealSsoConfigVersion1(
  key: string,
  field: EncryptedField,
  value: string,
  providerId: string,
): Promise<SsoConfigResealing> {
  const stored = classify(value);
  const version1 =
    stored.kind === "overwritten" ||
    (stored.kind === "sealed" && stored.version === 1);
  if (!version1) return { kind: "not-version-1" };
  const read = await readValue(key, field, value, providerId);
  if (!("clear" in read))
    return { kind: "unreadable", reason: read.unreadable };
  return {
    kind: "resealed",
    value: await encryptSecret(
      key,
      read.clear,
      ssoConfigPlace(field, providerId),
    ),
  };
}

/** Escouade (#357) : une écriture nomme-t-elle une configuration ? */
function namesConfig(row: Rowish | undefined): boolean {
  return ENCRYPTED_FIELDS.some((field) => {
    const value = row?.[field];
    return typeof value === "string" && value !== "";
  });
}

/**
 * Escouade (#357) : la configuration écrite, chiffrée pour sa place.
 *
 * Une enveloppe déjà au format écrit est gardée telle quelle (`keptAsWritten`) : un adaptateur
 * enveloppé deux fois ne la chiffre pas une seconde fois. Tout le reste est chiffré comme une
 * configuration, une enveloppe de version 1 comprise : arrivée par une écriture, elle n'a pas de
 * place, et rien ne dit qu'elle est celle de cette ligne. Sans fournisseur, l'écriture est refusée
 * plutôt que posée sans place.
 */
async function encryptFields(
  key: string,
  row: Rowish | undefined,
  providerId: string | null,
): Promise<Rowish | undefined> {
  if (!row) return row;
  const next = { ...row };
  for (const field of ENCRYPTED_FIELDS) {
    const value = next[field];
    if (typeof value !== "string" || !value) continue;
    const stored = classify(value);
    if (keptAsWritten(stored)) continue;
    if (!providerId) {
      throw new Error(
        "An identity provider config is only written for a named provider (#357): this write does not say which one.",
      );
    }
    next[field] = await encryptSecret(
      key,
      value,
      ssoConfigPlace(field, providerId),
    );
  }
  return next;
}

/**
 * Escouade (#357) : le fournisseur que vise une mise à jour, pour chiffrer sa configuration à sa
 * place. Le plugin le nomme toujours dans `where` (`providerId`) ; à défaut, la ligne est lue.
 */
async function providerIdOfUpdate(
  inner: RowishAdapter,
  data: Rowish,
  update: Rowish | undefined,
): Promise<string | null> {
  if (typeof update?.providerId === "string" && update.providerId) {
    return update.providerId;
  }
  const where = Array.isArray(data.where) ? (data.where as Rowish[]) : [];
  // Une condition en « ou » peut viser plusieurs lignes : une enveloppe n'a qu'une place.
  if (where.some((clause) => clause?.connector === "OR")) return null;
  for (const clause of where) {
    if (
      clause?.field === "providerId" &&
      (clause.operator === undefined || clause.operator === "eq") &&
      typeof clause.value === "string" &&
      clause.value
    ) {
      return clause.value;
    }
  }
  const row = (await inner.findOne?.({
    model: data.model,
    where: data.where,
  })) as Rowish | null | undefined;
  return typeof row?.providerId === "string" && row.providerId
    ? row.providerId
    : null;
}

async function decryptFields<T>(key: string, row: T): Promise<T> {
  if (!row || typeof row !== "object") return row;
  const next = { ...(row as Rowish) };
  for (const field of ENCRYPTED_FIELDS) {
    const value = next[field];
    if (typeof value === "string" && value) {
      next[field] = await openValue(key, field, value, next.providerId);
    }
  }
  return next as T;
}

/**
 * Escouade (#345) : une écriture qui touche la ligne sans nommer sa configuration (le verrou que
 * pose chaque connexion SSO, un changement de domaine) chiffre en passant celle qui est restée en
 * clair, ou écrasée. C'est ainsi qu'une installation en service se rechiffre sans migration, dès la
 * première connexion par ce fournisseur. Rien ne change pour une configuration déjà chiffrée, ni
 * pour une que cette clé ne sait pas lire.
 *
 * Escouade (#357, #363) : de même pour une configuration chiffrée en version 1, sans place (avant
 * #363, jusqu'à v0.2.11) : elle est rechiffrée pour sa place, en version 2 (`keptAsWritten`).
 */
async function sealLeftovers(
  inner: RowishAdapter,
  key: string,
  model: unknown,
  row: unknown,
  update: Rowish | undefined,
): Promise<unknown> {
  if (!row || typeof row !== "object") return row;
  const current = row as Rowish;
  if (typeof current.id !== "string") return row;
  const leftovers: Rowish = {};
  for (const field of ENCRYPTED_FIELDS) {
    // Nommée par l'écriture : `encryptFields` l'a déjà chiffrée.
    if (update && field in update) continue;
    const value = current[field];
    if (typeof value !== "string" || !value) continue;
    const stored = classify(value);
    if (keptAsWritten(stored)) continue;
    if (typeof current.providerId !== "string" || !current.providerId) continue;
    const clear = await openValue(key, field, value, current.providerId);
    if (clear === null) continue;
    leftovers[field] = await encryptSecret(
      key,
      clear,
      ssoConfigPlace(field, current.providerId),
    );
  }
  if (Object.keys(leftovers).length === 0) return row;
  const resealed = await inner.update?.({
    model,
    where: [{ field: "id", value: current.id }],
    update: leftovers,
  });
  return resealed ?? { ...current, ...leftovers };
}

/** Whether this call is about the SSO provider table at all. */
function isSsoModel(data: Rowish): boolean {
  return data.model === SSO_MODEL;
}

/**
 * Wrap an adapter factory so the identity provider config is ciphertext in the database.
 *
 * A factory rather than an adapter, because that is what Better Auth is handed and what it calls
 * once with its own resolved options. Wrapping the factory means the wrapper is in place for every
 * adapter Better Auth ever builds, including the one a plugin asks for.
 *
 * The returned adapter is the same adapter with four methods replaced. Anything Better Auth or a
 * plugin reaches for that is not one of those four is passed straight through, so this cannot
 * quietly disable a capability by not knowing about it.
 *
 * Escouade (#345) : sauf `transaction`, qui garde son comportement mais passe à son rappel un
 * adaptateur enveloppé de la même façon.
 */
export function encryptSsoConfig<Options, Adapter extends AdapterLike>(
  createAdapter: (options: Options) => Adapter,
  encryptionKey: string,
): (options: Options) => Adapter {
  return (options) => wrapAdapter(createAdapter(options), encryptionKey);
}

function wrapAdapter<T extends AdapterLike>(
  adapter: T,
  encryptionKey: string,
): T {
  // One cast, here, rather than at every call below. Better Auth's adapter type is generic over its
  // whole options object and describes each method with a model-specific payload; this file only
  // ever reads `model` and one nested object off it.
  const inner = adapter as unknown as RowishAdapter;
  const wrapped = {
    ...adapter,

    create: async (data: Rowish) => {
      if (!isSsoModel(data)) return inner.create?.(data);
      const row = data.data as Rowish | undefined;
      const result = await inner.create?.({
        ...data,
        data: await encryptFields(
          encryptionKey,
          row,
          typeof row?.providerId === "string" ? row.providerId : null,
        ),
      });
      // Returned to the caller in the clear: the register route answers with what it stored, and the
      // encryption is about the column rather than about the request.
      return decryptFields(encryptionKey, result);
    },

    update: async (data: Rowish) => {
      if (!isSsoModel(data)) return inner.update?.(data);
      const update = data.update as Rowish | undefined;
      const result = await inner.update?.({
        ...data,
        update: await encryptFields(
          encryptionKey,
          update,
          namesConfig(update)
            ? await providerIdOfUpdate(inner, data, update)
            : null,
        ),
      });
      return decryptFields(
        encryptionKey,
        await sealLeftovers(inner, encryptionKey, data.model, result, update),
      );
    },

    findOne: async (data: Rowish) => {
      const result = await inner.findOne?.(data);
      if (!isSsoModel(data)) return result;
      return decryptFields(encryptionKey, result);
    },

    findMany: async (data: Rowish) => {
      const result = await inner.findMany?.(data);
      if (!isSsoModel(data) || !Array.isArray(result)) return result;
      return Promise.all(
        result.map((row) => decryptFields(encryptionKey, row)),
      );
    },
  };

  if (inner.updateMany) {
    (wrapped as unknown as RowishAdapter).updateMany = async (data: Rowish) => {
      if (!isSsoModel(data)) return inner.updateMany?.(data);
      const update = data.update as Rowish | undefined;
      /*
       * Escouade (#357) : une enveloppe a une place, une ligne ; une écriture de plusieurs lignes ne
       * peut pas poser la même partout. Le plugin n'en fait pas : refusée plutôt qu'écrite en clair
       * ou sans place.
       */
      if (namesConfig(update)) {
        throw new Error(
          "An identity provider config is written one provider at a time (#357), never by updateMany.",
        );
      }
      return inner.updateMany?.(data);
    };
  }

  /*
   * Escouade (#345) : l'adaptateur que la transaction passe à son rappel, enveloppé lui aussi.
   * `runWithTransaction` le range comme adaptateur courant, et le plugin SSO y lit et écrit
   * `sso_providers` (`getCurrentAdapter`). Sans cela, ce qui passe par une transaction lit
   * l'enveloppe et écrit en clair.
   */
  const transaction = (adapter as { transaction?: Transaction }).transaction;
  if (typeof transaction === "function") {
    (wrapped as { transaction?: Transaction }).transaction = (callback) =>
      transaction.call(adapter, (transactionAdapter) =>
        callback(wrapAdapter(transactionAdapter, encryptionKey)),
      );
  }

  return wrapped as unknown as T;
}
