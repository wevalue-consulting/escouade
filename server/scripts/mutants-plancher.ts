// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du refus des noms du réseau interne dans la navigation d'un collègue IA (#63) : la
 * reconnaissance d'un nom interne (`isInternalName`) et du SearXNG du déploiement (`isServiceHost`,
 * `computer/target.ts`, sur la règle `isServiceName` ; ces deux règles sont écrites dans le filtre du
 * poste, `agent-computer/src/egress.ts`, depuis #112), la garde du client qui les applique avant d'appeler le poste
 * (`computer/client.ts`), le gateway qui lui passe la politique réseau et le SearXNG
 * (`computer/gateway.ts`), et le branchement de `index.ts` (`computer/bot-navigation.ts`).
 *
 *   cd server && bun scripts/mutants-plancher.ts
 *
 * Suites unitaires seulement, sans base. Chaque mutant modifie un ou plusieurs passages d'un fichier,
 * lance la suite qui doit le tenir, puis remet le fichier tel qu'il était, quoi qu'il arrive
 * (`finally`). Un mutant est tué quand la suite échoue. Le script sort en erreur si la suite échoue
 * sans mutant, si un texte à muter n'apparaît pas exactement une fois, ou si un mutant survit.
 *
 * Non couvert ici : la ligne de `index.ts` qui passe `computerNavigationOptions` au gateway et à la
 * poussée des politiques (la racine de composition, sans test unitaire). La retirer ne rouvre rien
 * pour les noms internes (sans politique connue, ils sont refusés), mais rouvrirait SearXNG à un
 * collègue IA sous « tout autoriser » s'il n'est pas lui-même un nom interne.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  avecLeFichierMute,
  bilanDesMutants,
  type Jugement,
  jugerLeLancement,
  lancerSuite,
  ligneDuJugement,
  mutantsDemandes,
  sansEchec,
  verifierLesTextes,
} from "./support/mutants";

const ROOT = join(import.meta.dir, "..", "..");

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
};

const TARGET = "server/src/computer/target.ts";
// Escouade (#112) : `isInternalName` et la règle du nom d'un service (`isServiceName`) sont écrites
// dans le filtre du poste, que `target.ts` importe.
const EGRESS = "agent-computer/src/egress.ts";
const CLIENT = "server/src/computer/client.ts";
const GATEWAY = "server/src/computer/gateway.ts";
const WIRING = "server/src/computer/bot-navigation.ts";
const SUITE = "tests/computer-internal-name.test.ts";

const one = (from: string, to: string) => [[from, to]] as const;

const withoutSuffix = (suffix: string) => one(`\n  "${suffix}",\n`, "\n");

const DOMAIN_VERDICT =
  "return !egressDecision(policy, address.hostname, port).allowed;";

const MUTANTS: Mutant[] = [
  {
    name: "nom : un nom à un seul mot (`searxng`) n'est plus interne",
    file: EGRESS,
    edits: one(
      'if (name.split(".").filter(Boolean).length < 2) return true;',
      "",
    ),
  },
  {
    name: "nom : un point devant (`.searxng`) compte pour un mot",
    file: EGRESS,
    edits: one(
      'if (name.split(".").filter(Boolean).length < 2) return true;',
      'if (name.split(".").length < 2) return true;',
    ),
  },
  ...[".local", ".svc", ".internal", ".lan", ".home.arpa", ".localdomain"].map(
    (suffix): Mutant => ({
      name: `nom : \`${suffix}\` n'est plus interne`,
      file: EGRESS,
      edits: withoutSuffix(suffix),
    }),
  ),
  {
    name: "nom : sans forme canonique, `erp.internal.` (point final) passe",
    file: EGRESS,
    edits: one(
      "const name = canonicalName(hostname);\n  if (name.includes",
      "const name = hostname;\n  if (name.includes",
    ),
  },
  {
    name: "nom : une adresse IPv6 est prise pour un nom interne",
    file: EGRESS,
    edits: one('if (name.includes(":")) return false;', ""),
  },
  {
    name: "SearXNG : un nom en dessous (`www.searxng`) n'est plus le SearXNG",
    file: EGRESS,
    edits: one(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du source, tel qu'il est écrit.
      "if (name === service || name.endsWith(`.${service}`)) return true;",
      "if (name === service) return true;",
    ),
  },
  {
    name: "SearXNG : sans forme canonique, l'IPv6 mappée de son adresse passe",
    file: TARGET,
    edits: one(
      "const name = canonicalHostname(hostname.toLowerCase());\n  return isServiceName(name, service);",
      "const name = hostname;\n  return isServiceName(name, service);",
    ),
  },
  {
    name: "SearXNG : `SEARXNG_URL` n'est plus mise en forme",
    file: TARGET,
    edits: one(
      "service = canonicalHostname(new URL(serviceUrl).hostname.toLowerCase());",
      "service = new URL(serviceUrl).hostname;",
    ),
  },
  {
    name: "SearXNG : ses autres noms internes (même premier mot) ne sont plus refusés",
    file: EGRESS,
    edits: one(
      'return isInternalName(name) && name.split(".").filter(Boolean)[0] === label;',
      "return false;",
    ),
  },
  {
    name: "SearXNG : un nom public qui commence par le même mot est refusé",
    file: EGRESS,
    edits: one(
      'return isInternalName(name) && name.split(".").filter(Boolean)[0] === label;',
      'return name.split(".").filter(Boolean)[0] === label;',
    ),
  },
  {
    name: "SearXNG : la navigation ne refuse plus le SearXNG du déploiement",
    file: CLIENT,
    edits: one(
      "throw new NavigationRefusedError(SEARCH_SERVICE_REFUSAL);",
      "void SEARCH_SERVICE_REFUSAL;",
    ),
  },
  {
    name: "garde : la navigation n'applique plus le refus des noms internes",
    file: CLIENT,
    edits: one(
      "throw new NavigationRefusedError(internalNameRefusal());",
      "void internalNameRefusal;",
    ),
  },
  {
    name: "garde : « tout autoriser » laisse passer un nom interne",
    file: CLIENT,
    edits: one(
      'if (!policy || policy.mode === "allow_all") return true;',
      "if (!policy) return true;",
    ),
  },
  {
    name: "garde : le mode seul ouvre un nom interne (règle de plage, deny_all, nom non listé)",
    file: CLIENT,
    edits: one(DOMAIN_VERDICT, "return false;"),
  },
  {
    name: "garde : une règle de domaine n'ouvre plus rien",
    file: CLIENT,
    edits: one(DOMAIN_VERDICT, "return true;"),
  },
  {
    name: "garde : le port n'est plus celui de l'adresse",
    file: CLIENT,
    edits: one(
      "const port = address.port\n      ? Number(address.port)",
      "const port = address.port\n      ? 8080",
    ),
  },
  {
    name: "garde : le port par défaut de https est celui de http",
    file: CLIENT,
    edits: one(
      'address.protocol === "https:"\n        ? 443',
      'address.protocol === "https:"\n        ? 80',
    ),
  },
  {
    name: "garde : une politique illisible ouvre le nom interne",
    file: CLIENT,
    edits: one(
      "    } catch {\n      policy = undefined;\n    }",
      "    } catch {\n      return false;\n    }",
    ),
  },
  {
    name: "garde : la politique lue est celle de la personne, pas du collègue IA",
    file: CLIENT,
    edits: one(
      'const id = typeof botId === "string" ? botId : botId.botId;',
      'const id = typeof botId === "string" ? botId : (botId.personId ?? botId.botId);',
    ),
  },
  {
    name: "garde : l'option des postes de développement n'ouvre plus un nom interne",
    file: CLIENT,
    edits: one("    if (options.allowPrivateHosts) return false;\n", ""),
  },
  {
    name: "gateway : la politique réseau n'arrive plus au client",
    file: GATEWAY,
    edits: one(
      "    ...(options.networkPolicyFor\n      ? { networkPolicyFor: options.networkPolicyFor }\n      : {}),\n",
      "",
    ),
  },
  {
    name: "gateway : le SearXNG n'arrive plus au client",
    file: GATEWAY,
    edits: one(
      "    ...(options.searchService ? { searchService: options.searchService } : {}),\n",
      "",
    ),
  },
  {
    name: "branchement : tout poste reçoit la politique du navigateur de la personne",
    file: WIRING,
    edits: one("isPersonBrowserId(botId)\n", "true\n"),
  },
  {
    name: "branchement : un collègue IA ne reçoit plus sa politique",
    file: WIRING,
    edits: one(": input.controls()?.policyForBot(botId),", ": undefined,"),
  },
  {
    name: "branchement : le SearXNG du déploiement n'est plus donné",
    file: WIRING,
    edits: one(
      "searchService: () => searxngEndpoint(input.environment ?? process.env),",
      "searchService: () => null,",
    ),
  },
  {
    name: "branchement : sans environnement donné (index.ts), `process.env` n'est plus lu",
    file: WIRING,
    edits: one(
      "searxngEndpoint(input.environment ?? process.env)",
      "searxngEndpoint(input.environment ?? {})",
    ),
  },
];

/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function runSuite(): Promise<Jugement> {
  const run = await lancerSuite(["test", SUITE], { cwd: join(ROOT, "server") });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(ROOT, mutant.file),
    edits: mutant.edits,
  })),
);

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

if (!sansEchec(await runSuite())) {
  console.error(`${SUITE} échoue sans mutant : rien à mesurer.`);
  process.exit(1);
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of CHOISIS) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  let mutated = original;
  for (const [from, to] of mutant.edits) {
    const count = mutated.split(from).length - 1;
    if (count !== 1) {
      console.error(
        `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
      );
      process.exit(1);
    }
    mutated = mutated.replace(from, () => to);
  }
  if (mutated === original) {
    console.error(`${mutant.name} : le mutant ne change rien.`);
    process.exit(1);
  }
  const jugement = await avecLeFichierMute(path, original, mutated, runSuite);
  results.push({ name: `${mutant.n}. ${mutant.name}`, jugement });
}

for (const { name, jugement } of results) {
  console.log(ligneDuJugement(jugement, name));
}
process.exit(bilanDesMutants(results.map((result) => result.jugement.verdict)));
