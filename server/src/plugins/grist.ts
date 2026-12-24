// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { de } from "@openbot/shared/elision";
import { validAddedIds } from "@openbot/shared/grist-update";
import { confirmedAddition } from "../approvals/grist-add";
import {
  confirmedUpdate,
  GRIST_RECEIPT_UNAVAILABLE,
} from "../approvals/grist-update";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalCandidate,
  shownWhole,
} from "../approvals/types";
import { cleanText, surUneLigne } from "../documents/pdf-text";
import { avecArret, delaiOuArret, phraseAppelArrete } from "./arret-des-appels";
import { gristDeploymentFor } from "./catalogue";
import {
  inspectToolArguments,
  type ToolArgumentInspection,
} from "./content-governance";
import { asResult } from "./google-drive-rest";
import {
  type GristConfiguration,
  gristForServices,
  gristOrganizationId,
  ofProduct,
} from "./grist-config";
import { jsonWithin } from "./lasuite-docs";
import {
  citationMarkdown,
  markdownCode,
  markdownLine,
  markdownText,
  messageDuReseau,
} from "./markdown-link";
import type { McpCallResult, McpTool } from "./mcp";
import { GristWriteRefusal, PluginRefusedError } from "./plugin-store/model";
import { siConnexionPerdue, siStatutPassager } from "./transient";
import type { SecretRefusal } from "./transport";

/**
 * Grist (La Suite numérique) par son API REST : le serveur d'outils de l'application, dans le
 * processus (spec 05, « Ce qu'on ajoute », 1).
 *
 * Même contrat que `lasuite-docs.ts` (`listTools`, `callTool`), choisi par l'entrée `grist` du
 * catalogue. Chaque appel part avec la clé du compte de service, lue dans la configuration
 * (`grist-config.ts`) à chaque appel : jamais celle d'une connexion, d'une ligne de la base ou du
 * coffre. En mode services, chaque organisation a son compte. Le document doit figurer dans
 * l'inventaire d'une organisation ouverte à la personne du tour. Son organisation canonique est
 * ensuite vérifiée, comme dans l'espace unique du mode historique.
 *
 * CE QUE CE MODULE NE FAIT PAS, ET C'EST VOULU :
 * - aucune suppression, aucun changement de schéma (tables, colonnes, types), aucune formule ;
 * - aucune écriture dans une colonne de formule, ni dans une colonne vide (y écrire en changerait
 *   le type) ou inconnue : refusée avant la carte de validation, et de nouveau au moment d'écrire ;
 * - aucune requête libre : les chemins sont écrits ici, et les identifiants venus du modèle sont
 *   vérifiés avant tout appel ; aucun ne change de segment dans l'adresse ;
 * - aucune autre adresse que l'API de la configuration, et aucune redirection suivie : la clé ne
 *   part jamais ailleurs que chez Grist. Elle n'est écrite dans aucun résultat ni aucun refus.
 *
 * LES ÉCRITURES ONT UNE FORME DE TABLEAU : `columns` (les identifiants de colonnes) et `rows` (les
 * valeurs, dans le même ordre), plutôt que l'objet `fields` de l'API de Grist. Un nom de colonne
 * n'est ainsi jamais une clé d'objet : l'aperçu de la carte masque toute clé qui contient « pass »,
 * « secret » ou « token » (`approvalPreview`), si bien qu'une colonne « Passation » aurait fait
 * refuser l'écriture avant la carte. Un nom de colonne est une valeur, jugée comme les autres
 * valeurs. Les deux écritures sont soumises à la personne à chaque fois (`alwaysAsk` de l'entrée).
 * La forme en tableau sort aussi les noms de colonnes de la vue de l'inspection du magasin
 * (`inspectToolArguments`, qui refuse un champ `password`, `token` ou `api_key` qui porte une
 * valeur) : `writePlan` lui soumet donc ce qui part chez Grist, `{ records: [{ fields }] }`, avant
 * la carte et avant tout appel.
 *
 * Les descriptions et les résultats sont écrits pour le modèle, en anglais comme ceux des autres
 * connecteurs ; les refus, en français, sont ceux de la spec 05, après le marqueur `Refused.` que
 * pose le magasin. Chaque résultat porte les identifiants touchés (`identifiers`), que le registre
 * d'audit garde à la place du contenu.
 *
 * Vérifié contre la source de Grist 1.7.23 (l'image figée de `docker/grist/compose.yaml`) :
 * - `GET /api/docs/{docId}` rend le document avec `workspace.org` (`app/gen-server/ApiServer.ts:402`,
 *   `getDocImpl`, `app/gen-server/lib/homedb/HomeDBManager.ts:1090`). Le nom (`domain`) de
 *   l'organisation y est remplacé par `o-<id>` quand son offre n'a pas de nom propre
 *   (`normalizeOrgDomain`, HomeDBManager.ts:3078-3081), ce qui est le cas d'une organisation créée
 *   sur une installation sans facturation (offre `stub`, `app/gen-server/entity/Product.ts`) : on
 *   compare donc les identifiants, celui de l'organisation réservée étant lu par
 *   `GET /api/orgs/{nom}` (`getOrgKey`, ApiServer.ts:95-104) ;
 * - `GET /api/orgs/{nom}/workspaces` ajoute le dossier d'exemples de l'organisation de support
 *   (HomeDBManager.ts:870-874) : il est écarté (`isSupportWorkspace`) ;
 * - `GET /api/docs/{docId}/tables?expand=column` rend les tables et leurs colonnes en une requête
 *   (`app/server/lib/DocApi.ts:333-343`, `ActiveDoc.ts:1637-1676`), avec `isFormula` pour chacune
 *   (`_colMetadataRecords`, `ActiveDoc.ts:4019`). Une colonne de formule est `isFormula` avec une
 *   formule ; `isFormula` sans formule est une colonne vide, et une formule sans `isFormula` une
 *   formule de déclenchement, colonne de données (comme les compte `ActiveDoc.ts:3579-3580`) ;
 * - `GET .../records` lit `filter`, `sort` et `limit` (`DocApi.ts:242-249`,
 *   `app/server/lib/DocApiUtils.ts:150-184`), `POST .../records` rend les identifiants créés
 *   (`DocApi.ts:594-626`). Pour une seule ligne, `PUT .../records` compare `require` et applique
 *   `fields` ensemble. Avec `noadd=true`, une différence donne `recordIds: [[]]`. Un lot peut
 *   réussir partiellement, et les prédicats sont convertis selon le type même avec `noparse` (#1093).
 */

/** Le délai d'une requête à Grist (spec 05), comme Docs. */
export const GRIST_TIMEOUT_MS = 30_000;

/** Combien de documents, de tables et d'enregistrements une lecture rend au plus (spec 05). */
export const MAX_DOCUMENTS = 100;
export const MAX_TABLES = 100;
export const MAX_RECORDS_READ = 100;

/**
 * Combien d'enregistrements une écriture porte au plus, et de champs chacun (spec 05) : ce que la
 * carte de validation montre en entier (`approvalPreview`, `approvals/types.ts`).
 */
export const MAX_RECORDS_WRITTEN = 20;
export const MAX_FIELDS = 20;

/** Le plus long texte qu'une écriture porte : celui que la carte montre en entier. */
export const MAX_TEXT_CHARS = APPROVAL_PREVIEW_CHARS;

/**
 * Le plus long corps de réponse lu de Grist, en caractères, comme `MAX_DOCS_RESPONSE_CHARS` pour
 * Docs : la lecture s'arrête au-delà, et le reste n'est pas téléchargé.
 */
export const MAX_GRIST_RESPONSE_CHARS = 2_000_000;
/** Le plus long corps d'une réponse d'erreur lu : son détail est coupé à 300 caractères. */
const MAX_GRIST_ERROR_CHARS = 20_000;

const DOC_ID = /^[A-Za-z0-9]{1,100}$/;
const TABLE_ID = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;
const COLUMN_ID = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;

const VALUES_HELP =
  "Each value is text (at most 2,000 characters), a number, true, false or null; write a list or a date as text, as a person would type it in Grist.";

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "list_documents",
    description:
      "Liste les documents des organisations Grist ouvertes à la personne, avec leur dossier et le docId à utiliser pour les autres outils. Lecture seule.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_tables",
    description:
      "List the tables of one Grist document and their columns: for each column its id, label, type, and whether it is computed by a formula (never written). Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        docId: {
          type: "string",
          description: "The document's docId, from list_documents.",
        },
      },
      required: ["docId"],
    },
  },
  {
    name: "read_records",
    description: `Read the records of one table: at most ${MAX_RECORDS_READ} per call, optionally filtered on exact values and sorted. Says when there are more. Reads only.`,
    inputSchema: {
      type: "object",
      properties: {
        docId: {
          type: "string",
          description: "The document's docId, from list_documents.",
        },
        tableId: {
          type: "string",
          description: "The table's id, from list_tables.",
        },
        filter: {
          type: "object",
          description:
            'Exact values to keep, by column id: {"Status": ["Open", "Late"]} keeps the records whose Status is Open or Late.',
        },
        sort: {
          type: "array",
          items: { type: "string" },
          description:
            'Column ids to sort on, in order; a leading "-" sorts that column in descending order.',
        },
      },
      required: ["docId", "tableId"],
    },
  },
  {
    name: "add_records",
    description: `Add records to one table of a Grist document, at most ${MAX_RECORDS_WRITTEN} per call and ${MAX_FIELDS} columns each. The person is always asked to approve this first, and reads every value on the approval card; once added, the records are visible at once to everybody who can open the document. Columns computed by a formula, and empty columns with no type yet, cannot be written. ${VALUES_HELP} It cannot delete anything or change tables, columns or formulas.`,
    inputSchema: {
      type: "object",
      properties: {
        docId: {
          type: "string",
          description: "The document's docId, from list_documents.",
        },
        tableId: {
          type: "string",
          description: "The table's id, from list_tables.",
        },
        columns: {
          type: "array",
          items: { type: "string" },
          description: "The ids of the columns written, from list_tables.",
        },
        rows: {
          type: "array",
          items: { type: "array" },
          description:
            "One list of values per record to add, in the order of columns.",
        },
      },
      required: ["docId", "tableId", "columns", "rows"],
    },
  },
  {
    name: "update_records",
    description: `Change up to ${MAX_FIELDS} values in one existing record by id. The person always reviews the current and proposed values before approval. Only plain Text and Choice strings and Numeric and Int numbers of the exact column type are supported. A change to a reviewed value stops the update. Never split a batch into separate calls or retry a conflict automatically. Ask the person to review it in Grist.`,
    inputSchema: {
      type: "object",
      properties: {
        docId: {
          type: "string",
          description: "The document's docId, from list_documents.",
        },
        tableId: {
          type: "string",
          description: "The table's id, from list_tables.",
        },
        columns: {
          type: "array",
          items: { type: "string" },
          description: "The ids of the columns changed, from list_tables.",
        },
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: {
                type: "integer",
                description: "The record's id, from read_records.",
              },
              values: {
                type: "array",
                description: "Its new values, in the order of columns.",
              },
            },
            required: ["id", "values"],
          },
          minItems: 1,
          maxItems: 1,
          description: "Exactly one record to change.",
        },
      },
      required: ["docId", "tableId", "columns", "updates"],
    },
  },
]);

/**
 * `signal` : Escouade (#379), l'arrêt du tour. Il coupe chaque lecture, celles d'avant une écriture
 * comprises, jamais l'écriture une fois partie (`write`, voir `grist`) : voir `arret-des-appels.ts`.
 */
type Connection = {
  url: string;
  token?: string;
  signal?: AbortSignal;
  gristServices?: readonly string[];
  /** Relit les appartenances du fil source au dernier instant avant écriture. */
  reloadGristServices?: () => Promise<readonly string[]>;
  gristAddScope?: ApprovalCandidate["gristAddScope"];
};
type Environment = Record<string, string | undefined>;
type Cell = string | number | boolean | null;

/** La liste est ce fichier : nul besoin d'une clé pour la connaître. */
export const listNeedsCredential = false;

/** Ce fichier est la liste : chaque démarrage remet la copie enregistrée à jour. */
export const listIsThisCode = true;

export async function listTools(_connection: Connection): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

/**
 * Un arrêt de l'appel. `refusal` : ce déploiement refuse (le magasin met `Refused.` devant, et la
 * carte n'est jamais montrée pour lui) ; sinon, Grist a échoué, et le modèle le lit comme une erreur
 * de l'application.
 */
class Stop extends Error {
  constructor(
    message: string,
    readonly refusal: boolean,
    /** Le refus d'un secret : le verdict de l'inspection, consigné en `sensitive_tool_arguments`. */
    readonly inspection: Extract<
      ToolArgumentInspection,
      { safe: false }
    > | null = null,
    /** Escouade (#1974) : une lecture qui échoue pour une raison qui passe. */
    readonly passager: { transient?: true } = {},
  ) {
    super(message);
    this.name = "GristStop";
  }
}

const refuse = (message: string): never => {
  throw new Stop(message, true);
};
const fail = (message: string, passager: { transient?: true } = {}): never => {
  throw new Stop(message, false, null, passager);
};

/** Les textes de refus de la spec 05, à la lettre. */
export const GRIST_REFUSALS = {
  outsideSpace: () =>
    `Ce document n'est pas dans l'espace Grist ${ofProduct()}. Rien n'a été lu ni écrit. N'utilise que les documents que donne list_documents.`,
  formulaColumn: (column: string) =>
    `La colonne ${column} est calculée par une formule : un collègue IA n'y écrit pas. Rien n'a été écrit.`,
  tooManyRecords: () =>
    `Au plus ${MAX_RECORDS_WRITTEN} enregistrements par écriture, pour que la personne les lise tous sur la carte. Rien n'a été écrit. Découpe l'écriture.`,
  timeoutDuringWrite: () =>
    "Grist n'a pas répondu en 30 secondes. Rien ne dit que l'écriture a eu lieu : relis les enregistrements avant de réessayer.",
} as const;

type Spaces =
  | { scoped: false; configuration: GristConfiguration }
  | { scoped: true; configurations: GristConfiguration[] };

/** Les organisations viennent de la porte et de la configuration de l'instance. */
function spacesFor(
  connection: Connection | null,
  environment: Environment,
): Spaces {
  const configuration = gristDeploymentFor(environment);
  if (!configuration)
    return refuse(
      "Grist n'est pas configuré sur ce déploiement. Rien n'a été envoyé à Grist.",
    );
  if (
    connection !== null &&
    connection.url.replace(/\/+$/, "") !== configuration.apiUrl
  ) {
    return refuse(
      "Cette connexion ne mène pas au Grist de ce déploiement. Rien n'a été envoyé à Grist.",
    );
  }
  if (
    configuration.mode === "instance" &&
    connection?.gristServices === undefined
  ) {
    return { scoped: false, configuration: configuration.configuration };
  }
  if (
    configuration.mode !== "services" ||
    connection?.gristServices === undefined
  ) {
    return refuse(
      "Le périmètre Grist de cette personne est indisponible. Rien n'a été envoyé à Grist.",
    );
  }
  const configurations = gristForServices(
    configuration,
    connection.gristServices,
  );
  if (!configurations.length)
    return refuse(
      "Aucune organisation Grist n'est ouverte à cette personne. Rien n'a été envoyé à Grist.",
    );
  return { scoped: true, configurations };
}

type Call = {
  configuration: GristConfiguration;
  timeoutMs: number;
  /** Ce qui n'a pas eu lieu si Grist ne répond pas : « Rien n'a été lu. », « Rien n'a été écrit. » */
  nothing: string;
  /** Escouade (#379) : l'arrêt du tour, qui coupe les lectures de cet appel (voir `grist`). */
  arret?: AbortSignal;
};

/**
 * Le détail d'une réponse d'erreur de Grist (`{"error": "..."}`), court. Il peut reprendre un nom de
 * colonne ou une valeur, et part au modèle et à l'écran : la règle de l'erreur de Graph (#346,
 * point 4 ; #367, point 5), sur une ligne et nettoyé (`surUneLigne`), coupé à 300 caractères entre
 * deux caractères, son Markdown échappé.
 *
 * Escouade (#472) : et sans adresse, par la règle du détail d'une erreur (`messageDuReseau`,
 * PR 377) : un détail qui porte une adresse n'est pas recopié, et le refus garde son statut. Avant,
 * l'adresse restait, au modèle comme au registre (`failure` de `mcp.call_failed`, qui garde ce
 * texte borné à 400 caractères, sans y repasser la règle : `reportedFailureForTheTrail`).
 */
async function errorDetail(response: Response): Promise<string> {
  const read = await jsonWithin(response, MAX_GRIST_ERROR_CHARS);
  const body = read.ok ? read.value : null;
  if (body === null || typeof body !== "object") return "";
  const said = (body as { error?: unknown }).error;
  return typeof said === "string" ? messageDuReseau(said) : "";
}

/**
 * Une requête à l'API de Grist, avec la clé du compte de service, sur un chemin écrit ici.
 *
 * L'adresse est celle de la configuration, jamais une autre ; une redirection n'est pas suivie, et
 * une réponse 3xx est une erreur : la clé ne part jamais ailleurs que chez Grist. Le corps est lu par
 * morceaux, arrêté au-delà de {@link MAX_GRIST_RESPONSE_CHARS}.
 *
 * `write` : la requête qui écrit. Si Grist ne répond pas à celle-là, rien ne dit que l'écriture n'a
 * pas eu lieu, et le refus le dit (spec 05).
 *
 * Escouade (#379) : une lecture s'arrête avec le tour (`call.arret`), corps compris, et le dit.
 * L'écriture ne reçoit que son délai : une fois partie, elle va à son terme.
 */
async function grist(
  call: Call,
  method: "GET" | "POST" | "PUT",
  path: string,
  options: {
    query?: Record<string, string>;
    body?: object;
    write?: boolean;
  } = {},
): Promise<{ status: number; body: unknown }> {
  const url = new URL(`${call.configuration.apiUrl}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${call.configuration.apiKey}`,
    accept: "application/json",
  };
  if (options.body !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
      redirect: "manual",
      signal: options.write
        ? AbortSignal.timeout(call.timeoutMs)
        : delaiOuArret(call.timeoutMs, call.arret),
    });
  } catch (error) {
    if (!options.write && call.arret?.aborted)
      return fail(phraseAppelArrete("Grist"));
    if (error instanceof Error && error.name === "TimeoutError") {
      return refuse(
        options.write
          ? GRIST_REFUSALS.timeoutDuringWrite()
          : `Grist n'a pas répondu en 30 secondes. ${call.nothing}`,
      );
    }
    // Pendant une écriture, `call.nothing` dit de relire les enregistrements (`writeRecords`).
    return fail(
      `Grist n'a pas pu être joint. ${call.nothing}`,
      options.write ? {} : siConnexionPerdue(error, call.arret),
    );
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    return fail(
      `Grist a répondu par une redirection (${response.status}), qui n'a pas été suivie. ${call.nothing}`,
    );
  }
  if (!response.ok) {
    return { status: response.status, body: await errorDetail(response) };
  }
  const parsed = await jsonWithin(response, MAX_GRIST_RESPONSE_CHARS);
  if (!parsed.ok && !options.write && call.arret?.aborted)
    return fail(phraseAppelArrete("Grist"));
  if (!parsed.ok) {
    return fail(
      {
        too_long: `Grist a répondu par plus de ${MAX_GRIST_RESPONSE_CHARS} caractères, que ce déploiement ne lit pas. ${call.nothing}`,
        timeout: `Grist n'a pas fini sa réponse en 30 secondes. ${call.nothing}`,
        cut: `La connexion à Grist a été perdue pendant la lecture de sa réponse. ${call.nothing}`,
        not_json: `Grist a répondu par autre chose que du JSON. ${call.nothing}`,
      }[parsed.reason],
      parsed.reason === "cut" && !options.write ? { transient: true } : {},
    );
  }
  return { status: response.status, body: parsed.value };
}

/** Ce que Grist a refusé, dit au modèle : la clé, l'organisation, ou la requête elle-même. */
function vendorRefusal(status: number, detail: string, call: Call): never {
  const { nothing, configuration } = call;
  if (status === 401) {
    return fail(
      `Grist n'a pas accepté la clé du compte de service (401) : elle a peut-être expiré ou été changée. ${nothing} Un administrateur doit vérifier ${configuration.keyVariable ?? "LASUITE_GRIST_API_KEY"}.`,
    );
  }
  if (status === 429) {
    return fail(
      `Grist limite les requêtes en ce moment (429). ${nothing} Réessaie dans un moment.`,
    );
  }
  return fail(
    `Grist a refusé la requête (${status})${detail ? ` : ${detail}` : ""}. ${nothing}`,
    siStatutPassager(status),
  );
}

/** Un identifiant de document venu du modèle : lettres et chiffres seulement (spec 05). */
export function docIdOf(value: unknown): string | null {
  return typeof value === "string" && DOC_ID.test(value) ? value : null;
}

/**
 * Un identifiant de table venu du modèle : lettres, chiffres et `_`, commençant par une lettre (les
 * tables de métadonnées de Grist, `_grist_*`, ne le sont donc jamais), et pas une table cachée
 * d'import (`GristHidden_*`).
 */
export function tableIdOf(value: unknown): string | null {
  return typeof value === "string" &&
    TABLE_ID.test(value) &&
    !value.startsWith("GristHidden_")
    ? value
    : null;
}

function columnIdOf(value: unknown): string | null {
  return typeof value === "string" && COLUMN_ID.test(value) ? value : null;
}

function docIdOrRefuse(args: Record<string, unknown>, nothing: string): string {
  const docId = docIdOf(args.docId);
  if (!docId) {
    return refuse(
      `docId doit être l'identifiant d'un document que donne list_documents : des lettres et des chiffres seulement. ${nothing}`,
    );
  }
  return docId;
}

function tableIdOrRefuse(
  args: Record<string, unknown>,
  nothing: string,
): string {
  const tableId = tableIdOf(args.tableId);
  if (!tableId) {
    return refuse(
      `tableId doit être l'identifiant d'une table que donne list_tables : une lettre, puis des lettres, des chiffres ou _. ${nothing}`,
    );
  }
  return tableId;
}

function organizationUnavailable(call: Call): never {
  const setting = call.configuration.keyVariable
    ? "LASUITE_GRIST_SERVICES"
    : "LASUITE_GRIST_ORG";
  return fail(
    `Grist ne montre pas l'organisation ${call.configuration.org} au compte de service. ${call.nothing} Un administrateur doit vérifier ${setting} et que le compte en est membre.`,
  );
}

/**
 * L'identifiant de l'organisation réservée, demandé à Grist par son nom. Le nom n'est pas comparé :
 * Grist peut le rendre sous la forme `o-<id>` (voir l'en-tête).
 */
async function reservedOrgId(call: Call): Promise<number> {
  const answer = await grist(
    call,
    "GET",
    `/orgs/${encodeURIComponent(call.configuration.org)}`,
  );
  if (answer.status === 403 || answer.status === 404) {
    return organizationUnavailable(call);
  }
  if (answer.status >= 400) {
    return vendorRefusal(answer.status, String(answer.body), call);
  }
  const id = (answer.body as { id?: unknown } | null)?.id;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
    return fail(
      `Grist a répondu sans l'identifiant de l'organisation. ${call.nothing}`,
    );
  }
  return id;
}

/**
 * Le document, s'il est dans l'organisation réservée ; un refus sinon (spec 05). Rend l'identifiant
 * que Grist donne au document, qui sert ensuite : le document vérifié est le document appelé.
 *
 * Demandé à chaque appel : Grist ouvre aussi au compte de service les documents publics de toute
 * organisation, et ceux partagés directement avec lui (#117). Un document que Grist ne montre pas
 * (403, 404) n'est pas dans l'espace non plus.
 */
async function documentInSpace(call: Call, docId: string) {
  const orgId = await reservedOrgId(call);
  const answer = await grist(call, "GET", `/docs/${encodeURIComponent(docId)}`);
  if (answer.status === 403 || answer.status === 404) {
    return refuse(GRIST_REFUSALS.outsideSpace());
  }
  if (answer.status >= 400) {
    return vendorRefusal(answer.status, String(answer.body), call);
  }
  const document = answer.body as {
    id?: unknown;
    access?: unknown;
    workspace?: { id?: unknown; org?: { id?: unknown } };
  } | null;
  if (document?.workspace?.org?.id !== orgId) {
    return refuse(GRIST_REFUSALS.outsideSpace());
  }
  const canonical = docIdOf(document.id);
  if (!canonical) return refuse(GRIST_REFUSALS.outsideSpace());
  return {
    canonical,
    orgId,
    workspace: document.workspace.id,
    access: document.access,
  };
}

type ListedColumn = {
  id?: unknown;
  fields?: {
    colRef?: unknown;
    label?: unknown;
    type?: unknown;
    isFormula?: unknown;
    formula?: unknown;
  };
};
type ListedTable = {
  id?: unknown;
  fields?: { tableRef?: unknown };
  columns?: unknown;
};

/** Les tables d'un document et leurs colonnes, en une requête (`expand=column`). */
async function tablesOf(call: Call, docId: string): Promise<ListedTable[]> {
  const answer = await grist(
    call,
    "GET",
    `/docs/${encodeURIComponent(docId)}/tables`,
    { query: { expand: "column" } },
  );
  if (answer.status >= 400) {
    return vendorRefusal(answer.status, String(answer.body), call);
  }
  const tables = (answer.body as { tables?: unknown } | null)?.tables;
  if (!Array.isArray(tables)) {
    return fail(`Grist a répondu sans la liste des tables. ${call.nothing}`);
  }
  return (tables as ListedTable[]).filter(
    (table) => tableIdOf(table.id) !== null,
  );
}

/**
 * Ce qu'est une colonne pour une écriture : une formule (calculée), vide (`isFormula` sans formule :
 * y écrire en ferait une colonne de données, d'un type que Grist devinerait), ou des données. Une
 * réponse qui ne dit pas `isFormula: false` n'est jamais prise pour des données.
 */
function columnKind(column: ListedColumn): "formula" | "empty" | "data" {
  const fields = column.fields ?? {};
  if (fields.isFormula === false) return "data";
  return fields.formula === "" ? "empty" : "formula";
}

type WritePlan = {
  docId: string;
  tableId: string;
  columns: string[];
  rows: Cell[][];
  /** Les identifiants des enregistrements à mettre à jour, dans l'ordre de `rows`. */
  ids: number[] | null;
};

/** Une valeur de cellule admise, ou le refus qui dit pourquoi. */
function cellOf(value: unknown, column: string): Cell {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    return refuse(
      `La valeur ${de(column)} n'est pas un nombre fini. Rien n'a été écrit.`,
    );
  }
  if (typeof value === "string") {
    if (value.length > MAX_TEXT_CHARS) {
      return refuse(
        `Un texte de plus de 2 000 caractères (colonne ${column}) ne tiendrait pas en entier sur la carte. Rien n'a été écrit. Raccourcis-le.`,
      );
    }
    return value;
  }
  return refuse(
    `La valeur ${de(column)} doit être un texte, un nombre, true, false ou null ; une liste ou une date s'écrit en texte. Rien n'a été écrit.`,
  );
}

/**
 * L'écriture demandée, vérifiée avant tout appel : identifiants, nombre d'enregistrements et de
 * colonnes, longueur des textes. Les mêmes règles que la carte, pour qu'elle montre tout.
 */
export function writePlan(
  toolName: "add_records" | "update_records",
  args: Record<string, unknown>,
): WritePlan {
  const nothing = "Rien n'a été écrit.";
  const docId = docIdOrRefuse(args, nothing);
  const tableId = tableIdOrRefuse(args, nothing);

  if (!Array.isArray(args.columns) || args.columns.length === 0) {
    return refuse(
      `columns doit nommer au moins une colonne, par son identifiant que donne list_tables. ${nothing}`,
    );
  }
  if (args.columns.length > MAX_FIELDS) {
    if (toolName === "update_records") return refuse(BATCH_REFUSAL);
    return refuse(
      `Au plus ${MAX_FIELDS} colonnes par écriture, pour que la personne les lise toutes sur la carte. ${nothing} Découpe l'écriture.`,
    );
  }
  const columns: string[] = [];
  for (const raw of args.columns) {
    const column = columnIdOf(raw);
    if (!column) {
      return refuse(
        `columns ne doit contenir que des identifiants de colonnes que donne list_tables. ${nothing}`,
      );
    }
    if (columns.includes(column)) {
      return refuse(`La colonne ${column} est nommée deux fois. ${nothing}`);
    }
    columns.push(column);
  }

  const entries = toolName === "add_records" ? args.rows : args.updates;
  const name = toolName === "add_records" ? "rows" : "updates";
  if (!Array.isArray(entries) || entries.length === 0) {
    return refuse(`${name} doit porter au moins un enregistrement. ${nothing}`);
  }
  if (entries.length > MAX_RECORDS_WRITTEN) {
    return refuse(
      toolName === "update_records"
        ? BATCH_REFUSAL
        : GRIST_REFUSALS.tooManyRecords(),
    );
  }

  const rows: Cell[][] = [];
  const ids: number[] = [];
  for (const entry of entries) {
    let values: unknown = entry;
    if (toolName === "update_records") {
      const update = entry as { id?: unknown; values?: unknown } | null;
      const id = update?.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
        return refuse(
          `Chaque mise à jour porte l'identifiant (id) d'un enregistrement que donne read_records. ${nothing}`,
        );
      }
      if (ids.includes(id)) {
        return refuse(`L'enregistrement ${id} est nommé deux fois. ${nothing}`);
      }
      ids.push(id);
      values = update?.values;
    }
    if (!Array.isArray(values) || values.length !== columns.length) {
      return refuse(
        `Chaque enregistrement porte une valeur par colonne de columns, dans le même ordre. ${nothing}`,
      );
    }
    rows.push(values.map((value, index) => cellOf(value, columns[index])));
  }
  if (toolName === "update_records") {
    if (ids.length !== 1) return refuse(BATCH_REFUSAL);
    if (Object.keys(entries[0]).some((key) => key !== "id" && key !== "values"))
      return refuse(UNVERIFIABLE);
    // Grist réserve id et interprète ces noms comme paramètres de lookup_records.
    if (
      columns.some((name) =>
        ["id", "self", "sort_by", "order_by", "manualSort"].includes(name),
      )
    )
      return refuse(UNVERIFIABLE);
  }
  const plan: WritePlan = {
    docId,
    tableId,
    columns,
    rows,
    ids: toolName === "update_records" ? ids : null,
  };
  // Ce qui partirait chez Grist, jugé comme le magasin juge les arguments d'un outil : une colonne
  // qui porte le nom d'un mot de passe ou d'une clé est refusée ici, comme le serait ce champ dans
  // l'objet `fields` de Grist. « Passation » ou « Tokens_emis » ne sont pas de ces noms.
  const inspection = inspectToolArguments({ records: recordsOf(plan) });
  if (!inspection.safe) {
    throw new Stop(GRIST_SECRET_REFUSAL, true, inspection);
  }
  return plan;
}

/** Le refus d'une écriture qui porterait un mot de passe ou une clé. */
export const GRIST_SECRET_REFUSAL =
  "Cette écriture porterait un mot de passe ou une clé : une colonne en porte le nom (password, token, api_key…), ou une valeur en a la forme. Rien n'a été écrit. Une telle donnée n'a pas sa place dans l'espace Grist.";

/** Les enregistrements tels qu'ils partent chez Grist : `{ fields }`, avec `id` pour une mise à jour. */
function recordsOf(plan: WritePlan) {
  const fieldsOf = (row: Cell[]) =>
    Object.fromEntries(
      plan.columns.map((column, index) => [column, row[index]]),
    );
  return plan.ids === null
    ? plan.rows.map((row) => ({ fields: fieldsOf(row) }))
    : plan.rows.map((row, index) => ({
        id: plan.ids?.[index],
        fields: fieldsOf(row),
      }));
}

const BATCH_REFUSAL =
  "Grist pourrait appliquer seulement une partie du lot. Rien n'a été écrit. Ne découpe pas le lot. Demande à la personne de le traiter dans Grist.";
const UNVERIFIABLE =
  "Impossible de vérifier cette mise à jour sans risque dans Grist. Rien n'a été écrit. Demande à la personne de la faire elle-même dans Grist.";
const CONFLICT =
  "La ligne, ses colonnes, les droits ou une valeur ont changé depuis la proposition, ou ne sont plus vérifiables. Rien n'a été écrit. Relis la ligne et demande un nouvel examen à la personne avant toute nouvelle proposition.";

type Verification = {
  perimetre: string;
  cellules: {
    colonne: string;
    type: string;
    avant: string | number;
    apres: string | number;
  }[];
};

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// Grist convertit même les valeurs de require. Un "70" lu dans une colonne
// Numeric ne doit donc jamais devenir la condition qui autorise d'écraser 70.
function comparable(value: unknown, type: unknown): value is string | number {
  if (type === "Text" || type === "Choice")
    return (
      typeof value === "string" &&
      value.length <= MAX_TEXT_CHARS &&
      cleanText(value) === value
    );
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) <= Number.MAX_SAFE_INTEGER &&
    (type === "Numeric" || (type === "Int" && Number.isInteger(value)))
  );
}

async function verifyUpdate(
  call: Call,
  plan: WritePlan,
  document: Awaited<ReturnType<typeof documentInSpace>>,
  table: ListedTable,
  known: Map<string, ListedColumn>,
): Promise<Verification> {
  const id = plan.ids?.[0];
  const tableRef = table.fields?.tableRef;
  if (
    !positiveId(id) ||
    !positiveId(tableRef) ||
    !positiveId(document.workspace) ||
    !positiveId(document.orgId) ||
    document.canonical !== plan.docId ||
    (document.access !== "owners" && document.access !== "editors")
  )
    return refuse(UNVERIFIABLE);
  const columns = plan.columns.map((name, index) => {
    const fields = known.get(name)?.fields;
    const apres = plan.rows[0][index];
    if (
      !positiveId(fields?.colRef) ||
      fields.formula !== "" ||
      typeof fields.type !== "string" ||
      !comparable(apres, fields.type)
    )
      return refuse(UNVERIFIABLE);
    return { colRef: fields.colRef, colonne: name, type: fields.type, apres };
  });
  const answer = await grist(
    call,
    "GET",
    `/docs/${plan.docId}/tables/${plan.tableId}/records`,
    {
      query: { filter: JSON.stringify({ id: [id] }), limit: "2" },
    },
  );
  const records = (answer.body as { records?: unknown } | null)?.records;
  if (
    answer.status !== 200 ||
    !Array.isArray(records) ||
    records.length !== 1 ||
    records[0]?.id !== id ||
    !records[0].fields
  )
    return refuse(CONFLICT);
  const fields: Record<string, unknown> = records[0].fields;
  const cellules = columns.map(({ colonne, type, apres }) => {
    const avant = fields[colonne];
    if (!Object.hasOwn(fields, colonne) || !comparable(avant, type))
      return refuse(UNVERIFIABLE);
    return { colonne, type, avant, apres };
  });
  const beforeInspection = inspectToolArguments({
    require: Object.fromEntries(
      cellules.map((cell) => [cell.colonne, cell.avant]),
    ),
  });
  if (!beforeInspection.safe)
    throw new Stop(GRIST_SECRET_REFUSAL, true, beforeInspection);
  if (!shownWhole(cellules)) return refuse(UNVERIFIABLE);
  // Ne garder ni les autres cellules de la ligne ni l'adresse du serveur sur la carte.
  const perimetre = createHash("sha256")
    .update(
      JSON.stringify([
        gristOrganizationId(call.configuration),
        document.orgId,
        document.workspace,
        document.access,
        document.canonical,
        plan.tableId,
        tableRef,
        id,
        columns.map((column) => column.colRef),
      ]),
    )
    .digest("hex");
  return { perimetre, cellules };
}

/**
 * Tout ce qu'une écriture doit passer avant d'être soumise à la personne, puis de nouveau au moment
 * d'écrire : la forme ({@link writePlan}), le document dans l'espace, la table, et des colonnes de
 * données seulement. Une colonne peut devenir une formule pendant que la carte attend : d'où la
 * seconde fois. Rend l'écriture, avec l'identifiant que Grist donne au document.
 *
 * `arret` : l'arrêt du tour, au moment d'écrire (#379) ; ces lectures-là sont coupées, et rien n'est
 * écrit. Absent avant la carte (`refusalBeforeApproval`), que l'interface des transports appelle
 * sans lui sur une instance historique.
 */
async function checkedWrite(
  configuration: GristConfiguration,
  toolName: "add_records" | "update_records",
  args: Record<string, unknown>,
  timeoutMs: number,
  arret?: AbortSignal,
): Promise<
  WritePlan &
    (
      | { verification: Verification }
      | { verification?: undefined; destinationId: string }
    )
> {
  const plan = writePlan(toolName, args);
  const call: Call = {
    configuration,
    timeoutMs,
    ...(arret ? { arret } : {}),
    nothing: "Rien n'a été écrit.",
  };
  const document = await documentInSpace(call, plan.docId);
  const docId = document.canonical;
  const table = (await tablesOf(call, docId)).find(
    (candidate) => candidate.id === plan.tableId,
  );
  if (!table) {
    return refuse(
      `Le document n'a pas de table ${plan.tableId}. Rien n'a été écrit. Lis les tables avec list_tables.`,
    );
  }
  const known = new Map(
    (Array.isArray(table.columns) ? (table.columns as ListedColumn[]) : [])
      .filter((column) => typeof column.id === "string")
      .map((column) => [column.id as string, column]),
  );
  for (const name of plan.columns) {
    const column = known.get(name);
    if (!column) {
      return refuse(
        `La table ${plan.tableId} n'a pas de colonne ${name}. Rien n'a été écrit. Lis les colonnes avec list_tables.`,
      );
    }
    const kind = columnKind(column);
    if (kind === "formula") return refuse(GRIST_REFUSALS.formulaColumn(name));
    if (kind === "empty") {
      return refuse(
        `La colonne ${name} est vide et sans type : y écrire en changerait le type, ce qui touche au schéma. Rien n'a été écrit. Demande à la personne de lui donner un type dans Grist.`,
      );
    }
  }
  if (plan.ids) {
    const verification = await verifyUpdate(call, plan, document, table, known);
    return { ...plan, docId, verification };
  }
  const tableRef = table.fields?.tableRef;
  const columns = plan.columns.map((name) => known.get(name)?.fields);
  if (
    !positiveId(document.orgId) ||
    !positiveId(document.workspace) ||
    !positiveId(tableRef) ||
    columns.some((column) => !positiveId(column?.colRef)) ||
    (document.access !== "owners" && document.access !== "editors")
  )
    return refuse(
      "La destination de l'ajout est invérifiable ou en lecture seule. Rien n'a été ajouté.",
    );
  const destinationId = createHash("sha256")
    .update(
      JSON.stringify([
        document.orgId,
        document.workspace,
        document.access,
        docId,
        plan.tableId,
        tableRef,
        columns.map((column) => [column?.colRef, column?.type]),
      ]),
    )
    .digest("hex");
  return { ...plan, docId, destinationId };
}

function isWrite(
  toolName: string,
): toolName is "add_records" | "update_records" {
  return toolName === "add_records" || toolName === "update_records";
}

/**
 * La raison de refuser une écriture avant de la soumettre à la personne, ou null quand elle peut lui
 * être soumise (le magasin la demande avant la carte : `refusalBeforeApproval`, `transport.ts`).
 *
 * Trop d'enregistrements, une colonne de formule, un document hors de l'espace : la personne ne
 * valide jamais ce qui serait refusé ensuite (spec 05). Les lectures ne passent pas par ici : elles
 * n'ont pas de carte à éviter, et `callTool` vérifie leur document.
 */
export async function refusalBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
  timeoutMs: number = GRIST_TIMEOUT_MS,
  connection?: Connection,
): Promise<string | SecretRefusal | null> {
  const result = await prepareWrite(
    toolName,
    args,
    environment,
    timeoutMs,
    connection,
  );
  if (result instanceof GristWriteRefusal) return result.message;
  return result && typeof result !== "string" && "args" in result
    ? null
    : result;
}

/** Le magasin ajoute à la carte uniquement les cellules que le serveur a vérifiées. */
export async function prepareWrite(
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
  timeoutMs: number = GRIST_TIMEOUT_MS,
  connection?: Connection,
  saved?: { verification: unknown; answered: boolean },
): Promise<
  | string
  | SecretRefusal
  | GristWriteRefusal
  | {
      args: Record<string, unknown>;
      organizationId: string;
      gristAddScope?: ApprovalCandidate["gristAddScope"];
    }
  | null
> {
  if (!isWrite(toolName)) return null;
  try {
    const entries = toolName === "update_records" ? "updates" : "rows";
    if (
      Object.keys(args).some(
        (key) => !["docId", "tableId", "columns", entries].includes(key),
      )
    )
      return refuse(
        toolName === "update_records"
          ? UNVERIFIABLE
          : "La proposition d'ajout contient un champ inattendu. Rien n'a été ajouté.",
      );
    const spaces = spacesFor(connection ?? null, environment);
    if (spaces.scoped) writePlan(toolName, args);
    const configuration = await spaceForDocument(
      spaces,
      args,
      timeoutMs,
      "Rien n'a été écrit.",
      connection?.signal,
    );
    const plan = await checkedWrite(
      configuration,
      toolName,
      args,
      timeoutMs,
      connection?.signal,
    );
    if (plan.verification) {
      // Seul le résultat déjà enregistré peut être relu après le changement
      // des cellules. Même lui ne traverse pas un changement de périmètre.
      if (saved && !isDeepStrictEqual(saved.verification, plan.verification)) {
        const previous = saved.verification as Partial<Verification> | null;
        if (!saved.answered) return new GristWriteRefusal(CONFLICT, "conflict");
        if (previous?.perimetre !== plan.verification.perimetre)
          return refuse(CONFLICT);
      }
      return {
        organizationId: gristOrganizationId(configuration),
        args: {
          ...args,
          verification: saved ? saved.verification : plan.verification,
        },
      };
    }
    const organizationId = gristOrganizationId(configuration);
    return {
      args: { ...args, docId: plan.docId },
      organizationId,
      gristAddScope: {
        mode: spaces.scoped ? "services" : "instance",
        organizationId,
        destinationId: plan.destinationId,
      },
    };
  } catch (error) {
    if (error instanceof Stop) {
      // Une consultation ultérieure du reçu ne prouve rien sur l’écriture
      // d’origine, même si la ligne ou l’accès ont disparu depuis.
      const message = saved?.answered
        ? GRIST_RECEIPT_UNAVAILABLE
        : error.message;
      // Un secret : consigné en `sensitive_tool_arguments`, comme sur les autres connecteurs (#144).
      return error.inspection
        ? { message, inspection: error.inspection }
        : message;
    }
    throw error;
  }
}

/**
 * Une valeur lisible dans un résultat : le JSON d'un enregistrement, sur une ligne.
 *
 * Quiconque peut écrire dans le document écrit ces valeurs, et le résultat est lu en Markdown à
 * l'écran (#367, point 5) : un champ `![x](https://…)` y faisait une image, chargée à l'affichage
 * (revue de la PR 366). Le JSON est donc montré dans une zone de code ({@link markdownCode}), où rien
 * ne se lit : le modèle et l'écran lisent le même JSON, que le modèle peut réutiliser tel quel dans
 * une écriture. Chaque chaîne passe d'abord par `cleanText`, la règle de tout ce que le modèle lit
 * (#335) : JSON n'échappe ni un forçage de direction ni une étiquette, qu'une zone de code montrerait
 * comme le reste. Les fins de ligne d'une cellule restent, échappées par JSON (`\n`).
 */
function recordLine(record: { id?: unknown; fields?: unknown }): string {
  const json = JSON.stringify(record.fields ?? {}, (_key, value: unknown) =>
    typeof value === "string" ? cleanText(value) : value,
  );
  return `- id ${String(record.id)}: ${markdownCode(json)}`;
}

/**
 * Un champ court qu'écrit qui a la main sur l'espace Grist (un nom de document, de dossier, le
 * libellé ou le type d'une colonne), tel que le modèle le lit : sur une ligne, sans caractère
 * invisible (`surUneLigne`), sans espace aux deux bouts (#367, point 5).
 */
const champ = (value: unknown): string =>
  typeof value === "string" ? surUneLigne(value).trim() : "";

type Workspace = {
  name?: unknown;
  docs?: { id?: unknown; name?: unknown }[];
  isSupportWorkspace?: boolean;
};

async function workspaces(call: Call): Promise<Workspace[]> {
  const { configuration } = call;
  const answer = await grist(
    call,
    "GET",
    `/orgs/${encodeURIComponent(configuration.org)}/workspaces`,
  );
  if (answer.status === 403 || answer.status === 404) {
    return organizationUnavailable(call);
  }
  if (answer.status >= 400) {
    return vendorRefusal(answer.status, String(answer.body), call);
  }
  if (!Array.isArray(answer.body)) {
    return fail(`Grist a répondu sans la liste des dossiers. ${call.nothing}`);
  }
  return answer.body as Workspace[];
}

/** Cherche l'identifiant dans l'inventaire autorisé avant tout accès au document. */
async function spaceForDocument(
  spaces: Spaces,
  args: Record<string, unknown>,
  timeoutMs: number,
  nothing: string,
  arret?: AbortSignal,
): Promise<GristConfiguration> {
  if (!spaces.scoped) return spaces.configuration;
  const requested = docIdOrRefuse(args, nothing);
  for (const configuration of spaces.configurations) {
    for (const workspace of await workspaces({
      configuration,
      timeoutMs,
      nothing,
      arret,
    })) {
      if (
        !workspace.isSupportWorkspace &&
        Array.isArray(workspace.docs) &&
        workspace.docs.some((doc) => doc.id === requested)
      )
        return configuration;
    }
  }
  return refuse(GRIST_REFUSALS.outsideSpace());
}

async function listDocuments(
  configuration: GristConfiguration,
  timeoutMs: number,
  arret?: AbortSignal,
  limit = MAX_DOCUMENTS,
): Promise<McpCallResult> {
  const call: Call = {
    configuration,
    timeoutMs,
    nothing: "Rien n'a été lu.",
    arret,
  };
  const available = await workspaces(call);
  const scoped = Boolean(configuration.keyVariable);
  const lines: string[] = [];
  const ids: string[] = [];
  let more = false;
  for (const workspace of available) {
    // Le dossier d'exemples de l'organisation de support, que Grist ajoute (voir l'en-tête).
    if (workspace.isSupportWorkspace === true) continue;
    // Le nom d'un dossier, au milieu de la ligne : son Markdown échappé (#367, point 5).
    const folder = markdownText(champ(workspace.name));
    for (const document of Array.isArray(workspace.docs)
      ? workspace.docs
      : []) {
      const id = docIdOf(document.id);
      if (!id) continue;
      if (ids.length >= limit) {
        more = true;
        break;
      }
      ids.push(id);
      // Le nom ouvre l'élément de liste : échappé comme une ligne (#367, point 5).
      const name = champ(document.name);
      const title = name
        ? markdownLine(name)
        : scoped
          ? "(sans titre)"
          : "(untitled)";
      lines.push(
        `- ${title} — docId: ${id} — ${scoped ? "dossier" : "folder"}: ${folder}`,
      );
    }
    if (more) break;
  }
  if (lines.length === 0) {
    return asResult(
      scoped
        ? "Cette organisation Grist ne contient aucun document accessible au compte de service."
        : "The Grist space reserved for this deployment has no document the service account can open.",
    );
  }
  if (more) {
    lines.push(
      scoped
        ? `Les ${limit} premiers documents de cette organisation sont affichés.`
        : `(The first ${limit} documents are listed; the space has more.)`,
    );
  }
  return { ...asResult(lines.join("\n")), identifiers: { docIds: ids } };
}

async function listSpaces(
  spaces: Spaces,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<McpCallResult> {
  if (!spaces.scoped)
    return listDocuments(spaces.configuration, timeoutMs, signal);
  const orgs = spaces.configurations.map((space) => space.org).join(", ");
  const sections = [`Organisations Grist : ${orgs}`];
  const docIds: string[] = [];
  for (const space of spaces.configurations) {
    sections.push(`Organisation Grist ${space.org}`);
    const remaining = MAX_DOCUMENTS - docIds.length;
    if (!remaining) {
      sections.push(`La limite de ${MAX_DOCUMENTS} documents est atteinte.`);
      continue;
    }
    const result = await listDocuments(space, timeoutMs, signal, remaining);
    sections.push(result.text);
    const ids = result.identifiers?.docIds;
    if (Array.isArray(ids)) docIds.push(...ids);
  }
  return {
    ...asResult(sections.join("\n")),
    identifiers: { docIds },
    gristOrganizations: spaces.configurations.map(gristOrganizationId),
  };
}

async function listTables(
  configuration: GristConfiguration,
  args: Record<string, unknown>,
  timeoutMs: number,
  arret?: AbortSignal,
): Promise<McpCallResult> {
  const call: Call = {
    configuration,
    timeoutMs,
    nothing: "Rien n'a été lu.",
    arret,
  };
  const requested = docIdOrRefuse(args, call.nothing);
  const { canonical: docId } = await documentInSpace(call, requested);
  const tables = await tablesOf(call, docId);
  if (tables.length === 0) {
    return {
      ...asResult(`The document ${docId} has no table.`),
      identifiers: { docId },
    };
  }
  const lines: string[] = [];
  for (const table of tables.slice(0, MAX_TABLES)) {
    lines.push(`Table ${String(table.id)}:`);
    for (const column of Array.isArray(table.columns)
      ? (table.columns as ListedColumn[])
      : []) {
      if (typeof column.id !== "string") continue;
      const fields = column.fields ?? {};
      // Le libellé, cité comme un nom de tiers (#367, point 5) ; le type, échappé.
      const written = champ(fields.label);
      const label =
        written !== "" && written !== column.id
          ? ` ${citationMarkdown(written)}`
          : "";
      const type = markdownText(champ(fields.type)) || "?";
      const kind = columnKind(column);
      const said =
        kind === "formula"
          ? "formula, never written"
          : kind === "empty"
            ? "empty column with no type yet, never written"
            : "data";
      lines.push(`- ${column.id}${label} — type: ${type} — ${said}`);
    }
  }
  if (tables.length > MAX_TABLES) {
    lines.push(
      `(The first ${MAX_TABLES} tables are listed; the document has more.)`,
    );
  }
  return { ...asResult(lines.join("\n")), identifiers: { docId } };
}

/** Le filtre de `read_records` : des colonnes et des listes de valeurs exactes. */
function filterOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const refusal =
    'filter doit associer des identifiants de colonnes à des listes de valeurs exactes : {"Statut": ["Ouvert"]}. Rien n\'a été lu.';
  if (typeof value !== "object" || Array.isArray(value)) return refuse(refusal);
  const entries = Object.entries(value as Record<string, unknown>);
  for (const [column, values] of entries) {
    if (!columnIdOf(column) || !Array.isArray(values)) return refuse(refusal);
    for (const item of values) {
      if (
        item !== null &&
        typeof item !== "string" &&
        typeof item !== "number" &&
        typeof item !== "boolean"
      )
        return refuse(refusal);
    }
  }
  return entries.length === 0 ? null : JSON.stringify(value);
}

/** Le tri de `read_records` : des identifiants de colonnes, `-` devant pour l'ordre décroissant. */
function sortOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const refusal =
    "sort doit être une liste d'identifiants de colonnes, avec \"-\" devant pour l'ordre décroissant. Rien n'a été lu.";
  if (!Array.isArray(value)) return refuse(refusal);
  for (const item of value) {
    if (typeof item !== "string" || !columnIdOf(item.replace(/^-/, "")))
      return refuse(refusal);
  }
  return value.length === 0 ? null : value.join(",");
}

async function readRecords(
  configuration: GristConfiguration,
  args: Record<string, unknown>,
  timeoutMs: number,
  arret?: AbortSignal,
): Promise<McpCallResult> {
  const call: Call = {
    configuration,
    timeoutMs,
    nothing: "Rien n'a été lu.",
    arret,
  };
  const requested = docIdOrRefuse(args, call.nothing);
  const tableId = tableIdOrRefuse(args, call.nothing);
  const filter = filterOf(args.filter);
  const sort = sortOf(args.sort);
  const { canonical: docId } = await documentInSpace(call, requested);
  const answer = await grist(
    call,
    "GET",
    `/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/records`,
    {
      // Un de plus que ce qui est rendu : c'est ainsi que le résultat sait s'il y en a d'autres.
      query: {
        limit: String(MAX_RECORDS_READ + 1),
        ...(filter ? { filter } : {}),
        ...(sort ? { sort } : {}),
      },
    },
  );
  if (answer.status === 404) {
    return fail(
      `Grist ne connaît pas la table ${tableId} dans ce document. Rien n'a été lu. Lis les tables avec list_tables.`,
    );
  }
  if (answer.status >= 400) {
    return vendorRefusal(answer.status, String(answer.body), call);
  }
  const records = (answer.body as { records?: unknown } | null)?.records;
  if (!Array.isArray(records)) {
    return fail("Grist a répondu sans les enregistrements. Rien n'a été lu.");
  }
  const shown = (records as { id?: unknown; fields?: unknown }[]).slice(
    0,
    MAX_RECORDS_READ,
  );
  const lines = [
    `Table ${tableId} of document ${docId}: ${shown.length} record${shown.length === 1 ? "" : "s"}.`,
    ...shown.map(recordLine),
  ];
  if (records.length > MAX_RECORDS_READ) {
    lines.push(
      `(There are more records than these ${MAX_RECORDS_READ}: narrow the filter, or sort differently, to read the others.)`,
    );
  }
  return {
    ...asResult(lines.join("\n")),
    identifiers: { docId, tableId },
  };
}

// #1191 : ne jamais considérer la liste fournie à l'entrée dans le
// transport comme une autorisation d'écrire. Seule la relecture du
// magasin compte, y compris si une autre organisation reste accessible.
async function currentServices(connection: Connection, timeoutMs: number) {
  if (!connection.reloadGristServices) return null;
  const signal = delaiOuArret(timeoutMs, connection.signal);
  if (signal.aborted) return null;
  const stop = Promise.withResolvers<null>();
  const cancel = () => stop.resolve(null);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const services = await Promise.race([
      connection.reloadGristServices(),
      stop.promise,
    ]);
    return !signal.aborted && Array.isArray(services) ? services : null;
  } catch {
    // Ne jamais reprendre le détail d'une erreur de l'annuaire.
    return null;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// #1191 : une erreur de lecture dans la préparation garde la forme attendue
// par les appelants du transport. Seul le magasin reçoit cette preuve interne
// de non-envoi, qui ne peut pas provenir du JSON de Grist.
const blockedBeforeSend = Symbol("Grist write blocked before dispatch");

export function isBlockedGristWrite(result: Pick<McpCallResult, "isError">) {
  return result.isError && Object.hasOwn(result, blockedBeforeSend);
}

async function writeRecords(
  configuration: GristConfiguration,
  toolName: "add_records" | "update_records",
  args: Record<string, unknown>,
  timeoutMs: number,
  connection: Connection,
  environment: Environment,
  scoped: boolean,
  onSend: () => void,
): Promise<McpCallResult> {
  const { signal: arret, gristAddScope: addScope } = connection;
  const plan = await checkedWrite(
    configuration,
    toolName,
    args,
    timeoutMs,
    arret,
  );
  // Après les métadonnées et la lecture éventuelle de la ligne, relire
  // les droits et la configuration. Aucune attente entre cette vérification
  // et le départ du POST ou PUT. Une écriture partie va à son terme (#379).
  const services = scoped ? await currentServices(connection, timeoutMs) : null;
  if (arret?.aborted)
    throw new GristWriteRefusal(phraseAppelArrete("Grist"), "blocked");
  const current = gristDeploymentFor(environment);
  const permitted = scoped
    ? current?.mode === "services" &&
      services &&
      gristForServices(current, services).some((space) =>
        isDeepStrictEqual(space, configuration),
      )
    : current?.mode === "instance" &&
      isDeepStrictEqual(current.configuration, configuration);
  if (!permitted)
    throw new GristWriteRefusal(
      "Impossible de confirmer les droits sur l'organisation Grist de cette demande. Rien n'a été écrit.",
      "blocked",
    );
  const call: Call = {
    configuration,
    timeoutMs,
    nothing:
      "Rien ne dit que l'écriture a eu lieu : relis les enregistrements avant de réessayer.",
    arret,
  };
  const records = recordsOf(plan);
  const path = `/docs/${encodeURIComponent(plan.docId)}/tables/${encodeURIComponent(plan.tableId)}/records`;
  if (plan.ids) {
    const id = plan.ids[0];
    const verification = plan.verification;
    if (!verification || !isDeepStrictEqual(args.verification, verification))
      throw new GristWriteRefusal(CONFLICT, "conflict");
    const require = {
      id,
      ...Object.fromEntries(
        verification.cellules.map((cell) => [cell.colonne, cell.avant]),
      ),
    };
    const body = { records: [{ require, fields: records[0].fields }] };
    const inspection = inspectToolArguments(body);
    if (!inspection.safe) return refuse(GRIST_SECRET_REFUSAL);
    if (arret?.aborted) return fail(phraseAppelArrete("Grist"));
    const uncertain =
      "La mise à jour dans Grist reste à vérifier. Ne la relance pas. Demande à la personne de contrôler la ligne dans Grist.";
    onSend();
    const answer = await grist(call, "PUT", path, {
      body,
      write: true,
      query: { noadd: "true", onmany: "none", noparse: "true" },
    }).catch(() => null);
    // Le serveur peut avoir appliqué le PUT avant une coupure, une réponse
    // illisible ou l’expiration du délai. Même règle que pour un reçu ambigu.
    if (!answer) return fail(uncertain);
    // Aucun détail du fournisseur au registre : il peut reprendre les valeurs de require.
    if (answer.status === 403)
      throw new GristWriteRefusal(
        "Grist refuse la mise à jour protégée avec les droits actuels. Demande à la personne de vérifier la ligne dans Grist et de la modifier elle-même.",
        "blocked",
      );
    const receipt = answer.body as {
      recordIds?: unknown;
      addRecordIds?: unknown;
      updateRecordIds?: unknown;
    } | null;
    if (answer.status !== 200 || !isDeepStrictEqual(receipt?.addRecordIds, []))
      return fail(uncertain);
    if (
      isDeepStrictEqual(receipt?.recordIds, [[]]) &&
      isDeepStrictEqual(receipt?.updateRecordIds, [])
    )
      throw new GristWriteRefusal(CONFLICT, "unmatched");
    if (
      !isDeepStrictEqual(receipt?.recordIds, [[id]]) ||
      !isDeepStrictEqual(receipt?.updateRecordIds, [[id]])
    )
      return fail(uncertain);

    // Après le PUT, la réponse d’une lecture ne peut plus affirmer que rien
    // n’a été écrit. La relecture du reçu fait partie de l'écriture déjà
    // partie, même si le tour est arrêté. Les valeurs relues ne sortent pas.
    const relecture = await checkedWrite(
      configuration,
      toolName,
      args,
      timeoutMs,
    ).catch(() => null);
    const attendu = {
      perimetre: verification.perimetre,
      cellules: verification.cellules.map((cell) => ({
        ...cell,
        avant: cell.apres,
      })),
    };
    if (!isDeepStrictEqual(relecture?.verification, attendu))
      return fail(uncertain);
    return confirmedUpdate({
      ...asResult(
        `Updated 1 record in table ${plan.tableId} of document ${plan.docId}: id ${id}.`,
      ),
      identifiers: {
        docId: plan.docId,
        tableId: plan.tableId,
        recordIds: [String(id)],
      },
    });
  }
  // L'alias a pu changer depuis l'accord, même si les services et l'URL
  // sont restés identiques. Ne jamais suivre sa nouvelle destination.
  if (
    addScope &&
    (plan.verification || addScope.destinationId !== plan.destinationId)
  )
    throw new GristWriteRefusal(
      "Le document de destination a changé. Rien n'a été ajouté.",
      "blocked",
    );
  onSend();
  const answer = await grist(call, "POST", path, {
    body: { records },
    write: true,
  });
  if (answer.status >= 400) {
    return vendorRefusal(answer.status, String(answer.body), call);
  }
  const created = (answer.body as { records?: unknown } | null)?.records;
  const ids = Array.isArray(created) ? created.map((record) => record?.id) : [];
  if (answer.status !== 200 || !validAddedIds(ids, records.length))
    return fail(
      "Grist n'a pas confirmé chaque ligne. Vérifie les ajouts dans Grist avant toute nouvelle tentative.",
    );
  return confirmedAddition(
    {
      ...asResult(
        `Added ${ids.length} record${ids.length === 1 ? "" : "s"} to table ${plan.tableId} of document ${plan.docId}: id ${ids.join(", ")}.`,
      ),
      identifiers: {
        docId: plan.docId,
        tableId: plan.tableId,
        recordIds: ids.map(String),
      },
    },
    ids,
  );
}

/**
 * Un appel d'outil. Escouade (#379) : arrêté avec le tour, il ne part pas ; une lecture en cours est
 * coupée, celles d'avant une écriture comprises, et l'écriture partie va à son terme
 * (`arret-des-appels.ts`). Un refus reste un refus.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
  timeoutMs: number = GRIST_TIMEOUT_MS,
): Promise<McpCallResult> {
  return await avecArret(
    connection.signal,
    "Grist",
    !isWrite(toolName),
    () => appeler(connection, toolName, args, environment, timeoutMs),
    (error) => error instanceof PluginRefusedError,
  );
}

async function appeler(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment,
  timeoutMs: number,
): Promise<McpCallResult> {
  const arret = connection.signal;
  let preparing = isWrite(toolName);
  try {
    const spaces = spacesFor(connection, environment);
    if (toolName === "list_documents")
      return await listSpaces(spaces, timeoutMs, arret);
    if (
      toolName === "list_tables" ||
      toolName === "read_records" ||
      isWrite(toolName)
    ) {
      if (spaces.scoped && isWrite(toolName)) writePlan(toolName, args);
      if (spaces.scoped && toolName === "read_records") {
        tableIdOrRefuse(args, "Rien n'a été lu.");
        filterOf(args.filter);
        sortOf(args.sort);
      }
      const configuration = await spaceForDocument(
        spaces,
        args,
        timeoutMs,
        isWrite(toolName) ? "Rien n'a été écrit." : "Rien n'a été lu.",
        arret,
      );
      const addScope = connection.gristAddScope;
      if (
        toolName === "add_records" &&
        addScope &&
        (addScope.mode !== (spaces.scoped ? "services" : "instance") ||
          addScope.organizationId !== gristOrganizationId(configuration))
      )
        throw new GristWriteRefusal(
          "L'organisation de destination a changé. Rien n'a été ajouté.",
          "blocked",
        );
      const result =
        toolName === "list_tables"
          ? await listTables(configuration, args, timeoutMs, arret)
          : toolName === "read_records"
            ? await readRecords(configuration, args, timeoutMs, arret)
            : await writeRecords(
                configuration,
                toolName,
                args,
                timeoutMs,
                connection,
                environment,
                spaces.scoped,
                () => {
                  preparing = false;
                },
              );
      return spaces.scoped
        ? {
            ...result,
            gristOrganizations: [gristOrganizationId(configuration)],
          }
        : result;
    }
    return {
      text: `Grist has no tool called ${toolName}.`,
      isError: true,
      truncated: false,
    };
  } catch (error) {
    if (error instanceof Stop) {
      if (preparing && error.refusal)
        throw new GristWriteRefusal(error.message, "blocked");
      if (error.refusal) throw new PluginRefusedError(error.message, null);
      return {
        text: error.message,
        isError: true,
        truncated: false,
        ...(preparing ? { [blockedBeforeSend]: true } : {}),
        ...error.passager,
      };
    }
    throw error;
  }
}
