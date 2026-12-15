// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Réglages imposés par le fork souverain, évalués avant tout autre module du serveur.
 *
 * Importé en premier par index.ts et production-entry.ts. Deux sortes de réglages :
 *
 * - **forcés** : aucune variable ne les rouvre. Aucune télémétrie CopilotKit (Segment, PostHog) ne
 *   quitte le déploiement, et aucun appel « phone home » de gestion distante n'a lieu ;
 * - **fermés par défaut** : un flux sortant qui reste coupé tant que l'exploitant ne l'a pas ouvert
 *   en écrivant lui-même la variable. Une valeur vide compte comme absente : une ligne `X=` laissée
 *   dans un `.env` ne rouvre rien.
 *
 * Chaque flux qui reste est listé dans docs/guide/rssi.md, avec la variable qui l'ouvre.
 */

import {
  avertissementsDeLaFermeture,
  fermerLesFonctionsNonRetenues,
} from "./fonctions-non-retenues";

type Environment = Record<string, string | undefined>;

/**
 * Toujours imposés, quelle que soit la configuration.
 *
 * Escouade (#994) : écrit ici, `DO_NOT_TRACK` ne vaut que pour le code qui lit `process.env`. Le
 * rapport de plantage de Bun ne le voit pas : il lit l'environnement que le processus a reçu à son
 * lancement (`getenv(3)`), et une écriture dans `process.env` n'y arrive pas. `DO_NOT_TRACK=1` est
 * donc posé au lancement de chaque processus Bun : `ENV` dans chaque image, la composition,
 * `scripts/start.sh` et l'image tout-en-un (`tests/do-not-track.test.ts`).
 */
export const FORCED: Readonly<Record<string, string>> = Object.freeze({
  COPILOTKIT_TELEMETRY_DISABLED: "1",
  DO_NOT_TRACK: "1",
  OPENBOT_PRODUCT_TELEMETRY: "0",
});

/** Valeur posée seulement si l'exploitant n'en a écrit aucune. */
export const CLOSED_BY_DEFAULT: Readonly<Record<string, string>> =
  Object.freeze({
    // Catalogue des capacités des modèles : models.dev, sauf miroir nommé ici.
    OPENBOT_MODEL_CAPABILITIES_URL: "off",
    // Interfaces générées (A2UI) : ouvertes, elles ne chargent aucune adresse écrite par le modèle
    // (#433, #463), mais restent une décision de l'exploitant.
    OPENBOT_GENERATIVE_UI: "false",
    // Interfaces générées en HTML : leur cadre charge ce que le modèle a écrit (CDN public, images,
    // `fetch`, navigation). Elles ne s'ouvrent qu'avec OPENBOT_GENERATIVE_UI=true (#490).
    OPENBOT_GENERATIVE_UI_HTML: "false",
    // Dictée du navigateur (Web Speech API) sans TRANSCRIPTION_* : ouverte, elle ne reconnaît la
    // parole que sur l'appareil, mais c'est le navigateur qui tient cette promesse, pas le
    // déploiement (#110).
    OPENBOT_BROWSER_DICTATION: "false",
    // Sources de mémoire automatiques : chaque application qu'une personne a connectée avec son
    // compte deviendrait une source de mémoire de ses collègues IA, lue en tâche de fond à son nom
    // (#178). Les sources déjà adoptées restent ; une personne en ajoute une à la main.
    OPENBOT_MEMORY_SOURCE_DEFAULTS: "false",
    // Composants du banc d'essai (`custom_*`) dans les conversations : leur code, écrit par un
    // administrateur, tourne dans le cadre du SDK, qui charge ce qu'il demande, avec des arguments
    // écrits par le modèle (#1041). Le banc d'essai lui-même reste ouvert à l'administration.
    OPENBOT_SANDBOXED_COMPONENTS: "false",
  });

export function applySovereignDefaults(environment: Environment): void {
  for (const [name, value] of Object.entries(FORCED)) environment[name] = value;
  for (const [name, value] of Object.entries(CLOSED_BY_DEFAULT))
    if (!environment[name]?.trim()) environment[name] = value;
}

applySovereignDefaults(process.env);

/*
 * Escouade (#206, spec 09 §1) : les fonctions d'OpenBot non retenues, derrière une seule porte.
 * Sans leur clé dans OPENBOT_UPSTREAM_FEATURES, leurs variables sont retirées de l'environnement
 * ici, avant que tout autre module ne les lise ; celles du bureau et du mobile le sont toujours. Une
 * clé inconnue refuse le démarrage. Le démarrage nomme ce qui est retiré, par le nom seul. Voir
 * `fonctions-non-retenues.ts`.
 */
for (const avertissement of avertissementsDeLaFermeture(
  fermerLesFonctionsNonRetenues(process.env),
))
  console.warn(JSON.stringify(avertissement));

export const SOVEREIGN_FORK = true;
