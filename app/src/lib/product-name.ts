// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { appConfig } from "@/lib/generated/application-config";

/**
 * Escouade (#121) : le nom du produit dans le texte de l'interface, celui du paquet de déploiement
 * (`tenant.product_name` dans `brand.yaml`, Escouade par défaut), écrit au moment du build dans
 * `appConfig`. Le serveur a le sien, `productName()` de `shared/product-name.ts`, lu du même paquet.
 *
 * Une constante de module suffit ici, contrairement au serveur : `appConfig` est écrit avant le
 * build, et ne change pas tant que l'application tourne.
 *
 * Le texte français traite le produit au masculin (« il », « configuré »), comme Escouade : un nom
 * féminin garderait ces accords.
 */
export const PRODUCT = appConfig.brand.productName;

/**
 * Une voyelle, accentuée ou non, devant laquelle « de » et « que » s'élident. Un « y » élide devant
 * une consonne (« d'Yves »), pas devant une voyelle, où il se prononce comme une consonne (« de
 * Yahoo »). Pas le « h » : muet ou aspiré, on ne le sait pas d'un nom propre, et « de » devant un
 * « h » reste lisible.
 */
const ELIDING = /^(?:[aeiouàâäéèêëîïôöùûüæœ]|y[^aeiouyàâäéèêëîïôöùûüæœ])/iu;

/** « de » devant `name`, élidé devant une voyelle : « d'Escouade », « de Brigade ». */
export function deProduit(name: string = PRODUCT): string {
  return ELIDING.test(name) ? `d'${name}` : `de ${name}`;
}

/** « que » devant `name`, élidé devant une voyelle : « qu'Escouade », « que Brigade ». */
export function queProduit(name: string = PRODUCT): string {
  return ELIDING.test(name) ? `qu'${name}` : `que ${name}`;
}
