// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * `docker/apt-miroirs` (#1809, #1339, #964) installe les paquets des images et des jobs « navigateur
 * réel ». Ici, le vrai script tourne avec un faux `apt-get`, qui note chaque appel et se conduit selon
 * le miroir que le script lui a donné : `lent` ne finit pas, `panne` échoue, les autres servent.
 */
const REPO = join(import.meta.dir, "..");
const SCRIPT = join(REPO, "docker/apt-miroirs");
const lire = (chemin: string) => readFileSync(join(REPO, chemin), "utf8");

const dossiers: string[] = [];
afterEach(() => {
  for (const dossier of dossiers.splice(0))
    rmSync(dossier, { recursive: true, force: true });
});

const FAUX_APT = `#!/bin/sh
conf="$APT_CONFIG"
sources=$(sed -n 's/^Dir::Etc::sourcelist "\\(.*\\)";$/\\1/p' "$conf")
archives=$(sed -n 's/^Dir::Cache::archives "\\(.*\\)";$/\\1/p' "$conf")
miroir=$(sed -n '1s#.*\\] http://\\([^/]*\\)/.*#\\1#p' "$sources")
echo "$miroir $*" >> "$JOURNAL"
cp "$conf" "$JOURNAL.conf"
cp "$sources" "$JOURNAL.sources"
stat -c %a "$(dirname "$conf")" > "$JOURNAL.droits"
case " $* " in
  *" --no-download "*) ls "$archives" >> "$JOURNAL.installes"; exit 0 ;;
esac
case " $* " in *" inconnu "*) echo "E: Unable to locate package inconnu" >&2; exit 100 ;; esac
case "$miroir" in
  lent*) case "$*" in update) exit 0 ;; *) touch "$archives/deja-la.deb"; sleep 30 ;; esac ;;
  panne*) echo "E: Failed to fetch" >&2; exit 100 ;;
esac
exit 0
`;

function lance(
  args: string[],
  env: Record<string, string> = {},
  playwright = "exit 0",
  architecture = "amd64",
) {
  const dossier = mkdtempSync(join(tmpdir(), "apt-miroirs-"));
  dossiers.push(dossier);
  const bin = join(dossier, "bin");
  const tmp = join(dossier, "tmp");
  mkdirSync(bin);
  mkdirSync(tmp);
  const ecrire = (nom: string, contenu: string) => {
    writeFileSync(join(bin, nom), contenu);
    chmodSync(join(bin, nom), 0o755);
  };
  ecrire("apt-get", FAUX_APT);
  ecrire("dpkg", `#!/bin/sh\necho ${architecture}\n`);
  ecrire("faux-playwright", `#!/bin/sh\n${playwright}\n`);
  const journal = join(dossier, "journal");
  const debut = Date.now();
  const sortie = Bun.spawnSync(["sh", SCRIPT, ...args], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      TMPDIR: tmp,
      JOURNAL: journal,
      ...env,
    },
  });
  const texte = (chemin: string) =>
    existsSync(chemin) ? readFileSync(chemin, "utf8") : "";
  return {
    code: sortie.exitCode,
    stdout: sortie.stdout.toString(),
    stderr: sortie.stderr.toString(),
    duree: Date.now() - debut,
    appels: texte(journal).trim().split("\n").filter(Boolean),
    sources: texte(`${journal}.sources`),
    conf: texte(`${journal}.conf`),
    droits: texte(`${journal}.droits`).trim(),
    installes: texte(`${journal}.installes`),
    restes: Array.from(new Bun.Glob("**/*").scanSync({ cwd: tmp, dot: true })),
  };
}

const TELECHARGE = "install -y --no-install-recommends --download-only";
const INSTALLE = "install -y --no-install-recommends --no-download";

// Le script lit `/etc/os-release` et se sert de `timeout` (coreutils) : il ne tourne que sous Linux.
describe.if(process.platform === "linux")("docker/apt-miroirs", () => {
  test("un miroir qui sert suffit : index, téléchargement, puis installation sans réseau", () => {
    const r = lance(["install", "curl", "unzip"], {
      UBUNTU_MIRROR: "http://bon/ubuntu http://autre/ubuntu",
    });
    expect(r.code).toBe(0);
    expect(r.appels).toEqual([
      "bon update",
      `bon ${TELECHARGE} curl unzip`,
      `bon ${INSTALLE} curl unzip`,
    ]);
    expect(r.restes).toEqual([]);
  });

  test("un miroir lent est arrêté au délai, le suivant prend le relais et garde les paquets reçus", () => {
    const r = lance(["install", "curl"], {
      UBUNTU_MIRROR: "http://lent/ubuntu http://bon/ubuntu",
      APT_DELAI: "1",
    });
    expect(r.code).toBe(0);
    expect(r.duree).toBeLessThan(15_000);
    expect(r.appels).toEqual([
      "lent update",
      `lent ${TELECHARGE} curl`,
      "bon update",
      `bon ${TELECHARGE} curl`,
      `bon ${INSTALLE} curl`,
    ]);
    expect(r.stderr).toMatch(/http:\/\/lent\/ubuntu : trop lent, arrêté/);
    expect(r.installes).toContain("deja-la.deb");
  });

  test("sans miroir qui serve, l'échec est franc, borné, et nomme chaque miroir et sa raison", () => {
    const r = lance(["install", "curl"], {
      UBUNTU_MIRROR: "http://lent/ubuntu http://panne/ubuntu",
      APT_DELAI: "1",
      GITHUB_ACTIONS: "true",
    });
    expect(r.code).toBe(1);
    expect(r.duree).toBeLessThan(20_000);
    expect(r.appels.filter((a) => a.endsWith(" update"))).toEqual([
      "lent update",
      "panne update",
      "lent update",
      "panne update",
    ]);
    expect(r.appels.some((a) => a.includes("--no-download"))).toBe(false);
    const annonce = r.stdout
      .split("\n")
      .find((ligne) => ligne.startsWith("::error::"));
    expect(annonce).toMatch(/http:\/\/lent\/ubuntu trop lent/);
    expect(annonce).toMatch(/http:\/\/panne\/ubuntu en erreur .*code 100/);
    expect(annonce).toContain("pas le code : relancer");
    expect(r.restes).toEqual([]);
  }, 30_000);

  test("seule l'archive Ubuntu signée est lue, jamais les sources de la machine", () => {
    const r = lance(["install", "curl"], {
      UBUNTU_MIRROR: "http://bon/ubuntu",
    });
    // `_apt`, sous qui apt télécharge, traverse le dossier de travail.
    expect(r.droits).toBe("755");
    expect(r.conf).toContain('Dir::Etc::sourceparts "-";');
    expect(r.conf).toContain('APT::Update::Error-Mode "any";');
    const lignes = r.sources.trim().split("\n");
    expect(lignes).toHaveLength(3);
    for (const ligne of lignes)
      expect(ligne).toMatch(
        /^deb \[signed-by=\/usr\/share\/keyrings\/ubuntu-archive-keyring\.gpg\] http:\/\/bon\/ubuntu \S+ main restricted universe multiverse$/,
      );
    expect(lignes[1]).toContain("-updates ");
    expect(lignes[2]).toContain("-security ");
  });

  test("sur arm64, l'archive est ports.ubuntu.com", () => {
    const r = lance(
      ["install", "curl"],
      { UBUNTU_MIRROR: "http://bon/ubuntu" },
      "exit 0",
      "arm64",
    );
    expect(r.code).toBe(0);
    expect(r.appels[0]).toBe("ports.ubuntu.com update");
  });

  test("navigateur : installe les paquets que Playwright nomme", () => {
    const r = lance(
      ["navigateur", "faux-playwright", "x"],
      { UBUNTU_MIRROR: "http://bon/ubuntu" },
      `[ "$*" = "x install-deps --dry-run chromium" ] || exit 9
echo "Missing system dependencies (2):"; echo "  fonts-unifont"; echo "  libasound2t64"; exit 1`,
    );
    expect(r.code).toBe(0);
    expect(r.appels).toEqual([
      "bon update",
      `bon ${TELECHARGE} fonts-unifont libasound2t64`,
      `bon ${INSTALLE} fonts-unifont libasound2t64`,
    ]);
  });

  test("navigateur : rien à installer quand rien ne manque", () => {
    const r = lance(
      ["navigateur", "faux-playwright"],
      { UBUNTU_MIRROR: "http://bon/ubuntu" },
      `echo "All system dependencies are installed."`,
    );
    expect(r.code).toBe(0);
    expect(r.appels).toEqual(["bon update"]);
  });

  test("navigateur : une erreur de Playwright n'est pas prise pour « rien à installer »", () => {
    const r = lance(
      ["navigateur", "faux-playwright"],
      { UBUNTU_MIRROR: "http://bon/ubuntu" },
      `echo "E: Unable to locate package fonts-unifont" >&2; exit 1`,
    );
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Unable to locate package fonts-unifont");
    expect(r.stderr).toContain("lire l'erreur affichée plus haut");
    expect(r.stderr).not.toContain("relancer");
  });

  test("un paquet inconnu n'est pas mis sur le compte du réseau", () => {
    const r = lance(["install", "inconnu"], {
      UBUNTU_MIRROR: "http://bon/ubuntu",
      GITHUB_ACTIONS: "true",
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("lire l'erreur affichée plus haut");
    expect(r.stdout + r.stderr).not.toContain("relancer");
  });

  test("un appel mal formé est refusé avant tout apt", () => {
    for (const [args, env] of [
      [["install"], {}],
      [["remove", "curl"], {}],
      [["install", "curl"], { APT_DELAI: "vite" }],
      [["install", "curl"], { APT_DELAI: "0" }],
    ] as [string[], Record<string, string>][]) {
      const r = lance(args, env);
      expect({ args, env, code: r.code, appels: r.appels }).toEqual({
        args,
        env,
        code: 2,
        appels: [],
      });
    }
  });
});

describe("tout ce que la file de fusion installe passe par apt-miroirs", () => {
  const sansCommentaires = (chemin: string) =>
    lire(chemin)
      .split("\n")
      .filter((ligne) => !ligne.trimStart().startsWith("#"))
      .join("\n");

  test("les images n'appellent ni apt-get, ni `--with-deps`", () => {
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
    for (const chemin of ["Dockerfile", "agent-computer/Dockerfile"]) {
      const dockerfile = sansCommentaires(chemin);
      expect(dockerfile).toContain(
        "COPY docker/apt-miroirs /usr/local/sbin/apt-miroirs",
      );
      expect(dockerfile).not.toMatch(/\bapt-get\b/);
      expect(dockerfile).not.toContain("--with-deps");
      // Le miroir d'une image construite est le premier de la liste, jamais la liste entière.
      expect(dockerfile).toContain('miroir="$' + '{UBUNTU_MIRROR%% *}"');
    }
    expect(sansCommentaires("scripts/ci-pgvector.sh")).not.toMatch(
      /\bapt-get\b/,
    );
  });

  type Job = {
    "timeout-minutes"?: number;
    steps?: { run?: string; with?: Record<string, unknown> }[];
  };
  const { jobs } = Bun.YAML.parse(lire(".github/workflows/ci.yml")) as {
    jobs: Record<string, Job>;
  };

  test("les jobs du navigateur installent Chromium par scripts/ci-navigateur.sh", () => {
    expect(sansCommentaires(".github/workflows/ci.yml")).not.toContain(
      "playwright install",
    );
    for (const id of ["browser-bots", "browser-person", "browser-app"])
      expect({
        id,
        fois: jobs[id]?.steps?.filter(
          (e) => e.run === "bash scripts/ci-navigateur.sh",
        ).length,
      }).toEqual({ id, fois: 1 });
    expect(sansCommentaires("scripts/ci-navigateur.sh")).toContain(
      "../docker/apt-miroirs navigateur bunx playwright",
    );
  });

  test("les jobs d'image ont un délai court par essai, et une limite qui laisse finir apt-miroirs", () => {
    const construit = jobs["computer-image"]?.steps?.some((e) =>
      e.run?.includes("--build-arg APT_DELAI=60 "),
    );
    expect(construit).toBe(true);
    expect(
      jobs.image?.steps?.some((e) => e.with?.["build-args"] === "APT_DELAI=60"),
    ).toBe(true);
    // Deux appels de quatre essais d'une minute, au pire : l'échec vient du script, qui dit pourquoi.
    expect(jobs["computer-image"]?.["timeout-minutes"]).toBe(15);
    expect(jobs.image?.["timeout-minutes"]).toBeLessThanOrEqual(30);
  });
});
