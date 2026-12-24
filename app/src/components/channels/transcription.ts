// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { SRT_MIME, VTT_MIME } from "@openbot/shared/attachments";
import { decoderTexte } from "@openbot/shared/codage-texte";
import {
  blocsMarkdown,
  EXPORT_TRANSCRIPTS_HEADER,
  passagesTranscripts,
  TYPES_EXPORT_TRANSCRIPTS,
} from "@openbot/shared/export-transcripts";
import {
  attachmentUrl,
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
  mediaTypeOf,
} from "@/lib/channels/attachments";
import { isSessionRefusal, sessionCheckOnRefusal } from "@/lib/client";

/**
 * #1504. Un export Markdown de Transcripts est servi en `text/markdown` ou en
 * `text/plain` : ce type ne prouve rien seul. Son texte doit encore suivre la
 * règle de `shared/export-transcripts.ts` ({@link estExportServi}).
 */
type TypeExport = "text/markdown" | "text/plain";

export type Source = {
  id: string;
  type: typeof VTT_MIME | typeof SRT_MIME | TypeExport;
  taille?: number;
};

export function typeExport(type: string): type is TypeExport {
  return TYPES_EXPORT_TRANSCRIPTS.has(type);
}

// #1301. Une référence hors page ne prouve ni le format ni le droit
// de lecture. Ne jamais utiliser directement l'URL fournie par le fil.
export function referenceLocale(id: string, url: string) {
  return (
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) &&
    url === attachmentUrl(id)
  );
}

// La tuile reçoit l'URL et le nom du message. Seule la route de la pièce
// jointe atteste du format (HEAD), puis donne accès au texte (GET). #1504 :
// un texte n'est qu'un candidat, que sa lecture confirme ou écarte.
export function sourceDeTranscription(
  id: string,
  url: string,
  entetes: Headers,
): Source | undefined {
  if (!referenceLocale(id, url)) return;
  const type = mediaTypeOf(entetes.get("Content-Type") ?? "");
  if (type !== VTT_MIME && type !== SRT_MIME && !typeExport(type)) return;
  const taille = entetes.has("Content-Encoding")
    ? null
    : entetes.get("Content-Length");
  return { id, type, ...(taille !== null ? { taille: Number(taille) } : {}) };
}

async function demanderPiece(
  id: string,
  method: "HEAD" | "GET",
  signal: AbortSignal,
) {
  const url = attachmentUrl(id);
  if (!referenceLocale(id, url)) return;
  const verifierSession = sessionCheckOnRefusal();
  const reponse = await fetch(url, {
    method,
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if (verifierSession && !reponse.ok && (await isSessionRefusal(reponse)))
    verifierSession();
  if (!signal.aborted && !reponse.redirected) return reponse;
}

// Uniquement à l'ouverture du lecteur, pour la pièce choisie hors page.
export async function verifierTranscription(id: string, signal: AbortSignal) {
  const reponse = await demanderPiece(id, "HEAD", signal);
  if (reponse?.status !== 200 || reponse.headers.has("Content-Range")) return;
  const source = sourceDeTranscription(id, attachmentUrl(id), reponse.headers);
  if (
    source?.taille !== undefined &&
    (!Number.isSafeInteger(source.taille) ||
      source.taille <= 0 ||
      source.taille > MAX_FILE_BYTES)
  )
    return;
  return source;
}

export async function lireTranscription(source: Source, signal: AbortSignal) {
  const reponse = await demanderPiece(source.id, "GET", signal);
  if (!reponse) return { erreur: "indisponible" } as const;
  const piece = sourceDeTranscription(
    source.id,
    attachmentUrl(source.id),
    reponse.headers,
  );
  if (reponse.status === 206 || reponse.headers.has("Content-Range"))
    return { erreur: "partielle" } as const;
  if (reponse.status !== 200 || !reponse.body || piece?.type !== source.type)
    return { erreur: "indisponible" } as const;

  // Content-Length du GET peut être la longueur compressée. La comparer
  // uniquement sans encodage. Le HEAD du serveur donne la taille stockée.
  const taille =
    source.taille ??
    (reponse.headers.has("Content-Encoding") ? undefined : piece.taille);
  const lecteur = reponse.body.getReader();
  const morceaux: Uint8Array[] = [];
  let longueur = 0;
  try {
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      longueur += value.byteLength;
      if (longueur > MAX_FILE_BYTES) return { erreur: "partielle" } as const;
      morceaux.push(value);
    }
  } finally {
    await lecteur.cancel().catch(() => undefined);
  }
  if (taille !== undefined && taille !== longueur)
    return { erreur: "partielle" } as const;
  // #1618. Le codage se décide sur le fichier entier, comme au serveur : un export passé par Word
  // arrive en Windows-1252, que le tour lit et que la relecture doit lire aussi.
  const octets = new Uint8Array(longueur);
  let position = 0;
  for (const morceau of morceaux) {
    octets.set(morceau, position);
    position += morceau.byteLength;
  }
  return { texte: decoderTexte(octets) } as const;
}

/**
 * #1514. La réponse de la route d'une pièce `text/markdown` ou `text/plain`
 * dit-elle un export Markdown de Transcripts ? Le serveur pose
 * {@link EXPORT_TRANSCRIPTS_HEADER} par la règle de
 * `shared/export-transcripts.ts`, sur le `HEAD` comme sur le `GET`.
 */
export function reponseDitExport(source: Source, entetes: Headers) {
  return (
    typeExport(source.type) && entetes.get(EXPORT_TRANSCRIPTS_HEADER) === "1"
  );
}

/**
 * #1504, #1514. Le texte servi d'une pièce `text/markdown` ou `text/plain`
 * est-il un export Markdown de Transcripts ? Un `HEAD`, avec les droits du
 * moment : le serveur répond par un en-tête, sans que le texte soit téléchargé.
 * La relecture, elle, relit le texte entier et repasse la règle.
 */
export async function estExportServi(source: Source, signal: AbortSignal) {
  if (!typeExport(source.type)) return false;
  const reponse = await demanderPiece(source.id, "HEAD", signal);
  if (reponse?.status !== 200) return false;
  const piece = sourceDeTranscription(
    source.id,
    attachmentUrl(source.id),
    reponse.headers,
  );
  return (
    piece?.type === source.type && reponseDitExport(piece, reponse.headers)
  );
}

type Parole = { voix?: string; texte: string };

export type Passage = {
  numero: number;
  debut: string;
  /** Absente pour un export de Transcripts, qui ne donne que le début de chaque intervention. */
  fin?: string;
  paroles: Parole[];
  original?: string;
  /** #2084. Le numéro du dernier passage, quand celui-ci en réunit plusieurs qui se suivent. */
  jusqua?: number;
};

// N'interpréter ni HTML ni Markdown. Les comparaisons littérales, les
// caractères inconnus et les balises étrangères restent du texte. Décoder
// les entités une seule fois après le balisage pour conserver « &lt;i&gt; ».
function caracteres(texte: string) {
  return texte.replace(/&(?:amp|lt|gt|nbsp|quot);/g, (entite) => {
    switch (entite) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return '"';
      default:
        return "\u00a0";
    }
  });
}

function parolesDuPassage(texte: string, type: Source["type"]) {
  const vtt = type === VTT_MIME;
  // En SRT, la mise en forme peut entourer l'étiquette elle-même ou
  // s'arrêter juste avant les deux-points. Ne retirer que les marques
  // reconnues, une seule fois et avant tout décodage des caractères.
  // En VTT, la voix est une balise et doit se lire sur le texte brut.
  const source =
    vtt || !texte.includes("<")
      ? texte
      : texte.replace(
          /<(?:\/?[bius]|\/font|font[ \t]+(?:color|face|size)=[^<>\r\n]+)>/gi,
          "",
        );
  const paroles: Parole[] = [];
  let debut = 0;
  let voix: string | undefined;
  function conserver(fin: number) {
    const brut = source.slice(debut, fin);
    const extrait = (
      vtt && brut.includes("<")
        ? brut.replace(
            /<(?:\/(?:[biuc]|lang)|[biuc](?:\.[^.<>\s]+)*|lang[ \t]+[\w-]+|(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})>/g,
            "",
          )
        : brut
    ).trim();
    if (extrait) paroles.push({ voix, texte: caracteres(extrait) });
  }
  // En SRT, repérer les étiquettes après un éventuel tiret de dialogue.
  // Les deux espaces insécables occupent chacun une unité UTF-16. Les
  // positions restent donc celles du texte à conserver, sans le modifier.
  const reperes = vtt ? source : source.replace(/[\u00a0\u202f]/g, " ");
  // Seul le préfixe explicite « Participant N: » nomme une voix. En cas
  // de doute, garder la ligne entière sans prolonger la voix précédente.
  const etiquettes = vtt
    ? /<\/v>|<v(?:\.[^.<>\s]+)*(?:[ \t]([^<>\r\n]*))?>/g
    : /^(?:[ \t]*(?:[-–—][ \t]*)?(Participant[ \t]+\d+)[ \t]*:[ \t]*|(?=[ \t]*(?:[-–—][ \t]*)?(?:(?:<|&lt;)[^\r\n]*)?\bParticipant(?:[ \t]+|&nbsp;)\d+\b))/gim;
  for (const match of reperes.matchAll(etiquettes)) {
    conserver(match.index);
    voix = match[1]?.trim() ? caracteres(match[1].trim()) : undefined;
    debut = match.index + match[0].length;
  }
  conserver(source.length);
  return paroles;
}

const ligneDeTemps =
  /^((?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3})[ \t]+-->[ \t]+((?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3})(?:[ \t]|$)/;

export function repere(valeur: string) {
  const lu = /^(?:(\d{1,6}):)?([0-5]?\d):([0-5]\d)(?:[.,](\d{2,3}))?$/.exec(
    valeur.trim(),
  );
  if (!lu) return;
  const secondes =
    Number(lu[1] ?? 0) * 3600 + Number(lu[2]) * 60 + Number(lu[3]);
  return { secondes, millisecondes: lu[4]?.padEnd(3, "0") };
}

// Consommer chaque plage en entier pour ne pas proposer la fin comme début.
// Une citation isolée ou séparée de la plage par un nom reste sans attribution.
const horaire =
  /(?<![\d:])(?:\d{1,6}:)?\d{1,2}:\d{2}(?:[.,]\d{2,3})?(?![\d:]|[.,]\d)/u
    .source;
const intervalle = /[\p{Zs}\t]*(?:-->|[-–—à])[\p{Zs}\t]*/u.source;
const finFacultative = `(?:${intervalle}${horaire})?`;
const citationAvant = /(«[^«»\r\n]+»|"[^"\r\n]+")\*{0,2}[\p{Zs}\t]*/u.source;
const avantFermeture = String.raw`${horaire}${finFacultative}\)`;
const plage = `${horaire}${intervalle}${horaire}`;
const memeLigne = String.raw`\((?=${avantFermeture})|(?:[-–—→][\p{Zs}\t]*)?(?=${plage})`;
// #1311. Sur la ligne suivante, le repère doit être seul. S'il ouvre une
// nouvelle intervention, ne pas lui attribuer les mots de la précédente.
const finDeLigne = /[\p{Zs}\t*.,;:!?…]*(?:\r?\n|$)/u.source;
const ligneSuivante = String.raw`\r?\n[\p{Zs}\t]*\*{0,2}(?:\((?=${avantFermeture}${finDeLigne})|→[\p{Zs}\t]*(?=${plage}${finDeLigne}))`;
const reperesDuTexte = new RegExp(
  String.raw`https?:\/\/[^\s)]+|(?:${citationAvant}(?:${memeLigne}|${ligneSuivante}))?(${horaire})${finFacultative}`,
  "dgiu",
);

export type CitationDuBrouillon = {
  debut: string;
  citation?: string;
  position: number;
};

export function citationsDuBrouillon(texte: string): CitationDuBrouillon[] {
  const resultats: CitationDuBrouillon[] = [];
  const vus = new Set<string>();
  for (const occurrence of texte.matchAll(reperesDuTexte)) {
    const [, extrait, debut] = occurrence;
    if (!debut || !repere(debut)) continue;
    const citation = extrait?.slice(1, -1).trim();
    const cle = `${debut}|${citation ?? ""}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    // #1306. Retenir la position du début de plage (deuxième groupe)
    // ou du repère isolé. Le même horaire peut figurer dans un lien,
    // à la fin d'une plage ou dans une autre citation.
    const position = occurrence.indices?.[2]?.[0] ?? occurrence.index;
    resultats.push({ debut, position, ...(citation ? { citation } : {}) });
  }
  return resultats;
}

// #1627. Sans la casse, comme le lecteur de Docs : le collègue IA met souvent
// une majuscule au début de l'extrait qu'il cite, au milieu d'une phrase.
// Les accents, eux, restent : « a » et « à » ne disent pas la même chose.
export function mots(texte: string) {
  return texte
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Les mots d'un texte déjà passé par {@link mots}. Un trait d'union entre deux
 * mots les sépare comme une espace, même suivi d'un retour à la ligne. Le signe
 * de « -10 % » et le tiret qui ouvre une réplique restent.
 */
function decouper(texte: string) {
  return texte
    .replace(/([\p{L}\p{N}])[-\u2010\u2011] ?(?=[\p{L}\p{N}])/gu, "$1 ")
    .split(" ");
}

/**
 * Dit si un texte contient l'extrait cherché, déjà passé par {@link mots}. Une
 * citation du brouillon se compare telle quelle : la retrouver, c'est la vérifier.
 *
 * #1836. Des mots tapés par la personne trouvent davantage, pour qu'une recherche
 * vide ne la rassure pas à tort : « compte rendu » trouve « compte-rendu » et
 * l'inverse, et chaque mot peut porter un pluriel en « s » ou en « x » dans le texte.
 * Le pluriel tapé, lui, ne s'enlève pas : « mois » trouverait « moi ».
 *
 * Comparer mot à mot, sans tirer d'expression régulière de la saisie : au-delà de
 * quelques milliers de mots collés, le navigateur refuserait de la construire.
 */
export function chercheur(extrait: string, tape: boolean) {
  const cherches = decouper(extrait);
  const dernier = cherches.length - 1;
  // Le premier mot tapé vaut un mot entier du texte, même après une apostrophe : « a validé » ne
  // trouve pas « n'a pas validé », ni « le même », « elle-même ». Le dernier peut en commencer un.
  const convient = (lu: string, i: number) => {
    const mot = cherches[i];
    if (i === dernier) return lu.startsWith(mot);
    const formes = [lu, lu.replace(/[sx]$/, "")];
    if (i) return formes.includes(mot);
    return formes.some(
      (forme) =>
        forme.endsWith(mot) &&
        !/[\p{L}\p{N}]$/u.test(forme.slice(0, -mot.length)),
    );
  };
  return (texte: string) => {
    const lu = mots(texte);
    if (lu.includes(extrait)) return true;
    if (!tape) return false;
    const lus = decouper(lu);
    return lus.some(
      (_, debut) =>
        debut + dernier < lus.length &&
        cherches.every((_, i) => convient(lus[debut + i], i)),
    );
  };
}

// Lire chaque passage séparément. Ne jamais reporter une étiquette depuis
// la prise de parole précédente ni confondre un commentaire VTT avec une voix.
export function passagesDuFichier(texte: string, type: Source["type"]) {
  if (typeExport(type)) return passagesDeLExport(texte);
  const passages: Passage[] = [];
  let incomplet = type === VTT_MIME && !/^WEBVTT(?:[ \t]|[\r\n])/.test(texte);
  let courant: { debut: string; fin: string; lignes: string[] } | undefined;
  let ignorer = false;
  let identifiantSeul = false;
  function terminer() {
    if (!courant) return;
    const { debut, fin, lignes } = courant;
    const contenu = lignes.join("\n");
    if (!contenu.trim()) {
      incomplet = true;
      courant = undefined;
      return;
    }
    const paroles = parolesDuPassage(contenu, type);
    if (!paroles.length) incomplet = true;
    passages.push({
      numero: passages.length + 1,
      debut,
      fin,
      paroles,
      ...(paroles.length === 1 &&
      paroles[0].texte === contenu &&
      !paroles[0].voix
        ? {}
        : { original: contenu }),
    });
    courant = undefined;
  }
  for (const [, ligne] of texte.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const valeur = ligne.trim();
    if (!valeur) {
      if (identifiantSeul) incomplet = true;
      identifiantSeul = false;
      terminer();
      ignorer = false;
      continue;
    }
    if (ignorer) continue;
    if (
      !courant &&
      type === VTT_MIME &&
      /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(valeur)
    ) {
      ignorer = true;
      continue;
    }
    const temps = ligneDeTemps.exec(valeur);
    if (temps) {
      identifiantSeul = false;
      const debut = repere(temps[1]);
      const fin = repere(temps[2]);
      if (
        !debut ||
        !fin ||
        fin.secondes < debut.secondes ||
        (debut.secondes === fin.secondes &&
          Number(fin.millisecondes) <= Number(debut.millisecondes))
      )
        incomplet = true;
      if (courant) {
        // Si un séparateur manque, le numéro du prochain SRT ne
        // constitue pas une parole à la fin du précédent.
        if (
          type === SRT_MIME &&
          /^\d+$/.test(courant.lignes.at(-1)?.trim() ?? "")
        )
          courant.lignes.pop();
        incomplet = true;
        terminer();
      }
      courant = { debut: temps[1], fin: temps[2], lignes: [] };
    } else if (valeur.includes("-->")) {
      incomplet = true;
      terminer();
    } else if (courant) courant.lignes.push(ligne);
    else if (type !== VTT_MIME || !/^WEBVTT(?:[ \t]|$)/.test(valeur)) {
      if (identifiantSeul) incomplet = true;
      identifiantSeul = true;
    }
  }
  terminer();
  return {
    passages,
    incomplet:
      incomplet ||
      identifiantSeul ||
      !passages.length ||
      /\[(?:attachment truncated|transcription tronquée|fin manquante)/iu.test(
        texte,
      ),
    limiteModele: texte.length > MAX_EXTRACTED_CHARACTERS,
  };
}

/**
 * #1504. Les passages d'un export Markdown de Transcripts, numérotés dans
 * l'ordre du fichier : le repère et l'intervenant que l'export écrit à chaque
 * intervention. Un bloc qui n'est pas une intervention reste un passage, sans
 * repère ni voix. Un texte qui n'est pas un export ne donne aucun passage.
 */
function passagesDeLExport(texte: string) {
  const lus = passagesTranscripts(blocsMarkdown(texte)) ?? [];
  // Le titre `# {nom de l'enregistrement}` que l'export écrit en tête n'est
  // pas une intervention : il ne prend pas de numéro.
  const titre = lus[0] && !lus[0].time && /^#[ \t]/.test(lus[0].text) ? 1 : 0;
  const passages: Passage[] = lus
    .slice(titre)
    .map(({ speaker, time, text }, i) => ({
      numero: i + 1,
      debut: time ?? "",
      paroles: text
        ? [{ ...(speaker ? { voix: speaker } : {}), texte: text }]
        : [],
      ...(text ? {} : { original: speaker ?? "" }),
    }));
  return {
    passages,
    incomplet: !passages.length,
    limiteModele: texte.length > MAX_EXTRACTED_CHARACTERS,
  };
}

/**
 * #2084. Ce qui ouvre un tour de parole en tête d'une ligne : « Claire Vasseur: », la forme de Zoom et
 * de plusieurs outils qui n'ont pas de balise pour la voix, ou un tiret de dialogue. Pour un nom : une
 * majuscule, peu de mots, deux-points et une espace. Un point n'y est lu que dans « M. » ou « J. ».
 */
const ouvreUnTour =
  /^[\p{Zs}\t]*(?:((?:(?:Dr|Me|MM|Pr|\p{Lu})\.[\p{Zs}\t]*)*\p{Lu}[^:.!?\r\n]{0,59}?)[\p{Zs}\t]*:[\p{Zs}\t]+(?=\S)|([-–—])[\p{Zs}\t]+)/gmu;

type Tour = { nom?: string | symbol; texte: string; entier: string };

/**
 * Ce que disent, l'une après l'autre, les personnes d'une parole. `texte` est sans le nom, `entier`
 * avec lui : « Décision : le budget est rejeté » a la forme d'un nom, et doit pouvoir se citer.
 */
function tours(texte: string, nommees: boolean): Tour[] {
  // Des balises ou des étiquettes nomment déjà les voix : deux-points ne sont alors qu'un propos.
  const debuts = [...texte.matchAll(ouvreUnTour)].filter(
    ([, , tiret]) => tiret || !nommees,
  );
  const avant = texte.slice(0, debuts[0]?.index ?? texte.length);
  return [
    ...(avant.trim() || !debuts.length
      ? [{ texte: avant, entier: avant }]
      : []),
    ...debuts.map((debut, i) => {
      const entier = texte.slice(debut.index, debuts[i + 1]?.index);
      return {
        // Un tiret ne dit pas qui parle, seulement que ce n'est plus la même personne.
        nom: debut[1] ?? Symbol("tiret"),
        texte: entier.slice(debut[0].length),
        entier,
      };
    }),
  ];
}

/** Le plus de passages qu'une citation peut traverser. */
const PASSAGES_REUNIS = 200;

/**
 * #2084. Les mots cherchés à cheval sur des passages qui se suivent. Teams, Zoom et les sous-titres de
 * Transcripts coupent une phrase en plusieurs passages : cherchée passage par passage, une citation
 * exacte restait « introuvable ».
 *
 * JAMAIS D'UNE PERSONNE À UNE AUTRE. Deux passages ne se réunissent que si rien ne dit un changement de
 * voix : la même balise en VTT, le même nom en tête de ligne, ou aucun nom. En SRT, un passage sans étiquette
 * continue celui d'avant, puisque Transcripts n'écrit l'étiquette qu'au changement de voix. Un export
 * Markdown garde une intervention entière par passage : rien n'y est coupé.
 *
 * Du premier passage ne comptent que les derniers mots, du dernier que les premiers, un de moins que
 * les mots cherchés : ce qui tient dans un seul passage est déjà trouvé par ailleurs, et n'est pas
 * rendu une seconde fois avec son voisin. Un passage qui contient déjà les mots n'ouvre pas de suite :
 * il est rendu seul, et son contexte montre ce qui le suit.
 */
function passagesACheval(
  passages: Passage[],
  contient: (texte: string) => boolean,
  citation: string,
  tape: boolean,
  srt: boolean,
): Passage[] {
  const n = decouper(citation).length - 1;
  if (n < 1) return [];
  // Des mots tapés trouvent leur pluriel : le texte peut être un peu plus long qu'eux.
  const place = citation.length + (tape ? Math.min(n, 20) : 0);
  const resultats: Passage[] = [];
  // Une fois par passage : une longue citation relit chacun d'eux depuis tous les précédents.
  const nommees = passages.some(({ paroles }) =>
    paroles.some(({ voix }) => voix !== undefined),
  );
  const lectures = passages.map(({ paroles: [parole] }) =>
    parole
      ? tours(parole.texte, nommees).map(({ nom, texte }) => ({
          nom,
          lu: mots(texte),
        }))
      : [],
  );
  for (const [i, premier] of passages.entries()) {
    const debut = premier.paroles.at(-1);
    const dit = debut && tours(debut.texte, nommees).at(-1);
    if (!debut || !dit || premier.fin === undefined) continue;
    if (premier.paroles.some(({ texte }) => contient(texte))) continue;
    let nom = dit.nom;
    let dernier = { ...debut };
    const reunis = [dernier];
    const milieu: string[] = [];
    const queue = mots(dit.entier).split(" ").slice(-n).join(" ");
    let longueur = 0;
    for (const passage of passages.slice(i + 1, i + PASSAGES_REUNIS)) {
      const [parole] = passage.paroles;
      if (!parole || passage.fin === undefined) break;
      // Une étiquette SRT ouvre une voix. Une balise VTT la répète à chaque passage.
      if (parole.voix !== debut.voix && (parole.voix || !srt)) break;
      const [suite, ...autres] = lectures[passage.numero - 1] ?? [];
      // Un autre nom, ou un tiret, ouvre la réplique d'une autre personne.
      if (!suite || (suite.nom !== undefined && suite.nom !== nom)) break;
      nom = suite.nom ?? nom;
      const { lu } = suite;
      // La même voix se lit d'un trait. Un nom écrit dans le texte y reste, comme dans le fichier.
      if (suite.nom === undefined && dernier.voix === parole.voix)
        dernier.texte += ` ${parole.texte}`;
      else {
        dernier = { ...parole };
        reunis.push(dernier);
      }
      const tete = lu.split(" ").slice(0, n).join(" ");
      // Plus court que les mots cherchés, un texte ne peut pas les contenir.
      if (
        queue.length + longueur + tete.length + 2 >= citation.length &&
        contient([queue, ...milieu, tete].join(" "))
      ) {
        // Sans le premier passage, les mots y sont encore : la suite plus courte se trouve plus loin.
        if (!contient([...milieu, tete].join(" "))) {
          const suivis = passages.slice(i, passage.numero);
          resultats.push({
            numero: premier.numero,
            jusqua: passage.numero,
            debut: premier.debut,
            fin: passage.fin,
            paroles: reunis,
            ...(suivis.some(({ original }) => original !== undefined)
              ? {
                  original: suivis
                    .map((p) => p.original ?? p.paroles[0]?.texte ?? "")
                    .join("\n\n"),
                }
              : {}),
          });
        }
        break;
      }
      milieu.push(lu);
      longueur += lu.length + 1;
      // Une autre personne parle ensuite dans ce passage, ou les mots cherchés n'iraient pas si loin.
      if (autres.length || passage.paroles.length > 1 || longueur > place)
        break;
    }
  }
  return resultats;
}

export function rechercherPassages(
  passages: Passage[],
  extrait: string,
  debut: string,
  /** #1836. Des mots tapés par la personne, et non une citation du brouillon. */
  tape = false,
  /** #2084. En SRT, un passage sans étiquette continue la voix du précédent. */
  type?: Source["type"],
) {
  const citation = mots(extrait)
    .replace(/^(?:«(.+)»|“(.+)”|"(.+)")$/u, "$1$2$3")
    .trim();
  const heure = repere(debut);
  const memeDebut = (p: Passage) => {
    const position = repere(p.debut);
    return (
      heure &&
      heure.secondes === position?.secondes &&
      (heure.millisecondes === undefined ||
        heure.millisecondes === position.millisecondes)
    );
  };
  // Un repère erroné ne doit pas faire disparaître la citation réelle.
  // Deux personnes ne forment jamais une seule citation, même au même
  // repère. Une étiquette n'est pas non plus une parole. #2084 : une phrase
  // que l'export a coupée en passages, elle, se retrouve.
  const contient = chercheur(citation, tape);
  const trouves = citation
    ? [
        ...passages.filter((p) =>
          p.paroles.some(({ texte }) => contient(texte)),
        ),
        ...passagesACheval(
          passages,
          contient,
          citation,
          tape,
          type === SRT_MIME,
        ),
      ].sort((a, b) => a.numero - b.numero)
    : heure
      ? passages.filter(memeDebut)
      : passages;
  return {
    trouves,
    decale: Boolean(
      citation && heure && trouves.length && !trouves.some(memeDebut),
    ),
  };
}
