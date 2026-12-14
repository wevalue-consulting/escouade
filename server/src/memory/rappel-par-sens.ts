// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { personalMemories } from "../db/schema/memory";
import { EMBEDDING_DIMENSIONS } from "./dimension";
import { albertFor, albertSetupCause } from "../plugins/catalogue";
import { jsonWithin } from "../plugins/lasuite-docs";

/**
 * Escouade (#8) : le rappel par sens des mémoires personnelles, par pgvector, avec les vecteurs
 * (embeddings) que calcule le fournisseur des modèles.
 *
 * AUCUNE ADRESSE NI CLÉ NOUVELLE. L'appel part à `OPENAI_BASE_URL` suivie de `/embeddings`, avec
 * `OPENAI_API_KEY` : l'adresse et la clé des modèles, lues et vérifiées comme pour les collections
 * Albert (`albertFor`, `plugins/albert-config.ts`), à chaque usage. Les mêmes règles valent : https,
 * ou http pour un hôte nommé dans `MCP_ALLOWED_HOSTS` ; jamais l'adresse des identifiants du cloud ;
 * une redirection n'est jamais suivie. Aucune autre adresse n'est appelée, aucun autre service.
 *
 * CE QUI PART. Le texte de la mémoire, pour son vecteur, et le texte d'une recherche dans la mémoire
 * (l'argument `search` de `recall_personal_memory`), pour le sien. Rien d'autre : ni la personne, ni
 * le collègue IA, ni l'identifiant de la mémoire. Le rattrapage envoie le texte de toute mémoire
 * allumée et non oubliée, y compris celles qu'aucun collègue IA ne peut plus rappeler (services
 * quittés, preuve Grist perdue, application qu'il ne détient plus).
 *
 * LE RAPPEL PAR MOTS RESTE. Sans configuration, coupé par `MEMOIRE_RAPPEL_PAR_SENS=coupe`, ou quand
 * le fournisseur ne répond pas, la mémoire se rappelle par mots, comme avant (`store.ts`) : le rappel
 * par sens s'y ajoute, il ne le remplace pas. Une panne est écrite au journal, avec le statut et la
 * cause, et suspend les appels, par deux pauses séparées :
 * - le calcul des vecteurs (écriture, rattrapage) : une minute, puis deux fois plus à chaque panne
 *   qui suit sans lot réussi entre elles, une heure au plus. Un fournisseur tombé ne coûte pas un
 *   appel par mémoire à chaque passage ;
 * - les recherches : une minute, fixe, ouverte seulement quand une recherche échoue sur une panne
 *   générale (réseau, délai, clé refusée en 401 ou 403, quota en 429). Une autre erreur d'une
 *   recherche ne vaut que pour elle. Un fournisseur tombé ne coûte pas un délai à chaque rappel.
 * Une panne du calcul ne coupe jamais les recherches : un lot en 503, ou des textes refusés en
 * série, laissent le rappel par sens des mémoires qui ont déjà leur vecteur.
 *
 * UN REFUS N'EST PAS TOUJOURS CELUI D'UN TEXTE. Un lot refusé (400, 413, 422) est essayé texte par
 * texte, {@link ESSAIS_SEULS_PAR_PASSAGE} textes au plus par passage. Quand des textes différents,
 * envoyés seuls, sont refusés {@link REFUS_AVANT_PANNE} fois de suite, le refus vient du modèle ou de
 * la requête (Albert répond 422 à un modèle qui n'est pas un modèle d'embeddings) : c'est une panne.
 *
 * LE VECTEUR SUIT LE TEXTE. Il est calculé à l'écriture d'une mémoire, sans la faire attendre, et
 * remis à NULL quand le texte change ou que la mémoire est oubliée (`store.ts`). Un vecteur n'est
 * écrit que si le texte est encore celui qui est parti. Le rattrapage calcule ceux qui manquent,
 * par lots, en tâche de fond, et reprend au passage suivant après une erreur. Il recalcule aussi
 * ceux d'un autre modèle : le rappel par sens ne compare que des vecteurs du modèle configuré.
 */

/**
 * Le modèle d'embeddings d'Albert : `bge-m3`, 1024 dimensions, « le seul modèle d'embeddings
 * disponible sur Albert API » (guide d'Albert, https://guides.ia.numerique.gouv.fr/albert-api/guides/embeddings,
 * lu le 9 décembre 2026).
 */
export const MODELE_PAR_DEFAUT = "openweight-embeddings";

/** Un appel à l'écriture ou au rattrapage : un lot de textes. */
export const DELAI_LOT_MS = 30_000;
/** Un appel pendant un tour, pour une recherche : court, le tour attend. */
export const DELAI_RECHERCHE_MS = 5_000;
/** Combien de textes partent ensemble. */
export const TAILLE_LOT = 32;
/** Combien de lots un passage du rattrapage envoie au plus ; le suivant reprend la suite. */
export const LOTS_PAR_PASSAGE = 50;
/** Combien de mémoires le rappel par sens ajoute au plus à celles du rappel par mots. */
export const PROCHES = 10;
/** Après une panne, combien de temps aucun appel ne part ; la pause double à chaque panne de suite. */
export const PAUSE_APRES_PANNE_MS = 60_000;
/** La plus longue pause. */
export const PAUSE_MAX_MS = 60 * 60_000;
/** La pause des recherches, après une panne générale d'une recherche : courte, et fixe. */
export const PAUSE_RECHERCHE_MS = 60_000;
/** Combien de textes un passage du rattrapage (ou une écriture) essaie un à un au plus. */
export const ESSAIS_SEULS_PAR_PASSAGE = 8;
/** Combien de textes différents, refusés seuls de suite, font une panne. */
export const REFUS_AVANT_PANNE = 3;

/** La pause après la n-ième panne de suite : 1, 2, 4, 8… minutes, une heure au plus. */
export const dureeDePause = (pannesDeSuite: number) =>
  Math.min(
    PAUSE_APRES_PANNE_MS * 2 ** Math.min(Math.max(pannesDeSuite - 1, 0), 10),
    PAUSE_MAX_MS,
  );

/** Le plus long corps de réponse lu, en caractères : un lot de 32 vecteurs en fait moins de 1 Mo. */
const REPONSE_MAX = 4_000_000;
/** Une clé telle qu'un en-tête la porte : la même règle que `albert-config.ts`. */
const MODELE = /^[\x21-\x7e]{1,200}$/;

export type ReglagesRappelParSens = {
  /** `MEMOIRE_RAPPEL_PAR_SENS=coupe` : aucun appel, le rappel par mots seul. */
  actif: boolean;
  /** `MEMOIRE_MODELE_EMBEDDINGS`, ou le modèle d'Albert. */
  modele: string;
};

type Environment = Record<string, string | undefined>;

/**
 * Les réglages, lus au démarrage (`loadConfig`). Une valeur qu'on ne comprend pas refuse le
 * démarrage : un `MEMOIRE_RAPPEL_PAR_SENS=off` écrit pour couper ne doit pas laisser partir les
 * textes.
 */
export function lireReglagesRappelParSens(
  environment: Environment,
): ReglagesRappelParSens {
  const interrupteur = environment.MEMOIRE_RAPPEL_PAR_SENS?.trim();
  if (interrupteur && interrupteur !== "actif" && interrupteur !== "coupe")
    throw new Error(
      `La valeur « ${interrupteur} » de MEMOIRE_RAPPEL_PAR_SENS n'est pas reconnue : les valeurs admises sont actif et coupe.`,
    );
  const modele =
    environment.MEMOIRE_MODELE_EMBEDDINGS?.trim() || MODELE_PAR_DEFAUT;
  if (!MODELE.test(modele))
    throw new Error(
      "MEMOIRE_MODELE_EMBEDDINGS doit nommer un modèle : des caractères imprimables, sans espace, 200 au plus.",
    );
  return { actif: interrupteur !== "coupe", modele };
}

export type Vectorisation =
  | { ok: true; vecteurs: number[][] }
  | {
      ok: false;
      cause: string;
      /** Le statut HTTP de la réponse, s'il y en a eu une. */
      statut?: number;
      /**
       * La panne vaut pour tout appel, quel que soit son contenu : réseau, délai, clé refusée (401,
       * 403), quota (429). Seule une panne générale d'une recherche suspend les recherches.
       */
      generale?: boolean;
      /**
       * Le fournisseur a refusé ce qu'on lui a envoyé (400, 413, 422) : un texte du lot peut en
       * être la cause, et chacun est alors essayé seul. Sinon (réseau, délai, clé, quota, 5xx), le
       * fournisseur ne répond pas, et rien ne repart avant la fin de la pause.
       */
      refusDuContenu: boolean;
    };

/** Ce qui calcule les vecteurs : le fournisseur des modèles, ou un faux dans les tests. */
export type Vectoriseur = {
  readonly modele: string;
  /** Pourquoi aucun appel ne part, ou null. Lu à chaque usage, sans appel. */
  fermeture(): string | null;
  /** Les vecteurs des textes, dans leur ordre. */
  vectoriser(textes: string[], delaiMs: number): Promise<Vectorisation>;
};

const nombres = (valeur: unknown): valeur is number[] =>
  Array.isArray(valeur) &&
  valeur.every((x) => typeof x === "number" && Number.isFinite(x));

/**
 * Les vecteurs d'une réponse au format OpenAI (`{ data: [{ index, embedding }] }`), dans l'ordre
 * des textes, ou ce qui ne va pas. Chaque texte a exactement un vecteur, de la dimension de la
 * colonne.
 */
export function lireVecteurs(
  reponse: unknown,
  attendus: number,
  modele: string,
): { ok: true; vecteurs: number[][] } | { ok: false; cause: string } {
  const data =
    reponse && typeof reponse === "object" && "data" in reponse
      ? (reponse as { data: unknown }).data
      : undefined;
  if (!Array.isArray(data) || data.length !== attendus)
    return {
      ok: false,
      cause: "La réponse du fournisseur ne porte pas un vecteur par texte.",
    };
  const vecteurs: (number[] | undefined)[] = new Array(attendus);
  for (const element of data) {
    const { index, embedding } = (element ?? {}) as Record<string, unknown>;
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= attendus ||
      vecteurs[index] !== undefined ||
      !nombres(embedding)
    )
      return {
        ok: false,
        cause: "La réponse du fournisseur ne se lit pas comme des vecteurs.",
      };
    if (embedding.length !== EMBEDDING_DIMENSIONS)
      return {
        ok: false,
        cause: `Le modèle ${modele} rend des vecteurs de ${embedding.length} dimensions ; la mémoire en attend ${EMBEDDING_DIMENSIONS}. Choisissez un modèle de ${EMBEDDING_DIMENSIONS} dimensions dans MEMOIRE_MODELE_EMBEDDINGS.`,
      };
    vecteurs[index] = embedding;
  }
  return { ok: true, vecteurs: vecteurs as number[][] };
}

/**
 * Le fournisseur des modèles : `POST <OPENAI_BASE_URL>/embeddings`, au format OpenAI qu'Albert
 * suit (https://guides.ia.numerique.gouv.fr/albert-api/api-reference/liste-des-endpoint/embeddings).
 * `fetch` est un paramètre pour les tests ; le serveur prend celui du processus.
 */
export function vectoriseurDuFournisseur(options: {
  reglages: ReglagesRappelParSens;
  environment?: Environment;
  fetch?: typeof fetch;
}): Vectoriseur {
  const { reglages } = options;
  const environment = options.environment ?? process.env;
  const appeler = options.fetch ?? fetch;
  return {
    modele: reglages.modele,
    fermeture() {
      if (!reglages.actif) return "MEMOIRE_RAPPEL_PAR_SENS=coupe.";
      return albertSetupCause(environment);
    },
    async vectoriser(textes, delaiMs) {
      const injoignable = (cause: string) => ({
        ok: false as const,
        cause,
        refusDuContenu: false,
      });
      if (!reglages.actif) return injoignable("MEMOIRE_RAPPEL_PAR_SENS=coupe.");
      const configuration = albertFor(environment);
      if (!configuration)
        return injoignable(
          albertSetupCause(environment) ?? "La configuration manque.",
        );
      let reponse: Response;
      try {
        reponse = await appeler(`${configuration.apiUrl}/embeddings`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${configuration.apiKey}`,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: reglages.modele,
            input: textes,
            encoding_format: "float",
          }),
          redirect: "manual",
          signal: AbortSignal.timeout(delaiMs),
        });
      } catch (error) {
        return {
          ...injoignable(
            error instanceof Error && error.name === "TimeoutError"
              ? "Le fournisseur n'a pas répondu à temps."
              : "Le fournisseur est injoignable.",
          ),
          generale: true,
        };
      }
      if (
        reponse.type === "opaqueredirect" ||
        (reponse.status >= 300 && reponse.status < 400)
      ) {
        await reponse.body?.cancel().catch(() => {});
        return injoignable(
          "Le fournisseur a répondu par une redirection, qui n'est pas suivie : seule l'adresse écrite dans OPENAI_BASE_URL est appelée.",
        );
      }
      if (!reponse.ok) {
        await reponse.body?.cancel().catch(() => {});
        const statut = reponse.status;
        if (statut === 400 || statut === 413 || statut === 422)
          return {
            ok: false,
            cause:
              statut === 413
                ? "Le fournisseur a refusé la requête, trop grosse (413)."
                : `Le fournisseur a refusé la requête (${statut}) : un texte, ou le modèle ${reglages.modele}.`,
            statut,
            refusDuContenu: true,
          };
        return {
          ...injoignable(
            statut === 401 || statut === 403
              ? `Le fournisseur a refusé la clé de ce déploiement (${statut}).`
              : statut === 404
                ? `Le fournisseur ne connaît pas le modèle ${reglages.modele} ou l'adresse des embeddings (404).`
                : statut === 429
                  ? "Le fournisseur limite les requêtes (429)."
                  : `Le fournisseur a répondu ${statut}.`,
          ),
          statut,
          generale: statut === 401 || statut === 403 || statut === 429,
        };
      }
      const lu = await jsonWithin(reponse, REPONSE_MAX);
      if (!lu.ok)
        return injoignable("La réponse du fournisseur ne se lit pas.");
      const vecteurs = lireVecteurs(lu.value, textes.length, reglages.modele);
      return vecteurs.ok ? vecteurs : injoignable(vecteurs.cause);
    },
  };
}

/** Une ligne du journal, en JSON comme les autres lignes du serveur. */
function ligne(
  etat: "ferme" | "ouvert" | "indisponible" | "rattrapage",
  details: Record<string, unknown>,
): string {
  return JSON.stringify({
    type: "memoire-rappel-par-sens",
    etat,
    ...details,
    timestamp: new Date().toISOString(),
  });
}

/** Un vecteur tel que Postgres le lit (`'[0.1,0.2]'::vector`). */
export const enVecteur = (vecteur: readonly number[]) =>
  sql`${JSON.stringify(vecteur)}::vector(${sql.raw(String(EMBEDDING_DIMENSIONS))})`;

export type RapportRattrapage = {
  /** Vecteurs écrits. */
  calcules: number;
  /** Textes que le fournisseur a refusés un à un : repris au tour suivant de la table. */
  refuses: number;
  /** La cause du dernier refus, avec son statut, ou null. */
  dernierRefus: string | null;
  /** Pourquoi le passage s'est arrêté avant la fin, ou null. */
  arret: string | null;
};

/** Ce qu'a donné un lot. */
type Traitement = {
  calcules: number;
  refuses: number;
  dernierRefus: string | null;
  /** La dernière mémoire du lot traitée, écrite ou refusée : le rattrapage reprend après elle. */
  jusqua: string | null;
  /** Pourquoi le traitement s'est arrêté, ou null. */
  arret: string | null;
  /** L'appel du lot entier a échoué : ni fermé, ni en pause, ni un refus. */
  lotEnPanne: boolean;
};

/**
 * Le rappel par sens : le vecteur d'une recherche, le calcul à l'écriture, le rattrapage. Une seule
 * instance par serveur, que `index.ts` donne au magasin de la mémoire (`store.ts`). Le serveur ne
 * tourne qu'en un exemplaire par base (`verrou-instance.ts`) : le rattrapage n'a pas à se partager.
 */
export function createRappelParSens(options: {
  database: Database;
  vectoriseur: Vectoriseur;
  journal?: (ligne: string) => void;
  maintenant?: () => number;
}) {
  const { database, vectoriseur } = options;
  const journal = options.journal ?? ((texte: string) => console.error(texte));
  const maintenant = options.maintenant ?? Date.now;
  /** La pause du calcul des vecteurs (écriture, rattrapage), qui s'allonge. */
  let pauseLotsJusqua = 0;
  /** Les pannes du calcul sans lot réussi entre elles : la pause double à chacune. */
  let pannesDeSuite = 0;
  /** La pause des recherches, courte et fixe, et la prochaine ligne de journal permise. */
  let pauseRecherchesJusqua = 0;
  let journalRecherchesJusqua = 0;
  /** Les textes différents refusés seuls de suite, et le dernier. */
  let refusDeSuite = 0;
  let dernierRefuse: string | null = null;
  /** Le rattrapage reprend après cet identifiant ; vide, au début de la table. */
  let curseur = "";
  /** La taille du prochain lot du rattrapage : coupée en deux après une panne, puis rendue. */
  let taille = TAILLE_LOT;
  const enCours = new Set<Promise<unknown>>();

  /**
   * Une panne du calcul : une ligne au journal, avec le statut et la cause, et une pause qui
   * s'allonge. Elle ne touche pas les recherches.
   */
  function panne(
    operation: "ecriture" | "rattrapage",
    cause: string,
    statut: number | undefined,
  ) {
    pannesDeSuite += 1;
    const pause = dureeDePause(pannesDeSuite);
    pauseLotsJusqua = maintenant() + pause;
    journal(
      ligne("indisponible", {
        operation,
        statut: statut ?? null,
        cause,
        pauseSecondes: pause / 1000,
        suite: `Le calcul des vecteurs reprend dans ${pause / 60_000} min ; les recherches ne sont pas suspendues.`,
      }),
    );
  }

  /**
   * Une recherche qui échoue se fait par mots. Elle n'ouvre la pause des recherches, courte et fixe,
   * que sur une panne générale (réseau, délai, 401, 403, 429) : une autre erreur ne vaut que pour
   * elle. Le journal le dit à l'ouverture d'une pause, et sinon au plus une fois par minute.
   */
  function echecDeRecherche(resultat: Extract<Vectorisation, { ok: false }>) {
    const instant = maintenant();
    const pause = resultat.generale === true;
    if (pause) pauseRecherchesJusqua = instant + PAUSE_RECHERCHE_MS;
    if (!pause && instant < journalRecherchesJusqua) return;
    journalRecherchesJusqua = instant + PAUSE_RECHERCHE_MS;
    journal(
      ligne("indisponible", {
        operation: "rappel",
        statut: resultat.statut ?? null,
        cause: resultat.cause,
        pauseSecondes: pause ? PAUSE_RECHERCHE_MS / 1000 : 0,
        suite: pause
          ? "Les recherches se font par mots pendant une minute."
          : "Cette recherche se fait par mots.",
      }),
    );
  }

  /**
   * Un lot du calcul, ou rien pendant sa pause. Une panne est écrite une fois et ouvre la pause : les
   * lots suivants n'attendent pas un fournisseur tombé. Des textes différents refusés seuls de suite
   * sont une panne aussi : le modèle ou la requête est en cause, pas un texte.
   */
  async function vectoriserLot(
    textes: string[],
    operation: "ecriture" | "rattrapage",
  ): Promise<Vectorisation | null> {
    if (vectoriseur.fermeture() !== null) return null;
    if (maintenant() < pauseLotsJusqua) return null;
    const resultat = await vectoriseur.vectoriser(textes, DELAI_LOT_MS);
    if (resultat.ok) {
      pannesDeSuite = 0;
      refusDeSuite = 0;
      dernierRefuse = null;
      return resultat;
    }
    if (!resultat.refusDuContenu) {
      panne(operation, resultat.cause, resultat.statut);
      return resultat;
    }
    // Un lot refusé : chacun de ses textes sera essayé seul. Le refus d'un texte seul compte.
    const [texte] = textes;
    if (textes.length !== 1 || texte === undefined) return resultat;
    if (texte !== dernierRefuse) {
      refusDeSuite += 1;
      dernierRefuse = texte;
    }
    if (refusDeSuite < REFUS_AVANT_PANNE) return resultat;
    refusDeSuite = 0;
    dernierRefuse = null;
    const cause = `${resultat.cause} Le fournisseur refuse aussi ${REFUS_AVANT_PANNE} textes différents envoyés seuls : le modèle ou la requête est en cause, pas un texte. Vérifiez MEMOIRE_MODELE_EMBEDDINGS.`;
    panne(operation, cause, resultat.statut);
    return { ok: false, cause, statut: resultat.statut, refusDuContenu: false };
  }

  /** Les mémoires qui attendent un vecteur du modèle configuré, parmi `ids` ou après `apres`. */
  function sansVecteur(
    filtre: { ids: string[] } | { apres: string },
    limite = TAILLE_LOT,
  ) {
    return database
      .select({ id: personalMemories.id, content: personalMemories.content })
      .from(personalMemories)
      .where(
        and(
          isNull(personalMemories.deletedAt),
          eq(personalMemories.enabled, true),
          sql`${personalMemories.content} <> ''`,
          or(
            isNull(personalMemories.embedding),
            sql`${personalMemories.embeddingModel} IS DISTINCT FROM ${vectoriseur.modele}`,
          ),
          "ids" in filtre
            ? inArray(personalMemories.id, filtre.ids)
            : gt(personalMemories.id, filtre.apres),
        ),
      )
      .orderBy(asc(personalMemories.id))
      .limit(limite);
  }

  /** Écrit chaque vecteur, seulement si la mémoire porte encore le texte qui est parti. */
  async function ecrire(
    lignes: { id: string; content: string }[],
    vecteurs: number[][],
  ): Promise<number> {
    let ecrits = 0;
    for (const [rang, memoire] of lignes.entries()) {
      const vecteur = vecteurs[rang];
      if (!vecteur) continue;
      const ecrit = await database
        .update(personalMemories)
        .set({
          embedding: sql`${enVecteur(vecteur)}`,
          embeddingModel: vectoriseur.modele,
        })
        .where(
          and(
            eq(personalMemories.id, memoire.id),
            eq(personalMemories.content, memoire.content),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning({ id: personalMemories.id });
      ecrits += ecrit.length;
    }
    return ecrits;
  }

  /**
   * Un lot : ses vecteurs, ou, si le fournisseur refuse ce qu'on lui envoie, chaque texte seul, dans
   * la limite de `budget.essaisSeuls`. Rend ce qui a été écrit ou refusé, et ce qui arrête le passage.
   */
  async function traiterLot(
    lignes: { id: string; content: string }[],
    operation: "ecriture" | "rattrapage",
    budget: { essaisSeuls: number },
  ): Promise<Traitement> {
    const issue: Traitement = {
      calcules: 0,
      refuses: 0,
      dernierRefus: null,
      jusqua: null,
      arret: null,
      lotEnPanne: false,
    };
    const resultat = await vectoriserLot(
      lignes.map((memoire) => memoire.content),
      operation,
    );
    if (resultat === null) return { ...issue, arret: "fermé ou en pause" };
    if (resultat.ok)
      return {
        ...issue,
        calcules: await ecrire(lignes, resultat.vecteurs),
        jusqua: lignes.at(-1)?.id ?? null,
      };
    if (!resultat.refusDuContenu)
      return { ...issue, arret: resultat.cause, lotEnPanne: true };
    issue.dernierRefus = resultat.cause;
    if (lignes.length === 1)
      return { ...issue, refuses: 1, jusqua: lignes[0]?.id ?? null };
    for (const memoire of lignes) {
      if (budget.essaisSeuls <= 0)
        return {
          ...issue,
          arret: `${ESSAIS_SEULS_PAR_PASSAGE} textes essayés un à un : la suite au passage suivant.`,
        };
      budget.essaisSeuls -= 1;
      const seul = await traiterLot([memoire], operation, budget);
      issue.calcules += seul.calcules;
      issue.refuses += seul.refuses;
      issue.dernierRefus = seul.dernierRefus ?? issue.dernierRefus;
      if (seul.arret !== null) return { ...issue, arret: seul.arret };
      issue.jusqua = memoire.id;
    }
    return issue;
  }

  return {
    get modele() {
      return vectoriseur.modele;
    },

    /** Ce que le serveur écrit au démarrage : ouvert, avec le modèle, ou fermé, avec la cause. */
    etat(): string {
      const cause = vectoriseur.fermeture();
      return cause === null
        ? ligne("ouvert", { modele: vectoriseur.modele })
        : ligne("ferme", {
            cause,
            suite: "Les mémoires se rappellent par mots.",
          });
    },

    /**
     * Le vecteur d'une recherche, ou null : fermé, pendant la pause des recherches, ou le
     * fournisseur n'a pas répondu (écrit au journal). La pause du calcul ne compte pas ici.
     */
    async vecteurDeRecherche(
      texte: string,
    ): Promise<{ vecteur: number[]; modele: string } | null> {
      if (vectoriseur.fermeture() !== null) return null;
      if (maintenant() < pauseRecherchesJusqua) return null;
      const resultat = await vectoriseur.vectoriser(
        [texte],
        DELAI_RECHERCHE_MS,
      );
      if (!resultat.ok) {
        echecDeRecherche(resultat);
        return null;
      }
      const vecteur = resultat.vecteurs[0];
      return vecteur ? { vecteur, modele: vectoriseur.modele } : null;
    },

    /**
     * Après l'écriture de ces mémoires : leurs vecteurs, sans faire attendre l'écriture. Une panne
     * est écrite au journal ; le rattrapage reprendra ces mémoires.
     */
    apresEcriture(ids: readonly string[]): void {
      if (ids.length === 0 || vectoriseur.fermeture() !== null) return;
      const travail = (async () => {
        const budget = { essaisSeuls: ESSAIS_SEULS_PAR_PASSAGE };
        for (let debut = 0; debut < ids.length; debut += TAILLE_LOT) {
          const lignes = await sansVecteur({
            ids: ids.slice(debut, debut + TAILLE_LOT),
          });
          if (lignes.length === 0) continue;
          const lot = await traiterLot(lignes, "ecriture", budget);
          if (lot.arret !== null) return;
        }
      })()
        .catch((error: unknown) => {
          journal(
            ligne("indisponible", {
              operation: "ecriture",
              cause: error instanceof Error ? error.name : "UnknownError",
            }),
          );
        })
        .finally(() => enCours.delete(travail));
      enCours.add(travail);
    },

    /** Pour les tests : attend la fin des calculs lancés à l'écriture. */
    async calculsTermines(): Promise<void> {
      while (enCours.size > 0) await Promise.all([...enCours]);
    },

    /**
     * Un passage du rattrapage : les mémoires sans vecteur du modèle configuré, par lots de
     * {@link TAILLE_LOT} au plus, dans l'ordre de leur identifiant, {@link LOTS_PAR_PASSAGE} lots
     * au plus, à partir d'un curseur qui avance d'un passage à l'autre. Au bout de la table, le
     * passage suivant repart du début, où attendent les textes refusés et ceux qu'une panne a sautés.
     *
     * Une panne arrête le passage. Sur un lot qui échoue, le passage suivant reprend au même endroit
     * avec un lot deux fois plus petit, et un texte seul qui échoue encore est sauté jusqu'au tour
     * suivant : un lot qui fait toujours échouer le fournisseur (trop gros, ou un texte qui le fait
     * tomber) ne bloque pas le rattrapage. Après un lot réussi, la taille double, jusqu'à
     * {@link TAILLE_LOT}.
     */
    async rattraper(): Promise<RapportRattrapage> {
      const rapport: RapportRattrapage = {
        calcules: 0,
        refuses: 0,
        dernierRefus: null,
        arret: null,
      };
      const fermeture = vectoriseur.fermeture();
      if (fermeture !== null) return { ...rapport, arret: fermeture };
      const budget = { essaisSeuls: ESSAIS_SEULS_PAR_PASSAGE };
      for (let lot = 0; lot < LOTS_PAR_PASSAGE; lot++) {
        const lignes = await sansVecteur({ apres: curseur }, taille);
        const derniere = lignes.at(-1);
        if (!derniere) {
          curseur = "";
          break;
        }
        const traite = await traiterLot(lignes, "rattrapage", budget);
        rapport.calcules += traite.calcules;
        rapport.refuses += traite.refuses;
        rapport.dernierRefus = traite.dernierRefus ?? rapport.dernierRefus;
        if (traite.jusqua !== null) curseur = traite.jusqua;
        if (traite.lotEnPanne) {
          if (lignes.length > 1) taille = Math.ceil(lignes.length / 2);
          else curseur = derniere.id;
        } else if (traite.arret === null)
          taille = Math.min(TAILLE_LOT, taille * 2);
        if (traite.arret !== null) {
          rapport.arret = traite.arret;
          break;
        }
      }
      if (rapport.calcules > 0 || rapport.refuses > 0)
        journal(
          ligne("rattrapage", { ...rapport, modele: vectoriseur.modele }),
        );
      return rapport;
    },
  };
}

export type RappelParSens = ReturnType<typeof createRappelParSens>;

/** Le rythme du rattrapage : un premier passage peu après le démarrage, puis toutes les 5 minutes. */
export const RATTRAPAGE_PREMIER_MS = 30_000;
export const RATTRAPAGE_TOUTES_LES_MS = 5 * 60_000;
