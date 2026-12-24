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
  /** La clôture qui a ouvert le bloc de code en cours : seule la même, au moins aussi longue, le ferme. */
  let code = "";
  for (let i = 0; i < lignes.length; i++) {
    const plage = lignes[i] as Plage;
    const ligne = lu(plage);
    // Trois accents graves suivis d'autres accents graves sont du code en ligne, pas une clôture.
    const ouvre = /^\s*(`{3,}(?=[^`]*$)|~{3,})/.exec(ligne)?.[1] ?? "";
    if (code || ouvre) {
      blocs.push({ genre: "ligne", ...plage, brut: true });
      if (!code) code = ouvre;
      else if (ouvre.startsWith(code) && ligne.trim() === ouvre) code = "";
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
    // Un titre peut être cité (`> ## Titre`), et fermé par les mêmes signes (`## Titre ##`).
    const titre = /^(?:\s*(?:>\s?)+)? {0,3}#{1,6}\s+/.exec(ligne);
    const ferme = titre ? (/\s+#+\s*$/.exec(ligne)?.[0].length ?? 0) : 0;
    const puce = /^((?:\s*(?:>\s?)+)?\s*)[-*+]\s+/.exec(ligne);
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
      fin: Math.max(plage.debut + retire, plage.fin - ferme),
      ...(titre && !filet ? { titre: true as const } : {}),
      ...(puce && !titre && !filet
        ? { tete: `${puce[1]?.replace(/>\s?/g, "")}• ` }
        : {}),
    });
  }
  return blocs;
}

/** Les positions à ne pas montrer dans une ligne ou une cellule : accents graves, étoiles, soulignés, tildes, barres d'échappement. */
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
  for (const signes of ["***", "**", "*", "___", "__", "_", "~~"]) {
    const signe = signes.replaceAll("*", "\\*");
    const n = signes.length;
    const c = signe.slice(0, signe.length / n);
    // Une étoile collée à un mot des deux côtés (« 2*3*4 ») n'est pas une mise en forme. Un souligné
    // ou un tilde ne l'est qu'au bord d'un mot : une adresse ou un nom de fichier en contient.
    const avant =
      c === "\\*" ? "(?<![\\p{L}\\p{N}*])" : "(?<![^\\s\\u0000(\\[«\"'’*_~])";
    // « __init__.py » est un nom de fichier.
    const apres =
      c === "\\*" ? "(?![\\p{L}\\p{N}*])" : "(?!\\.?[\\p{L}\\p{N}_~])";
    const forme = new RegExp(
      `${avant}${signe}(?=[^\\s${c}])(.*?[^\\s${c}])${signe}${apres}`,
      "gu",
    );
    reste = reste.replace(forme, (tout, dedans: string, a: number) => {
      cacher(a, n);
      cacher(a + tout.length - n, n);
      return `${neutre(signes)}${dedans}${neutre(signes)}`;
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

/**
 * La place d'un élément dans son cadre, en pixels de mise en page, défilement compris. Les rectangles
 * de l'écran sont réduits tant que la fenêtre s'ouvre (`scale-[0.98]`) : l'écart grandirait avec la
 * longueur du brouillon, et le repère s'ouvrirait hors du cadre.
 */
export function placeDansLeCadre(
  cible: Boite,
  cadre: Pick<
    HTMLElement,
    "offsetHeight" | "clientTop" | "clientLeft" | "scrollTop" | "scrollLeft"
  > & { getBoundingClientRect(): Boite },
): { haut: number; hauteur: number; gauche: number; largeur: number } {
  const bord = cadre.getBoundingClientRect();
  const echelle = bord.height / cadre.offsetHeight || 1;
  return {
    haut: (cible.top - bord.top) / echelle - cadre.clientTop + cadre.scrollTop,
    hauteur: cible.height / echelle,
    gauche:
      (cible.left - bord.left) / echelle - cadre.clientLeft + cadre.scrollLeft,
    largeur: cible.width / echelle,
  };
}
type Boite = Pick<DOMRect, "top" | "left" | "width" | "height">;
