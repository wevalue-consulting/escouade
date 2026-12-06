// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le texte d'un lien Markdown qu'un connecteur écrit lui-même (`[texte](adresse)`), quand ce texte
 * vient d'un tiers : le sujet d'un courriel, le titre d'une invitation, le nom d'un fichier ou le
 * titre d'un document (revue de la PR 332, #328).
 *
 * Le résultat d'un outil s'affiche par un rendu Markdown (streamdown, donc
 * `mdast-util-from-markdown`, CommonMark), et le modèle peut recopier le lien dans sa réponse. Le
 * lien doit mener à l'adresse que le connecteur a écrite, et nulle part ailleurs. Quatre caractères
 * du texte le détourneraient vers une adresse choisie par le tiers, écrite dans la suite de la ligne
 * (un nom d'expéditeur, un organisateur) :
 *  - `]` fermerait le texte du lien trop tôt ;
 *  - `\` échapperait la barre oblique posée devant un `]` : `Budget\](https://…)` ferme le lien ;
 *  - `` ` `` ouvrirait une zone de code qui avale `](adresse)` jusqu'au `` ` `` suivant ;
 *  - `<` ouvrirait une balise HTML brute qui fait de même, ou un lien automatique
 *    (`<https://…>`) imbriqué dans celui du connecteur.
 * `[` est échappé avec `]`, pour qu'aucun lien ne s'ouvre dans le texte.
 *
 * Chacun reçoit une barre oblique inverse devant lui : à l'écran, le texte reste celui que le tiers a
 * écrit ; le modèle lit les barres obliques. Les fins de ligne et le nettoyage des caractères
 * invisibles restent à l'appelant (`cleanText`, `surUneLigne`).
 */
export function markdownLinkText(text: string): string {
  return text.replace(/[\\[\]`<]/g, "\\$&");
}
