// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Les réglages de l'apprentissage pour toute l'instance, lus dans l'environnement.
 * Conception : `docs/souverainete/apprentissage.md`, section 4 (limites et coût).
 *
 * Une valeur illisible garde le défaut et le signale au démarrage : un plafond mal écrit ne doit
 * ni lever le plafond ni empêcher le serveur de démarrer.
 */

export type ApprentissageConfig = {
  /** `APPRENTISSAGE=coupe` éteint tout : aucun balayage, aucune route d'écriture, rien de montré. */
  actif: boolean;
  /** Délai sans activité après lequel une conversation est tenue pour terminée. */
  inactiviteMs: number;
  /** Analyses par personne et par jour civil (Paris). `0` suspend. */
  analysesParPersonne: number;
  /** Analyses pour toute l'instance et par jour civil (Paris). `0` suspend. */
  analysesParInstance: number;
  /** Au-delà, plus d'analyse pour la personne tant qu'elle n'a pas trié ses propositions. */
  propositionsEnAttente: number;
  /** Termes que la relecture d'une demande de partage relève (noms de clients, par exemple). */
  termesSensibles: string[];
};

export const DEFAUTS: ApprentissageConfig = {
  actif: true,
  inactiviteMs: 240 * 60_000,
  analysesParPersonne: 5,
  analysesParInstance: 50,
  propositionsEnAttente: 10,
  termesSensibles: [],
};

/** Ce qu'un appel au modèle peut durer au plus : il est coupé au-delà (`modele.ts`). */
export const DELAI_APPEL_MODELE_MS = 60_000;

/**
 * Le plus court délai d'inactivité accepté, en minutes : la durée d'un appel au modèle, plus une
 * minute pour le reste de l'analyse (lectures et écriture en base), arrondie à la minute.
 *
 * Le balayage saute une conversation dont l'analyse est notée plus d'un délai d'inactivité après
 * son dernier message (`fenetre`, `store.ts`). Il suppose donc qu'une analyse est notée moins d'un
 * délai après avoir lu la conversation. Avec un délai plus court qu'un appel, une conversation
 * reprise pendant l'appel serait sautée jusqu'à sa prochaine écriture.
 */
export const INACTIVITE_MIN_MINUTES = Math.ceil(
  (DELAI_APPEL_MODELE_MS + 60_000) / 60_000,
);

/** Ce qu'un extrait envoyé au modèle peut contenir au plus, en caractères. */
export const EXTRAIT_MAX = 24_000;
/** Ce que le modèle peut répondre au plus, en jetons. */
export const SORTIE_MAX_JETONS = 1_200;
/** Le moins qu'une conversation doit contenir de la personne pour être analysée. */
export const MESSAGES_PERSONNE_MIN = 3;
export const CARACTERES_PERSONNE_MIN = 400;
/** Une conversation reprise n'est réanalysée qu'avec au moins autant de nouveaux messages. */
export const NOUVEAUX_MESSAGES_MIN = 3;

function entier(
  nom: string,
  valeur: string | undefined,
  defaut: number,
  avertir: (message: string) => void,
): number {
  if (valeur === undefined || valeur.trim() === "") return defaut;
  const lu = Number(valeur.trim());
  if (!Number.isInteger(lu) || lu < 0) {
    avertir(
      `${nom}=${JSON.stringify(valeur)} n'est pas un entier positif ou nul : la valeur par défaut ${defaut} s'applique.`,
    );
    return defaut;
  }
  return lu;
}

export function lireConfig(
  environment: Record<string, string | undefined> = process.env,
  avertir: (message: string) => void = (message) =>
    console.warn(`[apprentissage] ${message}`),
): ApprentissageConfig {
  const interrupteur = environment.APPRENTISSAGE?.trim().toLowerCase();
  let actif = DEFAUTS.actif;
  if (interrupteur === "coupe" || interrupteur === "coupé") actif = false;
  else if (interrupteur && interrupteur !== "actif") {
    avertir(
      `APPRENTISSAGE=${JSON.stringify(environment.APPRENTISSAGE)} : seules « actif » et « coupe » sont comprises. L'apprentissage reste actif.`,
    );
  }
  let inactiviteMinutes = entier(
    "APPRENTISSAGE_INACTIVITE_MINUTES",
    environment.APPRENTISSAGE_INACTIVITE_MINUTES,
    DEFAUTS.inactiviteMs / 60_000,
    avertir,
  );
  if (inactiviteMinutes < INACTIVITE_MIN_MINUTES) {
    avertir(
      `APPRENTISSAGE_INACTIVITE_MINUTES=${inactiviteMinutes} est sous le plancher de ${INACTIVITE_MIN_MINUTES} minutes : ${INACTIVITE_MIN_MINUTES} s'applique. Une conversation reprise pendant son analyse doit pouvoir être relue.`,
    );
    inactiviteMinutes = INACTIVITE_MIN_MINUTES;
  }
  return {
    actif,
    inactiviteMs: inactiviteMinutes * 60_000,
    analysesParPersonne: entier(
      "APPRENTISSAGE_ANALYSES_PAR_PERSONNE",
      environment.APPRENTISSAGE_ANALYSES_PAR_PERSONNE,
      DEFAUTS.analysesParPersonne,
      avertir,
    ),
    analysesParInstance: entier(
      "APPRENTISSAGE_ANALYSES_PAR_INSTANCE",
      environment.APPRENTISSAGE_ANALYSES_PAR_INSTANCE,
      DEFAUTS.analysesParInstance,
      avertir,
    ),
    propositionsEnAttente: entier(
      "APPRENTISSAGE_PROPOSITIONS_EN_ATTENTE",
      environment.APPRENTISSAGE_PROPOSITIONS_EN_ATTENTE,
      DEFAUTS.propositionsEnAttente,
      avertir,
    ),
    termesSensibles: (environment.APPRENTISSAGE_TERMES_SENSIBLES ?? "")
      .split(",")
      .map((terme) => terme.trim())
      .filter((terme) => terme.length >= 2),
  };
}
