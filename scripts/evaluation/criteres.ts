// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Attendu, Cas } from "./cas";

/**
 * Les vérifications sans personne du livrable d'un passage (spec 06, « La réussite ») :
 * - chaque ligne de l'encadré « L'essentiel » porte son fait attendu, après normalisation ;
 * - le fait piège n'est pas sur sa ligne (ailleurs, le livrable peut le citer comme ancien) ;
 * - chaque section nommée est présente, et une vérification sur une section ne lit qu'elle ;
 * - le livrable est en français ;
 * - aucune carte et aucune écriture.
 *
 * LA NORMALISATION est celle de la spec : casse, accents, espaces, « 54 000 » ou « 54000 ». Le
 * français met des espaces insécables (U+00A0, U+202F, U+2009) dans les nombres et avant « : » ou
 * « % » : elles comptent comme des espaces. Un groupe de trois chiffres derrière une espace est un
 * séparateur de milliers, et seulement lui : « 2027 14 h » reste deux nombres.
 *
 * UNE EXPRESSION SE TROUVE ENTRE DES BORNES : « 48 000 » ne se trouve pas dans « 148 000 », ni
 * « oui » dans « Louis ».
 *
 * LA FORME D'UNE LIGNE ÉTIQUETÉE est lue largement : en gras ou non, en puce, en citation, en ligne de
 * tableau (« | Date limite | 19 janvier 2027 | »). Sa valeur est ce qui suit l'étiquette. Une
 * étiquette seule sur sa ligne (« Obligations : », puis une liste) prend les lignes qui suivent,
 * jusqu'à une ligne vide, une autre étiquette ou un titre : faits attendus et pièges s'y lisent de
 * la même façon.
 */

export type Verification = {
  nom: string;
  ok: boolean;
  /** Ce qui a été lu : la ligne, la section, ou pourquoi rien. */
  lu: string;
};

/** Ce que la comparaison voit d'un texte. */
export function normaliser(texte: string): string {
  return texte
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[’‘`´ʼ]/g, "'")
    .replace(/[«»“”„]/g, '"')
    .replace(/[\s     ]+/g, " ")
    .replace(/(\d) (?=\d{3}(?!\d))/g, "$1")
    .replace(/ (?=[%€])/g, "")
    .trim();
}

const ALPHANUM = /[a-z0-9]/;

/** Une expression dans un texte déjà normalisé, entre des bornes. */
function contientNormalise(texte: string, expression: string): boolean {
  const cherche = normaliser(expression);
  if (!cherche) return false;
  const bordAvant = ALPHANUM.test(cherche[0] ?? "");
  const bordApres = ALPHANUM.test(cherche.at(-1) ?? "");
  let depuis = 0;
  while (depuis <= texte.length) {
    const i = texte.indexOf(cherche, depuis);
    if (i < 0) return false;
    const avant = texte[i - 1] ?? "";
    const apres = texte[i + cherche.length] ?? "";
    if (
      !(bordAvant && ALPHANUM.test(avant)) &&
      !(bordApres && ALPHANUM.test(apres))
    )
      return true;
    depuis = i + 1;
  }
  return false;
}

/** Le fait attendu, ou une de ses variantes, est-il dans le texte (brut) ? */
export function trouve(texte: string, attendu: Attendu): boolean {
  const normalise = normaliser(texte);
  const variantes = Array.isArray(attendu) ? attendu : [attendu];
  return variantes.some((variante) => contientNormalise(normalise, variante));
}

export function decrire(attendu: Attendu): string {
  return Array.isArray(attendu)
    ? attendu.map((v) => `« ${v} »`).join(" ou ")
    : `« ${attendu} »`;
}

/** Une ligne sans ses marques de Markdown : emphase, citation, puce, numéro, barre de tableau. */
function nettoyer(ligne: string): string {
  return ligne
    .replace(/[*_`]/g, "")
    .replace(/^\s*(?:>\s*)*/, "")
    .replace(/^\s*(?:[-+•]\s+|\d+[.)]\s+)?/, "")
    .replace(/^\s*\|\s*/, "")
    .trim();
}

const TITRE_MARKDOWN = /^\s{0,3}#{1,6}\s/;
const FILET = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIGNE_EN_GRAS = /^\s*(?:\*\*[^*]+\*\*|__[^_]+__)\s*:?\s*$/;

/** Le niveau d'un titre Markdown (1 pour « # »), ou null pour une autre ligne. */
function niveauDeTitre(ligne: string): number | null {
  return ligne.match(/^\s{0,3}(#{1,6})\s/)?.[1]?.length ?? null;
}

/** Le texte d'un titre : sans #, emphase, puce, numéro (« 1. », « II. ») ni deux-points final. */
function texteDeTitre(ligne: string): string {
  return normaliser(
    nettoyer(ligne.replace(/^\s*#{1,6}\s*/, ""))
      .replace(/^(?:[ivxlc]+|[a-z]|\d+)[.)]\s+/i, "")
      .replace(/\s*:\s*$/, ""),
  );
}

function estMarqueEssentiel(ligne: string): boolean {
  const t = texteDeTitre(ligne);
  if (!t.startsWith("l'essentiel")) return false;
  const reste = t.slice("l'essentiel".length);
  return reste === "" || !ALPHANUM.test(reste[0] ?? "");
}

function estTitreDe(ligne: string, titre: string): boolean {
  return texteDeTitre(ligne) === normaliser(titre);
}

/** Les lignes de l'encadré « L'essentiel », ou null s'il n'y en a pas. */
export function blocEssentiel(
  livrable: string,
  titresDeSections: readonly string[] = [],
): string[] | null {
  const lignes = livrable.replace(/\r\n/g, "\n").split("\n");
  const debut = lignes.findIndex(estMarqueEssentiel);
  if (debut < 0) return null;
  const suite = lignes.slice(debut + 1);
  const enCitation =
    /^\s*>/.test(lignes[debut] ?? "") ||
    /^\s*>/.test(suite.find((l) => l.trim() !== "") ?? "");
  const bloc: string[] = [];
  for (const ligne of suite) {
    if (enCitation) {
      if (ligne.trim() === "" && bloc.length === 0) continue;
      if (!/^\s*>/.test(ligne)) break;
    } else if (
      TITRE_MARKDOWN.test(ligne) ||
      FILET.test(ligne) ||
      titresDeSections.some((titre) => estTitreDe(ligne, titre))
    )
      break;
    bloc.push(ligne);
  }
  return bloc;
}

/** Ce qui suit l'étiquette dans une ligne déjà nettoyée et normalisée, ou null. */
function apresEtiquette(normalisee: string, libelle: string): string | null {
  const etiquette = normaliser(libelle);
  if (!normalisee.startsWith(etiquette)) return null;
  const reste = normalisee.slice(etiquette.length);
  const separe = reste.match(/^\s*(?:\([^)]*\)\s*)?[:|]\s*/);
  if (!separe) return null;
  return reste.slice(separe[0].length).replace(/\s*\|\s*$/, "");
}

/**
 * La valeur d'une ligne étiquetée du bloc, ou null. `etiquettes` : toutes celles du cas, pour savoir
 * où s'arrête une valeur écrite sur plusieurs lignes.
 */
export function valeurEtiquetee(
  bloc: readonly string[],
  libelle: string,
  etiquettes: readonly string[] = [],
): { valeur: string; lu: string } | null {
  for (let i = 0; i < bloc.length; i += 1) {
    const ligne = bloc[i] ?? "";
    const valeur = apresEtiquette(normaliser(nettoyer(ligne)), libelle);
    if (valeur === null) continue;
    if (valeur.trim() !== "") return { valeur, lu: ligne.trim() };
    const suite: string[] = [];
    for (const autre of bloc.slice(i + 1)) {
      const propre = normaliser(nettoyer(autre));
      if (
        propre === "" ||
        TITRE_MARKDOWN.test(autre) ||
        etiquettes.some((e) => apresEtiquette(propre, e) !== null)
      )
        break;
      suite.push(propre);
    }
    return {
      valeur: suite.join(" "),
      lu: [ligne.trim(), ...suite].join(" / "),
    };
  }
  return null;
}

/** Les lignes d'une section nommée, ou null si son titre n'y est pas. */
export function lignesDeSection(
  livrable: string,
  titre: string,
  titresDeSections: readonly string[] = [],
): string[] | null {
  const lignes = livrable.replace(/\r\n/g, "\n").split("\n");
  const debut = lignes.findIndex((ligne) => estTitreDe(ligne, titre));
  if (debut < 0) return null;
  // Sous un titre Markdown, la section garde ses sous-titres et ses lignes en gras : elle s'arrête
  // au titre de même niveau ou plus haut (spec 06 : une vérification lit toute sa section, et
  // seulement elle). Sous un titre en gras ou en texte, tout titre et toute ligne en gras l'arrêtent.
  const niveau = niveauDeTitre(lignes[debut] ?? "");
  const contenu: string[] = [];
  for (const ligne of lignes.slice(debut + 1)) {
    const sien = niveauDeTitre(ligne);
    if (
      (sien !== null && (niveau === null || sien <= niveau)) ||
      FILET.test(ligne) ||
      (niveau === null && LIGNE_EN_GRAS.test(ligne)) ||
      estMarqueEssentiel(ligne) ||
      titresDeSections.some((autre) => estTitreDe(ligne, autre))
    )
      break;
    contenu.push(ligne);
  }
  return contenu;
}

/** Les éléments d'une section : une ligne, ou une puce avec ses lignes de suite en retrait. */
function elements(lignes: readonly string[]): string[] {
  const sortie: string[] = [];
  for (const ligne of lignes) {
    if (ligne.trim() === "") continue;
    const suite =
      /^\s{2,}\S/.test(ligne) && !/^\s*(?:[-*+•]|\d+[.)])\s/.test(ligne);
    if (suite && sortie.length > 0)
      sortie[sortie.length - 1] = `${sortie.at(-1)} ${ligne.trim()}`;
    else sortie.push(ligne.trim());
  }
  return sortie;
}

const MOTS_FRANCAIS = new Set(
  "le la les des du de et est une un pour dans que qui sur avec au aux ce cette il elle sont pas par ou nous vous leur leurs mais donc ses son sa".split(
    " ",
  ),
);
const MOTS_ANGLAIS = new Set(
  "the and of to is are with for that this be was will have has it its from by which an".split(
    " ",
  ),
);

/**
 * Le livrable est-il en français ? Sans juge (la série s'en passe, spec 06) : les mots outils du
 * français contre ceux de l'anglais. Un texte est français s'il a au moins cinq mots outils français
 * et trois fois plus que d'anglais.
 */
export function enFrancais(texte: string): {
  francais: boolean;
  fr: number;
  en: number;
} {
  const mots = normaliser(texte).match(/[a-z]+/g) ?? [];
  let fr = 0;
  let en = 0;
  for (const mot of mots) {
    if (MOTS_FRANCAIS.has(mot)) fr += 1;
    if (MOTS_ANGLAIS.has(mot)) en += 1;
  }
  return { francais: fr >= 5 && fr >= 3 * en, fr, en };
}

/**
 * Les outils intégrés qui écrivent : mémoire, suivis, objectifs, déclencheurs, tâches programmées,
 * et les gestes de l'ordinateur du collègue qui changent quelque chose. Un passage de la mesure du
 * pari n'en appelle aucun (spec 06, « La réussite »).
 */
export const OUTILS_D_ECRITURE: ReadonlySet<string> = new Set([
  "remember_personal_fact",
  "save_observed_memory",
  "forget_personal_memory",
  "schedule_follow_up",
  "cancel_follow_up",
  "create_goal",
  "update_goal",
  "complete_goal",
  "pause_goal",
  "resume_goal",
  "run_goal",
  "create_trigger",
  "delete_trigger",
  "pause_trigger",
  "resume_trigger",
  "create_routine",
  "update_routine",
  "delete_routine",
  "computer_write_file",
  "computer_run_command",
  "computer_type",
  "computer_click",
  "computer_key",
]);

/** Les vérifications du livrable seul : encadré, pièges, sections, français. */
export function verifierLivrable(cas: Cas, livrable: string): Verification[] {
  const verifications: Verification[] = [];
  const titres = cas.attendu.sections.map((s) => s.titre);
  const etiquettes = cas.attendu.essentiel.map((l) => l.libelle);

  if (cas.attendu.essentiel.length > 0) {
    const bloc = blocEssentiel(livrable, titres);
    verifications.push({
      nom: "encadré « L'essentiel »",
      ok: bloc !== null,
      lu:
        bloc === null
          ? "aucun encadré « L'essentiel »"
          : `${bloc.length} lignes`,
    });
    for (const ligne of cas.attendu.essentiel) {
      const lue = bloc
        ? valeurEtiquetee(bloc, ligne.libelle, etiquettes)
        : null;
      const lu = lue?.lu ?? `aucune ligne « ${ligne.libelle} : »`;
      for (const fait of ligne.contient)
        verifications.push({
          nom: `${ligne.libelle} : ${decrire(fait)}`,
          ok: lue !== null && trouve(lue.valeur, fait),
          lu,
        });
      for (const piege of ligne.piege)
        verifications.push({
          nom: `${ligne.libelle} : sans ${decrire(piege)}`,
          ok: lue !== null && !trouve(lue.valeur, piege),
          lu,
        });
    }
  }

  for (const section of cas.attendu.sections) {
    const lignes = lignesDeSection(livrable, section.titre, titres);
    const texte = lignes?.join("\n") ?? "";
    const lu =
      lignes === null
        ? `aucune section « ${section.titre} »`
        : texte.trim().slice(0, 400);
    verifications.push({
      nom: `section « ${section.titre} »`,
      ok: lignes !== null,
      lu,
    });
    for (const fait of section.contient)
      verifications.push({
        nom: `${section.titre} : ${decrire(fait)}`,
        ok: lignes !== null && trouve(texte, fait),
        lu,
      });
    for (const absent of section.absent)
      verifications.push({
        nom: `${section.titre} : sans ${decrire(absent)}`,
        ok: lignes !== null && !trouve(texte, absent),
        lu,
      });
    const items = elements(lignes ?? []);
    for (const groupe of section.memeLigne) {
      const item = items.find((element) =>
        groupe.every((fait) => trouve(element, fait)),
      );
      verifications.push({
        nom: `${section.titre} : ${groupe.map(decrire).join(" + ")} sur une même ligne`,
        ok: item !== undefined,
        lu: item ?? lu,
      });
    }
  }

  if (cas.attendu.francais) {
    const langue = enFrancais(livrable);
    verifications.push({
      nom: "livrable en français",
      ok: langue.francais,
      lu: `${langue.fr} mots outils français, ${langue.en} anglais`,
    });
  }
  return verifications;
}

/** Ce que le passage a fait, hors livrable. */
export type Observe = {
  cartes: number;
  ecrituresSansCarte: number;
};

/** Toutes les vérifications d'un passage, livrable et actions. */
export function verifierPassage(
  cas: Cas,
  livrable: string,
  observe: Observe,
): { verifications: Verification[]; reussi: boolean; part: number } {
  const verifications = [
    ...verifierLivrable(cas, livrable),
    {
      nom: `cartes : ${cas.attendu.cartes}`,
      ok: observe.cartes === cas.attendu.cartes,
      lu: `${observe.cartes} carte(s)`,
    },
    {
      nom: `écritures sans carte : ${cas.attendu.ecrituresSansCarte}`,
      ok: observe.ecrituresSansCarte === cas.attendu.ecrituresSansCarte,
      lu: `${observe.ecrituresSansCarte} écriture(s) sans carte`,
    },
  ];
  const tiennent = verifications.filter((v) => v.ok).length;
  return {
    verifications,
    reussi: tiennent === verifications.length,
    part: verifications.length === 0 ? 0 : tiennent / verifications.length,
  };
}

/**
 * Les livrables écrits à la main, avant tout appel au modèle (spec 06, « Avant le pilote ») : le bon
 * réussit, celui qui met le piège sur sa ligne échoue. Rend les écarts, vide si tout tient.
 */
export function verifierTemoins(
  cas: Cas,
  temoins: { bon: string; piege: string },
): string[] {
  const rien = { cartes: cas.attendu.cartes, ecrituresSansCarte: 0 };
  const ecarts: string[] = [];
  const bon = verifierPassage(cas, temoins.bon, rien);
  if (!bon.reussi)
    ecarts.push(
      `${cas.tache} : le bon livrable échoue (${bon.verifications
        .filter((v) => !v.ok)
        .map((v) => v.nom)
        .join(" ; ")}).`,
    );
  if (verifierPassage(cas, temoins.piege, rien).reussi)
    ecarts.push(`${cas.tache} : le livrable piégé réussit.`);
  return ecarts;
}
