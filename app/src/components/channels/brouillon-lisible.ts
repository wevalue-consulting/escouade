// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1906 : le brouillon d'un collègue IA, lu à côté de la transcription sans ses signes Markdown.
 *
 * Ce n'est pas un rendu du Markdown (#1306) : aucun lien, aucune image, aucun HTML n'en sort. Le
 * texte est seulement découpé, et l'écran en montre des morceaux en nœuds de texte. Une adresse ou
 * une balise écrite par le modèle reste donc lisible telle quelle.
 *
 * Tout est en positions dans le texte d'origine : le repère choisi et les citations y sont trouvés,
 * et le restent quoi que l'écran cache.
 */

/** Un morceau du texte d'origine, `fin` exclue. */
export type Plage = { debut: number; fin: number };

export type Bloc =
  | (Plage & {
      genre: "ligne";
      titre?: true;
      /** Ce qui remplace le signe retiré en tête de ligne : le retrait et la puce d'une liste. */
      tete?: string;
      /** Une ligne d'un bloc de code : montrée sans rien en retirer. */
      brut?: true;
    })
  | (Plage & { genre: "tableau"; lignes: Plage[][] });

const SEPARATION = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** Les cellules d'une ligne de tableau, sans leurs espaces de bord. */
function cellules(texte: string, { debut, fin }: Plage): Plage[] {
  const barres: number[] = [];
  for (let i = debut; i < fin; i++) {
    if (texte[i] === "\\") i++;
    else if (texte[i] === "|") barres.push(i);
  }
  const bords = [debut - 1, ...barres, fin];
  const trouvees = bords.slice(1).map((bord, rang) => {
    let a = (bords[rang] ?? debut) + 1;
    let b = bord;
    while (a < b && /\s/.test(texte[a] ?? "")) a++;
    while (b > a && /\s/.test(texte[b - 1] ?? "")) b--;
    return { debut: a, fin: b };
  });
  // Les barres du bord n'ouvrent pas de cellule.
  const vide = (plage?: Plage) => !!plage && plage.debut === plage.fin;
  if (vide(trouvees[0])) trouvees.shift();
  if (vide(trouvees.at(-1)) && texte.slice(debut, fin).trimEnd().endsWith("|"))
    trouvees.pop();
  return trouvees;
}

/** Le brouillon, ligne par ligne, ses tableaux regroupés. */
export function blocsDuBrouillon(texte: string): Bloc[] {
  const lignes: Plage[] = [];
  let debut = 0;
  for (const ligne of texte.split("\n")) {
    lignes.push({ debut, fin: debut + ligne.length });
    debut += ligne.length + 1;
  }
  const lu = ({ debut, fin }: Plage) => texte.slice(debut, fin);
  const blocs: Bloc[] = [];
  let code = false;
  for (let i = 0; i < lignes.length; i++) {
    const plage = lignes[i] as Plage;
    const ligne = lu(plage);
    const cloture = /^\s*(?:```|~~~)/.test(ligne);
    if (code || cloture) {
      blocs.push({ genre: "ligne", ...plage, brut: true });
      if (cloture) code = !code;
      continue;
    }
    const suivante = lignes[i + 1];
    if (
      ligne.includes("|") &&
      suivante &&
      lu(suivante).includes("|") &&
      SEPARATION.test(lu(suivante))
    ) {
      const rangees = [cellules(texte, plage)];
      let j = i + 2;
      while (j < lignes.length && lu(lignes[j] as Plage).includes("|"))
        rangees.push(cellules(texte, lignes[j++] as Plage));
      blocs.push({
        genre: "tableau",
        debut: plage.debut,
        fin: (lignes[j - 1] as Plage).fin,
        lignes: rangees,
      });
      i = j - 1;
      continue;
    }
    const titre = /^ {0,3}#{1,6}\s+/.exec(ligne);
    const puce = /^(\s*)[-*+]\s+/.exec(ligne);
    const citee = /^\s*(?:>\s?)+/.exec(ligne);
    const filet = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(
      ligne,
    );
    const retire = filet
      ? ligne.length
      : ((titre ?? puce ?? citee)?.[0].length ?? 0);
    blocs.push({
      genre: "ligne",
      debut: plage.debut + retire,
      fin: plage.fin,
      ...(titre && !filet ? { titre: true as const } : {}),
      ...(puce && !titre && !filet ? { tete: `${puce[1]}• ` } : {}),
    });
  }
  return blocs;
}

/** Les positions à ne pas montrer dans une ligne ou une cellule : accents graves, étoiles, barres d'échappement. */
export function signesCaches(texte: string, { debut, fin }: Plage) {
  const caches = new Set<number>();
  const cacher = (a: number, longueur: number) => {
    for (let i = 0; i < longueur; i++) caches.add(debut + a + i);
  };
  // Ce qui est déjà lu est remplacé par un caractère neutre, de même longueur.
  let reste = texte.slice(debut, fin);
  const neutre = (mots: string) => "\u0000".repeat(mots.length);
  reste = reste.replace(
    /(`+)([^`]+)\1/g,
    (tout, bord: string, _, a: number) => {
      cacher(a, bord.length);
      cacher(a + tout.length - bord.length, bord.length);
      return neutre(tout);
    },
  );
  reste = reste.replace(/\\[\\`*_{}[\]()#+\-.!|<>]/g, (tout, a: number) => {
    cacher(a, 1);
    return neutre(tout);
  });
  for (const etoiles of ["***", "**", "*"]) {
    const signe = etoiles.replaceAll("*", "\\*");
    const n = etoiles.length;
    // Une étoile collée à un mot des deux côtés (« 2*3*4 ») n'est pas une mise en forme.
    const forme = new RegExp(
      `(?<![\\p{L}\\p{N}*])${signe}(?=[^\\s*])(.*?[^\\s*])${signe}(?![\\p{L}\\p{N}*])`,
      "gu",
    );
    reste = reste.replace(forme, (tout, dedans: string, a: number) => {
      cacher(a, n);
      cacher(a + tout.length - n, n);
      return `${neutre(etoiles)}${dedans}${neutre(etoiles)}`;
    });
  }
  return caches;
}

/** Le texte d'un morceau, sans les signes cachés. */
export function texteVisible(
  texte: string,
  { debut, fin }: Plage,
  caches: ReadonlySet<number>,
): string {
  if (caches.size === 0) return texte.slice(debut, fin);
  let vu = "";
  for (let i = debut; i < fin; i++) if (!caches.has(i)) vu += texte[i];
  return vu;
}
