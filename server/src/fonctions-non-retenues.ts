// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#206, spec 09 §1) : la porte unique des fonctions d'OpenBot non retenues.
 *
 * Chaque fonction d'OpenBot qu'Escouade ne retient pas s'ouvrait par ses propres variables :
 * `COMPOSIO_API_KEY` construisait le courtier, `OPENTAG_*` ouvrait Slack et Teams, `VOICE_PROVIDER`
 * la voix en direct, et ainsi de suite. Elles mènent à des services hors de l'Union européenne, ou à
 * des clients qu'Escouade ne livre pas. Aucune variable seule ne les rouvre plus : sans la clé de la
 * fonction dans `OPENBOT_UPSTREAM_FEATURES`, `sovereign-defaults.ts` retire ses variables de
 * l'environnement avant que tout autre module ne les lise, et le démarrage les nomme. Rouverte, une
 * fonction n'est pas prise en charge : ni test, ni guide (`docs/configuration.md`).
 *
 * Le bureau et le mobile n'ont pas de porte : leurs clients ne sont pas livrés, et leurs variables
 * sont toujours retirées, quelle que soit `OPENBOT_UPSTREAM_FEATURES`.
 *
 * Ce module ne fait rien à son chargement : `config.ts` y lit les clés rouvertes sans rien retirer.
 * Seul `sovereign-defaults.ts` appelle {@link fermerLesFonctionsNonRetenues}, sur `process.env`.
 * La table est tenue à jour par `server/tests/fonctions-non-retenues-lectures.test.ts`, qui cherche
 * les variables lues par le code de chaque fonction et vérifie que la porte les retire.
 */

type Environment = Record<string, string | undefined>;

/** La variable de la porte : les clés des fonctions que l'exploitant rouvre. */
export const VARIABLE_DE_LA_PORTE = "OPENBOT_UPSTREAM_FEATURES";

/** Les clés admises, dans l'ordre où le refus d'une clé inconnue les nomme. */
export const CLES_DES_FONCTIONS_NON_RETENUES = [
  "composio",
  "arcade",
  "opentag",
  "twilio",
  "inbound-email",
  "voice",
  "web-bot-auth",
  "personal-edition",
] as const;

export type CleDeFonctionNonRetenue =
  (typeof CLES_DES_FONCTIONS_NON_RETENUES)[number];

export type FonctionNonRetenue = {
  /** Son nom, tel que le dit `docs/configuration.md`. */
  readonly nom: string;
  /**
   * Les variables retirées sans la clé : un nom exact, ou, s'il finit par `_`, tout nom qui commence
   * ainsi (`COMPOSIO_` couvre `COMPOSIO_API_KEY` comme `COMPOSIO_SHOPIFY_CLIENT_ID`, et ce que la
   * bibliothèque de Composio lit d'elle-même sous ce préfixe, son adresse par exemple).
   */
  readonly variables: readonly string[];
  /**
   * Une variable que la fonction partage avec d'autres, retirée seulement quand sa valeur, sans les
   * espaces autour, nomme la fonction : `OPENBOT_EDITION=team` reste.
   */
  readonly quandElleVaut?: Readonly<Record<string, string>>;
};

export const FONCTIONS_NON_RETENUES: Readonly<
  Record<CleDeFonctionNonRetenue, FonctionNonRetenue>
> = {
  composio: {
    nom: "Courtier Composio",
    variables: ["COMPOSIO_"],
    // Nommé sans sa clé, le courtier refuserait le démarrage (`plugins/provider-wiring.ts`).
    quandElleVaut: { OPENBOT_BROKER_PROVIDER: "composio" },
  },
  arcade: {
    nom: "Courtier Arcade",
    variables: ["ARCADE_"],
    quandElleVaut: { OPENBOT_BROKER_PROVIDER: "arcade" },
  },
  opentag: {
    nom: "Slack et Teams par OpenTag",
    variables: [
      "OPENTAG_",
      // L'ancien Slack direct, qu'OpenTag a remplacé : `delivery/routes.ts` refuse ces variables au
      // démarrage.
      "SLACK_CLIENT_ID",
      "SLACK_CLIENT_SECRET",
      "SLACK_BOT_TOKEN",
      "SLACK_TEAM_ID",
      "SLACK_SIGNING_SECRET",
    ],
  },
  twilio: {
    nom: "SMS par Twilio",
    // L'adresse publique que Twilio rappelle : seul le SMS la lit (`delivery/routes.ts`).
    variables: ["TWILIO_", "DELIVERY_PUBLIC_URL"],
  },
  "inbound-email": {
    nom: "Courriel entrant par Amazon SES",
    variables: ["OPENBOT_INBOUND_EMAIL_"],
  },
  voice: { nom: "Voix en direct, OpenAI ou xAI", variables: ["VOICE_"] },
  "web-bot-auth": {
    nom: "Web Bot Auth",
    variables: ["WEB_BOT_AUTH", "WEB_BOT_AUTH_"],
  },
  "personal-edition": {
    nom: "Édition personnelle",
    variables: [],
    quandElleVaut: { OPENBOT_EDITION: "personal" },
  },
};

/**
 * Les variables de l'application de bureau et de l'application mobile, qu'Escouade ne livre pas.
 * Aucune clé ne les rouvre : « Abonnement ChatGPT » et « Abonnement Claude » ne sont jamais
 * annoncés, la passerelle OAuth vers Google et xAI ne s'ouvre pas, et le push par Expo ne part pas.
 */
export const VARIABLES_DU_BUREAU_ET_DU_MOBILE: readonly string[] = [
  "OPENBOT_DESKTOP_HOST_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CHATGPT_AUTH_FILE",
  "OPENBOT_MODEL_OAUTH_FILE",
  "EXPO_PROJECT_ID",
  "EXPO_ACCESS_TOKEN",
  "OPENBOT_EXPO_PUSH",
];

function estUneCle(cle: string): cle is CleDeFonctionNonRetenue {
  return (CLES_DES_FONCTIONS_NON_RETENUES as readonly string[]).includes(cle);
}

/**
 * Les clés que l'exploitant a écrites dans `OPENBOT_UPSTREAM_FEATURES`, séparées par des virgules ou
 * des espaces, dans l'ordre de la table. Absente ou vide : aucune.
 *
 * Une clé inconnue refuse le démarrage : c'est une faute de frappe le plus souvent, et la laisser
 * passer garderait fermée, sans le dire, la fonction que l'exploitant voulait rouvrir.
 */
export function clesRouvertes(
  environment: Environment,
): CleDeFonctionNonRetenue[] {
  const ecrites = (environment[VARIABLE_DE_LA_PORTE] ?? "")
    .split(/[\s,]+/)
    .filter((cle) => cle !== "");
  for (const cle of ecrites)
    if (!estUneCle(cle))
      throw new Error(
        `La fonction “${cle}” de ${VARIABLE_DE_LA_PORTE} n'existe pas. Clés admises : ${CLES_DES_FONCTIONS_NON_RETENUES.join(", ")}.`,
      );
  return CLES_DES_FONCTIONS_NON_RETENUES.filter((cle) => ecrites.includes(cle));
}

/** La fonction non retenue dont `nom` est une variable, quand elle vaut `valeur` ; aucune sinon. */
export function fonctionDeLaVariable(
  nom: string,
  valeur: string | undefined,
): CleDeFonctionNonRetenue | undefined {
  return CLES_DES_FONCTIONS_NON_RETENUES.find((cle) => {
    const { variables, quandElleVaut } = FONCTIONS_NON_RETENUES[cle];
    if (
      variables.some((variable) =>
        variable.endsWith("_") ? nom.startsWith(variable) : nom === variable,
      )
    )
      return true;
    return (
      quandElleVaut !== undefined &&
      Object.hasOwn(quandElleVaut, nom) &&
      valeur?.trim() === quandElleVaut[nom]
    );
  });
}

/** Ce que la porte a fait d'un environnement. Des noms seulement, jamais une valeur. */
export type Fermeture = {
  /** Les clés écrites dans `OPENBOT_UPSTREAM_FEATURES`. */
  rouvertes: CleDeFonctionNonRetenue[];
  /** Les variables retirées des fonctions fermées, posées et non vides, triées. */
  variablesNonRetenues: string[];
  /** Les fonctions de ces variables, dans l'ordre de la table. */
  fonctionsFermees: CleDeFonctionNonRetenue[];
  /** Les variables du bureau et du mobile retirées, posées et non vides, triées. */
  variablesDuBureauEtDuMobile: string[];
};

/**
 * Retire de `environment` les variables de chaque fonction non retenue dont la clé n'est pas dans
 * `OPENBOT_UPSTREAM_FEATURES`, et celles du bureau et du mobile, toujours. Lève sur une clé inconnue,
 * avant de rien retirer.
 *
 * Une variable vide est retirée aussi, sans être nommée : elle compte comme absente.
 */
export function fermerLesFonctionsNonRetenues(
  environment: Environment,
): Fermeture {
  const rouvertes = clesRouvertes(environment);
  const variablesNonRetenues: string[] = [];
  const fermees = new Set<CleDeFonctionNonRetenue>();
  const variablesDuBureauEtDuMobile: string[] = [];
  for (const nom of Object.keys(environment).sort()) {
    const valeur = environment[nom];
    const posee = Boolean(valeur?.trim());
    if (VARIABLES_DU_BUREAU_ET_DU_MOBILE.includes(nom)) {
      delete environment[nom];
      if (posee) variablesDuBureauEtDuMobile.push(nom);
      continue;
    }
    const cle = fonctionDeLaVariable(nom, valeur);
    if (cle === undefined || rouvertes.includes(cle)) continue;
    delete environment[nom];
    if (posee) {
      variablesNonRetenues.push(nom);
      fermees.add(cle);
    }
  }
  return {
    rouvertes,
    variablesNonRetenues,
    fonctionsFermees: CLES_DES_FONCTIONS_NON_RETENUES.filter((cle) =>
      fermees.has(cle),
    ),
    variablesDuBureauEtDuMobile,
  };
}

export type AvertissementDeLaPorte = {
  type: "variables-non-retenues-ignorees" | "variables-bureau-mobile-ignorees";
  variables: string[];
  /** Les clés qui rouvriraient ces variables (absent pour le bureau et le mobile, qui n'en ont pas). */
  fonctions?: CleDeFonctionNonRetenue[];
  message: string;
};

/**
 * Les avertissements du démarrage, sur le modèle de celui des variables d'Intelligence
 * (`intelligenceLeftovers`, `config.ts`) : les variables retirées, par leur nom seul.
 */
export function avertissementsDeLaFermeture(
  fermeture: Fermeture,
): AvertissementDeLaPorte[] {
  const avertissements: AvertissementDeLaPorte[] = [];
  if (fermeture.variablesNonRetenues.length > 0)
    avertissements.push({
      type: "variables-non-retenues-ignorees",
      variables: fermeture.variablesNonRetenues,
      fonctions: fermeture.fonctionsFermees,
      message: `Variables ignorées : ${fermeture.variablesNonRetenues.join(", ")}. Ces fonctions ne sont pas prises en charge. ${VARIABLE_DE_LA_PORTE} les rouvre, sans prise en charge (voir docs/configuration.md).`,
    });
  if (fermeture.variablesDuBureauEtDuMobile.length > 0)
    avertissements.push({
      type: "variables-bureau-mobile-ignorees",
      variables: fermeture.variablesDuBureauEtDuMobile,
      message: `Variables ignorées : ${fermeture.variablesDuBureauEtDuMobile.join(", ")}. Elles servent l'application de bureau ou l'application mobile, qui ne sont pas livrées.`,
    });
  return avertissements;
}
