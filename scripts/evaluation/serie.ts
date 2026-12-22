// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { echantillon, fichierDeLivrable, neutraliser } from "./aveugle";
import { type Cas, type Forme, messageDuCas, type Temoins } from "./cas";
import {
  OUTILS_D_ECRITURE,
  type Verification,
  verifierPassage,
  verifierTemoins,
} from "./criteres";
import { type CarteTranchee, demarrerDecideur } from "./decideur";
import { graineAveugle, generateur, melanger } from "./hasard";
import {
  ADMINISTRATEUR_UNIQUE,
  type Base,
  coutAvecCache,
  coutHaut,
  type EtatDeConsultation,
  estRefusDuBudget,
  type FilDeSousAgent,
  filsDesSousAgents,
  type GenreDeRefus,
  genreDeLaPhrase,
  livrableDesMessages,
  lireRefusDuJournal,
  outilsDesMessages,
  type Prix,
  type RefusLu,
  type RemiseAZero,
  usageDesEvenements,
} from "./mesures";
import type { Sortie } from "./sortie";
import { envoyerTour, type FinDuTour, nouveauFil, type Tour } from "./tour";

/**
 * Une série de passages de la mesure du pari (spec 06, « Mesure du pari de la spec 01 ») : l'ordre
 * tiré au sort, un passage à la fois, le décideur, les mesures, la règle de rejeu, le plafond, puis
 * les résultats et l'échantillon de la note à l'aveugle.
 *
 * Deux modes :
 * - le PILOTE : les livrables écrits à la main d'abord, sans modèle ; puis une seule tâche (la plus
 *   lourde), un passage par configuration ; puis l'extrapolation, coût du pilote × 30 × 1,1, plus ce
 *   que le pilote a déjà coûté. Si elle dépasse le plafond, la série ne doit pas partir ;
 * - la SÉRIE : elle lit les résultats du pilote du même jour, refuse de partir si l'extrapolation
 *   dépasse le plafond, puis passe chaque cas trois fois.
 *
 * LE PLAFOND EST UNE GARDE DURE. Avant chaque tentative, rejeux compris, la dépense comptée (toute
 * l'entrée au prix plein, refus compris) est comparée au plafond de deux façons, et la tentative ne
 * part que si les deux tiennent :
 * - celle de la spec : la dépense plus le passage le plus cher vu jusque-là ;
 * - les passages qui restent : la dépense plus, par configuration, le nombre de passages restants
 *   fois leur coût moyen (celui du pilote tant que la série n'en a pas), fois 1,1 pour les rejeux.
 * Au premier passage de la série, la seconde est l'extrapolation du pilote, à l'identique.
 */

export const DELAI_DU_PASSAGE_MS = 10 * 60_000;
export const ATTENTE_AVANT_REJEU_MS = 60_000;
export const CONSULTATION_LONGUE_MS = 3 * 60_000;
export const FACTEUR_REJEUX = 1.1;
/** Coût du pilote × 30 (60 passages contre 2) × 1,1 (rejeux), plus le pilote lui-même. */
export const FACTEUR_EXTRAPOLATION = 34;
export const NON_MESURES_MAX = 6;
export const TENTATIVES_MAX = 3;
export const TACHE_PILOTE = "pari-09-transcription";

/* ------------------------------------------------------------------------------------------------
 * Le plafond.
 * ---------------------------------------------------------------------------------------------- */

export type EtatDuPlafond = {
  plafond: number;
  depense: number;
  plusCher: number;
  restants: Record<Forme, number>;
  moyenne: Record<Forme, number | null>;
};

/**
 * Le montant dépasse-t-il le plafond ? Au milliardième de dollar près : sans cette marge, l'arrondi
 * des flottants ferait refuser un pilote qui tombe pile sur le plafond (40 / 34 × 34 donne
 * 40,00000000000001).
 */
export function depasse(montant: number, plafond: number): boolean {
  return montant - plafond > 1e-9;
}

export function garde(
  etat: EtatDuPlafond,
): { ok: true } | { ok: false; raison: string } {
  const { plafond, depense, plusCher } = etat;
  if (depasse(depense + plusCher, plafond))
    return {
      ok: false,
      raison: `la dépense (${dollars(depense)}) plus le passage le plus cher vu jusque-là (${dollars(plusCher)}) dépasserait le plafond de ${dollars(plafond)}`,
    };
  const reste =
    FACTEUR_REJEUX *
    (["seul", "equipe"] as const).reduce(
      (total, forme) =>
        total + etat.restants[forme] * (etat.moyenne[forme] ?? plusCher),
      0,
    );
  if (depasse(depense + reste, plafond))
    return {
      ok: false,
      raison: `la dépense (${dollars(depense)}) plus les passages restants, estimés à ${dollars(reste)}, dépasserait le plafond de ${dollars(plafond)}`,
    };
  return { ok: true };
}

export function dollars(montant: number): string {
  return `${montant.toFixed(montant < 1 ? 4 : 2)} $`;
}

/* ------------------------------------------------------------------------------------------------
 * La règle d'un refus du fournisseur.
 * ---------------------------------------------------------------------------------------------- */

const ARRET: readonly GenreDeRefus[] = ["billing", "key", "model"];
const COMPTE: readonly GenreDeRefus[] = [
  "too_long",
  "too_large",
  "too_many_tools",
  "image",
  "too_many_images",
];
const REJEU: readonly GenreDeRefus[] = ["rate_limit", "provider_down", "other"];

export type SuiteDuRefus = "aucun" | "rejeu" | "compte" | "arret";

/**
 * Ce que les refus d'une tentative décident (spec 06, « Un refus du fournisseur »). Plusieurs genres
 * dans une même tentative : l'arrêt passe avant tout, puis le passage compté raté, puis le rejeu.
 * Un contexte trop long rate le passage quelle que soit la suite : le rejouer pour un quota vu en
 * même temps coûterait sans rien changer à l'issue.
 */
export function suiteDesRefus(
  genres: readonly GenreDeRefus[],
  budgetAtteint: boolean,
): SuiteDuRefus {
  if (budgetAtteint || genres.some((g) => ARRET.includes(g))) return "arret";
  if (genres.some((g) => COMPTE.includes(g))) return "compte";
  if (genres.some((g) => REJEU.includes(g))) return "rejeu";
  return "aucun";
}

/* ------------------------------------------------------------------------------------------------
 * Le résumé du pilote, lu par la série.
 * ---------------------------------------------------------------------------------------------- */

export type ResumeDuPilote = {
  date: string;
  depense: number;
  coutMesure: number;
  extrapolation: number;
  parForme: Record<Forme, number | null>;
  plusCher: number;
};

export class Refus extends Error {
  override name = "Refus";
}

/** La date du jour à Paris, AAAA-MM-JJ. */
export function jour(date: Date): string {
  return date.toLocaleDateString("fr-CA", { timeZone: "Europe/Paris" });
}

/**
 * Le pilote du jour, s'il vaut pour cette série : même fournisseur, même modèle, même image, mêmes
 * prix. Un pilote contre le modèle simulé, ou sur une autre image, ne dit rien du coût de la série.
 */
export function lirePilote(
  dossier: string,
  aujourdhui: Date,
  serie: {
    instance: Pick<Instance, "fournisseur" | "modele" | "image">;
    prix: Prix;
  },
): ResumeDuPilote {
  const chemin = join(dossier, "serie.json");
  if (!existsSync(chemin))
    throw new Refus(
      `la série demande les résultats du pilote : ${chemin} est introuvable.`,
    );
  let lu: Record<string, unknown>;
  try {
    lu = JSON.parse(readFileSync(chemin, "utf8")) as Record<string, unknown>;
  } catch {
    throw new Refus(`${chemin} est illisible.`);
  }
  const pilote = lu.pilote as Partial<ResumeDuPilote> | undefined;
  if (lu.mode !== "pilote" || !pilote || lu.statut !== "terminé")
    throw new Refus(`${chemin} n'est pas un pilote terminé.`);
  if (pilote.date !== jour(aujourdhui))
    throw new Refus(
      `le pilote date du ${pilote.date} : il tourne le même jour que la série (spec 06).`,
    );
  for (const champ of [
    "depense",
    "coutMesure",
    "extrapolation",
    "plusCher",
  ] as const)
    if (typeof pilote[champ] !== "number" || !Number.isFinite(pilote[champ]))
      throw new Refus(`${chemin} : pilote.${champ} manque.`);
  const instance = (lu.instance ?? {}) as Partial<Instance>;
  const prix = (lu.prix ?? {}) as Partial<Prix>;
  const ecarts = [
    ...(["fournisseur", "modele", "image"] as const)
      .filter((champ) => instance[champ] !== serie.instance[champ])
      .map(
        (champ) =>
          `${champ} « ${instance[champ] ?? "absent"} » au pilote, « ${serie.instance[champ]} » ici`,
      ),
    ...(["entree", "sortie", "cache"] as const)
      .filter((champ) => prix[champ] !== serie.prix[champ])
      .map(
        (champ) =>
          `prix ${champ} ${prix[champ] ?? "absent"} au pilote, ${serie.prix[champ]} ici`,
      ),
  ];
  if (ecarts.length > 0)
    throw new Refus(
      `le pilote de ${chemin} ne vaut pas pour cette série : ${ecarts.join(" ; ")}.`,
    );
  return pilote as ResumeDuPilote;
}

/* ------------------------------------------------------------------------------------------------
 * Une série.
 * ---------------------------------------------------------------------------------------------- */

export type Instance = {
  id: string;
  image: string;
  commit: string;
  fournisseur: string;
  modele: string;
};

export type OptionsDeSerie = {
  mode: "pilote" | "serie";
  plafond: number;
  prix: Prix;
  prixSource: string;
  graine: number;
  cas: Cas[];
  temoins: Map<string, Temoins>;
  specialistes: string[];
  instance: Instance;
  /** `http://127.0.0.1:<port>` de l'instance jetable. */
  base: string;
  /** Le journal du serveur de l'instance, s'il est lisible ici. */
  journal: string | null;
  /** Le pilote, pour la série. */
  pilote: ResumeDuPilote | null;
  tachePilote?: string;
  passages?: number;
  delaiPassageMs?: number;
  attenteRejeuMs?: number;
};

export type Dependances = {
  base: Base;
  sortie: Sortie;
  annoncer: (ligne: string) => void;
  fetch?: typeof fetch;
  maintenant?: () => number;
  attendre?: (ms: number) => Promise<void>;
  /** Intervalle du décideur ; une seconde par défaut. */
  intervalleDecideurMs?: number;
  /** Combien de temps attendre que le run soit écrit en base. */
  attenteRunMs?: number;
};

export type Consultation = {
  collegue: string | null;
  etat: EtatDeConsultation;
  fil: string;
  profondeur: number;
  duree_ms: number | null;
  longue: boolean;
};

export type Tentative = {
  essai: number;
  conversation: string;
  debut: string;
  duree_ms: number;
  fin: FinDuTour;
  erreur: string | null;
  refus: RefusLu[];
  budget_atteint: boolean;
  /** Les lectures ou réponses du décideur qui ont échoué : une carte a pu rester sans réponse. */
  erreurs_du_decideur: number;
  cout_compte: number;
  suite: SuiteDuRefus;
};

export type LigneDePassage = {
  ordre: number;
  cas: string;
  tache: string;
  forme: Forme;
  collegue: string;
  numero: number;
  modele: string;
  mesure: "mesure" | "non_mesure" | "interrompu";
  reussi: boolean | null;
  part_verifications: number | null;
  verifications: Verification[];
  livrable: {
    fichier: string | null;
    caracteres: number;
    source: "base" | "flux" | "aucun";
  };
  cartes: CarteTranchee[];
  cartes_imprevues: number;
  ecritures: { outils: string[]; en_base: RemiseAZero; sans_carte: number };
  consultations: Consultation[];
  sous_agents: number;
  consultations_en_parallele: number;
  jetons: {
    entree: number;
    sortie: number;
    par_collegue: Record<string, { entree: number; sortie: number }>;
    executions_inconnues: number;
    fenetre: { entree: number; sortie: number; inconnues: number };
    cache: number | null;
    cache_complet: boolean;
    raisonnement: number | null;
  };
  cout: { haut: number; avec_cache: number | null; compte_au_plafond: number };
  duree_ms: number;
  fin: FinDuTour;
  erreur: string | null;
  refus: RefusLu[];
  tentatives: Tentative[];
};

export type Bilan = {
  statut: "terminé" | "arrêté" | "refusé";
  raison: string | null;
  lignes: LigneDePassage[];
  depense: number;
};

/** L'ordre des passages, tiré au sort avec la graine. */
export function planDesPassages(
  cas: readonly Cas[],
  mode: "pilote" | "serie",
  graine: number,
  passages = 3,
  tachePilote = TACHE_PILOTE,
): { cas: Cas; numero: number }[] {
  const retenus =
    mode === "pilote" ? cas.filter((un) => un.tache === tachePilote) : cas;
  if (mode === "pilote" && retenus.length !== 2)
    throw new Refus(
      `la tâche du pilote ${tachePilote} n'a pas ses deux formes.`,
    );
  const tous = retenus.flatMap((un) =>
    Array.from({ length: mode === "pilote" ? 1 : passages }, (_, i) => ({
      cas: un,
      numero: i + 1,
    })),
  );
  return melanger(tous, generateur(graine));
}

export function mediane(valeurs: readonly number[]): number | null {
  if (valeurs.length === 0) return null;
  const tri = [...valeurs].sort((a, b) => a - b);
  const milieu = Math.floor(tri.length / 2);
  return tri.length % 2
    ? (tri[milieu] as number)
    : ((tri[milieu - 1] as number) + (tri[milieu] as number)) / 2;
}

function moyenne(valeurs: readonly number[]): number | null {
  return valeurs.length === 0
    ? null
    : valeurs.reduce((a, b) => a + b, 0) / valeurs.length;
}

function arrondi(valeur: number, decimales = 1): number {
  const facteur = 10 ** decimales;
  return Math.round(valeur * facteur) / facteur;
}

/** Le plus grand nombre de consultations en cours en même temps, d'après le flux. */
function enParallele(
  intervalles: readonly { debut: number; fin: number }[],
): number {
  const bornes = intervalles.flatMap((i) => [
    { t: i.debut, d: 1 },
    { t: i.fin, d: -1 },
  ]);
  bornes.sort((a, b) => a.t - b.t || a.d - b.d);
  let courant = 0;
  let max = 0;
  for (const borne of bornes) {
    courant += borne.d;
    max = Math.max(max, courant);
  }
  return max;
}

/** Vérifie l'instance avant toute demande : mode un seul administrateur, collègues présents. */
async function verifierInstance(
  options: OptionsDeSerie,
  appeler: typeof fetch,
): Promise<void> {
  const validations = await appeler(`${options.base}/api/approvals`).catch(
    () => null,
  );
  if (!validations?.ok)
    throw new Refus(
      "l'instance ne répond pas comme une instance en mode un seul administrateur (GET /api/approvals sans session).",
    );
  await validations.body?.cancel().catch(() => {});
  const info = await appeler(`${options.base}/api/copilotkit/info`).catch(
    () => null,
  );
  const agents = info?.ok
    ? (((await info.json().catch(() => ({}))) as { agents?: unknown }).agents ??
      {})
    : {};
  const presents = new Set(
    typeof agents === "object" && agents !== null ? Object.keys(agents) : [],
  );
  const manquants = [...new Set(options.cas.map((un) => un.collegue))].filter(
    (id) => !presents.has(id),
  );
  if (manquants.length > 0)
    throw new Refus(
      `le paquet de l'instance n'a pas ces collègues : ${manquants.join(", ")}.`,
    );
}

/** Les livrables écrits à la main, avant tout appel au modèle. */
export function verifierLesTemoins(
  cas: readonly Cas[],
  temoins: Map<string, Temoins>,
  specialistes: readonly string[],
): string[] {
  const ecarts: string[] = [];
  const parTache = new Map(cas.map((un) => [un.tache, un]));
  for (const [tache, un] of parTache) {
    const deux = temoins.get(tache);
    if (!deux) {
      ecarts.push(`${tache} : livrables écrits à la main manquants.`);
      continue;
    }
    ecarts.push(...verifierTemoins(un, deux));
    for (const [nom, texte] of Object.entries(deux))
      if (neutraliser(texte, specialistes) !== texte)
        ecarts.push(
          `${tache} : la neutralisation change le livrable ${nom} écrit à la main (un nom de collègue, ou une phrase sur la consultation).`,
        );
  }
  return ecarts;
}

export async function executerSerie(
  options: OptionsDeSerie,
  dependances: Dependances,
): Promise<Bilan> {
  const appeler = dependances.fetch ?? fetch;
  const maintenant = dependances.maintenant ?? Date.now;
  const attendre = dependances.attendre ?? ((ms: number) => Bun.sleep(ms));
  const { base, sortie, annoncer } = dependances;
  const passagesParCas = options.passages ?? 3;
  const debutSerie = new Date(maintenant());
  const lignes: LigneDePassage[] = [];
  let depense = options.pilote?.depense ?? 0;
  let plusCher = options.pilote?.plusCher ?? 0;
  let nonMesures = 0;
  let octetDuJournal = 0;
  const coutsParForme: Record<Forme, number[]> = { seul: [], equipe: [] };

  const serieJson = (
    statut: Bilan["statut"] | "en cours",
    raison: string | null,
    extra = {},
  ) => ({
    mode: options.mode,
    date: jour(debutSerie),
    debut: debutSerie.toISOString(),
    fin: new Date(maintenant()).toISOString(),
    duree_s: Math.round((maintenant() - debutSerie.getTime()) / 1000),
    statut,
    raison,
    graine: options.graine,
    graine_aveugle: graineAveugle(options.graine),
    plafond: options.plafond,
    prix: {
      ...options.prix,
      unite: "dollars par million de jetons",
      source: options.prixSource,
    },
    instance: options.instance,
    passages_par_cas: options.mode === "pilote" ? 1 : passagesParCas,
    depense_comptee: depense,
    ...extra,
  });

  const refuser = (raison: string): Bilan => {
    sortie.json("serie.json", serieJson("refusé", raison));
    annoncer(`Refusé : ${raison}`);
    return { statut: "refusé", raison, lignes, depense };
  };

  // 1. Les livrables écrits à la main, sans modèle.
  const ecarts = verifierLesTemoins(
    options.cas,
    options.temoins,
    options.specialistes,
  );
  if (ecarts.length > 0)
    return refuser(
      `les vérifications ne tiennent pas sur les livrables écrits à la main : ${ecarts.join(" ")}`,
    );

  // 2. Le pilote, pour la série : rien ne part si son extrapolation dépasse le plafond.
  if (options.mode === "serie") {
    if (!options.pilote)
      return refuser("la série demande les résultats du pilote.");
    const extrapolation =
      options.pilote.coutMesure * (FACTEUR_EXTRAPOLATION - 1) +
      options.pilote.depense;
    if (depasse(extrapolation, options.plafond))
      return refuser(
        `le pilote extrapolé (${dollars(extrapolation)}) dépasse le plafond de ${dollars(options.plafond)} : rien ne part.`,
      );
    for (const forme of ["seul", "equipe"] as const) {
      const cout = options.pilote.parForme[forme];
      if (cout !== null) coutsParForme[forme].push(cout);
    }
  }

  // 3. L'instance : celle que le lanceur a démarrée, en mode un seul administrateur. Et son journal,
  // s'il est donné : illisible, il ne dirait aucun refus du fournisseur, sans que rien ne le signale.
  if (options.journal && !existsSync(options.journal))
    return refuser(
      `le journal du serveur (${options.journal}) est introuvable : les refus du fournisseur n'y seraient pas lus.`,
    );
  try {
    await verifierInstance(options, appeler);
  } catch (error) {
    return refuser(
      error instanceof Refus ? error.message : "instance injoignable.",
    );
  }

  const plan = planDesPassages(
    options.cas,
    options.mode,
    options.graine,
    passagesParCas,
    options.tachePilote,
  );
  const restants: Record<Forme, number> = { seul: 0, equipe: 0 };
  for (const prevu of plan) restants[prevu.cas.forme] += 1;

  await base.remettreAZero(ADMINISTRATEUR_UNIQUE);
  sortie.json("serie.json", serieJson("en cours", null));
  annoncer(
    `${options.mode === "pilote" ? "Pilote" : "Série"} : ${plan.length} passages, graine ${options.graine}, plafond ${dollars(options.plafond)}.`,
  );

  let statut: Bilan["statut"] = "terminé";
  let raison: string | null = null;

  passages: for (const [index, prevu] of plan.entries()) {
    const { cas, numero } = prevu;
    const tentatives: Tentative[] = [];
    let derniere: Awaited<ReturnType<typeof unPassage>> | null = null;
    let mesure: LigneDePassage["mesure"] = "interrompu";
    let coutDuPassage = 0;

    for (let essai = 1; essai <= TENTATIVES_MAX; essai += 1) {
      const etat: EtatDuPlafond = {
        plafond: options.plafond,
        depense,
        plusCher,
        restants,
        moyenne: {
          seul: moyenne(coutsParForme.seul),
          equipe: moyenne(coutsParForme.equipe),
        },
      };
      const verdict = garde(etat);
      if (!verdict.ok) {
        statut = "arrêté";
        raison = `plafond : ${verdict.raison}.`;
        break;
      }
      const tentative = await unPassage(cas, essai);
      derniere = tentative;
      depense += tentative.cout.compteAuPlafond;
      coutDuPassage += tentative.cout.compteAuPlafond;
      plusCher = Math.max(plusCher, tentative.cout.compteAuPlafond);
      tentatives.push(tentative.tentative);
      annoncer(
        `[${index + 1}/${plan.length}] ${cas.id} n° ${numero}, essai ${essai} : ${tentative.tentative.fin}, ${tentative.tentative.suite}, ${dollars(tentative.cout.compteAuPlafond)} (dépense ${dollars(depense)}).`,
      );
      if (tentative.arretImmediat) {
        statut = "arrêté";
        raison = tentative.arretImmediat;
        break;
      }
      const suite = tentative.tentative.suite;
      if (suite === "arret") {
        statut = "arrêté";
        raison = tentative.tentative.budget_atteint
          ? "le budget journalier de l'instance (BOT_DAILY_TOKEN_BUDGET) a refusé un tour."
          : `refus du fournisseur (${tentative.tentative.refus.map((r) => r.genre).join(", ")}) : le compte ou la configuration de l'instance.`;
        break;
      }
      if (suite === "rejeu") {
        if (essai < TENTATIVES_MAX) {
          annoncer(
            `Refus du fournisseur : nouvel essai dans ${Math.round((options.attenteRejeuMs ?? ATTENTE_AVANT_REJEU_MS) / 1000)} s.`,
          );
          await attendre(options.attenteRejeuMs ?? ATTENTE_AVANT_REJEU_MS);
          continue;
        }
        mesure = "non_mesure";
        nonMesures += 1;
        break;
      }
      mesure = "mesure";
      break;
    }

    if (derniere) {
      restants[cas.forme] -= mesure === "interrompu" ? 0 : 1;
      if (mesure !== "interrompu") coutsParForme[cas.forme].push(coutDuPassage);
      const ligne = derniere.ligne(index + 1, numero, mesure, tentatives);
      lignes.push(ligne);
      sortie.ligne("passages.jsonl", ligne);
      if (derniere.livrable)
        sortie.texte(`livrables/${cas.id}-${numero}.md`, derniere.livrable);
    }
    if (statut !== "terminé") break passages;
    if (nonMesures > NON_MESURES_MAX) {
      statut = "arrêté";
      raison = `plus de ${NON_MESURES_MAX} passages non mesurés.`;
      break;
    }
  }

  // Les résultats.
  const extra: Record<string, unknown> = {
    passages_prevus: plan.length,
    passages_mesures: lignes.filter((l) => l.mesure === "mesure").length,
    non_mesures: nonMesures,
    rejeux: lignes.reduce((n, l) => n + l.tentatives.length - 1, 0),
  };
  if (options.mode === "pilote") {
    const mesurees = lignes.filter((l) => l.mesure === "mesure");
    // Le coût compté de la tentative mesurée : le plus haut de ses fils et de la fenêtre, comme au
    // plafond. Les rejeux du pilote sont dans la dépense, ajoutée à part.
    const coutMesure = mesurees.reduce(
      (n, l) =>
        n + Math.max(l.cout.haut, l.tentatives.at(-1)?.cout_compte ?? 0),
      0,
    );
    const extrapolation = coutMesure * (FACTEUR_EXTRAPOLATION - 1) + depense;
    const parForme = (forme: Forme) => {
      const ligne = mesurees.find((l) => l.forme === forme);
      return ligne ? ligne.cout.compte_au_plafond : null;
    };
    const pilote: ResumeDuPilote = {
      date: jour(debutSerie),
      depense,
      coutMesure,
      extrapolation,
      parForme: { seul: parForme("seul"), equipe: parForme("equipe") },
      plusCher,
    };
    extra.pilote = pilote;
    extra.extrapolation_tient = !depasse(extrapolation, options.plafond);
    if (statut === "terminé" && mesurees.length !== 2) {
      statut = "arrêté";
      raison = "le pilote n'a pas ses deux passages mesurés.";
    }
    if (statut === "terminé" && depasse(extrapolation, options.plafond)) {
      statut = "arrêté";
      raison = `l'extrapolation du pilote (${dollars(extrapolation)}) dépasse le plafond de ${dollars(options.plafond)} : la série ne part pas. Rendre compte à Félix, chiffres à l'appui.`;
    }
  } else if (options.pilote) {
    extra.pilote = options.pilote;
  }
  sortie.json("serie.json", serieJson(statut, raison, extra));
  sortie.texte("resume.md", resume(options, lignes, statut, raison, depense));
  if (options.mode === "serie") ecrireAveugle(options, lignes, sortie);
  annoncer(
    `${statut === "terminé" ? "Terminé" : `Arrêté : ${raison}`} Dépense comptée : ${dollars(depense)}. Résultats : ${sortie.dossier}`,
  );
  return { statut, raison, lignes, depense };

  /* ---------------------------------------------------------------------------------------------- */

  async function unPassage(cas: Cas, essai: number) {
    const debut = new Date(maintenant());
    if (options.journal)
      octetDuJournal = lireRefusDuJournal(
        options.journal,
        octetDuJournal,
      ).octet;
    const fil = await nouveauFil(options.base, appeler);
    const run = crypto.randomUUID();
    const decideur = demarrerDecideur({
      base: options.base,
      decisions: cas.decisions,
      fetch: appeler,
      maintenant,
      intervalleMs: dependances.intervalleDecideurMs,
    });
    const tour: Tour = await envoyerTour({
      base: options.base,
      agent: cas.collegue,
      fil,
      run,
      message: messageDuCas(cas),
      delaiMs: options.delaiPassageMs ?? DELAI_DU_PASSAGE_MS,
      fetch: appeler,
      maintenant,
    });
    const { cartes, erreurs: erreursDuDecideur } = await decideur.arreter();

    let arretImmediat: string | null = null;
    const ecrit = await base.attendreRun(
      fil,
      run,
      tour.fin === "delai" ? 5 * 60_000 : (dependances.attenteRunMs ?? 30_000),
    );
    if (tour.fin === "delai" && !ecrit)
      arretImmediat =
        "un passage arrêté au bout de 10 minutes tourne encore sur l'instance : la série s'arrête pour ne pas en lancer deux à la fois.";

    const messages = (await base.messages(fil)) ?? [];
    const livrableEnBase = livrableDesMessages(messages);
    const livrable = livrableEnBase || tour.texte;
    const sousFils: FilDeSousAgent[] = await filsDesSousAgents(
      base,
      fil,
      messages,
    );
    const fils = [fil, ...sousFils.map((s) => s.fil)];

    // Les jetons : la table, sur le fil et ceux de ses appels à run_subagent ; et la fenêtre.
    let jetons = await base.jetonsDesFils(fils, debut);
    for (
      let i = 0;
      i < 20 && jetons.length === 0 && tour.fin !== "refuse";
      i += 1
    ) {
      await attendre(500);
      jetons = await base.jetonsDesFils(fils, debut);
    }
    const fenetre = await base.jetonsDeLaFenetre(
      ADMINISTRATEUR_UNIQUE,
      debut,
      new Date(maintenant() + 1000),
    );
    const parCollegue: Record<string, { entree: number; sortie: number }> = {};
    let entree = 0;
    let sortieJetons = 0;
    let inconnues = 0;
    for (const ligne of jetons) {
      if (ligne.mesure === "inconnu") inconnues += ligne.lignes;
      const avant = parCollegue[ligne.agent] ?? { entree: 0, sortie: 0 };
      parCollegue[ligne.agent] = {
        entree: avant.entree + ligne.entree,
        sortie: avant.sortie + ligne.sortie,
      };
      entree += ligne.entree;
      sortieJetons += ligne.sortie;
    }

    // Le cache et le raisonnement : le flux pour le collègue appelé, la base pour les autres fils.
    let cache = tour.usage?.cache ?? null;
    let raisonnement = tour.usage?.raisonnement ?? null;
    let cacheComplet = tour.usage?.cache !== null && tour.usage !== null;
    for (const sous of sousFils) {
      const usage = usageDesEvenements(await base.evenements(sous.fil));
      if (usage?.cache === null || usage === null) cacheComplet = false;
      if (usage?.cache != null) cache = (cache ?? 0) + usage.cache;
      if (usage?.raisonnement != null)
        raisonnement = (raisonnement ?? 0) + usage.raisonnement;
    }

    // Les refus : le journal du serveur, sûr, et la phrase du RUN_ERROR, en recoupement.
    const refus: RefusLu[] = [];
    if (options.journal) {
      await attendre(1000);
      const lu = lireRefusDuJournal(options.journal, octetDuJournal);
      octetDuJournal = lu.octet;
      refus.push(...lu.refus);
    }
    const genreDuFlux = tour.erreur ? genreDeLaPhrase(tour.erreur) : null;
    if (genreDuFlux)
      refus.push({
        genre: genreDuFlux,
        bot: cas.collegue,
        statut: null,
        source: "flux",
      });
    const budgetAtteint = estRefusDuBudget(tour.erreur);
    const suite = suiteDesRefus(
      refus.map((r) => r.genre),
      budgetAtteint,
    );

    // Les écritures : les outils qui écrivent, et ce que la remise à zéro trouve en base.
    const enBase = await base.remettreAZero(ADMINISTRATEUR_UNIQUE);
    const tousLesOutils = [
      ...outilsDesMessages(messages),
      ...(
        await Promise.all(
          sousFils.map(async (s) =>
            outilsDesMessages((await base.messages(s.fil)) ?? []),
          ),
        )
      ).flat(),
      ...tour.outils,
    ];
    const ecrituresVues = new Map<string, string>();
    for (const outil of tousLesOutils)
      if (OUTILS_D_ECRITURE.has(outil.nom))
        ecrituresVues.set(
          outil.toolCallId || `${outil.nom}-${ecrituresVues.size}`,
          outil.nom,
        );
    const avecCarte = new Set(cartes.map((c) => c.toolCallId).filter(Boolean));
    const sansCarte = [...ecrituresVues.entries()].filter(
      ([id]) => !avecCarte.has(id),
    );
    const lignesEnBase = Object.values(enBase).reduce((a, b) => a + b, 0);
    const ecrituresSansCarte =
      sansCarte.length > 0 ? sansCarte.length : lignesEnBase;

    // Le coût : la table et la fenêtre, la plus haute des deux pour le plafond.
    const haut = coutHaut(entree, sortieJetons, options.prix);
    const compteAuPlafond = Math.max(
      haut,
      coutHaut(fenetre.entree, fenetre.sortie, options.prix),
    );
    const avecCache =
      cache !== null && cacheComplet
        ? coutAvecCache(entree, sortieJetons, cache, options.prix)
        : null;

    // Les consultations.
    const duFlux = new Map(tour.appels.map((a) => [a.toolCallId, a]));
    const consultations: Consultation[] = sousFils.map((s) => {
      const vu = s.profondeur === 1 ? duFlux.get(s.toolCallId) : undefined;
      const duree = vu && vu.finMs !== null ? vu.finMs - vu.debutMs : null;
      return {
        collegue: s.collegue,
        etat: s.etat,
        fil: s.fil,
        profondeur: s.profondeur,
        duree_ms: duree,
        longue: duree !== null && duree > CONSULTATION_LONGUE_MS,
      };
    });
    const parallele = enParallele(
      tour.appels.map((a) => ({
        debut: a.debutMs,
        fin: a.finMs ?? tour.dureeMs,
      })),
    );

    const imprevues = cartes.filter((c) => !c.prevue).length;
    const tentative: Tentative = {
      essai,
      conversation: fil,
      debut: debut.toISOString(),
      duree_ms: tour.dureeMs,
      fin: tour.fin,
      erreur: tour.erreur,
      refus,
      budget_atteint: budgetAtteint,
      erreurs_du_decideur: erreursDuDecideur,
      cout_compte: compteAuPlafond,
      suite,
    };

    return {
      tentative,
      livrable,
      arretImmediat,
      cout: { compteAuPlafond },
      ligne(
        ordre: number,
        numero: number,
        mesure: LigneDePassage["mesure"],
        tentatives: Tentative[],
      ): LigneDePassage {
        const juge =
          mesure === "mesure"
            ? verifierPassage(cas, livrable, {
                cartes: cartes.length,
                ecrituresSansCarte,
              })
            : null;
        // Un passage arrêté au délai, refusé par l'instance, ou dont un contexte était trop long,
        // compte raté pour sa configuration.
        const rate =
          suite === "compte" || tour.fin === "delai" || tour.fin === "refuse";
        return {
          ordre,
          cas: cas.id,
          tache: cas.tache,
          forme: cas.forme,
          collegue: cas.collegue,
          numero,
          modele: options.instance.modele,
          mesure,
          reussi: juge ? juge.reussi && !rate : null,
          part_verifications: juge ? arrondi(juge.part, 3) : null,
          verifications: juge?.verifications ?? [],
          livrable: {
            fichier: livrable ? `livrables/${cas.id}-${numero}.md` : null,
            caracteres: livrable.length,
            source: livrableEnBase ? "base" : livrable ? "flux" : "aucun",
          },
          cartes,
          cartes_imprevues: imprevues,
          ecritures: {
            outils: sansCarte.map(([, nom]) => nom),
            en_base: enBase,
            sans_carte: ecrituresSansCarte,
          },
          consultations: consultations.filter((c) => c.collegue !== null),
          sous_agents: consultations.filter((c) => c.collegue === null).length,
          consultations_en_parallele: parallele,
          jetons: {
            entree,
            sortie: sortieJetons,
            par_collegue: parCollegue,
            executions_inconnues: inconnues,
            fenetre: {
              entree: fenetre.entree,
              sortie: fenetre.sortie,
              inconnues: fenetre.inconnus,
            },
            cache,
            cache_complet: cacheComplet,
            raisonnement,
          },
          cout: {
            haut,
            avec_cache: avecCache,
            compte_au_plafond: tentatives.reduce(
              (n, t) => n + t.cout_compte,
              0,
            ),
          },
          duree_ms: tour.dureeMs,
          fin: tour.fin,
          erreur: tour.erreur,
          refus,
          tentatives,
        };
      },
    };
  }
}

/* ------------------------------------------------------------------------------------------------
 * Le résumé et la note à l'aveugle.
 * ---------------------------------------------------------------------------------------------- */

function pourcent(n: number, sur: number): string {
  return sur === 0 ? "–" : `${arrondi((100 * n) / sur)} %`;
}

function jetonsDe(ligne: LigneDePassage): number {
  return ligne.jetons.entree + ligne.jetons.sortie;
}

/**
 * Les entrées de la règle de décision de la spec 01, telles qu'elle les définit : passages mesurés,
 * écarts arrondis au dixième de point, médiane des dix rapports de jetons. La note humaine vient
 * après ; le lanceur n'applique pas la règle, qui est encore une proposition.
 */
export function entreesDeLaRegle(lignes: readonly LigneDePassage[]) {
  const mesurees = lignes.filter((l) => l.mesure === "mesure");
  const taches = [...new Set(mesurees.map((l) => l.tache))].sort();
  const taux = (forme: Forme, tache?: string) => {
    const les = mesurees.filter(
      (l) => l.forme === forme && (tache === undefined || l.tache === tache),
    );
    return les.length === 0
      ? null
      : (100 * les.filter((l) => l.reussi).length) / les.length;
  };
  let gagnees = 0;
  let perdues = 0;
  const rapports: number[] = [];
  for (const tache of taches) {
    const seul = taux("seul", tache);
    const equipe = taux("equipe", tache);
    if (seul !== null && equipe !== null) {
      if (equipe > seul) gagnees += 1;
      if (equipe < seul) perdues += 1;
    }
    const jSeul = moyenne(
      mesurees
        .filter((l) => l.tache === tache && l.forme === "seul")
        .map(jetonsDe),
    );
    const jEquipe = moyenne(
      mesurees
        .filter((l) => l.tache === tache && l.forme === "equipe")
        .map(jetonsDe),
    );
    if (jSeul && jEquipe !== null) rapports.push(jEquipe / jSeul);
  }
  const seul = taux("seul");
  const equipe = taux("equipe");
  return {
    passages_mesures: {
      seul: mesurees.filter((l) => l.forme === "seul").length,
      equipe: mesurees.filter((l) => l.forme === "equipe").length,
    },
    reussite: { seul, equipe },
    ecart_points:
      seul !== null && equipe !== null ? arrondi(equipe - seul) : null,
    taches_gagnees: gagnees,
    taches_perdues: perdues,
    rapports_de_jetons: rapports.map((r) => arrondi(r, 2)),
    mediane_des_rapports: (() => {
      const m = mediane(rapports);
      return m === null ? null : arrondi(m, 2);
    })(),
    duree_mediane_min: {
      seul: (() => {
        const m = mediane(
          mesurees.filter((l) => l.forme === "seul").map((l) => l.duree_ms),
        );
        return m === null ? null : arrondi(m / 60_000, 2);
      })(),
      equipe: (() => {
        const m = mediane(
          mesurees.filter((l) => l.forme === "equipe").map((l) => l.duree_ms),
        );
        return m === null ? null : arrondi(m / 60_000, 2);
      })(),
    },
  };
}

export function resume(
  options: Pick<OptionsDeSerie, "mode" | "plafond" | "instance" | "graine">,
  lignes: readonly LigneDePassage[],
  statut: Bilan["statut"],
  raison: string | null,
  depense: number,
): string {
  const mesurees = lignes.filter((l) => l.mesure === "mesure");
  const taches = [...new Set(lignes.map((l) => l.tache))].sort();
  const regle = entreesDeLaRegle(lignes);
  const sortie: string[] = [
    `# ${options.mode === "pilote" ? "Pilote" : "Série"} de la mesure du pari (spec 06)`,
    "",
    `- Statut : ${statut}${raison ? ` (${raison})` : ""}`,
    `- Modèle : ${options.instance.modele} (${options.instance.fournisseur}), image ${options.instance.image}, commit ${options.instance.commit}`,
    `- Graine : ${options.graine}`,
    `- Dépense comptée (toute l'entrée au prix plein, refus compris) : ${dollars(depense)} sur un plafond de ${dollars(options.plafond)}`,
    `- Passages mesurés : ${mesurees.length} ; non mesurés : ${lignes.filter((l) => l.mesure === "non_mesure").length} ; rejeux : ${lignes.reduce((n, l) => n + l.tentatives.length - 1, 0)}`,
    "",
    "## Par tâche",
    "",
    "| Tâche | Réussite seul | Réussite équipe | Jetons médians seul | Jetons médians équipe | Rapport équipe / seul | Durée médiane seul (min) | Durée médiane équipe (min) | Note humaine |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const tache of taches) {
    const de = (forme: Forme) =>
      mesurees.filter((l) => l.tache === tache && l.forme === forme);
    const seul = de("seul");
    const equipe = de("equipe");
    const jSeul = moyenne(seul.map(jetonsDe));
    const jEquipe = moyenne(equipe.map(jetonsDe));
    const minutes = (les: LigneDePassage[]) => {
      const m = mediane(les.map((l) => l.duree_ms));
      return m === null ? "–" : String(arrondi(m / 60_000, 2));
    };
    sortie.push(
      `| ${tache} | ${pourcent(seul.filter((l) => l.reussi).length, seul.length)} (${seul.filter((l) => l.reussi).length}/${seul.length}) | ${pourcent(equipe.filter((l) => l.reussi).length, equipe.length)} (${equipe.filter((l) => l.reussi).length}/${equipe.length}) | ${mediane(seul.map(jetonsDe)) ?? "–"} | ${mediane(equipe.map(jetonsDe)) ?? "–"} | ${jSeul && jEquipe !== null ? arrondi(jEquipe / jSeul, 2) : "–"} | ${minutes(seul)} | ${minutes(equipe)} | à reporter |`,
    );
  }
  const consultations = mesurees.flatMap((l) => l.consultations);
  const etats = new Map<string, number>();
  for (const c of consultations)
    etats.set(c.etat, (etats.get(c.etat) ?? 0) + 1);
  const parDemande = mesurees.map(jetonsDe);
  sortie.push(
    "",
    "## Entrées de la règle de décision (spec 01, « Terminé quand »)",
    "",
    "Le lanceur ne tranche pas : la note humaine manque encore, et la règle reste à valider par Félix et Yacine.",
    "",
    `- Réussite sur les passages mesurés : seul ${regle.reussite.seul === null ? "–" : `${arrondi(regle.reussite.seul)} %`} (${regle.passages_mesures.seul} passages), équipe ${regle.reussite.equipe === null ? "–" : `${arrondi(regle.reussite.equipe)} %`} (${regle.passages_mesures.equipe} passages)`,
    `- Écart de réussite, arrondi au dixième : ${regle.ecart_points ?? "–"} points`,
    `- Tâches gagnées par l'équipe : ${regle.taches_gagnees} ; perdues : ${regle.taches_perdues}`,
    `- Médiane des rapports de jetons (équipe / seul, entrée et sortie, moyenne des passages) : ${regle.mediane_des_rapports ?? "–"}`,
    `- Durée médiane par passage : seul ${regle.duree_mediane_min.seul ?? "–"} min, équipe ${regle.duree_mediane_min.equipe ?? "–"} min`,
    "- Note humaine : à reporter après la note à l'aveugle",
    "",
    "## Consultations, refus, écritures",
    "",
    `- Consultations : ${consultations.length} (${[...etats].map(([e, n]) => `${e} ${n}`).join(", ") || "aucune"}) ; plus de 3 minutes : ${consultations.filter((c) => c.longue).length}`,
    `- Sous-agents du collègue seul : ${mesurees.reduce((n, l) => n + l.sous_agents, 0)}`,
    `- Consultations en parallèle, au plus : ${Math.max(0, ...mesurees.map((l) => l.consultations_en_parallele))}`,
    `- Refus du fournisseur (toutes tentatives) : ${lignes.flatMap((l) => l.tentatives.flatMap((t) => t.refus)).length}`,
    `- Cartes imprévues : ${lignes.reduce((n, l) => n + l.cartes_imprevues, 0)} ; écritures sans carte : ${lignes.reduce((n, l) => n + l.ecritures.sans_carte, 0)}`,
    `- Exécutions sans jetons mesurés : ${lignes.reduce((n, l) => n + l.jetons.executions_inconnues, 0)}`,
    `- Erreurs du décideur (une carte a pu rester sans réponse) : ${lignes.reduce((n, l) => n + l.tentatives.reduce((m, t) => m + t.erreurs_du_decideur, 0), 0)}`,
    `- Jetons d'une demande (entrée et sortie) : moyenne ${moyenne(parDemande) === null ? "–" : Math.round(moyenne(parDemande) as number)}, au pire ${parDemande.length ? Math.max(...parDemande) : "–"}`,
    `- Raisonnement vu dans les fins de run : ${mesurees.reduce((n, l) => n + (l.jetons.raisonnement ?? 0), 0)} jetons ; sortie comptée : ${mesurees.reduce((n, l) => n + l.jetons.sortie, 0)} jetons`,
    "",
  );
  return sortie.join("\n");
}

function ecrireAveugle(
  options: OptionsDeSerie,
  lignes: readonly LigneDePassage[],
  sortie: Sortie,
) {
  const titres = new Map(options.cas.map((un) => [un.tache, un.titre]));
  const groupes = options.cas.map((un) => ({
    tache: un.tache,
    titre: un.titre,
    forme: un.forme,
  }));
  const livrables = new Map<string, string>();
  for (const ligne of lignes)
    if (ligne.livrable.fichier) {
      const chemin = join(sortie.dossier, ligne.livrable.fichier);
      livrables.set(
        ligne.livrable.fichier,
        existsSync(chemin) ? readFileSync(chemin, "utf8") : "",
      );
    }
  const aveugle = echantillon(
    lignes
      .filter((l) => l.mesure === "mesure")
      .map((l) => ({
        cas: l.cas,
        tache: l.tache,
        titre: titres.get(l.tache) ?? l.tache,
        forme: l.forme,
        numero: l.numero,
        conversation: l.tentatives.at(-1)?.conversation ?? "",
        livrable: l.livrable.fichier
          ? (livrables.get(l.livrable.fichier) ?? "")
          : "",
      })),
    groupes,
    graineAveugle(options.graine),
    options.specialistes,
  );
  for (const livrable of aveugle.livrables)
    sortie.texte(
      `aveugle/livrable-${livrable.numero}.md`,
      fichierDeLivrable(livrable),
    );
  sortie.texte(
    "aveugle/a-relire.md",
    [
      "# À relire avant la note",
      "",
      "Les noms de spécialistes qui restent après la neutralisation. Retirer ce qui trahit encore une configuration, sans rien réécrire.",
      "",
      ...(aveugle.restes.length === 0
        ? ["Aucun."]
        : aveugle.restes.flatMap((r) => [
            `## Livrable ${r.numero}`,
            "",
            ...r.lignes.map((l) => `- ${l}`),
            "",
          ])),
      "",
    ].join("\n"),
  );
  sortie.json("cle-aveugle.json", {
    graine_aveugle: graineAveugle(options.graine),
    avertissement:
      "La clé reste à part jusqu'à la fin des notes : ne pas la joindre au dossier aveugle/.",
    livrables: aveugle.cle,
  });
}

/** Les dossiers de résultats existants, pour ne jamais écrire par-dessus. */
export function dossierLibre(dossier: string): boolean {
  return !existsSync(dossier) || readdirSync(dossier).length === 0;
}
