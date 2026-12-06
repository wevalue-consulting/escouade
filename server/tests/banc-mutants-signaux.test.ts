// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#265) : interrompu, le banc commun des scripts de mutants (`server/scripts/support/mutants.ts`)
 * rend le fichier muté et s'arrête.
 *
 * Chaque cas lance `fixtures/banc-mutants/pilote.ts`, un script de mutants factice qui mute un fichier
 * temporaire et lance par le banc une suite lente. Quand la suite mutée tourne, le test envoie au
 * script SIGHUP, SIGINT ou SIGTERM, puis vérifie :
 * - le fichier est rendu ;
 * - le code de sortie vaut 128 + le numéro du signal ;
 * - la suite et son groupe sont arrêtés, petit-enfant compris ;
 * - aucun verdict n'est annoncé.
 *
 * Les codes attendus sont écrits ici, pas tirés de la table du banc : un signal retiré de cette table
 * doit se voir.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

const PILOTE = join(import.meta.dir, "fixtures", "banc-mutants", "pilote.ts");

const CAS = [
  { signal: "SIGHUP", code: 129 },
  { signal: "SIGINT", code: 130 },
  { signal: "SIGTERM", code: 143 },
] as const;

type Marque = { suite: number; petit: number };

/** Ce que le cas en cours a lancé, pour tout arrêter quoi qu'il arrive. */
let enCours: { dossier?: string; pilote?: Subprocess; marque?: Marque } = {};

function tuer(cible: number): void {
  try {
    process.kill(cible, "SIGKILL");
  } catch {
    // Déjà arrêté.
  }
}

afterEach(() => {
  const { dossier, pilote, marque } = enCours;
  enCours = {};
  if (marque) {
    // Le groupe, et la suite elle-même au cas où elle n'en serait pas la tête.
    tuer(-marque.suite);
    tuer(marque.suite);
    tuer(marque.petit);
  }
  if (pilote?.pid) tuer(pilote.pid);
  if (dossier) rmSync(dossier, { recursive: true, force: true });
});

/** Le groupe a encore un processus (la suite en est la tête). */
function groupeVivant(tete: number): boolean {
  try {
    process.kill(-tete, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function processusVivant(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function attendre<T>(
  lire: () => T | undefined,
  delaiMs: number,
): Promise<T | undefined> {
  const limite = Date.now() + delaiMs;
  for (;;) {
    const valeur = lire();
    if (valeur !== undefined || Date.now() >= limite) return valeur;
    await Bun.sleep(20);
  }
}

function avant<T>(promesse: Promise<T>, delaiMs: number, quoi: string) {
  return Promise.race([
    promesse,
    Bun.sleep(delaiMs).then(() => {
      throw new Error(`${quoi} : rien en ${delaiMs / 1000} s.`);
    }),
  ]);
}

describe("banc des mutants : interrompu, il rend le fichier et s'arrête (#265)", () => {
  for (const { signal, code } of CAS) {
    test(`${signal} : fichier rendu, sortie ${code}, suite et groupe arrêtés, aucun verdict`, async () => {
      const dossier = mkdtempSync(join(tmpdir(), "banc-mutants-"));
      enCours.dossier = dossier;
      const cible = join(dossier, "cible.txt");
      const marquePath = join(dossier, "marque.json");
      writeFileSync(cible, "intact");

      const pilote = Bun.spawn([process.execPath, PILOTE], {
        env: { ...process.env, BANC_CIBLE: cible, BANC_MARQUE: marquePath },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      enCours.pilote = pilote;
      const sortieStd = new Response(pilote.stdout).text();
      const sortieErr = new Response(pilote.stderr).text();

      // Le banc a passé la suite sans mutant, muté le fichier, et la suite mutée tourne.
      const marque = await attendre<Marque | null>(() => {
        if (existsSync(marquePath))
          return JSON.parse(readFileSync(marquePath, "utf8")) as Marque;
        if (pilote.exitCode !== null || pilote.signalCode !== null) return null;
        return undefined;
      }, 30_000);
      if (!marque)
        throw new Error(
          `la suite mutée n'a pas tourné (sortie ${pilote.exitCode ?? pilote.signalCode}) : ${await avant(sortieErr, 5_000, "erreurs du pilote")}`,
        );
      enCours.marque = marque;

      // Contrôles positifs : sans eux, « rendu » et « arrêté » ne prouveraient rien.
      expect(readFileSync(cible, "utf8")).toBe("muté");
      expect(groupeVivant(marque.suite)).toBe(true);
      expect(processusVivant(marque.petit)).toBe(true);

      process.kill(pilote.pid, signal);
      await avant(pilote.exited, 15_000, `sortie du pilote après ${signal}`);

      expect({ code: pilote.exitCode, signal: pilote.signalCode }).toEqual({
        code,
        signal: null,
      });
      expect(readFileSync(cible, "utf8")).toBe("intact");
      // Un processus tué reste un instant visible tant que personne ne l'a ramassé.
      const groupe = await attendre(
        () => (groupeVivant(marque.suite) ? undefined : "vide"),
        5_000,
      );
      expect(groupe ?? "encore vivant").toBe("vide");
      const sortie = await avant(sortieStd, 5_000, "sortie du pilote");
      expect(sortie).not.toMatch(/tué|SURVIT|NON MESURÉ/);
      expect(await avant(sortieErr, 5_000, "erreurs du pilote")).toContain(
        `Interrompu (${signal})`,
      );
    }, 60_000);
  }
});
