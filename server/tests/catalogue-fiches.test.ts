// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import {
  CATALOGUE_LIVRE,
  type Catalogue,
  chargerCatalogue,
  FicheEcarteeError,
  validerFiche,
} from "../src/catalogue/fiches";

/*
 * Escouade (#96, spec 02 §1 et §5) : les fiches du catalogue de collègues IA. Le format (identifiant
 * et version, description, applications par type, règles d'action, propositions) ; une fiche qui
 * élargit les règles d'action, ou qui ne suit pas le format, est écartée avec sa raison et le serveur
 * démarre ; une proposition qui ne fait pas que lire est écartée seule ; le catalogue livré.
 */

type Objet = Record<string, unknown>;

/** Une fiche d'un collègue, qui suit le format. */
function base(): Objet {
  return {
    id: "essai",
    version: 1,
    description: {
      name: "Essai",
      avatar_seed: "tete-05",
      summary: [
        "Lit le tableau de suivi.",
        "Ajoute un dossier après validation.",
      ],
      reads: ["Les tableaux Grist."],
      after_approval: ["Ajouter un dossier."],
    },
    agents: [
      {
        id: "essai",
        name: "Essai",
        title: "Suivi",
        role_description: "Tient le suivi.",
        avatar_seed: "tete-05",
        type: "built-in",
        system_prompt: "Tu réponds toujours en français.",
        applications: [
          { type: "grist", tools: ["read_records", "add_records"] },
        ],
        action_rules: [
          { tool_ref: "grist/read_records", effect: "read", behaviour: "ask" },
          { tool_ref: "grist/add_records", behaviour: "hand_off" },
        ],
        starter_suggestions: [
          {
            title: "Lire le suivi",
            message: "Lisez le suivi.",
            tools: ["grist/read_records"],
          },
        ],
      },
    ],
  };
}

/** Le premier collègue d'une fiche, à modifier. */
const premier = (fiche: Objet) => (fiche.agents as Objet[])[0] as Objet;

function lire(fiche: Objet, file = `${String(fiche.id)}.yaml`) {
  return validerFiche(stringify(fiche), file);
}

function ecartee(fiche: Objet, file = `${String(fiche.id)}.yaml`): string {
  try {
    lire(fiche, file);
  } catch (error) {
    expect(error).toBeInstanceOf(FicheEcarteeError);
    const raison = (error as FicheEcarteeError).raison;
    expect(raison).toStartWith("Fiche écartée : ");
    return raison;
  }
  throw new Error("la fiche n'a pas été écartée");
}

const dossiers: string[] = [];
afterAll(() => {
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
});
function dossier(fichiers: Record<string, string>): string {
  const chemin = mkdtempSync(join(tmpdir(), "escouade-fiches-"));
  dossiers.push(chemin);
  for (const [nom, contenu] of Object.entries(fichiers))
    writeFileSync(join(chemin, nom), contenu);
  return chemin;
}

async function charger(
  chemin: string,
): Promise<{ catalogue: Catalogue; journal: Objet[] }> {
  const lignes: string[] = [];
  const catalogue = await chargerCatalogue(chemin, (ligne) =>
    lignes.push(ligne),
  );
  return { catalogue, journal: lignes.map((ligne) => JSON.parse(ligne)) };
}

describe("le format d'une fiche", () => {
  test("identifiant, version, description, applications par type, règles d'action et propositions se lisent", () => {
    const fiche = lire(base());
    expect(fiche.id).toBe("essai");
    expect(fiche.version).toBe(1);
    expect(fiche.file).toBe("essai.yaml");
    expect(fiche.description).toEqual({
      name: "Essai",
      avatarSeed: "tete-05",
      summary: [
        "Lit le tableau de suivi.",
        "Ajoute un dossier après validation.",
      ],
      reads: ["Les tableaux Grist."],
      afterApproval: ["Ajouter un dossier."],
    });
    expect(fiche.applications).toEqual(["grist"]);
    const [agent] = fiche.agents;
    expect(agent?.key).toBe("essai");
    expect(agent?.systemPrompt).toBe("Tu réponds toujours en français.");
    expect(agent?.applications).toEqual([
      { type: "grist", tools: ["read_records", "add_records"] },
    ]);
    expect(agent?.actionRules).toEqual([
      {
        toolRef: "grist/read_records",
        effect: "read",
        scope: "*",
        behaviour: "ask",
      },
      {
        toolRef: "grist/add_records",
        effect: "*",
        scope: "*",
        behaviour: "hand_off",
      },
    ]);
    expect(agent?.starterSuggestions.map(({ title }) => title)).toEqual([
      "Lire le suivi",
    ]);
    expect(fiche.propositionsEcartees).toEqual([]);
  });

  test("une équipe : can_ask ne nomme qu'un collègue de la même fiche", () => {
    const fiche = base();
    const suivi = premier(fiche);
    fiche.agents = [
      {
        id: "coordination",
        name: "Coordination",
        title: "Coordination",
        role_description: "Répartit.",
        type: "built-in",
        system_prompt: "Tu coordonnes.",
        can_ask: ["essai"],
      },
      suivi,
    ];
    expect(lire(fiche).agents.map(({ key, canAsk }) => [key, canAsk])).toEqual([
      ["coordination", ["essai"]],
      ["essai", []],
    ]);
    (fiche.agents as Objet[])[0] = {
      ...(fiche.agents as Objet[])[0],
      can_ask: ["inconnu"],
    };
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : « Coordination » peut solliciter « inconnu », que la fiche ne déclare pas.",
    );
    (fiche.agents as Objet[])[0] = {
      ...(fiche.agents as Objet[])[0],
      can_ask: ["coordination"],
    };
    expect(ecartee(fiche)).toContain("se nomme lui-même dans can_ask");
  });

  test("une fiche livre ses compétences, et un collègue ne reçoit que celles de sa fiche", () => {
    const fiche = base();
    fiche.skills = [
      {
        slug: "suivi-hebdomadaire",
        title: "Suivi hebdomadaire",
        summary: "Fait le point de la semaine.",
        instructions: "List what changed this week.",
        tools: ["grist/read_records"],
      },
    ];
    premier(fiche).skills = ["suivi-hebdomadaire"];
    const lue = lire(fiche);
    expect(lue.skills.map(({ slug }) => slug)).toEqual(["suivi-hebdomadaire"]);
    expect(lue.agents[0]?.skills).toEqual(["suivi-hebdomadaire"]);
    premier(fiche).skills = ["find-a-document"];
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : « Essai » reçoit la compétence « find-a-document », que la fiche ne livre pas.",
    );
  });

  test("une application se désigne par son type au catalogue des applications, avec des outils qu'elle a", () => {
    const fiche = base();
    premier(fiche).applications = [{ type: "tableur", tools: ["lire"] }];
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : l'application 1 de « Essai » a le type « tableur », qui n'est pas dans le catalogue des applications.",
    );
    premier(fiche).applications = [
      { type: "grist", tools: ["read_records", "delete_records"] },
    ];
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : l'application 1 de « Essai » nomme l'outil delete_records, que Grist n'a pas.",
    );
    premier(fiche).applications = [
      {
        type: "grist",
        url: "https://grist.exemple.fr",
        tools: ["read_records"],
      },
    ];
    expect(ecartee(fiche)).toContain("porte le champ « url »");
  });

  test("un collègue externe écarte la fiche : une fiche ne porte pas d'adresse, ni de variable lue", () => {
    const fiche = base();
    premier(fiche).type = "remote-ag-ui";
    expect(ecartee(fiche)).toContain("doit être intégré (type: built-in)");
    const avecVariable = base();
    // Une fiche ne lit aucune variable du déploiement : `${NOM}` y reste tel quel.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte de la fiche, tel qu'il est écrit.
    const tel = "Tu réponds en français. ${HOME}";
    premier(avecVariable).system_prompt = tel;
    expect(lire(avecVariable).agents[0]?.systemPrompt).toBe(tel);
  });

  test("un champ que le format des fiches n'a pas écarte la fiche, et la raison le nomme", () => {
    const enTete = base();
    enTete.approval_team_settings = { enforceAutoReview: false };
    expect(ecartee(enTete)).toBe(
      "Fiche écartée : la fiche porte le champ « approval_team_settings », que le format des fiches n'a pas.",
    );
    for (const champ of ["enhanced_vigilance", "team_lead", "endpoint"]) {
      const fiche = base();
      premier(fiche)[champ] = true;
      expect(ecartee(fiche)).toBe(
        `Fiche écartée : le collègue « essai » porte le champ « ${champ} », que le format des fiches n'a pas.`,
      );
    }
    const description = base();
    (description.description as Objet).icon = "x";
    expect(ecartee(description)).toContain(
      "description porte le champ « icon »",
    );
  });

  test("l'identifiant est le nom du fichier, la version un entier, la description dit trois lignes au plus", () => {
    expect(ecartee(base(), "autre.yaml")).toBe(
      "Fiche écartée : l'identifiant « essai » n'est pas le nom du fichier, autre.yaml.",
    );
    for (const version of [0, 1.5, "1"]) {
      const fiche = base();
      fiche.version = version;
      expect(ecartee(fiche)).toBe(
        "Fiche écartée : version doit être un entier, 1 ou plus.",
      );
    }
    const longue = base();
    (longue.description as Objet).summary = [
      "Un.",
      "Deux.",
      "Trois.",
      "Quatre.",
    ];
    expect(ecartee(longue)).toContain(
      "description.summary doit compter de 1 à 3 lignes, pas 4.",
    );
  });

  test("une faute que le lecteur du paquet relève écarte la fiche aussi, avec sa phrase", () => {
    const fiche = base();
    delete premier(fiche).name;
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : le fichier essai.yaml ne suit pas le format des fiches (agent.name must be a non-empty string).",
    );
  });
});

describe("une fiche qui élargit est écartée, le serveur démarre", () => {
  test("une règle allow : la fiche est écartée, avec la raison que montre l'écran", async () => {
    const fautive = base();
    fautive.id = "fautive";
    premier(fautive).action_rules = [
      { tool_ref: "grist/read_records", behaviour: "ask" },
      { tool_ref: "grist/add_records", behaviour: "allow" },
    ];
    const chemin = dossier({
      "essai.yaml": stringify(base()),
      "fautive.yaml": stringify(fautive),
    });
    // `chargerCatalogue` ne lève pas : c'est ce qui laisse le serveur démarrer.
    const { catalogue, journal } = await charger(chemin);
    expect(catalogue.fiches.map(({ id }) => id)).toEqual(["essai"]);
    const raison =
      "Fiche écartée : la règle 2 autorise grist/add_records sans validation. Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.";
    expect(catalogue.ecartees).toEqual([
      { file: "fautive.yaml", id: "fautive", raison },
    ]);
    expect(journal).toEqual([
      {
        type: "catalogue-entry-skipped",
        file: "fautive.yaml",
        entry: "fautive",
        reason: raison,
      },
    ]);
  });

  test("une règle pre_approved : la fiche est écartée aussi", () => {
    const fiche = base();
    premier(fiche).action_rules = [
      { tool_ref: "grist/add_records", behaviour: "pre_approved" },
    ];
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : la règle 1 autorise grist/add_records sans validation quand la personne l'a demandé dans la conversation. Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.",
    );
  });

  test("dans une équipe, la raison nomme le collègue de la règle", () => {
    const fiche = base();
    fiche.agents = [
      {
        id: "coordination",
        name: "Coordination",
        title: "Coordination",
        role_description: "Répartit.",
        type: "built-in",
        system_prompt: "Tu coordonnes.",
        can_ask: ["essai"],
        action_rules: [{ tool_ref: "*", behaviour: "allow" }],
      },
      premier(base()),
    ];
    expect(ecartee(fiche)).toStartWith(
      "Fiche écartée : la règle 1 de « Coordination » autorise * sans validation.",
    );
  });

  test("ni un fichier illisible, ni un doublon, ni un dossier absent n'arrêtent le chargement", async () => {
    const chemin = dossier({
      "essai.yaml": stringify(base()),
      "essai.yml": stringify(base()),
      "casse.yaml": "id: casse\nagents: [",
      "liste.yaml": "- id: liste",
      "notes.md": "pas une fiche",
    });
    mkdirSync(join(chemin, "dossier.yaml"));
    const { catalogue } = await charger(chemin);
    expect(catalogue.fiches.map(({ file }) => file)).toEqual(["essai.yaml"]);
    expect(catalogue.ecartees.map(({ file, id }) => [file, id])).toEqual([
      ["casse.yaml", null],
      ["dossier.yaml", null],
      ["essai.yml", "essai"],
      ["liste.yaml", null],
    ]);
    expect(catalogue.ecartees[1]?.raison).toBe(
      "Fiche écartée : le fichier dossier.yaml n'a pas pu être lu.",
    );
    expect(catalogue.ecartees[2]?.raison).toBe(
      "Fiche écartée : l'identifiant « essai » est déjà celui de essai.yaml.",
    );
    expect(await charger(join(chemin, "absent"))).toEqual({
      catalogue: { fiches: [], ecartees: [] },
      journal: [],
    });
  });
});

describe("les propositions de première tâche d'une fiche", () => {
  test("une proposition qui ne fait pas que lire est écartée seule : la fiche se charge sans elle", async () => {
    const fiche = base();
    premier(fiche).starter_suggestions = [
      {
        title: "Lire le suivi",
        message: "Lisez.",
        tools: ["grist/read_records"],
      },
      {
        title: "Ajouter un dossier",
        message: "Ajoutez.",
        tools: ["grist/read_records", "grist/add_records"],
      },
    ];
    const { catalogue, journal } = await charger(
      dossier({ "essai.yaml": stringify(fiche) }),
    );
    expect(catalogue.ecartees).toEqual([]);
    const [lue] = catalogue.fiches;
    expect(
      lue?.agents[0]?.starterSuggestions.map(({ title }) => title),
    ).toEqual(["Lire le suivi"]);
    const raison =
      "Proposition “Ajouter un dossier” écartée : elle demande grist/add_records, qui n'est pas une lecture relue.";
    expect(lue?.propositionsEcartees).toEqual([
      {
        agent: "essai",
        title: "Ajouter un dossier",
        tool: "grist/add_records",
        raison,
      },
    ]);
    expect(journal).toEqual([
      {
        type: "starter-suggestion-skipped",
        entry: "essai",
        agentId: "essai",
        title: "Ajouter un dossier",
        tool: "grist/add_records",
        reason: raison,
      },
    ]);
  });

  test("une proposition qui demande un outil que la fiche ne donne pas est écartée seule", () => {
    const fiche = base();
    premier(fiche).starter_suggestions = [
      { title: "Lister", message: "Listez.", tools: ["grist/list_documents"] },
    ];
    const lue = lire(fiche);
    expect(lue.agents[0]?.starterSuggestions).toEqual([]);
    expect(lue.propositionsEcartees.map(({ raison }) => raison)).toEqual([
      "Proposition « Lister » écartée : elle demande grist/list_documents, que la fiche ne donne pas à « Essai ».",
    ]);
  });
});

describe("le catalogue livré", () => {
  test("chaque fiche livrée se charge, sans être écartée, et sans qu'aucune de ses propositions le soit", async () => {
    const { catalogue, journal } = await charger(CATALOGUE_LIVRE);
    expect(catalogue.ecartees).toEqual([]);
    for (const fiche of catalogue.fiches)
      expect({ fiche: fiche.id, ecartees: fiche.propositionsEcartees }).toEqual(
        {
          fiche: fiche.id,
          ecartees: [],
        },
      );
    expect(journal).toEqual([]);
  });

  test("il contient les fiches montrables, et aucune fiche « à venir »", async () => {
    const { catalogue } = await charger(CATALOGUE_LIVRE);
    expect(catalogue.fiches.map(({ id }) => id)).toEqual([
      "equipe-subventions",
      "suivi-subventions",
      "veille",
    ]);
    // « Rédaction administrative » (Docs) et « Courrier entrant » (messagerie) sont à venir (spec 02
    // §5) : aucune fiche livrée ne demande leurs applications.
    for (const fiche of catalogue.fiches)
      expect(
        fiche.applications.filter((type) =>
          ["lasuite-docs", "messagerie"].includes(type),
        ),
      ).toEqual([]);
    const equipe = catalogue.fiches.find(
      ({ id }) => id === "equipe-subventions",
    );
    expect(equipe?.agents.map(({ key, canAsk }) => [key, canAsk])).toEqual([
      ["coordination", ["suivi-subventions"]],
      ["suivi-subventions", []],
    ]);
  });

  test("chaque fiche livrée est sous EUPL, ne fait que resserrer, et ses collègues répondent en français", async () => {
    const { catalogue } = await charger(CATALOGUE_LIVRE);
    for (const fiche of catalogue.fiches) {
      expect(
        readFileSync(join(CATALOGUE_LIVRE, fiche.file), "utf8"),
      ).toStartWith(
        "# SPDX-License-Identifier: EUPL-1.2\n# Copyright (c) 2026 WeValue Consulting\n",
      );
      expect(fiche.description.summary.length).toBeLessThanOrEqual(3);
      for (const agent of fiche.agents) {
        expect(agent.systemPrompt).toContain("toujours en français");
        for (const regle of agent.actionRules)
          expect(["ask", "hand_off"]).toContain(regle.behaviour);
      }
    }
  });
});

describe("au démarrage du serveur", () => {
  const index = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");

  test("le serveur lit le catalogue livré après la synchronisation du paquet, sans rien en attendre qui puisse l'arrêter", () => {
    const chargement = index.indexOf(
      "await chargerCatalogue(CATALOGUE_LIVRE);",
    );
    expect(chargement).toBeGreaterThan(
      index.indexOf("await synchronizeTenantPackage(database, tenantPackage);"),
    );
  });

  test("l'image livre le catalogue à côté du serveur", () => {
    const dockerfile = readFileSync(
      join(import.meta.dir, "../../Dockerfile"),
      "utf8",
    );
    const runtime = dockerfile.slice(
      dockerfile.indexOf("FROM base AS runtime"),
    );
    expect(runtime).toContain("\nCOPY catalogue catalogue\n");
  });
});
