// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  HOUSEKEEPING_EVERY_MS,
  HOUSEKEEPING_FIRST_MS,
  repeatHousekeeping,
} from "../src/work/loop";

/**
 * Escouade (#410) : les boucles de ménage horaires du serveur (les réveils passés, les relais
 * finis, et depuis #410 les tours de groupe réglés) ne passaient qu'une heure après le démarrage :
 * un serveur redémarré plus d'une fois par heure ne faisait jamais son ménage. Comme la purge des
 * validations depuis #397, leur premier passage vient une minute après le démarrage.
 *
 * La minuterie est tenue à la main, comme dans `work-loop.test.ts` : le test parle d'ordre, pas
 * d'attente.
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
        for (let tour = 0; tour < 10; tour += 1) await Promise.resolve();
      }
    },
  };
}

const MINUTE = 60_000;
const HEURE = 60 * MINUTE;

describe("#410 : une boucle de ménage horaire", () => {
  test("passe une minute après le démarrage, pas avant, puis toutes les heures", async () => {
    expect(HOUSEKEEPING_FIRST_MS).toBe(MINUTE);
    expect(HOUSEKEEPING_EVERY_MS).toBe(HEURE);
    const horloge = minuterie();
    let passages = 0;
    const boucle = repeatHousekeeping(async () => {
      passages += 1;
    }, horloge.schedule);

    expect(passages).toBe(0);
    await horloge.avancer(MINUTE - 1);
    expect(passages).toBe(0);
    await horloge.avancer(MINUTE);
    expect(passages).toBe(1);
    await horloge.avancer(MINUTE + HEURE - 1);
    expect(passages).toBe(1);
    await horloge.avancer(MINUTE + HEURE);
    expect(passages).toBe(2);

    boucle.stop();
    await horloge.avancer(MINUTE + 3 * HEURE);
    expect(passages).toBe(2);
  });

  test("un passage en échec n'arrête pas la boucle", async () => {
    const horloge = minuterie();
    let passages = 0;
    repeatHousekeeping(async () => {
      passages += 1;
      throw new Error("La base a cligné.");
    }, horloge.schedule);

    await horloge.avancer(MINUTE);
    await horloge.avancer(MINUTE + HEURE);
    expect(passages).toBe(2);
  });
});

/*
 * `index.ts` ne se lance pas dans un test : il démarre tout le serveur. Ce qu'il doit faire est
 * donc lu dans sa source, comme `purge-validations-boucle.test.ts` le fait pour #397.
 */
describe("#410 : le serveur lance ses boucles de ménage avec ce premier passage", () => {
  const source = Bun.file(resolve(import.meta.dir, "../src/index.ts")).text();

  test("les réveils passés, les relais finis et les tours de groupe réglés", async () => {
    const texte = await source;
    expect(texte).toContain(
      "const wakeUpReaper = repeatHousekeeping(async () => {\n  await wakeUpRunner.reap()",
    );
    expect(texte).toContain(
      "repeatHousekeeping(async () => {\n  try {\n    const purged = await reaper.reap();",
    );
    expect(texte).toContain(
      "const groupTurnReaper = repeatHousekeeping(async () => {\n  try {\n    const purged = await purgeSettledGroupTurns(approvalQueue);",
    );
    expect(texte).toContain("wakeUpReaper.stop();");
    expect(texte).toContain("groupTurnReaper.stop();");
  });

  test("plus aucune boucle n'attend son heure avant de passer", async () => {
    const texte = await source;
    // Une heure en dernier argument de `repeatAfterEach`, sans premier délai.
    expect(texte).not.toMatch(/\n\}, 60 \* 60_000\);/);
    expect(texte).not.toMatch(/\n {2}60 \* 60 \* 1_000,\n\);/);
  });
});
