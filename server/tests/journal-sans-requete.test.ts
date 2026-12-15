// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#549) : une ligne de journal qui dit qu'une écriture au registre a échoué ne recopie ni
 * la requête ni ses valeurs.
 *
 * Un échec de requête de drizzle met la requête entière et toutes ses valeurs dans son `message` :
 * l'adresse d'une personne retirée, l'identifiant d'un collègue IA, le contenu d'une ligne. Une ligne
 * de journal qui écrit `String(error)` ou `error.message` les recopie dans le journal du serveur, que
 * l'on garde et que l'on lit ailleurs que le registre. Ces lignes passent donc par
 * `reasonWithoutStatement`, qui ne garde que la plainte du pilote.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { TurnStoppedError } from "@openbot/toolkit/run-turn";
import { auditRoutineStore, retirerEtArreter } from "../src/admin/controls";
import { inscrireLArret } from "../src/agents/tour-arrete";
import type { AuditStore } from "../src/audit";

const SOURCES = join(import.meta.dir, "..", "src");

/** Les lignes d'échec d'écriture au registre se reconnaissent à leur nom… */
const NOM_DU_REGISTRE = /audit|not-recorded|unrecorded|non-inscrit/;

/** …ou sont nommées ici, quand leur nom ne le dit pas. */
const AUSSI = [
  "model-usage-write-failed",
  "headless-capability-check-failed",
  "scim-offboard-failed",
  "changement-refuse-sans-trace",
  "opentag-slack-trigger-error",
  // Le journal des actions (`action_records`) : le même défaut, hors de `audit_events`.
  "action-record-failed",
  "action-record-purge-failed",
];

/** Ce que le nom attrape et qui n'écrit pas au registre. */
const HORS_DU_REGISTRE: Record<string, string> = {
  "audit-ask-model-failed":
    "l'appel au modèle d'une question posée au registre, pas une écriture",
  "routine-activity-unrecorded":
    "le message d'activité d'une routine dans sa conversation, pas le registre",
};

/** Celles qui doivent exister : sans elles, le test passerait sans rien lire. */
const ATTENDUES = [
  "turn-stopped-audit-error",
  "sign-in-audit-write-failed",
  "scim-offboard-failed",
  "scim-provision-audit-write-failed",
  "routine-dispatch-audit-write-failed",
  "policy-change-unrecorded",
  "recorder-refusal-audit-write-failed",
  "model-usage-write-failed",
  "consultation-audit-error",
  "audit-export-non-inscrit",
  "audit-export-interruption-non-inscrite",
  "bot-audit-write-failed",
  "follow-up-audit-write-failed",
  "enterprise-audit-failed",
  "action-record-failed",
  "action-record-purge-failed",
];

/**
 * Une écriture au registre, ou au journal des actions. Escouade (#909) : aussi une écriture dans la
 * transaction d'un changement (`inscrire`, `inscription(`, `inscriptions(`), et le refus qui la suit
 * (`journaliserLeRefus(`) : Bun imprime la `cause` d'un `TraceRefuseeError`, requête et valeurs
 * comprises, à qui la reçoit brute.
 */
const ECRITURE =
  /recordAuditEvent\(|recordWithoutStopping\(|auMieux\(|\.insert\(auditEvents\)|\.recordAction\(|\.purgeActions\(|recordModelUsage\(|inscrire|inscriptions?(?:<[^>]*>)?\(|journaliserLeRefus\(/;
/** Les lignes qui suivent une écriture, où se trouve ce qui la rattrape quand elle échoue. */
const FENETRE = 45;

/** Celles que la lecture doit voir, sans quoi elle ne lirait rien. */
const APPELS_ATTENDUS = [
  "Could not record a refused agent dial.",
  "Could not record a refused external Bot run.",
  "action-record-failed",
  "turn-stopped-audit-error",
];

/**
 * Escouade (#909) : le nom qu'un `catch` donne à l'erreur (`catch (raison)`, `.catch((raison) =>`,
 * `.catch(async (raison) =>`), quel qu'il soit : une erreur brute ne change pas de nature en
 * changeant de nom.
 */
const PRISE = /\bcatch\s*\(\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)/g;

/** Les noms d'erreur pris par un `catch` dans ces lignes. */
export function nomsPris(texte: string): string[] {
  return [...texte.matchAll(PRISE)].flatMap((prise) =>
    prise[1] ? [prise[1]] : [],
  );
}

type Appel = { ou: string; appel: string; noms: string[] };

/**
 * L'appel au journal qui commence à la ligne `n`, entier et sans ses commentaires, ou rien si cette
 * ligne n'en ouvre pas.
 */
function appelA(lignes: string[], n: number): string | undefined {
  const debut = lignes[n]?.search(/console\.(?:error|warn|log)\(/) ?? -1;
  if (debut === -1) return undefined;
  const texte = lignes
    .slice(n, n + 20)
    .join("\n")
    .slice(debut);
  let profondeur = 0;
  let fin = texte.length;
  for (let k = 0; k < texte.length; k++) {
    if (texte[k] === "(") profondeur++;
    if (texte[k] === ")" && --profondeur === 0) {
      fin = k + 1;
      break;
    }
  }
  return texte
    .slice(0, fin)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

/**
 * Chaque `console.error`, `console.warn` ou `console.log` qui suit une écriture, l'appel entier, et
 * les noms d'erreur que les `catch` ont pris entre l'écriture et lui.
 */
function appelsAuJournal(): Appel[] {
  const trouves: Appel[] = [];
  for (const chemin of fichiers(SOURCES)) {
    const lignes = readFileSync(chemin, "utf8").split("\n");
    const vus = new Set<number>();
    lignes.forEach((ligne, index) => {
      if (!ECRITURE.test(ligne)) return;
      for (let n = index; n < Math.min(index + FENETRE, lignes.length); n++) {
        if (vus.has(n)) continue;
        const appel = appelA(lignes, n);
        if (appel === undefined) continue;
        vus.add(n);
        trouves.push({
          ou: `${relative(SOURCES, chemin)}:${n + 1}`,
          appel,
          noms: nomsPris(lignes.slice(index, n + 1).join("\n")),
        });
      }
    });
  }
  return trouves;
}

/**
 * Escouade (#984) : dans ces dossiers, chaque appel au journal est lu, qu'il suive une écriture au
 * registre ou non, quel que soit le nom de sa ligne. Une erreur levée là vient souvent de la base :
 * le retrait par l'annuaire (`offboard-retire-failed`, qui ne suit aucune écriture et dont le nom ne
 * dit pas le registre), la lecture des réglages, la date d'une connexion. Y passer par
 * `reasonWithoutStatement` ne coûte rien : il rend tel quel le message de toute autre erreur.
 */
const LUS_EN_ENTIER = ["admin", "auth", "identity", "people"];

/** Ce que la lecture prend pour une erreur brute, et qui n'en est pas une. */
const PAS_UNE_ERREUR_BRUTE: Record<string, string> = {
  "identity-github-callback-failed":
    "le message d'un `GithubOAuthError` seulement, une phrase fixe de ce module ; de toute autre erreur, son nom",
};

/** Celles que la lecture doit voir, sans quoi elle ne lirait rien. */
const APPELS_ATTENDUS_EN_ENTIER = [
  "offboard-retire-failed",
  "offboard-computers-failed",
  "enterprise-controls-refresh-failed",
  "capability-check-failed",
  "sign-in-stamp-write-failed",
  "entra-token-sign-in-refused",
];

/** Le nombre de lignes, avant un appel, où chercher le `catch` qui a pris son erreur. */
const FENETRE_DU_CATCH = 20;

/** Chaque appel au journal de ces dossiers, et les noms d'erreur pris par un `catch` juste avant. */
function appelsDesDossiers(dossiers: readonly string[]): Appel[] {
  const trouves: Appel[] = [];
  for (const dossier of dossiers) {
    for (const chemin of fichiers(join(SOURCES, dossier))) {
      const lignes = readFileSync(chemin, "utf8").split("\n");
      lignes.forEach((_, n) => {
        const appel = appelA(lignes, n);
        if (appel === undefined) return;
        trouves.push({
          ou: `${relative(SOURCES, chemin)}:${n + 1}`,
          appel,
          noms: nomsPris(
            lignes.slice(Math.max(0, n - FENETRE_DU_CATCH), n + 1).join("\n"),
          ),
        });
      });
    }
  }
  return trouves;
}

/**
 * Une erreur brute : passée telle quelle (Bun l'imprime, requête et valeurs comprises), en
 * propriété d'un objet (`JSON.stringify` en garde `query` et `params`), ou recopiée par
 * `String(…)`, `.message` ou `.stack`.
 */
const NOMS_D_ERREUR = ["error", "err", "e", "failure", "cause"];
function brute(appel: string, pris: readonly string[] = []): boolean {
  /*
   * Escouade (#984) : ce qui passe par `reasonWithoutStatement` est retiré avant la lecture, et cela
   * seulement. Un appel qui y passe une fois ne dit rien du reste de l'appel : une autre propriété
   * peut encore recopier l'erreur (`cause: String(error)`).
   */
  const lu = appel.replace(
    /\b(?:reasonW|w)ithoutStatement\([^()]*\)/g,
    "sansRequete",
  );
  const ERREUR = `(?:${[...new Set([...NOMS_D_ERREUR, ...pris])]
    .map((nom) => nom.replace(/\$/g, "\\$"))
    .join("|")})`;
  return (
    new RegExp(`[(,{]\\s*${ERREUR}\\s*[,)}]`).test(lu) ||
    new RegExp(`String\\(${ERREUR}\\)`).test(lu) ||
    new RegExp(`\\b${ERREUR}\\.(?:message|stack)\\b`).test(lu)
  );
}

function fichiers(dossier: string): string[] {
  return readdirSync(dossier, { withFileTypes: true }).flatMap((entree) => {
    const chemin = join(dossier, entree.name);
    if (entree.isDirectory()) return fichiers(chemin);
    return entree.name.endsWith(".ts") ? [chemin] : [];
  });
}

type Ligne = { type: string; ou: string; objet: string };

/** Chaque objet de journal nommé `type: "…"`, de sa clé `type` à la fin de l'objet. */
function lignesDeJournal(): Ligne[] {
  const trouvees: Ligne[] = [];
  for (const chemin of fichiers(SOURCES)) {
    const lignes = readFileSync(chemin, "utf8").split("\n");
    lignes.forEach((ligne, index) => {
      const type = ligne.match(/^\s*type: "([a-z0-9-]+)",/)?.[1];
      if (!type) return;
      // La fin de l'objet : là où ses accolades se referment, objets imbriqués compris.
      let profondeur = 0;
      const fin = lignes.findIndex((suite, n) => {
        if (n <= index) return false;
        profondeur +=
          (suite.match(/{/g)?.length ?? 0) - (suite.match(/}/g)?.length ?? 0);
        return profondeur < 0;
      });
      trouvees.push({
        type,
        ou: `${relative(SOURCES, chemin)}:${index + 1}`,
        // Sans ses commentaires, qui ont le droit de nommer ce qu'il ne faut pas écrire.
        objet: lignes
          .slice(index, fin === -1 ? index + 12 : fin)
          .join("\n")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, ""),
      });
    });
  }
  return trouvees;
}

describe("les appels au journal qui suivent une écriture au registre", () => {
  const appels = appelsAuJournal();

  test("sont tous lus", () => {
    for (const attendu of APPELS_ATTENDUS)
      expect(appels.some(({ appel }) => appel.includes(attendu))).toBe(true);
  });

  test("ne reçoivent aucune erreur brute", () => {
    expect(
      appels
        .filter(({ appel, noms }) => brute(appel, noms))
        .map(({ ou }) => ou),
    ).toEqual([]);
  });

  // Escouade (#909) : sans quoi un refus dans la transaction d'un changement passerait inaperçu.
  test("lisent aussi ce qui suit une écriture dans la transaction d'un changement, et son refus", () => {
    for (const ecriture of [
      "inscrire(context",
      "inscription(auditStore",
      "inscription<{ runId: string }>(options.auditStore",
      "inscriptions(controls.deps.auditStore",
      "journaliserLeRefus(error)",
    ])
      expect(ECRITURE.test(ecriture)).toBe(true);
    // Un appel que seule une écriture dans la transaction d'un changement fait lire.
    expect(
      appels.some(({ appel }) =>
        appel.includes("current-subject-write-failed"),
      ),
    ).toBe(true);
  });

  test("la lecture reconnaît une erreur brute, sous chacune de ses formes", () => {
    expect(brute('console.error("x", error)')).toBe(true);
    expect(brute('console.warn(\n  "x",\n  failure,\n)')).toBe(true);
    expect(brute('console.error(JSON.stringify({ type: "x", error }))')).toBe(
      true,
    );
    expect(
      brute("console.error(JSON.stringify({ error: String(error) }))"),
    ).toBe(true);
    expect(brute("console.error(JSON.stringify({ error: e.message }))")).toBe(
      true,
    );
    expect(brute('console.error("x", reasonWithoutStatement(error))')).toBe(
      false,
    );
    expect(brute("console.error(JSON.stringify({ error: error.name }))")).toBe(
      false,
    );
    // Escouade (#984) : une propriété qui y passe n'excuse pas l'autre.
    expect(
      brute(
        "console.error(JSON.stringify({ error: String(error), cause: reasonWithoutStatement(error.cause) }))",
      ),
    ).toBe(true);
    expect(
      brute(
        "console.error(JSON.stringify({ error: reasonWithoutStatement(error), cause: reasonWithoutStatement(error.cause) }))",
      ),
    ).toBe(false);
    // Escouade (#909) : sous un autre nom, celui que son `catch` lui a donné.
    expect(nomsPris(".catch((raison) =>\n  console.error(")).toEqual([
      "raison",
    ]);
    expect(nomsPris("} catch (panne) {")).toEqual(["panne"]);
    expect(nomsPris(".catch(async (motif) => {")).toEqual(["motif"]);
    expect(brute('console.error("x", raison)', ["raison"])).toBe(true);
    expect(brute('console.error("x", raison)')).toBe(false);
    expect(
      brute('console.error("x", reasonWithoutStatement(raison))', ["raison"]),
    ).toBe(false);
  });
});

describe("les appels au journal de l'administration, de l'authentification, de l'identité et des personnes", () => {
  const appels = appelsDesDossiers(LUS_EN_ENTIER);

  test("sont tous lus, même sans écriture au registre avant eux", () => {
    for (const attendu of APPELS_ATTENDUS_EN_ENTIER)
      expect(appels.some(({ appel }) => appel.includes(`"${attendu}"`))).toBe(
        true,
      );
  });

  test("ne reçoivent aucune erreur brute", () => {
    expect(
      appels
        .filter(
          ({ appel, noms }) =>
            brute(appel, noms) &&
            !Object.keys(PAS_UNE_ERREUR_BRUTE).some((type) =>
              appel.includes(`"${type}"`),
            ),
        )
        .map(({ ou }) => ou),
    ).toEqual([]);
  });

  test("chaque exception de la lecture existe encore", () => {
    for (const type of Object.keys(PAS_UNE_ERREUR_BRUTE))
      expect(appels.some(({ appel }) => appel.includes(`"${type}"`))).toBe(
        true,
      );
  });
});

describe("les lignes d'échec d'écriture au registre", () => {
  const toutes = lignesDeJournal();
  const duRegistre = toutes.filter(
    ({ type }) =>
      (NOM_DU_REGISTRE.test(type) || AUSSI.includes(type)) &&
      !(type in HORS_DU_REGISTRE),
  );

  test("sont toutes lues", () => {
    const noms = new Set(duRegistre.map(({ type }) => type));
    for (const attendue of ATTENDUES) expect(noms).toContain(attendue);
  });

  test("ne recopient ni le message ni le texte de l'erreur", () => {
    const fuites = duRegistre
      .filter(
        ({ objet }) =>
          /String\((?:error|failure|cause|err|e)\)/.test(objet) ||
          /\.message\b/.test(objet) ||
          (/\berror:/.test(objet) &&
            !/error: reasonWithoutStatement\(|error: [a-z]+ instanceof Error \? [a-z]+\.name/.test(
              objet,
            )),
      )
      .map(({ type, ou }) => `${type} (${ou})`);
    expect(fuites).toEqual([]);
  });
});

/** La forme d'un échec de requête de drizzle : la requête et ses valeurs dans le message. */
function echecDeRequete(): Error {
  return Object.assign(
    new Error(
      'Failed query: insert into "audit_events" ("actor_user_id", "payload") values ($1, $2)\nparams: personne-retiree@exemple.test,{"secret":"valeur-bornee"}',
    ),
    {
      query: 'insert into "audit_events" ("actor_user_id", "payload")',
      params: ["personne-retiree@exemple.test", '{"secret":"valeur-bornee"}'],
      cause: new Error("registre en panne (test #549)"),
    },
  );
}

const registreEnPanne: AuditStore = {
  insert: async () => {
    throw echecDeRequete();
  },
};

async function journal(geste: () => Promise<unknown>): Promise<string[]> {
  const lignes: string[] = [];
  const espion = spyOn(console, "error").mockImplementation(
    (...args: unknown[]) => void lignes.push(String(args[0])),
  );
  try {
    await geste();
  } finally {
    espion.mockRestore();
  }
  return lignes;
}

function sansRequete(lignes: string[], type: string) {
  expect(lignes).toHaveLength(1);
  const ligne = lignes[0] as string;
  expect(JSON.parse(ligne)).toMatchObject({
    type,
    error: "registre en panne (test #549)",
  });
  expect(ligne).not.toContain("insert into");
  expect(ligne).not.toContain("personne-retiree@exemple.test");
  expect(ligne).not.toContain("valeur-bornee");
}

describe("une ligne d'échec d'écriture au registre, à l'exécution", () => {
  test("le tour arrêté (turn-stopped-audit-error) garde la plainte du pilote, sans la requête", async () => {
    const lignes = await journal(() =>
      inscrireLArret(registreEnPanne, {
        error: new TurnStoppedError("arrêté", "person"),
        ownerUserId: "personne-1",
        agentId: "bot-1",
        threadId: "fil-1",
        work: "routine",
        ref: "run-1",
      }),
    );
    sansRequete(lignes, "turn-stopped-audit-error");
  });

  test("un geste d'arrêt au mieux (routine-audit-write-failed) garde la plainte du pilote, sans la requête", async () => {
    const routines = auditRoutineStore(
      {
        create: async () => ({ id: "routine-1" }),
        update: async () => ({ id: "routine-1" }),
        remove: async (_owner: string, _id: string) => undefined,
        setEnabled: async () => undefined,
      },
      registreEnPanne,
    );
    const lignes = await journal(() => routines.remove("personne-1", "r-1"));
    sansRequete(lignes, "routine-audit-write-failed");
  });

  /*
   * Escouade (#984) : un échec de la base pendant le retrait par l'annuaire. Avant, la ligne
   * recopiait `String(error)` : la requête, et l'identifiant de l'accès qu'elle retirait.
   */
  test("le retrait par l'annuaire (offboard-retire-failed) garde la plainte du pilote, sans la requête, et arrête quand même les ordinateurs", async () => {
    let arretes = 0;
    const lignes = await journal(() =>
      retirerEtArreter("personne-1", {
        retirer: async () => {
          throw echecDeRequete();
        },
        arreter: async () => {
          arretes++;
        },
      }),
    );
    sansRequete(lignes, "offboard-retire-failed");
    expect(arretes).toBe(1);
  });

  test("l'arrêt de ses ordinateurs (offboard-computers-failed) garde la plainte du pilote, sans la requête", async () => {
    const lignes = await journal(() =>
      retirerEtArreter("personne-1", {
        retirer: async () => undefined,
        arreter: async () => {
          throw echecDeRequete();
        },
      }),
    );
    sansRequete(lignes, "offboard-computers-failed");
  });
});
