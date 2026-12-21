// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { MOTS_FRANCAIS, MOTS_VIDES } from "../src/agents/mots-francais";
import {
  appToolsInOrder,
  planToolSearch,
  rankTools,
  SEARCH_TOOLS,
  searchToolsTool,
  TOOL_SEARCH_FLOOR,
  toolsForStep,
} from "../src/agents/tool-search";
import * as agenda from "../src/plugins/caldav";
import * as donneesOuvertes from "../src/plugins/donnees-ouvertes";
import * as grist from "../src/plugins/grist";
import * as docs from "../src/plugins/lasuite-docs";
import * as fichiers from "../src/plugins/lasuite-drive";
import * as legifrance from "../src/plugins/legifrance";
import * as messagerie from "../src/plugins/messagerie";
import * as microsoft from "../src/plugins/microsoft-graph";
import { toolNameFor } from "../src/plugins/plugin-store/model";
import { modeleInjecte } from "./support/modele-injecte";
import {
  type ApplicationAccordee,
  collegueDuPaquet,
  jouerUnTour,
} from "./support/visas-fictifs";

/*
 * Escouade (#1815) : la recherche d'outils à partir de mots français, sur les outils réels des
 * applications (leur nom, leur description et leurs paramètres, tels que chacune les annonce).
 *
 * Le constat : « rechercher un jeu de données ouvert » ne trouvait aucun des dix outils de Données
 * ouvertes, et chaque recherche vide prend une étape du tour.
 */

const APPLICATIONS = {
  "donnees-ouvertes": donneesOuvertes,
  "lasuite-docs": docs,
  "lasuite-drive": fichiers,
  messagerie,
  caldav: agenda,
  grist,
  legifrance,
  microsoft,
};
type Application = keyof typeof APPLICATIONS;

const outilsDe = async (id: Application): Promise<GrantedTool[]> =>
  (
    await APPLICATIONS[id].listTools({ url: "https://exemple.test" } as never)
  ).map(({ name, description, inputSchema }) => ({
    name: toolNameFor(`${id}/${name}`),
    ref: `${id}/${name}`,
    searchable: true as const,
    description: description ?? "",
    parameters: z.object(
      Object.fromEntries(
        Object.keys(
          (inputSchema as { properties?: Record<string, unknown> })
            .properties ?? {},
        ).map((nom) => [nom, z.string()]),
      ),
    ),
    execute: async () => "ok",
  }));

const refs = (outils: readonly GrantedTool[]) => outils.map(({ ref }) => ref);

describe("les outils réels de Données ouvertes", () => {
  test.each([
    ["rechercher un jeu de données ouvert", "search_datasets"],
    ["chercher un jeu de données", "search_datasets"],
    ["compter les lignes d'un tableau", "count_table"],
    ["décrire les colonnes d'un fichier", "describe_table"],
    ["lire un fichier", "read_file"],
    // Le nom de l'application suffisait à celle-ci, dans le désordre.
    ["chercher des données ouvertes", "search_datasets"],
    ["trouver une API publique", "search_apis"],
  ])("« %s » rend %s en premier", async (demande, attendu) => {
    const outils = await outilsDe("donnees-ouvertes");
    expect(refs(rankTools(demande, outils))[0]).toBe(
      `donnees-ouvertes/${attendu}`,
    );
  });
});

describe("toutes les applications tenues ensemble", () => {
  test.each([
    ["rechercher un document", "lasuite-docs/search_documents"],
    ["créer un nouveau document", "lasuite-docs/create_document"],
    ["documents récents", "lasuite-docs/list_recent_documents"],
    ["rechercher un fichier par son nom", "lasuite-drive/search_files"],
    ["lister les fichiers", "lasuite-drive/list_files"],
    ["ouvrir un dossier", "lasuite-drive/list_folder"],
    ["déposer un fichier", "lasuite-drive/upload_file"],
    ["chercher un courriel", "messagerie/search_mail"],
    ["envoyer un courriel", "messagerie/send_mail"],
    ["préparer un brouillon de réponse", "messagerie/create_draft"],
    ["lire une pièce jointe", "messagerie/read_attachment"],
    ["déplacer un message", "messagerie/move_mail"],
    ["trouver un créneau libre", "caldav/find_free_slots"],
    ["inviter des collègues à une réunion", "caldav/create_invitation"],
    ["ajouter un rappel dans l'agenda", "caldav/create_reminder"],
    ["lister les agendas", "caldav/list_calendars"],
    ["lister les documents Grist", "grist/list_documents"],
    ["lire les enregistrements d'une table", "grist/read_records"],
    ["ajouter une ligne dans un tableau Grist", "grist/add_records"],
    ["modifier une ligne Grist", "grist/update_records"],
    ["lire un article de loi", "legifrance/get_article"],
    ["chercher un arrêté ou un décret", "legifrance/search_texts"],
    ["vérifier les visas d'une délibération", "legifrance/check_references"],
  ])("« %s » rend %s en premier", async (demande, attendu) => {
    const outils = (
      await Promise.all(
        (Object.keys(APPLICATIONS) as Application[])
          // Une instance branche une messagerie et un agenda, pas deux.
          .filter((id) => id !== "microsoft")
          .map(outilsDe),
      )
    ).flat();
    expect(refs(rankTools(demande, outils))[0]).toBe(attendu);
  });
});

describe("les accents", () => {
  const outil = (nom: string, description: string): GrantedTool => ({
    name: `mcp__essai__${nom}`,
    ref: nom,
    searchable: true,
    description,
    parameters: z.object({}),
    execute: async () => "ok",
  });
  // Les deux morceaux que rendait « délibérations », et le mot entier.
  const morceaux = outil("lib", "Lib ration, ration.");
  const entier = outil("deliberation", "Une délibération.");

  test.each([
    ["composés", "délibérations".normalize("NFC")],
    ["décomposés", "délibérations".normalize("NFD")],
    ["en majuscules", "DÉLIBÉRATIONS"],
    ["absents", "deliberations"],
  ])("ne coupent pas un mot : %s", (_, demande) => {
    expect(refs(rankTools(demande, [morceaux, entier]))).toEqual([
      "deliberation",
    ]);
  });

  test("décomposés, ils n'empêchent pas de lire la table", () => {
    const cree = outil("create_page", "Creates one.");
    expect(refs(rankTools("créer".normalize("NFD"), [morceaux, cree]))).toEqual(
      ["create_page"],
    );
  });

  test("ni dans la description d'un outil, ni avec une ligature", () => {
    const lit = outil("a", "Suit les œuvres du musée.");
    expect(refs(rankTools("oeuvre", [morceaux, lit]))).toEqual(["a"]);
    expect(refs(rankTools("ŒUVRES", [morceaux, lit]))).toEqual(["a"]);
    expect(refs(rankTools("musee", [morceaux, lit]))).toEqual(["a"]);
    const decompose = outil("b", "Une délibération.".normalize("NFD"));
    expect(refs(rankTools("délibération", [morceaux, decompose]))).toEqual([
      "b",
    ]);
  });

  test("un canal au nom accentué reste un canal", () => {
    const canal = outil("list_channel", "Lists messages.");
    expect(refs(rankTools("#équipe", [morceaux, canal]))).toEqual([
      "list_channel",
    ]);
  });
});

describe("une demande en français", () => {
  test("ses petits mots ne font pas remonter les outils décrits en français", async () => {
    const outils = await outilsDe("lasuite-drive");
    expect(outils.some(({ description }) => / un /.test(description))).toBe(
      true,
    );
    expect(rankTools("dans le un des et de la pour", outils)).toEqual([]);
  });

  test("un mot trouve aussi l'outil qui dit la même chose autrement : un classeur Grist est un document", async () => {
    expect(
      refs(
        rankTools("retrouver le classeur de suivi", await outilsDe("grist")),
      ),
    ).toContain("grist/list_documents");
  });

  test("« fichier » nomme un fichier, il ne veut pas dire créer, comme « file a ticket »", async () => {
    const outils = await outilsDe("lasuite-docs");
    expect(refs(rankTools("file", outils))).toContain(
      "lasuite-docs/create_document",
    );
    expect(refs(rankTools("fichier", outils))).not.toContain(
      "lasuite-docs/create_document",
    );
  });

  test("le verbe demandé passe devant, comme en anglais, quand la liste d'un collègue distant est coupée", async () => {
    const outils = await outilsDe("messagerie");
    expect(refs(appToolsInOrder("envoie un courriel", outils))[0]).toBe(
      "messagerie/send_mail",
    );
    expect(refs(appToolsInOrder("send a mail", outils))[0]).toBe(
      "messagerie/send_mail",
    );
  });
});

describe("une demande en anglais ne change pas", () => {
  test("aucun mot de la table n'est un mot anglais des outils", async () => {
    const outils = (
      await Promise.all(
        (Object.keys(APPLICATIONS) as Application[]).map(outilsDe),
      )
    ).flat();
    const mots = (texte: string) =>
      texte
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u);
    const petits = new Set(MOTS_VIDES.split(" "));
    // Une phrase à accents, ou qui porte un petit mot, est en français.
    const enFrancais = (phrase = "") =>
      /[à-ÿœ]/i.test(phrase) || mots(phrase).some((mot) => petits.has(mot));
    const vocabulaire = new Set(
      outils.flatMap(({ name, description, parameters }) => {
        const phrases = description.split(/(?<=[.:;])\s|["«»]/);
        return [
          ...mots(name.split("__").at(-1) ?? ""),
          ...Object.keys((parameters as z.ZodObject).shape).flatMap(mots),
          // Quelques outils sont décrits en français ; d'autres, en anglais, citent des mots français.
          ...(enFrancais(phrases[0])
            ? []
            : phrases.filter((phrase) => !enFrancais(phrase)).flatMap(mots)),
        ];
      }),
    );
    expect(vocabulaire.size).toBeGreaterThan(500);
    // Des mots anglais que seul un accent sépare du français, ou rien.
    for (const mot of [
      ...["resume", "creation", "reception", "depot", "redaction", "recent"],
      ...["invite", "propose", "file", "note", "description"],
    ])
      vocabulaire.add(mot);
    const francais = MOTS_FRANCAIS.flatMap(([formes]) => formes.split(" "));
    expect(francais.filter((mot) => vocabulaire.has(mot))).toEqual([]);
  });

  test("« resume » ne se lit pas « résumé » : l'accent départage", () => {
    const outils = ["resume_goal", "summarize_mail"].map((nom) => ({
      name: `mcp__essai__${nom}`,
      ref: nom,
      description: "",
      parameters: z.object({}),
      execute: async () => "ok",
    }));
    expect(refs(rankTools("resume", outils))).toEqual(["resume_goal"]);
    expect(refs(rankTools("résumé", outils))).toContain("summarize_mail");
  });
});

describe("un outil non accordé", () => {
  test("n'est ni trouvé, ni nommé, ni envoyé à l'étape suivante", async () => {
    const tous = await outilsDe("donnees-ouvertes");
    const accordes = tous.filter(({ ref }) => !ref.endsWith("/count_table"));
    const propres = Array.from({ length: TOOL_SEARCH_FLOOR }, (_, rang) => ({
      name: `propre_${rang}`,
      ref: `openbot/propre_${rang}`,
      description: "",
      parameters: z.object({}),
      execute: async () => "ok",
    }));
    const enAttente = planToolSearch([...propres, ...accordes]);
    expect([...enAttente].sort()).toEqual(
      accordes.map(({ name }) => name).sort(),
    );
    const reponse = String(
      await searchToolsTool(accordes).execute({
        query: "compter les lignes d'un tableau",
        limit: 20,
      }),
    );
    expect(reponse).toStartWith("Tools found:");
    expect(reponse.split("\n")[0]).not.toContain("count_table");
    const envoyes = toolsForStep(
      // Le runtime n'enregistre que les outils accordés ; ici le retiré y est aussi, exprès.
      [...propres, ...tous]
        .filter(
          ({ name }) =>
            enAttente.has(name) || propres.some((un) => un.name === name),
        )
        .map(({ name }) => ({
          type: "function" as const,
          name,
          inputSchema: { type: "object" as const },
        })),
      [
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "1",
              toolName: SEARCH_TOOLS,
              output: { type: "text", value: reponse },
            },
          ],
        },
      ],
      enAttente,
    )?.map(({ name }) => name);
    expect(envoyes).toContain(toolNameFor("donnees-ouvertes/query_table"));
    expect(envoyes).not.toContain(toolNameFor("donnees-ouvertes/count_table"));
  });
});

describe("l'Assistant général du paquet par défaut, au-delà de 50 outils", () => {
  const modele = modeleInjecte();
  beforeAll(() => modele.ouvrir());
  afterAll(() => modele.fermer());

  test("une seule recherche en français met les dix outils de Données ouvertes devant lui dès l'étape suivante", async () => {
    const DEMANDE = "Combien y a-t-il d'écoles en Bretagne ?";
    modele.llm.on(
      { toolResultContains: "Tools found:" },
      { content: "Réponse." },
    );
    modele.llm.onMessage(/écoles en Bretagne/, {
      toolCalls: [
        {
          name: SEARCH_TOOLS,
          arguments: {
            query: "rechercher un jeu de données ouvert",
            limit: 10,
          },
        },
      ],
    });
    const donnees: ApplicationAccordee = {
      serveur: "donnees-ouvertes",
      lister: donneesOuvertes.listTools,
      appeler: async () => {
        throw new Error("aucun appel attendu");
      },
    };
    // Une autre application, pour dépasser le seuil de la recherche.
    const autre: ApplicationAccordee = {
      ...donnees,
      serveur: "autre",
      lister: async () =>
        Array.from({ length: TOOL_SEARCH_FLOOR }, (_, rang) => ({
          name: `get_thing_${rang}`,
          description: "Gets one thing.",
          inputSchema: { type: "object", properties: {} },
        })),
    };
    const { reponse } = await jouerUnTour({
      collegue: await collegueDuPaquet("general-assistant"),
      modele: { provider: "openai", defaultModel: "gpt-5.5" },
      cle: "cle-de-test",
      messages: [{ id: "u1", role: "user", content: DEMANDE }],
      applications: [donnees, autre],
    });
    expect(reponse).toBe("Réponse.");
    const etapes = modele.requetes
      .map((corps) => JSON.parse(corps))
      .filter(({ tools }) => tools)
      .map(({ tools }: { tools: { function: { name: string } }[] }) =>
        tools
          .map((outil) => outil.function.name)
          .filter((nom) => nom.startsWith("mcp__")),
      );
    expect(etapes).toHaveLength(2);
    expect(etapes[0]).toEqual([]);
    expect(etapes[1]?.sort()).toEqual(
      (await outilsDe("donnees-ouvertes")).map(({ name }) => name).sort(),
    );
  });
});
