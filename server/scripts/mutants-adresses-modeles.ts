// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #486 : une même valeur de `ANTHROPIC_BASE_URL` ou de `GOOGLE_GENERATIVE_AI_BASE_URL`
 * atteint le même chemin côté serveur et côté `agent-langgraph`, écrite avec ou sans sa version,
 * avec ou sans barre finale.
 *
 * - la règle partagée (`shared/model-address.ts`, `apiAddress`) : la barre finale, la version lue,
 *   la version par défaut de chaque API, la barre de trop avant la version ;
 * - le serveur : l'adresse laissée par le démarrage (`normalizeModelBaseUrls`) et celle des appels
 *   directs à Anthropic (`anthropicMessagesUrl`) ;
 * - le harnais (`agent-langgraph/src/index.ts`) : ce que reçoit chaque bibliothèque ;
 * - et le refus d'une adresse sans hôte (revue de la PR 1023) : la règle (`apiAddressProblem`), le
 *   refus du harnais (`botModelAddress`, derrière un mandataire local qui note toute sortie) et celui
 *   du démarrage du serveur (`loadConfig`).
 *
 *   bun server/scripts/mutants-adresses-modeles.ts         # depuis la racine
 *   bun server/scripts/mutants-adresses-modeles.ts 2 6     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Sans base
 * de données : les suites lancent le vrai harnais et parlent à un faux fournisseur, sur la boucle
 * locale.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const SUITE = "server/tests/adresses-modeles-harnais.test.ts";
const HARNAIS_SANS_ADRESSE = "tests/harnais-sans-adresse.test.ts";
const CONFIG = "server/tests/config.test.ts";

// Les fichiers mutés.
const REGLE = "shared/model-address.ts";
const COPILOT = "server/src/copilot.ts";
const ROUTAGE = "server/src/routing/model.ts";
const HARNAIS = "agent-langgraph/src/index.ts";
const CONFIGURATION = "server/src/config.ts";

const MUTANTS: Mutant[] = [
  {
    name: "règle : la barre finale reste, et `…/v1/` devient `…/v1//v1`",
    group: "règle",
    file: REGLE,
    from: '  const sansBarre = written.trim().replace(/\\/+$/, "");',
    to: "  const sansBarre = written.trim();",
    suites: [SUITE],
  },
  {
    name: "règle : la version écrite n'est plus lue, et `…/v1` devient `…/v1/v1`",
    group: "règle",
    file: REGLE,
    from: "  const lue = final.exec(sansBarre);",
    to: '  const lue = final.exec("");',
    suites: [SUITE],
  },
  {
    name: "règle : la version écrite est remplacée par celle de l'API (Google `v1` part en `v1beta`)",
    group: "règle",
    file: REGLE,
    from: "  const version = lue?.[1] ?? defaut;",
    to: "  const version = defaut;",
    suites: [SUITE],
  },
  {
    name: "règle : Google prend `v1` par défaut au lieu de `v1beta`",
    group: "règle",
    file: REGLE,
    from: '  google: { final: /\\/(v\\d+(?:alpha|beta)?)$/, defaut: "v1beta" },',
    to: '  google: { final: /\\/(v\\d+(?:alpha|beta)?)$/, defaut: "v1" },',
    suites: [SUITE],
  },
  {
    name: "règle : Anthropic lit `/v2` comme une version, que son SDK remplace par `/v1` dans le harnais",
    group: "règle",
    file: REGLE,
    from: '  anthropic: { final: /\\/(v1)$/, defaut: "v1" },',
    to: '  anthropic: { final: /\\/(v\\d+)$/, defaut: "v1" },',
    suites: [SUITE],
  },
  {
    name: "serveur : ANTHROPIC_BASE_URL est laissée telle qu'écrite au démarrage",
    group: "serveur",
    file: COPILOT,
    from: '      environment[key] = apiAddress("anthropic", value).versioned;',
    to: "      environment[key] = value;",
    suites: [SUITE],
  },
  {
    name: "serveur : GOOGLE_GENERATIVE_AI_BASE_URL est laissée telle qu'écrite au démarrage",
    group: "serveur",
    file: COPILOT,
    from: '      environment[key] = apiAddress("google", value).versioned;',
    to: "      environment[key] = value;",
    suites: [SUITE],
  },
  {
    name: "serveur : les appels directs à Anthropic prennent l'adresse écrite sans la lire",
    group: "serveur",
    file: ROUTAGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: '  return `${apiAddress("anthropic", address).versioned}/messages`;',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "  return `${address}/messages`;",
    suites: [SUITE],
  },
  {
    name: "harnais : @langchain/anthropic reçoit l'adresse avec sa version, et part sur `…/v1/v1/messages`",
    group: "harnais",
    file: HARNAIS,
    from: '      anthropicApiUrl: apiAddress("anthropic", BASE_URL).root,',
    to: "      anthropicApiUrl: BASE_URL,",
    suites: [SUITE],
  },
  {
    name: "harnais : @langchain/google-genai reçoit l'adresse avec sa version, et part sur `…/v1beta/v1beta/…`",
    group: "harnais",
    file: HARNAIS,
    from: "      baseUrl: google.root,",
    to: "      baseUrl: BASE_URL,",
    suites: [SUITE],
  },
  {
    name: "harnais : la version de Google n'est plus passée, et `…/v1` écrite part en `v1beta`",
    group: "harnais",
    file: HARNAIS,
    from: "      apiVersion: google.version,\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "règle : la barre de trop avant la version reste dans la racine (`…//v1` diffère d'un côté à l'autre)",
    group: "règle",
    file: REGLE,
    from: '    ? sansBarre.slice(0, -lue[0].length).replace(/\\/+$/, "")',
    to: "    ? sansBarre.slice(0, -lue[0].length)",
    suites: [SUITE],
  },
  {
    name: "refus : le harnais démarre sur une adresse sans hôte, et Google part chez generativelanguage.googleapis.com",
    group: "refus",
    file: REGLE,
    from: "    const problem = apiAddressProblem(id, address);",
    to: "    const problem = null;",
    suites: [HARNAIS_SANS_ADRESSE],
  },
  {
    name: "refus : le serveur démarre sur une adresse d'Anthropic ou de Google sans hôte",
    group: "refus",
    file: CONFIGURATION,
    from: "  if (malformedAddress) throw new Error(malformedAddress);\n",
    to: "",
    suites: [CONFIG],
  },
  {
    name: "refus : une adresse d'un autre protocole qu'http(s) passe",
    group: "refus",
    file: REGLE,
    from: '  if (url.protocol !== "http:" && url.protocol !== "https:")\n    return PAS_UNE_ADRESSE_ENTIERE;\n',
    to: "",
    suites: [SUITE, HARNAIS_SANS_ADRESSE],
  },
  {
    name: "refus : une adresse avec une requête ou un fragment passe",
    group: "refus",
    file: REGLE,
    from: "  if (/[?#]/.test(written))",
    to: "  if (false)",
    suites: [SUITE, HARNAIS_SANS_ADRESSE, CONFIG],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
