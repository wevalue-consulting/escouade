// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#433) : la politique de sécurité du contenu (CSP) de l'application, en rapport seul.
 *
 * CE QU'ELLE DIT. Une image (`img-src`), un son ou une vidéo (`media-src`) ne viendrait que de
 * l'origine de l'application, ou de `data:` et `blob:` (une image collée dans le composeur, une
 * capture de l'ordinateur d'un collègue IA). Tout autre hôte serait refusé, y compris par le CSS
 * (`background: url(…)`).
 *
 * EN RAPPORT SEUL. L'en-tête est `Content-Security-Policy-Report-Only` : le navigateur charge tout,
 * comme avant, et écrit dans sa console, pour chaque image ou média d'un autre hôte, ce que la règle
 * aurait refusé (« [Report Only] Refused to load the image… »). Rien n'est bloqué. Une règle qui
 * bloque couperait aujourd'hui des images légitimes : le logo d'une application venu d'un courtier,
 * la photo de profil d'un fournisseur d'identité (appel vocal). Ce qu'elle relève est écrit dans le
 * guide du RSSI (`docs/guide/rssi.md`) ; on décidera ensuite de l'imposer.
 *
 * AUCUNE ADRESSE DE RAPPORT. Ni `report-to` ni `report-uri` : rien ne part vers le serveur, ni
 * ailleurs. Une adresse de rapport serait une route ouverte sans connexion, à garder des abus et à
 * tenir loin du contenu de la page : un autre chantier.
 *
 * SEULEMENT LES IMAGES ET LES MÉDIAS. Ni `default-src`, ni `script-src`, ni `style-src` : ce sont
 * les requêtes qu'une image écrite par un tiers ou par le modèle fait partir (#387, #433). Un
 * `default-src` ferait aussi relever chaque style en ligne de React, d'A2UI et de Shiki, et noierait
 * la mesure.
 *
 * UN EN-TÊTE, JAMAIS UNE BALISE. Le navigateur ignore une politique en rapport seul posée par
 * `<meta http-equiv>`. Les trois serveurs de l'application la lisent ici, pour ne jamais diverger :
 * le serveur en production (`server/src/app.ts`), `app/serve.ts`, et Vite en développement comme en
 * prévisualisation (`app/vite.config.ts`).
 */
export const CSP_RAPPORT_SEUL_EN_TETE = "Content-Security-Policy-Report-Only";

/** La règle elle-même. `'self'` est l'origine de la page : celle du déploiement, ou celle de Vite. */
export const CSP_RAPPORT_SEUL =
  "img-src 'self' data: blob:; media-src 'self' data: blob:";
