// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { generateur, melanger, tirer } from "./hasard";

/**
 * La note humaine à l'aveugle (spec 06, « La note humaine, à l'aveugle ») : l'échantillon, la
 * neutralisation des livrables et la clé, gardée à part.
 *
 * LA NEUTRALISATION RETIRE, ELLE NE REMPLACE PAS. La consigne `consultation` fait nommer le collègue d'où
 * vient chaque point ; le collègue seul ne nomme personne. Une marque à la place des noms trahirait
 * donc l'équipe. Sont retirés :
 * - un nom de spécialiste entre parenthèses ou entre crochets, avec ce qu'elles contiennent ;
 * - « selon X », « d'après X » ;
 * - un spécialiste sujet d'un verbe qui rapporte (« Basalte relève que ») ;
 * - toute phrase qui nomme encore un spécialiste, ou qui parle de la consultation du chef
 *   (« j'ai consulté », « après consultation de », « chef d'équipe », « mon équipe », « n'a pas
 *   répondu », « n'a pas pu répondre »).
 * Une ligne où rien ne correspond n'est pas touchée, au caractère près : les livrables écrits à la
 * main, qui ne citent aucun collègue, ressortent identiques.
 */

const VERBES_QUI_RAPPORTENT = [
  "relève",
  "releve",
  "relevé",
  "note",
  "noté",
  "signale",
  "signalé",
  "indique",
  "indiqué",
  "souligne",
  "souligné",
  "précise",
  "précisé",
  "rappelle",
  "rappelé",
  "constate",
  "constaté",
  "remarque",
  "remarqué",
  "observe",
  "observé",
  "confirme",
  "confirmé",
  "estime",
  "estimé",
  "calcule",
  "calculé",
  "vérifie",
  "vérifié",
  "conclut",
  "conclu",
  "ajoute",
  "ajouté",
  "explique",
  "expliqué",
  "propose",
  "proposé",
  "rapporte",
  "rapporté",
  "fait remarquer",
  "fait observer",
];

const PHRASES_DE_CONSULTATION = [
  "j'ai consulté",
  "j'ai consulte",
  "après consultation de",
  "apres consultation de",
  "chef d'équipe",
  "chef d'equipe",
  "mon équipe",
  "mon equipe",
  "n'a pas répondu",
  "n'a pas repondu",
  "n'a pas pu répondre",
  "n'a pas pu repondre",
];

function echapper(texte: string): string {
  return texte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Les motifs d'un jeu de noms. */
function motifs(noms: readonly string[]) {
  const nom = `(?:${noms.map(echapper).join("|")})`;
  const liste = `${nom}(?:\\s*(?:,|\\bet\\b)\\s*${nom})*`;
  const verbes = VERBES_QUI_RAPPORTENT.map(echapper).join("|");
  const apostrophe = "['’]";
  return {
    nom: new RegExp(`(?<![\\p{L}\\p{N}])${nom}(?![\\p{L}\\p{N}])`, "iu"),
    entreParentheses: new RegExp(
      `\\s*[([][^()[\\]]*(?<![\\p{L}\\p{N}])${nom}(?![\\p{L}\\p{N}])[^()[\\]]*[)\\]]`,
      "giu",
    ),
    // « Le total est, selon Basalte, de… » : l'incise part avec l'une de ses deux virgules.
    incise: new RegExp(
      `\\s*,\\s*(?:selon|d${apostrophe}apr[eè]s)\\s+${liste}(?![\\p{L}\\p{N}])\\s*,`,
      "giu",
    ),
    selon: new RegExp(
      `(?<![\\p{L}\\p{N}])(?:selon|d${apostrophe}apr[eè]s)\\s+${liste}(?![\\p{L}\\p{N}])\\s*,?\\s*`,
      "giu",
    ),
    rapporte: new RegExp(
      `(?<![\\p{L}\\p{N}])${liste}\\s+(?:(?:a|ont)\\s+)?(?:${verbes})\\s+(?:que\\s+|qu${apostrophe})`,
      "giu",
    ),
  };
}

/** Le préfixe Markdown d'une ligne (citation, puce, numéro), gardé tel quel. */
function prefixe(ligne: string): string {
  return (
    ligne.match(/^\s*(?:>\s*)*(?:[-*+•]\s+|\d+[.)]\s+)?(?:\*\*|__)?/)?.[0] ?? ""
  );
}

function majusculeEnTete(texte: string): string {
  return texte.replace(
    /^(\s*)(\p{Ll})/u,
    (_, espaces: string, lettre: string) => `${espaces}${lettre.toUpperCase()}`,
  );
}

/** Une ligne neutralisée, ou null si elle doit disparaître. */
function neutraliserLigne(
  ligne: string,
  m: ReturnType<typeof motifs>,
): string | null {
  const normaliseeApostrophes = ligne.replace(/’/g, "'").toLowerCase();
  const touchee =
    m.nom.test(ligne) ||
    PHRASES_DE_CONSULTATION.some((p) => normaliseeApostrophes.includes(p));
  if (!touchee) return ligne;

  const tete = prefixe(ligne);
  let corps = ligne.slice(tete.length);
  corps = corps.replace(m.entreParentheses, "");
  corps = corps.replace(m.incise, "");
  // « Selon Basalte, le total… » : la phrase reprend sa majuscule.
  corps = corps.replace(m.selon, "");
  corps = corps.replace(m.rapporte, "");
  // Une phrase à la fois : celles qui nomment encore un spécialiste, ou qui parlent de la consultation.
  const phrases = corps.split(/(?<=[.!?…])\s+/);
  const gardees = phrases.filter((phrase) => {
    const basse = phrase.replace(/’/g, "'").toLowerCase();
    return (
      !m.nom.test(phrase) &&
      !PHRASES_DE_CONSULTATION.some((p) => basse.includes(p))
    );
  });
  corps = gardees
    .map((phrase) => majusculeEnTete(phrase))
    .join(" ")
    // Pas avant « : », « ; », « ! » ou « ? », que le français précède d'une espace.
    .replace(/\s+([,.])/g, "$1")
    // Une virgule laissée seule par un retrait (« 54 000 €, . », « , , ») trahirait la coupe.
    .replace(/,(\s*,)+/g, ",")
    .replace(/,+(?=\s*[.;:!?…]|\s*$)/g, "")
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/ {2,}/g, " ")
    .replace(/^[\s,;:]+/, "")
    .trimEnd();
  if (!corps.replace(/[*_\s]/g, "")) return null;
  return `${tete}${majusculeEnTete(corps)}`;
}

/** Le livrable sans les attributions ni les phrases sur la consultation. */
export function neutraliser(livrable: string, noms: readonly string[]): string {
  if (noms.length === 0) return livrable;
  const m = motifs(noms);
  const sortie: string[] = [];
  for (const ligne of livrable.split("\n")) {
    const neutre = neutraliserLigne(ligne, m);
    if (neutre !== null) sortie.push(neutre);
  }
  return sortie.join("\n");
}

/** Ce qui reste d'un nom de spécialiste dans un texte neutralisé, ligne par ligne, pour Félix. */
export function restes(texte: string, noms: readonly string[]): string[] {
  if (noms.length === 0) return [];
  const m = motifs(noms);
  return texte
    .split("\n")
    .map((ligne, i) => ({ ligne, i }))
    .filter(({ ligne }) => m.nom.test(ligne))
    .map(({ ligne, i }) => `ligne ${i + 1} : ${ligne.trim()}`);
}

/** Un passage que l'échantillon peut tirer. */
export type PassageMesure = {
  cas: string;
  tache: string;
  titre: string;
  forme: string;
  numero: number;
  conversation: string;
  livrable: string;
};

export type EntreeDeCle =
  | {
      livrable: string;
      cas: string;
      tache: string;
      forme: string;
      passage: number;
      conversation: string;
    }
  | {
      livrable: null;
      cas: string | null;
      tache: string;
      forme: string;
      passage: number | null;
      conversation: string | null;
      /** Pourquoi le passage n'est pas montré. */
      raison: string;
      /** « Il reçoit 1 partout » (spec 06) quand le passage tiré n'a pas de livrable. */
      note_d_office: 1 | null;
    };

export type Aveugle = {
  /** Les livrables montrés, dans l'ordre mélangé : leur numéro et leur texte. */
  livrables: { numero: string; titre: string; texte: string }[];
  /** La clé, à garder à part jusqu'à la fin des notes. */
  cle: EntreeDeCle[];
  /** Les noms qui restent après neutralisation, par livrable, pour la relecture de Félix. */
  restes: { numero: string; lignes: string[] }[];
};

/**
 * L'échantillon : un passage mesuré tiré au sort par tâche et par configuration, neutralisé, puis
 * l'ordre mélangé. `groupes` : chaque paire (tâche, forme) attendue, même sans passage mesuré.
 */
export function echantillon(
  passages: readonly PassageMesure[],
  groupes: readonly { tache: string; titre: string; forme: string }[],
  graine: number,
  noms: readonly string[],
): Aveugle {
  const tirage = generateur(graine);
  const montres: { tire: PassageMesure; texte: string }[] = [];
  const nonMontres: EntreeDeCle[] = [];
  for (const groupe of groupes) {
    const candidats = passages
      .filter((p) => p.tache === groupe.tache && p.forme === groupe.forme)
      .sort((a, b) => a.numero - b.numero);
    const tire = tirer(candidats, tirage);
    if (!tire) {
      nonMontres.push({
        livrable: null,
        cas: null,
        tache: groupe.tache,
        forme: groupe.forme,
        passage: null,
        conversation: null,
        raison: "aucun passage mesuré",
        note_d_office: null,
      });
      continue;
    }
    if (!tire.livrable.trim()) {
      nonMontres.push({
        livrable: null,
        cas: tire.cas,
        tache: tire.tache,
        forme: tire.forme,
        passage: tire.numero,
        conversation: tire.conversation,
        raison: "pas de livrable",
        note_d_office: 1,
      });
      continue;
    }
    montres.push({ tire, texte: neutraliser(tire.livrable, noms) });
  }
  const ordre = melanger(montres, tirage);
  const livrables = ordre.map(({ tire, texte }, i) => ({
    numero: String(i + 1).padStart(2, "0"),
    titre: tire.titre,
    texte,
  }));
  return {
    livrables,
    cle: [
      ...ordre.map(({ tire }, i) => ({
        livrable: String(i + 1).padStart(2, "0"),
        cas: tire.cas,
        tache: tire.tache,
        forme: tire.forme,
        passage: tire.numero,
        conversation: tire.conversation,
      })),
      ...nonMontres,
    ],
    restes: livrables
      .map(({ numero, texte }) => ({ numero, lignes: restes(texte, noms) }))
      .filter((r) => r.lignes.length > 0),
  };
}

/** Le fichier d'un livrable montré : son numéro, sa tâche, son texte, rien d'autre. */
export function fichierDeLivrable(livrable: {
  numero: string;
  titre: string;
  texte: string;
}): string {
  return `# Livrable ${livrable.numero}\n\nTâche : ${livrable.titre}\n\n---\n\n${livrable.texte.trim()}\n`;
}
