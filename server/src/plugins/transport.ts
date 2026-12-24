import type { ApprovalCandidate } from "../approvals/types";
import * as albertCollections from "./albert-collections";
import * as arcade from "./arcade";
import * as builtinRoutines from "./builtin-routines";
import * as caldav from "./caldav";
import * as composio from "./composio";
import type { ToolArgumentInspection } from "./content-governance";
import * as donneesOuvertes from "./donnees-ouvertes";
import type { SaveFileToComputer } from "./fichier-ordinateur";
import * as driveRest from "./google-drive-rest";
import * as grist from "./grist";
import * as laSuiteDocs from "./lasuite-docs";
import * as laSuiteDrive from "./lasuite-drive";
import * as legifrance from "./legifrance";
import type { ListedTool, McpCallResult } from "./mcp";
import * as mcp from "./mcp";
import * as messagerie from "./messagerie";
import * as microsoftGraph from "./microsoft-graph";
import type { SourceServiceScope } from "./plugin-store/source-scopes";
import * as searxng from "./searxng";

/**
 * Escouade (#1415) : la réponse de {@link VendorTransport.accountOf}. Les adresses du compte, null
 * quand le fournisseur ne les dit pas, ou `unknown_to_vendor` quand il refuse (401) le jeton d'accès
 * que l'échange du code vient de rendre : le fournisseur d'identité l'a délivré à la personne, et le
 * service ne la connaît pas encore. Fichiers ne crée le compte d'une personne qu'à sa première visite
 * dans son interface, et Docs de même. Docs (#1431) et Fichiers (#1415) le rendent ; le retour le
 * traite comme un compte inconnu, et seule la phrase lue par la personne change (`account-check.ts`).
 */
export type AccountOfAnswer = readonly string[] | null | "unknown_to_vendor";

/**
 * How this deployment reaches one vendor: which protocol, from the kind `./access` resolved.
 *
 * WHY THIS EXISTS. Every connector used to be MCP, so "the transport" was an import. Google's Drive
 * MCP server turned out to be gated behind a developer preview, and the same product's ordinary REST
 * API is generally available — so one vendor needed a second way in, and a second way in wants a
 * seam rather than a branch at each call site.
 *
 * The interface STARTED as MCP's OWN: `listTools` and `callTool`, the two functions {@link ./mcp}
 * already exported, with the shapes it already used. That direction matters. Had the REST adapter
 * been given its own interface with MCP adapted to fit, MCP would have become a special case of a
 * shape invented for Drive. As it is, MCP is the contract the adapters conform to, which is why
 * swapping Drive back is one field on one catalogue entry and not a refactor.
 *
 * What has been added since is a SUPERSET of that shape rather than a departure from it, so an
 * MCP-shaped implementation still satisfies the seam unchanged. `listTools` answers `ListedTool[]`,
 * which is `McpTool` plus fields describing what a listing said about an action; the connection
 * carries an `actorId` and a `botId` for the transports whose authorization is the actor rather
 * than a credential; and one reserved key on `args` hands a transport the recorded version of the
 * action being called. Every addition is OPTIONAL, and that is what keeps an MCP-shaped
 * implementation an implementation of this interface rather than an exception to it.
 *
 * This paragraph used to say those fields were ones "a broker publishes and an MCP server does
 * not", and that `mcp.ts` therefore read none of them. Both were false: the MCP specification
 * defines `annotations.destructiveHint`, servers do publish it, and `mcp.ts` was dropping it — so a
 * tool a vendor declared destructive classified as a read wherever a curated write list omitted it.
 * `mcp.ts` now reads that hint, and deliberately does not read `readOnlyHint`, because a hint may
 * narrow what a Bot may do and may never widen it. The effect column is therefore not one
 * transport's vocabulary; it is what any listing was willing to say.
 *
 * There are exactly two call sites in the whole system — the tool listing and the tool call — and
 * both take a transport from here. Nothing else reads a `TransportKind` at all: the OAuth flow,
 * the grants, the policy engine and the audit trail are written without one. Whose credential a
 * row goes out on is a SEPARATE axis — `./access`'s `CredentialSource` — and that one is NOT
 * protocol-blind, since the brokered branch of the credential selection looks a person's
 * connection up in `composio_connections` by name. Read the blindness as a claim about this union
 * and not about the store.
 */
export type VendorTransport = {
  /**
   * Whether discovering the tool list needs somebody's credential.
   *
   * True for MCP, where the list is an answer from a remote server that will not give it up
   * unauthenticated. False whenever no credential has to be SELECTED for the listing: either
   * because the list is this code, as it is for Drive and Routines, or because the transport
   * already holds the one key it lists on and never receives it through the connection, as
   * Composio does — a broker publishes an action's schema to anybody who asks with the
   * deployment's own key.
   *
   * It is on the transport rather than assumed by the caller because getting it wrong is a whole
   * broken setup flow. Assumed true, an administrator configuring Drive was sent to their own
   * settings page to connect a personal account, purely so a token could be minted, passed to a
   * function that ignores it, and discarded — then sent back to press refresh. Nothing about that
   * sequence hinted that the middle step was doing no work.
   */
  listNeedsCredential: boolean;
  /**
   * Whether the tool list is this deployment's own code rather than a vendor's answer, as it is for
   * Routines and Drive. Such a list is brought up to date at every start (`refreshOwnListings`),
   * because the copy saved when the app was added belongs to whichever build added it. Absent for a
   * list somebody else publishes, which only a Refresh replaces.
   */
  listIsThisCode?: boolean;
  listTools(connection: {
    url: string;
    token?: string;
    /** Where `token` goes when the vendor does not read `Authorization`; only MCP reads it. */
    tokenHeader?: string;
    /**
     * Declared by the shared connection shape, and never supplied on THIS path.
     *
     * `refreshTools` is the only caller of `listTools` in the system, and it passes `{url, token}`.
     * No implementation here even accepts either field: `builtin-routines` takes no argument at
     * all, Composio takes only `url`, and MCP and Drive take `{url, token}`. So a transport that
     * read one would read `undefined` every time, and nothing on the listing path may be
     * authorized by them.
     *
     * The actor is the authorization on the CALLING path instead — see {@link callTool} below,
     * where Routines and Composio each refuse a run attributed to nobody. Listing is not
     * somebody's: it is what this deployment offers everybody. A list that insisted on an actor
     * would be asked without one, store zero tools, and leave the vendor advertising nothing to
     * anybody.
     */
    actorId?: string;
    botId?: string;
  }): Promise<ListedTool[]>;
  callTool(
    connection: {
      /** Périmètre vérifié pour la personne de cet appel. */
      sourceService?: SourceServiceScope;
      gristServices?: readonly string[];
      reloadGristServices?: () => Promise<readonly string[]>;
      gristAddScope?: ApprovalCandidate["gristAddScope"];
      saveFileToComputer?: SaveFileToComputer;
      url: string;
      token?: string;
      tokenHeader?: string;
      /**
       * Who this call is for, and which Bot is making it.
       *
       * Ignored where a CREDENTIAL is the authorization: MCP and Drive answer to a token, and whose
       * it is was settled before the connection was built, so neither module's `Connection` type
       * carries these at all. Read where the ACTOR is the authorization: Routines acts on this
       * deployment's own tables, and Composio opens one person's account with a key the deployment
       * holds for everybody, so both refuse a run attributed to nobody rather than run it as
       * somebody. A routine is somebody's; so is a mailbox.
       *
       * They come off the connection, which the call path derives from the session, and are never
       * read out of `args`. A model that could name either could schedule work as another person or
       * read another person's mail.
       */
      actorId?: string;
      /** #1286. Adresse contrôlée par le transport de messagerie avant écriture. */
      mailSender?: string;
      /** The Bot the run belongs to. A routine runs as its Bot, which is never a name a model supplies. */
      botId?: string;
      /**
       * The thread of the run making the call, when it runs in one. Read by Routines only, as the
       * conversation a routine asked for "here" posts into, and checked there against the actor's
       * own conversations. Like the two above it, it comes from the run and never from `args`.
       */
      threadId?: string;
      /**
       * Which of the person's accounts at the app the call runs in, where the vendor tells them
       * apart by an id (Composio's connected account id). Picked by the call path from the person's
       * own accounts and never from `args`. Absent runs in whichever account the vendor holds for
       * the person, which is what every call did before a person could hold two.
       */
      accountId?: string;
      /**
       * Escouade (#317) : le signal d'abandon de l'appel, celui du tour qui le fait (le bouton Stop
       * l'abaisse). Lu par la messagerie : une demande qui attend sa place sort de la file, une
       * lecture de message en cours ferme sa connexion. Escouade (#379) : lu aussi par Microsoft 365,
       * Docs, Fichiers, Google Drive, les collections Albert, Grist et SearXNG
       * (`arret-des-appels.ts`) : un appel arrêté ne part pas, une lecture en cours est coupée, une
       * écriture partie va à son terme. Absent, l'appel va à son terme, comme avant. Les autres
       * transports (MCP, Composio, Arcade, Routines) ne le lisent pas.
       */
      signal?: AbortSignal;
    },
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult>;
  /**
   * Escouade (#74) : les adresses du compte auquel ce jeton appartient, selon le fournisseur, ou null
   * quand il ne le dit pas. Demandé au retour d'un consentement, avec le jeton d'accès que l'échange
   * du code vient de rendre, avant que le jeton de rafraîchissement ne soit rangé : un compte qui
   * n'est pas celui de la personne d'Escouade est refusé (`./account-check`).
   *
   * Par le chemin d'appel du transport lui-même (hôte épinglé, aucune redirection suivie, délai) :
   * aucun nouvel hôte n'est appelé. Docs et Google Drive l'ont. Absent pour un transport qui ne sait
   * pas le dire ; l'entrée n'est alors pas vérifiée, sauf une entrée MCP qui nomme son outil
   * (`CatalogueEntry.accountTool`, Notion), et `oauth-callback-account.test.ts` tient la liste des
   * entrées non vérifiées.
   */
  accountOf?(connection: {
    url: string;
    token: string;
  }): Promise<AccountOfAnswer>;
  /**
   * Escouade : la raison de refuser cet appel AVANT de le soumettre à la personne, ou null quand il
   * peut l'être. Demandée par le magasin juste avant la carte de validation, après la règle et
   * l'inspection des arguments ; absente pour un transport qui n'a rien à vérifier là.
   *
   * Pour ce que seul le fournisseur sait et que la personne ne doit jamais valider pour rien : Grist
   * y refuse une écriture dans une colonne de formule, un document hors de l'espace réservé, ou plus
   * d'enregistrements que la carte n'en montre (spec 05). Le transport le vérifie de nouveau au
   * moment d'écrire : ce qui a changé pendant que la carte attendait est refusé là.
   *
   * Une chaîne est consignée au registre en `before_approval`. Un {@link SecretRefusal} est le refus
   * d'un secret que l'inspection des arguments ne voit que sous la forme envoyée au fournisseur
   * (Grist : une colonne `password` qui porte une valeur) : il est consigné en
   * `sensitive_tool_arguments`, comme le même refus sur les autres connecteurs (#144).
   */
  refusalBeforeApproval?(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<string | SecretRefusal | null>;
  /**
   * Escouade (#73) : ce que la carte doit montrer et que seul le fournisseur sait, lu avec le compte
   * de la personne avant la carte. Rend les arguments que l'appel porte désormais (la carte, la règle
   * et le transport voient les mêmes), un refus quand la lecture échoue, ou null quand l'outil n'a
   * rien à lire. Docs y lit le document parent d'une création (`lasuite-docs.ts`), Fichiers le dossier
   * d'un dépôt (`lasuite-drive.ts`).
   *
   * `connection` n'est ouverte qu'à la demande : un outil sans lecture ne coûte ni jeton ni réseau.
   * Le refus est consigné au registre en `before_approval_read` ; #1439 : pour une création Docs
   * validée, relue à sa reprise, en `after_approval_read`. Escouade (#379) : elle porte
   * l'arrêt du tour (`signal`), qui coupe cette lecture ; l'appel arrêté est alors refusé, sans
   * carte.
   */
  readBeforeApproval?(
    toolName: string,
    args: Record<string, unknown>,
    connection: () => Promise<
      {
        sourceService?: SourceServiceScope;
        url: string;
        token?: string;
        signal?: AbortSignal;
        /**
         * Escouade (#1051) : la personne de l'appel, pour un transport qui lit son accès dans le coffre
         * (l'agenda CalDAV vérifie l'agenda et le créneau avant la carte). Jamais lu dans `args`.
         */
        actorId?: string;
      } & EtatDeLAppel
    > & {
      /**
       * Escouade (#1658) : pour une écriture d'agenda, ce que la personne a déjà fait de la demande
       * de cet appel, lu en base sans ouvrir la connexion (ni jeton ni réseau) ; la connexion ouverte
       * porte les mêmes champs. Voir `agenda-date-passee.ts`.
       */
      etatDeLAppel?: () => Promise<EtatDeLAppel>;
      /**
       * Escouade (#2138) : le collègue IA a-t-il le droit d'appeler cet outil de lecture du même
       * connecteur, sans carte, pour cette personne ? Pour une lecture faite avant la carte d'un
       * autre outil : elle ne doit rien apprendre au collègue IA que ses droits lui refusent.
       */
      peutLire?: (
        outil: string,
        args: Record<string, unknown>,
      ) => Promise<boolean>;
    },
  ): Promise<
    | { args: Record<string, unknown>; driveFolderDigest?: string }
    | { refusal: string }
    | null
  >;
};

/**
 * Escouade : un refus avant la carte pour un mot de passe ou une clé dans ce qui partirait chez le
 * fournisseur. `inspection` est le verdict de `inspectToolArguments` : des chemins et des
 * catégories, jamais les valeurs refusées.
 */
export type SecretRefusal = {
  message: string;
  inspection: Extract<ToolArgumentInspection, { safe: false }>;
};

/**
 * The protocols this deployment can dial.
 *
 * A closed union rather than a string, so adding one is a change to this file and to the registry
 * below together. Named by a catalogue entry for a curated vendor and by `./access` from the row's
 * provenance for a Composio app; either way, a kind that does not exist should not typecheck.
 */
export type TransportKind =
  | "mcp"
  | "google-drive-rest"
  | "microsoft-graph"
  | "lasuite-docs"
  // Escouade (#76) : Fichiers (Drive) de La Suite, à l'adresse de LASUITE_DRIVE_URL (voir ./lasuite-drive.ts).
  | "lasuite-drive"
  // Escouade : le Grist de ce déploiement, à l'adresse de LASUITE_GRIST_URL (voir ./grist.ts).
  | "grist"
  | "builtin-routines"
  | "composio"
  | "arcade"
  // Escouade : le SearXNG de ce déploiement, à l'adresse de SEARXNG_URL (voir ./searxng.ts).
  | "searxng"
  // Escouade (#5) : la messagerie de l'organisation, par IMAP et SMTP (voir ./messagerie.ts).
  | "messagerie"
  // Escouade (#11) : les collections Albert du compte du déploiement (voir ./albert-collections.ts).
  | "albert-collections"
  // Escouade (#1051) : l'agenda de l'organisation, par CalDAV (voir ./caldav.ts).
  | "caldav"
  // Escouade (#874) : les données ouvertes de l'État, lues à la source (voir ./donnees-ouvertes.ts).
  | "donnees-ouvertes"
  // Escouade (#1785) : les textes publiés par la DILA, par PISTE (voir ./legifrance.ts).
  | "legifrance";

/**
 * The kinds a CATALOGUE ENTRY may name, which is every one except the broker's.
 *
 * CRITERION. Neither broker's transport (`composio`, `arcade`) is writable in a reviewed entry, and the compiler is what says so.
 *
 * REASON. A brokered row is reached by an app slug read off its url and a per-person connection
 * looked up by that slug; a catalogue entry has neither, and `accessFor` answers `toolkit: null`
 * and `credential` from the entry's auth kind for everything it resolves. So an entry declaring
 * `transport: "composio"` yielded a Composio dial with no app named, no brokered gate, and
 * `reachedAs` taken from an auth kind that has nothing to do with whose account the broker would
 * have run in — a row that walks past both store gates while satisfying every type in the module
 * that claims to enumerate how a row can be reached. No entry declares it, which is why this is a
 * door being shut rather than a bug being fixed, and why shutting it costs nothing.
 *
 * `Exclude` rather than a hand-written second union, so a kind added above is offered to the
 * catalogue automatically and only the broker stays out.
 */
export type CuratedTransportKind = Exclude<
  TransportKind,
  "composio" | "arcade"
>;

const TRANSPORTS: Record<TransportKind, VendorTransport> = {
  mcp,
  "google-drive-rest": driveRest,
  "microsoft-graph": microsoftGraph,
  "lasuite-docs": laSuiteDocs,
  "lasuite-drive": laSuiteDrive,
  grist,
  "builtin-routines": builtinRoutines,
  composio,
  arcade,
  searxng,
  messagerie,
  "albert-collections": albertCollections,
  caldav,
  "donnees-ouvertes": donneesOuvertes,
  legifrance,
};

/** Le contrôle de Grist ouvre les mêmes organisations avant la carte et à l'exécution. */
export function refusalBeforeApprovalFor(
  kind: TransportKind,
  tool: string,
  args: Record<string, unknown>,
  connection?: {
    url: string;
    gristServices?: readonly string[];
    signal?: AbortSignal;
  },
) {
  if (kind === "grist" && connection) {
    return grist.refusalBeforeApproval(
      tool,
      args,
      undefined,
      undefined,
      connection,
    );
  }
  return transportFor(kind).refusalBeforeApproval?.(tool, args);
}

/**
 * The transport for a resolved kind.
 *
 * A kind rather than a catalogue entry, because deciding the kind is no longer this file's business.
 * It used to read `entry?.transport ?? "mcp"`, which was complete while every server either had an
 * entry or was somebody's MCP endpoint — and silently wrong for a Composio app, which has no entry
 * and would have had `composio://gmail` dialled as an HTTP server. `./access` decides now, once, for
 * every row shape; this is the lookup that follows.
 */
/**
 * Escouade (#1658) : l'état de la demande de validation d'un appel d'agenda. `answeredCall` : déjà
 * commencé, refusé, fait par la personne ou retiré : rejoué, il n'est pas refusé pour sa date (la
 * porte rend ce qui a été fait, ou la réponse de la personne). `approvedCall` : validé sur sa carte,
 * pas encore exécuté.
 */
export type EtatDeLAppel = { answeredCall?: true; approvedCall?: true };

export function transportFor(kind: TransportKind): VendorTransport {
  return TRANSPORTS[kind];
}
