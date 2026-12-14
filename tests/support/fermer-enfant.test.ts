// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fermerEnfant } from "./fermer-enfant";

/**
 * Escouade (#1146) : `fermerEnfant` ferme l'enfant d'une suite dans un délai borné, et ne laisse
 * derrière lui ni l'enfant ni ce qu'il avait lancé. Joué sur un petit processus Bun qui lance un
 * `sleep`, à la place de l'ordinateur et de son Chromium : même arbre, sans navigateur.
 */
let dossier = "";

/**
 * Plus que la somme des attentes bornées d'un cas (lancement de l'enfant 4 s, borne, SIGKILL 2 s,
 * départ des processus 2 s) : sur un runner chargé, c'est le message de l'attente dépassée qui doit
 * sortir, pas les 5 s de Bun sans nom.
 */
const DELAI_CAS_MS = 15_000;

beforeAll(async () => {
  dossier = await mkdtemp(join(tmpdir(), "fermer-enfant-"));
});

afterAll(async () => {
  await rm(dossier, { recursive: true, force: true });
});

/** Vivant et pas zombie, d'après `ps`. */
function vivant(pid: number): boolean {
  const stat = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)])
    .stdout.toString()
    .trim();
  return stat !== "" && !stat.startsWith("Z");
}

async function parti(pid: number): Promise<boolean> {
  const fin = Date.now() + 2_000;
  while (vivant(pid)) {
    if (Date.now() > fin) return false;
    await Bun.sleep(25);
  }
  return true;
}

/**
 * Un enfant qui lance un `sleep` (son « Chromium ») et écrit son pid dans son journal. Sur SIGTERM,
 * selon `surSigterm` : il arrête le `sleep` et sort, il sort en le laissant, ou il ne fait rien.
 */
async function lancer(
  nom: string,
  surSigterm: "sortir" | "sortir sans lui" | "ignorer",
) {
  const journal = join(dossier, `${nom}.log`);
  const script = `
    const sommeil = Bun.spawn(["sleep", "60"], { stdout: "ignore", stderr: "ignore" });
    process.on("SIGTERM", () => {
      if (${JSON.stringify(surSigterm)} === "ignorer") { console.log("SIGTERM reçu, je reste"); return; }
      if (${JSON.stringify(surSigterm)} === "sortir") sommeil.kill("SIGKILL");
      process.exit(0);
    });
    console.log("pret " + sommeil.pid);
    setInterval(() => {}, 1_000);
  `;
  const enfant = Bun.spawn([process.execPath, "-e", script], {
    stdout: Bun.file(journal),
    stderr: "inherit",
  });
  const fin = Date.now() + 4_000;
  for (;;) {
    const pret = (await readFile(journal, "utf8").catch(() => "")).match(
      /pret (\d+)/,
    );
    if (pret) return { enfant, sommeil: Number(pret[1]), journal };
    if (Date.now() > fin) throw new Error(`${nom} ne s'est pas lancé.`);
    await Bun.sleep(25);
  }
}

test(
  "un enfant qui se ferme sur SIGTERM avec ce qu'il a lancé : rien ne reste, et rien n'est levé",
  async () => {
    const { enfant, sommeil } = await lancer("propre", "sortir");
    await fermerEnfant(enfant, { nom: "L'enfant propre", survivantsMs: 500 });
    expect(enfant.exitCode).toBe(0);
    expect(await parti(sommeil)).toBe(true);
  },
  DELAI_CAS_MS,
);

test(
  "un enfant déjà sorti : rien à faire",
  async () => {
    const enfant = Bun.spawn([process.execPath, "-e", "process.exit(0)"]);
    await enfant.exited;
    await fermerEnfant(enfant, { nom: "L'enfant sorti", borneMs: 100 });
    expect(enfant.exitCode).toBe(0);
  },
  DELAI_CAS_MS,
);

test(
  "un enfant qui sort en laissant ce qu'il a lancé : la fuite est nommée, puis tuée",
  async () => {
    const { enfant, sommeil } = await lancer("fuite", "sortir sans lui");
    const erreur = await fermerEnfant(enfant, {
      nom: "L'enfant qui fuit",
      survivantsMs: 300,
    }).then(
      () => undefined,
      (error: Error) => error,
    );
    expect(erreur?.message).toContain("L'enfant qui fuit");
    expect(erreur?.message).toContain("est sorti sur SIGTERM (code 0)");
    expect(erreur?.message).toContain(
      `${sommeil} (parent ${enfant.pid}) sleep 60`,
    );
    expect(await parti(sommeil)).toBe(true);
  },
  DELAI_CAS_MS,
);

test(
  "un enfant qui ne sort pas sur SIGTERM : arrêté à la borne par SIGKILL, avec ce qui tournait et la fin de son journal",
  async () => {
    const { enfant, sommeil, journal } = await lancer("sourd", "ignorer");
    const debut = performance.now();
    const erreur = await fermerEnfant(enfant, {
      nom: "L'enfant sourd",
      borneMs: 400,
      journal,
    }).then(
      () => undefined,
      (error: Error) => error,
    );
    const duree = performance.now() - debut;
    expect(erreur?.message).toContain(
      "L'enfant sourd (pid " +
        enfant.pid +
        ") ne s'est pas fermé dans les 0.4 s qui ont suivi SIGTERM",
    );
    expect(erreur?.message).toContain("Arrêté par SIGKILL.");
    expect(erreur?.message).toContain(
      `${sommeil} (parent ${enfant.pid}) sleep 60`,
    );
    expect(erreur?.message).toContain("SIGTERM reçu, je reste");
    expect(erreur?.message).not.toContain("Encore là après SIGKILL");
    // La borne (0,4 s), puis au plus deux attentes de 2 s après SIGKILL : 4,4 s au pire, plus le relevé.
    expect(duree).toBeLessThan(400 + 2 * 2_000 + 1_000);
    expect(enfant.signalCode).toBe("SIGKILL");
    expect(await parti(enfant.pid)).toBe(true);
    expect(await parti(sommeil)).toBe(true);
  },
  DELAI_CAS_MS,
);
