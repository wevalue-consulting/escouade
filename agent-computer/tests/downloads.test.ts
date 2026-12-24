// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/** Escouade (#1969) : les bornes des fichiers téléchargés, et leur dépôt dans le dossier, sans navigateur. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDownloads,
  type DownloadLimits,
  downloadName,
} from "../src/downloads";
import { createWorkspace, DEFAULT_WORKSPACE_LIMITS } from "../src/workspace";

let root = "";
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "downloads-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

let files = 0;
async function fichier(octets: string): Promise<string> {
  const path = join(root, `recu-${++files}`);
  await writeFile(path, octets);
  return path;
}

/** Un faux contexte de navigateur, qui fait commencer un téléchargement à la demande. */
function banc(
  limits: Partial<DownloadLimits> = {},
  botIsDriving?: () => boolean,
) {
  let listener: ((download: never) => void) | undefined;
  const actes: string[] = [];
  const downloads = createDownloads({
    limits: { startMs: 20, finishMs: 200, ...limits },
    ...(botIsDriving ? { botIsDriving } : {}),
  });
  const context = {
    on: (_event: string, heard: typeof listener) => {
      if (listener) actes.push("écouté deux fois");
      listener = heard;
    },
  } as never;
  downloads.watch(context);
  downloads.watch(context);
  return {
    downloads,
    actes,
    commence: (name: string, path: Promise<string>) =>
      listener?.({
        suggestedFilename: () => name,
        path: () => path,
        cancel: async () => void actes.push(`annulé ${name}`),
        delete: async () => void actes.push(`effacé ${name}`),
      } as never),
  };
}

describe("les téléchargements d'un collègue IA", () => {
  test("reçu : dit une fois, avec son identifiant, et gardé jusqu'à son dépôt", async () => {
    const { downloads, commence, actes } = banc();
    const path = await fichier("abc");
    commence("e.txt", Promise.resolve(path));
    await downloads.settle();
    const [dit] = downloads.report();
    if (dit?.state !== "ready") throw new Error("pas reçu");
    expect(dit).toMatchObject({ name: "e.txt", bytes: 3 });
    expect(dit.id).toMatch(/^download-[0-9a-f]{8}$/);
    expect(downloads.report()).toEqual([]);
    expect(downloads.held(dit.id)).toBe(path);
    expect(downloads.held("download-00000000")).toBeUndefined();
    downloads.release(dit.id);
    expect(downloads.held(dit.id)).toBeUndefined();
    expect(actes).toEqual(["effacé e.txt"]);
  });

  test("encore en route après le geste : dit comme tel, puis reçu à la réponse suivante", async () => {
    const { downloads, commence } = banc({ finishMs: 20 });
    const { promise, resolve } = Promise.withResolvers<string>();
    commence("long.vtt", promise);
    await downloads.settle();
    expect(downloads.report()).toEqual([
      { name: "long.vtt", state: "running" },
    ]);
    resolve(await fichier("fin"));
    await Bun.sleep(20);
    expect(downloads.report()).toMatchObject([
      { name: "long.vtt", state: "ready" },
    ]);
  });

  test("trop gros, trop lent, coupé : perdu, effacé, et la raison est dite", async () => {
    const { downloads, commence, actes } = banc({ maxBytes: 2, maxMs: 40 });
    commence("gros", Promise.resolve(await fichier("abc")));
    commence("lent", new Promise(() => {}));
    commence("coupé", Promise.reject(new Error("canceled")));
    await downloads.settle();
    expect(downloads.report()).toEqual([
      { name: "gros", state: "lost", problem: "too_large" },
      { name: "lent", state: "lost", problem: "too_slow" },
      { name: "coupé", state: "lost", problem: "interrupted" },
    ]);
    expect(actes.sort()).toEqual([
      "annulé lent",
      "effacé coupé",
      "effacé gros",
      "effacé lent",
    ]);
  });

  test("pas plus de fichiers en route, ni en attente, que la limite", async () => {
    const enRoute = banc({ maxHeld: 1, finishMs: 1 });
    enRoute.commence("un", new Promise(() => {}));
    enRoute.commence("deux", new Promise(() => {}));
    expect(enRoute.actes).toEqual(["annulé deux"]);
    expect(enRoute.downloads.report()).toContainEqual({
      name: "deux",
      state: "lost",
      problem: "too_many",
    });

    const recus = banc({ maxHeld: 1 });
    recus.commence("premier", Promise.resolve(await fichier("1")));
    await recus.downloads.settle();
    const [premier] = recus.downloads.report();
    recus.commence("second", Promise.resolve(await fichier("2")));
    await recus.downloads.settle();
    expect(recus.actes).toEqual(["effacé premier"]);
    expect(
      recus.downloads.held(premier?.state === "ready" ? premier.id : ""),
    ).toBeUndefined();
  });

  test("jusqu'à cinq fichiers attendent ensemble ; le sixième n'efface que le plus ancien", async () => {
    const { downloads, actes, commence } = banc();
    const ids: string[] = [];
    for (let n = 1; n <= 6; n += 1) {
      commence(`fichier ${n}`, Promise.resolve(await fichier(String(n))));
      await downloads.settle();
      const [recu] = downloads.report();
      if (recu?.state !== "ready") throw new Error("Pas reçu.");
      ids.push(recu.id);
      expect(actes).toEqual(n < 6 ? [] : ["effacé fichier 1"]);
    }
    expect(ids.map((id) => downloads.held(id) !== undefined)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  test("évincé avant d'avoir été dit : perdu, avec sa raison ; au-delà de la liste, compté", async () => {
    const { downloads, commence, actes } = banc({ maxHeld: 2 });
    for (let n = 1; n <= 3; n += 1) {
      commence(`f${n}`, Promise.resolve(await fichier(String(n))));
      await Bun.sleep(5);
    }
    expect(downloads.report()).toMatchObject([
      { name: "f1", state: "lost", problem: "too_many" },
      { name: "f2", state: "ready" },
      { name: "f3", state: "ready" },
    ]);
    expect(actes).toEqual(["effacé f1"]);
    expect(downloads.unlisted()).toBe(0);
    // Deux attendent déjà : six de plus tiennent dans la liste, quatre n'y sont que comptés.
    for (let n = 0; n < 10; n += 1) commence(`g${n}`, new Promise(() => {}));
    expect(downloads.report()).toHaveLength(6);
    expect(downloads.unlisted()).toBe(4);
    expect(downloads.unlisted()).toBe(0);
  });

  test("un fichier déjà dit en route ne retient pas le geste suivant", async () => {
    const { downloads, commence } = banc({ finishMs: 400 });
    commence("long.vtt", new Promise(() => {}));
    await downloads.settle();
    downloads.report();
    const debut = performance.now();
    await downloads.settle();
    expect(performance.now() - debut).toBeLessThan(300);
  });

  test("ce qu'une personne télécharge pendant qu'elle tient le navigateur n'est pas dit au collègue IA", async () => {
    const { downloads, commence } = banc({}, () => false);
    commence("bulletin-de-paie.pdf", Promise.resolve(await fichier("x")));
    await downloads.settle();
    expect(downloads.report()).toEqual([]);
  });

  test("sans téléchargement, l'attente est courte ; l'arrêt la coupe", async () => {
    const { downloads } = banc({ startMs: 5_000 });
    const arret = new AbortController();
    setTimeout(() => arret.abort(), 10);
    const debut = performance.now();
    await downloads.settle(arret.signal);
    expect(performance.now() - debut).toBeLessThan(1_000);
  });

  test("le nom proposé par la page tient sur une ligne et n'est jamais un chemin", () => {
    expect(downloadName("../../etc/passwd")).toBe("passwd");
    expect(downloadName("C:\\dossier\\note.txt")).toBe("note.txt");
    expect(downloadName("a\n\u202eb\u0000.txt")).toBe("a b .txt");
    expect(downloadName("é".repeat(300))).toHaveLength(120);
    expect(downloadName("/")).toBe("download");
  });
});

describe("la limite de taille, pendant le téléchargement", () => {
  async function suivi(botIsDriving = () => true) {
    const dossier = await mkdtemp(join(root, "reception-"));
    const annules: string[] = [];
    const { downloads, commence } = banc(
      { maxBytes: 10, personMaxBytes: 20 },
      botIsDriving,
    );
    const etat = { refuse: 0 };
    const arrete = downloads.bound(dossier, async (guid) => {
      if (etat.refuse-- > 0) throw new Error("No download item found");
      annules.push(guid);
    });
    const ecrit = async (nom: string, octets: number) => {
      await writeFile(join(dossier, nom), "x".repeat(octets));
      await Bun.sleep(150);
    };
    return { dossier, annules, downloads, commence, etat, arrete, ecrit };
  }

  test("annulé dès qu'il dépasse, une fois, et dit trop gros ; une coupure sans rapport reste une coupure", async () => {
    const { annules, downloads, commence, ecrit, arrete } = await suivi();
    const { promise, reject } = Promise.withResolvers<string>();
    commence("long", promise);
    await ecrit("a.crdownload", 10);
    expect(annules).toEqual([]);
    await ecrit("a.crdownload", 11);
    await ecrit("a.crdownload", 12);
    expect(annules).toEqual(["a"]);
    reject(new Error("canceled"));
    commence("coupé", Promise.reject(new Error("canceled")));
    await downloads.settle();
    expect(downloads.report()).toEqual([
      { name: "long", state: "lost", problem: "too_large" },
      { name: "coupé", state: "lost", problem: "interrupted" },
    ]);
    arrete();
    await ecrit("b.crdownload", 50);
    expect(annules).toEqual(["a"]);
  });

  test("une annulation qui ne prend pas est refaite, et n'explique rien d'autre", async () => {
    const { annules, etat, ecrit, arrete } = await suivi();
    etat.refuse = 1;
    await ecrit("a.crdownload", 11);
    await Bun.sleep(100);
    expect(annules).toEqual(["a"]);
    arrete();
  });

  test("la personne qui a la main a sa propre limite, même pour un fichier déjà fini", async () => {
    let bot = false;
    const { annules, dossier, ecrit, arrete } = await suivi(() => bot);
    await ecrit("a.crdownload", 15);
    expect(annules).toEqual([]);
    // La limite est celle du début, même si la main a été rendue depuis.
    bot = true;
    await ecrit("a.crdownload", 16);
    expect(annules).toEqual([]);
    await ecrit("a.crdownload", 21);
    expect(annules).toEqual(["a"]);
    bot = false;
    await ecrit("fini", 21);
    expect(await readdir(dossier)).toEqual(["a.crdownload"]);
    arrete();
  });

  test("un dossier impossible à suivre ne casse rien", () => {
    const arrete = banc().downloads.bound(join(root, "absent"), async () => {});
    arrete();
  });
});

describe("le dépôt d'un fichier téléchargé", () => {
  test("ses octets exacts, dossier créé, sans rien remplacer ni sortir du dossier, sans reste", async () => {
    const dossier = await mkdtemp(join(root, "travail-"));
    const workspace = createWorkspace(dossier);
    const source = join(root, "source");
    await writeFile(source, Uint8Array.of(0, 255, 13, 10));
    expect(await workspace.keep("a/b.bin", source)).toEqual({
      path: "a/b.bin",
      bytes: 4,
      appended: false,
    });
    expect(new Uint8Array(await readFile(join(dossier, "a/b.bin")))).toEqual(
      Uint8Array.of(0, 255, 13, 10),
    );
    await expect(workspace.keep("a/b.bin", source)).rejects.toThrow(
      "There is already something at a/b.bin",
    );
    // Un fichier n'est pas un dossier, juste au-dessus ou plus haut.
    for (const sous of ["a/b.bin/c", "a/b.bin/c/d"])
      for (const ecrit of [
        () => workspace.keep(sous, source),
        () => workspace.write(sous, "x"),
      ])
        await expect(ecrit()).rejects.toThrow(
          `${sous} cannot be written: a folder in that path is already a file.`,
        );
    await expect(workspace.keep("../b.bin", source)).rejects.toThrow("..");
    await symlink(join(root, "dehors"), join(dossier, "lien"));
    await expect(workspace.keep("lien", source)).rejects.toThrow("outside");
    await expect(workspace.keep("c.bin", join(root, "absent"))).rejects.toThrow(
      "no longer there",
    );
    const petit = createWorkspace(dossier, {
      ...DEFAULT_WORKSPACE_LIMITS,
      writeBytes: 3,
    });
    await expect(petit.keep("d.bin", source)).rejects.toThrow("limit is 3");
    expect((await readdir(join(dossier, "a"))).sort()).toEqual(["b.bin"]);
    expect((await readdir(dossier)).sort()).toEqual(["a", "lien"]);
  });
});
