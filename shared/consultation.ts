// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#82) : ce que la personne lit d'une consultation, porté par le résultat de `run_subagent`.
 *
 * LE MODÈLE ET LA PERSONNE NE LISENT PAS LE MÊME TEXTE (spec 01, §2). Le chef d'équipe est tutoyé et
 * reçoit une consigne (« Réponds sans lui et dis-le ») ; la personne est vouvoyée et lit un constat,
 * sur la carte de l'appel. Les deux viennent du serveur, dans le même résultat :
 *  - un refus garde `Refused.` en tête, suivi du texte du modèle ; le texte de la personne est sur la
 *    dernière ligne, derrière {@link POUR_LA_PERSONNE} et en JSON. Le modèle lit la ligne aussi, sans
 *    effet : elle ne dit rien qu'il ne sache ;
 *  - un résultat en JSON (rendu, arrêté, en échec) porte le texte de la personne dans `personne`, et
 *    le collègue consulté dans `colleague` (voir `SubagentResult`).
 *
 * UNE DÉCLARATION, LUE DES DEUX CÔTÉS, pour la raison que donne `./connect-prompt.ts` : le serveur
 * l'écrit ici, la carte la lit ici. Une ligne mal formée se lit comme absente : la carte montre alors
 * le texte du modèle, comme avant.
 */

/** Le début de la dernière ligne d'un refus, suivi de son JSON. */
export const POUR_LA_PERSONNE = "[pour-la-personne]";

/** La ligne à ajouter au texte d'un refus pour que la personne lise `personne` sur la carte. */
export function ligneDeLaPersonne(personne: string): string {
  return `\n${POUR_LA_PERSONNE}${JSON.stringify({ personne })}`;
}

/** Le texte pour la personne que porte un refus, ou null quand il n'en porte pas. */
export function texteDeLaPersonne(
  refus: string | undefined | null,
): string | null {
  if (!refus) return null;
  const at = refus.lastIndexOf(`\n${POUR_LA_PERSONNE}`);
  if (at < 0) return null;
  try {
    const parsed: unknown = JSON.parse(
      refus.slice(at + 1 + POUR_LA_PERSONNE.length),
    );
    const personne =
      parsed && typeof parsed === "object"
        ? (parsed as { personne?: unknown }).personne
        : undefined;
    return typeof personne === "string" && personne.trim() ? personne : null;
  } catch {
    return null;
  }
}

/**
 * Escouade (#1452, #1459) : la forme sous laquelle un collègue nommé se compare à un identifiant ou à
 * un nom affiché : sans espaces autour, sans casse, les accents composés (NFC).
 */
export function cleDeCollegue(texte: string): string {
  return texte.normalize("NFC").trim().toLocaleLowerCase("fr");
}

/**
 * Escouade (#1452, #1459) : le collègue que désigne `nomme` dans `liste`, par son identifiant
 * d'abord, sinon par son nom affiché quand un seul le porte. Le modèle passe parfois « Rédaction »
 * pour `redaction`. Le serveur s'en sert pour décider une consultation (`verdictDeConsultation`),
 * l'écran pour dessiner la tête et le nom du collègue consulté avant que le résultat les donne.
 */
export function collegueDesigne<T extends { id: string; name: string }>(
  liste: readonly T[],
  nomme: string,
): T | undefined {
  const voulu = cleDeCollegue(nomme);
  const parId = liste.find((candidat) => cleDeCollegue(candidat.id) === voulu);
  if (parId) return parId;
  const parNom = liste.filter(
    (candidat) => cleDeCollegue(candidat.name) === voulu,
  );
  return parNom.length === 1 ? parNom[0] : undefined;
}
