// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1) : ce qui ouvre l'application « Légifrance », et les quatre adresses de
 * PISTE qu'elle connaît.
 *
 * Un module à part, sans réseau : le catalogue le lit pour offrir ou fermer l'entrée, `config.ts` au
 * démarrage, et le transport (`./legifrance-acces.ts`) à chaque appel.
 *
 * LES CLÉS. `PISTE_CLIENT_ID` et `PISTE_CLIENT_SECRET`, l'identifiant et le secret de l'application que
 * l'exploitant a créée sur PISTE, la plateforme d'API de l'État que gère l'AIFE. Les mêmes noms servent
 * à Judilibre (`docker/judilibre/`). Une valeur vide, ou faite d'espaces, compte comme absente. Elles ne
 * vont ni en base, ni à l'écran, ni au registre, et aucune phrase d'ici ne les cite : seulement leur nom.
 *
 * LES ADRESSES sont écrites ici, pas dans la configuration : deux en production (le jeton, l'API), deux
 * au bac d'essai, que choisit `PISTE_ENVIRONMENT=sandbox`. Toute autre valeur arrête le démarrage
 * ({@link environnementPisteProbleme}) : une faute de frappe n'appelle jamais la production.
 *
 * À CONFRONTER AU BAC D'ESSAI (#1785) : les hôtes viennent du catalogue public de PISTE, la base de
 * l'API d'un document de la DILA (17 septembre 2025) et d'un appel anonyme (400, « jeton demandé »), et
 * le chemin du jeton de production de projets publics qui s'en servent. Aucun compte PISTE n'existait
 * quand ce fichier a été écrit : rien n'a été appelé avec un jeton.
 */

export const PISTE_CLIENT_ID_VARIABLE = "PISTE_CLIENT_ID";
export const PISTE_CLIENT_SECRET_VARIABLE = "PISTE_CLIENT_SECRET";
export const PISTE_ENVIRONMENT_VARIABLE = "PISTE_ENVIRONMENT";

type Environnement = Record<string, string | undefined>;

export type AdressesPiste = {
  /** Où l'identifiant et le secret s'échangent contre un jeton. */
  readonly jeton: string;
  /** La base de l'API Légifrance de la DILA, sans barre finale. */
  readonly api: string;
};

const PRODUCTION: AdressesPiste = Object.freeze({
  jeton: "https://oauth.piste.gouv.fr/api/oauth/token",
  api: "https://api.piste.gouv.fr/dila/legifrance/lf-engine-app",
});

const BAC_D_ESSAI: AdressesPiste = Object.freeze({
  jeton: "https://sandbox-oauth.piste.gouv.fr/api/oauth/token",
  api: "https://sandbox-api.piste.gouv.fr/dila/legifrance/lf-engine-app",
});

/** Ce que l'exploitant a écrit, sans les espaces du bord, ou null pour rien. */
function ecrit(environment: Environnement, variable: string): string | null {
  const valeur = environment[variable]?.trim();
  return valeur ? valeur : null;
}

/**
 * Pourquoi `PISTE_ENVIRONMENT` est refusée, ou null quand elle est absente, vide ou `sandbox`. Lu au
 * démarrage, qui s'arrête : prendre la production pour toute autre valeur enverrait un essai mal
 * orthographié au service de production, avec le quota de l'exploitant. La valeur n'est pas citée.
 */
export function environnementPisteProbleme(
  environment: Environnement = process.env,
): string | null {
  const valeur = ecrit(environment, PISTE_ENVIRONMENT_VARIABLE);
  return valeur === null || valeur === "sandbox"
    ? null
    : `${PISTE_ENVIRONMENT_VARIABLE} n'admet que « sandbox » (le bac d'essai de PISTE), ou rien pour la production.`;
}

/** Les deux adresses de l'environnement choisi, ou null si la valeur n'en désigne aucun. */
export function adressesPiste(
  environment: Environnement = process.env,
): AdressesPiste | null {
  if (environnementPisteProbleme(environment)) return null;
  return ecrit(environment, PISTE_ENVIRONMENT_VARIABLE) === "sandbox"
    ? BAC_D_ESSAI
    : PRODUCTION;
}

/** Les quatre adresses, pour ce qui vérifie qu'aucune autre n'est appelée. */
export const ADRESSES_PISTE: readonly AdressesPiste[] = Object.freeze([
  PRODUCTION,
  BAC_D_ESSAI,
]);

/** L'identifiant et le secret de l'application PISTE, relus à chaque appel, ou null s'il en manque un. */
export function clesPiste(
  environment: Environnement = process.env,
): { identifiant: string; secret: string } | null {
  const identifiant = ecrit(environment, PISTE_CLIENT_ID_VARIABLE);
  const secret = ecrit(environment, PISTE_CLIENT_SECRET_VARIABLE);
  return identifiant && secret ? { identifiant, secret } : null;
}

/** Les variables de PISTE qui manquent, ou ne valent rien, par leur nom et jamais leur valeur. */
export function variablesPisteManquantes(
  environment: Environnement = process.env,
): string[] {
  return [
    ...[PISTE_CLIENT_ID_VARIABLE, PISTE_CLIENT_SECRET_VARIABLE].filter(
      (variable) => ecrit(environment, variable) === null,
    ),
    ...(environnementPisteProbleme(environment)
      ? [`${PISTE_ENVIRONMENT_VARIABLE} (vide ou « sandbox »)`]
      : []),
  ];
}
