// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#884) : le client de PISTE, la seule porte de ce serveur vers l'extérieur.
 *
 * Trois règles, tenues ici et nulle part ailleurs :
 *
 * - **Deux hôtes, pas un de plus.** Toute requête passe par {@link ClientPiste.sortir}, qui refuse
 *   une adresse hors des deux de l'environnement choisi (`./config.ts`), et une redirection : PISTE
 *   n'en fait pas, et en suivre une serait sortir vers une adresse que personne n'a choisie.
 * - **Les identifiants ne sortent que vers le point de jeton**, dans le corps de la requête. Aucun
 *   message d'erreur, aucun journal ne cite ni eux, ni le jeton, ni le corps d'une réponse de PISTE
 *   au point de jeton.
 * - **Le jeton vit en mémoire** jusqu'à son expiration (moins une marge), et se renouvelle une fois
 *   sur un 401 de l'API. Un second 401 est une erreur dite au modèle.
 */
import type { Configuration } from "./config";

/** Les erreurs que le modèle peut lire. `code` sert aux tests et au journal. */
export type CodeErreur =
  | "identifiants_absents"
  | "acces_refuse"
  | "quota"
  | "indisponible"
  | "introuvable"
  | "requete_refusee"
  | "sortie_refusee";

export class ErreurJudilibre extends Error {
  constructor(
    readonly code: CodeErreur,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Le délai d'une requête vers PISTE. Un appel d'outil en fait quatre au pire (jeton, API, nouveau
 * jeton, API) : 4 × 12 s restent sous le délai d'un appel chez Escouade (`CALL_TIMEOUT_MS`, 60 s,
 * `server/src/plugins/mcp.ts`), et sous `idleTimeout` (`./index.ts`). Le modèle lit ainsi notre
 * « indisponible », pas une coupure du transport.
 */
export const DELAI_MS = 12_000;
/** Le jeton est tenu pour expiré un peu avant son heure, pour ne pas partir avec un jeton mourant. */
const MARGE_EXPIRATION_MS = 60_000;
/** La durée admise quand PISTE ne dit pas celle du jeton. */
const DUREE_PAR_DEFAUT_S = 3_600;

type Journal = (ligne: string) => void;

export type OptionsClient = {
  configuration: Pick<Configuration, "adresses" | "identifiants">;
  /** Pour les tests : un faux PISTE. */
  fetch?: typeof fetch;
  maintenant?: () => number;
  journal?: Journal;
};

export class ClientPiste {
  private readonly adresses: Configuration["adresses"];
  private readonly identifiants: Configuration["identifiants"];
  private readonly hotes: ReadonlySet<string>;
  private readonly appeler: typeof fetch;
  private readonly maintenant: () => number;
  private readonly journal: Journal;
  private jeton: { valeur: string; expire: number } | null = null;

  constructor(options: OptionsClient) {
    this.adresses = options.configuration.adresses;
    this.identifiants = options.configuration.identifiants;
    this.hotes = new Set([
      new URL(this.adresses.jeton).host,
      new URL(this.adresses.api).host,
    ]);
    this.appeler = options.fetch ?? fetch;
    this.maintenant = options.maintenant ?? Date.now;
    this.journal = options.journal ?? ((ligne) => console.log(ligne));
  }

  /**
   * La seule sortie. Une adresse hors des deux hôtes, ou qui n'est pas en https, est refusée avant
   * tout envoi.
   */
  async sortir(adresse: string, init: RequestInit): Promise<Response> {
    let url: URL;
    try {
      url = new URL(adresse);
    } catch {
      throw new ErreurJudilibre(
        "sortie_refusee",
        "Adresse refusée par le connecteur Judilibre.",
      );
    }
    if (url.protocol !== "https:" || !this.hotes.has(url.host)) {
      this.journal(`sortie refusée vers ${url.host}`);
      throw new ErreurJudilibre(
        "sortie_refusee",
        "Le connecteur Judilibre n'appelle que PISTE ; cette adresse est refusée.",
      );
    }
    try {
      return await this.appeler(url, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(DELAI_MS),
      });
    } catch {
      // Le message d'une erreur réseau peut citer l'adresse et ses paramètres ; il n'est pas repris.
      throw indisponible("sans réponse");
    }
  }

  /** Le jeton en cache, ou un nouveau. */
  private async jetonValide(): Promise<string> {
    if (this.jeton && this.jeton.expire > this.maintenant()) {
      return this.jeton.valeur;
    }
    if (!this.identifiants) {
      throw new ErreurJudilibre(
        "identifiants_absents",
        "Le connecteur Judilibre n'est pas configuré : les identifiants PISTE manquent. Un administrateur doit poser PISTE_CLIENT_ID et PISTE_CLIENT_SECRET dans la configuration du service Judilibre, puis le redémarrer.",
      );
    }
    const corps = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.identifiants.id,
      client_secret: this.identifiants.secret,
      scope: "openid",
    });
    const reponse = await this.sortir(this.adresses.jeton, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: corps,
    });
    this.journal(`jeton PISTE : ${reponse.status}`);
    if (reponse.status === 400 || reponse.status === 401) {
      // Le corps n'est pas lu : un serveur OAuth peut y renvoyer l'identifiant reçu.
      await reponse.body?.cancel();
      throw new ErreurJudilibre(
        "acces_refuse",
        "PISTE refuse les identifiants du connecteur Judilibre. Un administrateur doit vérifier PISTE_CLIENT_ID et PISTE_CLIENT_SECRET, et l'environnement choisi (bac à sable ou production).",
      );
    }
    if (reponse.status === 429) {
      await reponse.body?.cancel();
      throw quota();
    }
    if (!reponse.ok) {
      await reponse.body?.cancel();
      throw indisponible(String(reponse.status));
    }
    let donnees: { access_token?: unknown; expires_in?: unknown };
    try {
      donnees = (await reponse.json()) as typeof donnees;
    } catch {
      throw indisponible("réponse illisible");
    }
    if (typeof donnees.access_token !== "string" || !donnees.access_token) {
      throw indisponible("jeton absent");
    }
    const duree =
      typeof donnees.expires_in === "number" && donnees.expires_in > 0
        ? donnees.expires_in
        : DUREE_PAR_DEFAUT_S;
    this.jeton = {
      valeur: donnees.access_token,
      expire: this.maintenant() + duree * 1000 - MARGE_EXPIRATION_MS,
    };
    return this.jeton.valeur;
  }

  /**
   * Un GET sur l'API Judilibre, en JSON. Un 401 renouvelle le jeton une fois ; un second est une
   * erreur. Les autres statuts deviennent l'erreur que le modèle lit.
   */
  async lire(
    chemin: "/search" | "/decision" | "/taxonomy",
    parametres: URLSearchParams,
  ): Promise<unknown> {
    const adresse = `${this.adresses.api}${chemin}?${parametres}`;
    let reponse: Response | null = null;
    for (let essai = 0; essai < 2; essai++) {
      const jeton = await this.jetonValide();
      reponse = await this.sortir(adresse, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${jeton}`,
          Accept: "application/json",
        },
      });
      this.journal(`Judilibre ${chemin} : ${reponse.status}`);
      if (reponse.status !== 401) break;
      await reponse.body?.cancel();
      this.jeton = null;
    }
    if (!reponse) throw indisponible("sans réponse");
    if (reponse.status === 401 || reponse.status === 403) {
      await reponse.body?.cancel();
      throw new ErreurJudilibre(
        "acces_refuse",
        "PISTE refuse l'accès à Judilibre au connecteur, même avec un nouveau jeton. Un administrateur doit vérifier que l'application PISTE a souscrit à l'API Judilibre et accepté ses conditions générales d'utilisation.",
      );
    }
    if (reponse.status === 404) {
      await reponse.body?.cancel();
      throw new ErreurJudilibre(
        "introuvable",
        "Judilibre ne connaît pas cette décision. Vérifiez l'identifiant donné par rechercher_decisions ; ne citez pas une décision que vous n'avez pas pu lire.",
      );
    }
    if (reponse.status === 429) {
      await reponse.body?.cancel();
      throw quota();
    }
    if (reponse.status === 400 || reponse.status === 416) {
      throw new ErreurJudilibre(
        "requete_refusee",
        `Judilibre refuse la requête${await motifRefus(reponse)}. Corrigez les paramètres ; les valeurs admises d'un filtre se lisent avec lister_valeurs.`,
      );
    }
    if (!reponse.ok) {
      await reponse.body?.cancel();
      throw indisponible(String(reponse.status));
    }
    try {
      return await reponse.json();
    } catch {
      throw indisponible("réponse illisible");
    }
  }
}

function quota() {
  return new ErreurJudilibre(
    "quota",
    "Le quota de requêtes de Judilibre est atteint. Attendez quelques minutes avant de réessayer, et n'enchaînez pas les appels.",
  );
}

function indisponible(detail: string) {
  return new ErreurJudilibre(
    "indisponible",
    `Judilibre est indisponible pour le moment (${detail}). Réessayez plus tard ; ne répondez pas de mémoire à la place.`,
  );
}

/**
 * Ce que Judilibre dit d'un 400 : ses messages de validation (`errors[].msg` et `param`), bornés.
 * Ils décrivent la requête, jamais les identifiants, qui ne passent pas par l'API.
 */
async function motifRefus(reponse: Response): Promise<string> {
  try {
    const corps = (await reponse.json()) as {
      errors?: { msg?: unknown; param?: unknown }[];
    };
    const motifs = (Array.isArray(corps.errors) ? corps.errors : [])
      .slice(0, 5)
      .map((erreur) =>
        [erreur.param, erreur.msg]
          .filter((part) => typeof part === "string" && part)
          .join(" : "),
      )
      .filter(Boolean);
    const texte = motifs.join(" ; ").slice(0, 500);
    return texte ? ` (${texte})` : "";
  } catch {
    return "";
  }
}
