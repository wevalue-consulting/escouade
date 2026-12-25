// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { registeredAgentFromRow } from "../src/copilot";
import {
  createApplicationConfiguration,
  loadTenantPackage,
  validateTenantPackage,
} from "../src/tenant-package";

/*
 * Le paquet de déploiement par défaut d'Escouade : une administration, des collègues IA qui
 * répondent en français.
 */

const DIRECTORY = fileURLToPath(
  new URL("../../examples/service-public", import.meta.url),
);

test("le produit s'appelle Escouade et garde l'identifiant de locataire d'OpenBot", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const brand = createApplicationConfiguration(tenantPackage).brand;
  expect(brand.productName).toBe("Escouade");
  expect(brand.tenantId).toBe("openbot");
});

/*
 * Escouade (#1346, décision D12) : le paquet par défaut présente les collègues IA du site, avec
 * Accueil et sans Chef d'équipe. L'Assistant général vient en tête : c'est lui que l'accueil ouvre.
 * Contrôle interne et le collègue choisi à l'installation n'apparaissent qu'avec leur adresse.
 */
test("une instance neuve a l'Assistant général en tête, Accueil, et plus de Chef d'équipe", async () => {
  const saved = {
    managed: process.env.MANAGED_AGENT_AG_UI_URL,
    picked: process.env.PICKED_HARNESS_URL,
  };
  delete process.env.MANAGED_AGENT_AG_UI_URL;
  delete process.env.PICKED_HARNESS_URL;
  try {
    const tenantPackage = await loadTenantPackage(DIRECTORY);
    expect(tenantPackage.agents.map(({ name }) => name)).toEqual([
      "Assistant général",
      "Dr Éclosion",
      "Courrier",
      "Subventions",
      "Veille",
      "Accueil",
      "Documentation",
    ]);
    expect(tenantPackage.agents.map(({ id }) => id)).not.toContain(
      "chef-equipe",
    );
    const accueil = tenantPackage.agents.find(({ id }) => id === "accueil");
    expect(accueil).toMatchObject({
      name: "Accueil",
      title: "Nouveaux arrivants",
      // La tête de la maquette du site : teinte 4, dôme, sans accessoire.
      avatarSeed: "tete-04",
      type: "built_in",
      skills: ["find-a-document"],
    });
    expect(accueil).not.toHaveProperty("canAsk");
    const consignes = String(accueil?.configuration.systemPrompt);
    expect(consignes).toContain("livret d'accueil");
    // Rien ne part sans la carte de validation.
    expect(consignes).toContain(
      "Avant de créer le livret dans Docs, et avant tout envoi, partage ou invitation, tu présentes l'action et tu attends la validation de l'agent.",
    );
  } finally {
    if (saved.managed !== undefined)
      process.env.MANAGED_AGENT_AG_UI_URL = saved.managed;
    if (saved.picked !== undefined)
      process.env.PICKED_HARNESS_URL = saved.picked;
  }
});

test("chaque collègue IA intégré répond en français, et les identifiants hérités sont gardés", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const agents = tenantPackage.agents as {
    id: string;
    type: string;
    systemPrompt?: string;
    system_prompt?: string;
  }[];
  const ids = agents.map((agent) => agent.id);
  for (const id of [
    "general-assistant",
    "knowledge",
    "courrier",
    "subventions",
    "veille",
    "accueil",
  ]) {
    expect(ids).toContain(id);
  }
  for (const agent of agents.filter((agent) => agent.type === "built-in")) {
    const prompt = agent.systemPrompt ?? agent.system_prompt ?? "";
    expect(prompt).toContain("toujours en français");
  }
});

/*
 * Escouade (#851) : Dr Éclosion, le collègue IA qui fabrique les collègues IA, à côté de l'Assistant
 * général. Ses deux compétences sont ce qui fait offrir à l'app les outils qui créent un collègue
 * IA (`bot-creator`) et une compétence (`skill-creator`) : elles sont à lui seul.
 */
test("Dr Éclosion crée les collègues IA et les compétences, et l'Assistant général ne le fait plus", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const ids = tenantPackage.agents.map((agent) => agent.id);
  // À côté de l'Assistant général, dans la liste par défaut.
  expect(ids.indexOf("dr-eclosion")).toBe(ids.indexOf("general-assistant") + 1);
  const docteur = tenantPackage.agents.find(({ id }) => id === "dr-eclosion");
  expect(docteur).toMatchObject({
    name: "Dr Éclosion",
    title: "Création de collègues IA",
    avatarSeed: "savant-fou",
    type: "built_in",
    skills: ["bot-creator", "skill-creator"],
  });
  expect(docteur?.roleDescription).toBeTruthy();
  // Il crée, il ne consulte personne.
  expect(docteur).not.toHaveProperty("canAsk");
  const consignes = String(docteur?.configuration.systemPrompt);
  expect(consignes).toContain("toujours en français");
  // L'entretien de `bot-creator` : une question à la fois, puis la carte, rien sans son bouton.
  for (const pas of [
    "une question à la fois",
    "ce qu'il ne doit jamais faire",
    "ce qu'il dit quand les preuves manquent",
    "save_bot",
    "rien n'est créé sans son bouton",
    "save_skill",
  ]) {
    expect(consignes).toContain(pas);
  }
  // Chaque création regarde d'abord ce qui existe, avec l'outil qui le liste : les collègues IA
  // (`list_bots`, `bot-creator`), les compétences (`list_skills`, `skill-creator`).
  expect(consignes).toMatch(/collègue IA, regarde d'abord [^.]*\(list_bots\)/);
  expect(consignes).toMatch(
    /compétence, regarde d'abord [^.]*\(list_skills\)[^.]*save_skill/,
  );
  // Ce qu'il ne peut pas accorder, et qui l'accorde ensuite.
  expect(consignes).toContain("ni application, ni outil, ni adresse");
  expect(consignes).toContain("administrateur");
  // Ce qu'il ne fait pas : il refuse en une phrase et renvoie au bon collègue.
  expect(consignes).toContain("refuse-la en une phrase");
  expect(consignes).toContain("Assistant général");
  // Ses premières tâches : sans application, avec un titre et un message.
  expect(
    docteur?.starterSuggestions?.map(({ title, tools }) => ({ title, tools })),
  ).toEqual([
    { title: "Créer un collègue IA", tools: [] },
    { title: "Écrire une compétence", tools: [] },
  ]);

  const assistant = tenantPackage.agents.find(
    ({ id }) => id === "general-assistant",
  );
  // Les méthodes du travail courant (#1347) et la citation d'une donnée publique (#1505), qu'il lit
  // lui-même : ni `bot-creator` ni `skill-creator`, le travail de Dr Éclosion.
  expect(assistant?.skills).toEqual([
    "compte-rendu-reunion",
    "preparer-reunion",
    "trier-messagerie",
    "proposer-creneau",
    "relancer",
    "cite-open-data",
  ]);
  expect(assistant?.configuration.loadSkills).toBe(true);
  expect(String(assistant?.configuration.systemPrompt)).toContain(
    "renvoie vers Dr Éclosion",
  );
  // Personne d'autre ne crée de collègue IA ni de compétence.
  for (const agent of tenantPackage.agents.filter(
    ({ id }) => id !== "dr-eclosion",
  )) {
    expect(agent.skills).not.toContain("bot-creator");
    expect(agent.skills).not.toContain("skill-creator");
  }
});

test("la tête de savant fou n'est qu'à Dr Éclosion", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  expect(
    tenantPackage.agents
      .filter(({ avatarSeed }) => avatarSeed === "savant-fou")
      .map(({ id }) => id),
  ).toEqual(["dr-eclosion"]);
});

/*
 * Escouade (#852) : chaque collègue IA du paquet par défaut finit ses consignes par ce qu'il ne fait
 * pas. Une demande hors de son travail, il le dit en une phrase et renvoie vers le collègue qui
 * convient, par son nom, sans faire le travail à moitié ; celui qui a des droits `bot` consulte au
 * lieu de renvoyer. Les règles d'écriture sont celles de `bot-creator` : des phrases simples avec
 * leur raison, jamais en capitales.
 */
const CE_QUE_TU_NE_FAIS_PAS = "Ce que tu ne fais pas :";

/** Dr Éclosion a sa règle depuis #851, et le collègue choisi à l'installation n'est pas le nôtre. */
const SANS_SECTION = ["dr-eclosion", "picked-harness"];

/** Le paquet par défaut, ses collègues distants chargés : Contrôle interne a aussi sa section. */
async function paquetAvecSesDistants() {
  const saved = {
    managed: process.env.MANAGED_AGENT_AG_UI_URL,
    picked: process.env.PICKED_HARNESS_URL,
  };
  process.env.MANAGED_AGENT_AG_UI_URL = "http://risk-analyst:4000/agent";
  process.env.PICKED_HARNESS_URL = "http://agent-harness:4212";
  try {
    return await loadTenantPackage(DIRECTORY);
  } finally {
    if (saved.managed === undefined) delete process.env.MANAGED_AGENT_AG_UI_URL;
    else process.env.MANAGED_AGENT_AG_UI_URL = saved.managed;
    if (saved.picked === undefined) delete process.env.PICKED_HARNESS_URL;
    else process.env.PICKED_HARNESS_URL = saved.picked;
  }
}

type Collegue = Awaited<ReturnType<typeof loadTenantPackage>>["agents"][number];

/*
 * Escouade (#1373) : deux collègues du paquet n'ont jamais la même tête. Une graine `tete-NN` choisit
 * une tête et une seule (`colleagueLook`, `app/src/components/agents/colleague-face.tsx`), comme
 * `savant-fou` ; une autre graine passe par un hachage, qui peut tomber sur la tête d'un autre
 * (`knowledge` donnait celle d'Accueil). Chaque collègue, distants compris, nomme donc la sienne, et
 * aucune ne se répète.
 */
test("chaque collègue du paquet par défaut a sa tête, nommée, et aucune ne se répète (#1373)", async () => {
  const { agents } = await paquetAvecSesDistants();
  const graines = agents.map(({ id, avatarSeed }) => ({ id, avatarSeed }));
  expect(graines.length).toBe(9);
  for (const graine of graines)
    expect(graine).toEqual({
      id: graine.id,
      avatarSeed: expect.stringMatching(
        /^(?:tete-(?:0[1-9]|1\d|2[0-4])|savant-fou)$/,
      ),
    });
  const repetees = graines.filter(
    ({ avatarSeed }, rang) =>
      graines.findIndex((autre) => autre.avatarSeed === avatarSeed) !== rang,
  );
  expect(repetees).toEqual([]);
});

/** Ce que lit le modèle : le prompt d'un collègue intégré, les consignes d'un collègue distant. */
function consignesDe(agent: Collegue): string {
  const { systemPrompt, standingInstructions } = agent.configuration;
  return String(
    agent.type === "built_in" ? systemPrompt : (standingInstructions ?? ""),
  );
}

/** Le paragraphe « Ce que tu ne fais pas », de son titre à la fin de sa ligne. */
function sectionDe(agent: Collegue): string {
  const consignes = consignesDe(agent);
  const debut = consignes.indexOf(CE_QUE_TU_NE_FAIS_PAS);
  if (debut === -1) return "";
  const fin = consignes.indexOf("\n", debut);
  return consignes.slice(debut, fin === -1 ? undefined : fin);
}

/**
 * La phrase où l'Assistant général garde pour lui la demande d'un domaine qu'il peut consulter (#1846).
 * Entre « vers » et le deux-points, des noms de collègues et rien d'autre : « vers Courrier ; renvoie-la
 * vers Subventions… » ou « vers Courrier, mais vers Subventions… » reste un renvoi.
 */
const GARDE_LA_DEMANDE =
  /Ne renvoie pas la personne vers \p{Lu}\p{L}+(?:(?:, | ou )\p{Lu}\p{L}+)* :/u;

/** La section sans cette phrase : les « vers » qui restent sont des renvois. */
function sansLaGarde(section: string): string {
  return section.replace(GARDE_LA_DEMANDE, "");
}

/**
 * Les collègues vers qui la section renvoie : ce qui suit chaque « vers », sans l'article élidé.
 * Ceux vers qui elle dit de NE PAS renvoyer n'en sont pas.
 * Un nom que le paquet n'a pas est rendu tel quel, jusqu'à « pour » ou à la ponctuation, pour que
 * l'échec le montre.
 */
function destinations(section: string, noms: string[]): string[] {
  const parLongueur = [...noms].sort((a, b) => b.length - a.length);
  const renvoie = sansLaGarde(section);
  return [...renvoie.matchAll(/(?<!\p{L})vers /gu)].map((trouve) => {
    const suite = renvoie
      .slice((trouve.index ?? 0) + trouve[0].length)
      .replace(/^l'/, "");
    const nom = parLongueur.find(
      (candidat) =>
        suite.startsWith(candidat) &&
        !/\p{L}/u.test(suite.charAt(candidat.length)),
    );
    return nom ?? suite.split(/ pour |[,.;:]/)[0] ?? suite;
  });
}

/**
 * Ce qu'un collègue dit être son seul travail, en morceaux : « A et B est ton seul travail » donne
 * A et B. Vide quand la section ne le dit pas : l'Assistant général garde « le reste ».
 */
function perimetre(section: string): string[] {
  const dit = /^Ce que tu ne fais pas : (.+?) est ton seul travail/.exec(
    section,
  );
  return dit?.[1] ? dit[1].split(/, | et /) : [];
}

/**
 * Le périmètre d'où une proposition de première tâche est tirée. L'Assistant général (#1346,
 * #1347) ne dit pas de seul travail : il ne refuse que ce qui revient à Dr Éclosion, et le reste est
 * à lui.
 */
function perimetreDesPropositions(section: string): string[] {
  return / Le reste est à toi\.$/.test(section)
    ? ["le reste"]
    : perimetre(section);
}

/** Chaque renvoi « vers X pour Y » de la section, Y jusqu'à la première virgule ou au point. */
function renvois(
  section: string,
  noms: string[],
): { vers: string; pour: string }[] {
  return destinations(section, noms).flatMap((vers, rang) => {
    const renvoie = sansLaGarde(section);
    const debut = [...renvoie.matchAll(/(?<!\p{L})vers (?:l')?/gu)][rang];
    const suite = renvoie.slice(
      (debut?.index ?? 0) + (debut?.[0].length ?? 0) + vers.length,
    );
    const pour = /^ pour ([^,.]+)/.exec(suite)?.[1];
    return pour ? [{ vers, pour }] : [];
  });
}

/**
 * Ce que demande chaque proposition de première tâche, tel que le périmètre de son collègue le dit.
 * Une proposition qui n'est pas ici fait échouer le test : on l'ajoute en relisant la section.
 */
const PROPOSITIONS: Record<string, string> = {
  // L'Assistant général (#1347) : le travail courant, hors de ce qui revient à Dr Éclosion.
  "Faire le compte rendu d'une réunion": "le reste",
  "Trier mes courriels de la semaine": "le reste",
  "Trouver un créneau de réunion": "le reste",
  "Rassembler les documents d'accueil": "préparer l'arrivée d'un nouvel agent",
  "Retrouver un dossier dans Docs": "retrouver où en est un dossier",
  "Lire le tableau de suivi": "le suivi des dossiers de subvention",
  "Synthétiser un texte publié": "leur synthèse",
  // Escouade (#875) : les chiffres et les jeux publics, lus dans les données ouvertes (#874).
  "Trouver un chiffre public": "les chiffres publics",
  // Escouade (#1786) : les textes publiés que cite un projet existent-ils, et sont-ils en vigueur ?
  "Vérifier les visas d'un projet": "la veille sur les textes publiés",
  "Trouver une donnée publique": "les données ouvertes de l'État",
};

/** #2231 : la première tâche nomme les boutons de l'écran ; renommer l'un d'eux la rendrait fausse. */
test("la tâche du compte rendu mène une transcription au bouton, dans un nouveau sujet", async () => {
  const { agents } = await paquetAvecSesDistants();
  const message = agents
    .flatMap((agent) => agent.starterSuggestions ?? [])
    .find(
      ({ title }) => title === "Faire le compte rendu d'une réunion",
    )?.message;
  // Un nouveau sujet d'abord : `minutesAttachment` ne reconnaît la demande que si elle l'ouvre.
  expect(message).toMatch(/Nouveau sujet.*Préparer le compte rendu/);
  for (const [bouton, fichier] of [
    ["Nouveau sujet", "subjects-menu.tsx"],
    ["Préparer le compte rendu", "composer/composer.tsx"],
  ]) {
    expect(message).toContain(`«\u00a0${bouton}\u00a0»`);
    expect(
      await Bun.file(
        new URL(
          `../../app/src/components/channels/${fichier}`,
          import.meta.url,
        ),
      ).text(),
    ).toContain(`t("${bouton}"`);
  }
  expect(message).toContain("je colle mes notes");
});

describe("ce que chaque collègue IA du paquet par défaut ne fait pas (#852)", () => {
  test("chaque collègue a sa section, en paragraphe à part, à la fin de ses consignes", async () => {
    const { agents } = await paquetAvecSesDistants();
    const avecSection = agents.filter(({ id }) => !SANS_SECTION.includes(id));
    // Les sept que l'issue nomme, Accueil (#1346) à la place de Chef d'équipe : un nouveau collègue
    // du paquet arrive avec la sienne.
    expect(avecSection.map(({ name }) => name).sort()).toEqual(
      [
        "Assistant général",
        "Accueil",
        "Contrôle interne",
        "Courrier",
        "Documentation",
        "Subventions",
        "Veille",
      ].sort(),
    );
    for (const agent of avecSection) {
      const consignes = consignesDe(agent);
      expect(consignes.split(CE_QUE_TU_NE_FAIS_PAS)).toHaveLength(2);
      // Un paragraphe à lui, le dernier : rien ne le suit.
      expect(consignes).toMatch(
        new RegExp(`\\n${CE_QUE_TU_NE_FAIS_PAS}[^\\n]+$`),
      );
      const section = sectionDe(agent);
      expect(section).toContain("en une phrase");
      expect(section).toContain("à moitié");
    }
  });

  test("chaque section renvoie, par leur nom, vers des collègues intégrés du paquet, jamais vers elle-même", async () => {
    const { agents } = await paquetAvecSesDistants();
    // Un collègue distant n'existe pas sur un déploiement qui ne lui donne pas d'adresse : on ne
    // renvoie que vers un collègue intégré.
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    for (const agent of agents.filter(({ id }) => !SANS_SECTION.includes(id))) {
      const vers = destinations(sectionDe(agent), integres);
      expect(vers.length).toBeGreaterThan(0);
      expect(vers.filter((nom) => !integres.includes(nom))).toEqual([]);
      expect(vers).not.toContain(agent.name);
    }
  });

  test("l'Assistant général consulte ceux que ses droits `bot` lui ouvrent au lieu de les renvoyer, et les autres ne parlent pas de consulter", async () => {
    const { agents } = await paquetAvecSesDistants();
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    const nomDe = new Map(agents.map(({ id, name }) => [id, name]));
    // Escouade (#1346) : le paquet ne livre plus de chef d'équipe ; l'Assistant général consulte.
    expect(
      agents.filter(({ canAsk }) => canAsk?.length).map(({ id }) => id),
    ).toEqual(["general-assistant"]);
    for (const agent of agents.filter(({ id }) => !SANS_SECTION.includes(id))) {
      const section = sectionDe(agent);
      const consultables = (agent.canAsk ?? []).map((id) => nomDe.get(id));
      if (consultables.length === 0) {
        expect(section).not.toMatch(/consult/i);
        continue;
      }
      // Escouade (#1846) : le rôle ne dit plus « tu les consultes ». Consulter ou non se lit dans une
      // seule section, `consultation` ; le rôle entier n'en parle pas, il dit seulement de ne pas
      // renvoyer la personne vers eux.
      expect(consignesDe(agent)).not.toMatch(/consult/i);
      const garde = GARDE_LA_DEMANDE.exec(section)?.[0] ?? "";
      for (const nom of consultables) {
        expect(garde).toContain(String(nom));
        expect(destinations(section, integres)).not.toContain(nom);
      }
    }
  });

  test("l'Assistant général reste le collègue des demandes générales, consulte les spécialistes, et ne refuse que ce qui revient à Dr Éclosion", async () => {
    const { agents } = await paquetAvecSesDistants();
    const assistant = agents.find(({ id }) => id === "general-assistant");
    if (!assistant) throw new Error("l'Assistant général manque au paquet");
    const section = sectionDe(assistant);
    expect(section).toContain(
      "tu ne refuses que ce qui revient à Dr Éclosion.",
    );
    expect(section).toContain("Le reste est à toi.");
    // Il consulte tous les spécialistes intégrés, et ne renvoie que vers Dr Éclosion.
    expect(assistant.canAsk).toEqual([
      "courrier",
      "subventions",
      "veille",
      "accueil",
      "knowledge",
    ]);
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    expect(destinations(section, integres)).toEqual(["Dr Éclosion"]);
    // La création d'un collègue, dite avant la section (#851), reste.
    expect(consignesDe(assistant)).toContain(
      "Pour créer un collègue IA ou une compétence, renvoie vers Dr Éclosion.",
    );
  });

  /*
   * Un renvoi plus large que ce que le collègue visé accepte revient d'où il part : « un courrier »
   * envoyé à Courrier, qui ne fait que « répondre à un courrier reçu », lui revient. Le domaine d'un
   * renvoi est donc, mot pour mot, l'un des morceaux du périmètre que le collègue visé se donne.
   */
  test("chaque domaine renvoyé est dans le périmètre du collègue visé", async () => {
    const { agents } = await paquetAvecSesDistants();
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    const avecSection = agents.filter(({ id }) => !SANS_SECTION.includes(id));
    const perimetreDe = new Map(
      avecSection.map((agent) => [agent.name, perimetre(sectionDe(agent))]),
    );
    // Chacun dit son seul travail, sauf l'Assistant général, qui garde le reste.
    expect(
      [...perimetreDe]
        .filter(([, morceaux]) => morceaux.length === 0)
        .map(([nom]) => nom),
    ).toEqual(["Assistant général"]);
    for (const agent of avecSection) {
      for (const { vers, pour } of renvois(sectionDe(agent), integres)) {
        const sien = perimetreDe.get(vers) ?? [];
        // Dr Éclosion n'a pas de section, et l'Assistant général prend le reste.
        if (sien.length === 0) continue;
        expect({ de: agent.name, vers, pour, sien }).toEqual({
          de: agent.name,
          vers,
          pour,
          sien: expect.arrayContaining([pour]),
        });
      }
    }
    // Escouade (#1346) : Subventions, Veille et Contrôle interne renvoient vers Accueil ce que dit
    // son périmètre. Courrier et Documentation, faute de place (1 000 caractères, plus bas), ne le
    // nomment pas : l'Assistant général, qui prend le reste, le consulte.
    const versAccueil = avecSection
      .filter(({ id }) => id !== "general-assistant" && id !== "accueil")
      .map((agent) => ({
        de: agent.name,
        pour:
          renvois(sectionDe(agent), integres).find(
            ({ vers }) => vers === "Accueil",
          )?.pour ?? null,
      }));
    expect(versAccueil.sort((a, b) => a.de.localeCompare(b.de))).toEqual([
      { de: "Contrôle interne", pour: "préparer l'arrivée d'un nouvel agent" },
      { de: "Courrier", pour: null },
      { de: "Documentation", pour: null },
      { de: "Subventions", pour: "préparer l'arrivée d'un nouvel agent" },
      { de: "Veille", pour: "préparer l'arrivée d'un nouvel agent" },
    ]);
  });

  test("aucune proposition de première tâche n'est refusée par la section de son propre collègue", async () => {
    const { agents } = await paquetAvecSesDistants();
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    let relues = 0;
    for (const agent of agents.filter(({ id }) => !SANS_SECTION.includes(id))) {
      const section = sectionDe(agent);
      const renvoyes = renvois(section, integres).map(({ pour }) => pour);
      for (const { title, message } of agent.starterSuggestions ?? []) {
        relues++;
        // Ce que la proposition demande est dans le périmètre que le collègue se donne…
        expect({
          collegue: agent.id,
          title,
          sien: perimetreDesPropositions(section),
        }).toEqual({
          collegue: agent.id,
          title,
          sien: expect.arrayContaining([PROPOSITIONS[title] ?? title]),
        });
        // …et pas dans un domaine qu'il renvoie à un autre.
        for (const domaine of renvoyes) expect(message).not.toContain(domaine);
        // L'Assistant général renvoie à Dr Éclosion la création d'un collègue IA ou d'une
        // compétence, sa section ne dit pas « pour » : le domaine se vérifie ici.
        if (perimetreDesPropositions(section).includes("le reste"))
          expect(message).not.toMatch(/collègue IA|compétence/);
      }
    }
    expect(relues).toBe(Object.keys(PROPOSITIONS).length);
  });

  test("aucune section ne dit « à moitié » sans « sans commencer le travail »", async () => {
    const { agents } = await paquetAvecSesDistants();
    for (const agent of agents.filter(({ id }) => !SANS_SECTION.includes(id))) {
      const section = sectionDe(agent);
      if (!section.includes("à moitié")) continue;
      // « Sans le faire à moitié » se lit « fais-le jusqu'au bout » : la section dit de ne pas
      // commencer.
      expect({ collegue: agent.id, section }).toEqual({
        collegue: agent.id,
        section: expect.stringContaining("sans commencer le travail"),
      });
    }
  });

  test("aucune consigne ne nomme un collègue distant, qu'un déploiement peut ne pas avoir", async () => {
    const { agents } = await paquetAvecSesDistants();
    const distants = agents.filter(({ type }) => type !== "built_in");
    expect(distants.map(({ id }) => id).sort()).toEqual([
      "picked-harness",
      "risk-analyst",
    ]);
    for (const agent of agents) {
      const consignes = consignesDe(agent);
      for (const distant of distants.filter(({ id }) => id !== agent.id))
        expect({
          collegue: agent.id,
          nomme: consignes.includes(distant.name),
        }).toEqual({ collegue: agent.id, nomme: false });
    }
  });

  /*
   * Les consignes d'un collègue livré tiennent dans la limite du formulaire d'un collègue IA
   * (`routes.ts`, 1 000 caractères) : un administrateur peut les relire et les enregistrer telles
   * quelles. Le guide le dit (administrateurs, « Ce que chaque collègue ne fait pas »).
   */
  test("les consignes de chaque collègue tiennent en 1 000 caractères", async () => {
    const { agents } = await paquetAvecSesDistants();
    for (const agent of agents)
      expect({
        collegue: agent.id,
        tropLongues: consignesDe(agent).length > 1000,
      }).toEqual({ collegue: agent.id, tropLongues: false });
  });

  test("aucune ligne de consignes n'est écrite en capitales", async () => {
    const { agents } = await paquetAvecSesDistants();
    // Les sigles restent : « collègue IA ».
    const SIGLES = new Set(["IA"]);
    for (const agent of agents) {
      for (const ligne of consignesDe(agent).split("\n")) {
        const enCapitales = (
          ligne.match(/(?<!\p{L})\p{Lu}{2,}(?!\p{L})/gu) ?? []
        ).filter((mot) => !SIGLES.has(mot));
        expect({ collegue: agent.id, enCapitales }).toEqual({
          collegue: agent.id,
          enCapitales: [],
        });
      }
    }
  });
});

/*
 * Escouade (#852) : un collègue distant peut recevoir ses consignes du paquet (`system_prompt`). Il
 * n'a pas de prompt à lui : elles partent dans son rôle permanent, après ce qu'il fait.
 */
describe("les consignes d'un collègue distant du paquet", () => {
  test("Contrôle interne reçoit les siennes dans son rôle permanent, après ce qu'il fait", async () => {
    const { agents } = await paquetAvecSesDistants();
    const controle = agents.find(({ id }) => id === "risk-analyst");
    if (!controle) throw new Error("Contrôle interne manque au paquet");
    expect(controle.type).toBe("remote_ag_ui");
    expect(controle.configuration).not.toHaveProperty("systemPrompt");
    const consignes = String(controle.configuration.standingInstructions);
    expect(consignes).toContain("toujours en français");
    expect(consignes).toContain(CE_QUE_TU_NE_FAIS_PAS);

    const enregistre = registeredAgentFromRow({
      id: controle.id,
      name: controle.name,
      type: controle.type,
      configuration: controle.configuration,
      title: controle.title,
      roleDescription: controle.roleDescription,
    });
    if (enregistre?.type !== "remote_ag_ui")
      throw new Error("Contrôle interne n'est pas enregistré comme distant");
    const role = enregistre.standingMessage.content;
    expect(role).toContain(sectionDe(controle));
    expect(role.indexOf(controle.roleDescription)).toBeLessThan(
      role.indexOf(CE_QUE_TU_NE_FAIS_PAS),
    );
  });

  const paquet = (extra: string) =>
    validateTenantPackage({
      brand: "tenant: { id: escouade-test, product_name: Escouade }",
      agents: `agents: [{ id: distant, name: N, title: T, role_description: R., type: remote-ag-ui, endpoint: "http://distant:4000"${extra} }]`,
      channels: "channels: []",
      model:
        "model: { provider: openai, credential_secret_ref: openai-key, default_model: gpt-5.6-terra }",
      knowledge: "sources: []",
      themeCss: "",
    });

  test("sans system_prompt, sa role_description reste sa seule consigne", () => {
    const [distant] = paquet("").agents;
    expect(distant?.configuration).toEqual({
      endpoint: "http://distant:4000",
    });
  });

  test("un system_prompt vide fait refuser le paquet", () => {
    expect(() => paquet(', system_prompt: "  "')).toThrow(
      "agent.system_prompt must be a non-empty string",
    );
  });
});
