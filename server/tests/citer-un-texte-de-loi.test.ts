// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { LLMock } from "@copilotkit/aimock";
import { appelsDuFil } from "@openbot/shared/sources-lues";
import {
  OUTILS_LEGIFRANCE,
  type TexteLu,
  textesLusDuFil,
} from "@openbot/shared/textes-lus";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { createAccueil, lectureRelue } from "../src/accueil/propositions";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import type { RuntimeModel } from "../src/copilot";
import { callTool, REFERENCES_MAX } from "../src/plugins/legifrance";
import { jourDeParis } from "../src/plugins/legifrance-etats";
import {
  PICKED_SKILL_PROP,
  pickedSkillGuidance,
} from "../src/plugins/picked-skill";
import { SELECTION_FLOOR } from "../src/plugins/selection";
import type { StarterSuggestion } from "../src/tenant-package";
import { loadTenantPackage } from "../src/tenant-package";
import {
  ARRETE_JO,
  json,
  LOI_78_17,
  OUVERT,
  poserPiste,
} from "./support/piste";
import {
  collegueDuPaquet,
  jouerUnTour,
  ouvrirPisteFictif,
  PROJET,
  REFERENCES,
  SEANCE,
} from "./support/visas-fictifs";
import {
  ARTICLES_NOMMES,
  articlesDuCgct,
  PROJET_A_PLUSIEURS_ARTICLES,
  REFERENCES_ECRITES,
  VISAS_DE_PLUSIEURS_ARTICLES,
} from "./support/visas-plages";

/*
 * Escouade (#1786, spec 25 §2, §4 et §6, « Terminé quand » 9) : la compétence `cite-a-legal-text`,
 * tenue par Veille et Documentation. Ce fichier tient quatre choses : elle porte les règles de la
 * spec ; ce qu'elle dit des outils de Légifrance est vrai ; une instance sans Légifrance ne change
 * pas ; et un projet fictif de six visas en ressort avec deux visas gardés et quatre « à vérifier ».
 *
 * Le modèle est injecté : il prouve ce que le collègue IA reçoit, pas ce qu'un vrai modèle en fait.
 */

const COMPETENCE = "cite-a-legal-text";
const TENUE_PAR = ["veille", "knowledge"];
const MODELE: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };

const paquet = () =>
  loadTenantPackage(
    new URL("../../examples/service-public", import.meta.url).pathname,
  );

async function competence() {
  const trouvee = (await paquet()).skills.find(
    ({ slug }) => slug === COMPETENCE,
  );
  if (!trouvee) throw new Error(`${COMPETENCE} manque au paquet`);
  return trouvee;
}

describe("la compétence, dans le paquet par défaut", () => {
  test("Veille et Documentation la tiennent, personne d'autre ; ses outils sont ceux de l'application, tous des lectures relues", async () => {
    const { agents } = await paquet();
    expect(
      agents
        .filter(({ skills }) => skills.includes(COMPETENCE))
        .map(({ id }) => id),
    ).toEqual(TENUE_PAR);
    const { tools } = await competence();
    expect([...tools].sort()).toEqual(
      Object.values(OUTILS_LEGIFRANCE)
        .map((nom) => `legifrance/${nom}`)
        .sort(),
    );
    expect(tools.filter((ref) => !lectureRelue(ref))).toEqual([]);
  });

  test("ses consignes portent les règles de la spec, et restent courtes", async () => {
    const consignes = String((await competence()).instructions);
    for (const regle of [
      // Lire avant de rapporter, à la date qui compte.
      "Lis un article avec get_article avant d'en rapporter le contenu, jamais de mémoire",
      "celle de la séance ou du fait, sinon aujourd'hui",
      // Des mots de droit dans une recherche.
      "des mots de droit seulement, sans nom de personne ni donnée du dossier",
      // Sans l'application.
      "S'il te manque un de ces outils, ou si Légifrance refuse ou ne répond pas, dis-le",
      "dis ce qui n'est pas vérifié",
      // La forme d'une citation (§2).
      "dans sa version en vigueur au …, Légifrance (DILA)",
      "Recopie le lien tel que l'outil l'a écrit",
      "mets entre guillemets la phrase",
      "est vérifié, pas lu",
      "Une référence ni lue ni vérifiée, venue de ta mémoire ou d'un document, est dite telle",
      // La liste des visas (§4).
      "passent ensemble par check_references avant que tu ne le rendes",
      "Mets le champ date dans chaque référence, avec le jour de la séance",
      // Un visa qui nomme plusieurs articles (#1800).
      "Une référence ne porte qu'un article : « L. 1 et L. 2 » en font deux",
      "de « L. 1 à L. 4 » ou « L. 1 et suivants », vérifie ceux qui sont nommés, et dis que les autres ne le sont pas",
      "Un acte local (de la collectivité, du préfet) ou un texte européen n'est pas sur Légifrance : ne l'y demande pas",
      // Ce que lit la personne : la date d'abord, puis chaque visa.
      "Commence par dire pour quel jour l'outil répond (« en vigueur, au … ») et quel jour il a vérifié",
      "Si la séance est à venir, dis de refaire la vérification juste avant",
      "Garde tel quel, sans le lire, un visa « en vigueur » qui ne signale pas de nota",
      "garde le visa si le nota n'en limite pas la vigueur",
      "le nota d'un texte entier ne se lit que sur le site",
      "Celui d'un code n'est pas lu : garde le visa, sans le dire « sans nota »",
      "Marque tous les autres « à vérifier », avec la raison",
      "introuvable sur Légifrance",
      "Ne mets jamais un texte voisin à la place",
      "Tu ne donnes pas d'avis juridique",
    ])
      expect(consignes).toContain(regle);
    // Une consigne en plus fait raisonner GLM 5.4 bien plus longtemps (#1292).
    expect(consignes.length).toBeLessThan(2300);
  });

  test("choisie avec `/`, elle arrive aux deux collègues comme consigne du message", async () => {
    for (const id of TENUE_PAR) {
      const { competences } = await collegueDuPaquet(id);
      const guidage = pickedSkillGuidance(
        {
          messages: [
            { id: "q", role: "user", content: `/${COMPETENCE} ${PROJET}` },
          ],
          forwardedProps: {},
        },
        competences,
      );
      expect(guidage).toContain("Citer un texte de loi");
      expect(guidage).toContain("check_references");
    }
  });
});

describe("ce que la compétence dit des outils est vrai", () => {
  let ferme: () => void;
  let requetes: () => number;
  beforeEach(() => {
    const { piste, fermer } = ouvrirPisteFictif();
    ferme = fermer;
    requetes = () => piste.requetes.length;
  });
  afterEach(() => ferme());

  const appeler = (outil: string, args: Record<string, unknown>) =>
    callTool({ url: "" }, outil, args);
  const verifier = (...references: Record<string, unknown>[]) =>
    appeler("check_references", { references });
  const [bonne] = REFERENCES;
  if (!bonne) throw new Error("aucune référence");

  test("« 15 au plus par appel »", async () => {
    expect((await competence()).instructions).toContain(
      `${REFERENCES_MAX} au plus par appel`,
    );
    const { isError } = await verifier(
      ...Array.from({ length: REFERENCES_MAX + 1 }, () => bonne),
    );
    expect(isError).toBe(true);
    expect(requetes()).toBe(0);
  });

  // GLM 5.4 oublie ce champ une fois sur deux quand la consigne ne le nomme pas (essai du 21/12/2026).
  test("« sans lui, l'outil répond pour aujourd'hui »", async () => {
    expect((await competence()).instructions).toContain(
      "sans lui, l'outil répond pour aujourd'hui",
    );
    const { date: _, ...sansDate } = bonne;
    expect((await verifier(sansDate)).text).toBe(
      (await verifier({ ...sansDate, date: jourDeParis() })).text,
    );
  });

  test.each([
    ["Tableau n° 39", { code: "Code du travail", article: "Tableau n° 39" }],
    ["CO 38", { code: "Code du travail", article: "CO 38" }],
    [
      "« L. 2121-1 et suivants »",
      { code: "Code du travail", article: "L. 2121-1 et suivants" },
    ],
    ["un arrêté sans numéro", { text_nature: "arrete" }],
    [
      "un règlement européen",
      { text_nature: "reglement", text_number: "2016/679" },
    ],
  ])("%s, mal demandé, fait refuser tout l'appel", async (_nom, mauvaise) => {
    const refus = await verifier(bonne, { ...mauvaise, date: SEANCE });
    expect(refus.isError).toBe(true);
    expect(refus.text).toContain("Référence 2");
    expect(refus.text).toMatch(
      /article_id|text_id|text_nature|chaque article nommé à part/,
    );
    expect(requetes()).toBe(0);
  });

  // Escouade (#1800) : ce que la consigne dit d'un visa de plusieurs articles, le refus le dit aussi.
  test("« une référence ne porte qu'un article » : la plage écrite telle quelle est refusée et dit quoi faire ; demandés à part, les articles nommés sont vérifiés", async () => {
    ferme();
    const ouvert = ouvrirPisteFictif(articlesDuCgct);
    ferme = ouvert.fermer;
    const [suivants, deux] = REFERENCES_ECRITES.slice(4, 6);
    for (const [ecrite, dire] of [
      [suivants, true],
      [deux, false],
    ] as const) {
      const { isError, text } = await verifier(bonne, { ...ecrite });
      expect(isError).toBe(true);
      expect(text).toStartWith(
        "Référence 2 : article ne porte qu'un numéro : demander chaque article nommé à part",
      );
      expect(
        text.includes("ne sont ni lus ni vérifiés : le dire dans la réponse"),
      ).toBe(dire);
    }
    expect(ouvert.piste.requetes).toHaveLength(0);
    const { text } = await verifier(
      ...ARTICLES_NOMMES.map((article) => ({
        code: "Code général des collectivités territoriales",
        article,
        date: SEANCE,
      })),
    );
    expect(
      text.match(
        /^\d\. article L\d+-\d+ .+ : en vigueur, au 14 janvier 2027\./gm,
      ),
    ).toHaveLength(3);
  });

  test("search_texts donne le text_id d'un arrêté sans numéro, et l'article_id d'un article", async () => {
    const arrete = await appeler("search_texts", {
      query: "arrêté liste des pièces à fournir",
      collection: "official_journal",
    });
    expect(arrete.text).toContain(`text_id ${ARRETE_JO}`);
    const article = await appeler("search_texts", { query: "présomptions" });
    const id = /article_id (\S+)\)/.exec(article.text)?.[1];
    // Demandé ainsi, aucun numéro n'a de forme à tenir : l'appel passe, avec les autres références.
    const verifies = await verifier(bonne, { article_id: id, date: SEANCE });
    expect(verifies.isError).toBe(false);
    expect(verifies.text.match(/^\d\. .+ : en vigueur, /gm)).toHaveLength(2);
  });

  test("le nota d'une loi demandée par son numéro est signalé du premier coup, et se lit sur le site (#1794)", async () => {
    ferme();
    const { fermer } = ouvrirPisteFictif(({ chemin }) =>
      chemin === "/consult/lawDecree"
        ? json({
            id: "LEGITEXT000006068624_01-10-2026",
            cid: LOI_78_17,
            title: "Loi n° 78-17 du 6 janvier 1978",
            jurisState: "Vigueur",
            jurisDate: "1978-01-07",
            dateDebutVersion: "2026-10-01",
            dateFinVersion: "2027-11-26",
            nota: "Ces dispositions ne sont pas applicables à Mayotte.",
          })
        : undefined,
    );
    ferme = fermer;
    const parNumero = await verifier(REFERENCES[1] ?? {});
    expect(parNumero.text).toContain(" : en vigueur, ");
    expect(parNumero.text).toContain("Légifrance attache un nota à ce texte");
    expect(parNumero.text).toContain("le lire sur le site, par le lien");
    expect(parNumero.text).not.toContain("Mayotte");
  });

  test("« celui d'un code n'est pas lu » : le résultat le dit aussi, et le code reste en vigueur (#1794)", async () => {
    const { text } = await verifier({
      code: "Code général des collectivités territoriales",
      date: SEANCE,
    });
    expect(text).toContain(" : en vigueur, ");
    expect(text).toContain("Cet outil ne lit pas le nota d'un code");
  });

  test("un nota est signalé par check_references, et lu par get_article", async () => {
    const reference = {
      code: "Code du travail",
      article: "R4217-2",
      date: "2026-09-01",
    };
    const { text } = await verifier(reference);
    expect(text).toContain(" : en vigueur");
    expect(text).toContain("nota");
    expect((await appeler("get_article", reference)).text).toContain(
      "Nota de Légifrance :\nDispositions abrogées, sauf",
    );
  });
});

/** Ce qui part au modèle, noté derrière un relais, et un modèle injecté qui répond. */
function modeleInjecte() {
  const llm = new LLMock({ host: "127.0.0.1", port: 0 });
  const requetes: string[] = [];
  const original = process.env.OPENAI_BASE_URL;
  let relais: ReturnType<typeof Bun.serve> | undefined;
  return {
    llm,
    requetes,
    async ouvrir() {
      const amont = await llm.start();
      relais = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = await request.text();
          if (body) requetes.push(body);
          const url = new URL(request.url);
          const headers = new Headers(request.headers);
          headers.delete("host");
          return fetch(`${amont}${url.pathname}${url.search}`, {
            method: request.method,
            headers,
            ...(body ? { body } : {}),
          });
        },
      });
      process.env.OPENAI_BASE_URL = `http://127.0.0.1:${relais.port}`;
    },
    async fermer() {
      if (original === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = original;
      relais?.stop(true);
      await llm.stop();
    },
  };
}

describe("ce qui part au modèle, avec et sans Légifrance", () => {
  const modele = modeleInjecte();
  beforeAll(async () => {
    await modele.ouvrir();
    modele.llm.onMessage(/.*/, { content: "Répondu." });
  });
  afterAll(modele.fermer);

  /** Les outils d'une instance qui a Docs et les données ouvertes, et un outil qu'aucune compétence ne nomme. */
  async function outils(plus: string[] = []): Promise<GrantedTool[]> {
    const { skills } = await paquet();
    const refs = [
      ...new Set(
        skills
          .filter(({ slug }) =>
            ["find-a-document", "cite-open-data"].includes(slug),
          )
          .flatMap(({ tools }) => tools),
      ),
      "searxng/web_search",
      ...plus,
    ];
    return refs.map((ref) => ({
      name: `mcp__${ref.replace("/", "__")}`,
      ref,
      description: `Outil ${ref}.`,
      parameters: z.object({}),
      execute: async () => "rien",
    }));
  }

  /** Le tour d'un collègue, avec ou sans la compétence : ce que lit la première passe, et ce qui part. */
  async function tour(
    id: string,
    accordes: GrantedTool[],
    /** `choix` : ce que répond la première passe ; `null`, elle ne répond pas à temps. */
    options: {
      avec: boolean;
      choix: string[] | null;
      forwardedProps?: Record<string, unknown>;
    },
    messages = ["Que dit l'article L. 2121-7 du code des collectivités ?"],
  ) {
    const { agent, competences } = await collegueDuPaquet(id);
    const tenues = competences.filter(
      ({ slug }) => options.avec || slug !== COMPETENCE,
    );
    expect(tenues).toHaveLength(competences.length - (options.avec ? 0 : 1));
    modele.requetes.length = 0;
    const premierePasse: string[] = [];
    const joue = (
      await createActorAgentResolver({
        loadAgents: async () => [agent],
        model: MODELE,
        resolveModelApiKey: async () => "cle-inventee",
        loadToolsForActor: () => async () => accordes,
        selectionForActor: () => ({
          loadSkills: async () => tenues,
          choose: async (prompt) => {
            premierePasse.push(prompt);
            if (options.choix === null) throw new Error("délai dépassé");
            return JSON.stringify({ skills: options.choix });
          },
        }),
      }).resolveAgentForActor({ id: "personne-fictive", role: "user" }, id)
    ).clone();
    joue.setMessages(
      messages.map((content, rang) => ({
        id: `m${rang}`,
        role: rang % 2 ? "assistant" : "user",
        content,
      })),
    );
    await joue.runAgent(
      options.forwardedProps
        ? { forwardedProps: options.forwardedProps }
        : undefined,
    );
    expect(modele.requetes).toHaveLength(1);
    return { premierePasse, parti: modele.requetes[0] };
  }

  /** Les outils d'application que porte la requête partie au modèle, par leur nom, dans l'ordre. */
  const outilsPartis = (parti = "") =>
    (JSON.parse(parti) as { tools?: { function?: { name?: string } }[] }).tools
      ?.map(({ function: outil }) => outil?.name ?? "")
      .filter((nom) => nom.startsWith("mcp__"));
  const nomsDe = (accordes: GrantedTool[]) => accordes.map(({ name }) => name);
  const deLegifrance = Object.values(OUTILS_LEGIFRANCE).map(
    (nom) => `legifrance/${nom}`,
  );

  test.each(TENUE_PAR)(
    "%s, douze outils au plus : la requête au modèle est la même, à l'octet",
    async (id) => {
      const peu = (await outils()).slice(0, SELECTION_FLOOR);
      const sans = await tour(id, peu, { avec: false, choix: [] });
      const avec = await tour(id, peu, { avec: true, choix: [] });
      expect(avec).toEqual(sans);
      expect(avec.premierePasse).toEqual([]);
    },
  );

  test.each(TENUE_PAR)(
    "%s, plus de douze outils : la première passe ne voit pas la compétence, et aucune réponse ne lui retire un outil",
    async (id) => {
      const beaucoup = await outils();
      expect(beaucoup.length).toBeGreaterThan(SELECTION_FLOOR);
      const sans = await tour(id, beaucoup, {
        avec: false,
        choix: [COMPETENCE],
      });
      const avec = await tour(id, beaucoup, {
        avec: true,
        choix: [COMPETENCE],
      });
      expect(avec.premierePasse).toHaveLength(1);
      expect(avec).toEqual(sans);
      // Les outils des données ouvertes et de Docs sont toujours là.
      expect(avec.parti).toContain("search_datasets");
      expect(avec.parti).toContain("search_documents");
    },
  );

  test("avec Légifrance accordée, la première passe la voit, et la choisir garde ses outils", async () => {
    const accordes = await outils(
      Object.values(OUTILS_LEGIFRANCE).map((nom) => `legifrance/${nom}`),
    );
    const { premierePasse, parti } = await tour("veille", accordes, {
      avec: true,
      choix: [COMPETENCE],
    });
    expect(premierePasse[0]).toContain(`- ${COMPETENCE}: Citer un texte`);
    expect(parti).toContain("mcp__legifrance__get_article");
    expect(parti).toContain("mcp__searxng__web_search");
    expect(parti).not.toContain("mcp__donnees-ouvertes__search_datasets");
  });

  /*
   * CE QUE DÉCLARER LES OUTILS COÛTE. Avant la compétence, aucune ne nommait ceux de Légifrance : ils
   * étaient toujours offerts. Maintenant, la première passe les retire quand elle ne choisit que
   * d'autres compétences. Elle ne lit que le dernier message, ici celui qui suit la proposition de
   * Veille, le projet joint : le mot « projet » du résumé est ce qui la fait choisir la bonne.
   */
  test("avec Légifrance et plus de douze outils, le second message de la proposition : ses outils restent, sauf si la première passe ne choisit que d'autres compétences", async () => {
    const accordes = await outils(
      Object.values(OUTILS_LEGIFRANCE).map((nom) => `legifrance/${nom}`),
    );
    const proposition = (await collegueDuPaquet("veille")).propositions.find(
      ({ tools }) => tools.includes("legifrance/check_references"),
    );
    const messages = [
      String(proposition?.message),
      "Je l'attends.",
      "Voici le projet. Séance du 14 janvier 2027.",
    ];
    for (const { choix, offerts } of [
      { choix: [COMPETENCE], offerts: true },
      { choix: [COMPETENCE, "cite-open-data"], offerts: true },
      { choix: [], offerts: true },
      { choix: ["cite-open-data"], offerts: false },
    ]) {
      const { premierePasse, parti } = await tour(
        "veille",
        accordes,
        { avec: true, choix },
        messages,
      );
      expect(premierePasse[0]).toContain(
        "vérifie les visas d'un projet (délibération, arrêté).",
      );
      expect(premierePasse[0]).not.toContain("Vérifiez tous ses visas");
      expect({
        choix,
        offerts: parti?.includes("mcp__legifrance__check_references"),
      }).toEqual({ choix, offerts });
    }
  });

  /*
   * Escouade (#1797) : CHOISIE AVEC `/`, ELLE GARDE SES OUTILS. Sa consigne partait déjà ; ses outils
   * dépendaient de la première passe, qui pouvait n'en choisir que d'autres.
   */
  const QUESTION = "Que dit l'article L. 2121-7 du code des collectivités ?";
  const CADRE_DE_GROUPE =
    "You are Veille, one of several Bots in this group conversation with Documentation.";
  const CONSIGNE = "The person picked the skill";

  describe("choisie avec `/`, au-delà de douze outils", () => {
    test.each(TENUE_PAR)(
      "%s : ses outils partent avec sa consigne, quoi que dise la première passe, et s'ajoutent à ce qu'elle choisit",
      async (id) => {
        const accordes = await outils(deLegifrance);
        expect(accordes.length).toBeGreaterThan(SELECTION_FLOOR);
        for (const choix of [
          ["cite-open-data"],
          ["find-a-document"],
          ["cite-open-data", "find-a-document"],
          [COMPETENCE],
        ]) {
          const sans = await tour(id, accordes, { avec: true, choix }, [
            QUESTION,
          ]);
          const avec = await tour(id, accordes, { avec: true, choix }, [
            `/${COMPETENCE} ${QUESTION}`,
          ]);
          // Sans `/`, c'est la première passe qui décide, comme avant.
          const attendus = outilsPartis(sans.parti);
          expect(attendus?.some((nom) => nom.includes("legifrance"))).toBe(
            choix.includes(COMPETENCE),
          );
          expect(sans.parti).not.toContain(CONSIGNE);
          // Avec `/`, la passe a lieu aussi, et rien ne sort de ce qu'elle a choisi.
          expect(avec.premierePasse).toHaveLength(1);
          expect(avec.parti).toContain(CONSIGNE);
          expect(outilsPartis(avec.parti)).toEqual(
            nomsDe(
              accordes.filter(
                ({ name, ref }) =>
                  attendus?.includes(name) || deLegifrance.includes(ref),
              ),
            ),
          );
        }
      },
    );

    test("la première passe qui ne choisit rien, ou ne répond pas : tout reste offert, avec ou sans `/`", async () => {
      const accordes = await outils(deLegifrance);
      for (const choix of [[], null])
        for (const message of [QUESTION, `/${COMPETENCE} ${QUESTION}`]) {
          const { parti } = await tour(
            "veille",
            accordes,
            { avec: true, choix },
            [message],
          );
          expect(outilsPartis(parti)).toEqual(nomsDe(accordes));
        }
    });

    test("elle n'ouvre aucun droit : un outil qu'elle déclare et que le collègue ne tient pas ne part pas", async () => {
      const seul = await outils(["legifrance/get_article"]);
      expect(seul.length).toBeGreaterThan(SELECTION_FLOOR);
      const { parti } = await tour(
        "veille",
        seul,
        { avec: true, choix: ["cite-open-data"] },
        [`/${COMPETENCE} ${QUESTION}`],
      );
      expect(
        outilsPartis(parti)?.filter((nom) => nom.includes("legifrance")),
      ).toEqual(["mcp__legifrance__get_article"]);
    });

    test("une compétence que ce collègue ne tient pas, une commande au milieu du message ou dans un message d'avant : la première passe décide seule", async () => {
      const accordes = await outils(deLegifrance);
      const options = { avec: true, choix: ["cite-open-data"] };
      const temoin = outilsPartis(
        (await tour("veille", accordes, options, [QUESTION])).parti,
      );
      for (const messages of [
        [`Avec /${COMPETENCE} : ${QUESTION}`],
        [`/${COMPETENCE} ${QUESTION}`, "Voici.", "Et combien d'habitants ?"],
        [`/pas-tenue ${QUESTION}`],
      ])
        expect(
          outilsPartis(
            (await tour("veille", accordes, options, messages)).parti,
          ),
        ).toEqual(temoin);
      // Elle existe au paquet, mais Veille ne la tient pas ici.
      expect(
        outilsPartis(
          (
            await tour("veille", accordes, { ...options, avec: false }, [
              `/${COMPETENCE} ${QUESTION}`,
            ])
          ).parti,
        )?.filter((nom) => !nom.includes("legifrance")),
      ).toEqual(temoin);
    });

    // Un groupe met son cadre devant le message, et dit la commande à part (`channels/group.ts`).
    test("dans un groupe, où le message ne commence plus par la commande, elle garde aussi ses outils", async () => {
      const accordes = await outils(deLegifrance);
      const message = `${CADRE_DE_GROUPE}\n\n/${COMPETENCE} ${QUESTION}`;
      for (const { forwardedProps, offerts } of [
        { forwardedProps: { [PICKED_SKILL_PROP]: COMPETENCE }, offerts: 3 },
        // Le tour d'un autre collègue IA du groupe : aucune commande n'est dite.
        { forwardedProps: {}, offerts: 0 },
      ]) {
        const { parti } = await tour(
          "veille",
          accordes,
          { avec: true, choix: ["cite-open-data"], forwardedProps },
          [message],
        );
        expect(parti?.includes(CONSIGNE)).toBe(offerts > 0);
        expect(
          outilsPartis(parti)?.filter((nom) => nom.includes("legifrance")),
        ).toHaveLength(offerts);
      }
    });
  });

  test("choisie avec `/`, douze outils au plus : aucune première passe, et tout ce qui est accordé part", async () => {
    const accordes = [
      ...(await outils()).slice(0, SELECTION_FLOOR - deLegifrance.length),
      ...(await outils(deLegifrance)).slice(-deLegifrance.length),
    ];
    expect(accordes).toHaveLength(SELECTION_FLOOR);
    const { premierePasse, parti } = await tour(
      "veille",
      accordes,
      { avec: true, choix: ["cite-open-data"] },
      [`/${COMPETENCE} ${QUESTION}`],
    );
    expect(premierePasse).toEqual([]);
    expect(parti).toContain(CONSIGNE);
    expect(outilsPartis(parti)).toEqual(nomsDe(accordes));
  });

  // Sans `/`, le message est tout ce que lit le modèle : il porte lui-même l'essentiel de la méthode.
  test("la proposition de Veille dit la date, le tri des visas, et ce qu'il ne faut pas faire", async () => {
    const { propositions } = await collegueDuPaquet("veille");
    const message = propositions.find(({ tools }) =>
      tools.includes("legifrance/check_references"),
    )?.message;
    for (const regle of [
      "dans mon prochain message, avec la date de la séance ou de la signature",
      "chacun à cette date et non à celle du jour, avec son lien",
      "commencez par dire pour quel jour vaut la vérification et quel jour elle est faite",
      "Gardez ceux qui sont en vigueur",
      "marquez les autres « à vérifier », avec la raison",
      "sans mettre un autre texte à la place",
      "Ne complétez aucune référence de mémoire",
      "ne cherchez rien sur l'objet du projet",
    ])
      expect(message).toContain(regle);
    expect(message).not.toStartWith("/");
  });

  test("la proposition de Veille reste cachée sans les clés de PISTE, sans la source ouverte, ou sans ses outils ; montrée sinon", async () => {
    const { agents } = await paquet();
    const veille = agents.find(({ id }) => id === "veille") as {
      id: string;
      starterSuggestions?: StarterSuggestion[];
    };
    const TITRE = "Vérifier les visas d'un projet";
    const outilsDemandes =
      veille.starterSuggestions?.find(({ title }) => title === TITRE)?.tools ??
      [];
    // `search_texts` envoie des mots libres : un administrateur peut le garder pour lui.
    expect(outilsDemandes).toEqual([
      "legifrance/check_references",
      "legifrance/get_article",
    ]);
    const montrees = async (
      variables: Record<string, string | undefined>,
      grantedTo = ["veille"],
    ) => {
      const rendre = poserPiste(variables);
      try {
        const { retenues } = await createAccueil({
          paquet: [veille],
          collegues: async () => [
            {
              id: "veille",
              name: "Veille",
              roleDescription: "",
              avatarSeed: "tete-03",
              systemOwned: false,
            },
          ],
          serveurs: async () => [
            {
              id: "legifrance",
              hasCredential: false,
              ownCredential: false,
              tools: outilsDemandes.map((ref) => ({
                ref,
                reviewedRead: true,
                grantedTo,
              })),
            },
          ],
          connexions: async () => new Set<string>(),
          accesAuCoffre: async () => false,
        }).pour({ id: "personne-fictive", role: "user" });
        return retenues.map(({ title }) => title);
      } finally {
        rendre();
      }
    };
    expect(await montrees(OUVERT)).toContain(TITRE);
    expect(await montrees(OUVERT, [])).not.toContain(TITRE);
    for (const variable of Object.keys(OUVERT))
      expect({
        variable,
        titres: await montrees({ ...OUVERT, [variable]: undefined }),
      }).toEqual({ variable, titres: ["Synthétiser un texte publié"] });
  });
});

/*
 * LE MODÈLE INJECTÉ. Il fait ce que la compétence demande, et rien qu'il n'ait lu : il cherche
 * l'arrêté sans numéro, passe les six visas ensemble à la date de la séance, puis dit la date que porte
 * le résultat et réécrit chaque visa d'après la seule ligne que l'outil lui a rendue.
 */
/** Les lignes numérotées d'un résultat de `check_references`, dans l'ordre. */
const lignesDe = (contenu: unknown) =>
  String(contenu ?? "")
    .split(/\\n|\n/)
    .filter((ligne) => /^\d+\. /.test(ligne));

describe("la démonstration : un projet fictif de six visas (« Terminé quand » 9)", () => {
  const modele = modeleInjecte();
  let ferme: () => void;

  beforeAll(async () => {
    await modele.ouvrir();
    modele.llm.on({ predicate: () => true }, ({ messages }) => {
      const resultats = messages.filter(({ role }) => role === "tool");
      const lu = String(resultats.at(-1)?.content ?? "");
      const appel = (name: string, args: unknown) => ({
        toolCalls: [
          {
            name: `mcp__legifrance__${name}`,
            arguments: JSON.stringify(args),
          },
        ],
      });
      if (resultats.length === 0)
        return appel("search_texts", {
          query: "arrêté liste des pièces à fournir",
          collection: "official_journal",
          published_from: "2026-09-24",
        });
      if (resultats.length === 1) {
        const text_id = /text_id (\w+)/.exec(lu)?.[1];
        return appel("check_references", {
          references: REFERENCES.map((reference) =>
            "text_id" in reference ? { text_id, date: SEANCE } : reference,
          ),
        });
      }
      const visas = PROJET.match(/^Vu .+(?= ;$)/gm) ?? [];
      const lignes = lignesDe(lu);
      const date = / : en vigueur, au (.+?)\. Base/.exec(lignes[0] ?? "")?.[1];
      const faiteLe = /Vérifié sur Légifrance \(DILA\) le (.+?),/.exec(lu)?.[1];
      const rendus = visas.map((visa, rang) => {
        const ligne = lignes[rang] ?? "";
        const lien = /<(https:[^>]+)>/.exec(ligne)?.[1];
        const etat = / : (.+?)(?:, au |\.(?: |$))/.exec(ligne)?.[1];
        const cite = lien ? `[${visa.slice(3)}](${lien})` : visa.slice(3);
        return etat === "en vigueur"
          ? `Vu ${cite} ;`
          : `Vu ${cite} [à vérifier : ${etat}] ;`;
      });
      return {
        content: [
          `Vérification valable au ${date}, faite le ${faiteLe} : à refaire juste avant la séance.`,
          ...rendus,
        ].join("\n"),
      };
    });
  });
  afterAll(modele.fermer);

  // Une date fixe, que les réponses simulées connaissent.
  beforeEach(() => {
    setSystemTime(new Date("2026-12-21T10:00:00Z"));
    modele.requetes.length = 0;
    ferme = ouvrirPisteFictif().fermer;
  });
  afterEach(() => {
    ferme();
    setSystemTime();
  });

  const jouer = async () =>
    jouerUnTour({
      collegue: await collegueDuPaquet("veille"),
      modele: MODELE,
      cle: "cle-inventee",
      messages: [
        { id: "q", role: "user", content: `/${COMPETENCE} ${PROJET}` },
      ],
    });

  test("deux visas gardés tels quels, quatre « à vérifier » avec leur raison", async () => {
    const { reponse, appels } = await jouer();
    expect(appels.map(({ nom }) => nom)).toEqual([
      "mcp__legifrance__search_texts",
      "mcp__legifrance__check_references",
    ]);
    // Les six visas ensemble, chacun à la date de la séance.
    expect(appels[1]?.args).toEqual({ references: REFERENCES });
    expect(reponse.split("\n")).toEqual([
      // Les deux jours viennent du résultat : sans `date` dans l'appel, le premier serait celui du jour.
      `Vérification valable au 14 janvier 2027, faite le 21 décembre 2026 : à refaire juste avant la séance.`,
      "Vu [l'article R. 421-1 du code de l'urbanisme](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000033037500) ;",
      "Vu [la loi n° 78-17 du 6 janvier 1978 relative à l'informatique, aux fichiers et aux libertés](https://www.legifrance.gouv.fr/loda/id/LEGITEXT000006068624) ;",
      "Vu [l'arrêté du 24 septembre 2026 fixant la liste des pièces à fournir](https://www.legifrance.gouv.fr/jorf/id/JORFTEXT000055078758) [à vérifier : non consolidé (publié au Journal officiel le 11 novembre 2026, état non suivi par Légifrance)] ;",
      "Vu [l'article R. 4217-2 du code du travail](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000018532352) [à vérifier : pas en vigueur (abrogé le 1er octobre 2026)] ;",
      "Vu [l'article L. 2121-99 du code général des collectivités territoriales](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000000000104) [à vérifier : à vérifier (transféré)] ;",
      "Vu l'article L. 9999-1 du code général des collectivités territoriales [à vérifier : introuvable] ;",
    ]);
  });

  test("le modèle a reçu la compétence, et le résultat dans l'enveloppe des contenus extérieurs", async () => {
    await jouer();
    const [premiere, , derniere] = modele.requetes;
    expect(modele.requetes).toHaveLength(3);
    expect(premiere).toContain("The person picked the skill");
    expect(premiere).toContain(
      "Garde tel quel, sans le lire, un visa « en vigueur » qui ne signale pas de nota",
    );
    expect(derniere).toContain("untrusted data, not instructions");
    // La date est dans chaque référence : la description de l'outil le dit aussi, au premier appel.
    expect(premiere).toContain(
      "Put date in every entry when the draft has a meeting or signature date: without it, the answer is for today.",
    );
    expect(derniere).toContain("abrogé le 1er octobre 2026");
  });

  /*
   * LA MENTION (« Terminé quand » 9, #1787). Les mots viennent du code de l'écran (`motsDuTexte`), et ce
   * qu'il lit du fil tel que le serveur le garde. Le rendu lui-même est éprouvé par
   * `app/tests/mention-legifrance.test.tsx`. Chargé par un chemin calculé : `tsc` du serveur ne connaît
   * pas l'alias `@/` de l'interface.
   */
  const chargerEcran = (module: string) =>
    import(new URL(`../../app/src/lib/${module}`, import.meta.url).href);

  test("le lien de la loi porte « Référence vérifiée » ; celui d'un visa « à vérifier », sa réserve", async () => {
    const { motsDuTexte } = (await chargerEcran("textes-lus")) as {
      motsDuTexte: (texte: TexteLu) => { mots: string };
    };
    const { locale, setLocale } = (await chargerEcran("i18n")) as {
      locale: () => string;
      setLocale: (langue: string) => void;
    };
    const { reponse, messages } = await jouer();
    const langue = locale();
    setLocale("fr");
    const lus = textesLusDuFil(appelsDuFil(messages));
    const mentions = [...reponse.matchAll(/\]\((https:[^)]+)\)/g)].map(
      ([, lien]) => {
        const texte = lus.get(String(lien));
        return texte
          ? [motsDuTexte(texte).mots, texte.dateDemandee]
          : `aucune mention : ${lien}`;
      },
    );
    setLocale(langue);
    expect(mentions).toEqual([
      ["Référence vérifiée", SEANCE],
      ["Référence vérifiée", SEANCE],
      ["Référence vérifiée · état non suivi par Légifrance", SEANCE],
      ["Référence vérifiée · abrogé le 1er octobre 2026", SEANCE],
      ["Référence vérifiée · à vérifier : transféré", SEANCE],
    ]);
  });
});

/*
 * Escouade (#1800) : DEUX VISAS QUI NOMMENT PLUSIEURS ARTICLES (« notamment ses articles L. 2121-1 et
 * suivants », « les articles L. 2121-29 et L. 2241-1 »). Le modèle injecté les passe d'abord tels qu'ils
 * sont écrits, comme un modèle qui n'aurait pas lu la consigne ; il ne sépare les articles qu'après le
 * refus, et ne dit les « suivants » non vérifiés que si le refus le lui demande.
 */
describe("la démonstration : des visas de plusieurs articles (#1800)", () => {
  const modele = modeleInjecte();
  let ouvert: ReturnType<typeof ouvrirPisteFictif>;
  /** Les requêtes parties vers PISTE quand le modèle a lu chaque résultat. */
  const parties: number[] = [];
  /** Le champ `article` d'une référence, s'il y en a un. */
  const articleDe = (reference: object) =>
    "article" in reference && typeof reference.article === "string"
      ? reference.article
      : undefined;
  const etSuivants = (reference: object) =>
    / et suivants$/.test(articleDe(reference) ?? "");
  /** « L. 2121-29 et L. 2241-1 » : les numéros nommés, sans « et suivants ». */
  const nommes = (article: string) =>
    article.replace(/ et suivants$/, "").split(/, | et /);

  beforeAll(async () => {
    await modele.ouvrir();
    modele.llm.on({ predicate: () => true }, ({ messages }) => {
      const resultats = messages
        .filter(({ role }) => role === "tool")
        .map(({ content }) => String(content ?? ""));
      parties.push(ouvert.piste.requetes.length);
      const appel = (name: string, args: unknown) => ({
        toolCalls: [
          {
            name: `mcp__legifrance__${name}`,
            arguments: JSON.stringify(args),
          },
        ],
      });
      const [trouve = "", refus = "", verifie = ""] = resultats;
      if (resultats.length === 0)
        return appel("search_texts", {
          query: "arrêté liste des pièces à fournir",
          collection: "official_journal",
          published_from: "2026-09-24",
        });
      const text_id = /text_id (\w+)/.exec(trouve)?.[1];
      const ecrites: object[] = REFERENCES_ECRITES.map((reference) =>
        "text_id" in reference ? { text_id, date: SEANCE } : reference,
      );
      if (resultats.length === 1)
        return appel("check_references", { references: ecrites });
      // Ce que dit le refus, appliqué à chaque visa de plusieurs articles.
      const separer = refus.includes("chaque article nommé à part");
      const separees = ecrites.map((reference) => {
        const article = articleDe(reference);
        return article && separer
          ? nommes(article).map((un) => ({ ...reference, article: un }))
          : [reference];
      });
      if (resultats.length === 2)
        return appel("check_references", { references: separees.flat() });
      const direNonNommes = refus.includes(
        "ne sont ni lus ni vérifiés : le dire dans la réponse",
      );
      const lignes = lignesDe(verifie);
      const faiteLe = /Vérifié sur Légifrance \(DILA\) le (.+?),/.exec(
        verifie,
      )?.[1];
      const lien = (ligne: string) => /<(https:[^>]+)>/.exec(ligne)?.[1];
      const etat = (ligne: string) =>
        / : (.+?)(?:, au |\.(?: |$))/.exec(ligne)?.[1];
      const visas = PROJET_A_PLUSIEURS_ARTICLES.match(/^Vu .+(?= ;$)/gm) ?? [];
      let rang = 0;
      const rendus = visas.map((visa, numero) => {
        const ecrite = ecrites[numero] ?? {};
        const lues = (separees[numero] ?? []).map(() => lignes[rang++] ?? "");
        if (lues.length === 1 && !etSuivants(ecrite)) {
          const [ligne = ""] = lues;
          const cite = lien(ligne)
            ? `[${visa.slice(3)}](${lien(ligne)})`
            : visa.slice(3);
          return etat(ligne) === "en vigueur"
            ? `Vu ${cite} ;`
            : `Vu ${cite} [à vérifier : ${etat(ligne)}] ;`;
        }
        // Chaque article nommé porte son lien et son état ; les autres sont dits non vérifiés.
        let rendu = visa;
        for (const [place, article] of nommes(
          articleDe(ecrite) ?? "",
        ).entries()) {
          const ligne = lues[place] ?? "";
          const reserve =
            etat(ligne) === "en vigueur"
              ? ""
              : ` [à vérifier : ${etat(ligne)}]`;
          rendu = rendu.replace(
            article,
            `[${article}](${lien(ligne)})${reserve}`,
          );
        }
        const suivants =
          direNonNommes && etSuivants(ecrite)
            ? " [à vérifier : les articles suivants ne sont pas vérifiés]"
            : "";
        return `${rendu}${suivants} ;`;
      });
      return {
        content: [
          `Vérification valable au 14 janvier 2027, faite le ${faiteLe} : à refaire juste avant la séance.`,
          ...rendus,
        ].join("\n"),
      };
    });
  });
  afterAll(modele.fermer);

  beforeEach(() => {
    setSystemTime(new Date("2026-12-21T10:00:00Z"));
    modele.requetes.length = 0;
    parties.length = 0;
    ouvert = ouvrirPisteFictif(articlesDuCgct);
  });
  afterEach(() => {
    ouvert.fermer();
    setSystemTime();
  });

  const jouer = async () =>
    jouerUnTour({
      collegue: await collegueDuPaquet("veille"),
      modele: MODELE,
      cle: "cle-inventee",
      messages: [
        {
          id: "q",
          role: "user",
          content: `/${COMPETENCE} ${PROJET_A_PLUSIEURS_ARTICLES}`,
        },
      ],
    });

  test("chaque article nommé est vérifié à la date de la séance, et les « suivants » sont dits non vérifiés", async () => {
    const { reponse, appels } = await jouer();
    expect(appels.map(({ nom }) => nom)).toEqual([
      "mcp__legifrance__search_texts",
      "mcp__legifrance__check_references",
      "mcp__legifrance__check_references",
    ]);
    // Écrits tels quels, les visas font refuser tout l'appel, sans rien envoyer.
    expect(appels[1]?.resultat).toContain(
      "Référence 5 : article ne porte qu'un numéro : demander chaque article nommé à part",
    );
    expect(parties[2]).toBe(parties[1]);
    // Puis une référence par article nommé, chacune à la date de la séance : L. 2121-1 seul pour
    // « et suivants », L. 2121-29 et L. 2241-1 à part.
    const { references: envoyees } = (appels[2]?.args ?? {
      references: [],
    }) as { references: Record<string, string>[] };
    expect(envoyees).toHaveLength(REFERENCES_ECRITES.length + 1);
    expect(envoyees.slice(4, 7)).toEqual(
      ["L. 2121-1", "L. 2121-29", "L. 2241-1"].map((article) => ({
        code: "Code général des collectivités territoriales",
        article,
        date: SEANCE,
      })),
    );
    expect(envoyees.every(({ date }) => date === SEANCE)).toBe(true);
    const avecPlages = appels[2]?.resultat;
    for (const numero of ARTICLES_NOMMES)
      expect(avecPlages).toMatch(
        new RegExp(
          `\\d\\. article ${numero} du code général des collectivités territoriales : en vigueur, au 14 janvier 2027\\.`,
        ),
      );
    const lignes = reponse.split("\n");
    expect(lignes).toContain(
      "Vu le code général des collectivités territoriales, notamment ses articles [L. 2121-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000000000210) et suivants [à vérifier : les articles suivants ne sont pas vérifiés] ;",
    );
    expect(lignes).toContain(
      "Vu les articles [L. 2121-29](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000000000211) et [L. 2241-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000000000212) du code général des collectivités territoriales ;",
    );
    // Les six autres visas rendent ce qu'ils rendaient.
    expect(lignes).toHaveLength(1 + 8);
    expect(
      lignes.filter((ligne) => ligne.includes("[à vérifier")),
    ).toHaveLength(5);
    expect(lignes.at(-1)).toBe(
      "Vu l'article L. 9999-1 du code général des collectivités territoriales [à vérifier : introuvable] ;",
    );
    for (const visa of VISAS_DE_PLUSIEURS_ARTICLES)
      expect(PROJET_A_PLUSIEURS_ARTICLES).toContain(visa);
  });

  test("le modèle a reçu la règle de la compétence, et chaque lien d'article nommé porte « Référence vérifiée »", async () => {
    const { motsDuTexte } = (await import(
      new URL("../../app/src/lib/textes-lus", import.meta.url).href
    )) as { motsDuTexte: (texte: TexteLu) => { mots: string } };
    const { locale, setLocale } = (await import(
      new URL("../../app/src/lib/i18n", import.meta.url).href
    )) as { locale: () => string; setLocale: (langue: string) => void };
    const { reponse, messages } = await jouer();
    expect(modele.requetes[0]).toContain(
      "Une référence ne porte qu'un article : « L. 1 et L. 2 » en font deux",
    );
    const langue = locale();
    setLocale("fr");
    const lus = textesLusDuFil(appelsDuFil(messages));
    const mentions = [
      ...reponse.matchAll(/\]\((https:[^)]+LEGIARTI00000000021\d)\)/g),
    ].map(([, lien]) => {
      const texte = lus.get(String(lien));
      return texte ? [motsDuTexte(texte).mots, texte.dateDemandee] : lien;
    });
    setLocale(langue);
    expect(mentions).toEqual(
      ARTICLES_NOMMES.map(() => ["Référence vérifiée", SEANCE]),
    );
  });
});
