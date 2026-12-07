// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade : le nom du produit, tel que le paquet de déploiement le donne (`tenant.product_name`
 * dans `brand.yaml`), pour ce qu'un collègue IA ou une personne lit sans passer par l'interface :
 * l'identité et les règles de la consigne système, les notifications, les messages du serveur.
 *
 * Un état de module plutôt qu'un paramètre, comme l'édition (`server/src/edition.ts`) : ce nom est
 * dit à une douzaine d'endroits, et un argument oublié retomberait en silence sur un autre nom.
 * Posé une fois au démarrage (`server/src/index.ts`), juste après la lecture du paquet.
 *
 * TOUT TEXTE QUI LE CITE EST CONSTRUIT À L'APPEL, jamais dans une constante de module : une
 * constante serait évaluée à l'import, avant la lecture du paquet, et garderait le nom par défaut
 * quel que soit le paquet. `server/tests/identite-produit.test.ts` le vérifie sur une consigne
 * entière.
 *
 * L'interface a son propre nom, `appConfig.brand.productName`, écrit au moment du build depuis le
 * même paquet.
 */
export const DEFAULT_PRODUCT_NAME = "Escouade";

let current = DEFAULT_PRODUCT_NAME;

export function productName(): string {
  return current;
}

/**
 * Escouade (#193) : « de » ou « que » devant un nom, élidés devant une voyelle (« d'Escouade »,
 * « de Brigade »), pour qu'un texte qui cite le nom reste juste quand le nom change.
 */
export function elide(word: "de" | "que", name: string): string {
  return /^[aeiouyàâäéèêëîïôöùûüœæ]/i.test(name)
    ? `${word.slice(0, -1)}'${name}`
    : `${word} ${name}`;
}

/** Un nom vide garde le nom par défaut. Le paquet en exige déjà un (`tenant.product_name`). */
export function setProductName(name: string): void {
  current = name.trim() || DEFAULT_PRODUCT_NAME;
}
