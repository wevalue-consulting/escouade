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
import { de } from "@openbot/shared/elision";
import { stringify } from "yaml";
import { createAccueil } from "../src/accueil/propositions";
import {
  CATALOGUE_LIVRE,
  type Catalogue,
  chargerCatalogue,
  FicheEcarteeError,
  validerFiche,
} from "../src/catalogue/fiches";
import { CATALOGUE, WEB_RESEARCH_VENDORS } from "../src/plugins/catalogue";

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
    // Un outil écrit en liste est montré en liste : la raison ne le fait pas passer pour un nom.
    premier(fiche).applications = [
      { type: "grist", tools: [["read_records"]] },
    ];
    expect(ecartee(fiche)).toBe(
      "Fiche écartée : l'application 1 de « Essai » (Grist) nomme l'outil « [\"read_records\"] », qui n'est pas un nom d'outil.",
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

  test("une fiche ne demande que des applications que l'administration ou le déploiement font tourner", () => {
    const admises = [
      "grist",
      "lasuite-docs",
      "lasuite-drive",
      "messagerie",
      "albert",
      "searxng",
      "routines",
    ];
    const SEULES =
      "Une fiche ne demande que des applications que l'administration ou le déploiement font tourner : La Suite numérique, la messagerie de l'organisation, Albert, la recherche du déploiement et les Routines.";
    // Chaque entrée du catalogue des applications, y compris une entrée ajoutée plus tard : admise
    // seulement si elle est nommée ici.
    for (const entree of CATALOGUE) {
      const fiche = base();
      premier(fiche).applications = [
        {
          type: entree.key,
          tools: [entree.readTools?.[0] ?? entree.writeTools[0] ?? "outil"],
        },
      ];
      premier(fiche).action_rules = [];
      premier(fiche).starter_suggestions = [];
      if (admises.includes(entree.key)) {
        expect(lire(fiche).applications).toEqual([entree.key]);
        continue;
      }
      const raison = ecartee(fiche);
      // Les fournisseurs que le serveur n'ouvre que si l'exploitant les nomme : sa propre décision.
      if (WEB_RESEARCH_VENDORS.includes(entree.vendor.toLowerCase()))
        expect(raison).toBe(
          `Fiche écartée : l'application 1 de « Essai » est ${entree.title}, un fournisseur hors de l'Union européenne que les réglages souverains n'ouvrent pas. ${SEULES}`,
        );
      else
        expect(raison).toBe(
          `Fiche écartée : l'application 1 de « Essai » est ${entree.title}, ${de(entree.vendor)}, qu'une fiche ne demande pas. ${SEULES}`,
        );
    }
    // Les trois fournisseurs de recherche, avec ou sans clé, et les trois applications d'éditeurs
    // américains qu'ouvre un administrateur, sont tous écartés.
    const ecartees = CATALOGUE.filter(
      (entree) => !admises.includes(entree.key),
    ).map(({ key }) => key);
    expect(ecartees).toEqual(
      expect.arrayContaining([
        "parallel",
        "parallel-authenticated",
        "exa",
        "exa-authenticated",
        "firecrawl",
        "firecrawl-authenticated",
        "google-drive",
        "notion",
        "microsoft-365",
      ]),
    );
    for (const key of admises)
      expect(
        WEB_RESEARCH_VENDORS.includes(
          String(
            CATALOGUE.find((entree) => entree.key === key)?.vendor,
          ).toLowerCase(),
        ),
      ).toBe(false);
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

  test("un champ inconnu dans une compétence ou dans une proposition écarte la fiche aussi", () => {
    const competence = {
      slug: "suivi-hebdomadaire",
      title: "Suivi hebdomadaire",
      summary: "Fait le point de la semaine.",
      instructions: "List what changed this week.",
      tools: ["grist/read_records"],
    };
    // Une règle glissée dans une compétence : le lecteur du paquet l'ignorerait sans rien dire.
    const avecRegle = base();
    avecRegle.skills = [
      { ...competence, action_rules: [{ behaviour: "allow" }] },
    ];
    expect(ecartee(avecRegle)).toBe(
      "Fiche écartée : la compétence « suivi-hebdomadaire » porte le champ « action_rules », que le format des fiches n'a pas.",
    );
    const sansSlug = base();
    sansSlug.skills = [competence, { kind: "skill" }];
    expect(ecartee(sansSlug)).toBe(
      "Fiche écartée : la compétence 2 porte le champ « kind », que le format des fiches n'a pas.",
    );
    const proposition = base();
    premier(proposition).starter_suggestions = [
      {
        title: "Ajouter un dossier",
        message: "Ajoutez.",
        tools: [],
        behaviour: "allow",
      },
    ];
    expect(ecartee(proposition)).toBe(
      "Fiche écartée : la proposition 1 du collègue « essai » porte le champ « behaviour », que le format des fiches n'a pas.",
    );
    // Les champs du format passent, compétences comprises.
    const juste = base();
    juste.skills = [competence];
    expect(lire(juste).skills.map(({ slug }) => slug)).toEqual([
      "suivi-hebdomadaire",
    ]);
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
      "Fiche écartée : l'identifiant « essai » est déjà celui d'essai.yaml.",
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
      "Proposition “Lister” écartée : elle demande grist/list_documents, que la fiche ne donne ni à “Essai” ni à un collègue qu'il peut solliciter.",
    ]);
  });

  test("une proposition peut demander un outil du collègue qu'elle consulte, pas celui d'un autre", () => {
    const consultee = base();
    const suivi = premier(consultee);
    const coordination = {
      id: "coordination",
      name: "Coordination",
      title: "Coordination",
      role_description: "Répartit.",
      type: "built-in",
      system_prompt: "Tu coordonnes.",
      can_ask: ["essai"],
      starter_suggestions: [
        {
          title: "Faire le point",
          message: "Demandez au suivi où en sont les dossiers.",
          tools: ["grist/read_records"],
        },
      ],
    };
    consultee.agents = [coordination, suivi];
    const lue = lire(consultee);
    expect(lue.propositionsEcartees).toEqual([]);
    expect(lue.agents[0]?.starterSuggestions.map(({ tools }) => tools)).toEqual(
      [["grist/read_records"]],
    );
    // Sans le droit de le consulter, l'outil du suivi n'est pas à sa portée.
    const sansDroit = base();
    sansDroit.agents = [{ ...coordination, can_ask: [] }, premier(base())];
    const sansDroitLue = lire(sansDroit);
    expect(sansDroitLue.agents[0]?.starterSuggestions).toEqual([]);
    expect(sansDroitLue.propositionsEcartees).toEqual([
      {
        agent: "coordination",
        title: "Faire le point",
        tool: "grist/read_records",
        raison:
          "Proposition “Faire le point” écartée : elle demande grist/read_records, que la fiche ne donne ni à “Coordination” ni à un collègue qu'il peut solliciter.",
      },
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

  test("la proposition de la coordination déclare les lectures de Grist du suivi : sans Grist branché, l'accueil ne la montre pas", async () => {
    const { catalogue } = await charger(CATALOGUE_LIVRE);
    const coordination = catalogue.fiches
      .find(({ id }) => id === "equipe-subventions")
      ?.agents.find(({ key }) => key === "coordination");
    expect(coordination?.applications).toEqual([]);
    const [proposition] = coordination?.starterSuggestions ?? [];
    expect(proposition?.title).toBe("Faire le point sur les dossiers");
    expect(proposition?.tools).toEqual([
      "grist/list_documents",
      "grist/list_tables",
      "grist/read_records",
    ]);
    // L'accueil d'une personne, sans Grist parmi les applications du déploiement : la proposition
    // n'est pas retenue, et la personne voit les tâches générales. Avec `tools: []`, elle l'était.
    const accueil = await createAccueil({
      paquet: [
        {
          id: "coordination",
          starterSuggestions: coordination?.starterSuggestions ?? [],
        },
      ],
      collegues: async () => [
        {
          id: "coordination",
          name: "Coordination des subventions",
          roleDescription: "Répartit.",
          avatarSeed: "tete-19",
          systemOwned: false,
        },
      ],
      serveurs: async () => [],
      connexions: async () => new Set(),
      accesAuCoffre: async () => false,
    }).pour({ id: "personne", role: "user" });
    expect(accueil.generales).toBe(true);
    expect(accueil.propositions.map(({ title }) => title)).not.toContain(
      "Faire le point sur les dossiers",
    );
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
