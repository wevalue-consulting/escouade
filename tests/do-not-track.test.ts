// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#994) : aucun processus Bun d'Escouade n'envoie de rapport de plantage à bun.report.
 *
 * Bun décide d'envoyer le rapport au moment du plantage (`is_reporting_enabled`, dans
 * `src/crash_handler/lib.rs` de Bun 1.4.3) : il lit `DO_NOT_TRACK` par `getenv(3)`, donc dans
 * l'environnement que le processus a reçu à son lancement. Une écriture dans `process.env` n'y arrive
 * pas : celle de `server/src/sovereign-defaults.ts` ne ferme rien pour Bun. `DO_NOT_TRACK=1` doit
 * donc être posé là où chaque processus Bun est lancé. Ce test le lit dans les fichiers, sans Docker :
 *
 * - chaque Dockerfile qui lance Bun porte `ENV DO_NOT_TRACK=1` dans sa dernière étape, celle qui
 *   devient l'image : il vaut pour tout processus de l'image, contrôle de santé et ordinateurs du
 *   superviseur compris, et pour un service ajouté plus tard ;
 * - chaque service d'une composition qui lance Bun l'a dans son `environment`, écrit `"1"` en dur :
 *   il l'emporte sur un `env_file` (`.env`, `egress.env`) et sur une image publiée avant #994 ;
 * - dans l'image tout-en-un, chaque script s6 qui lance Bun le pose avant de le lancer ;
 * - `scripts/start.sh` l'exporte avant son premier `bun` ;
 * - un chart Helm, s'il en revient un (le dernier a été retiré par #105), le pose aussi.
 *
 * Nulle part `DO_NOT_TRACK` ne vaut autre chose que `1`. Les compositions de `tests/fixtures/` sont
 * des bancs que lancent des tests, pas des déploiements : elles ne sont pas lues.
 *
 * Mutants : `server/scripts/mutants-rapports-plantage.ts`.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { parse } from "yaml";

const RACINE = join(import.meta.dir, "..");

/** L'arbre suivi par git : un fichier ajouté plus tard est lu sans toucher à ce test. */
const SUIVIS = execFileSync("git", ["ls-files", "-z"], {
  cwd: RACINE,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
}).split("\0");

const lire = (chemin: string) => readFileSync(join(RACINE, chemin), "utf8");

/** Les lignes d'un Dockerfile ou d'un script shell, sans les commentaires. */
const lignesUtiles = (texte: string) =>
  texte.split("\n").filter((ligne) => !/^\s*#/.test(ligne));

/** `bun` comme mot : `FROM oven/bun`, `RUN bun install`, `CMD ["bun", …]`, `/usr/local/bin/bun`. */
const LANCE_BUN = /\bbun\b/;

function lanceBun(dockerfile: string): boolean {
  return lignesUtiles(dockerfile).some((ligne) => LANCE_BUN.test(ligne));
}

/** Le texte de la dernière étape : de la dernière ligne `FROM` à la fin. */
function derniereEtape(dockerfile: string): string {
  const lignes = lignesUtiles(dockerfile);
  const debut = lignes.findLastIndex((ligne) => /^FROM\s/i.test(ligne));
  return lignes.slice(Math.max(debut, 0)).join("\n");
}

/** Chaque mention de DO_NOT_TRACK hors commentaire qui ne le pose pas à 1. */
function autresValeurs(texte: string): string[] {
  return lignesUtiles(texte).filter(
    (ligne) =>
      /DO_NOT_TRACK/.test(ligne) &&
      !/DO_NOT_TRACK(=1|: "1")(\s|$|")/.test(ligne),
  );
}

const DOCKERFILES = SUIVIS.filter((chemin) =>
  /(^|\/)Dockerfile[^/]*$/.test(chemin),
);

describe("les images qui lancent Bun (#994)", () => {
  test("les Dockerfile du dépôt se lisent", () => {
    // Une liste vide passerait tout le reste sans rien vérifier.
    expect(DOCKERFILES).toContain("server/Dockerfile");
    expect(DOCKERFILES).toContain("Dockerfile");
    expect(DOCKERFILES).toContain("agent-computer/Dockerfile");
  });

  for (const chemin of DOCKERFILES) {
    test(`${chemin} : ENV DO_NOT_TRACK=1 dans l'étape qui devient l'image`, () => {
      const texte = lire(chemin);
      if (!lanceBun(texte)) return;
      expect({
        chemin,
        pose: /^ENV DO_NOT_TRACK=1$/m.test(derniereEtape(texte)),
        autresValeurs: autresValeurs(texte),
      }).toEqual({ chemin, pose: true, autresValeurs: [] });
    });
  }
});

type Service = {
  build?: string | { context?: string; dockerfile?: string };
  image?: string;
  command?: unknown;
  entrypoint?: unknown;
  healthcheck?: { test?: unknown };
  environment?: Record<string, unknown> | string[];
};

/** Les compositions suivies : un fichier YAML qui déclare des `services`, hors bancs de test. */
const COMPOSITIONS = SUIVIS.filter(
  (chemin) =>
    /\.ya?ml$/.test(chemin) &&
    !chemin.startsWith(".github/") &&
    !/(^|\/)tests\/fixtures\//.test(chemin) &&
    /^services:/m.test(lire(chemin)),
);

/** Le Dockerfile d'un service construit ici, relatif à la racine. */
function dockerfileDuService(
  composition: string,
  service: Service,
): string | undefined {
  if (!service.build) return undefined;
  const contexte =
    typeof service.build === "string"
      ? service.build
      : (service.build.context ?? ".");
  const fichier =
    typeof service.build === "string"
      ? "Dockerfile"
      : (service.build.dockerfile ?? "Dockerfile");
  return normalize(join(dirname(composition), contexte, fichier));
}

function serviceLanceBun(composition: string, service: Service): boolean {
  const dockerfile = dockerfileDuService(composition, service);
  if (dockerfile && lanceBun(lire(dockerfile))) return true;
  if (service.image?.startsWith("oven/bun")) return true;
  return LANCE_BUN.test(
    JSON.stringify([
      service.command,
      service.entrypoint,
      service.healthcheck?.test,
    ]),
  );
}

/**
 * Les services d'une composition. `logLevel: "error"` : les étiquettes de Compose (`!reset`,
 * `!override`) n'ont pas de sens pour l'analyseur YAML, qui les signalerait sans rien changer ici.
 */
function servicesDe(composition: string): Record<string, Service> {
  const lu = parse(lire(composition), { logLevel: "error" }) as {
    services?: Record<string, Service>;
  } | null;
  return lu?.services ?? {};
}

function valeurDans(environment: Service["environment"], nom: string): unknown {
  if (Array.isArray(environment)) {
    const ligne = environment.find((each) => each.startsWith(`${nom}=`));
    return ligne?.slice(nom.length + 1);
  }
  return environment?.[nom];
}

describe("les services des compositions qui lancent Bun (#994)", () => {
  test("les compositions du dépôt se lisent", () => {
    expect(COMPOSITIONS).toContain("docker-compose.yml");
    expect(COMPOSITIONS).toContain("docker/judilibre/compose.yaml");
  });

  test("docker-compose.yml : chaque service Bun est vu comme tel", () => {
    // Le repérage lui-même : une règle qui ne verrait aucun service passerait sans rien vérifier.
    const bun = Object.entries(servicesDe("docker-compose.yml"))
      .filter(([, service]) => serviceLanceBun("docker-compose.yml", service))
      .map(([nom]) => nom)
      .sort();
    expect(bun).toEqual([
      "agent-bot",
      "agent-computer",
      "agent-langgraph",
      "migrate",
      "server",
      "sortie",
      "supervisor",
      "worker",
    ]);
  });

  for (const composition of COMPOSITIONS) {
    test(`${composition} : DO_NOT_TRACK "1" dans chaque service qui lance Bun`, () => {
      const services = servicesDe(composition);
      const manquants = Object.entries(services)
        .filter(([, service]) => serviceLanceBun(composition, service))
        .filter(
          ([, service]) =>
            valeurDans(service.environment, "DO_NOT_TRACK") !== "1",
        )
        .map(([nom]) => nom);
      const autres = Object.entries(services)
        .filter(([, service]) => {
          const valeur = valeurDans(service.environment, "DO_NOT_TRACK");
          return valeur !== undefined && valeur !== "1";
        })
        .map(([nom]) => nom);
      expect({ composition, manquants, autres }).toEqual({
        composition,
        manquants: [],
        autres: [],
      });
    });
  }
});

describe("l'image tout-en-un (#994)", () => {
  const S6 = SUIVIS.filter(
    (chemin) =>
      chemin.startsWith("docker/s6/") &&
      LANCE_BUN.test(lignesUtiles(lire(chemin)).join("\n")),
  );

  test("les scripts s6 qui lancent Bun se lisent", () => {
    expect(S6.sort()).toEqual([
      "docker/s6/s6-rc.d/api/run",
      "docker/s6/s6-rc.d/computer/run",
      "docker/s6/scripts/migrate.sh",
      "docker/s6/scripts/separate-workspaces.sh",
    ]);
  });

  for (const chemin of S6) {
    test(`${chemin} : DO_NOT_TRACK=1 posé avant de lancer Bun`, () => {
      const lignes = lignesUtiles(lire(chemin));
      const pose = lignes.findIndex((ligne) =>
        /(^|\s)(export\s+)?DO_NOT_TRACK=1(\s|$)/.test(ligne),
      );
      const bun = lignes.findLastIndex((ligne) => LANCE_BUN.test(ligne));
      expect({
        chemin,
        poseAvantBun: pose !== -1 && pose < bun,
        autresValeurs: autresValeurs(lire(chemin)),
      }).toEqual({ chemin, poseAvantBun: true, autresValeurs: [] });
    });
  }
});

test("scripts/start.sh exporte DO_NOT_TRACK=1 avant son premier bun (#994)", () => {
  const lignes = lignesUtiles(lire("scripts/start.sh"));
  const exporte = lignes.findIndex((ligne) =>
    /^export DO_NOT_TRACK=1$/.test(ligne.trim()),
  );
  const premierBun = lignes.findIndex((ligne) => LANCE_BUN.test(ligne));
  expect(exporte).toBeGreaterThan(-1);
  expect(exporte).toBeLessThan(premierBun);
  expect(autresValeurs(lire("scripts/start.sh"))).toEqual([]);
});

test("un chart Helm, s'il en revient un, pose DO_NOT_TRACK=1 (#994, #105)", () => {
  const charts = SUIVIS.filter((chemin) =>
    /(^|\/)Chart\.yaml$/.test(chemin),
  ).map((chemin) => dirname(chemin));
  for (const chart of charts) {
    const textes = SUIVIS.filter((chemin) => chemin.startsWith(`${chart}/`))
      .map(lire)
      .join("\n");
    expect({
      chart,
      pose: /name:\s*DO_NOT_TRACK\s*\n\s*value:\s*"1"/.test(textes),
    }).toEqual({ chart, pose: true });
  }
});
