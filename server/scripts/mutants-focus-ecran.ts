// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du focus à un changement d'écran (#832) : à la fin d'une navigation qui change de chemin,
 * le focus va au titre du nouvel écran (`h1` de `PageShell`, ou celui de l'écran, #976), ou à son cadre
 * (`<main>`), sauf pour un
 * paramètre de l'adresse, des données relues, le premier affichage, un écran qui a déjà le focus, un
 * onglet de l'écran, et un menu ou une fenêtre ouverts.
 *
 *   bun server/scripts/mutants-focus-ecran.ts         # depuis la racine
 *   bun server/scripts/mutants-focus-ecran.ts 3 12    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Aucune
 * de ces suites n'a besoin de base de données. Le vrai navigateur
 * (`mouvement-signature-navigateur.test.tsx`, `OPENBOT_APP_BROWSER=1`) ne compte pas ici : sans
 * navigateur, il se met de côté.
 *
 * Sur le modèle de `mutants-ecrans-masques.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

// Les suites.
const FOCUS = "app/tests/focus-changement-ecran.test.tsx";
const ROUTER = "app/tests/router.test.ts";

// Les fichiers mutés.
const SCREEN_FOCUS = "app/src/lib/screen-focus.ts";
const ROUTER_FILE = "app/src/router.tsx";
const PAGE_PARTS = "app/src/components/layout/page-parts.tsx";

type Group =
  | "Quand"
  | "Ce qui garde le focus"
  | "Où"
  | "Menus et fenêtres"
  | "Branchement";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: Group;
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // Quand : un chemin qui change, après un premier affichage.
  {
    name: "un paramètre de l'adresse (un filtre) déplace le focus",
    group: "Quand",
    file: SCREEN_FOCUS,
    from: "if (change.fromLocation === undefined || !change.pathChanged)",
    to: "if (change.fromLocation === undefined)",
    suites: [FOCUS],
  },
  {
    name: "le premier affichage déplace le focus",
    group: "Quand",
    file: SCREEN_FOCUS,
    from: "if (change.fromLocation === undefined || !change.pathChanged)",
    to: "if (!change.pathChanged)",
    suites: [FOCUS],
  },
  // Ce qui garde le focus : l'écran qui l'a déjà, l'onglet de l'écran.
  {
    name: "un champ pris au montage perd le focus au profit du titre",
    group: "Ce qui garde le focus",
    file: SCREEN_FOCUS,
    from: "active !== screen && screen.contains(active))",
    to: "active !== screen && false)",
    suites: [FOCUS],
  },
  {
    name: "le cadre qui a le focus compte pour un élément de l'écran",
    group: "Ce qui garde le focus",
    file: SCREEN_FOCUS,
    from: "if (screen && active && active !== screen && screen.contains(active))",
    to: "if (screen && active && screen.contains(active))",
    suites: [FOCUS],
  },
  {
    name: "l'onglet d'où part la navigation n'est pas lu",
    group: "Ce qui garde le focus",
    file: SCREEN_FOCUS,
    from: "    departure = departureFrom(doc.activeElement, screenOf(doc));\n",
    to: "",
    suites: [FOCUS],
  },
  {
    name: "un onglet de l'écran envoie le focus au titre, pas à son jumeau",
    group: "Ce qui garde le focus",
    file: SCREEN_FOCUS,
    from: 'if (link.getAttribute("href") === departure.tab) return { to: link };',
    to: 'if (link.getAttribute("href") === departure.tab) break;',
    suites: [FOCUS],
  },
  {
    name: "un lien hors d'un `<nav>` de l'écran compte pour un onglet",
    group: "Ce qui garde le focus",
    file: SCREEN_FOCUS,
    from: "if (!link || !nav || !screen?.contains(nav)) return { tab: null };",
    to: "if (!link) return { tab: null };",
    suites: [FOCUS],
  },
  // Où : le titre, sinon le cadre, focalisable le temps d'avoir le focus.
  {
    name: "le focus va au cadre même quand l'écran a un titre",
    group: "Où",
    file: SCREEN_FOCUS,
    from: "  if (title || !screen) return title;\n",
    to: "  if (screen) return screen;\n",
    suites: [FOCUS],
  },
  {
    name: "le cadre n'est pas rendu focalisable",
    group: "Où",
    file: SCREEN_FOCUS,
    from: '  target.setAttribute("tabindex", "-1");\n',
    to: "",
    suites: [FOCUS],
  },
  {
    name: "le `h1` d'un écran sans `PageShell` ne reçoit pas le focus (#976)",
    group: "Où",
    file: SCREEN_FOCUS,
    from: "if (!heading.closest(NOT_SCREEN_TITLE)) return heading;",
    to: "break;",
    suites: [FOCUS],
  },
  {
    name: "un titre écrit dans une conversation passe pour celui de l'écran (#976)",
    group: "Où",
    file: SCREEN_FOCUS,
    from: "if (!heading.closest(NOT_SCREEN_TITLE)) return heading;",
    to: "return heading;",
    suites: [FOCUS],
  },
  {
    name: "le titre du panneau de détails passe pour celui de l'écran (#976)",
    group: "Où",
    file: SCREEN_FOCUS,
    from: '[data-streamdown], [data-slot="detail-pane"]',
    to: "[data-streamdown]",
    suites: [FOCUS],
  },
  {
    name: "changer de fenêtre fait perdre le focus au cadre (#976)",
    group: "Où",
    file: SCREEN_FOCUS,
    from: "    if (doc.hasFocus()) release();\n    else doc",
    to: "    release();\n    doc",
    suites: [FOCUS],
  },
  {
    name: "le cadre reste focalisable quand le focus l'a quitté pendant l'absence (#976)",
    group: "Où",
    file: SCREEN_FOCUS,
    from: "    if (doc.activeElement !== target) release();\n  };\n",
    to: "  };\n",
    suites: [FOCUS],
  },
  {
    name: "le cadre reste focalisable après avoir perdu le focus",
    group: "Où",
    file: SCREEN_FOCUS,
    from: '  else target.addEventListener("blur", onBlur);\n',
    to: "",
    suites: [FOCUS],
  },
  {
    name: "un cadre qui refuse le focus reste focalisable",
    group: "Où",
    file: SCREEN_FOCUS,
    from: "  if (doc.activeElement !== target) release();\n  else ",
    to: "  ",
    suites: [FOCUS],
  },
  {
    name: "le titre de `PageShell` n'est focalisable que le temps d'avoir le focus",
    group: "Où",
    file: PAGE_PARTS,
    from: "          tabIndex={-1}\n",
    to: "",
    suites: [FOCUS],
  },
  // Menus et fenêtres : ils gardent le focus, et le titre le reçoit s'ils le perdent en se fermant.
  {
    name: "un menu ouvert perd le focus au profit du titre",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: "  if (holder) return { heldBy: holder };\n",
    to: "",
    suites: [FOCUS],
  },
  {
    name: "un menu qui perd le focus en se fermant le laisse perdu",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: "    if (target) focusArrival(target);\n  };\n",
    to: "  };\n",
    suites: [FOCUS],
  },
  {
    name: "un menu qui rend le focus au nouvel écran le voit repris par le titre",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: "if (screenOf(doc)?.contains(active) || active?.closest(HOLDS_FOCUS)) return;",
    to: "if (active?.closest(HOLDS_FOCUS)) return;",
    suites: [FOCUS],
  },
  {
    name: "un menu qui rend le focus à une autre fenêtre le voit repris par le titre (#976)",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: "if (screenOf(doc)?.contains(active) || active?.closest(HOLDS_FOCUS)) return;",
    to: "if (screenOf(doc)?.contains(active)) return;",
    suites: [FOCUS],
  },
  {
    name: "un menu qui rend le focus à la barre de gauche l'y laisse (#976)",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: "if (screenOf(doc)?.contains(active) || active?.closest(HOLDS_FOCUS)) return;",
    to: "if (!focusLost(active, doc)) return;",
    suites: [FOCUS],
  },
  {
    name: "un paramètre qui change pendant qu'un menu se ferme arrête l'attente (#976)",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: '    if ("stay" in next) return;\n',
    to: '    waiting();\n    waiting = () => {};\n    if ("stay" in next) return;\n',
    suites: [FOCUS],
  },
  {
    name: "on n'attend plus qu'un menu se ferme",
    group: "Menus et fenêtres",
    file: SCREEN_FOCUS,
    from: "      if (view.performance.now() < until)\n        frame = view.requestAnimationFrame(check);\n",
    to: "",
    suites: [FOCUS],
  },
  // Branchement : le routeur de l'application suit les changements d'écran.
  {
    name: "le routeur de l'application ne suit pas les changements d'écran",
    group: "Branchement",
    file: ROUTER_FILE,
    from: "followScreenChanges(router);\n",
    to: "",
    suites: [ROUTER],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`) : textes vérifiés avant la première
 * suite, une borne par suite, le fichier muté rendu même sur un signal. `BANC_A_SEC=1` ne fait que
 * le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
