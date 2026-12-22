/**
 * Private sign-in and saved passwords.
 *
 * The rule the whole module is built around: a credential goes from the person's form to the Bot's
 * browser and nowhere else. It is never a tool argument, never a tool result, never a transcript row,
 * never an AG-UI event, never an audit payload and never a log line. The model is told only whether
 * the sign-in worked.
 */
import type { Inscription } from "../trace-obligatoire";

export type SignInStatus =
  | "pending"
  | "filling"
  /** The site accepted the password and sent a verification code; the form now asks for only that. */
  | "code_required"
  | "taken_over"
  | "signed_in"
  | "failed"
  | "cancelled"
  | "expired";

/**
 * How the person answered: typed credentials, a saved login they confirmed, or a takeover.
 *
 * Escouade (#225) : `granted`, le serveur a rempli sans formulaire un identifiant enregistré, avec
 * l'accord que la personne avait donné à ce collègue IA pour ce site.
 */
export type SignInMethod = "typed" | "saved" | "takeover" | "granted";

export type SignInRequestRecord = {
  id: string;
  ownerUserId: string;
  botId: string;
  origin: string;
  reason: string | null;
  status: SignInStatus;
  method: SignInMethod | null;
  outcome: string | null;
  threadId: string | null;
  toolCallId: string | null;
  controlRequestId: string | null;
  continuation: Record<string, unknown> | null;
  createdAt: Date;
  expiresAt: Date;
  resolvedAt: Date | null;
  /** While `filling`: when the attempt is given up on as abandoned (a server that died mid-fill). */
  fillingUntil: Date | null;
  /** Escouade (#225) : l'accord par lequel le serveur a tenté de remplir cette demande sans formulaire. */
  grantId: string | null;
};

/** What a route may return about a request. No continuation, which carries the conversation. */
export type SignInRequestView = Omit<
  SignInRequestRecord,
  "continuation" | "ownerUserId" | "grantId"
> & {
  /** Saved logins for this site, by username. Offered only while the password manager is on. */
  savedLogins: { id: string; username: string }[];
  passwordManager: boolean;
  /**
   * Escouade (#225) : le nom du collègue IA, lu par le serveur, pour présenter la raison écrite par
   * le modèle comme ses mots (« <nom> écrit : … »). Null quand le serveur ne le connaît pas.
   */
  botName: string | null;
  /**
   * Escouade (#225, spec 13 §3) : la case « Laisser <nom> se connecter à <origine> avec cet
   * identifiant, sans me redemander ». Présente seulement quand le serveur accepterait l'accord :
   * pas pour une origine `http`, un fournisseur d'identité connu, une capacité fermée, un collègue
   * IA qui ne peut pas en recevoir, ni sur l'ordinateur partagé (question 14). Le nom et l'origine
   * viennent du serveur, jamais du modèle.
   */
  grantOffer: { botName: string; origin: string } | null;
};

/** Escouade (#225) : un accord, tel que la table le garde. Aucun secret. */
export type SavedLoginGrantRecord = {
  id: string;
  ownerUserId: string;
  loginId: string;
  botId: string;
  botFingerprint: string;
  createdAt: Date;
  confirmedAt: Date;
  firstUsedAt: Date | null;
  lastUsedAt: Date | null;
  suspendedAt: Date | null;
  suspendedReason: string | null;
  /** Une tentative en cours avec cet accord, jusqu'à ce moment. */
  attemptUntil: Date | null;
};

/** Un accord avec le site de son identifiant. */
export type SavedLoginGrantWithOrigin = SavedLoginGrantRecord & {
  origin: string;
};

/**
 * Un accord tel qu'une route le montre. `botName` : le nom du collègue IA (#231), nul quand il est
 * supprimé ou inconnu.
 */
export type SavedLoginGrantView = Omit<
  SavedLoginGrantWithOrigin,
  "ownerUserId" | "botFingerprint" | "attemptUntil"
> & { botName: string | null };

export type SavedLoginRecord = {
  id: string;
  ownerUserId: string;
  origin: string;
  username: string;
  encryptedPassword: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt: Date | null;
};

/** Escouade (#225) : un accord donné ou reconfirmé, et ce qu'il était avant. */
export type GrantConfirmed = {
  grant: SavedLoginGrantRecord;
  created: boolean;
  wasSuspended: string | null;
};

/** A saved login as any route shows it. */
export type SavedLoginView = Omit<
  SavedLoginRecord,
  "encryptedPassword" | "ownerUserId"
>;

/**
 * Escouade (#909, septième lot) : les trois écritures qui ouvrent (une demande de connexion, un
 * identifiant enregistré, un accord) prennent l'inscription de leur ligne, écrite en dernier sur leur
 * transaction : un refus du registre les défait (`trace-obligatoire.ts`).
 */
export type PasswordStore = {
  createRequest(
    input: Omit<
      SignInRequestRecord,
      | "status"
      | "method"
      | "outcome"
      | "controlRequestId"
      | "createdAt"
      | "resolvedAt"
      | "fillingUntil"
      | "grantId"
    >,
    inscrire?: Inscription<SignInRequestRecord>,
  ): Promise<SignInRequestRecord>;
  request(ownerUserId: string, id: string): Promise<SignInRequestRecord | null>;
  pendingRequests(ownerUserId: string): Promise<SignInRequestRecord[]>;
  /**
   * Escouade (#224) : les demandes échues encore ouvertes, de toutes les personnes, les plus
   * anciennes d'abord : ouvertes (`pending`, `code_required`, `taken_over`), ou `filling` dont le
   * bail est passé. Le balayage les ferme une à une par `transition`. `ownerUserId` restreint la
   * liste à une personne (les tests, qui partagent leur base).
   */
  dueRequests(options: {
    limit: number;
    ownerUserId?: string;
  }): Promise<SignInRequestRecord[]>;
  /**
   * Move a request on, only from one of `from`. Returns null when it was not in one of them, which is
   * how two submits racing each other end with exactly one sign-in.
   *
   * Escouade (#1856) : `suite` s'écrit sur la même transaction, seulement si la demande a changé.
   */
  transition(
    ownerUserId: string,
    id: string,
    from: readonly SignInStatus[],
    to: Partial<
      Pick<
        SignInRequestRecord,
        | "status"
        | "method"
        | "outcome"
        | "controlRequestId"
        | "resolvedAt"
        | "fillingUntil"
        | "grantId"
      >
    >,
    suite?: Inscription<SignInRequestRecord>,
  ): Promise<SignInRequestRecord | null>;
  logins(ownerUserId: string, origin?: string): Promise<SavedLoginRecord[]>;
  login(ownerUserId: string, id: string): Promise<SavedLoginRecord | null>;
  saveLogin(
    input: {
      ownerUserId: string;
      origin: string;
      username: string;
      encryptedPassword: string;
    },
    inscrire?: Inscription<SavedLoginRecord>,
  ): Promise<SavedLoginRecord>;
  touchLogin(ownerUserId: string, id: string): Promise<void>;
  deleteLogin(ownerUserId: string, id: string): Promise<boolean>;
  /** Escouade (#225) : les accords de cette personne à ce collègue IA pour ce site exactement. */
  grantsFor(
    ownerUserId: string,
    botId: string,
    origin: string,
  ): Promise<SavedLoginGrantWithOrigin[]>;
  /** Tous les accords de cette personne, ou ceux d'un identifiant. */
  grants(
    ownerUserId: string,
    loginId?: string,
  ): Promise<SavedLoginGrantWithOrigin[]>;
  /**
   * Donne l'accord, ou le reconfirme : dernière confirmation à maintenant, empreinte du collègue IA
   * à jour, suspension levée. Unique par identifiant et collègue IA.
   */
  confirmGrant(
    input: {
      ownerUserId: string;
      loginId: string;
      botId: string;
      botFingerprint: string;
    },
    inscrire?: Inscription<GrantConfirmed>,
  ): Promise<GrantConfirmed>;
  /** Suspend un accord qui ne l'est pas. Null s'il l'était déjà, ou n'existe pas. */
  suspendGrant(
    ownerUserId: string,
    id: string,
    reason: string,
  ): Promise<SavedLoginGrantRecord | null>;
  /**
   * Réserve l'accord pour une tentative, par une écriture conditionnelle : seulement s'il n'est pas
   * suspendu et qu'aucune autre tentative n'est en cours (ou que la sienne a passé son bail).
   * Faux sinon : le formulaire s'ouvre. Une seule tentative à la fois, et une suspension arrivée
   * avant la réservation gagne.
   */
  reserveGrant(
    ownerUserId: string,
    id: string,
    leaseMs: number,
  ): Promise<boolean>;
  /** Lève la réservation, la tentative finie. */
  releaseGrant(ownerUserId: string, id: string): Promise<void>;
  /** Note une connexion par l'accord. `first` : c'était la première, l'avis part (une fois). */
  markGrantUsed(ownerUserId: string, id: string): Promise<{ first: boolean }>;
  /** Les tentatives par cet accord depuis `since` (le plafond de la condition 4). */
  grantAttemptsSince(grantId: string, since: Date): Promise<number>;
  /** La fin de la dernière connexion réussie par cet accord (la redemande rapprochée). */
  lastGrantedSignIn(grantId: string): Promise<Date | null>;
  /** Les demandes encore ouvertes de ce collègue IA, pour cette personne et ce site. */
  openRequestsFor(
    ownerUserId: string,
    botId: string,
    origin: string,
  ): Promise<number>;
  deleteGrant(
    ownerUserId: string,
    id: string,
  ): Promise<SavedLoginGrantWithOrigin | null>;
};

export class SignInRefusedError extends Error {
  constructor(
    message: string,
    /** Escouade (#909) : 503, la connexion faite, ce qui devait la suivre refusé faute de trace. */
    readonly status: 400 | 403 | 404 | 409 | 503 = 400,
  ) {
    super(message);
    this.name = "SignInRefusedError";
  }
}

/**
 * A site as the origin a login belongs to.
 *
 * A saved login is for one origin exactly, the way a browser's password manager scopes one, so a
 * login saved for `https://example.com` is never offered on `https://example.com.evil.test`, on
 * `http://example.com`, or on a subdomain. Only http(s); a bare host is read as https.
 */
export function originOf(site: string): string {
  const trimmed = site.trim();
  if (!trimmed) throw new SignInRefusedError("Name the website to sign in to.");
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    throw new SignInRefusedError(
      `${trimmed.slice(0, 200)} is not a website address.`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new SignInRefusedError(
      "Only http and https websites can be signed in to.",
    );
  if (url.username || url.password)
    throw new SignInRefusedError(
      "A website address must not carry credentials.",
    );
  return url.origin;
}
