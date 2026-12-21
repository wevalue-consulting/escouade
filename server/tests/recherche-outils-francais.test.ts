// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { MOTS_FRANCAIS, MOTS_VIDES } from "../src/agents/mots-francais";
import {
  appToolsInOrder,
  rankTools,
  SEARCH_TOOLS,
  TOOL_SEARCH_FLOOR,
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
  agenda,
  grist,
  legifrance,
  "microsoft-365": microsoft,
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

/** Les applications d'une instance, tenues ensemble : une messagerie et un agenda, pas deux. */
const toutes = async (): Promise<GrantedTool[]> =>
  (
    await Promise.all(
      (Object.keys(APPLICATIONS) as Application[])
        .filter((id) => id !== "microsoft-365")
        .map(outilsDe),
    )
  ).flat();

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
    ["trouver un créneau libre", "agenda/find_free_slots"],
    ["inviter des collègues à une réunion", "agenda/create_invitation"],
    ["ajouter un rappel dans l'agenda", "agenda/create_reminder"],
    ["lister les agendas", "agenda/list_calendars"],
    ["lister les documents Grist", "grist/list_documents"],
    ["lire les enregistrements d'une table", "grist/read_records"],
    ["ajouter une ligne dans un tableau Grist", "grist/add_records"],
    ["modifier une ligne Grist", "grist/update_records"],
    ["lire un article de loi", "legifrance/get_article"],
    ["chercher un arrêté ou un décret", "legifrance/search_texts"],
    ["vérifier les visas d'une délibération", "legifrance/check_references"],
  ])("« %s » rend %s en premier", async (demande, attendu) => {
    expect(refs(rankTools(demande, await toutes()))[0]).toBe(attendu);
  });
});

describe("« données » n'est pas Données ouvertes", () => {
  test.each([
    "consulter les données du classeur Grist",
    "exporter les données de mon classeur Grist",
    "récupérer les données du document Grist",
  ])("« %s » rend l'outil qui lit une table Grist", async (demande) => {
    // Dans les six premiers : le rang où la recherche le rendait avant de lire le français.
    expect(refs(rankTools(demande, await toutes(), 6))).toContain(
      "grist/read_records",
    );
  });

  // Un collègue IA distant qui tient plus d'outils que sa limite reçoit les premiers de cette liste.
  test("un collègue distant garde la place de l'autre application demandée", async () => {
    const tenus = [
      ...(await outilsDe("donnees-ouvertes")),
      ...(await outilsDe("messagerie")),
    ];
    const offerts = refs(
      appToolsInOrder(
        "envoie les données du projet par courriel à Paul",
        tenus,
      ).slice(0, 8),
    );
    expect(offerts[0]).toBe("messagerie/send_mail");
    expect(
      offerts.filter((ref) => ref.startsWith("messagerie/")).length,
    ).toBeGreaterThanOrEqual(4);
  });

  test("dite en entier, ou d'un seul mot, une application reste nommée", async () => {
    const enTete = async (demande: string, combien: number) =>
      new Set(
        refs(appToolsInOrder(demande, await toutes()).slice(0, combien)).map(
          (ref) => ref.split("/")[0],
        ),
      );
    expect(
      await enTete("Cherche dans les données ouvertes les écoles", 10),
    ).toEqual(new Set(["donnees-ouvertes"]));
    expect(await enTete("Ajoute un rappel dans mon agenda", 5)).toEqual(
      new Set(["agenda"]),
    );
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

  test("un outil nommé en français reste trouvé par ses propres mots", async () => {
    const siens = [
      outil("rechercher_dossier", "Recherche un dossier du parapheur."),
      outil("lire_courrier", "Lit un courrier."),
    ];
    const tenus = [...(await toutes()), ...siens];
    expect(refs(rankTools("rechercher un dossier", tenus))[0]).toBe(
      "rechercher_dossier",
    );
    expect(refs(rankTools("lire un courrier", tenus))[0]).toBe("lire_courrier");
    // Et, pour un collègue IA distant, le verbe demandé passe devant les lectures.
    const envoie = outil("envoyer_dossier", "Envoie un dossier.");
    expect(
      refs(
        appToolsInOrder("envoyer le dossier", [
          { ...siens[0], reads: true } as GrantedTool,
          envoie,
        ]),
      )[0],
    ).toBe("envoyer_dossier");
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

  test("« agenda » trouve aussi un calendrier dont l'application ne porte pas ce nom", async () => {
    expect(
      refs(rankTools("voir mon agenda", await outilsDe("microsoft-365")))[0],
    ).toBe("microsoft-365/list_events");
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

describe("l'Assistant général du paquet par défaut, au-delà de 50 outils", () => {
  const modele = modeleInjecte();
  beforeAll(() => modele.ouvrir());
  afterAll(() => modele.fermer());

  /** Les outils d'applications envoyés à chaque étape du tour, d'après les requêtes que le modèle a reçues. */
  const etapes = (requetes: readonly string[]): string[][] =>
    requetes
      .map((corps) => JSON.parse(corps))
      .filter(({ tools }) => tools)
      .map(({ tools }: { tools: { function: { name: string } }[] }) =>
        tools
          .map((outil) => outil.function.name)
          .filter((nom) => nom.startsWith("mcp__")),
      );

  /** Un tour où le modèle cherche `recherche`, appelle `ensuite` s'il y en a un, puis répond. */
  const tour = async (options: {
    demande: string;
    recherche: string;
    accordes: (outil: string) => boolean;
    ensuite?: { name: string; args: Record<string, unknown> };
  }) => {
    modele.llm.clearFixtures();
    modele.requetes.length = 0;
    const appel = (name: string, args: Record<string, unknown>) => ({
      toolCalls: [{ name, arguments: args }],
    });
    modele.llm.on(
      { turnIndex: 0 },
      appel(SEARCH_TOOLS, { query: options.recherche, limit: 10 }),
    );
    if (options.ensuite)
      modele.llm.on(
        { turnIndex: 1 },
        appel(options.ensuite.name, options.ensuite.args),
      );
    modele.llm.on(
      { turnIndex: options.ensuite ? 2 : 1 },
      { content: "Réponse." },
    );
    const appeles: string[] = [];
    const donnees: ApplicationAccordee = {
      serveur: "donnees-ouvertes",
      lister: async () =>
        (await donneesOuvertes.listTools()).filter(({ name }) =>
          options.accordes(name),
        ),
      appeler: async (outil) => {
        appeles.push(outil);
        return { text: "3 lignes", isError: false, truncated: false };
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
      messages: [{ id: "u1", role: "user", content: options.demande }],
      applications: [donnees, autre],
    });
    expect(reponse).toBe("Réponse.");
    return { appeles, envoyes: etapes(modele.requetes) };
  };

  test("une seule recherche en français met les dix outils de Données ouvertes devant lui dès l'étape suivante", async () => {
    const { envoyes } = await tour({
      demande: "Combien y a-t-il d'écoles en Bretagne ?",
      recherche: "rechercher un jeu de données ouvert",
      accordes: () => true,
    });
    expect(envoyes).toHaveLength(2);
    expect(envoyes[0]).toEqual([]);
    expect(envoyes[1]?.sort()).toEqual(
      (await outilsDe("donnees-ouvertes")).map(({ name }) => name).sort(),
    );
  });

  test("un outil non accordé n'est ni trouvé, ni envoyé, ni exécuté si le modèle l'appelle quand même", async () => {
    const RETIRE = "count_table";
    const nom = toolNameFor(`donnees-ouvertes/${RETIRE}`);
    const jouer = (accordes: (outil: string) => boolean) =>
      tour({
        demande: "Combien y a-t-il d'écoles en Bretagne ?",
        recherche: "compter les lignes d'un tableau",
        accordes,
        ensuite: {
          name: nom,
          args: { resource: "00000000-0000-4000-8000-000000000000" },
        },
      });

    const sans = await jouer((outil) => outil !== RETIRE);
    expect(sans.envoyes).toHaveLength(3);
    expect(sans.envoyes[1]).toContain(
      toolNameFor("donnees-ouvertes/query_table"),
    );
    for (const etape of sans.envoyes) expect(etape).not.toContain(nom);
    expect(sans.appeles).toEqual([]);

    // Le même tour, l'outil accordé : il est trouvé, envoyé et exécuté. C'est donc bien le droit qui arrête.
    const avec = await jouer(() => true);
    expect(avec.envoyes[0]).not.toContain(nom);
    expect(avec.envoyes[1]).toContain(nom);
    expect(avec.appeles).toEqual([RETIRE]);
  });
});
