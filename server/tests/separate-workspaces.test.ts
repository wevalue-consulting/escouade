// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { loadServerConfig } from "../src/config";
import { fermerLesFonctionsNonRetenues } from "../src/fonctions-non-retenues";

/*
 * #26 : dans l'image tout-en-un, un dossier par collègue IA dès que plusieurs personnes se
 * connectent. Le script décide la valeur par défaut, le service `computer` ne l'appelle que si
 * l'exploitant n'a rien posé.
 *
 * #496 : le script ne refait plus la règle. Il demande au serveur sa décision
 * (`server/scripts/mode-une-personne.ts`, qui appelle `modeUnePersonne` de `config.ts`). Ces tests
 * lancent le vrai script, et la vraie commande, avec les chemins de l'image remplacés par ceux du
 * dépôt : `/app/server`, `/usr/local/bin/bun`, le `HOME` de `apiuser`, et un `s6-setuidgid` factice
 * qui lance la commande sans changer d'utilisateur.
 */
const root = `${import.meta.dir}/../..`;
const SERVEUR = `${root}/server`;
const script = `${root}/docker/s6/scripts/separate-workspaces.sh`;
const texte = readFileSync(script, "utf8");
const run = readFileSync(`${root}/docker/s6/s6-rc.d/computer/run`, "utf8");
const apiRun = readFileSync(`${root}/docker/s6/s6-rc.d/api/run`, "utf8");

/** Ce que le script appelle dans l'image, une fois chacun. */
const DANS_L_IMAGE = {
  serveur: "cd /app/server ",
  home: "export HOME=/home/apiuser\n",
  // #994 : reposé avant Bun, comme pour l'API (`tests/do-not-track.test.ts`).
  rapports: "export DO_NOT_TRACK=1\n",
  delai: "timeout -k 5 60 s6-setuidgid",
  commande:
    "s6-setuidgid apiuser /usr/local/bin/bun scripts/mode-une-personne.ts",
};

let dossier = "";
/** Le script, prêt à tourner hors de l'image. */
let prepare = "";

/**
 * Le script dont la commande est remplacée par `bun`, pour les cas où elle échoue, et dont le délai
 * peut être raccourci, pour le cas où elle pend.
 */
function preparer(nom: string, bun: string, delai = "timeout -k 5 60"): string {
  const chemin = join(dossier, nom);
  writeFileSync(
    chemin,
    texte
      .replace(DANS_L_IMAGE.serveur, `cd ${SERVEUR} `)
      .replace(DANS_L_IMAGE.home, `export HOME=${dossier}\n`)
      .replace(DANS_L_IMAGE.delai, `${delai} s6-setuidgid`)
      .replace("/usr/local/bin/bun", bun),
  );
  return chemin;
}

/** Un faux bun : un script shell exécutable. */
function fauxBun(nom: string, corps: string): string {
  const chemin = join(dossier, nom);
  writeFileSync(chemin, `#!/bin/sh\n${corps}`);
  chmodSync(chemin, 0o755);
  return chemin;
}

beforeAll(() => {
  dossier = mkdtempSync(join(tmpdir(), "separate-workspaces-"));
  // Le `s6-setuidgid` factice : il retire l'utilisateur et lance le reste.
  const s6 = join(dossier, "s6-setuidgid");
  writeFileSync(s6, '#!/bin/sh\nshift\nexec "$@"\n');
  chmodSync(s6, 0o755);
  prepare = preparer("separate-workspaces.sh", process.execPath);
});

afterAll(() => {
  if (dossier) rmSync(dossier, { recursive: true, force: true });
});

function environnement(environment: Record<string, string>) {
  return { PATH: `${dossier}:/usr/bin:/bin`, ...environment };
}

function lancer(
  environment: Record<string, string>,
  chemin = prepare,
): { sortie: string; erreurs: string } {
  const result = Bun.spawnSync(["sh", chemin], {
    env: environnement(environment),
  });
  expect(result.exitCode).toBe(0);
  return {
    sortie: result.stdout.toString(),
    erreurs: result.stderr.toString(),
  };
}

function decide(environment: Record<string, string>, chemin = prepare) {
  return lancer(environment, chemin).sortie.trim();
}

/** Le même, sans attendre : la grille en lance plusieurs à la fois. */
async function decideEnParallele(
  environment: Record<string, string>,
): Promise<string> {
  const enfant = Bun.spawn(["sh", prepare], {
    env: environnement(environment),
    stdout: "pipe",
    stderr: "ignore",
  });
  const [sortie, code] = await Promise.all([
    new Response(enfant.stdout).text(),
    enfant.exited,
  ]);
  return code === 0 ? sortie.trim() : `sortie ${code}`;
}

/** Le bloc du service `computer` qui pose la valeur, exécuté seul avec ce script. */
function served(environment: Record<string, string>): string {
  const start = run.indexOf("cd /app/agent-computer");
  const end = run.indexOf("\nset --", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const block = run
    .slice(start, end)
    .replace("cd /app/agent-computer", "")
    .replaceAll(
      "/etc/s6-overlay/scripts/separate-workspaces.sh",
      `sh ${prepare}`,
    );
  const result = Bun.spawnSync(
    ["sh", "-euc", `${block}\nprintf %s "\${COMPUTER_SEPARATE_WORKSPACES}"`],
    { env: environnement(environment) },
  );
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

// Ce qu'il faut à un fournisseur d'identité pour que le serveur démarre.
const SESSION = {
  BETTER_AUTH_SECRET: "un-secret-de-session-assez-long-pour-les-tests",
  BETTER_AUTH_URL: "http://127.0.0.1:3001",
  INITIAL_ADMIN_EMAILS: "admin@escouade.test",
};

const FOURNISSEURS: Record<string, Record<string, string>> = {
  aucun: {},
  proconnect: {
    PROCONNECT_CLIENT_ID: "client",
    PROCONNECT_CLIENT_SECRET: "secret",
    PROCONNECT_DOMAIN: "fca.integ01.dev-agentconnect.fr",
    ...SESSION,
  },
  google: {
    GOOGLE_OAUTH_CLIENT_ID: "client",
    GOOGLE_OAUTH_CLIENT_SECRET: "secret",
    ...SESSION,
  },
  microsoft: {
    MICROSOFT_OAUTH_CLIENT_ID: "client",
    MICROSOFT_OAUTH_CLIENT_SECRET: "secret",
    ...SESSION,
  },
  okta: {
    OKTA_OAUTH_CLIENT_ID: "client",
    OKTA_OAUTH_CLIENT_SECRET: "secret",
    OKTA_OAUTH_ISSUER: "https://exemple.okta.com/oauth2/default",
    ...SESSION,
  },
};

const ORGANISATION = "https://connexion.exemple.fr";

/**
 * L'environnement de l'image (`Dockerfile`), avec ce que l'exploitant écrit pour qu'elle démarre à
 * plusieurs : l'ordinateur partagé accepté (#180) et l'instance comme seul service.
 */
const IMAGE = {
  NODE_ENV: "production",
  OPENBOT_IN_CONTAINER: "true",
  PORT: "3001",
  DATABASE_URL: "postgres://openbot@127.0.0.1:5432/openbot",
  KEY_ENCRYPTION_KEY: "b3BlbmJvdC1wcm9kdWN0aW9uLXRlc3Qta2V5LTMyMzI=",
  AGENT_COMPUTER_URL: "http://127.0.0.1:4100",
  OPENBOT_SHARED_COMPUTER: "true",
  OPENBOT_SERVICES: "instance",
};

/**
 * Ce que le serveur de l'image décide au démarrage : `off` en mode une personne, `on` à plusieurs,
 * `refus` s'il ne démarre pas. L'environnement passe d'abord par la porte des fonctions non retenues,
 * comme dans `sovereign-defaults.ts` : sans sa clé, `OPENBOT_EDITION=personal` est retirée.
 */
function decisionDuServeur(
  environment: Record<string, string>,
): "on" | "off" | "refus" {
  const vu: Record<string, string | undefined> = { ...environment };
  fermerLesFonctionsNonRetenues(vu);
  try {
    return loadServerConfig(vu).singleUser ? "off" : "on";
  } catch {
    return "refus";
  }
}

describe("dossiers séparés par défaut dans l'image tout-en-un", () => {
  test("le script appelle la commande du serveur comme l'image lance l'API", () => {
    for (const passage of Object.values(DANS_L_IMAGE))
      expect(texte.split(passage).length - 1, passage).toBe(1);
    expect(existsSync(`${SERVEUR}/scripts/mode-une-personne.ts`)).toBe(true);
    // Le même dossier, le même utilisateur et le même bun que l'API.
    expect(apiRun).toContain("cd /app/server\n");
    expect(apiRun).toContain("export HOME=/home/apiuser\n");
    expect(apiRun).toContain("s6-setuidgid apiuser /usr/local/bin/bun");
    // Et le serveur entier est dans l'image, ses scripts compris.
    expect(readFileSync(`${root}/Dockerfile`, "utf8")).toContain(
      "\nCOPY server server\n",
    );
  });

  test("plusieurs personnes : séparés sans réglage", () => {
    for (const nom of ["proconnect", "google", "microsoft", "okta"])
      expect(decide(FOURNISSEURS[nom] ?? {}), nom).toBe("on");
    expect(decide({ OPENBOT_ORGANIZATION_AUTH_URL: ORGANISATION })).toBe("on");
  });

  test("une personne seule sans connexion : un seul dossier, comme avant", () => {
    expect(decide({ OPENBOT_SINGLE_USER: "true" })).toBe("off");
    expect(decide({ OPENBOT_SINGLE_USER: " true\n" })).toBe("off");
    expect(decide({ OPENBOT_DEV_NO_AUTH: "true" })).toBe("off");
    expect(decide({ ...IMAGE, OPENBOT_SINGLE_USER: "true" })).toBe("off");
  });

  test("un fournisseur d'identité l'emporte sur le mode une personne", () => {
    for (const nom of ["proconnect", "google", "microsoft", "okta"])
      expect(
        decide({ OPENBOT_SINGLE_USER: "true", ...FOURNISSEURS[nom] }),
        nom,
      ).toBe("on");
  });

  // #496 : le script ne lisait pas l'autorité d'organisation, et coupait la séparation.
  test("une autorité d'organisation : séparés, quelle que soit OPENBOT_SINGLE_USER", () => {
    for (const demande of [
      {},
      { OPENBOT_SINGLE_USER: "true" },
      { OPENBOT_SINGLE_USER: " true\n" },
      { OPENBOT_SINGLE_USER: "false" },
      { OPENBOT_SINGLE_USER: "yes" },
      { OPENBOT_DEV_NO_AUTH: "true" },
      { OPENBOT_SINGLE_USER: "true", OPENBOT_DEV_NO_AUTH: "true" },
    ] as Record<string, string>[]) {
      const avec = { ...demande, OPENBOT_ORGANIZATION_AUTH_URL: ORGANISATION };
      const vu = JSON.stringify(demande);
      expect(decide(avec), vu).toBe("on");
      // Le serveur de l'image démarre, à plusieurs.
      expect(decisionDuServeur({ ...IMAGE, ...avec }), vu).toBe("on");
    }
    // Et le service computer, qui appelle le script, sépare.
    expect(
      served({
        OPENBOT_SINGLE_USER: "true",
        OPENBOT_ORGANIZATION_AUTH_URL: ORGANISATION,
      }),
    ).toBe("on");
  });

  test("une valeur autre que true ne vaut pas mode une personne", () => {
    expect(decide({ OPENBOT_SINGLE_USER: "false" })).toBe("on");
    expect(decide({ OPENBOT_SINGLE_USER: "yes" })).toBe("on");
  });

  describe("dans le doute, séparer (#496)", () => {
    const DOUTE = "ne se lit pas, les dossiers des collègues IA sont séparés";

    test("une identité que le serveur refuserait : séparés, et le journal le dit", () => {
      for (const environment of [
        // Aucune connexion, et personne n'a demandé le mode une personne.
        {},
        // Un fournisseur à moitié configuré.
        { OPENBOT_SINGLE_USER: "true", GOOGLE_OAUTH_CLIENT_ID: "client" },
        { OPENBOT_SINGLE_USER: "true", PROCONNECT_CLIENT_ID: "client" },
        // Une autorité d'organisation que le serveur ne lit pas.
        {
          OPENBOT_SINGLE_USER: "true",
          OPENBOT_ORGANIZATION_AUTH_URL: "http://connexion.exemple.fr",
        },
        // Une personne seule sur une adresse publique.
        {
          OPENBOT_SINGLE_USER: "true",
          OPENBOT_PUBLIC_URL: "https://escouade.exemple.fr",
        },
      ] as Record<string, string>[]) {
        const vu = JSON.stringify(environment);
        const { sortie, erreurs } = lancer(environment);
        expect(sortie, vu).toBe("on\n");
        expect(erreurs, vu).toContain(DOUTE);
        expect(decisionDuServeur({ ...IMAGE, ...environment }), vu).toBe(
          "refus",
        );
      }
    });

    test("une commande absente, en échec ou qui répond autre chose : séparés", () => {
      for (const [nom, bun] of [
        ["absente", join(dossier, "pas-de-bun")],
        ["en échec", "/usr/bin/false"],
        ["autre réponse", "/bin/echo"],
        // Une commande qui répond « une personne » mais sort en erreur ne compte pas non plus.
        [
          "réponse puis échec",
          fauxBun("bun-qui-echoue", "echo une-personne\nexit 1\n"),
        ],
        // Ni une réponse sur plusieurs lignes, même en sortie 0, même si l'une vaut « une-personne » :
        // un module qui écrirait sur la sortie standard ne doit pas couper la séparation.
        [
          "plusieurs lignes",
          fauxBun("bun-bavard", "printf 'bruit\\nune-personne\\n'\nexit 0\n"),
        ],
        [
          "plusieurs lignes, la réponse d'abord",
          fauxBun(
            "bun-bavard-avant",
            "printf 'une-personne\\nbruit\\n'\nexit 0\n",
          ),
        ],
      ] as const) {
        const chemin = preparer(`separate-workspaces-${nom}.sh`, bun);
        const { sortie, erreurs } = lancer(
          { OPENBOT_SINGLE_USER: "true" },
          chemin,
        );
        expect(sortie, nom).toBe("on\n");
        expect(erreurs, nom).toContain(DOUTE);
      }
    });

    test("une commande qui pend : séparés à la fin du délai, et le journal le dit", () => {
      // Sans délai, elle répondrait « une personne » au bout de 20 s : le test dépasserait le sien.
      const lente = fauxBun("bun-lent", "sleep 20\necho une-personne\n");
      const chemin = preparer(
        "separate-workspaces-lent.sh",
        lente,
        "timeout -k 1 1",
      );
      const debut = performance.now();
      const { sortie, erreurs } = lancer(
        { OPENBOT_SINGLE_USER: "true" },
        chemin,
      );
      expect(sortie).toBe("on\n");
      expect(erreurs).toContain(DOUTE);
      expect(performance.now() - debut).toBeLessThan(10_000);
    }, 15_000);

    test("la commande reçoit DO_NOT_TRACK=1, même si le conteneur pose autre chose (#994)", () => {
      const chemin = preparer(
        "separate-workspaces-rapports.sh",
        fauxBun(
          "bun-rapports",
          'if [ "$DO_NOT_TRACK" = 1 ]; then echo une-personne; else echo "DO_NOT_TRACK=$DO_NOT_TRACK"; fi\n',
        ),
      );
      for (const valeur of ["0", "", "1"])
        expect(
          decide({ OPENBOT_SINGLE_USER: "true", DO_NOT_TRACK: valeur }, chemin),
          valeur,
        ).toBe("off");
      expect(decide({ OPENBOT_SINGLE_USER: "true" }, chemin)).toBe("off");
    });

    test("une réponse lue ne laisse rien dans le journal", () => {
      expect(lancer({ OPENBOT_SINGLE_USER: "true" }).erreurs).toBe("");
      expect(lancer(FOURNISSEURS.okta ?? {}).erreurs).toBe("");
    });
  });

  /*
   * #496 : une seule règle. Sur chaque combinaison de la grille, le script ne coupe la séparation
   * que si le serveur démarre en mode une personne ; quand le serveur démarre, ils s'accordent, et
   * quand il refuse, le script sépare.
   */
  test("la grille : le script répond comme le serveur", async () => {
    const personnes: Record<string, string>[] = [
      {},
      { OPENBOT_SINGLE_USER: "true" },
      { OPENBOT_SINGLE_USER: "false" },
      { OPENBOT_DEV_NO_AUTH: "true" },
    ];
    const organisations: Record<string, string>[] = [
      {},
      { OPENBOT_ORGANIZATION_AUTH_URL: ORGANISATION },
      { OPENBOT_ORGANIZATION_AUTH_URL: "" },
    ];
    const editions: Record<string, string>[] = [
      {},
      {
        OPENBOT_EDITION: "personal",
        OPENBOT_UPSTREAM_FEATURES: "personal-edition",
      },
    ];
    const grille: Record<string, string>[] = [];
    for (const personne of personnes)
      for (const organisation of organisations)
        for (const fournisseur of Object.values(FOURNISSEURS))
          for (const edition of editions)
            grille.push({
              ...IMAGE,
              ...personne,
              ...organisation,
              ...fournisseur,
              ...edition,
            });

    // Les avertissements du démarrage (une personne sur une adresse privée, Entra sans annuaire).
    const avertissements = spyOn(console, "warn").mockImplementation(() => {});
    let serveur: ("on" | "off" | "refus")[];
    try {
      serveur = grille.map(decisionDuServeur);
    } finally {
      avertissements.mockRestore();
    }

    const reponses: string[] = new Array(grille.length);
    let suivant = 0;
    const ouvrier = async () => {
      while (suivant < grille.length) {
        const index = suivant++;
        reponses[index] = await decideEnParallele(grille[index] ?? {});
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(2, availableParallelism()) }, ouvrier),
    );

    const ecarts = grille.flatMap((environment, index) => {
      const attendu = serveur[index] === "off" ? "off" : "on";
      return reponses[index] === attendu
        ? []
        : [
            `${JSON.stringify(environment)} : le serveur ${serveur[index]}, le script ${reponses[index]}`,
          ];
    });
    expect(ecarts).toEqual([]);
    // La grille touche les trois issues.
    expect(new Set(serveur)).toEqual(new Set(["on", "off", "refus"]));
    expect(grille.length).toBe(120);
  }, 120_000);

  test("le service computer applique la valeur par défaut quand rien n'est posé", () => {
    expect(served(FOURNISSEURS.microsoft ?? {})).toBe("on");
    expect(served({ OPENBOT_SINGLE_USER: "true" })).toBe("off");
    expect(
      served({
        ...FOURNISSEURS.microsoft,
        COMPUTER_SEPARATE_WORKSPACES: "",
      }),
    ).toBe("on");
  });

  test("le service computer garde la valeur posée par l'exploitant", () => {
    expect(
      served({
        ...FOURNISSEURS.microsoft,
        COMPUTER_SEPARATE_WORKSPACES: "off",
      }),
    ).toBe("off");
    expect(
      served({
        OPENBOT_SINGLE_USER: "true",
        COMPUTER_SEPARATE_WORKSPACES: "on",
      }),
    ).toBe("on");
  });

  test("la valeur est posée avant que les variables soient transmises au poste", () => {
    expect(run.indexOf("separate-workspaces.sh")).toBeLessThan(
      run.indexOf("\nset --"),
    );
    expect(run).toContain(
      "COMPUTER_SEPARATE_WORKSPACES COMPUTER_MEMORY_HIGH_PERCENT",
    );
  });
});
