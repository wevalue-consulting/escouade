// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { entreGuillemets, surUneLigne } from "../documents/pdf-text";

/*
 * CE QU'UN TIERS ÉCRIT DANS UN CHAMP COURT, ET CE QUE LE MARKDOWN EN FERAIT (#328, #346).
 *
 * Le résultat d'un outil s'affiche par un rendu Markdown (streamdown : `mdast-util-from-markdown`,
 * CommonMark, plus GFM et le HTML brut), et le modèle le lit tel quel, puis peut le recopier dans sa
 * réponse. Un champ court qu'un tiers choisit (un sujet, un nom, un lieu, un aperçu, un titre, un nom
 * de fichier) ne doit rien écrire d'autre que du texte :
 *  - ni un lien (`[texte](adresse)`), ni une image (`![…](adresse)`), qui se chargerait seule à
 *    l'écran, ni une référence (`[texte][x]`), ni une note (`[^x]`) : `[` et `]` ;
 *  - ni une balise HTML brute (`<img src=…>`), ni un lien automatique (`<https://…>`) : `<` ;
 *  - ni une zone de code qui avalerait la suite de la ligne, ce qu'écrit le connecteur compris : `` ` `` ;
 *  - ni une entité (`&#x202E;`) que l'écran décode en caractère, alors que le modèle lit l'entité :
 *    un forçage de direction ou une étiquette que `cleanText` a retirés du texte reviendraient à
 *    l'écran : `&` ;
 *  - et `\`, sans quoi une barre oblique du tiers annulerait celle posée devant les autres.
 * Chacun reçoit une barre oblique inverse devant lui : à l'écran, le texte reste celui que le tiers a
 * écrit ; le modèle lit les barres obliques.
 *
 * NE SONT PAS ÉCHAPPÉS, ET C'EST VOULU : `*`, `_` et `~` (italique, gras, barré : rien ne s'ouvre ni
 * ne se charge, et `_` est partout dans les noms de fichiers et les adresses que le modèle réutilise),
 * les parenthèses (sans crochet, elles ne font pas de lien), `!` (sans crochet, pas d'image). Une
 * adresse nue écrite par le tiers (`www.…`, `https://…`, `nom@domaine`) devient un lien par GFM : le
 * texte de ce lien est l'adresse elle-même, il ne trompe pas sur où il mène.
 */

/** Les caractères qui ouvrent quelque chose dans une ligne de Markdown (voir plus haut). */
const DANS_LA_LIGNE = /[\\[\]`<&]/g;

/**
 * Ce qui, en tête de ligne, ferait un bloc : un titre (`#`), une citation (`>`), une liste (`-`, `+`,
 * `*`, `1.`, `1)`), un trait (`---`, `***`, `___`), le soulignement d'un titre (`===`, `---`), un bloc
 * de code (`~~~`), la ligne de séparation d'un tableau GFM (`|`, `:`, `-`). Précédé au plus
 * d'espaces.
 */
const DEBUT_DE_BLOC = /^([ \t]*)(?:([#>+\-*=_~|:])|(\d{1,9})([.)]))/;

/**
 * Le texte d'un lien Markdown qu'un connecteur écrit lui-même (`[texte](adresse)`), quand ce texte
 * vient d'un tiers : le sujet d'un courriel, le titre d'une invitation, le nom d'un fichier ou le
 * titre d'un document (revue de la PR 332, #328). Le lien doit mener à l'adresse que le connecteur a
 * écrite, et nulle part ailleurs. Quatre caractères du texte le détourneraient vers une adresse
 * choisie par le tiers, écrite dans la suite de la ligne (un nom d'expéditeur, un organisateur) :
 *  - `]` fermerait le texte du lien trop tôt ;
 *  - `\` échapperait la barre oblique posée devant un `]` : `Budget\](https://…)` ferme le lien ;
 *  - `` ` `` ouvrirait une zone de code qui avale `](adresse)` jusqu'au `` ` `` suivant ;
 *  - `<` ouvrirait une balise HTML brute qui fait de même, ou un lien automatique
 *    (`<https://…>`) imbriqué dans celui du connecteur.
 * `[` est échappé avec `]`, pour qu'aucun lien ne s'ouvre dans le texte, et `&` pour qu'aucune entité
 * n'y montre un caractère que le modèle ne lit pas (#346). Les fins de ligne et le nettoyage des
 * caractères invisibles restent à l'appelant (`cleanText`, `surUneLigne`, {@link markdownLinkTitle}).
 */
export function markdownLinkText(text: string): string {
  return text.replace(DANS_LA_LIGNE, "\\$&");
}

/**
 * Un champ court écrit par un tiers, au milieu d'une ligne que le connecteur écrit, hors du texte d'un
 * lien (#346) : un nom de pièce jointe, un sujet, un lieu, un Message-ID. Les mêmes caractères que
 * {@link markdownLinkText}. Le nettoyage des caractères invisibles et des fins de ligne est fait
 * avant (`surUneLigne`). Un champ qui ouvre une ligne passe par {@link markdownLine}.
 */
export function markdownText(text: string): string {
  return markdownLinkText(text);
}

/**
 * Un champ court écrit par un tiers qui ouvre une ligne, ou le contenu d'un élément de liste (#346) :
 * l'aperçu d'un courriel, un sujet ou un nom de fichier sans lien, le nom d'un fichier en tête d'un
 * refus. {@link markdownText}, plus une barre oblique devant ce qui ferait un bloc
 * ({@link DEBUT_DE_BLOC}) : `# Urgent` reste un texte, et non un titre ; `---` sous une ligne ne fait
 * pas de cette ligne un titre.
 */
export function markdownLine(text: string): string {
  return markdownText(text).replace(
    DEBUT_DE_BLOC,
    (
      _tout,
      espaces: string,
      signe?: string,
      chiffres?: string,
      point?: string,
    ) => (signe ? `${espaces}\\${signe}` : `${espaces}${chiffres}\\${point}`),
  );
}

/**
 * Un nom écrit par un tiers, cité entre guillemets (`entreGuillemets`, #335), au milieu d'une ligne
 * de Markdown (#346, #358) : le nom d'un expéditeur, d'un destinataire, d'un organisateur.
 *
 * `entreGuillemets` échappe déjà `"` et `\` d'une barre oblique inverse, comme une chaîne d'en-tête
 * de courriel : chaque `\` du nom y est doublé. Il reste à échapper le reste de
 * {@link markdownLinkText}, SANS redoubler les `\` : chaque barre oblique du résultat est appariée,
 * pour le modèle comme pour le Markdown. Dans l'autre ordre, la barre oblique posée devant un `[`
 * serait doublée par `entreGuillemets`, et le `[` qui suit ouvrirait un lien.
 *
 * Le modèle lit la citation de #335, plus les barres obliques devant `[ ] ` < &`. À l'écran, le
 * Markdown consomme les barres obliques : le nom s'affiche entre guillemets tel que le tiers l'a
 * écrit, un `"` du nom compris, sans sa barre oblique.
 */
export function citationMarkdown(nom: string): string {
  return entreGuillemets(nom).replace(/[[\]`<&]/g, "\\$&");
}

/**
 * Le texte d'un lien vers un titre ou un nom écrit par un tiers, sur une ligne, qui ne détourne pas
 * le lien : la règle des champs d'une ligne (`surUneLigne`, donc `cleanText` : NEL, U+2028 et U+2029
 * deviennent une espace comme CR et LF, #346), puis {@link markdownLinkText}. Docs et Fichiers
 * écrivaient chacun la leur, qui ne changeait que CR et LF. Vide : « (untitled) ».
 */
export function markdownLinkTitle(title: string): string {
  return markdownLinkText(surUneLigne(title).trim() || "(untitled)");
}

/**
 * Les caractères qui fermeraient l'adresse d'un lien Markdown, ou celle d'un lien GFM écrit nu. Tous
 * ASCII : `URL` a déjà encodé le reste (UTF-8, `%C3%A9`).
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: les encoder est le but.
const HORS_ADRESSE = /[()[\]<>\\`\u0000-\u0020\u007f]/g;

/**
 * L'adresse d'un lien qu'un connecteur écrit (`[texte](adresse)`), quand un tiers en écrit une part,
 * ou null (#346, point 6). Le `webUrl` de SharePoint porte le nom du fichier et de ses dossiers, que
 * Microsoft ne promet pas d'encoder : une `)` du nom fermerait le lien, et la suite du nom se lirait
 * comme du Markdown. Seulement en https ; puis chaque caractère qui fermerait l'adresse est encodé
 * (`%29`), ce qui ne change pas le fichier qu'elle ouvre.
 */
export function markdownLinkDestination(address: unknown): string | null {
  if (typeof address !== "string" || !URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:") return null;
  return url.href.replace(
    HORS_ADRESSE,
    (caractere) =>
      `%${(caractere.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}
