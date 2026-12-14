// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#884) : la configuration du serveur MCP Judilibre, lue une fois dans l'environnement.
 *
 * Les adresses de PISTE sont écrites ici, pas dans la configuration : l'exploitant choisit un
 * environnement par son nom (`JUDILIBRE_ENVIRONNEMENT`), et le serveur n'appelle que les deux hôtes
 * de cet environnement (`ClientPiste.sortir`, `./piste.ts`). Une adresse posée dans l'environnement serait une sortie
 * réseau qu'aucune relecture n'a vue.
 *
 * Sources des adresses, relevées le 9 décembre 2026 : la spécification OpenAPI publique de Judilibre
 * (dépôt `Cour-de-cassation/judilibre-search`, `public/JUDILIBRE-public.json`, v1.2.5) pour l'API du
 * bac à sable, et la documentation de PISTE pour le point de jeton et la production (voir l'issue 884).
 */

export type Environnement = "bac-a-sable" | "production";

export type AdressesPiste = {
  /** Le point de jeton OAuth 2.0 (client credentials). */
  jeton: string;
  /** La racine de l'API Judilibre, sans barre finale. */
  api: string;
};

export const ADRESSES: Record<Environnement, AdressesPiste> = {
  "bac-a-sable": {
    jeton: "https://sandbox-oauth.piste.gouv.fr/api/oauth/token",
    api: "https://sandbox-api.piste.gouv.fr/cassation/judilibre/v1.0",
  },
  production: {
    jeton: "https://oauth.piste.gouv.fr/api/oauth/token",
    api: "https://api.piste.gouv.fr/cassation/judilibre/v1.0",
  },
};

/** La plus courte clé admise entre Escouade et ce serveur. */
export const LONGUEUR_MIN_CLE = 32;

export type Configuration = {
  environnement: Environnement;
  adresses: AdressesPiste;
  /** Null quand l'un des deux manque : le serveur démarre, chaque outil le dit au modèle. */
  identifiants: { id: string; secret: string } | null;
  /** La clé qu'Escouade présente (`Authorization: Bearer …`). */
  cleAcces: string;
  port: number;
};

/** Une erreur de configuration, dite au démarrage. Elle ne cite jamais une valeur. */
export class ErreurConfiguration extends Error {}

function valeur(
  environnement: Record<string, string | undefined>,
  nom: string,
) {
  const brute = environnement[nom]?.trim();
  return brute ? brute : null;
}

export function lireConfiguration(
  environnement: Record<string, string | undefined> = process.env,
): Configuration {
  const nomEnvironnement =
    valeur(environnement, "JUDILIBRE_ENVIRONNEMENT") ?? "bac-a-sable";
  if (nomEnvironnement !== "bac-a-sable" && nomEnvironnement !== "production") {
    throw new ErreurConfiguration(
      "JUDILIBRE_ENVIRONNEMENT doit valoir « bac-a-sable » ou « production ».",
    );
  }

  const cleAcces = valeur(environnement, "JUDILIBRE_MCP_CLE");
  if (!cleAcces || cleAcces.length < LONGUEUR_MIN_CLE) {
    throw new ErreurConfiguration(
      `JUDILIBRE_MCP_CLE manque ou fait moins de ${LONGUEUR_MIN_CLE} caractères. Créez-en une, par exemple avec « openssl rand -hex 32 », et donnez la même à Escouade comme jeton d'accès.`,
    );
  }

  const portBrut = valeur(environnement, "JUDILIBRE_MCP_PORT") ?? "8080";
  const port = Number(portBrut);
  if (!/^\d{1,5}$/.test(portBrut) || port < 1 || port > 65_535) {
    throw new ErreurConfiguration(
      "JUDILIBRE_MCP_PORT doit être un numéro de port.",
    );
  }

  const id = valeur(environnement, "PISTE_CLIENT_ID");
  const secret = valeur(environnement, "PISTE_CLIENT_SECRET");

  return {
    environnement: nomEnvironnement,
    adresses: ADRESSES[nomEnvironnement],
    identifiants: id && secret ? { id, secret } : null,
    cleAcces,
    port,
  };
}
