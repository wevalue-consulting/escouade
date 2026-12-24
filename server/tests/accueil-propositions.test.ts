// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  type AccueilDeps,
  createAccueil,
  departPour,
  lectureRelue,
  type ProfilAccueil,
  propositionsRelues,
  type ServeurAccueil,
  TACHES_GENERALES,
} from "../src/accueil/propositions";
import { accueilRoutes } from "../src/accueil/routes";
import type { AppVariables } from "../src/auth/guards";
import {
  loadTenantPackage,
  STARTER_SUGGESTION_TITLE_MAX,
  type StarterSuggestion,
  validateTenantPackage,
} from "../src/tenant-package";

/*
 * Escouade (#84, spec 03 §2 et §3) : l'accueil d'une personne. Le format `starter_suggestions` du
 * paquet ; au chargement, seules les lectures relues ; pour chaque personne, seules les propositions
 * dont chaque outil est accordé au collègue et utilisable par elle, trois au plus, dans l'ordre du
 * §3 ; sans proposition retenue, les trois tâches générales.
 */

const SERVICE_PUBLIC = fileURLToPath(
  new URL("../../examples/service-public", import.meta.url),
);

const builtIn = (id: string, extra = "") =>
  `{ id: ${id}, name: N, title: T, role_description: R., type: built-in, system_prompt: P.${extra} }`;

function validate(agents: string[]) {
  return validateTenantPackage({
    brand: "tenant: { id: escouade-test, product_name: Escouade }",
    agents: `agents: [${agents.join(", ")}]`,
    channels: "channels: []",
    model:
      "model: { provider: openai, credential_secret_ref: openai-key, default_model: gpt-5.6-terra }",
    knowledge: "sources: []",
    themeCss: "",
  });
}

const suggestions = (...items: string[]) =>
  `, starter_suggestions: [${items.join(", ")}]`;
const suggestion = (title: string, tools: string) =>
  `{ title: "${title}", message: "Faites ${title}.", tools: ${tools} }`;

let warn: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  warn?.mockRestore();
  warn = undefined;
});
const quiet = () => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
  return warn;
};

describe("le format du paquet : starter_suggestions", () => {
  test("title, message et tools sont lus ; une liste vide est admise", () => {
    const loaded = validate([
      builtIn(
        "a",
        suggestions(
          suggestion("Lire le suivi", "[grist/read_records]"),
          suggestion("Résumer", "[]"),
        ),
      ),
      builtIn("b"),
    ]);
    const a = loaded.agents.find(({ id }) => id === "a") as {
      starterSuggestions?: StarterSuggestion[];
    };
    expect(a.starterSuggestions).toEqual([
      {
        title: "Lire le suivi",
        message: "Faites Lire le suivi.",
        tools: ["grist/read_records"],
      },
      { title: "Résumer", message: "Faites Résumer.", tools: [] },
    ]);
    expect(loaded.agents.find(({ id }) => id === "b")).not.toHaveProperty(
      "starterSuggestions",
    );
  });

  test("plus de trois : refusé", () => {
    expect(() =>
      validate([
        builtIn(
          "a",
          suggestions(
            suggestion("Un", "[]"),
            suggestion("Deux", "[]"),
            suggestion("Trois", "[]"),
            suggestion("Quatre", "[]"),
          ),
        ),
      ]),
    ).toThrow("at most 3 are allowed");
  });

  test("un titre de plus de 60 caractères : refusé ; 60 : admis", () => {
    expect(() =>
      validate([builtIn("a", suggestions(suggestion("x".repeat(61), "[]")))]),
    ).toThrow("must be 60 characters or fewer");
    expect(() =>
      validate([builtIn("a", suggestions(suggestion("x".repeat(60), "[]")))]),
    ).not.toThrow();
  });

  test("sans tools, ou un outil qui n'est pas serveur/outil : refusé", () => {
    expect(() =>
      validate([builtIn("a", suggestions('{ title: "T", message: "M." }'))]),
    ).toThrow("tools must list the tools the task needs");
    expect(() =>
      validate([builtIn("a", suggestions(suggestion("T", "[read_records]")))]),
    ).toThrow('names "read_records", which is not of the form server/tool');
  });
});

describe("au chargement : seules les lectures relues", () => {
  test("une proposition qui demande une écriture est écartée, le serveur démarre, et le journal le dit", () => {
    const log = quiet();
    const loaded = validate([
      builtIn(
        "subventions",
        suggestions(
          suggestion("Lister les subventions", "[grist/add_records]"),
          suggestion(
            "Lire le suivi",
            "[grist/list_tables, grist/read_records]",
          ),
        ),
      ),
    ]);
    const agent = loaded.agents[0] as {
      starterSuggestions?: StarterSuggestion[];
    };
    expect(agent.starterSuggestions?.map(({ title }) => title)).toEqual([
      "Lire le suivi",
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(line).toMatchObject({
      type: "starter-suggestion-skipped",
      agentId: "subventions",
      title: "Lister les subventions",
      tool: "grist/add_records",
    });
    // La phrase de la spec, mot pour mot.
    expect(line.reason).toBe(
      "Proposition “Lister les subventions” écartée : elle demande grist/add_records, qui n'est pas une lecture relue.",
    );
  });

  test("un outil intégré, ou d'une application inconnue, ne passe pas ; une lecture relue passe", () => {
    expect(lectureRelue("grist/read_records")).toBe(true);
    expect(lectureRelue("lasuite-docs/read_document")).toBe(true);
    expect(lectureRelue("grist/add_records")).toBe(false);
    expect(lectureRelue("lasuite-docs/create_document")).toBe(false);
    expect(lectureRelue("computer/screenshot")).toBe(false);
    expect(lectureRelue("inconnu/read_records")).toBe(false);
    const journal: string[] = [];
    expect(
      propositionsRelues(
        "a",
        [{ title: "Capture", message: "M.", tools: ["computer/screenshot"] }],
        (line) => journal.push(line),
      ),
    ).toEqual([]);
    expect(journal).toHaveLength(1);
  });

  test("le paquet livré charge sans proposition écartée", async () => {
    const log = quiet();
    const loaded = await loadTenantPackage(SERVICE_PUBLIC);
    const skipped = log.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes("starter-suggestion-skipped"),
    );
    expect(skipped).toEqual([]);
    const carriers = (
      loaded.agents as { id: string; starterSuggestions?: unknown[] }[]
    ).filter((agent) => (agent.starterSuggestions?.length ?? 0) > 0);
    // Dr Éclosion (#851), Courrier, Subventions, Veille, Accueil (#1346), l'Assistant général (#1347)
    // et Documentation (#875) : aucune n'a été écartée.
    expect(carriers.map(({ id }) => id).sort()).toEqual([
      "accueil",
      "courrier",
      "dr-eclosion",
      "general-assistant",
      "knowledge",
      "subventions",
      "veille",
    ]);
  });
});

/*
 * Escouade (#875) : les propositions du paquet qui lisent les données ouvertes de l'État ne sont
 * offertes que quand l'application est ouverte (`OPENBOT_PUBLIC_SOURCES`, fermée par défaut) et ses
 * outils accordés au collègue. Le paquet n'accorde aucun outil (question 3 de la spec 29) : sur une
 * instance neuve, elles restent cachées.
 */
describe("les propositions des données ouvertes (#875)", () => {
  test("Veille et Documentation tiennent cite-open-data, dont chaque outil est une lecture relue de l'application", async () => {
    quiet();
    const loaded = await loadTenantPackage(SERVICE_PUBLIC);
    const competence = loaded.skills.find(
      ({ slug }) => slug === "cite-open-data",
    );
    if (!competence) throw new Error("cite-open-data manque au paquet");
    for (const id of ["veille", "knowledge"])
      expect({
        id,
        tient: loaded.agents
          .find((agent) => agent.id === id)
          ?.skills.includes("cite-open-data"),
      }).toEqual({ id, tient: true });
    // Une faute de frappe dans un nom d'outil passerait le chargeur, qui ne lit que la forme.
    expect(competence.tools.length).toBeGreaterThan(0);
    for (const ref of competence.tools)
      expect({ ref, lecture: lectureRelue(ref) }).toEqual({
        ref,
        lecture: ref.startsWith("donnees-ouvertes/"),
      });
    // Les règles de la spec 29 (§4) : jamais de mémoire, la référence de l'outil, l'âge d'une donnée,
    // des catégories plutôt que des personnes.
    for (const regle of [
      "de mémoire",
      "« Source : »",
      "plus d'un an",
      "catégories",
      "jamais une personne",
    ])
      expect(competence.instructions).toContain(regle);
  });

  test("cachées tant que l'application est fermée ou ses outils non accordés, offertes sinon", async () => {
    quiet();
    const loaded = await loadTenantPackage(SERVICE_PUBLIC);
    const paquet = (
      loaded.agents as {
        id: string;
        starterSuggestions?: StarterSuggestion[];
      }[]
    )
      .filter(({ id }) => id === "veille" || id === "knowledge")
      .map(({ id, starterSuggestions }) => ({ id, starterSuggestions }));
    const demandes = paquet.flatMap(({ starterSuggestions }) =>
      (starterSuggestions ?? []).map(({ tools }) => tools),
    );
    // Chacune nomme des outils d'une seule source : les données ouvertes, ou Légifrance (#1786), dont
    // la proposition est éprouvée par `citer-un-texte-de-loi.test.ts` et reste cachée ici.
    for (const tools of demandes)
      expect([[], ["donnees-ouvertes"], ["legifrance"]]).toContainEqual([
        ...new Set(tools.map((ref) => ref.split("/")[0])),
      ]);
    const refs = [
      ...new Set(
        demandes.flat().filter((ref) => ref.startsWith("donnees-ouvertes/")),
      ),
    ];
    expect(refs.length).toBeGreaterThan(0);
    const retenues = async (ouverte: boolean, grantedTo: string[]) =>
      titres(
        (
          await createAccueil({
            paquet,
            collegues: async () => [profil("veille"), profil("knowledge")],
            // Une application intégrée, sans clé : décrite comme `listServers` la rend.
            serveurs: async () => [
              {
                id: "donnees-ouvertes",
                hasCredential: false,
                ownCredential: false,
                tools: refs.map((ref) => ({
                  ref,
                  reviewedRead: true,
                  grantedTo,
                })),
              },
            ],
            connexions: async () => new Set<string>(),
            accesAuCoffre: async () => false,
            ouverte: () => ouverte,
          }).pour(PERSONNE)
        ).retenues,
      );
    const sansDonnees = ["veille: Synthétiser un texte publié"];
    expect(await retenues(false, ["veille", "knowledge"])).toEqual(sansDonnees);
    expect(await retenues(true, [])).toEqual(sansDonnees);
    expect(await retenues(true, ["veille", "knowledge"])).toEqual([
      "veille: Synthétiser un texte publié",
      "veille: Trouver un chiffre public",
      "knowledge: Trouver une donnée publique",
    ]);
  });
});

/*
 * POUR CHAQUE PERSONNE. Un paquet de trois collègues : le chef d'équipe (deux propositions, sans
 * application), `docs` (une lecture de Docs, puis une sans application) et `grist` (une lecture de
 * Grist). Les deux applications sont décrites comme `listServers` les rend, d'après le catalogue :
 * Docs demande le compte de chaque personne (`user-oauth`) ; la clé de Grist est dans la
 * configuration du serveur (`deployment-config`), jamais en base, donc `hasCredential` est faux.
 */

const profil = (id: string, systemOwned = false): ProfilAccueil => ({
  id,
  name: id.toUpperCase(),
  roleDescription: `Rôle de ${id}.`,
  avatarSeed: id,
  systemOwned,
});

const proposition = (title: string, tools: string[] = []) => ({
  title,
  message: `Message de ${title}.`,
  tools,
});

function deps(overrides: Partial<AccueilDeps> = {}) {
  const serveurs: ServeurAccueil[] = [
    {
      id: "lasuite-docs",
      hasCredential: true,
      ownCredential: true,
      tools: [
        {
          ref: "lasuite-docs/read_document",
          reviewedRead: true,
          grantedTo: ["docs"],
        },
      ],
    },
    {
      id: "grist",
      hasCredential: false,
      ownCredential: false,
      tools: [
        {
          ref: "grist/read_records",
          reviewedRead: true,
          grantedTo: ["grist"],
        },
      ],
    },
  ];
  return {
    // Spec 16 : « Chef d'équipe » vient en premier parce que le paquet le met en premier.
    paquet: [
      {
        id: "chef",
        starterSuggestions: [
          proposition("Découvrir l'équipe"),
          proposition("Répartir une demande"),
        ],
      },
      {
        id: "docs",
        starterSuggestions: [
          proposition("Lire un document", ["lasuite-docs/read_document"]),
          proposition("Résumer un compte rendu"),
        ],
      },
      {
        id: "grist",
        starterSuggestions: [
          proposition("Lire le suivi", ["grist/read_records"]),
        ],
      },
    ],
    collegues: async () => [profil("chef"), profil("docs"), profil("grist")],
    serveurs: async () => serveurs,
    connexions: async () => new Set<string>(),
    accesAuCoffre: async () => false,
    ouverte: () => true,
    ...overrides,
  } satisfies AccueilDeps;
}

const PERSONNE = { id: "alice", role: "user" as const };
const titres = (list: { agentId: string; title: string }[]) =>
  list.map(({ agentId, title }) => `${agentId}: ${title}`);

describe("pour chaque personne : ce que le serveur retient", () => {
  test("l'ordre du paquet ; la première de chacun, puis les deuxièmes, trois au plus", async () => {
    const accueil = await createAccueil(
      deps({
        connexions: async () => new Set(["lasuite-docs"]),
        ouverte: (serverId) => serverId !== "grist",
      }),
    ).pour(PERSONNE);
    expect(accueil.collegues.map(({ id }) => id)).toEqual([
      "chef",
      "docs",
      "grist",
    ]);
    expect(accueil.collegues[0]).not.toHaveProperty("teamLead");
    expect(accueil.cible).toBe("chef");
    // Grist n'est pas configuré sur ce déploiement : sa proposition n'est pas retenue.
    expect(titres(accueil.propositions)).toEqual([
      "chef: Découvrir l'équipe",
      "docs: Lire un document",
      "chef: Répartir une demande",
    ]);
    expect(accueil.generales).toBe(false);
    expect(accueil.depart).toEqual(["chef", "docs"]);
    // Toutes celles de chaque collègue, pour la conversation de départ une fois retenue.
    expect(titres(accueil.retenues)).toEqual([
      "chef: Découvrir l'équipe",
      "chef: Répartir une demande",
      "docs: Lire un document",
      "docs: Résumer un compte rendu",
    ]);
  });

  // Spec 16 (question 12) : plus de chef d'équipe remonté en tête ; l'ordre du paquet, seul.
  test("un collègue qui consulte les autres ne passe pas devant l'ordre du paquet", async () => {
    const base = deps();
    const [chefDuPaquet, ...autres] = base.paquet;
    const accueil = await createAccueil({
      ...base,
      paquet: [...autres, ...(chefDuPaquet ? [chefDuPaquet] : [])],
    }).pour(PERSONNE);
    expect(accueil.collegues.map(({ id }) => id)).toEqual([
      "docs",
      "grist",
      "chef",
    ]);
    expect(accueil.cible).toBe("docs");
  });

  test("Docs demande le compte de la personne : sa lecture ne compte qu'une fois Docs connecté par elle", async () => {
    const avant = await createAccueil(deps()).pour(PERSONNE);
    expect(titres(avant.retenues)).toContain("docs: Résumer un compte rendu");
    expect(titres(avant.retenues)).not.toContain("docs: Lire un document");
    expect(titres(avant.propositions)).toEqual([
      "chef: Découvrir l'équipe",
      "docs: Résumer un compte rendu",
      "grist: Lire le suivi",
    ]);
    const apres = await createAccueil(
      deps({ connexions: async () => new Set(["lasuite-docs"]) }),
    ).pour(PERSONNE);
    expect(titres(apres.propositions)).toEqual([
      "chef: Découvrir l'équipe",
      "docs: Lire un document",
      "grist: Lire le suivi",
    ]);
  });

  test("Grist : sa clé est dans la configuration du serveur, jamais en base ; configuré, sa lecture compte sans connexion", async () => {
    const seulGrist = (ouverte: boolean) =>
      createAccueil(
        deps({
          paquet: [
            {
              id: "grist",
              starterSuggestions: [
                proposition("Lire le suivi", ["grist/read_records"]),
              ],
            },
          ],
          collegues: async () => [profil("grist")],
          // Sa configuration posée et valide, ou absente (`closedEntryRefusal`).
          ouverte: () => ouverte,
        }),
      ).pour(PERSONNE);
    // `hasCredential` est faux, comme `listServers` le dit toujours pour Grist, et rien n'est connecté.
    expect(titres((await seulGrist(true)).propositions)).toEqual([
      "grist: Lire le suivi",
    ]);
    expect((await seulGrist(false)).generales).toBe(true);
  });

  /*
   * Escouade (#85, suite de #84) : la même chose avec la vraie fonction qui dit si une application est
   * ouverte (`closedEntryRefusal` de son entrée, lu dans l'environnement du serveur), sans la
   * remplacer. Sans ses trois variables, Grist est fermé ; avec elles, ouvert.
   */
  test("Grist, avec la vraie fermeture : sans sa configuration, non retenu ; configuré, retenu", async () => {
    const VARIABLES = [
      "LASUITE_GRIST_URL",
      "LASUITE_GRIST_API_KEY",
      "LASUITE_GRIST_ORG",
      "MCP_ALLOWED_HOSTS",
    ];
    const avant = new Map(VARIABLES.map((name) => [name, process.env[name]]));
    const seulGrist = () =>
      createAccueil(
        deps({
          paquet: [
            {
              id: "grist",
              starterSuggestions: [
                proposition("Lire le suivi", ["grist/read_records"]),
              ],
            },
          ],
          collegues: async () => [profil("grist")],
          // Aucune fonction de remplacement : celle de `createAccueil`.
          ouverte: undefined,
        }),
      ).pour(PERSONNE);
    try {
      for (const name of VARIABLES) delete process.env[name];
      expect((await seulGrist()).generales).toBe(true);
      process.env.LASUITE_GRIST_URL = "https://grist.ministere.example";
      process.env.LASUITE_GRIST_API_KEY =
        "0123456789abcdef0123456789abcdef01234567";
      process.env.LASUITE_GRIST_ORG = "escouade";
      expect(titres((await seulGrist()).propositions)).toEqual([
        "grist: Lire le suivi",
      ]);
    } finally {
      for (const [name, value] of avant) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  /*
   * Escouade (#1902) : la messagerie et l'agenda prennent l'accès de chaque personne au coffre
   * (`person-vault`). `listServers` dit toujours `hasCredential` et `ownCredential` faux pour elles.
   */
  test("messagerie et agenda : retenues avec l'accès de cette personne au coffre, et de cette application", async () => {
    quiet();
    const loaded = await loadTenantPackage(SERVICE_PUBLIC);
    const general = (
      loaded.agents as {
        id: string;
        starterSuggestions?: StarterSuggestion[];
      }[]
    ).find(({ id }) => id === "general-assistant");
    if (!general) throw new Error("l'Assistant général manque au paquet");
    const serveur = (id: string, outils: string[], grantedTo: string[]) => ({
      id,
      hasCredential: false,
      ownCredential: false,
      tools: outils.map((outil) => ({
        ref: `${id}/${outil}`,
        reviewedRead: true,
        grantedTo,
      })),
    });
    const demandes: string[] = [];
    const montrees = async (
      personne: string,
      acces: string[],
      { ouverte = true, grantedTo = [general.id] } = {},
    ) =>
      (
        await createAccueil(
          deps({
            paquet: [general],
            collegues: async () => [profil(general.id)],
            serveurs: async () => [
              serveur("messagerie", ["search_mail", "read_mail"], grantedTo),
              serveur("agenda", ["find_free_slots"], grantedTo),
            ],
            accesAuCoffre: async (userId, serverId) => {
              demandes.push(`${userId}/${serverId}`);
              return acces.includes(`${userId}/${serverId}`);
            },
            ouverte: () => ouverte,
          }),
        ).pour({ id: personne, role: "user" })
      ).retenues.map(({ title }) => title);

    const COMPTE_RENDU = "Faire le compte rendu d'une réunion";
    const COURRIELS = "Trier mes courriels de la semaine";
    const CRENEAU = "Trouver un créneau de réunion";
    const deux = ["alice/messagerie", "alice/agenda"];
    expect(await montrees("alice", deux)).toEqual([
      COMPTE_RENDU,
      COURRIELS,
      CRENEAU,
    ]);
    expect(await montrees("alice", [])).toEqual([COMPTE_RENDU]);
    // Chaque application a son accès : l'un n'ouvre pas l'autre.
    expect(await montrees("alice", ["alice/agenda"])).toEqual([
      COMPTE_RENDU,
      CRENEAU,
    ]);
    // L'accès d'Alice n'ouvre rien à Bob.
    demandes.length = 0;
    expect(await montrees("bob", deux)).toEqual([COMPTE_RENDU]);
    expect(demandes).toEqual(["bob/messagerie", "bob/agenda"]);
    // L'accès ne remplace ni le droit du collègue ni l'ouverture de l'application.
    expect(await montrees("alice", deux, { grantedTo: [] })).toEqual([
      COMPTE_RENDU,
    ]);
    expect(await montrees("alice", deux, { ouverte: false })).toEqual([
      COMPTE_RENDU,
    ]);
  });

  test("un outil non accordé au collègue, une application fermée ou sans clé : non retenue", async () => {
    /*
     * Exa avec la clé du déploiement (`deployment-bearer`) : sa clé est en base, et `listServers`
     * dit si elle est posée. Exa sans clé (`none`) n'en attend aucune.
     */
    const lecture = (server: string) => `${server}/web_search_exa`;
    const seul = (server: string, overrides: Partial<AccueilDeps>) =>
      createAccueil({
        ...deps(overrides),
        paquet: [
          {
            id: "veille",
            starterSuggestions: [
              proposition("Chercher sur le web", [lecture(server)]),
            ],
          },
        ],
        collegues: async () => [profil("veille")],
      }).pour(PERSONNE);
    const serveur =
      (server: string, patch: Partial<ServeurAccueil> = {}) =>
      async () => [
        {
          id: server,
          hasCredential: true,
          ownCredential: false,
          tools: [
            {
              ref: lecture(server),
              reviewedRead: true,
              grantedTo: ["veille"],
            },
          ],
          ...patch,
        },
      ];
    const avecCle = (overrides: Partial<AccueilDeps>) =>
      seul("exa-authenticated", {
        serveurs: serveur("exa-authenticated"),
        ...overrides,
      });
    expect((await avecCle({})).generales).toBe(false);
    // Accordé à un autre collègue seulement.
    const ailleurs = await avecCle({
      serveurs: serveur("exa-authenticated", {
        tools: [
          {
            ref: lecture("exa-authenticated"),
            reviewedRead: true,
            grantedTo: ["autre"],
          },
        ],
      }),
    });
    expect(ailleurs.generales).toBe(true);
    // Fermée sur ce déploiement.
    expect((await avecCle({ ouverte: () => false })).generales).toBe(true);
    // Sans la clé du déploiement.
    expect(
      (
        await avecCle({
          serveurs: serveur("exa-authenticated", { hasCredential: false }),
        })
      ).generales,
    ).toBe(true);
    // Une application qui n'attend aucune clé : retenue sans elle.
    expect(
      (
        await seul("exa", {
          serveurs: serveur("exa", { hasCredential: false }),
        })
      ).generales,
    ).toBe(false);
    // Que l'application n'annonce plus comme lecture relue.
    expect(
      (
        await avecCle({
          serveurs: serveur("exa-authenticated", {
            tools: [
              {
                ref: lecture("exa-authenticated"),
                reviewedRead: false,
                grantedTo: ["veille"],
              },
            ],
          }),
        })
      ).generales,
    ).toBe(true);
    // Que l'application n'annonce pas du tout.
    expect((await avecCle({ serveurs: async () => [] })).generales).toBe(true);
  });

  test("sans proposition retenue : les trois tâches générales, au collègue du bouton, qui ouvre la conversation de départ", async () => {
    const accueil = await createAccueil(
      deps({
        paquet: [{ id: "docs" }, { id: "grist" }],
        collegues: async () => [profil("docs"), profil("grist")],
      }),
    ).pour(PERSONNE);
    // Le premier collègue du paquet.
    expect(accueil.cible).toBe("docs");
    expect(accueil.generales).toBe(true);
    expect(accueil.propositions).toEqual(
      TACHES_GENERALES.map((tache) => ({ agentId: "docs", ...tache })),
    );
    expect(accueil.propositions.map(({ title }) => title)).toEqual([
      "Faire la synthèse d'un document",
      "Reformuler un courrier",
      "Extraire les dates d'un texte",
    ]);
    expect(accueil.depart).toEqual(["docs"]);
  });

  test("sans paquet, les collègues intégrés ; un collègue que la personne ne voit pas n'est pas montré", async () => {
    const sansPaquet = await createAccueil(
      deps({
        paquet: [],
        collegues: async () => [profil("perso"), profil("integre", true)],
      }),
    ).pour(PERSONNE);
    expect(sansPaquet.collegues.map(({ id }) => id)).toEqual(["integre"]);
    expect(sansPaquet.cible).toBe("integre");
    // Sans paquet, les deux collègues intégrés de départ gardent leur place.
    expect(sansPaquet.depart).toEqual([
      "integre",
      "picked-harness",
      "personal-assistant",
    ]);

    const cache = await createAccueil(
      deps({ collegues: async () => [profil("docs"), profil("grist")] }),
    ).pour(PERSONNE);
    expect(cache.collegues.map(({ id }) => id)).toEqual(["docs", "grist"]);
    expect(cache.propositions.some(({ agentId }) => agentId === "chef")).toBe(
      false,
    );
  });

  test("la conversation de départ : rien à recalculer une fois retenue", async () => {
    const accueil = createAccueil(deps());
    let lu = 0;
    const counted = {
      ...accueil,
      pour: async (actor: typeof PERSONNE) => {
        lu += 1;
        return accueil.pour(actor);
      },
    };
    const avant = departPour(counted, { read: async () => ({}) });
    expect(await avant(PERSONNE)).toEqual(["chef", "docs", "grist"]);
    const apres = departPour(counted, {
      read: async () => ({ starterTourChannelId: "c-1" }),
    });
    expect(await apres(PERSONNE)).toEqual([]);
    expect(lu).toBe(1);
  });

  test("GET /api/accueil répond pour la personne connectée", async () => {
    const seen: unknown[] = [];
    const service = createAccueil(
      deps({
        collegues: async (actor) => {
          seen.push(actor);
          return [profil("chef")];
        },
      }),
    );
    const app = new Hono<{ Variables: AppVariables }>().route(
      "/",
      accueilRoutes(async (context, next) => {
        context.set("actor", {
          id: "alice",
          email: "alice@example.com",
          role: "user",
        });
        await next();
      }, service),
    );
    const response = await app.request("/");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { accueil: { cible: string } };
    expect(body.accueil.cible).toBe("chef");
    expect(seen).toEqual([{ id: "alice", role: "user" }]);
  });
});

/*
 * Escouade (#576) : la synthèse d'un document, première tâche d'un agent. Sans application
 * connectée, une proposition lui demande de JOINDRE son document, pas seulement d'en coller le
 * texte, et de faire porter à chaque chiffre la page d'où il vient (guide, « Faire la synthèse d'un
 * document »).
 */
describe("sans application connectée : joindre un document à synthétiser (#576)", () => {
  test("la première tâche générale demande de joindre un document, la page de chaque chiffre, et « à vérifier » pour le reste", () => {
    const [synthese] = TACHES_GENERALES;
    expect(synthese?.title).toBe("Faire la synthèse d'un document");
    expect(synthese?.message).toMatch(
      /Je vais joindre un document à mon prochain message/,
    );
    // Coller reste possible : un texte sans fichier se synthétise de même.
    expect(synthese?.message).toMatch(/ou en coller le texte/);
    expect(synthese?.message).toMatch(
      /chaque chiffre, date ou nom, indiquez entre parenthèses la page d'où il vient/,
    );
    expect(synthese?.message).toMatch(/marquez-le « à vérifier »/);
    for (const { title } of TACHES_GENERALES)
      expect(title.length).toBeLessThanOrEqual(STARTER_SUGGESTION_TITLE_MAX);
  });

  test("le paquet livré, sans application connectée : une proposition montrée demande de joindre le document", async () => {
    // Le paquet livré a des propositions sans application (`tools: []`), toujours retenues : les
    // tâches générales ne s'y montrent pas. C'est donc une des siennes qui doit le demander.
    quiet();
    const loaded = await loadTenantPackage(SERVICE_PUBLIC);
    const agents = loaded.agents as {
      id: string;
      starterSuggestions?: StarterSuggestion[];
    }[];
    const accueil = await createAccueil({
      paquet: agents,
      collegues: async () => agents.map(({ id }) => profil(id)),
      serveurs: async () => [],
      connexions: async () => new Set<string>(),
      accesAuCoffre: async () => false,
    }).pour(PERSONNE);
    const jointes = accueil.propositions.filter(({ message }) =>
      /\bjoindre un (?:document|texte publié) /.test(message),
    );
    expect(jointes.map(({ title }) => title)).toEqual([
      "Synthétiser un texte publié",
    ]);
    expect(jointes[0]?.message).toMatch(
      /avec la référence du texte et sa page/,
    );
  });
});
