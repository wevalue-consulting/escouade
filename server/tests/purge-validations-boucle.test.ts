// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { repeatApprovalPurges } from "../src/approvals/purge";
import type { WorkQueue } from "../src/work/queue";

/**
 * Escouade (#397) : la boucle de purge des validations. Elle ne passait qu'une heure après le
 * démarrage : un serveur redémarré plus d'une fois par heure ne purgeait jamais. Son premier
 * passage vient maintenant une minute après, sur une minuterie, sans retarder le démarrage.
 *
 * La minuterie est tenue à la main, comme dans `work-loop.test.ts` : le test parle d'ordre, pas
 * d'attente. Ce que chaque purge retire est éprouvé contre la base dans
 * `purge-questions.integration.test.ts` et `reprises-orphelines.integration.test.ts`.
 */
function minuterie() {
  const enAttente: Array<{ a: number; lancer: () => void }> = [];
  let maintenant = 0;
  return {
    schedule: (lancer: () => void, ms: number) => {
      enAttente.push({ a: maintenant + ms, lancer });
      return {};
    },
    /** Lance, dans l'ordre, tout ce qui est dû jusqu'à `jusqua`. */
    async avancer(jusqua: number) {
      maintenant = jusqua;
      for (;;) {
        const rang = enAttente.findIndex((entree) => entree.a <= maintenant);
        if (rang === -1) return;
        const [entree] = enAttente.splice(rang, 1);
        entree?.lancer();
        // Laisser le passage lancé aller au bout avant la minuterie suivante.
        for (let tour = 0; tour < 10; tour += 1) await Promise.resolve();
      }
    },
  };
}

const MINUTE = 60_000;
const HEURE = 60 * MINUTE;

/** Une file dont la purge note le genre demandé, et échoue pour les genres donnés. */
function file(echecs: string[] = []) {
  const purges: string[] = [];
  const queue: Pick<WorkQueue, "purge"> = {
    purge: async ({ kind }) => {
      purges.push(kind);
      if (echecs.includes(kind)) throw new Error("La base a cligné.");
      return 0;
    },
  };
  return { queue, purges };
}

describe("#397 : la boucle de purge des validations", () => {
  const journaux: ReturnType<typeof spyOn>[] = [];
  beforeEach(() => {
    journaux.push(spyOn(console, "warn").mockImplementation(() => undefined));
    journaux.push(spyOn(console, "info").mockImplementation(() => undefined));
  });
  afterEach(() => {
    for (const journal of journaux.splice(0)) journal.mockRestore();
  });

  test("passe une minute après le démarrage, pas avant, puis toutes les heures", async () => {
    const horloge = minuterie();
    const { queue, purges } = file();
    const boucle = repeatApprovalPurges(queue, horloge.schedule);

    // Rien au démarrage : la boucle ne fait que poser sa minuterie.
    expect(purges).toEqual([]);
    await horloge.avancer(MINUTE - 1);
    expect(purges).toEqual([]);

    await horloge.avancer(MINUTE);
    expect(purges).toEqual([
      "approval.resume",
      "person.response",
      "person.question",
    ]);

    await horloge.avancer(MINUTE + HEURE - 1);
    expect(purges).toHaveLength(3);
    await horloge.avancer(MINUTE + HEURE);
    expect(purges).toHaveLength(6);

    boucle.stop();
    await horloge.avancer(MINUTE + 3 * HEURE);
    expect(purges).toHaveLength(6);
  });

  test("une purge en échec n'empêche ni l'autre, ni le passage suivant", async () => {
    const horloge = minuterie();
    const { queue, purges } = file(["approval.resume"]);
    repeatApprovalPurges(queue, horloge.schedule);

    await horloge.avancer(MINUTE);
    expect(purges).toEqual([
      "approval.resume",
      "person.response",
      "person.question",
    ]);
    await horloge.avancer(MINUTE + HEURE);
    expect(purges).toHaveLength(6);
  });
});

/*
 * `index.ts` ne se lance pas dans un test : il démarre tout le serveur. Ce qu'il doit faire est
 * donc lu dans sa source, comme `revocation-interrompue-branchement.test.ts` le fait pour #364.
 */
describe("#397 : le serveur lance cette boucle", () => {
  const source = Bun.file(resolve(import.meta.dir, "../src/index.ts")).text();

  test("index.ts la lance sur la file des validations, et l'arrête à l'extinction", async () => {
    const texte = await source;
    expect(texte).toContain(
      "const approvalResumeReaper = repeatApprovalPurges(approvalQueue);",
    );
    expect(texte).toContain("approvalResumeReaper.stop();");
    // Plus de seconde boucle de purge des reprises, qui ne passerait qu'au bout d'une heure.
    expect(texte).not.toContain("purgeSettledResumes(");
  });
});
