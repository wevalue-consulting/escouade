import { randomUUID } from "node:crypto";
import type { Message } from "@ag-ui/client";
import { hasOutsideContentBesidesPagesOf } from "../approvals/outside-content";
import type {
  AuditEventInput,
  AuditInitiator,
  AuditStore,
  AuditTransaction,
} from "../audit";
import type { ActionActor, ComputerGateway } from "../computer/gateway";
import type { SignInCodeResult, SignInFillResult } from "../computer/schema";
import {
  decryptSecret,
  type EnvelopePlace,
  encryptSecret,
} from "../credentials";
import {
  auMieux,
  type Inscription,
  inscription,
  journaliserLeRefus,
  TraceRefuseeError,
} from "../trace-obligatoire";
import {
  GRANT_DAILY_LIMIT,
  GRANT_DAILY_WINDOW_MS,
  GRANT_IDLE_LIMIT_MS,
  GRANT_REASK_WINDOW_MS,
  type GrantBotCheck,
  type GrantRefusal,
  isIdentityProviderOrigin,
} from "./grants";
import {
  originOf,
  type PasswordStore,
  type SavedLoginGrantView,
  type SavedLoginGrantWithOrigin,
  type SavedLoginView,
  type SignInMethod,
  SignInRefusedError,
  type SignInRequestRecord,
  type SignInRequestView,
  type SignInStatus,
} from "./types";

/**
 * The private sign-in request and the Passwords vault.
 *
 * A Bot calls `computer_request_sign_in` with a site. That opens a request here and nothing else: the
 * Bot learns a request id, the person is sent to a form that is not part of the conversation, and the
 * turn waits. The form answers one of four ways:
 *
 *  - typed: a username and password go from the form to this service to the Bot's computer, which
 *    types them into the page itself;
 *  - saved: the person picks one of their saved logins for exactly this site. Choosing it in the form
 *    IS the confirmation Dot requires for using a saved login on a new sign-in: nothing here fills a
 *    saved login without that request from its owner;
 *  - takeover: the person takes the Bot's browser and signs in by hand;
 *  - cancel.
 *
 * Escouade (#225, spec 13 §3) : l'accord. Avec un identifiant enregistré confirmé, ou saisi puis
 * enregistré, la personne peut cocher « Laisser <collègue IA> se connecter à <site> avec cet
 * identifiant, sans me redemander ». Une connexion réussie par le formulaire, case cochée, crée
 * l'accord (ou le reconfirme). Ensuite, sur le seul chemin sans navigateur (`headless-tools.ts`),
 * `request` remplit lui-même cet identifiant, sans formulaire, si toutes les conditions de la spec
 * sont réunies (`decideGrant`), et le tour continue. Une seule tentative : un échec rouvre le
 * formulaire et suspend l'accord. Le modèle reçoit `signInToolResult`, jamais la vue de la demande.
 *
 * A verification code is never asked for up front. When the site, having taken the password, shows a
 * one-time-code field, the request moves to `code_required` and the form asks for the code the site
 * just sent; `submitCode` has the computer type it into the page that is waiting. A wrong code keeps
 * the request there, and an unanswered one expires like any other request.
 *
 * Whatever happens, the Bot is told the outcome and never the credential. The audit rows say which
 * site, which request and how it was answered; they carry no username, password or code.
 */
/**
 * Escouade (#357) : la place d'un mot de passe enregistré, la clé unique de sa ligne (la personne,
 * le site, l'identifiant). Pas l'id : un nouvel enregistrement du même identifiant pour le même site
 * réécrit la ligne existante et garde son id, que ce code ne connaît pas avant l'écriture.
 */
export function savedLoginPlace(
  ownerUserId: string,
  origin: string,
  username: string,
): EnvelopePlace {
  return {
    table: "saved_logins",
    field: "encrypted_password",
    row: [ownerUserId, origin, username],
  };
}

export type SignInService = ReturnType<typeof createSignInService>;

export type SignInServiceDependencies = {
  store: PasswordStore;
  gateway: Pick<
    ComputerGateway,
    "signIn" | "signInCode" | "requestHelp" | "seatFor"
  >;
  /** The deployment's KEY_ENCRYPTION_KEY, the same one `credentials.ts` encrypts under. */
  encryptionKey: string;
  auditStore?: AuditStore;
  /**
   * The administrator's "password manager" switch, asked on every use. Absent means on.
   *
   * The admin capability toggles are a separate module; this is the seam they wire: when it answers
   * false, saved logins are neither offered nor saved, and the private form still works for typing a
   * login once.
   */
  passwordManagerEnabled?: (ownerUserId: string) => Promise<boolean>;
  /** Tell the owner there is a sign-in waiting, on their delivery channels. */
  notify?: (request: SignInRequestRecord) => Promise<void>;
  /**
   * Escouade (#225) : l'accord de connexion. Absent (scripts, déploiement sans base), ni case ni
   * remplissage sans formulaire : le formulaire s'ouvre comme avant.
   */
  grants?: {
    /** La capacité `savedLoginGrants` pour cette personne, lue à chaque usage. */
    enabled: (ownerUserId: string) => Promise<boolean>;
    /** Le collègue IA, la personne et le navigateur (`grants.ts`, `createGrantBotCheck`). */
    checkBot: GrantBotCheck;
    /** L'origine du fournisseur d'identité de l'instance, en plus de la liste du code (question 9). */
    identityProviderOrigins?: readonly string[];
    /**
     * L'avis de la première utilisation d'un accord, dans la conversation de la tâche et sur les
     * canaux de la personne (`resume.ts`, `createGrantNotice`). Une fois par accord.
     */
    firstUse?: (request: SignInRequestRecord, botName: string) => Promise<void>;
    /**
     * Escouade (#231) : le nom des collègues IA, pour l'écran Mots de passe (`createGrantBotNames`).
     * Absent ou sans réponse pour un id, l'accord est montré avec un nom nul.
     */
    botNames?: (botIds: readonly string[]) => Promise<Map<string, string>>;
  };
  /**
   * A request reached a final state, and an unattended turn may be waiting on it.
   *
   * Escouade (#1856) : écrit sur la transaction qui clôt la demande, pour que la reprise due ne se
   * perde pas (`resume-sweep.ts`). Une erreur défait la clôture. Aucun tour ne tourne ici : la
   * personne attend la réponse.
   */
  onResolved?: (
    request: SignInRequestRecord,
    transaction: AuditTransaction,
  ) => Promise<void>;
  /** How long a request stays open. */
  ttlMs?: number;
  /**
   * Where the usernames waiting on a verification code are held (see `createSignInService`). A
   * fresh map by default; a test passes its own to see that nothing is left behind.
   */
  usernamesAwaitingCode?: Map<string, UsernameAwaitingCode>;
};

/**
 * Escouade (#225) : la conversation d'un tour sans navigateur, telle que le modèle l'a sous les yeux
 * (la continuation du tour), pour juger la condition 8 de l'accord.
 */
export type SignInConversation = {
  messages: readonly Message[];
  initiator?: AuditInitiator | undefined;
};

/** A username held in memory between the login a site took and the code it then asked for. */
export type UsernameAwaitingCode = {
  username: string;
  until: Date;
  timer: ReturnType<typeof setTimeout>;
};

const DEFAULT_TTL_MS = 15 * 60_000;
const OPEN: readonly SignInStatus[] = [
  "pending",
  "code_required",
  "taken_over",
];
/**
 * How long one attempt may hold a request in `filling`. Past the computer's own sign-in backstop
 * (75s), so a live attempt is never reopened under itself; a server that died mid-fill leaves the
 * request this long and no longer.
 */
const FILLING_LEASE_MS = 120_000;
/** Escouade (#224) : combien de demandes échues un passage du balayage ferme au plus. */
const SWEEP_BATCH = 100;
const FINAL: readonly SignInStatus[] = [
  "signed_in",
  "failed",
  "cancelled",
  "expired",
];

export function isFinalSignIn(status: SignInStatus) {
  return FINAL.includes(status);
}

/**
 * What the Bot is told when a request ends. The only thing about a sign-in that reaches a model.
 */
export function signInToolResult(request: SignInRequestRecord) {
  const signedIn = request.status === "signed_in";
  return {
    ok: signedIn,
    signedIn,
    site: request.origin,
    status: request.status,
    ...(request.method ? { method: METHOD_WORDS[request.method] } : {}),
    result:
      request.outcome ??
      (signedIn
        ? `Signed in to ${request.origin}.`
        : `The sign-in to ${request.origin} did not complete.`),
    note: "You were not told the credentials and must never ask for them another way.",
  };
}

const METHOD_WORDS: Record<SignInMethod, string> = {
  typed: "the person entered a login in a private form",
  saved: "the person confirmed one of their saved logins",
  takeover: "the person took over the browser and signed in themselves",
  granted:
    "the person had allowed you to use one of their saved logins on this site without asking them, so it was entered for you",
};

/** Escouade (#225) : ce que `decideGrant` répond. */
type GrantDecision =
  | { use: SavedLoginGrantWithOrigin; botName: string }
  | { notUsed: GrantRefusal; grant: string };

/** Escouade (#225) : ce que la case vérifie, et ce que la création revérifie. */
type GrantOffer =
  | { ok: true; botName: string; fingerprint: string }
  | { ok: false; reason: GrantRefusal; botName?: string };

/**
 * The ways a value can be written in a page's address or an error: as typed, and encoded for an
 * address (`%40` for `@`), as a path or query part (`encodeURIComponent`) and as a submitted form
 * (`+` for a space).
 */
function spellings(secret: string): string[] {
  // Without its surrounding spaces too: a site may write the name as it took it, trimmed.
  return [secret, secret.trim()].flatMap((value) => [
    value,
    encodeURIComponent(value),
    new URLSearchParams({ v: value }).toString().slice(2),
  ]);
}

/**
 * A string with every credential it could contain removed: the password, the code, and the
 * username, which the model is not told either (spec 13, question 13).
 *
 * Belt and braces: nothing on the fill path is supposed to echo a value, but an error message from a
 * page or a browser is not something this module wrote, and it is about to be stored and shown. The
 * address of the page a sign-in reached is a site's own, and a site can put the username in it.
 * Matched without regard to case: a site may lower-case an address, and an encoded character may be
 * written with lower-case hex digits (`%2b` for `%2B`). Hiding a little too much is a small cost;
 * showing a credential is not.
 *
 * The longest spelling goes first, whatever secret it comes from: a username that contains the code
 * or the password (`user918273@x`) is hidden whole, not cut by the shorter one into a part that no
 * longer matches.
 */
export function scrub(text: string, secrets: (string | undefined)[]): string {
  const all = [
    ...new Set(
      secrets.flatMap((secret) =>
        secret ? spellings(secret).filter((value) => value.length >= 3) : [],
      ),
    ),
  ].sort((a, b) => b.length - a.length);
  let out = text;
  for (const spelling of all)
    out = out.replace(
      new RegExp(spelling.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      "[hidden]",
    );
  return out.slice(0, 500);
}

export function createSignInService(deps: SignInServiceDependencies) {
  const { store, gateway, auditStore } = deps;
  const ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
  const managerOn = async (owner: string) =>
    deps.passwordManagerEnabled ? deps.passwordManagerEnabled(owner) : true;
  /**
   * The username of a login the site took and that now waits on its code, by request, so the code
   * step can hide it from the page it reaches too. Only in this process's memory, never stored.
   * Forgotten when the code step ends (signed in, or back to the login form), when the request is
   * cancelled, taken over or found expired, and at the latest when it expires: a timer per entry,
   * which does not keep the process alive, removes it then even if nobody looks at the request again.
   */
  const awaitingCode =
    deps.usernamesAwaitingCode ?? new Map<string, UsernameAwaitingCode>();
  /**
   * Escouade (#225) : l'identifiant dont la personne a coché la case, par demande, pendant que le site
   * attend son code. L'accord n'est donné qu'une fois la connexion finie. Oublié avec le nom
   * d'utilisateur.
   */
  const grantAwaitingCode = new Map<string, string>();
  const forgetUsername = (id: string) => {
    grantAwaitingCode.delete(id);
    const entry = awaitingCode.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    awaitingCode.delete(id);
  };
  const holdUsername = (id: string, username: string, until: Date) => {
    forgetUsername(id);
    const timer = setTimeout(
      () => forgetUsername(id),
      Math.max(0, until.getTime() - Date.now()),
    );
    timer.unref?.();
    awaitingCode.set(id, { username, until, timer });
  };
  const usernameAwaitingCode = (id: string) => {
    const entry = awaitingCode.get(id);
    if (entry && entry.until <= new Date()) forgetUsername(id);
    return awaitingCode.get(id)?.username;
  };

  /** Une ligne de ce service, telle qu'elle s'écrit au registre. */
  function evenement(
    eventType:
      | "computer.sign_in_requested"
      | "computer.sign_in_code_requested"
      | "computer.sign_in_completed"
      | "computer.sign_in_failed"
      | "computer.sign_in_cancelled"
      | "password.saved"
      | "password.deleted"
      | "password.grant_added"
      | "password.grant_removed"
      | "password.grant_suspended",
    actor: ActionActor,
    targetType: "computer" | "password",
    targetId: string,
    payload: Record<string, unknown>,
  ): AuditEventInput {
    return {
      eventType,
      targetType,
      targetId,
      initiator: actor.initiator,
      ...(actor.userId ? { actorUserId: actor.userId } : {}),
      payload: { actor: actor.id, ...payload },
    };
  }

  /**
   * Escouade (#909, septième lot) : la ligne d'un geste d'arrêt (retirer un identifiant ou un
   * accord, suspendre un accord, annuler une demande), ou d'un constat de ce que le site a déjà fait
   * ou refusé sur l'ordinateur (la connexion faite, le code demandé, l'échec). Écrite après lui, au
   * mieux : un registre en panne ne l'empêche ni ne le fait répondre une erreur, et la ligne manquée
   * part au journal du serveur (`password-audit-write-failed`, sans la requête). Rend `false` quand
   * elle a manqué, pour la compter (`notRecorded`).
   */
  async function audit(...args: Parameters<typeof evenement>) {
    return auMieux(
      auditStore,
      "password-audit-write-failed",
      evenement(...args),
    );
  }

  const { onResolved } = deps;
  /** Escouade (#1856) : la reprise du tour qui attendait, sur la transaction qui clôt sa demande. */
  const suite: Inscription<SignInRequestRecord> | undefined =
    onResolved && ((transaction, request) => onResolved(request, transaction));

  /**
   * Escouade (#909, septième lot) : la ligne d'un changement qui ouvre (une demande de connexion, un
   * identifiant enregistré, un accord), écrite en dernier sur la transaction de son magasin. Un
   * refus du registre la défait et se lève en `TraceRefuseeError`.
   */
  const inscrire = <T>(
    ligne: (resultat: T) => AuditEventInput,
  ): Inscription<T> => inscription<T>(auditStore, ligne);

  /**
   * The request, with an expired one closed on the way past.
   *
   * Escouade (#224) : `closed`, quand il est donné, apprend à l'appelant que c'est cet appel qui a
   * fermé la demande (le balayage compte ainsi les siennes).
   */
  async function load(
    owner: string,
    id: string,
    closed?: { here: boolean },
  ): Promise<SignInRequestRecord> {
    const request = await store.request(owner, id);
    if (!request)
      throw new SignInRefusedError("There is no such sign-in request.", 404);
    if (
      request.status === "filling" &&
      request.fillingUntil !== null &&
      request.fillingUntil <= new Date()
    ) {
      // `method` is set once the site has taken the password, so an attempt abandoned while typing
      // the code goes back to asking for the code, not for the whole login again.
      const codeStep = request.method !== null;
      const reopened = await store.transition(owner, id, ["filling"], {
        status: codeStep ? "code_required" : "pending",
        fillingUntil: null,
        outcome: codeStep
          ? "The last attempt to enter the code did not finish. Try again."
          : "The last sign-in attempt did not finish. Try again.",
      });
      if (reopened) return load(owner, id, closed);
      return (await store.request(owner, id)) ?? request;
    }
    if (OPEN.includes(request.status) && request.expiresAt <= new Date()) {
      const expired = await store.transition(
        owner,
        id,
        OPEN,
        {
          status: "expired",
          outcome:
            request.status === "code_required"
              ? `Nobody entered the verification code for ${request.origin} before the request expired. Do not ask for the login or the code another way.`
              : `Nobody signed in to ${request.origin} before the request expired. Do not ask for the login another way.`,
          resolvedAt: new Date(),
        },
        suite,
      );
      forgetUsername(id);
      if (expired) {
        if (closed) closed.here = true;
        return expired;
      }
      return (await store.request(owner, id)) ?? request;
    }
    return request;
  }

  async function view(
    request: SignInRequestRecord,
  ): Promise<SignInRequestView> {
    const passwordManager = await managerOn(request.ownerUserId);
    const logins = passwordManager
      ? await store.logins(request.ownerUserId, request.origin)
      : [];
    const {
      continuation: _continuation,
      ownerUserId: _owner,
      grantId: _grant,
      ...rest
    } = request;
    // La case n'a de sens que tant que la demande attend un identifiant.
    const offer =
      request.status === "pending" ? await grantOffer(request) : undefined;
    return {
      ...rest,
      passwordManager,
      savedLogins: logins.map((login) => ({
        id: login.id,
        username: login.username,
      })),
      botName: offer?.botName ?? null,
      grantOffer: offer?.ok
        ? { botName: offer.botName, origin: request.origin }
        : null,
    };
  }

  /**
   * Escouade (#225, spec 13 §3 à §5) : la personne peut-elle donner un accord pour cette demande ?
   * Vérifié côté serveur, pas seulement en cachant la case : pas d'origine `http`, pas de
   * fournisseur d'identité connu, les deux capacités ouvertes, et un collègue IA qui peut en
   * recevoir (ni agent externe, ni navigateur partagé, ni ordinateur partagé, question 14).
   */
  async function grantOffer(request: SignInRequestRecord): Promise<GrantOffer> {
    const grants = deps.grants;
    if (!grants) return { ok: false, reason: "unavailable" };
    const verdict = await grants.checkBot(request.ownerUserId, request.botId);
    const botName = verdict.botName;
    const refuse = (reason: GrantRefusal): GrantOffer => ({
      ok: false,
      reason,
      ...(botName ? { botName } : {}),
    });
    if (!request.origin.startsWith("https://")) return refuse("http");
    if (
      isIdentityProviderOrigin(request.origin, grants.identityProviderOrigins)
    )
      return refuse("identity_provider");
    if (!(await managerOn(request.ownerUserId)))
      return refuse("password_manager_closed");
    if (!(await grants.enabled(request.ownerUserId)))
      return refuse("capability_closed");
    return verdict;
  }

  /** Suspend un accord, une fois, et le registre le note avec sa raison. */
  async function suspendGrant(
    actor: ActionActor,
    grant: SavedLoginGrantWithOrigin,
    reason: GrantRefusal | "failed",
  ) {
    const done = await store.suspendGrant(grant.ownerUserId, grant.id, reason);
    if (!done) return;
    await audit("password.grant_suspended", actor, "password", grant.id, {
      grant: grant.id,
      login: grant.loginId,
      bot: grant.botId,
      site: grant.origin,
      reason,
    });
  }

  /**
   * Donne l'accord (ou le reconfirme) après une connexion réussie par le formulaire, case cochée.
   * Les conditions sont revérifiées : l'empreinte gardée est celle du collègue IA à cet instant.
   * Une prise en main ne passe jamais ici.
   */
  async function giveGrant(
    actor: ActionActor,
    request: SignInRequestRecord,
    loginId: string,
  ) {
    try {
      const offer = await grantOffer(request);
      if (!offer.ok) return;
      // Escouade (#909, septième lot) : donner l'accord ouvre ; sa ligne sur sa transaction.
      await store.confirmGrant(
        {
          ownerUserId: request.ownerUserId,
          loginId,
          botId: request.botId,
          botFingerprint: offer.fingerprint,
        },
        inscrire(({ grant, created, wasSuspended }) =>
          evenement("password.grant_added", actor, "password", grant.id, {
            grant: grant.id,
            login: loginId,
            bot: request.botId,
            site: request.origin,
            request: request.id,
            ...(created ? {} : { renewed: true }),
            ...(wasSuspended ? { restoredFrom: wasSuspended } : {}),
          }),
        ),
      );
    } catch (error) {
      /*
       * La connexion est faite ; l'accord ne l'est pas, faute de trace. 503, et une phrase qui dit
       * les deux : le texte commun d'`audit.write_failed` se lirait comme une connexion manquée.
       */
      if (error instanceof TraceRefuseeError) {
        journaliserLeRefus(error);
        throw new SignInRefusedError(
          "You are signed in, but the Bot wasn't allowed to sign in without asking, because the audit trail couldn't record it. Tick the box again next time.",
          503,
        );
      }
      console.error(
        JSON.stringify({
          type: "sign-in-grant-save-failed",
          request: request.id,
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      throw new SignInRefusedError(
        "You are signed in, but the Bot could not be allowed to sign in without asking. Tick the box again next time.",
        409,
      );
    }
  }

  /**
   * Escouade (#225, spec 13 §3) : l'accord peut-il servir pour cette demande ? Null s'il n'y a pas
   * d'accord du tout ; sinon l'accord à utiliser, ou la première condition qui manque, que le
   * registre note. Suspend l'accord quand la spec le veut : capacité fermée, 90 jours sans usage,
   * collègue IA modifié ou devenu partagé, redemande dans les dix minutes.
   */
  async function decideGrant(input: {
    ownerUserId: string;
    botId: string;
    origin: string;
    actor: ActionActor;
    unattended?: boolean;
    conversation?: SignInConversation;
  }): Promise<GrantDecision | null> {
    const grants = deps.grants;
    if (!grants) return null;
    const { ownerUserId, botId, origin, actor } = input;
    const found = await store.grantsFor(ownerUserId, botId, origin);
    const grant = found[0];
    if (!grant) return null;
    const notUsed = (reason: GrantRefusal): GrantDecision => ({
      notUsed: reason,
      grant: grant.id,
    });
    const suspended = async (reason: GrantRefusal): Promise<GrantDecision> => {
      await suspendGrant(actor, grant, reason);
      return notUsed(reason);
    };
    // Question 3 : en v1, l'accord ne sert que sans navigateur.
    if (!input.unattended) return notUsed("open_chat");
    if (found.length > 1) return notUsed("two_grants");
    if (!origin.startsWith("https://")) return notUsed("http");
    if (isIdentityProviderOrigin(origin, grants.identityProviderOrigins))
      return notUsed("identity_provider");
    if (!(await managerOn(ownerUserId)))
      return suspended("password_manager_closed");
    if (!(await grants.enabled(ownerUserId)))
      return suspended("capability_closed");
    if (grant.suspendedAt) return notUsed("suspended");
    const now = Date.now();
    const lastActive = Math.max(
      grant.confirmedAt.getTime(),
      grant.lastUsedAt?.getTime() ?? 0,
    );
    if (now - lastActive > GRANT_IDLE_LIMIT_MS)
      return suspended("idle_90_days");
    const verdict = await grants.checkBot(ownerUserId, botId);
    if (!verdict.ok)
      return verdict.reason === "browser_shared"
        ? suspended("browser_shared")
        : notUsed(verdict.reason);
    if (verdict.fingerprint !== grant.botFingerprint)
      return suspended("bot_changed");
    if ((await store.openRequestsFor(ownerUserId, botId, origin)) > 0)
      return notUsed("open_request");
    const last = await store.lastGrantedSignIn(grant.id);
    if (last && now - last.getTime() < GRANT_REASK_WINDOW_MS)
      return suspended("asked_again");
    if (
      (await store.grantAttemptsSince(
        grant.id,
        new Date(now - GRANT_DAILY_WINDOW_MS),
      )) >= GRANT_DAILY_LIMIT
    )
      return notUsed("daily_limit");
    if (!input.conversation) return notUsed("no_conversation");
    // Condition 8 : toute la conversation, hormis les pages du site de l'accord.
    if (
      hasOutsideContentBesidesPagesOf(
        {
          messages: input.conversation.messages,
          initiator: input.conversation.initiator ?? actor.initiator,
        },
        origin,
      )
    )
      return notUsed("outside_content");
    return { use: grant, botName: verdict.botName };
  }

  /**
   * Escouade (#225) : la connexion par accord. Une seule tentative, par le même chemin que la
   * confirmation d'un identifiant enregistré (`fill`), avec les trois refus de l'ordinateur. Un échec
   * remet la demande au formulaire, avec son message, et suspend l'accord.
   */
  async function signInByGrant(
    request: SignInRequestRecord,
    grant: SavedLoginGrantWithOrigin,
    botName: string,
    actor: ActionActor,
  ): Promise<SignInRequestRecord> {
    const owner = request.ownerUserId;
    try {
      return await signInByReservedGrant(request, grant, botName, actor);
    } finally {
      await store.releaseGrant(owner, grant.id);
    }
  }

  async function signInByReservedGrant(
    request: SignInRequestRecord,
    grant: SavedLoginGrantWithOrigin,
    botName: string,
    actor: ActionActor,
  ): Promise<SignInRequestRecord> {
    const owner = request.ownerUserId;
    const login = await store.login(owner, grant.loginId);
    if (!login || login.origin !== request.origin) return request;
    let done: SignInRequestRecord;
    try {
      const password = await decryptSecret(
        deps.encryptionKey,
        login.encryptedPassword,
        savedLoginPlace(login.ownerUserId, login.origin, login.username),
      );
      done = await fill(
        owner,
        request.id,
        actor,
        { username: login.username, password },
        "granted",
        { loginId: login.id, grantId: grant.id },
      );
    } catch (error) {
      if (!(error instanceof SignInRefusedError))
        console.error(
          JSON.stringify({
            type: "sign-in-grant-failed",
            request: request.id,
            error: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      await suspendGrant(actor, grant, "failed");
      return (await store.request(owner, request.id)) ?? request;
    }
    // Le site a pris le mot de passe : l'accord a servi, même si un code est encore demandé.
    const { first } = await store.markGrantUsed(owner, grant.id);
    if (first && deps.grants?.firstUse)
      try {
        await deps.grants.firstUse(done, botName);
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "sign-in-grant-notice-failed",
            request: request.id,
            error: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      }
    return done;
  }

  /**
   * Save a typed login the site has accepted. Never a code: a verification code is good once.
   *
   * Called after the request has already moved on, so a save that fails is reported with `whenFailed`
   * and a 409, and never leaves the request stuck.
   */
  async function saveTyped(
    actor: ActionActor,
    owner: string,
    id: string,
    origin: string,
    username: string,
    password: string,
    whenFailed: { failed: string; unrecorded: string },
  ) {
    try {
      // Escouade (#909, septième lot) : enregistrer un identifiant ouvre ; sa ligne sur sa transaction.
      const saved = await store.saveLogin(
        {
          ownerUserId: owner,
          origin,
          username,
          encryptedPassword: await encryptSecret(
            deps.encryptionKey,
            password,
            savedLoginPlace(owner, origin, username),
          ),
        },
        inscrire((row) =>
          evenement("password.saved", actor, "password", row.id, {
            site: origin,
            login: row.id,
          }),
        ),
      );
      return saved.id;
    } catch (error) {
      // Le site a pris le mot de passe ; l'identifiant n'est pas enregistré, faute de trace.
      if (error instanceof TraceRefuseeError) {
        journaliserLeRefus(error);
        throw new SignInRefusedError(whenFailed.unrecorded, 503);
      }
      console.error(
        JSON.stringify({
          type: "password-save-failed",
          request: id,
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      throw new SignInRefusedError(whenFailed.failed, 409);
    }
  }

  /**
   * Type the verification code a site asked for, and record how it went.
   *
   * Only from `code_required`. The code lives in this function's arguments and the one request to
   * the computer, as a password does in `fill`.
   */
  async function enterCode(
    owner: string,
    id: string,
    actor: ActionActor,
    code: string,
  ): Promise<SignInRequestRecord> {
    const request = await load(owner, id);
    if (request.status !== "code_required")
      throw new SignInRefusedError(
        request.status === "filling"
          ? "This sign-in is already being entered."
          : request.status === "pending" || request.status === "taken_over"
            ? "The site is not asking for a verification code."
            : "This sign-in request is no longer open.",
        409,
      );
    const claimed = await store.transition(owner, id, ["code_required"], {
      status: "filling",
      fillingUntil: new Date(Date.now() + FILLING_LEASE_MS),
    });
    if (!claimed)
      throw new SignInRefusedError(
        "This sign-in is already being entered.",
        409,
      );
    const secrets = [code, usernameAwaitingCode(id)];
    const grantLogin = grantAwaitingCode.get(id);
    let result: SignInCodeResult | undefined;
    let failure: string | undefined;
    // Where a failure leaves the request: asking for the code again, unless the site fell back to
    // its login page, when only the whole login again can help.
    let back: "code_required" | "pending" = "code_required";
    try {
      result = await gateway.signInCode(
        await gateway.seatFor(claimed.botId, claimed.ownerUserId),
        {
          origin: claimed.origin,
          code,
        },
      );
      if (result.error) failure = scrub(result.error, secrets);
      else if (!result.submitted)
        failure = "The verification code could not be submitted.";
      else if (result.passwordFieldVisible) {
        back = "pending";
        failure =
          "The site went back to its sign-in page, so the code did not finish signing in. Enter the login again.";
      } else if (result.codeFieldVisible)
        failure =
          "The site did not accept that code. Check it, or ask the site for a new one, and try again.";
    } catch (error) {
      failure = scrub(
        error instanceof Error
          ? error.message
          : "The Bot's computer did not respond.",
        secrets,
      );
    }
    if (failure) {
      if (back === "pending") forgetUsername(id);
      const reopened = await store.transition(owner, id, ["filling"], {
        status: back,
        fillingUntil: null,
        outcome: failure,
        ...(back === "pending" ? { method: null } : {}),
      });
      await audit("computer.sign_in_failed", actor, "computer", claimed.botId, {
        bot: claimed.botId,
        request: id,
        site: claimed.origin,
        ...(claimed.method ? { method: claimed.method } : {}),
        step: "code",
        failure,
      });
      throw new SignInRefusedError(failure, reopened ? 409 : 400);
    }
    forgetUsername(id);
    const page = result?.url ? scrub(result.url, secrets) : undefined;
    const done = await store.transition(
      owner,
      id,
      ["filling"],
      {
        status: "signed_in",
        fillingUntil: null,
        outcome: `Signed in to ${claimed.origin}${page ? `; the page is now ${page}` : ""}.`,
        resolvedAt: new Date(),
      },
      suite,
    );
    if (!done)
      throw new Error(
        "The sign-in request changed while it was being entered.",
      );
    await audit("computer.sign_in_completed", actor, "computer", done.botId, {
      bot: done.botId,
      request: id,
      site: done.origin,
      ...(done.method ? { method: done.method } : {}),
      ...(done.grantId && done.method === "granted"
        ? { grant: done.grantId }
        : {}),
      verificationCode: true,
    });
    if (grantLogin) await giveGrant(actor, done, grantLogin);
    return done;
  }

  /**
   * Type a login into the Bot's browser, and record how it went.
   *
   * The credential lives in this function's arguments and the one request to the computer. It is not
   * put on the row, the audit payload, the outcome or any thrown error.
   */
  async function fill(
    owner: string,
    id: string,
    actor: ActionActor,
    credential: { username?: string; password: string },
    method: "typed" | "saved" | "granted",
    extra: {
      loginId?: string;
      save?: boolean;
      /** Escouade (#225) : l'accord par lequel le serveur remplit, sans formulaire. */
      grantId?: string;
      /** Escouade (#225) : la case est cochée ; l'accord est donné si la connexion réussit. */
      grant?: boolean;
    },
  ): Promise<SignInRequestRecord> {
    const request = await load(owner, id);
    if (request.status !== "pending")
      throw new SignInRefusedError(
        request.status === "filling"
          ? "This sign-in is already being entered."
          : "This sign-in request is no longer open.",
        409,
      );
    // Refused before anything is typed: discovering this after the site accepted the login left the
    // request in `filling` for good.
    const saving =
      method === "typed" && extra.save === true && !!credential.username;
    if (saving && !(await managerOn(owner)))
      throw new SignInRefusedError(
        "Saving passwords is turned off for this workspace.",
        403,
      );
    const claimed = await store.transition(owner, id, ["pending"], {
      status: "filling",
      fillingUntil: new Date(Date.now() + FILLING_LEASE_MS),
      // Noté dès la tentative : le plafond compte les tentatives, réussies ou non.
      ...(extra.grantId ? { grantId: extra.grantId } : {}),
    });
    if (!claimed)
      throw new SignInRefusedError(
        "This sign-in is already being entered.",
        409,
      );
    const secrets = [credential.password, credential.username];
    let result: SignInFillResult | undefined;
    let failure: string | undefined;
    try {
      result = await gateway.signIn(
        await gateway.seatFor(claimed.botId, claimed.ownerUserId),
        {
          origin: claimed.origin,
          ...(credential.username ? { username: credential.username } : {}),
          password: credential.password,
        },
      );
      if (result.error) failure = scrub(result.error, secrets);
      else if (!result.submitted)
        failure = "The sign-in form could not be submitted.";
      else if (result.passwordFieldVisible)
        failure =
          "The site still shows a password field, so the login was probably not accepted.";
    } catch (error) {
      failure = scrub(
        error instanceof Error
          ? error.message
          : "The Bot's computer did not respond.",
        secrets,
      );
    }
    const page = result?.url ? scrub(result.url, secrets) : undefined;
    if (failure) {
      // Back to pending, so the person can correct a mistyped password. The Bot keeps waiting.
      const reopened = await store.transition(owner, id, ["filling"], {
        status: "pending",
        fillingUntil: null,
        outcome: failure,
      });
      await audit("computer.sign_in_failed", actor, "computer", claimed.botId, {
        bot: claimed.botId,
        request: id,
        site: claimed.origin,
        method,
        step: "login",
        ...(extra.loginId ? { savedLogin: extra.loginId } : {}),
        ...(extra.grantId ? { grant: extra.grantId } : {}),
        failure,
      });
      throw new SignInRefusedError(failure, reopened ? 409 : 400);
    }
    if ((method === "saved" || method === "granted") && extra.loginId)
      await store.touchLogin(owner, extra.loginId);
    if (result?.codeRequested) {
      /*
       * The site took the password and sent a code. Nothing is final and the Bot is told nothing: the
       * request waits for the person to enter the code the site just sent. `method` is recorded now,
       * which is also how an abandoned code attempt knows to reopen at the code step.
       */
      const waiting = await store.transition(owner, id, ["filling"], {
        status: "code_required",
        method,
        fillingUntil: null,
        outcome: null,
      });
      if (!waiting)
        throw new Error(
          "The sign-in request changed while it was being entered.",
        );
      if (credential.username)
        holdUsername(id, credential.username, waiting.expiresAt);
      await audit(
        "computer.sign_in_code_requested",
        actor,
        "computer",
        waiting.botId,
        {
          bot: waiting.botId,
          request: id,
          site: waiting.origin,
          method,
          ...(extra.loginId ? { savedLogin: extra.loginId } : {}),
          ...(extra.grantId ? { grant: extra.grantId } : {}),
        },
      );
      // The password was accepted, so it is saved now, while it is still in hand. Never the code.
      let savedId = extra.loginId;
      if (saving && credential.username)
        savedId = await saveTyped(
          actor,
          owner,
          id,
          waiting.origin,
          credential.username,
          credential.password,
          {
            failed:
              "The site accepted the password, but the login could not be saved. Enter the code to finish, then save it again from Passwords.",
            unrecorded:
              "The site accepted the password, but the login wasn't saved, because the audit trail couldn't record it. Enter the code to finish, then save it again from Passwords.",
          },
        );
      // L'accord attend la fin de la connexion, après le code.
      if (extra.grant && savedId) grantAwaitingCode.set(id, savedId);
      return waiting;
    }
    /*
     * Signed in is recorded, and the Bot told, BEFORE the optional save. The site accepted the login
     * either way; a save that fails afterwards must not leave the request stuck in `filling` with the
     * turn waiting on it.
     */
    const done = await store.transition(
      owner,
      id,
      ["filling"],
      {
        status: "signed_in",
        method,
        fillingUntil: null,
        outcome: `Signed in to ${claimed.origin}${page ? `; the page is now ${page}` : ""}.`,
        resolvedAt: new Date(),
      },
      /*
       * Escouade (#225) : une connexion par accord n'a pas suspendu le tour, qui reçoit le résultat
       * tout de suite (`headless-tools.ts`). Le reprendre ici le jouerait deux fois.
       */
      method === "granted" ? undefined : suite,
    );
    if (!done)
      throw new Error(
        "The sign-in request changed while it was being entered.",
      );
    await audit("computer.sign_in_completed", actor, "computer", done.botId, {
      bot: done.botId,
      request: id,
      site: done.origin,
      method,
      ...(extra.loginId ? { savedLogin: extra.loginId } : {}),
      ...(extra.grantId ? { grant: extra.grantId } : {}),
    });
    let savedId = extra.loginId;
    if (saving && credential.username)
      savedId = await saveTyped(
        actor,
        owner,
        id,
        claimed.origin,
        credential.username,
        credential.password,
        {
          failed:
            "You are signed in, but the login could not be saved. Save it again from Passwords.",
          unrecorded:
            "You are signed in, but the login wasn't saved, because the audit trail couldn't record it. Save it again from Passwords.",
        },
      );
    if (extra.grant && savedId) await giveGrant(actor, done, savedId);
    return done;
  }

  /** Escouade (#225) : la case cochée alors que l'accord n'est pas permis est refusée avant toute saisie. */
  async function refuseUnlessGrantable(owner: string, id: string) {
    const request = await load(owner, id);
    if (request.status !== "pending") return;
    const offer = await grantOffer(request);
    if (!offer.ok)
      throw new SignInRefusedError(
        "This Bot cannot be allowed to sign in to this site without asking.",
        403,
      );
  }

  /** Tell the owner the form is waiting, on their delivery channels, when the caller asked to. */
  async function notifyOpen(
    request: SignInRequestRecord,
    notify: boolean | undefined,
  ) {
    if (!notify || !deps.notify) return;
    try {
      await deps.notify(request);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "sign-in-notify-failed",
          request: request.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  return {
    /** A Bot asking. Returns the record; the caller decides how the turn waits on it. */
    async request(input: {
      ownerUserId: string;
      botId: string;
      site: string;
      reason?: string;
      actor: ActionActor;
      threadId?: string;
      toolCallId?: string;
      continuation?: Record<string, unknown>;
      /** Send it to the owner's delivery channels. Unattended turns do; the open chat need not. */
      notify?: boolean;
      /**
       * Escouade (#225) : la demande vient du chemin sans navigateur (`headless-tools.ts`), le seul
       * où l'accord peut servir (question 3). La route de la conversation ouverte ne le dit jamais.
       */
      unattended?: boolean;
      /** La conversation que le modèle a sous les yeux, pour la condition 8. */
      conversation?: SignInConversation;
    }): Promise<SignInRequestRecord> {
      const origin = originOf(input.site);
      // Décidé avant d'ouvrir la demande : une autre demande ouverte pour ce site, c'est une autre.
      let decision = await decideGrant({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        origin,
        actor: input.actor,
        ...(input.unattended ? { unattended: true } : {}),
        ...(input.conversation ? { conversation: input.conversation } : {}),
      });
      /*
       * La réservation, par une écriture conditionnelle juste avant le remplissage : la décision a
       * lu l'état, et un autre tour (une autre routine, un sous-agent) ou une suspension a pu passer
       * entre-temps. Une seule tentative à la fois ; un accord suspendu avant ici n'est pas rempli.
       */
      if (
        decision &&
        "use" in decision &&
        !(await store.reserveGrant(
          input.ownerUserId,
          decision.use.id,
          FILLING_LEASE_MS,
        ))
      )
        decision = { notUsed: "attempt_in_progress", grant: decision.use.id };
      /*
       * Escouade (#909, septième lot) : la demande ouvre, et c'est elle qui permet de remplir un
       * identifiant par l'accord, sans formulaire ; sa ligne s'écrit sur sa transaction. Un refus du
       * registre ne laisse aucune demande, rend la réservation de l'accord, et se lève en
       * `TraceRefuseeError` : la route répond 503, l'outil l'erreur au collègue IA. Rien n'est tapé.
       */
      let request: SignInRequestRecord;
      try {
        request = await store.createRequest(
          {
            id: randomUUID(),
            ownerUserId: input.ownerUserId,
            botId: input.botId,
            origin,
            reason: input.reason?.trim().slice(0, 500) || null,
            threadId: input.threadId ?? null,
            toolCallId: input.toolCallId ?? null,
            continuation: input.continuation ?? null,
            expiresAt: new Date(Date.now() + ttlMs),
          },
          inscrire((created) =>
            evenement(
              "computer.sign_in_requested",
              input.actor,
              "computer",
              input.botId,
              {
                bot: input.botId,
                request: created.id,
                site: origin,
                ...(created.reason ? { reason: created.reason } : {}),
                ...(decision && "use" in decision
                  ? { grant: decision.use.id }
                  : {}),
                ...(decision && "notUsed" in decision
                  ? { grant: decision.grant, grantNotUsed: decision.notUsed }
                  : {}),
              },
            ),
          ),
        );
      } catch (error) {
        if (decision && "use" in decision)
          await store.releaseGrant(input.ownerUserId, decision.use.id);
        throw error;
      }
      if (decision && "use" in decision) {
        const done = await signInByGrant(
          request,
          decision.use,
          decision.botName,
          input.actor,
        );
        // Connecté : le tour continue, rien à notifier (l'avis de première utilisation est parti).
        if (done.status === "signed_in") return done;
        // Un code demandé, ou un échec : le formulaire s'ouvre, notifié comme toute demande.
        await notifyOpen(done, input.notify);
        return done;
      }
      await notifyOpen(request, input.notify);
      return request;
    },

    async get(owner: string, id: string) {
      return view(await load(owner, id));
    },

    /** The raw record, for the resume path. Never returned by a route. */
    record: (owner: string, id: string) => load(owner, id),

    async pending(owner: string) {
      return Promise.all((await store.pendingRequests(owner)).map(view));
    },

    /**
     * Escouade (#224) : un passage du balayage des demandes échues. Sans lui, une demande dont
     * personne n'ouvre le lien n'était fermée qu'à sa relecture (`load`), donc jamais pour une tâche
     * programmée laissée seule, et le tour qui l'attendait restait suspendu sans fin.
     *
     * Chaque demande due passe par `load`, qui la ferme avec le résultat « expired » et reprend son
     * tour (`onResolved`). La fermeture est la transition conditionnelle depuis les états ouverts :
     * deux passages concurrents, ou deux réplicas, lisent la même demande, mais un seul la fait
     * changer d'état, et seul celui-là reprend le tour. Une demande qui échoue n'arrête pas les
     * autres. Rend le nombre de demandes que ce passage a fermées lui-même.
     */
    async sweepExpired(
      options: { limit?: number; ownerUserId?: string } = {},
    ): Promise<number> {
      const due = await store.dueRequests({
        limit: options.limit ?? SWEEP_BATCH,
        ...(options.ownerUserId ? { ownerUserId: options.ownerUserId } : {}),
      });
      let closed = 0;
      for (const request of due) {
        try {
          const mine = { here: false };
          await load(request.ownerUserId, request.id, mine);
          if (mine.here) closed += 1;
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "sign-in-expiry-sweep-failed",
              request: request.id,
              error: error instanceof Error ? error.name : "UnknownError",
            }),
          );
        }
      }
      return closed;
    },

    /**
     * Escouade (#224) : un sous-agent qui rend la main ferme sa demande de connexion encore
     * ouverte, comme il retire ses validations : la personne, déjà avertie, n'y répond pas pour
     * rien, et le collègue IA la redemande dans la conversation s'il en a encore besoin. Le tour du
     * sous-agent n'est pas repris : rien n'appelle `onResolved`. Rend false si la demande n'était
     * plus ouverte.
     */
    async withdraw(
      owner: string,
      id: string,
      actor: ActionActor,
      reason: string,
    ): Promise<boolean> {
      const done = await store.transition(owner, id, OPEN, {
        status: "cancelled",
        outcome: reason.slice(0, 500),
        resolvedAt: new Date(),
      });
      if (!done) return false;
      // Escouade (#909) : un geste d'arrêt, sa ligne au mieux.
      await audit("computer.sign_in_cancelled", actor, "computer", done.botId, {
        bot: done.botId,
        request: id,
        site: done.origin,
        withdrawn: true,
      });
      return true;
    },

    async submit(
      owner: string,
      id: string,
      actor: ActionActor,
      input: {
        username?: string;
        password: string;
        save?: boolean;
        /** Escouade (#225) : la case de l'accord. Demande aussi l'enregistrement. */
        grant?: boolean;
      },
    ) {
      if (!input.password)
        throw new SignInRefusedError("Enter the password for this site.");
      if (input.grant === true) {
        if (input.save !== true || !input.username)
          throw new SignInRefusedError(
            "Save the login, with its username, to let the Bot use it without asking.",
          );
        await refuseUnlessGrantable(owner, id);
      }
      return view(
        await fill(owner, id, actor, input, "typed", {
          save: input.save === true,
          ...(input.grant === true ? { grant: true } : {}),
        }),
      );
    },

    /** The verification code the site sent, once the request is `code_required`. */
    async submitCode(
      owner: string,
      id: string,
      actor: ActionActor,
      input: { code: string },
    ) {
      const code = input.code?.trim();
      if (!code)
        throw new SignInRefusedError(
          "Enter the verification code the site sent.",
        );
      return view(await enterCode(owner, id, actor, code));
    },

    /** The person confirming one of their saved logins for this sign-in. */
    async useSaved(
      owner: string,
      id: string,
      actor: ActionActor,
      input: { loginId: string; grant?: boolean },
    ) {
      if (!(await managerOn(owner)))
        throw new SignInRefusedError(
          "Saved passwords are turned off for this workspace.",
          403,
        );
      const request = await load(owner, id);
      const login = await store.login(owner, input.loginId);
      // Exactly this origin. A login saved for one site is never offered to, or typed into, another.
      if (!login || login.origin !== request.origin)
        throw new SignInRefusedError(
          "That saved login is not for this site.",
          404,
        );
      if (input.grant === true) await refuseUnlessGrantable(owner, id);
      const password = await decryptSecret(
        deps.encryptionKey,
        login.encryptedPassword,
        savedLoginPlace(login.ownerUserId, login.origin, login.username),
      );
      return view(
        await fill(
          owner,
          id,
          actor,
          { username: login.username, password },
          "saved",
          {
            loginId: login.id,
            ...(input.grant === true ? { grant: true } : {}),
          },
        ),
      );
    },

    /** Sign in by hand instead: hand the person the Bot's browser. */
    async takeOver(owner: string, id: string, actor: ActionActor) {
      const request = await load(owner, id);
      // From the code step too: a person may rather type the code into the site themselves.
      const from: readonly SignInStatus[] = ["pending", "code_required"];
      if (!from.includes(request.status))
        throw new SignInRefusedError(
          "This sign-in request is no longer open.",
          409,
        );
      const state = await gateway.requestHelp(
        // The person the sign-in is for, whose computer the Bot is on.
        await gateway.seatFor(request.botId, request.ownerUserId),
        actor,
        `Sign in to ${request.origin}${request.reason ? `: ${request.reason}` : ""}`,
        request.toolCallId ?? undefined,
      );
      const next = await store.transition(owner, id, from, {
        status: "taken_over",
        controlRequestId: state.request?.id ?? null,
      });
      // The person types the code into the site themselves: no step of this service will see it.
      if (next) forgetUsername(id);
      if (!next)
        throw new SignInRefusedError(
          "This sign-in request is no longer open.",
          409,
        );
      return view(next);
    },

    /** After a takeover: the person says they are signed in. */
    async finishTakeover(owner: string, id: string, actor: ActionActor) {
      const done = await store.transition(
        owner,
        id,
        ["taken_over"],
        {
          status: "signed_in",
          method: "takeover",
          outcome:
            "The person signed in by hand. Take a fresh snapshot before acting on the page.",
          resolvedAt: new Date(),
        },
        suite,
      );
      if (!done)
        throw new SignInRefusedError(
          "Take over the browser before finishing.",
          409,
        );
      await audit("computer.sign_in_completed", actor, "computer", done.botId, {
        bot: done.botId,
        request: id,
        site: done.origin,
        method: "takeover",
      });
      return view(done);
    },

    async cancel(owner: string, id: string, actor: ActionActor) {
      const current = await load(owner, id);
      const done = await store.transition(
        owner,
        id,
        OPEN,
        {
          status: "cancelled",
          outcome: `The person chose not to sign in to ${current.origin}. Do not ask for the login another way.`,
          resolvedAt: new Date(),
        },
        suite,
      );
      forgetUsername(id);
      if (!done)
        throw new SignInRefusedError(
          "This sign-in request is no longer open.",
          409,
        );
      // Escouade (#909) : annuler est un geste d'arrêt, fait même registre en panne ; le tour
      // qui attendait reprend, et la ligne manquée est comptée.
      const recorded = await audit(
        "computer.sign_in_cancelled",
        actor,
        "computer",
        done.botId,
        {
          bot: done.botId,
          request: id,
          site: done.origin,
        },
      );
      return { ...(await view(done)), ...(recorded ? {} : { notRecorded: 1 }) };
    },

    async logins(owner: string): Promise<{
      passwordManager: boolean;
      /** Escouade (#225) : la capacité des accords pour cette personne. */
      savedLoginGrants: boolean;
      logins: SavedLoginView[];
      /** Escouade (#225) : les accords, montrés même capacité fermée, pour qu'on puisse les retirer. */
      grants: SavedLoginGrantView[];
    }> {
      const passwordManager = await managerOn(owner);
      const rows = await store.logins(owner);
      const grants = deps.grants ? await store.grants(owner) : [];
      const names =
        grants.length > 0 && deps.grants?.botNames
          ? await deps.grants.botNames(grants.map((grant) => grant.botId))
          : new Map<string, string>();
      return {
        passwordManager,
        savedLoginGrants: deps.grants
          ? await deps.grants.enabled(owner)
          : false,
        logins: rows.map(
          ({ encryptedPassword: _secret, ownerUserId: _owner, ...rest }) =>
            rest,
        ),
        grants: grants.map(
          ({
            ownerUserId: _owner,
            botFingerprint: _print,
            attemptUntil: _attempt,
            ...rest
          }) => ({ ...rest, botName: names.get(rest.botId) ?? null }),
        ),
      };
    },

    async deleteLogin(owner: string, id: string, actor: ActionActor) {
      const login = await store.login(owner, id);
      // Les accords partent avec l'identifiant (clé étrangère) : chacun est noté retiré.
      const grants = login ? await store.grants(owner, id) : [];
      if (!login || !(await store.deleteLogin(owner, id)))
        throw new SignInRefusedError("There is no such saved login.", 404);
      /*
       * Escouade (#909, septième lot) : supprimer un identifiant, et ses accords avec lui, est un
       * geste d'arrêt, fait même registre en panne. Ses lignes au mieux ; celles qui manquent sont
       * comptées (`notRecorded`). Avant, la suppression faite, la route répondait 500.
       */
      let notRecorded = 0;
      if (
        !(await audit("password.deleted", actor, "password", id, {
          site: login.origin,
          login: id,
        }))
      )
        notRecorded += 1;
      for (const grant of grants)
        if (
          !(await audit("password.grant_removed", actor, "password", grant.id, {
            grant: grant.id,
            login: id,
            bot: grant.botId,
            site: grant.origin,
            because: "login_deleted",
          }))
        )
          notRecorded += 1;
      return { deleted: true, ...(notRecorded > 0 ? { notRecorded } : {}) };
    },

    /**
     * Escouade (#225) : retirer un accord. Vaut pour les connexions suivantes : la session déjà
     * ouverte reste dans le navigateur du collègue IA jusqu'à ce que le site y mette fin
     * (question 8). Permis même capacité fermée : c'est une suppression.
     */
    async deleteGrant(owner: string, id: string, actor: ActionActor) {
      const grant = await store.deleteGrant(owner, id);
      if (!grant)
        throw new SignInRefusedError(
          "There is no such sign-in permission.",
          404,
        );
      // Escouade (#909, septième lot) : un geste d'arrêt, sa ligne au mieux, comptée si elle manque.
      const recorded = await audit(
        "password.grant_removed",
        actor,
        "password",
        grant.id,
        {
          grant: grant.id,
          login: grant.loginId,
          bot: grant.botId,
          site: grant.origin,
        },
      );
      return { deleted: true, ...(recorded ? {} : { notRecorded: 1 }) };
    },
  };
}
