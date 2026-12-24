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
 * Sur un poste partagé, la page ne revient qu'à la personne qui la lisait : son identifiant est gardé
 * avec elle, quand il est connu. Une déconnexion voulue l'oublie (`mutations.ts`).
 */

const KEY = "escouade-page-a-retrouver";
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
    if (url.pathname === "/" || NOT_A_PAGE.test(url.pathname)) return;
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
    if (age < 0 || age > RETURN_PAGE_LIFETIME_MS) return;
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

/**
 * Garder la page que la personne quitte pour se connecter. La garde de l'application et la fin de
 * session peuvent passer toutes les deux, dans un ordre ou dans l'autre : la seconde complète la
 * première.
 */
export function keepReturnPage(
  path: string,
  { ended = false, person }: { ended?: boolean; person?: string } = {},
) {
  const before = read();
  const page: ReturnPage = {
    path: pageInThisApp(path) ?? before?.path,
    ended: ended || before?.ended === true,
    person: person ?? before?.person,
    at: Date.now(),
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
