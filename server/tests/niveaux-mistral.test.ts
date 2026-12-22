// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import {
  MODELES_VERIFIES,
  niveauxProposes,
} from "@openbot/shared/modeles-verifies";
import { buildAgents, type RuntimeModel } from "../src/copilot";
import { createModelCatalogue } from "../src/model-catalogue";

/*
 * Escouade (#1837) : les niveaux de réflexion de la liste de Mistral (`reasoning_efforts`).
 *
 * `fixtures/model-listings/mistral-models.json` garde six entrées de la liste lue le 22 décembre 2026 à
 * l'adresse européenne (`GET /v1/models`), telles quelles : les trois modèles du registre, un alias
 * (`mistral-large-latest`) et un modèle (`zai-glm-5-3`) qui ont des niveaux mais que personne n'a
 * essayés, et un modèle sans niveau (`ministral-8b-2512`, `null`).
 */
type Liste = { object: string; data: Record<string, unknown>[] };
const LISTE = (await Bun.file(
  `${import.meta.dir}/fixtures/model-listings/mistral-models.json`,
).json()) as Liste;
/** La même sans le champ : ce que le catalogue en lisait avant #1837. */
const LISTE_D_AVANT: Liste = {
  ...LISTE,
  data: LISTE.data.map(({ reasoning_efforts: _, ...modele }) => modele),
};

const ADRESSE = "https://api.eu.mistral.ai/v1";
const DES_ESSAIS = MODELES_VERIFIES.flatMap((modele) => modele.ids);

function catalogue(liste: Liste, defaultModel = "zai-glm-5-4") {
  return createModelCatalogue({
    model: { provider: "openai", defaultModel },
    apiKey: async () => "cle-factice",
    environment: { OPENAI_BASE_URL: ADRESSE },
    fetch: (async (url: string | URL | Request) => {
      if (String(url) !== `${ADRESSE}/models`)
        throw new Error(`appel inattendu : ${String(url)}`);
      return Response.json(liste);
    }) as typeof fetch,
    capabilitiesUrl: null,
    log: () => undefined,
  });
}

const niveauxDe = async (liste: Liste) =>
  Object.fromEntries(
    (await catalogue(liste).read()).models.map((modele) => [
      modele.id,
      modele.efforts ?? [],
    ]),
  );

describe("#1837 : ce que le sélecteur propose de la liste de Mistral", () => {
  test("les niveaux essayés et utiles, et eux seuls", async () => {
    expect(await niveauxDe(LISTE)).toEqual({
      // Essayé (« low »), pas retenu.
      "zai-glm-5-4": [],
      "mistral-large-4-0": [],
      "mistral-small-2603": ["high"],
      // La liste leur donne des niveaux, mais personne ne les a essayés sous ce nom.
      "mistral-large-latest": [],
      "zai-glm-5-3": [],
      // `reasoning_efforts: null`.
      "ministral-8b-2512": [],
    });
  });

  test("un niveau du registre que Mistral ne donne plus n'est plus proposé", async () => {
    const retire: Liste = {
      ...LISTE,
      data: LISTE.data.map((modele) => ({
        ...modele,
        reasoning_efforts: ["medium"],
      })),
    };
    for (const niveaux of Object.values(await niveauxDe(retire)))
      expect(niveaux).toEqual([]);
  });

  test("chaque niveau du registre est dans la liste réelle, sous le même identifiant", () => {
    for (const id of DES_ESSAIS) {
      const donnes = LISTE.data.find((modele) => modele.id === id)
        ?.reasoning_efforts as string[];
      for (const niveau of niveauxProposes(id))
        expect([id, niveau, donnes.includes(niveau)]).toEqual([
          id,
          niveau,
          true,
        ]);
    }
  });

  test("aucun niveau par défaut n'est inventé : la liste n'en dit pas", async () => {
    for (const modele of (await catalogue(LISTE).read()).models)
      expect([modele.id, modele.defaultEffort]).toEqual([modele.id, undefined]);
  });
});

test("#1837 : le même champ chez un autre fabricant ne retire rien de ce que le catalogue public en dit", async () => {
  // Une passerelle qui sert un modèle hors du registre, avec un champ du même nom : il reste non lu.
  const publics = await Bun.file(
    `${import.meta.dir}/fixtures/model-listings/models-dev-api.json`,
  ).json();
  const lire = async (extra: Record<string, unknown>) => {
    const lu = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => "cle-factice",
      environment: { OPENAI_BASE_URL: "https://passerelle.example/v1" },
      fetch: (async (url: string | URL | Request) =>
        Response.json(
          String(url).endsWith("/models")
            ? { data: [{ id: "gpt-5.5", object: "model", ...extra }] }
            : publics,
        )) as typeof fetch,
      log: () => undefined,
    });
    return {
      niveaux: (await lu.read()).models[0]?.efforts,
      routine: await lu.choose(null, "high"),
    };
  };
  const sans = await lire({});
  expect(sans.niveaux?.length ?? 0).toBeGreaterThan(1);
  expect(await lire({ reasoning_efforts: ["low"] })).toEqual(sans);
});

/*
 * Ce qui part vraiment, à l'octet près, par un collègue IA intégré. Le fournisseur factice garde le
 * corps brut de chaque demande.
 */
const envoyes: string[] = [];
let fournisseur: ReturnType<typeof Bun.serve> | undefined;
let adresseDAvant: string | undefined;
let apiDAvant: string | undefined;

beforeAll(async () => {
  adresseDAvant = process.env.OPENAI_BASE_URL;
  apiDAvant = process.env.COPILOTKIT_OPENAI_API;
  const flux = await Bun.file(
    `${import.meta.dir}/fixtures/mistral-wire/small-texte.sse`,
  ).text();
  fournisseur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      envoyes.push(await request.text());
      return new Response(flux, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${fournisseur.port}/v1`;
  process.env.COPILOTKIT_OPENAI_API = "chat";
});

afterAll(() => {
  for (const [nom, valeur] of [
    ["OPENAI_BASE_URL", adresseDAvant],
    ["COPILOTKIT_OPENAI_API", apiDAvant],
  ] as const) {
    if (valeur === undefined) delete process.env[nom];
    else process.env[nom] = valeur;
  }
  fournisseur?.stop(true);
});

beforeEach(() => {
  envoyes.length = 0;
});

type Choix = { model?: string | null; effort?: string | null } | null;

/** Le corps qu'envoie un tour, pour un choix enregistré ; `sansPersonne` : une routine. */
async function corps(
  liste: Liste,
  choix: Choix,
  { sansPersonne = false, defaut = "zai-glm-5-4" } = {},
): Promise<string> {
  const lu = catalogue(liste, defaut);
  const modele: RuntimeModel = { provider: "openai", defaultModel: defaut };
  const agents = await buildAgents(
    [
      {
        id: "assistant",
        name: "Assistant général",
        type: "built_in",
        systemPrompt: "Réponds brièvement.",
      },
    ],
    modele,
    "cle-factice",
    undefined,
    async () => [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    // Comme `modelChoices.forRun` : `high` demandé quand personne ne regarde.
    () => lu.choose(choix, sansPersonne ? "high" : undefined),
  );
  if (!agents.assistant) throw new Error("collègue IA absent");
  const demande: RunAgentInput = {
    threadId: `fil-${crypto.randomUUID()}`,
    runId: `tour-${crypto.randomUUID()}`,
    messages: [{ id: "u1", role: "user", content: "Quel jour sommes-nous ?" }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  };
  const avant = envoyes.length;
  const recus: string[] = [];
  await new Promise<void>((resolve, reject) => {
    agents.assistant
      ?.clone()
      .run(demande)
      .subscribe({
        next: (evenement: BaseEvent) => recus.push(evenement.type),
        error: reject,
        complete: resolve,
      });
  });
  expect(recus).toContain(EventType.RUN_FINISHED);
  expect(envoyes).toHaveLength(avant + 1);
  return envoyes[avant] ?? "";
}

describe("#1837 : sans choix de la personne, la demande ne change pas d'un octet", () => {
  test("le cas de la routine est bien éprouvé : un modèle du registre propose `high`", () => {
    // `high` est ce qu'une routine demande sans choix. Si plus aucun modèle du registre ne le propose, les
    // tests ci-dessous passent sans rien prouver : donnez-leur alors un modèle qui le propose.
    expect(DES_ESSAIS.some((id) => niveauxProposes(id).includes("high"))).toBe(
      true,
    );
  });

  for (const defaut of DES_ESSAIS)
    for (const sansPersonne of [false, true])
      test(`${defaut}, ${sansPersonne ? "une routine que personne ne regarde" : "une personne devant l'écran"}`, async () => {
        const avant = await corps(LISTE_D_AVANT, null, {
          defaut,
          sansPersonne,
        });
        const apres = await corps(LISTE, null, { defaut, sansPersonne });
        expect(apres).toBe(avant);
        expect(JSON.parse(apres).model).toBe(defaut);
        expect(apres).not.toContain("reasoning_effort");
      });

  test("un modèle choisi sans niveau non plus, y compris pour une routine", async () => {
    for (const sansPersonne of [false, true]) {
      const choix = { model: "mistral-small-2603", effort: null };
      const apres = await corps(LISTE, choix, { sansPersonne });
      expect(apres).toBe(await corps(LISTE_D_AVANT, choix, { sansPersonne }));
      expect(JSON.parse(apres).model).toBe("mistral-small-2603");
      expect(apres).not.toContain("reasoning_effort");
    }
  });
});

test("#1837 : un fournisseur qui annonce ses niveaux autrement ne change pas : une routine y demande toujours high", async () => {
  // La forme `efforts` (forfait ChatGPT, passerelle) : la règle de l'amont pour une routine reste entière.
  const autre: Liste = {
    object: "list",
    data: [{ id: "mon-modele", object: "model", efforts: ["low", "high"] }],
  };
  const lu = catalogue(autre, "mon-modele");
  expect((await lu.read()).models[0]?.efforts).toEqual(["low", "high"]);
  expect((await lu.choose(null, "high")).effort).toBe("high");
  expect((await lu.choose(null)).effort).toBeUndefined();
});

test("#1837 : quand la liste donne aussi `efforts`, c'est ce champ qui compte, comme avant", async () => {
  const deux: Liste = {
    ...LISTE,
    data: LISTE.data.map((modele) => ({ ...modele, efforts: ["low"] })),
  };
  expect((await niveauxDe(deux))["mistral-small-2603"]).toEqual(["low"]);
});

describe("#1837 : le niveau choisi part, et lui seul s'ajoute", () => {
  test("chaque niveau proposé", async () => {
    let essayes = 0;
    for (const id of DES_ESSAIS)
      for (const niveau of niveauxProposes(id)) {
        essayes += 1;
        const sans = JSON.parse(await corps(LISTE, { model: id }));
        const avec = JSON.parse(
          await corps(LISTE, { model: id, effort: niveau }),
        );
        expect(avec).toEqual({ ...sans, reasoning_effort: niveau });
      }
    expect(essayes).toBeGreaterThan(0);
  });

  test("le niveau choisi vaut aussi pour une routine du même sujet", async () => {
    const envoye = JSON.parse(
      await corps(
        LISTE,
        { model: "mistral-small-2603", effort: "high" },
        { sansPersonne: true },
      ),
    );
    expect(envoye.reasoning_effort).toBe("high");
  });

  test("un niveau que le nouveau modèle ne prend pas ne part jamais", async () => {
    // Tout niveau de Mistral, pour chaque modèle qui ne le propose pas : la demande reste celle du modèle seul.
    for (const id of DES_ESSAIS)
      for (const niveau of ["none", "low", "medium", "high", "max"]) {
        if (niveauxProposes(id).includes(niveau)) continue;
        for (const sansPersonne of [false, true]) {
          const envoye = await corps(
            LISTE,
            { model: id, effort: niveau },
            { sansPersonne },
          );
          expect([id, niveau, envoye.includes("reasoning_effort")]).toEqual([
            id,
            niveau,
            false,
          ]);
        }
      }
  });

  test("un modèle retiré de la liste : le sujet repart sur le modèle par défaut, sans niveau qu'il ne prend pas", async () => {
    const envoye = JSON.parse(
      await corps(LISTE, { model: "modele-retire", effort: "high" }),
    );
    expect(envoye.model).toBe("zai-glm-5-4");
    expect(envoye).not.toHaveProperty("reasoning_effort");
  });
});
