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
 * - Escouade (#1016) : ce qui se lance à la main d'un dossier du dépôt (`bun run dev`, `db:migrate`,
 *   un script) est coupé par `telemetry = false` dans le `bunfig.toml` de ce dossier, le seul que Bun
 *   lise ; `bun test`, que ce réglage n'arrête pas, par un script préchargé ;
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

/** Un `bun test` qui dit ce que `getenv(3)` rend, lancé par le test plus bas. */
const FIXTURE = "tests/fixtures/getenv-do-not-track.test.ts";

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

/**
 * Les noms d'une image : tel qu'il est écrit, et la valeur par défaut de `${NOM:-défaut}`, si bien que
 * deux services qui la nomment autrement sont rapprochés.
 */
function nomsDImage(image: string | undefined): string[] {
  if (!image) return [];
  const defaut = /^\$\{[A-Z0-9_]+:?-(.+)\}$/.exec(image)?.[1];
  return defaut ? [image, defaut] : [image];
}

/** Les images que cette composition construit par un Dockerfile qui lance Bun (#1016). */
function imagesBun(
  composition: string,
  services: Record<string, Service>,
): Set<string> {
  return new Set(
    Object.values(services).flatMap((service) => {
      const dockerfile = dockerfileDuService(composition, service);
      return dockerfile && lanceBun(lire(dockerfile))
        ? nomsDImage(service.image)
        : [];
    }),
  );
}

function serviceLanceBun(
  composition: string,
  service: Service,
  services: Record<string, Service>,
): boolean {
  const dockerfile = dockerfileDuService(composition, service);
  if (dockerfile && lanceBun(lire(dockerfile))) return true;
  if (service.image?.startsWith("oven/bun")) return true;
  // Une image construite par un autre service, reprise par son seul nom.
  const construites = imagesBun(composition, services);
  if (nomsDImage(service.image).some((nom) => construites.has(nom)))
    return true;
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
    const services = servicesDe("docker-compose.yml");
    const bun = Object.entries(services)
      .filter(([, service]) =>
        serviceLanceBun("docker-compose.yml", service, services),
      )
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

  test("un service qui reprend par son seul nom une image Bun construite ici est vu comme tel (#1016)", () => {
    const services = servicesDe("docker-compose.yml");
    const image = services.server?.image;
    expect(image).toBeDefined();
    for (const reprise of nomsDImage(image))
      expect({
        reprise,
        bun: serviceLanceBun(
          "docker-compose.yml",
          { image: reprise },
          services,
        ),
      }).toEqual({ reprise, bun: true });
    expect(
      serviceLanceBun(
        "docker-compose.yml",
        { image: "busybox:1.37" },
        services,
      ),
    ).toBe(false);
  });

  // Une image publiée ailleurs : rien ne dit qu'elle lance Bun, et elle le peut (#1016).
  test('docker-compose.yml : DO_NOT_TRACK "1" dans le harnais choisi', () => {
    const harnais = servicesDe("docker-compose.yml")["agent-harness"];
    expect(valeurDans(harnais?.environment, "DO_NOT_TRACK")).toBe("1");
  });

  for (const composition of COMPOSITIONS) {
    test(`${composition} : DO_NOT_TRACK "1" dans chaque service qui lance Bun`, () => {
      const services = servicesDe(composition);
      const manquants = Object.entries(services)
        .filter(([, service]) =>
          serviceLanceBun(composition, service, services),
        )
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
      // Une commande écrite sur plusieurs lignes (`\\` en fin de ligne) se lit d'un tenant.
      const lignes = lignesUtiles(lire(chemin))
        .join("\n")
        .replace(/\\\n/g, " ")
        .split("\n");
      // Exporté, ou écrit dans la commande même qui lance Bun (`env -i … DO_NOT_TRACK=1 … bun`). Sans
      // `export`, l'affectation ne passe pas aux commandes suivantes (#1016).
      const bun = lignes.findLastIndex((ligne) => LANCE_BUN.test(ligne));
      const pose = lignes.findIndex((ligne) =>
        /(^|\s)export\s+DO_NOT_TRACK=1(\s|$)/.test(ligne),
      );
      const dansLaCommande = /(^|\s)DO_NOT_TRACK=1\s[^;&|]*\bbun\b/.test(
        lignes[bun] ?? "",
      );
      expect({
        chemin,
        poseAvantBun: dansLaCommande || (pose !== -1 && pose < bun),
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

describe("ce qui se lance d'un dossier du dépôt (#1016)", () => {
  /** Chaque dossier d'où l'on lance Bun : ceux qui ont un `package.json`, racine comprise. */
  const DOSSIERS = SUIVIS.filter((chemin) =>
    /(^|\/)package\.json$/.test(chemin),
  ).map((chemin) => dirname(chemin));

  test("les dossiers se lisent", () => {
    expect(DOSSIERS).toContain(".");
    expect(DOSSIERS).toContain("server");
    expect(DOSSIERS).toContain("agent-computer");
  });

  for (const dossier of DOSSIERS) {
    test(`${dossier}/bunfig.toml : telemetry = false, et le script des tests`, () => {
      const chemin = normalize(join(dossier, "bunfig.toml"));
      expect(SUIVIS).toContain(chemin);
      const lu = Bun.TOML.parse(lire(chemin)) as {
        telemetry?: unknown;
        test?: { preload?: string[] };
      };
      const precharges = (lu.test?.preload ?? []).map((script) =>
        normalize(join(dossier, script)),
      );
      expect({
        dossier,
        telemetry: lu.telemetry,
        // Les exemples se copient hors du dépôt : ils n'ont pas de test, et rien à précharger.
        tests:
          dossier.startsWith("examples/") ||
          precharges.includes("scripts/sans-rapport-de-plantage.ts") ||
          precharges.includes("server/scripts/test-preload.ts"),
      }).toEqual({ dossier, telemetry: false, tests: true });
    });
  }

  test("dans bun test, la bibliothèque C lit DO_NOT_TRACK=1, comme Bun au moment d'un plantage", () => {
    // Lu dans un `bun test` à part, lancé sans la variable : celui-ci peut l'avoir reçue.
    const environnement = { PATH: process.env.PATH ?? "", HOME: "/nulle-part" };
    for (const dossier of ["", "server", "worker"]) {
      const lu = Bun.spawnSync(
        [process.execPath, "test", join(RACINE, FIXTURE)],
        {
          cwd: join(RACINE, dossier),
          env: environnement,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const sortie = lu.stdout.toString() + lu.stderr.toString();
      expect({ dossier, lu: /GETENV (\S+)/.exec(sortie)?.[1] }).toEqual({
        dossier,
        lu: "1",
      });
    }
  }, 30_000);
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
