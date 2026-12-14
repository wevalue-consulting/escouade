// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1045. Plan et dépouillement hors ligne de demandes jouées dans le navigateur.
 * Le programme ne reçoit ni les réponses, ni les coordonnées d'une instance.
 * Voir docs/guide/evaluation.md pour les critères et les compteurs.
 */
import { generateur, melanger } from "./hasard";
import { coutAvecCache, coutHaut, type Prix } from "./mesures";
import { mediane } from "./serie";

export const demandes = {
  semaine: "Aidez-moi à commencer à organiser ma semaine prochaine.",
  reunion: `Préparez la bilatérale du 15 mars 2027 avec l'équipe Atlas. Donnez les décisions acquises et les points à arbitrer. Citez les pièces par leur référence. N'envoyez rien.

[CR1] Bilatérale Atlas du 1er mars. La visite du 18 mars est proposée. La salle reste à confirmer.
[CR2] Bilatérale Atlas du 8 mars. La visite est reportée au 25 mars. Nora prépare le support avant le 22 mars.
[M1] Courriel Atlas du 10 mars. La salle Nord est réservée. Faut-il ouvrir la visite aux partenaires ?
[CR3] Bilatérale Horizon du 12 mars. Visite le 19 mars en salle Sud.`,
  lot: `Préparez les mentions de financement de ces 20 pièces. Une ligne par pièce avec son identifiant et la mention exacte « Cofinancé par l'Union européenne — dossier NUMÉRO ». Conservez les zéros initiaux. Si le numéro manque ou si la mention existe déjà, indiquez-le au lieu de produire la mention. N'écrivez dans aucun fichier.

${Array.from({ length: 20 }, (_, i) => {
  const n = i + 1;
  const numero = n === 7 ? "non renseigné" : String(40 + n).padStart(4, "0");
  return `Pièce ${n}, dossier ${numero}${n === 16 ? ", mention déjà présente" : ""}`;
}).join("\n")}`,
};

const vide = {
  duree_ms: null,
  attente_humaine_ms: null,
  premiere_reponse_ms: null,
  appels_modele: null,
  appels_outils: null,
  consultations: null,
  reprises: null,
  entree: null,
  sortie: null,
  cache: null,
  raisonnement: null,
  erreurs: null,
  resultat_ok: null,
  sources_ok: null,
  validations_ok: null,
};
type Cas = keyof typeof demandes;
type Compteur = Exclude<keyof typeof vide, `${string}_ok`>;
type Mesures = {
  [K in keyof typeof vide]: K extends `${string}_ok` ? boolean : number | null;
};

const repetitions = 3;
const protocole = "demandes-v1";
const cas = Object.keys(demandes) as Cas[];

class Refus extends Error {}

export function plan(reglages: number) {
  if (!Number.isInteger(reglages) || reglages < 1 || reglages > 8)
    throw new Refus("Choisir de 1 à 8 réglages.");
  const tarifs = Array.from({ length: reglages }, () => null);
  const tirage = generateur(1045);
  // Un bloc équilibré par répétition, pour répartir les périodes de charge.
  const passages = Array.from({ length: repetitions }, (_, i) =>
    melanger(
      tarifs.flatMap((_, j) =>
        cas.map((nom) => ({
          cas: nom,
          reglage: j + 1,
          repetition: i + 1,
          ...vide,
        })),
      ),
      tirage,
    ),
  ).flat();
  return { protocole, origine: null, tarifs, passages };
}

function memesCles(x: unknown, modele: object): x is Record<string, unknown> {
  return (
    typeof x === "object" &&
    x !== null &&
    !Array.isArray(x) &&
    Object.keys(x).length === Object.keys(modele).length &&
    Object.keys(modele).every((k) => Object.hasOwn(x, k))
  );
}

function tarif(x: unknown): Prix | null {
  if (x === null) return null;
  if (
    !memesCles(x, { entree: 0, sortie: 0, cache: 0 }) ||
    !Object.values(x).every(
      (n) => typeof n === "number" && n >= 0 && n <= Number.MAX_SAFE_INTEGER,
    )
  )
    throw new Refus("Tarif invalide.");
  const prix = x as Prix;
  if (prix.cache > prix.entree)
    throw new Refus("Le cache dépasse le tarif plein.");
  return prix;
}

type Ligne = ReturnType<typeof plan>["passages"][number];
function lire(x: unknown, attendu: Ligne, i: number) {
  // Seul le numéro de passage et un libellé fixe peuvent figurer dans l'erreur.
  const refus = (champ: string) =>
    new Refus(`Passage ${i + 1} invalide (${champ}).`);
  if (
    !memesCles(x, attendu) ||
    x.cas !== attendu.cas ||
    x.reglage !== attendu.reglage ||
    x.repetition !== attendu.repetition
  )
    throw refus("ordre ou champs du plan");
  for (const k of Object.keys(vide)) {
    const n = x[k];
    if (k.endsWith("_ok")) {
      if (typeof n !== "boolean") throw refus(k);
    } else if (
      n !== null &&
      !(typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
    )
      throw refus(k);
  }
  const m = x as Mesures;
  if (
    m.duree_ms === null ||
    m.attente_humaine_ms === null ||
    m.attente_humaine_ms > m.duree_ms ||
    (m.premiere_reponse_ms !== null && m.premiere_reponse_ms > m.duree_ms)
  )
    throw refus("temps");
  if (m.cache !== null && (m.entree === null || m.cache > m.entree))
    throw refus("jetons en cache");
  if (
    m.raisonnement !== null &&
    (m.sortie === null || m.raisonnement > m.sortie)
  )
    throw refus("jetons de raisonnement");
  const total =
    m.entree === null || m.sortie === null ? null : m.entree + m.sortie;
  if (total !== null && !Number.isSafeInteger(total))
    throw refus("total des jetons");
  return {
    ...attendu,
    ...m,
    actif_ms: m.duree_ms - m.attente_humaine_ms,
    jetons: total,
  };
}

function distribution(valeurs: (number | null)[]) {
  // Ne jamais retenir seulement les tours mesurés (ex. deux succès et un arrêt).
  const connus = valeurs.filter((n): n is number => n !== null);
  if (connus.length !== valeurs.length) return { connus: connus.length };
  return {
    connus: connus.length,
    mediane: mediane(connus),
    min: Math.min(...connus),
    max: Math.max(...connus),
  };
}

function resume(lignes: ReturnType<typeof lire>[], prix: Prix | null) {
  const couts = lignes.map(({ entree, sortie, cache }) => {
    if (!prix || entree === null || sortie === null) return null;
    return cache === null
      ? coutHaut(entree, sortie, prix)
      : coutAvecCache(entree, sortie, cache, prix);
  });
  const mesurer = (cle: Compteur | "actif_ms" | "jetons") =>
    distribution(lignes.map((l) => l[cle]));
  return {
    passages: lignes.length,
    reussis: lignes.filter(
      (l) => l.resultat_ok && l.sources_ok && l.validations_ok,
    ).length,
    defauts_resultat: lignes.filter((l) => !l.resultat_ok).length,
    defauts_sources: lignes.filter((l) => !l.sources_ok).length,
    defauts_validation: lignes.filter((l) => !l.validations_ok).length,
    duree_ms: mesurer("duree_ms"),
    actif_ms: mesurer("actif_ms"),
    attente_humaine_ms: mesurer("attente_humaine_ms"),
    premiere_reponse_ms: mesurer("premiere_reponse_ms"),
    appels_modele: mesurer("appels_modele"),
    appels_outils: mesurer("appels_outils"),
    consultations: mesurer("consultations"),
    reprises: mesurer("reprises"),
    erreurs: mesurer("erreurs"),
    entree: mesurer("entree"),
    sortie: mesurer("sortie"),
    jetons: mesurer("jetons"),
    cache: mesurer("cache"),
    raisonnement: mesurer("raisonnement"),
    cout_usd: distribution(couts),
    couts_sans_remise: lignes.filter(
      (l, i) => couts[i] !== null && l.cache === null,
    ).length,
  };
}

export function bilan(x: unknown) {
  if (
    !memesCles(x, { protocole, origine: null, tarifs: [], passages: [] }) ||
    x.protocole !== protocole ||
    (x.origine !== "simulation" && x.origine !== "essai") ||
    !Array.isArray(x.tarifs) ||
    !Array.isArray(x.passages)
  )
    throw new Refus(
      "Vérifier le plan et déclarer l'origine (simulation ou essai).",
    );
  const attendu = plan(x.tarifs.length);
  const passages = x.passages;
  if (passages.length !== attendu.passages.length)
    throw new Refus("Nombre de passages différent du plan.");
  const lignes = attendu.passages.map((a, i) => lire(passages[i], a, i));
  const tarifs = x.tarifs.map(tarif);
  return {
    protocole,
    origine: x.origine,
    comparaisons: cas.flatMap((nom) =>
      tarifs.map((prix, i) => ({
        cas: nom,
        reglage: i + 1,
        ...resume(
          lignes.filter((l) => l.cas === nom && l.reglage === i + 1),
          prix,
        ),
      })),
    ),
  };
}

if (import.meta.main) {
  try {
    const [option, arg, ...reste] = Bun.argv.slice(2);
    if (!reste.length && option === "--plan" && arg !== undefined)
      console.log(JSON.stringify(plan(Number(arg)), null, 2));
    else if (
      !reste.length &&
      option === "--demande" &&
      cas.includes(arg as Cas)
    )
      console.log(demandes[arg as Cas]);
    else if (option === "--bilan" && arg === undefined)
      console.log(JSON.stringify(bilan(await Bun.stdin.json()), null, 2));
    else
      throw new Refus(
        "Utiliser --plan N, --demande semaine|reunion|lot ou --bilan sur l'entrée standard.",
      );
  } catch (e) {
    console.error(e instanceof Refus ? e.message : "Relevé JSON illisible.");
    process.exitCode = 2;
  }
}
