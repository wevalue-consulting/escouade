// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2029) : la page où ramener une personne une fois connectée, quand elle l'a perdue pour
 * avoir ouvert un lien sans session, ou parce que sa session a pris fin.
 *
 * JAMAIS UNE ADRESSE DE RETOUR PRISE DANS UN LIEN (`resume.ts`). La page est gardée dans l'onglet
 * (`sessionStorage`), par l'application elle-même, et ne passe ni par l'adresse de la page de
 * connexion ni par le fournisseur d'identité. Elle est contrôlée à l'écriture et à la lecture :
 * seulement un chemin de cette origine, reconstruit ici.
 *
 * Sur un poste partagé, la page ne revient qu'au dernier compte connu de l'onglet : une autre personne
 * arrive à l'accueil, même si la page a été rechargée, ou rouverte par « Précédent », entre les deux.
 * Une déconnexion voulue oublie la page, et retient de quel compte était l'onglet.
 */

const KEY = "escouade-page-a-retrouver";
const ACCOUNT_KEY = "escouade-compte-de-l-onglet";
/** Au-delà, la personne a sans doute oublié ce qu'elle faisait : l'accueil. */
export const RETURN_PAGE_LIFETIME_MS = 60 * 60 * 1_000;
const MAX_PATH_LENGTH = 2_048;
/** Des chemins qui ne sont pas une page à retrouver. `/start/` : son message en attente est effacé. */
const NOT_A_PAGE = /^\/(?:sign|onboarding|api|start)(?:\/|$)/;

type ReturnPage = {
  /** Absent quand la session a pris fin sans page à retrouver. */
  path?: string;
  /** La personne avait une session, et elle a pris fin. */
  ended: boolean;
  /** Qui lisait cette page, quand l'application le sait. */
  person?: string;
  at: number;
};

/** Un chemin de cette application, ou rien : une adresse complète ou d'un autre site est refusée. */
export function pageInThisApp(path: unknown): string | undefined {
  if (typeof path !== "string" || path.length > MAX_PATH_LENGTH) return;
  // `//hote` et `/\hote` désignent un autre site pour un navigateur.
  if (!/^\/(?![/\\])/.test(path)) return;
  try {
    const here = window.location.origin;
    const url = new URL(path, here);
    if (url.origin !== here || url.pathname.startsWith("//")) return;
    // L'accueil seul n'est pas à retrouver ; une demande qu'il porte (`/?ask=…`), si.
    if (url.pathname === "/" && !url.search) return;
    if (NOT_A_PAGE.test(url.pathname)) return;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return;
  }
}

function read(): ReturnPage | undefined {
  try {
    const kept = JSON.parse(
      window.sessionStorage.getItem(KEY) ?? "null",
    ) as Partial<ReturnPage> | null;
    if (!kept || typeof kept.at !== "number") return;
    const age = Date.now() - kept.at;
    if (age < 0 || age > RETURN_PAGE_LIFETIME_MS) {
      forgetReturnPage();
      return;
    }
    return {
      path: pageInThisApp(kept.path),
      ended: kept.ended === true,
      person: typeof kept.person === "string" ? kept.person : undefined,
      at: kept.at,
    };
  } catch {
    // Un stockage interdit ou abîmé : la personne arrive à l'accueil, comme avant.
    return;
  }
}

type TabAccount = {
  person: string;
  /** Cette personne s'est déconnectée elle-même. */
  left: boolean;
};

/**
 * Le dernier compte lu ou écrit par cette page. Une déconnexion vide le stockage de tous les onglets
 * d'Escouade (`Clear-Site-Data`) : un onglet resté sur la page de connexion sait encore à qui il était.
 */
let lastPerson: string | undefined;

/** À l'ouverture de la page, avant qu'un autre onglet ne vide le stockage. */
export function recallTabAccount() {
  lastPerson = tabAccount()?.person;
}

function tabAccount(): TabAccount | undefined {
  try {
    const kept = JSON.parse(
      window.sessionStorage.getItem(ACCOUNT_KEY) ?? "null",
    ) as Partial<TabAccount> | null;
    return typeof kept?.person === "string"
      ? { person: kept.person, left: kept.left === true }
      : undefined;
  } catch {
    return;
  }
}

function rememberTabAccount(account: TabAccount) {
  lastPerson = account.person;
  try {
    window.sessionStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  } catch {
    // Stockage interdit : rien n'est gardé, la page à retrouver non plus.
  }
}

/** Garder la page demandée par une personne sans session, au nom du dernier compte de l'onglet. */
export function keepReturnPage(path: string) {
  const account = tabAccount();
  const earlier = read();
  // La page d'une autre personne ne passe pas au compte d'après.
  const before =
    earlier?.person === undefined || earlier.person === account?.person
      ? earlier
      : undefined;
  const asked = pageInThisApp(path);
  const page: ReturnPage = {
    path: asked ?? before?.path,
    ended: account?.left === false,
    person: account?.person,
    // La même page redemandée ne repart pas pour une heure.
    at: before && (!asked || asked === before.path) ? before.at : Date.now(),
  };
  if (!page.path && !page.ended) return;
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(page));
  } catch {
    // Stockage interdit : pas de retour, et la connexion marche.
  }
}

export function forgetReturnPage() {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Rien n'a pu y être gardé.
  }
}

/**
 * Cette personne est connectée dans cet onglet, sur n'importe quel écran, accueil des nouveaux compris :
 * la page d'une autre n'a plus personne à attendre.
 */
export function tabUsedBy(person: string) {
  const kept = read();
  if (kept?.person !== undefined && kept.person !== person) forgetReturnPage();
  rememberTabAccount({ person, left: false });
}

/** La session de cette personne a pris fin sans qu'elle se déconnecte : garder la page ouverte. */
export function sessionEndedOn(person: string) {
  rememberTabAccount({ person, left: false });
  try {
    const { pathname, search, hash } = window.location;
    keepReturnPage(`${pathname}${search}${hash}`);
  } catch {
    // Une page à retrouver ne retient jamais le départ vers la page de connexion.
  }
}

/** Cette personne s'est déconnectée, ici ou dans un autre onglet. */
export function signedOutBy(person: string | undefined) {
  forgetReturnPage();
  const known = person ?? tabAccount()?.person ?? lastPerson;
  if (known) rememberTabAccount({ person: known, left: true });
}

/** La page de connexion dit-elle que la session a pris fin ? */
export function sessionJustEnded(): boolean {
  return read()?.ended === true;
}

/**
 * La page à rouvrir pour cette personne qui vient d'arriver à l'accueil, une seule fois. Arrivée
 * ailleurs, ou à la place d'une autre personne, elle reste où elle est, et la page est oubliée.
 */
export function takeReturnPage(
  person: string,
  arrivedAt: string,
): string | undefined {
  const kept = read();
  forgetReturnPage();
  if (!kept || arrivedAt !== "/") return;
  if (kept.person !== undefined && kept.person !== person) return;
  return kept.path;
}
