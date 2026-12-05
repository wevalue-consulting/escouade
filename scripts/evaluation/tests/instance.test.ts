// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `instance.sh` contre un faux `docker` posé en tête du PATH : il note chaque appel (arguments et
 * contenu des fichiers `--env-file`) et joue une instance qui démarre. Rien ne démarre pour de vrai.
 */

const CLE = "sk-faux-secret-0123456789abcdef";
const SCRIPT = join(import.meta.dir, "..", "instance.sh");

const FAUX_DOCKER = `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const fichiers = {};
args.forEach((a, i) => {
  if (a === "--env-file") fichiers[args[i + 1]] = readFileSync(args[i + 1], "utf8");
});
appendFileSync(process.env.FAUX_DOCKER_JOURNAL, JSON.stringify({ args, fichiers }) + "\\n");
const nom = args[args.indexOf("--name") + 1] ?? "";
const env = process.env;
if (args[0] === "image" && args[1] === "inspect") {
  if (env.FAUX_DOCKER_SANS_IMAGE) process.exit(1);
  if (args.includes("-f")) console.log("PATH=/usr/bin\\nOPENBOT_BUILD_COMMIT=abc1234");
  process.exit(0);
}
if (args[0] === "inspect" && args.join(" ").includes("Health")) { console.log("healthy"); process.exit(0); }
if (args[0] === "inspect" && args.join(" ").includes("Running")) { console.log("true"); process.exit(0); }
if (args[0] === "logs") { console.log("2026-12-05T20:00:00Z démarrage"); process.exit(0); }
if (args[0] === "run" && nom.endsWith("-migration")) process.exit(Number(env.FAUX_DOCKER_MIGRATION ?? 0));
if (args[0] === "run" && nom.endsWith("-lanceur")) {
  if (env.FAUX_DOCKER_LANCEUR_DORT) await Bun.sleep(Number(env.FAUX_DOCKER_LANCEUR_DORT));
  process.exit(Number(env.FAUX_DOCKER_LANCEUR ?? 0));
}
if (args[0] === "run" || args[0] === "create") console.log("0123456789ab");
process.exit(0);
`;

const dossiers: string[] = [];
afterAll(() => {
  for (const d of dossiers) rmSync(d, { recursive: true, force: true });
});

type Appel = { args: string[]; fichiers: Record<string, string> };

/** Un dépôt minimal autour d'une copie du script, le faux docker, la clé et les réglages. */
function preparer(options: { modeDeLaCle?: number; reglages?: string } = {}) {
  const racine = mkdtempSync(join(tmpdir(), "instance-sh-"));
  dossiers.push(racine);
  mkdirSync(join(racine, "depot", "scripts", "evaluation"), {
    recursive: true,
  });
  mkdirSync(join(racine, "depot", "evaluation", "paquet-pari"), {
    recursive: true,
  });
  copyFileSync(
    SCRIPT,
    join(racine, "depot", "scripts", "evaluation", "instance.sh"),
  );
  writeFileSync(
    join(racine, "depot", "scripts", "evaluation", "lancer.ts"),
    "",
  );
  mkdirSync(join(racine, "bin"));
  writeFileSync(join(racine, "bin", "faux-docker.mjs"), FAUX_DOCKER);
  writeFileSync(
    join(racine, "bin", "docker"),
    '#!/usr/bin/env bash\nexec bun "$(dirname "$0")/faux-docker.mjs" "$@"\n',
  );
  chmodSync(join(racine, "bin", "docker"), 0o755);
  mkdirSync(join(racine, "tmp"));
  const cle = join(racine, "cle.env");
  writeFileSync(cle, `OPENAI_API_KEY=${CLE}\n`);
  chmodSync(cle, options.modeDeLaCle ?? 0o600);
  const reglages = join(racine, "reglages.env");
  writeFileSync(
    reglages,
    options.reglages ??
      [
        "# Les réglages de l'instance en service",
        "BOT_PROVIDER=openai",
        'BOT_MODEL="modele-essai"',
        "OPENAI_BASE_URL='https://api.fournisseur.test/v1'",
        "COPILOTKIT_OPENAI_API=chat",
        "BETTER_AUTH_SECRET=reglage-secret-a-ecarter",
        "OPENBOT_PUBLIC_URL=https://escouade.exemple.test",
        "",
        "OIDC_CLIENT_SECRET=oidc-secret-a-ecarter",
      ].join("\n"),
  );
  return { racine, cle, reglages, resultats: join(racine, "resultats") };
}

function lancer(
  ici: ReturnType<typeof preparer>,
  extra: string[] = ["--", "--pilote"],
  env: Record<string, string> = {},
) {
  const journal = join(ici.racine, "docker.jsonl");
  writeFileSync(journal, "");
  const resultat = Bun.spawnSync(
    [
      "bash",
      join(ici.racine, "depot", "scripts", "evaluation", "instance.sh"),
      "--image",
      "escouade:essai",
      "--cle",
      ici.cle,
      "--reglages",
      ici.reglages,
      "--resultats",
      ici.resultats,
      "--plafond",
      "40",
      "--prix",
      "2,8,0.2",
      "--prix-source",
      "essai",
      ...extra,
    ],
    {
      env: {
        ...process.env,
        PATH: `${join(ici.racine, "bin")}:${process.env.PATH}`,
        TMPDIR: join(ici.racine, "tmp"),
        FAUX_DOCKER_JOURNAL: journal,
        ...env,
      },
    },
  );
  const appels = readFileSync(journal, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Appel);
  return {
    code: resultat.exitCode,
    sortie: resultat.stdout.toString(),
    erreur: resultat.stderr.toString(),
    appels,
  };
}

/** L'appel `run` ou `create` du conteneur dont le nom finit par `fin`. */
function conteneur(appels: Appel[], fin: string): Appel {
  const trouve = appels.find(
    (a) =>
      (a.args[0] === "run" || a.args[0] === "create") &&
      (a.args[a.args.indexOf("--name") + 1] ?? "").endsWith(fin),
  );
  if (!trouve) throw new Error(`pas de conteneur ${fin}`);
  return trouve;
}

function valeur(appel: Appel, option: string): string | undefined {
  const i = appel.args.indexOf(option);
  return i < 0 ? undefined : appel.args[i + 1];
}

describe("instance.sh", () => {
  test("une instance à elle, bornée, avec un réseau à elle et aucun volume nommé", () => {
    const ici = preparer();
    const { code, appels, erreur } = lancer(ici);
    expect([code, erreur]).toEqual([0, expect.any(String)]);

    const pg = conteneur(appels, "-pg");
    const app = conteneur(appels, "-escouade");
    const migration = conteneur(appels, "-migration");
    const lanceur = conteneur(appels, "-lanceur");
    const id = valeur(pg, "--name")?.replace(/-pg$/, "") ?? "";
    expect(id).toMatch(/^escouade-eval-\d{14}-\d+$/);

    // Les bornes.
    expect([valeur(pg, "--memory"), valeur(pg, "--memory-swap")]).toEqual([
      "1024m",
      "1024m",
    ]);
    expect([
      valeur(app, "--memory"),
      valeur(app, "--memory-swap"),
      valeur(app, "--cpus"),
    ]).toEqual(["2560m", "2560m", "2"]);
    expect([
      valeur(lanceur, "--memory"),
      valeur(lanceur, "--memory-swap"),
    ]).toEqual(["512m", "512m"]);
    for (const c of [pg, app, migration, lanceur]) {
      expect(valeur(c, "--oom-score-adj")).toBe("500");
      expect(valeur(c, "--cpu-shares")).toBe("512");
      expect(valeur(c, "--name")?.startsWith(`${id}-`)).toBe(true);
      expect(c.args).not.toContain("-p");
      expect(c.args).not.toContain("--publish");
      expect(c.args).not.toContain("--volumes-from");
      // Chaque montage part d'un chemin : jamais un volume nommé, partagé ou non.
      c.args.forEach((a, i) => {
        if (a === "-v" || a === "--volume")
          expect(c.args[i + 1]?.startsWith("/")).toBe(true);
        if (a === "--mount") throw new Error("--mount inattendu");
      });
    }
    expect(valeur(pg, "--tmpfs")).toStartWith("/var/lib/postgresql/data");

    // Les réseaux : un interne pour la base et l'instance, un de sortie pour l'instance seule.
    const reseaux = appels
      .filter((a) => a.args[0] === "network" && a.args[1] === "create")
      .map((a) => a.args.slice(2));
    expect(reseaux).toEqual([["--internal", id], [`${id}-sortie`]]);
    expect(valeur(pg, "--network")).toBe(id);
    expect(valeur(app, "--network")).toBe(id);
    expect(
      appels.some(
        (a) =>
          a.args.join(" ") === `network connect ${id}-sortie ${id}-escouade`,
      ),
    ).toBe(true);
    expect(valeur(lanceur, "--network")).toBe(`container:${id}-escouade`);

    // Le lanceur : l'image, ses sources et le paquet en lecture, les résultats, le journal en lecture.
    expect(lanceur.args).toContain(
      `${ici.racine}/depot/scripts/evaluation:/app/scripts/evaluation:ro`,
    );
    expect(lanceur.args).toContain(
      `${ici.racine}/depot/evaluation:/app/evaluation:ro`,
    );
    expect(app.args).toContain(
      `${ici.racine}/depot/evaluation/paquet-pari:/tenant:ro`,
    );
    expect(lanceur.args.slice(lanceur.args.indexOf("escouade:essai"))).toEqual([
      "escouade:essai",
      "/app/scripts/evaluation/lancer.ts",
      "--resultats",
      "/resultats",
      "--plafond",
      "40",
      "--prix",
      "2,8,0.2",
      "--prix-source",
      "essai",
      "--pilote",
    ]);
  });

  test("la clé passe par --env-file au seul conteneur d'Escouade, jamais en argument ni au lanceur", () => {
    const ici = preparer();
    const { code, appels, sortie, erreur } = lancer(ici);
    expect(code).toBe(0);
    const app = conteneur(appels, "-escouade");
    const avecLaCle = appels.filter((a) =>
      Object.keys(a.fichiers).includes(ici.cle),
    );
    expect(avecLaCle).toEqual([app]);
    for (const appel of appels) expect(appel.args.join(" ")).not.toContain(CLE);
    expect(sortie + erreur).not.toContain(CLE);
    // Le fichier de l'instance passe en dernier : ses réglages ont le dernier mot.
    const fichiers = app.args.flatMap((a, i) =>
      a === "--env-file" ? [app.args[i + 1] ?? ""] : [],
    );
    expect(fichiers[1]).toBe(ici.cle);
    const instance = app.fichiers[fichiers[2] ?? ""] ?? "";
    expect(instance).toContain("OPENBOT_SINGLE_USER=true");
    expect(instance).toMatch(/^KEY_ENCRYPTION_KEY=.{40,}$/m);
    // 40 $ au prix plein de l'entrée, 2 $ par million : 20 000 000 jetons sur 24 heures.
    expect(instance).toContain("BOT_DAILY_TOKEN_BUDGET=20000000\n");
    // Le lanceur ne reçoit ni la clé ni la clé de chiffrement de l'instance.
    const lanceur = conteneur(appels, "-lanceur");
    const sonEnvironnement = Object.values(lanceur.fichiers).join("\n");
    expect(sonEnvironnement).not.toContain(CLE);
    expect(sonEnvironnement).not.toContain("KEY_ENCRYPTION_KEY");
    expect(sonEnvironnement).toContain("EVALUATION_COMMIT=abc1234");
    expect(sonEnvironnement).toContain("EVALUATION_MODELE=modele-essai");
    expect(sonEnvironnement).toContain(
      "EVALUATION_FOURNISSEUR=openai (api.fournisseur.test)",
    );
  });

  test("des réglages de l'instance en service, seuls ceux du modèle passent ; les écartés sont nommés, jamais leur valeur", () => {
    const ici = preparer();
    const { appels, erreur } = lancer(ici);
    const app = conteneur(appels, "-escouade");
    const fichiers = app.args.flatMap((a, i) =>
      a === "--env-file" ? [app.args[i + 1] ?? ""] : [],
    );
    expect(app.fichiers[fichiers[0] ?? ""]).toBe(
      "BOT_PROVIDER=openai\nBOT_MODEL=modele-essai\nOPENAI_BASE_URL=https://api.fournisseur.test/v1\nCOPILOTKIT_OPENAI_API=chat\n",
    );
    expect(erreur).toContain(
      "BETTER_AUTH_SECRET OPENBOT_PUBLIC_URL OIDC_CLIENT_SECRET",
    );
    expect(erreur).not.toContain("reglage-secret-a-ecarter");
    expect(erreur).not.toContain("oidc-secret-a-ecarter");
  });

  test("le lanceur échoue : tout est détruit, et son code ressort", () => {
    const ici = preparer();
    const { code, appels } = lancer(ici, ["--", "--pilote"], {
      FAUX_DOCKER_LANCEUR: "3",
    });
    expect(code).toBe(3);
    const id =
      valeur(conteneur(appels, "-pg"), "--name")?.replace(/-pg$/, "") ?? "";
    const fin = appels
      .slice(
        appels.findIndex((a) => valeur(a, "--name") === `${id}-lanceur`) + 1,
      )
      .filter((a) => a.args[0] !== "logs");
    expect(fin.map((a) => a.args.join(" "))).toEqual([
      `rm -f -v ${id}-lanceur ${id}-escouade ${id}-migration ${id}-pg`,
      `network rm ${id} ${id}-sortie`,
    ]);
    // Les fichiers de travail (mot de passe de la base, clé de chiffrement) sont retirés.
    expect(readdirSync(join(ici.racine, "tmp"))).toEqual([]);
  });

  test("un arrêt pendant la série détruit tout aussitôt, sans attendre la fin du lanceur", async () => {
    const ici = preparer();
    const journal = join(ici.racine, "docker.jsonl");
    writeFileSync(journal, "");
    const script = Bun.spawn(
      [
        "bash",
        join(ici.racine, "depot", "scripts", "evaluation", "instance.sh"),
        ...[
          "--image",
          "escouade:essai",
          "--cle",
          ici.cle,
          "--reglages",
          ici.reglages,
        ],
        ...[
          "--resultats",
          ici.resultats,
          "--plafond",
          "40",
          "--prix",
          "2,8,0.2",
        ],
        ...["--prix-source", "essai", "--", "--pilote"],
      ],
      {
        env: {
          ...process.env,
          PATH: `${join(ici.racine, "bin")}:${process.env.PATH}`,
          TMPDIR: join(ici.racine, "tmp"),
          FAUX_DOCKER_JOURNAL: journal,
          // Le lanceur tourne une minute : l'arrêt doit passer avant.
          FAUX_DOCKER_LANCEUR_DORT: "60000",
        },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    const lanceurParti = () =>
      readFileSync(journal, "utf8").includes('-lanceur"');
    for (let i = 0; i < 200 && !lanceurParti(); i += 1) await Bun.sleep(50);
    expect(lanceurParti()).toBe(true);
    const avant = Date.now();
    script.kill("SIGTERM");
    expect(await script.exited).toBe(143);
    expect(Date.now() - avant).toBeLessThan(10_000);
    const appels = readFileSync(journal, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Appel);
    expect(appels.some((a) => a.args[0] === "rm" && a.args[1] === "-f")).toBe(
      true,
    );
    expect(
      appels.some((a) => a.args[0] === "network" && a.args[1] === "rm"),
    ).toBe(true);
    expect(readdirSync(join(ici.racine, "tmp"))).toEqual([]);
  }, 30_000);

  test("les migrations échouent : rien ne reste, code 1", () => {
    const ici = preparer();
    const { code, appels } = lancer(ici, ["--", "--pilote"], {
      FAUX_DOCKER_MIGRATION: "1",
    });
    expect(code).toBe(1);
    expect(appels.some((a) => a.args[0] === "create")).toBe(false);
    expect(appels.at(-2)?.args.slice(0, 2)).toEqual(["rm", "-f"]);
    expect(appels.at(-1)?.args.slice(0, 2)).toEqual(["network", "rm"]);
    expect(readdirSync(join(ici.racine, "tmp"))).toEqual([]);
  });

  test("refusé avant de rien démarrer : clé lisible des autres, options du lanceur mal placées, dossier plein, image absente", () => {
    const cas: [
      string,
      ReturnType<typeof preparer>,
      string[],
      Record<string, string>,
    ][] = [
      ["clé en 0644", preparer({ modeDeLaCle: 0o644 }), ["--", "--pilote"], {}],
      [
        "--plafond après --",
        preparer(),
        ["--", "--pilote", "--plafond", "1000"],
        {},
      ],
      [
        "--resultats après --",
        preparer(),
        ["--", "--resultats", "/ailleurs"],
        {},
      ],
      [
        "image absente",
        preparer(),
        ["--", "--pilote"],
        { FAUX_DOCKER_SANS_IMAGE: "1" },
      ],
      [
        "sans modèle",
        preparer({ reglages: "BOT_PROVIDER=openai\n" }),
        ["--", "--pilote"],
        {},
      ],
    ];
    const plein = preparer();
    mkdirSync(plein.resultats);
    writeFileSync(join(plein.resultats, "serie.json"), "{}");
    cas.push(["dossier plein", plein, ["--", "--pilote"], {}]);
    for (const [nom, ici, extra, env] of cas) {
      const { code, appels, erreur } = lancer(ici, extra, env);
      expect([nom, code]).toEqual([nom, 2]);
      expect([
        nom,
        appels.filter((a) =>
          ["run", "create", "start"].includes(a.args[0] ?? ""),
        ).length,
      ]).toEqual([nom, 0]);
      expect(erreur).toContain("instance.sh");
      expect(
        existsSync(join(ici.racine, "tmp"))
          ? readdirSync(join(ici.racine, "tmp"))
          : [],
      ).toEqual([]);
    }
  });
});
