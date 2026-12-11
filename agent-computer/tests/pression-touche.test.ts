// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { keyParts } from "../../shared/touches";
import {
  type Clavier,
  type ElementAPresser,
  NOMS_DE_TOUCHE,
  presserTouche,
  RELACHEMENT_MS,
  TOUCHES_DE_MODIFICATION,
  ToucheInconnueError,
} from "../src/pression-touche";

/**
 * Escouade (#997) : une pression de touches qui échoue ne laisse rien d'enfoncé, sans navigateur.
 *
 * Un clavier simulé tient, comme celui de Playwright, les touches que la pression a enfoncées avant
 * d'échouer, et note chaque appel. La faille et sa preuve dans Chromium, au job « navigateur réel » :
 * par Playwright seul (`touches-relachees-navigateur.test.ts`), et par le vrai processus de
 * l'ordinateur (`touches-relachees-computer.test.ts`).
 */

/**
 * Un clavier et un élément simulés : ce qui a été pressé (avec les options passées à l'élément),
 * enfoncé et relâché, dans l'ordre. Un relâchement de `upEchoue` échoue ; un de `upSansFin`, comme
 * sur une page occupée qui ne se libère pas, ne répond jamais.
 */
function simule(
  echec?: {
    /** Les touches que la pression enfonce avant d'échouer. */
    enfonce: string[];
    erreur: Error;
  },
  upEchoue: ReadonlySet<string> = new Set(),
  upSansFin: ReadonlySet<string> = new Set(),
) {
  const appels: string[] = [];
  const presser = async (par: string, touche: string): Promise<void> => {
    appels.push(`${par} ${touche}`);
    if (!echec) return;
    for (const partie of echec.enfonce) appels.push(`down ${partie}`);
    throw echec.erreur;
  };
  const clavier: Clavier = {
    press: (touche: string) => presser("clavier", touche),
    up: async (touche: string) => {
      appels.push(`up ${touche}`);
      if (upEchoue.has(touche)) throw new Error(`up ${touche} a échoué`);
      if (upSansFin.has(touche)) await new Promise<void>(() => {});
    },
  };
  const element: ElementAPresser = {
    press: (touche: string, options?: unknown) =>
      presser(
        options === undefined
          ? "element"
          : `element ${JSON.stringify(options)}`,
        touche,
      ),
  };
  return { appels, clavier, element };
}

/** `travail`, ou l'échec du test passé `ms` : un relâchement sans borne ne répond jamais. */
function avant<T>(travail: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    travail,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    }),
  ]);
}

/*
 * Escouade (#1019, revue de la PR 1007) : `presserTouche` coupe la touche par `keyParts`, de
 * `shared/touches.ts`, comme la porte des validations ; ce fichier en garde les cas de l'ordinateur.
 */
describe("la touche coupée comme Playwright la coupe (#997)", () => {
  test.each([
    ["Enter", ["Enter"]],
    ["Control+Enter", ["Control", "Enter"]],
    ["Control+Shift+Enter", ["Control", "Shift", "Enter"]],
    // Un « + » que rien ne précède est une partie : le signe plus, tenu avec Maj.
    ["Shift++", ["Shift", "+"]],
    ["+", ["+"]],
    ["++", ["+", ""]],
    // Une coupe en fin de touche laisse une partie vide, que Playwright refuse.
    ["Control+", ["Control", ""]],
    ["Control+\n", ["Control", "\n"]],
    ["", [""]],
  ])("« %j » se coupe en %j", (touche, parties) => {
    expect(keyParts(touche)).toEqual(parties);
  });
});

describe("les noms que Playwright 1.62.1 presse (#997)", () => {
  test("le tableau a été relevé dans playwright-core 1.62.1 : une montée de Playwright le fait relire", () => {
    const paquet = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    // Si ce test échoue, relire `usKeyboardLayout` et `aliases` dans la nouvelle version de
    // playwright-core, mettre `NOMS_DE_TOUCHE` à jour, puis ce numéro. Le job « navigateur réel »
    // presse chaque nom dans Chromium.
    expect(paquet.dependencies.playwright).toBe("1.62.1");
    expect(NOMS_DE_TOUCHE.size).toBe(213);
  });

  test("les caractères imprimables, les retours à la ligne, les codes et les touches de modification", () => {
    for (const nom of [
      "a",
      "A",
      " ",
      "~",
      "+",
      "\n",
      "\r",
      "Enter",
      "NumpadEnter",
      "Space",
      "Tab",
      "Escape",
      "ArrowDown",
      "KeyA",
      "Digit0",
      "F12",
      "Numpad9",
      "AltGraph",
      ...TOUCHES_DE_MODIFICATION,
    ])
      expect(NOMS_DE_TOUCHE.has(nom)).toBe(true);
  });

  test("ni la casse d'à côté, ni les alias que Playwright ne connaît pas, ni la partie vide", () => {
    for (const nom of [
      "",
      "control",
      "CONTROL",
      "enter",
      "ENTER",
      "Ctrl",
      "Cmd",
      "Command",
      "Option",
      "Return",
      "Esc",
      "NomInconnu",
      "\t",
      "é",
    ])
      expect(NOMS_DE_TOUCHE.has(nom)).toBe(false);
  });

  test("les touches de modification sont celles que Playwright tient : Alt, Control, Meta, Shift, leurs côtés, et ControlOrMeta", () => {
    expect([...TOUCHES_DE_MODIFICATION].sort()).toEqual(
      [
        "Alt",
        "AltLeft",
        "AltRight",
        "Control",
        "ControlLeft",
        "ControlRight",
        "ControlOrMeta",
        "Meta",
        "MetaLeft",
        "MetaRight",
        "Shift",
        "ShiftLeft",
        "ShiftRight",
      ].sort(),
    );
  });
});

describe("une touche au nom inconnu est refusée sans rien enfoncer (#997)", () => {
  test.each([
    ["Control+NomInconnu", "NomInconnu"],
    ["NomInconnu+Enter", "NomInconnu"],
    ["control+Enter", "control"],
    ["Ctrl+Enter", "Ctrl"],
    ["Control+", ""],
    ["Shift+Control+Foo", "Foo"],
  ])(
    "« %j » : refusée sur « %j », ni le clavier ni l'élément ne sont appelés",
    async (touche, partie) => {
      for (const surElement of [false, true]) {
        const { appels, clavier, element } = simule();
        const refus = presserTouche(
          clavier,
          touche,
          surElement ? element : undefined,
        );
        await expect(refus).rejects.toBeInstanceOf(ToucheInconnueError);
        await expect(refus).rejects.toThrow(
          `Unknown key: ${JSON.stringify(partie)} in ${JSON.stringify(touche)}. Nothing was pressed.`,
        );
        expect(appels).toEqual([]);
      }
    },
  );

  test("une touche seule au nom inconnu se nomme une fois", async () => {
    const { appels, clavier } = simule();
    await expect(presserTouche(clavier, "Foo")).rejects.toThrow(
      'Unknown key: "Foo". Nothing was pressed.',
    );
    expect(appels).toEqual([]);
  });
});

describe("une pression qui réussit passe telle quelle (#997)", () => {
  test("sur l'élément, avec ses options, ou là où est le focus ; rien n'est relâché en plus", async () => {
    const { appels, clavier, element } = simule();
    await presserTouche(clavier, "Control+Enter", element, { timeout: 5 });
    await presserTouche(clavier, "Shift++");
    await presserTouche(clavier, "ControlOrMeta+\n");
    expect(appels).toEqual([
      'element {"timeout":5} Control+Enter',
      "clavier Shift++",
      "clavier ControlOrMeta+\n",
    ]);
  });

  test("les options vont à l'élément telles quelles : son délai, et Arrêter", async () => {
    const { appels, clavier, element } = simule();
    const arret = new AbortController();
    await presserTouche(clavier, "Enter", element, {
      timeout: 45_000,
      signal: arret.signal,
    });
    await presserTouche(clavier, "Tab", element);
    expect(appels).toEqual([
      'element {"timeout":45000,"signal":{}} Enter',
      "element Tab",
    ]);
  });
});

describe("une pression qui échoue relâche ses touches de modification, dans l'ordre inverse (#997)", () => {
  const panne = new Error("Target page, context or browser has been closed");

  test.each([
    ["Control+Shift+Enter", ["Control", "Shift"], ["up Shift", "up Control"]],
    [
      "ShiftLeft+AltRight+MetaLeft+Tab",
      ["ShiftLeft", "AltRight", "MetaLeft", "Tab"],
      ["up MetaLeft", "up AltRight", "up ShiftLeft"],
    ],
    ["ControlOrMeta+Enter", ["ControlOrMeta"], ["up ControlOrMeta"]],
    // La dernière partie aussi, quand c'est une touche de modification.
    ["Control+Shift", ["Control", "Shift"], ["up Shift", "up Control"]],
    ["Control", ["Control"], ["up Control"]],
    // Une autre partie n'est pas relâchée : un `keyup` d'Entrée ou de « a » pourrait faire agir la page.
    ["Shift+a", ["Shift", "a"], ["up Shift"]],
    ["Enter", ["Enter"], []],
    ["Enter+Control+a", ["Enter", "Control"], ["up Control"]],
  ])(
    "« %j » enfonce %j puis échoue : %j, puis l'erreur d'origine",
    async (touche, enfonce, relachees) => {
      for (const surElement of [false, true]) {
        const { appels, clavier, element } = simule({ enfonce, erreur: panne });
        let rendue: unknown;
        await presserTouche(
          clavier,
          touche,
          surElement ? element : undefined,
        ).catch((erreur) => {
          rendue = erreur;
        });
        expect(rendue).toBe(panne);
        expect(appels).toEqual([
          `${surElement ? "element" : "clavier"} ${touche}`,
          ...enfonce.map((partie) => `down ${partie}`),
          ...relachees,
        ]);
      }
    },
  );

  test("un relâchement qui échoue ne masque pas l'erreur d'origine, et n'empêche pas les suivants", async () => {
    const { appels, clavier, element } = simule(
      { enfonce: ["Control", "Shift"], erreur: panne },
      new Set(["Shift"]),
    );
    let rendue: unknown;
    await presserTouche(clavier, "Control+Shift+Enter", element).catch(
      (erreur) => {
        rendue = erreur;
      },
    );
    expect(rendue).toBe(panne);
    expect(appels.slice(-2)).toEqual(["up Shift", "up Control"]);
  });

  test("un relâchement qui attend une page occupée est borné : le suivant part, et l'erreur d'origine est rendue à temps", async () => {
    for (const surElement of [false, true]) {
      const { appels, clavier, element } = simule(
        { enfonce: ["Control", "Shift"], erreur: panne },
        new Set(),
        new Set(["Shift", "Control"]),
      );
      const debut = Date.now();
      let rendue: unknown;
      await avant(
        presserTouche(
          clavier,
          "Control+Shift+Enter",
          surElement ? element : undefined,
          undefined,
          50,
        ).catch((erreur) => {
          rendue = erreur;
        }),
        2_000,
      );
      expect(rendue).toBe(panne);
      expect(appels.slice(-2)).toEqual(["up Shift", "up Control"]);
      // Deux relâchements de 50 ms au plus chacun, loin des 2 s du test.
      expect(Date.now() - debut).toBeLessThan(1_000);
    }
  });

  test("la borne par défaut est d'une seconde par touche", () => {
    expect(RELACHEMENT_MS).toBe(1_000);
  });
});

/**
 * Tous les chemins passent par `presserTouche` : la touche d'un collègue IA, avec ou sans ref, celle
 * d'une frappe envoyée, celle de la personne qui a pris la main, et l'envoi d'une connexion. Un appel
 * direct au clavier ou à `press` de Playwright, ailleurs dans `src/`, en ouvrirait un qui laisse une
 * touche enfoncée après un échec.
 */
describe("une seule fonction de pression dans l'ordinateur (#997)", () => {
  const SRC = join(import.meta.dir, "..", "src");
  const PRESSION_DIRECTE =
    /\.(press|pressSequentially)\(|keyboard\s*\.\s*(down|up|type)\(/;

  test("aucune pression directe hors de `pression-touche.ts`, dans tout `src/`, sous-dossiers compris", () => {
    const fichiers = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .map((fichier) => fichier.split(sep).join("/"))
      .filter((fichier) => /\.(ts|tsx|js|mjs)$/.test(fichier));
    // Le fichier de la fonction, et au moins un chemin qui l'appelle : la liste lit bien `src/`.
    expect(fichiers).toContain("pression-touche.ts");
    expect(fichiers).toContain("index.ts");
    const directes: string[] = [];
    for (const fichier of fichiers) {
      if (fichier === "pression-touche.ts") continue;
      readFileSync(join(SRC, fichier), "utf8")
        .split("\n")
        .forEach((ligne, rang) => {
          if (PRESSION_DIRECTE.test(ligne))
            directes.push(`${fichier}:${rang + 1}: ${ligne.trim()}`);
        });
    }
    expect(directes).toEqual([]);
  });

  test("le motif voit bien une pression directe", () => {
    for (const ligne of [
      "await target.keyboard.press(body.key);",
      "await element.press(key, acting);",
      'await field.press("Enter", { timeout });',
      'await page.keyboard.down("Control");',
      "await target.keyboard.type(text);",
      'await locator.pressSequentially("abc");',
    ])
      expect(PRESSION_DIRECTE.test(ligne)).toBe(true);
    expect(
      PRESSION_DIRECTE.test("await presserTouche(target.keyboard, key);"),
    ).toBe(false);
  });
});
