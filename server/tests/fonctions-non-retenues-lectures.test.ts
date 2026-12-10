// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#206, spec 09 §1) : chaque variable lue par le code d'une fonction d'OpenBot non retenue
 * est retirée par la porte (`src/fonctions-non-retenues.ts`) tant que sa clé n'est pas dans
 * `OPENBOT_UPSTREAM_FEATURES`.
 *
 * Une liste de fichiers par fonction. Le test lit leur arbre syntaxique, commentaires exclus, et y
 * cherche les lectures de variables : `process.env.X`, `environment.X` et `env.X`, leurs formes
 * entre crochets, et `f(environment, "X")` (`optional`, `ecrite`, `required`…). Un fichier qui lit
 * aussi par un nom calculé (`env[name]`) voit chacun de ses textes en MAJUSCULES_SOULIGNÉES, et
 * chaque début de nom d'un gabarit (`COMPOSIO_${…}`), compté comme une lecture, sauf ceux qu'il
 * déclare n'être pas des variables. Chaque lecture doit appartenir à l'une des fonctions du fichier
 * (`fonctionDeLaVariable`), ou au bureau et au mobile, toujours retirés.
 *
 * Les fichiers partagés (`config.ts`, `index.ts`…) lisent surtout des variables de fonctions
 * retenues : leurs lectures de variables non retenues sont nommées une à une, et le test vérifie
 * qu'elles y sont encore. Enfin, toute lecture, dans `server/src`, d'une variable que la porte
 * retire est l'une de celles-là : rien n'en lit une sans que cette liste le sache.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  type CleDeFonctionNonRetenue,
  FONCTIONS_NON_RETENUES,
  fonctionDeLaVariable,
  VARIABLES_DU_BUREAU_ET_DU_MOBILE,
} from "../src/fonctions-non-retenues";

const RACINE = join(import.meta.dir, "..", "..");

type Portee = CleDeFonctionNonRetenue | "bureau-et-mobile";

/** Les fichiers de chaque fonction : tout ce qu'ils lisent doit être retiré sans sa clé. */
const FICHIERS_PAR_FONCTION: readonly {
  fonctions: readonly Portee[];
  fichiers: readonly string[];
}[] = [
  {
    fonctions: ["composio"],
    fichiers: [
      "server/src/plugins/composio*.ts",
      "server/src/plugins/composio-client/*.ts",
      "server/src/plugins/deployment-clients.ts",
      "server/src/plugins/route-groups/composio-apps.ts",
    ],
  },
  { fonctions: ["arcade"], fichiers: ["server/src/plugins/arcade*.ts"] },
  {
    fonctions: ["composio", "arcade"],
    fichiers: ["server/src/plugins/provider-wiring.ts"],
  },
  {
    fonctions: ["opentag"],
    fichiers: [
      "server/src/delivery/opentag*.ts",
      "server/src/identity/slack-redeem.ts",
    ],
  },
  { fonctions: ["twilio"], fichiers: ["server/src/delivery/twilio.ts"] },
  {
    // `configuredDeliveryProviders` : Slack et Teams, SMS, notifications sur téléphone.
    fonctions: ["opentag", "twilio", "bureau-et-mobile"],
    fichiers: ["server/src/delivery/routes.ts", "server/src/delivery/push.ts"],
  },
  {
    fonctions: ["inbound-email"],
    fichiers: ["server/src/responsibilities/email.ts"],
  },
  { fonctions: ["voice"], fichiers: ["server/src/voice/*.ts"] },
  {
    fonctions: ["web-bot-auth"],
    fichiers: [
      "server/src/web-bot-auth.ts",
      "agent-computer/src/web-bot-auth.ts",
    ],
  },
  {
    fonctions: ["bureau-et-mobile"],
    fichiers: [
      "server/src/agents/plan-model.ts",
      "server/src/provider-oauth.ts",
    ],
  },
];

/** Les textes en majuscules d'un fichier à lecture calculée qui ne sont pas des variables. */
const PAS_DES_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  // Le mode d'authentification de Composio que ces clients servent.
  "server/src/plugins/deployment-clients.ts": ["S2S_OAUTH2"],
};

/**
 * Les lectures de variables non retenues dans les fichiers partagés, une à une, avec la valeur qui
 * en fait une variable de la fonction quand la variable est partagée.
 */
const LECTURES_PARTAGEES: readonly {
  fichier: string;
  variable: string;
  valeur?: string;
  fonction: Portee;
}[] = [
  {
    fichier: "server/src/config.ts",
    variable: "COMPOSIO_API_KEY",
    fonction: "composio",
  },
  {
    fichier: "server/src/config.ts",
    variable: "ARCADE_API_KEY",
    fonction: "arcade",
  },
  {
    fichier: "server/src/config.ts",
    variable: "OPENBOT_BROKER_PROVIDER",
    valeur: "composio",
    fonction: "composio",
  },
  {
    fichier: "server/src/config.ts",
    variable: "OPENBOT_BROKER_PROVIDER",
    valeur: "arcade",
    fonction: "arcade",
  },
  {
    fichier: "server/src/config.ts",
    variable: "OPENBOT_EDITION",
    valeur: "personal",
    fonction: "personal-edition",
  },
  {
    fichier: "server/src/lieu-des-modeles.ts",
    variable: "VOICE_PROVIDER",
    fonction: "voice",
  },
  {
    fichier: "server/src/lieu-des-modeles.ts",
    variable: "VOICE_BASE_URL",
    fonction: "voice",
  },
  {
    fichier: "server/src/lieu-des-modeles.ts",
    variable: "OPENBOT_MODEL_OAUTH_FILE",
    fonction: "bureau-et-mobile",
  },
  {
    fichier: "server/src/model-catalogue.ts",
    variable: "CLAUDE_CODE_OAUTH_TOKEN",
    fonction: "bureau-et-mobile",
  },
  {
    fichier: "server/src/index.ts",
    variable: "OPENBOT_MODEL_OAUTH_FILE",
    fonction: "bureau-et-mobile",
  },
];

const NOM = /^[A-Z][A-Z0-9_]*$/;
const NOM_SOULIGNE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const DEBUT_DE_NOM = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;

/** `process.env`, ou un paramètre nommé `env` ou `environment`. */
function estLEnvironnement(node: ts.Node): boolean {
  if (ts.isIdentifier(node))
    return node.text === "env" || node.text === "environment";
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "process" &&
    node.name.text === "env"
  );
}

function texteLitteral(node: ts.Node | undefined): string | undefined {
  return node &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

type Releve = {
  /** Les noms lus directement. */
  directes: Set<string>;
  /** Le fichier lit aussi par un nom calculé. */
  calculee: boolean;
  /** Ses textes en MAJUSCULES_SOULIGNÉES. */
  textes: Set<string>;
  /** Les débuts de nom de ses gabarits (`COMPOSIO_` de `COMPOSIO_${…}`). */
  debuts: Set<string>;
};

/** Ce qu'un fichier lit de l'environnement, d'après son arbre syntaxique (les commentaires n'y sont pas). */
function releve(chemin: string): Releve {
  const source = ts.createSourceFile(
    chemin,
    readFileSync(join(RACINE, chemin), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const lu: Releve = {
    directes: new Set(),
    calculee: false,
    textes: new Set(),
    debuts: new Set(),
  };
  const visiter = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      estLEnvironnement(node.expression) &&
      NOM.test(node.name.text)
    )
      lu.directes.add(node.name.text);
    if (
      ts.isElementAccessExpression(node) &&
      estLEnvironnement(node.expression)
    ) {
      const nom = texteLitteral(node.argumentExpression);
      if (nom !== undefined && NOM.test(nom)) lu.directes.add(nom);
      else lu.calculee = true;
    }
    if (ts.isCallExpression(node))
      node.arguments.forEach((argument, index) => {
        const nom = texteLitteral(node.arguments[index + 1]);
        if (estLEnvironnement(argument) && nom !== undefined && NOM.test(nom))
          lu.directes.add(nom);
      });
    const texte = texteLitteral(node);
    if (texte !== undefined && NOM_SOULIGNE.test(texte)) lu.textes.add(texte);
    if (ts.isTemplateExpression(node) && DEBUT_DE_NOM.test(node.head.text))
      lu.debuts.add(node.head.text);
    ts.forEachChild(node, visiter);
  };
  visiter(source);
  return lu;
}

/** Les fichiers d'un motif, depuis la racine du dépôt. */
function fichiersDe(motif: string): string[] {
  return [...new Bun.Glob(motif).scanSync({ cwd: RACINE })].sort();
}

/** La portée qui retire `variable` quand elle vaut `valeur` : sa fonction, le bureau et le mobile, ou aucune. */
function porteeDe(variable: string, valeur?: string): Portee | undefined {
  if (VARIABLES_DU_BUREAU_ET_DU_MOBILE.includes(variable))
    return "bureau-et-mobile";
  return fonctionDeLaVariable(variable, valeur);
}

describe("chaque variable lue par le code d'une fonction non retenue est retirée par la porte (#206)", () => {
  for (const { fonctions, fichiers } of FICHIERS_PAR_FONCTION) {
    for (const motif of fichiers) {
      test(`${motif} (${fonctions.join(", ")})`, () => {
        const trouves = fichiersDe(motif);
        // Un motif qui ne trouve plus rien est à retirer de la liste, avec la fonction partie.
        expect({ motif, trouves: trouves.length > 0 }).toEqual({
          motif,
          trouves: true,
        });
        for (const chemin of trouves) {
          const lu = releve(chemin);
          const lues = [...lu.directes];
          if (lu.calculee) {
            const pas = PAS_DES_VARIABLES[chemin] ?? [];
            lues.push(
              ...[...lu.textes].filter((texte) => !pas.includes(texte)),
            );
            // Un début de nom couvre tout ce qui le suit : la porte doit retirer n'importe quelle suite.
            lues.push(...[...lu.debuts].map((debut) => `${debut}X`));
          }
          for (const variable of lues) {
            const portee = porteeDe(variable);
            expect({
              chemin,
              variable,
              portee,
              retiree: portee !== undefined && fonctions.includes(portee),
            }).toEqual({ chemin, variable, portee, retiree: true });
          }
        }
      });
    }
  }

  test("les exceptions déclarées sont encore dans leur fichier, qui lit encore par un nom calculé", () => {
    for (const [chemin, pas] of Object.entries(PAS_DES_VARIABLES)) {
      const lu = releve(chemin);
      expect({ chemin, calculee: lu.calculee }).toEqual({
        chemin,
        calculee: true,
      });
      for (const texte of pas)
        expect({ chemin, texte, present: lu.textes.has(texte) }).toEqual({
          chemin,
          texte,
          present: true,
        });
    }
  });

  test("chaque lecture partagée est encore dans son fichier, et la porte la retire", () => {
    for (const { fichier, variable, valeur, fonction } of LECTURES_PARTAGEES) {
      expect({
        fichier,
        variable,
        lue: releve(fichier).directes.has(variable),
        portee: porteeDe(variable, valeur),
      }).toEqual({ fichier, variable, lue: true, portee: fonction });
    }
  });

  test("aucun autre fichier de server/src ne lit une variable que la porte retire", () => {
    const connus = new Set(
      FICHIERS_PAR_FONCTION.flatMap(({ fichiers }) =>
        fichiers.flatMap(fichiersDe),
      ),
    );
    const partagees = new Set(
      Object.values(FONCTIONS_NON_RETENUES).flatMap(({ quandElleVaut }) =>
        Object.keys(quandElleVaut ?? {}),
      ),
    );
    const imprevues: string[] = [];
    for (const chemin of fichiersDe("server/src/**/*.ts")) {
      if (connus.has(chemin)) continue;
      for (const variable of releve(chemin).directes) {
        const retiree =
          partagees.has(variable) || porteeDe(variable) !== undefined;
        const declaree = LECTURES_PARTAGEES.some(
          (lecture) =>
            lecture.fichier === chemin && lecture.variable === variable,
        );
        if (retiree && !declaree) imprevues.push(`${chemin} : ${variable}`);
      }
    }
    expect(imprevues).toEqual([]);
  });

  test("le relevé voit les lectures que la porte doit couvrir", () => {
    // Témoins : sans eux, un relevé qui ne verrait plus rien passerait tous les tests ci-dessus.
    expect([...releve("server/src/voice/config.ts").directes].sort()).toEqual([
      "VOICE_API_KEY",
      "VOICE_BASE_URL",
      "VOICE_MODEL",
      "VOICE_NAME",
      "VOICE_PROVIDER",
    ]);
    const livraisons = releve("server/src/delivery/routes.ts");
    expect(livraisons.calculee).toBe(true);
    expect(livraisons.textes.has("TWILIO_ACCOUNT_SID")).toBe(true);
    expect(livraisons.directes.has("OPENBOT_EXPO_PUSH")).toBe(true);
    expect(
      releve("server/src/plugins/deployment-clients.ts").debuts.has(
        "COMPOSIO_",
      ),
    ).toBe(true);
    expect(releve("server/src/config.ts").directes.has("OPENBOT_EDITION")).toBe(
      true,
    );
  });
});
