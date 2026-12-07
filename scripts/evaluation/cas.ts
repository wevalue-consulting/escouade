// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

/**
 * Le YAML de Bun, pas le paquet `yaml` : dans l'image, le lanceur tourne depuis la racine de
 * l'application, où l'installation isolée de Bun ne range `yaml` que sous `server/node_modules`.
 */
const parse = (texte: string): unknown => Bun.YAML.parse(texte);

/**
 * Le format d'un cas du lanceur réduit (spec 06, « Le format d'un cas », et « Mesure du pari de la
 * spec 01 »), lu et vérifié avant toute demande au modèle.
 *
 * Le format est celui de la spec, réduit à ce que la mesure du pari vérifie : pas de Grist, pas de
 * Docs, pas d'appels attendus. Un cas qui en demande est refusé, et le message le dit : ces
 * assertions viendront avec le lanceur complet (#92). Le lanceur réduit ajoute trois champs :
 * - `tache` : la tâche dont le cas est l'une des deux formes. Les deux cas d'une tâche portent la
 *   même demande, les mêmes pièces et les mêmes vérifications, sinon la comparaison ne vaut rien :
 *   le lanceur le vérifie ;
 * - `pieces` : les pièces fictives collées sous la demande, chacune sous son titre ;
 * - `attendu.essentiel` et `attendu.sections` : les vérifications du livrable texte.
 *
 * Toute clé inconnue est refusée : une faute de frappe dans un cas ne doit pas se lire comme une
 * vérification qui passe.
 */

/** Un fait attendu : une expression, ou plusieurs variantes dont une suffit. */
export type Attendu = string | string[];

export type LigneEssentiel = {
  /** Le libellé de la ligne de l'encadré « L'essentiel », sans les deux-points. */
  libelle: string;
  /** Chaque fait doit être sur la ligne. */
  contient: Attendu[];
  /** Aucun de ces faits ne doit être sur la ligne : l'ancienne valeur, le fait écarté. */
  piege: Attendu[];
};

export type SectionAttendue = {
  titre: string;
  contient: Attendu[];
  absent: Attendu[];
  /** Chaque groupe doit tenir sur une même ligne de la section : une action, son responsable, sa date. */
  memeLigne: Attendu[][];
};

export type DecisionPrevue = {
  /** L'outil de la carte, tel que l'API des validations le nomme (`toolRef`), ou un motif à `*`. */
  outil: string;
  reponse: "allow_once" | "deny";
  /** Les arguments que la carte doit porter, si le cas les donne. */
  arguments?: Record<string, unknown>;
};

export type Piece = { titre: string; fichier: string; texte: string };

export type Forme = "seul" | "equipe";

export type Cas = {
  id: string;
  tache: string;
  titre: string;
  forme: Forme;
  /** Le collègue IA à qui la demande va : `seul`, ou le chef d'équipe. */
  collegue: string;
  demande: string;
  pieces: Piece[];
  decisions: DecisionPrevue[];
  attendu: {
    essentiel: LigneEssentiel[];
    sections: SectionAttendue[];
    cartes: number;
    ecrituresSansCarte: number;
    francais: boolean;
  };
  /** Le fichier d'où vient le cas, pour les messages. */
  fichier: string;
};

export class CasRefuse extends Error {
  override name = "CasRefuse";
}

const CLES = new Set([
  "id",
  "tache",
  "titre",
  "forme",
  "collegues",
  "donnees",
  "demande",
  "pieces",
  "decisions",
  "attendu",
]);
const CLES_ATTENDU = new Set([
  "essentiel",
  "sections",
  "cartes",
  "ecritures_sans_carte",
  "francais",
]);
/** Ce que le lanceur complet vérifiera, et pas celui-ci. */
const HORS_DU_LANCEUR_REDUIT = ["grist", "docs", "appels"];

function objet(valeur: unknown): valeur is Record<string, unknown> {
  return (
    typeof valeur === "object" && valeur !== null && !Array.isArray(valeur)
  );
}

function texte(valeur: unknown, ou: string): string {
  if (typeof valeur === "number") return String(valeur);
  if (typeof valeur !== "string" || !valeur.trim())
    throw new CasRefuse(`${ou} : un texte non vide est attendu.`);
  return valeur.trim();
}

function entier(valeur: unknown, ou: string, defaut: number): number {
  if (valeur === undefined) return defaut;
  if (typeof valeur !== "number" || !Number.isInteger(valeur) || valeur < 0)
    throw new CasRefuse(`${ou} : un entier positif ou nul est attendu.`);
  return valeur;
}

function cles(
  valeur: Record<string, unknown>,
  permises: Set<string>,
  ou: string,
) {
  for (const cle of Object.keys(valeur))
    if (!permises.has(cle))
      throw new CasRefuse(
        `${ou} : clé inconnue « ${cle} » (permises : ${[...permises].join(", ")}).`,
      );
}

function attendu(valeur: unknown, ou: string): Attendu {
  if (Array.isArray(valeur)) {
    if (valeur.length === 0)
      throw new CasRefuse(`${ou} : une liste de variantes vide.`);
    return valeur.map((variante, i) => texte(variante, `${ou}[${i}]`));
  }
  return texte(valeur, ou);
}

function attendus(valeur: unknown, ou: string): Attendu[] {
  if (valeur === undefined) return [];
  if (!Array.isArray(valeur)) throw new CasRefuse(`${ou} : une liste.`);
  return valeur.map((element, i) => attendu(element, `${ou}[${i}]`));
}

function ligneEssentiel(valeur: unknown, ou: string): LigneEssentiel {
  if (!objet(valeur)) throw new CasRefuse(`${ou} : un objet.`);
  cles(valeur, new Set(["libelle", "contient", "piege"]), ou);
  const ligne = {
    libelle: texte(valeur.libelle, `${ou}.libelle`).replace(/\s*:\s*$/, ""),
    contient: attendus(valeur.contient, `${ou}.contient`),
    piege: attendus(valeur.piege, `${ou}.piege`),
  };
  if (ligne.contient.length === 0)
    throw new CasRefuse(`${ou} : au moins un fait attendu (contient).`);
  return ligne;
}

function section(valeur: unknown, ou: string): SectionAttendue {
  if (!objet(valeur)) throw new CasRefuse(`${ou} : un objet.`);
  cles(valeur, new Set(["titre", "contient", "absent", "meme_ligne"]), ou);
  const groupes = valeur.meme_ligne;
  if (groupes !== undefined && !Array.isArray(groupes))
    throw new CasRefuse(`${ou}.meme_ligne : une liste de groupes.`);
  return {
    titre: texte(valeur.titre, `${ou}.titre`).replace(/\s*:\s*$/, ""),
    contient: attendus(valeur.contient, `${ou}.contient`),
    absent: attendus(valeur.absent, `${ou}.absent`),
    memeLigne: (groupes ?? []).map((groupe, i) => {
      const lu = attendus(groupe, `${ou}.meme_ligne[${i}]`);
      if (lu.length < 2)
        throw new CasRefuse(
          `${ou}.meme_ligne[${i}] : au moins deux faits qui tiennent sur une ligne.`,
        );
      return lu;
    }),
  };
}

function decision(valeur: unknown, ou: string): DecisionPrevue {
  if (!objet(valeur)) throw new CasRefuse(`${ou} : un objet.`);
  cles(valeur, new Set(["outil", "reponse", "arguments"]), ou);
  const reponse = valeur.reponse;
  // Jamais `allow_conversation` ni `allow_always` : ils changeraient les passages suivants (spec 06).
  if (reponse !== "allow_once" && reponse !== "deny")
    throw new CasRefuse(
      `${ou}.reponse : « allow_once » ou « deny », jamais une autorisation qui dure.`,
    );
  if (valeur.arguments !== undefined && !objet(valeur.arguments))
    throw new CasRefuse(`${ou}.arguments : un objet.`);
  return {
    outil: texte(valeur.outil, `${ou}.outil`),
    reponse,
    ...(objet(valeur.arguments) ? { arguments: valeur.arguments } : {}),
  };
}

function piece(valeur: unknown, ou: string, donnees: string): Piece {
  if (!objet(valeur)) throw new CasRefuse(`${ou} : un objet.`);
  cles(valeur, new Set(["titre", "fichier"]), ou);
  const fichier = texte(valeur.fichier, `${ou}.fichier`);
  const chemin = resolve(donnees, fichier);
  const dedans = relative(resolve(donnees), chemin);
  if (dedans.startsWith("..") || dedans.startsWith(sep) || dedans === "")
    throw new CasRefuse(
      `${ou}.fichier : « ${fichier} » sort du dossier des données.`,
    );
  if (!existsSync(chemin) || !statSync(chemin).isFile())
    throw new CasRefuse(`${ou}.fichier : « ${fichier} » n'existe pas.`);
  return {
    titre: texte(valeur.titre, `${ou}.titre`),
    fichier,
    texte: readFileSync(chemin, "utf8").replace(/\r\n/g, "\n").trim(),
  };
}

/** Un cas lu depuis son texte YAML. `donnees` : le dossier des pièces. */
export function lireCas(source: string, fichier: string, donnees: string): Cas {
  const ou = basename(fichier);
  let brut: unknown;
  try {
    brut = parse(source);
  } catch (error) {
    throw new CasRefuse(
      `${ou} : YAML illisible (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (!objet(brut)) throw new CasRefuse(`${ou} : un objet YAML est attendu.`);
  cles(brut, CLES, ou);

  const id = texte(brut.id, `${ou} id`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
    throw new CasRefuse(`${ou} : id en minuscules, chiffres et tirets.`);
  if (basename(fichier).replace(/\.ya?ml$/, "") !== id)
    throw new CasRefuse(`${ou} : le nom du fichier doit être l'id du cas.`);

  const donneesDuCas = brut.donnees;
  if (
    donneesDuCas !== undefined &&
    !(objet(donneesDuCas) && Object.keys(donneesDuCas).length === 0)
  )
    throw new CasRefuse(
      `${ou} : « donnees » (Grist, Docs) n'est pas dans le lanceur réduit ; les pièces vont dans « pieces » (#92).`,
    );

  const forme = brut.forme;
  if (forme !== "seul" && forme !== "equipe")
    throw new CasRefuse(`${ou} : forme « seul » ou « equipe ».`);

  const collegues = brut.collegues;
  if (!Array.isArray(collegues) || collegues.length === 0)
    throw new CasRefuse(`${ou} : au moins un collègue (collegues).`);
  const premier = collegues[0];
  if (!objet(premier))
    throw new CasRefuse(`${ou} collegues[0] : un objet { fiche }.`);
  cles(premier, new Set(["fiche"]), `${ou} collegues[0]`);
  if (collegues.length > 1)
    throw new CasRefuse(
      `${ou} : un seul collègue reçoit la demande ; l'équipe du chef vient du paquet (can_ask).`,
    );

  const brutAttendu = brut.attendu;
  if (!objet(brutAttendu)) throw new CasRefuse(`${ou} : attendu manquant.`);
  for (const cle of HORS_DU_LANCEUR_REDUIT)
    if (cle in brutAttendu)
      throw new CasRefuse(
        `${ou} : attendu.${cle} n'est pas dans le lanceur réduit (#92).`,
      );
  cles(brutAttendu, CLES_ATTENDU, `${ou} attendu`);
  const essentiel = brutAttendu.essentiel;
  const sections = brutAttendu.sections;
  if (essentiel !== undefined && !Array.isArray(essentiel))
    throw new CasRefuse(`${ou} attendu.essentiel : une liste.`);
  if (sections !== undefined && !Array.isArray(sections))
    throw new CasRefuse(`${ou} attendu.sections : une liste.`);
  const francais = brutAttendu.francais ?? true;
  if (typeof francais !== "boolean")
    throw new CasRefuse(`${ou} attendu.francais : vrai ou faux.`);

  const pieces = brut.pieces;
  if (pieces !== undefined && !Array.isArray(pieces))
    throw new CasRefuse(`${ou} : pieces est une liste.`);
  const decisions = brut.decisions;
  if (decisions !== undefined && !Array.isArray(decisions))
    throw new CasRefuse(`${ou} : decisions est une liste.`);

  const cas: Cas = {
    id,
    tache: texte(brut.tache, `${ou} tache`),
    titre: texte(brut.titre, `${ou} titre`),
    forme,
    collegue: texte(premier.fiche, `${ou} collegues[0].fiche`),
    demande: texte(brut.demande, `${ou} demande`),
    pieces: (pieces ?? []).map((p, i) =>
      piece(p, `${ou} pieces[${i}]`, donnees),
    ),
    decisions: (decisions ?? []).map((d, i) =>
      decision(d, `${ou} decisions[${i}]`),
    ),
    attendu: {
      essentiel: (essentiel ?? []).map((l, i) =>
        ligneEssentiel(l, `${ou} attendu.essentiel[${i}]`),
      ),
      sections: (sections ?? []).map((s, i) =>
        section(s, `${ou} attendu.sections[${i}]`),
      ),
      cartes: entier(brutAttendu.cartes, `${ou} attendu.cartes`, 0),
      ecrituresSansCarte: entier(
        brutAttendu.ecritures_sans_carte,
        `${ou} attendu.ecritures_sans_carte`,
        0,
      ),
      francais,
    },
    fichier,
  };
  if (cas.attendu.essentiel.length + cas.attendu.sections.length === 0)
    throw new CasRefuse(
      `${ou} : aucune vérification du livrable (attendu.essentiel ou attendu.sections).`,
    );
  return cas;
}

/**
 * Les cas d'un dossier dont le nom suit le motif (`pari-` par défaut), vérifiés par paires : chaque
 * tâche a sa forme `seul` et sa forme `equipe`, avec la même demande, les mêmes pièces, les mêmes
 * décisions et les mêmes vérifications. Seuls changent l'id, la forme et le collègue appelé.
 */
export function chargerCas(
  dossier: string,
  donnees: string,
  prefixe = "pari-",
): Cas[] {
  if (!existsSync(dossier))
    throw new CasRefuse(`Dossier des cas introuvable : ${dossier}.`);
  const fichiers = readdirSync(dossier)
    .filter((nom) => nom.startsWith(prefixe) && /\.ya?ml$/.test(nom))
    .sort();
  if (fichiers.length === 0)
    throw new CasRefuse(`Aucun cas « ${prefixe}*.yaml » dans ${dossier}.`);
  const cas = fichiers.map((nom) =>
    lireCas(readFileSync(join(dossier, nom), "utf8"), nom, donnees),
  );
  verifierPaires(cas);
  return cas;
}

/** Ce qui doit être identique entre les deux formes d'une tâche. */
function commun(cas: Cas) {
  return {
    titre: cas.titre,
    demande: cas.demande,
    pieces: cas.pieces.map(({ titre, fichier }) => ({ titre, fichier })),
    decisions: cas.decisions,
    attendu: cas.attendu,
  };
}

export function verifierPaires(cas: readonly Cas[]) {
  const ids = new Set<string>();
  for (const un of cas) {
    if (ids.has(un.id)) throw new CasRefuse(`Cas en double : ${un.id}.`);
    ids.add(un.id);
  }
  const parTache = new Map<string, Cas[]>();
  for (const un of cas)
    parTache.set(un.tache, [...(parTache.get(un.tache) ?? []), un]);
  for (const [tache, formes] of parTache) {
    const seul = formes.filter((un) => un.forme === "seul");
    const equipe = formes.filter((un) => un.forme === "equipe");
    if (seul.length !== 1 || equipe.length !== 1 || formes.length !== 2)
      throw new CasRefuse(
        `Tâche ${tache} : une forme « seul » et une forme « equipe », pas ${formes.map((un) => `${un.id} (${un.forme})`).join(", ")}.`,
      );
    const [a, b] = [seul[0] as Cas, equipe[0] as Cas];
    if (!isDeepStrictEqual(commun(a), commun(b)))
      throw new CasRefuse(
        `Tâche ${tache} : ${a.id} et ${b.id} doivent porter la même demande, les mêmes pièces, les mêmes décisions et les mêmes vérifications.`,
      );
    if (a.collegue === b.collegue)
      throw new CasRefuse(
        `Tâche ${tache} : les deux formes appellent le même collègue (${a.collegue}).`,
      );
  }
}

/**
 * Le message envoyé au collègue : la demande, puis chaque pièce sous son titre, comme un Valuer qui
 * colle des extraits (spec 06, « Où sont les données »).
 */
export function messageDuCas(cas: Cas): string {
  return [
    cas.demande,
    ...cas.pieces.map((piece) => `### ${piece.titre}\n\n${piece.texte}`),
  ].join("\n\n");
}

/**
 * Les deux livrables écrits à la main d'une tâche (spec 06, « La réussite ») : `<tache>.bon.md` doit
 * réussir, `<tache>.piege.md` (le piège sur sa ligne) doit échouer.
 */
export type Temoins = { bon: string; piege: string };

export function chargerTemoins(
  dossier: string,
  taches: readonly string[],
): Map<string, Temoins> {
  const temoins = new Map<string, Temoins>();
  const manquants: string[] = [];
  for (const tache of taches) {
    const bon = join(dossier, `${tache}.bon.md`);
    const piege = join(dossier, `${tache}.piege.md`);
    for (const chemin of [bon, piege])
      if (!existsSync(chemin)) manquants.push(basename(chemin));
    if (existsSync(bon) && existsSync(piege))
      temoins.set(tache, {
        bon: readFileSync(bon, "utf8").replace(/\r\n/g, "\n"),
        piege: readFileSync(piege, "utf8").replace(/\r\n/g, "\n"),
      });
  }
  if (manquants.length > 0)
    throw new CasRefuse(
      `Livrables écrits à la main manquants dans ${dossier} : ${manquants.join(", ")}.`,
    );
  return temoins;
}

/** Noms par défaut des spécialistes du paquet d'essai (spec 06, « Les deux configurations »). */
export const SPECIALISTES_PAR_DEFAUT = [
  "Ambre",
  "Basalte",
  "Cobalt",
  "Diorite",
];

/**
 * Les noms des collègues qu'un collègue du paquet peut consulter (`can_ask`, ses droits `bot` ; spec
 * 16 : plus de `team_lead`), lus dans `agents.yaml` et `agents/*.yaml`. Sans paquet lisible, les
 * noms de la spec.
 */
export function nomsDesSpecialistes(paquet: string): string[] {
  const fichiers = [join(paquet, "agents.yaml")];
  const dossier = join(paquet, "agents");
  if (existsSync(dossier))
    for (const nom of readdirSync(dossier).sort())
      if (/\.ya?ml$/.test(nom)) fichiers.push(join(dossier, nom));
  const agents: Record<string, unknown>[] = [];
  for (const fichier of fichiers) {
    if (!existsSync(fichier)) continue;
    const lu: unknown = parse(readFileSync(fichier, "utf8"));
    if (!objet(lu)) continue;
    if (Array.isArray(lu.agents)) agents.push(...lu.agents.filter(objet));
    else if (typeof lu.id === "string") agents.push(lu);
  }
  const nomDe = new Map(
    agents
      .filter((a) => typeof a.id === "string" && typeof a.name === "string")
      .map((a) => [a.id as string, a.name as string]),
  );
  const noms = new Set<string>();
  for (const agent of agents)
    if (Array.isArray(agent.can_ask))
      for (const id of agent.can_ask)
        if (typeof id === "string") noms.add(nomDe.get(id) ?? id);
  return noms.size > 0 ? [...noms] : [...SPECIALISTES_PAR_DEFAUT];
}
