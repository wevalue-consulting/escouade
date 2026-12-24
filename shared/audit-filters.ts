/**
 * The filters a question about the audit trail becomes, and the query string they travel as.
 *
 * One shape for three readers: the model's answer is checked against it on the server, the Audit page
 * draws it as chips, and `GET /api/admin/audit-events` reads the query string it turns into. Each
 * filter narrows the rows (they are joined with AND), and the values inside one filter are
 * alternatives (joined with OR), the way `eventType` has always taken several.
 */

/** What an action does, as the boundary sees it (`intent` in `server/src/computer/policy.ts`). */
export const AUDIT_INTENTS = [
  "activate",
  "type",
  "unreadable_key",
  "navigate",
  "read",
  "read_file",
  "download_file",
  "write_file",
  "list_files",
  "run_command",
  "read_tool",
  "write_tool",
] as const;

export type AuditIntent = (typeof AUDIT_INTENTS)[number];

/** Each intent in words, for a chip and for the model reading the filters back. */
export const AUDIT_INTENT_WORDS: Record<AuditIntent, string> = {
  activate: "Press a button or link",
  type: "Type or press a key",
  unreadable_key: "Press an unreadable key combination",
  navigate: "Open a page",
  read: "Scroll or read a page",
  read_file: "Read a file",
  download_file: "Download a file",
  write_file: "Save a file",
  list_files: "List files",
  run_command: "Run a command",
  read_tool: "App call that reads",
  write_tool: "App call that changes something",
};

export const AUDIT_EFFECTS = ["read", "write"] as const;
export type AuditEffect = (typeof AUDIT_EFFECTS)[number];

export const AUDIT_EFFECT_WORDS: Record<AuditEffect, string> = {
  read: "Reads",
  write: "Changes something",
};

/** The `mcp.call_*` rows: an app's tool call, with its app, tool and effect in the payload. */
export const APP_CALL_EVENT_TYPES = [
  "mcp.call_succeeded",
  "mcp.call_failed",
  "mcp.call_rejected",
] as const;

/** The rows the boundary refused, each naming the rule that refused it in `decision.rule`. */
export const RULE_REFUSAL_EVENT_TYPES = [
  "computer.action_refused",
  "mcp.call_rejected",
] as const;

/**
 * Escouade (#354) : les lignes d'un type que leur payload range à part, demandées comme un type.
 *
 * POURQUOI. Les vues du registre (« Sans suite », le résultat « Non abouti ») demandent au serveur
 * une liste de types : une ligne dont seul le payload dit qu'elle n'a pas abouti n'y entrait pas.
 * Une déconnexion dont la révocation chez le fournisseur a échoué (`mcp.account_disconnected` avec
 * `revocationFailure`, #75, #341) était dite « Non abouti » sur sa ligne et absente de la vue.
 *
 * COMMENT. Une variante a un nom de la forme `<type>:<variante>`, qui voyage dans `eventType` et
 * `excludeEventType` comme un type, et que les listes des vues portent comme un type
 * (`DID_NOT_HAPPEN_EVENT_TYPES`, `app/src/lib/audit/outcome.ts`). Ce qui la définit est écrit ici une
 * fois : le navigateur le lit par {@link rowIsAuditVariant}, le serveur en tire sa condition SQL
 * (`server/src/audit.ts`), et `audit-sans-suite.integration.test.ts` tient les deux ensemble. Une liste
 * fermée : un nom qui n'y est pas reste un type, qui ne désigne aucune ligne.
 *
 * Escouade (#364) : une variante peut aussi demander des valeurs. Les actions sur un dossier de
 * l'ordinateur de la personne inscrites avant d'être celles d'un ordinateur sont des lignes
 * `configuration.changed`, dont le payload dit l'opération et son issue (`change:
 * host_access_tool_call`, `outcome`). Dites « Refusé » ou « Non abouti » sur leur ligne, elles
 * n'étaient dans aucune vue, filtrées par type : le registre ne se réécrit pas, ces trois variantes
 * les y mettent.
 */
export type AuditEventVariant = {
  /** Le type des lignes. */
  eventType: string;
  /** Le champ du payload qui la distingue : présent, et une chaîne. */
  stringField?: string;
  /**
   * Escouade (#364) : des champs du payload et, pour chacun, les valeurs qui font la variante. Le
   * champ est présent, c'est une chaîne, et elle est l'une de ces valeurs.
   */
  values?: Readonly<Record<string, readonly string[]>>;
};

/** Escouade (#364) : le payload d'une action sur un dossier inscrite avant #42 (`legacyFolderAction`). */
const ANCIENNE_ACTION_DE_DOSSIER = { change: ["host_access_tool_call"] };

/** Les variantes, par nom. Une `Map`, comme partout où la clé vient d'ailleurs. */
export const AUDIT_EVENT_VARIANTS: ReadonlyMap<string, AuditEventVariant> =
  new Map([
    [
      "mcp.account_disconnected:revocation_failed",
      {
        eventType: "mcp.account_disconnected",
        stringField: "revocationFailure",
      },
    ],
    /*
     * Escouade (#464) : le jeton d'une personne qu'un administrateur a révoqué au coffre, et que le
     * fournisseur n'a pas révoqué (`revocationFailure`) : il peut y rester valable.
     */
    [
      "credential.revoked:revocation_failed",
      {
        eventType: "credential.revoked",
        stringField: "revocationFailure",
      },
    ],
    // Escouade (#364) : les anciennes actions sur un dossier, toutes, puis refusées, puis sans suite.
    [
      "configuration.changed:host_access",
      {
        eventType: "configuration.changed",
        values: ANCIENNE_ACTION_DE_DOSSIER,
      },
    ],
    [
      "configuration.changed:host_access_refused",
      {
        eventType: "configuration.changed",
        values: { ...ANCIENNE_ACTION_DE_DOSSIER, outcome: ["refused"] },
      },
    ],
    [
      "configuration.changed:host_access_did_not_happen",
      {
        eventType: "configuration.changed",
        values: {
          ...ANCIENNE_ACTION_DE_DOSSIER,
          outcome: ["failed", "stopped"],
        },
      },
    ],
  ]);

/** La variante de ce nom, ou undefined quand c'est un simple type. */
export function auditEventVariant(name: string): AuditEventVariant | undefined {
  return AUDIT_EVENT_VARIANTS.get(name);
}

/** Vrai quand la ligne est de la variante de ce nom : le même critère que la condition du serveur. */
export function rowIsAuditVariant(
  name: string,
  row: { eventType: string; payload?: Record<string, unknown> },
): boolean {
  const variant = auditEventVariant(name);
  if (variant === undefined || row.eventType !== variant.eventType)
    return false;
  if (
    variant.stringField !== undefined &&
    typeof row.payload?.[variant.stringField] !== "string"
  )
    return false;
  return Object.entries(variant.values ?? {}).every(([field, allowed]) => {
    const value = row.payload?.[field];
    return typeof value === "string" && allowed.includes(value);
  });
}

/**
 * Escouade (#945) : ce qui lance un tour que personne ne suit, dans l'ordre du menu « Lancé par ».
 * Une seule liste pour trois lecteurs, qui ne doivent pas se contredire : la vue « Sans témoin » de
 * la page du registre (`app/src/lib/audit/outcome.ts`), la couleur d'avertissement de sa colonne
 * « Lancé par » (`StartedByCell`), et la consigne d'une question au registre
 * (`server/src/audit-ask.ts`).
 *
 * La consultation entre collègues IA en est, comme le relais (arbitrage du pilote, #945). Son tour
 * tourne comme ce qui a lancé la demande (`server/src/agents/run-mode.ts`), une personne dans sa
 * conversation ou une tâche programmée sans elle, et la ligne du registre ne garde pas cette origine
 * (`initiatorColumns`, `server/src/audit.ts`) : on ne peut pas les séparer, et le registre que lit le
 * RSSI prend le cas prudent.
 */
export const UNATTENDED_INITIATOR_KINDS = [
  "routine",
  "handoff",
  "consultation",
  "responsibility",
  "memory",
] as const;

/** Whether a row's `initiatorKind` is one nobody watches ({@link UNATTENDED_INITIATOR_KINDS}). */
export function startedUnattended(initiatorKind: string | undefined): boolean {
  return (UNATTENDED_INITIATOR_KINDS as readonly string[]).includes(
    initiatorKind ?? "",
  );
}

export type AuditFilters = {
  /** Event types, any of them. */
  eventType?: string[];
  /** One Bot: what it did and what was done to it, as the `bot` parameter has always read. */
  bot?: string;
  /** One person, by user id: whose authority the rows ran on. */
  actorUserId?: string;
  /** What started the run, any of them: `person`, `routine`, `handoff` and the rest. */
  initiatorKind?: string[];
  /** Apps, by {@link appKey}: an app's tool calls, whichever broker it came through. */
  app?: string[];
  /** Tools, by the name the trail records (`GMAIL_SEND_EMAIL`), any of them. */
  tool?: string[];
  /** An app call that only reads, or one that changes something. */
  effect?: AuditEffect;
  /** What an action did, any of them. */
  intent?: AuditIntent[];
  /** The boundary rule that refused it, exactly as written. One, because a rule can hold commas. */
  rule?: string;
  /** After this moment, ISO 8601. */
  from?: string;
  /** Before this moment, ISO 8601. */
  to?: string;
  /**
   * Escouade (#83) : une chaîne, tout ce qu'une demande de l'agent a déclenché (consultations,
   * relais, actions, validations). Un identifiant, que l'écran pose depuis une entrée du registre.
   */
  chaine?: string;
};

/** The filters in the order a chip row and a reading list them. */
export const AUDIT_FILTER_KEYS = [
  "bot",
  "actorUserId",
  "initiatorKind",
  "eventType",
  "app",
  "tool",
  "effect",
  "intent",
  "rule",
  "from",
  "to",
  "chaine",
] as const satisfies readonly (keyof AuditFilters)[];

export type AuditFilterKey = (typeof AUDIT_FILTER_KEYS)[number];

const LISTS = new Set<AuditFilterKey>([
  "eventType",
  "initiatorKind",
  "app",
  "tool",
  "intent",
]);

/** Whether the filters narrow anything at all. */
export function hasAuditFilters(filters: AuditFilters): boolean {
  return AUDIT_FILTER_KEYS.some((key) => {
    const value = filters[key];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
}

/**
 * The filters as query parameters, in a stable order, so one set of filters is one cache entry.
 * Empty filters leave no parameter behind.
 */
export function auditFilterParams(filters: AuditFilters): [string, string][] {
  const params: [string, string][] = [];
  for (const key of AUDIT_FILTER_KEYS) {
    const value = filters[key];
    if (Array.isArray(value)) {
      if (value.length > 0) params.push([key, value.join(",")]);
    } else if (typeof value === "string" && value !== "") {
      params.push([key, value]);
    }
  }
  return params;
}

/** The filters read back from a query string, the way the server reads them. */
export function auditFiltersFromParams(params: URLSearchParams): AuditFilters {
  const filters: AuditFilters = {};
  for (const key of AUDIT_FILTER_KEYS) {
    const raw = params.get(key);
    if (raw === null || raw.trim() === "") continue;
    if (LISTS.has(key)) {
      const values = raw
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      if (values.length > 0) (filters as Record<string, unknown>)[key] = values;
    } else {
      (filters as Record<string, unknown>)[key] = raw;
    }
  }
  return filters;
}

const BROKERS = /^(composio|arcade)-/i;

/**
 * An app, however the trail spells its server: `composio-gmail`, `arcade-Gmail` and `gmail` are all
 * `gmail`, and `google-drive`, `googledrive` and `composio-google_drive` are all `googledrive`.
 *
 * The broker an app came through is how it was connected, not which app it is, and the person asking
 * "what did Bots do in Gmail" means every one of them. The same normalisation runs in SQL in
 * `server/src/audit-filters.ts`; a test holds the two together.
 */
export function appKey(server: string): string {
  return server
    .replace(BROKERS, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}
