// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1, « Les états ») : les dates de l'API Légifrance, la version qui vaut à
 * une date, et ce qu'on en dit. Rien ici n'appelle le réseau.
 *
 * LES DATES. L'API en écrit de trois façons, relevées sur des réponses de production enregistrées par
 * des tiers : des millisecondes depuis 1970 (`/consult/getArticle` ; négatives avant 1970), une chaîne
 * datée (`2016-10-01T00:00:00.000+0000`, `/search`) et un jour seul (`2012-04-01`, les textes). Toutes
 * sont des jours à minuit, heure universelle. Deux valeurs ne sont pas des dates : le 1er janvier 2999
 * (« sans fin ») et le 22 février 2222 (« date non fixée »).
 *
 * LA FIN EST EXCLUE. Une version qui finit le 1er octobre 2016 ne vaut plus ce jour-là : la suivante
 * commence le même jour.
 *
 * LE PRINCIPE. Dire « en vigueur » à tort est la seule faute grave : tout ce que la table ne range pas,
 * et toute réponse qui se contredit (une version « abrogée » sans date de fin), rend « à vérifier ».
 */
import type { ResultatDuTexte } from "@openbot/shared/textes-lus";

/** Un jour, `AAAA-MM-JJ`. */
export type Jour = string;

export type DateLue = {
  /** Le jour, ou null quand l'API n'en donne pas un vrai. */
  jour: Jour | null;
  /** L'API dit « sans fin » (2999), ou « date non fixée » (2222). */
  borne?: "sans-fin" | "non-fixee";
};

const JOUR = /^(\d{4}-\d{2}-\d{2})(?:T[\d:.]*(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Si ce jour existe au calendrier (`2026-02-30` non). */
export function jourReel(valeur: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valeur)) return false;
  const instant = Date.parse(`${valeur}T00:00:00Z`);
  return (
    !Number.isNaN(instant) &&
    new Date(instant).toISOString().slice(0, 10) === valeur
  );
}

/** Une date de l'API, sous ses trois écritures. Une autre valeur : aucun jour. */
export function dateLue(valeur: unknown): DateLue {
  let jour: string | undefined;
  if (typeof valeur === "number" && Number.isFinite(valeur)) {
    const instant = new Date(valeur);
    if (!Number.isNaN(instant.getTime()))
      jour = instant.toISOString().slice(0, 10);
  } else if (typeof valeur === "string") jour = JOUR.exec(valeur.trim())?.[1];
  if (!jour || !jourReel(jour)) return { jour: null };
  if (jour === "2999-01-01") return { jour: null, borne: "sans-fin" };
  if (jour === "2222-02-22") return { jour: null, borne: "non-fixee" };
  return { jour };
}

const EN_FRANCAIS = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** « 1er octobre 2016 ». */
export function enFrancais(jour: Jour): string {
  return EN_FRANCAIS.format(new Date(`${jour}T00:00:00Z`)).replace(
    /^1 /,
    "1er ",
  );
}

/** Le jour de cet instant, à l'heure de Paris (question 7 de la spec). */
export function jourDeParis(instant: Date = new Date()): Jour {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(
    instant,
  );
}

/**
 * Les dix-sept états du Swagger 2.4.2, avec le mot que l'outil en dit. `libelle` est celui que l'API
 * écrit à la place du code dans la consultation d'un texte entier (`jurisState`), relevé dans des
 * réponses de production (« Vigueur », « Modifié ») et, pour les autres, dans le lexique de la DILA.
 */
const ETATS: ReadonlyMap<string, { mot: string; libelle: string }> = new Map([
  ["VIGUEUR", { mot: "en vigueur", libelle: "Vigueur" }],
  ["ABROGE_DIFF", { mot: "vigueur avec terme", libelle: "Vigueur avec terme" }],
  ["VIGUEUR_DIFF", { mot: "vigueur différée", libelle: "Vigueur différée" }],
  ["VIGUEUR_ETEN", { mot: "vigueur étendue", libelle: "Vigueur - Étendu" }],
  [
    "VIGUEUR_NON_ETEN",
    { mot: "vigueur non étendue", libelle: "Vigueur - Non Étendu" },
  ],
  ["ABROGE", { mot: "abrogé", libelle: "Abrogé" }],
  ["PERIME", { mot: "périmé", libelle: "Périmé" }],
  ["ANNULE", { mot: "annulé", libelle: "Annulé" }],
  ["MODIFIE", { mot: "modifié", libelle: "Modifié" }],
  ["DISJOINT", { mot: "disjoint", libelle: "Disjoint" }],
  ["SUBSTITUE", { mot: "substitué", libelle: "Substitué" }],
  ["TRANSFERE", { mot: "transféré", libelle: "Transféré" }],
  ["INITIALE", { mot: "version initiale", libelle: "Initiale" }],
  ["MODIFIE_MORT_NE", { mot: "modifié mort-né", libelle: "Modifié mort né" }],
  ["SANS_ETAT", { mot: "sans état juridique", libelle: "Sans état juridique" }],
  ["DENONCE", { mot: "dénoncé", libelle: "Dénoncé" }],
  ["REMPLACE", { mot: "remplacé", libelle: "Remplacé" }],
]);

/** Les états dont les dates suffisent à dire si la version vaut (table, règle 3). Tout autre se vérifie. */
const ETATS_DATES: ReadonlySet<string> = new Set([
  "VIGUEUR",
  "ABROGE_DIFF",
  "MODIFIE",
  "ABROGE",
]);

/** L'état que désigne un libellé de texte entier, ou null pour un libellé inconnu. */
export function etatDuLibelle(libelle: unknown): string | null {
  if (typeof libelle !== "string") return null;
  const cherche = libelle.trim().toLowerCase();
  for (const [code, { libelle: connu }] of ETATS)
    if (connu.toLowerCase() === cherche) return code;
  return null;
}

/** L'état en clair, ou une phrase qui dit qu'il manque ou qu'il est inconnu. */
export function etatEnClair(etat: string | null): string {
  if (etat === null) return "état non donné par Légifrance";
  return ETATS.get(etat)?.mot ?? "état inconnu";
}

/** Une version datée, telle que l'API la décrit. */
export type VersionDatee = {
  id: string;
  etat: string | null;
  debut: DateLue;
  fin: DateLue;
};

export function versionDatee(
  id: string,
  brut: { etat?: unknown; dateDebut?: unknown; dateFin?: unknown },
): VersionDatee {
  return {
    id,
    etat:
      typeof brut.etat === "string" && brut.etat.trim()
        ? brut.etat.trim()
        : null,
    debut: dateLue(brut.dateDebut),
    fin: dateLue(brut.dateFin),
  };
}

/** Si la version vaut ce jour-là, d'après ses seules dates : début compris, fin exclue. */
function couvre(version: VersionDatee, date: Jour): boolean {
  const { debut, fin } = version;
  if (debut.jour === null || debut.jour > date) return false;
  return fin.jour === null || date < fin.jour;
}

/** Une version qui n'a jamais valu un seul jour : sa fin ne suit pas son début (`MODIFIE_MORT_NE`). */
function jamaisValu({ debut, fin }: VersionDatee): boolean {
  return debut.jour !== null && fin.jour !== null && fin.jour <= debut.jour;
}

export type Position =
  /** Ses dates couvrent la date demandée. */
  | "couvre"
  /** La date demandée précède la première version. */
  | "avant"
  /** Aucune ne couvre : c'est la dernière commencée avant la date demandée. */
  | "apres"
  /** Plusieurs couvrent la date demandée : rien ne dit laquelle vaut. */
  | "plusieurs"
  /** L'API ne donne pas de quoi la placer. */
  | "sans-date";

/**
 * La version à prendre pour une date : celle dont les dates la couvrent, sinon la dernière commencée
 * avant elle, sinon la première. Les versions qui n'ont jamais valu un jour ne comptent que s'il n'y a
 * qu'elles. Null pour une liste vide.
 */
export function versionPour<V extends VersionDatee>(
  versions: readonly V[],
  date: Jour,
): { version: V; position: Position } | null {
  const vraies = versions.filter((version) => !jamaisValu(version));
  const candidates = vraies.length > 0 ? vraies : versions;
  const datees = candidates
    .filter((version) => version.debut.jour !== null)
    .sort((a, b) => ((a.debut.jour ?? "") < (b.debut.jour ?? "") ? -1 : 1));
  const enCours = datees.filter((version) => couvre(version, date));
  const derniere = enCours.at(-1);
  if (derniere)
    return {
      version: derniere,
      position: enCours.length > 1 ? "plusieurs" : "couvre",
    };
  const passee = datees
    .filter((version) => (version.debut.jour ?? "") <= date)
    .at(-1);
  if (passee) return { version: passee, position: "apres" };
  if (datees[0]) return { version: datees[0], position: "avant" };
  return candidates[0]
    ? { version: candidates[0], position: "sans-date" }
    : null;
}

/** « abrogé le … », ou « abrogation le … » pour une date encore à venir au jour de la lecture. */
export function abrogeLe(jour: Jour, aujourdHui: Jour = jourDeParis()): string {
  return `${jour > aujourdHui ? "abrogation" : "abrogé"} le ${enFrancais(jour)}`;
}

export type Verdict = { resultat: ResultatDuTexte; detail?: string };

/**
 * La table des états, dans l'ordre de la spec. La règle 1 (« non consolidé ») se décide avant, là où
 * l'on sait dans quelle base l'API a trouvé l'objet : ici, l'objet est dans LEGI.
 */
export function verdict(
  version: VersionDatee,
  position: Position,
  aujourdHui: Jour = jourDeParis(),
): Verdict {
  const { etat, debut, fin } = version;
  // 4, « avant la première » : aucune version n'est prise. Une première version différée est ce qu'on
  // attend ; annulée ou transférée avant d'avoir valu, elle se vérifie (règle 2).
  if (
    position === "avant" &&
    debut.jour &&
    etat !== null &&
    (ETATS_DATES.has(etat) || etat === "VIGUEUR_DIFF")
  )
    return {
      resultat: "pas-en-vigueur",
      detail: `pas encore en vigueur, première version le ${enFrancais(debut.jour)}`,
    };
  // 2. Un état que les dates ne suffisent pas à lire, absent ou inconnu.
  if (etat === null || !ETATS_DATES.has(etat))
    return { resultat: "a-verifier", detail: etatEnClair(etat) };
  if (position === "plusieurs")
    return {
      resultat: "a-verifier",
      detail: "plusieurs versions couvrent cette date",
    };
  // 3. En vigueur. Une version modifiée ou abrogée a forcément une fin : sans elle, l'API se contredit.
  if (position === "couvre") {
    if (etat === "VIGUEUR") return { resultat: "en-vigueur" };
    // « Vigueur avec terme », dit le lexique de la DILA : l'article sera modifié ou abrogé ce jour-là.
    // Une version peut aussi être dite modifiée avant de l'être : R4451-39 du code du travail, en 2026.
    if (fin.jour && (etat === "ABROGE_DIFF" || fin.jour > aujourdHui))
      return {
        resultat: "en-vigueur",
        detail: `cette version prend fin le ${enFrancais(fin.jour)}`,
      };
    if (etat === "ABROGE_DIFF")
      return {
        resultat: "en-vigueur",
        detail: "cette version prendra fin, sans date fixée",
      };
    if (!fin.jour)
      return {
        resultat: "a-verifier",
        detail: `${etatEnClair(etat)}, sans date de fin`,
      };
    return {
      resultat: "en-vigueur",
      detail: `${etatEnClair(etat)} depuis le ${enFrancais(fin.jour)}`,
    };
  }
  // 4, « après la dernière » : seul un article abrogé est dit ne plus être en vigueur.
  if (position === "apres" && fin.jour)
    return etat === "ABROGE"
      ? {
          resultat: "pas-en-vigueur",
          detail: abrogeLe(fin.jour, aujourdHui),
        }
      : {
          resultat: "a-verifier",
          detail: `dernière version connue jusqu'au ${enFrancais(fin.jour)}`,
        };
  return {
    resultat: "a-verifier",
    detail: "dates absentes ou contradictoires",
  };
}
