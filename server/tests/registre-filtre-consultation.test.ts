// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#711) : la consultation entre collègues IA, origine que le filtre « Lancé par » du
 * registre propose, côté serveur.
 *
 * Le menu de l'écran (`app/src/components/audit/audit-filters.tsx`) envoie le code enregistré
 * `initiatorKind=consultation` ; une question au registre peut choisir la même origine. Ces tests
 * tiennent ce que le serveur en fait, sans base :
 * - `consultation` est l'une des sept origines que le registre enregistre ;
 * - la requête de l'écran le lit tel quel ;
 * - une question au registre peut le choisir : le modèle le reçoit dans sa liste fermée, la
 *   vérification le garde, la route le rend dans les filtres que l'écran pose en puce, et la
 *   relecture le dit en mots.
 *
 * Ce que le filtre trouve en base, et qu'il ne fait rien lire de plus à un administrateur, même sur
 * une instance à services : `registre-filtre-consultation.integration.test.ts`.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { LLMock } from "@copilotkit/aimock";
import { createApp } from "../src/app";
import {
  type AuditEventInput,
  auditInitiatorKinds,
  auditQueryFromUrl,
} from "../src/audit";
import {
  type AskAnswer,
  type AuditVocabulary,
  askPrompt,
  checkAskAnswer,
  describeFilters,
} from "../src/audit-ask";
import { loadConfig } from "../src/config";
import { createModelCompleter } from "../src/routing/model";
import deployment from "./fixtures/audit-ask-vocabulary.json";
import { testEnvironment } from "./support/environment";

const vocabulary = deployment.vocabulary as AuditVocabulary;
const asked = {
  now: new Date(deployment.asked.now),
  timeZone: deployment.asked.timeZone,
};
const NO_LABELS = { bots: {}, people: {}, apps: {}, rules: {} };

/** Une réponse du modèle où rien n'est posé que ce qu'un test nomme. */
function answer(overrides: Partial<AskAnswer>): AskAnswer {
  return {
    answerable: "yes",
    unanswered: "",
    eventTypes: [],
    bot: "",
    person: "",
    initiatorKinds: [],
    apps: [],
    tools: [],
    effect: "",
    intents: [],
    rule: "",
    from: "",
    to: "",
    ...overrides,
  };
}

describe("l'origine consultation, au registre (#711)", () => {
  test("le registre enregistre sept origines, dont la consultation à côté du relais", () => {
    const origines: string[] = [...auditInitiatorKinds].sort();
    expect(origines).toEqual(
      [
        "consultation",
        "deployment",
        "handoff",
        "memory",
        "person",
        "responsibility",
        "routine",
      ].sort(),
    );
  });

  test("la requête de l'écran est lue telle quelle, seule ou avec une autre origine", () => {
    const lue = (search: string) =>
      auditQueryFromUrl(new URL(`https://openbot.test/audit${search}`))
        .initiatorKind;
    expect(lue("?initiatorKind=consultation")).toBe("consultation");
    expect(lue("?initiatorKind=handoff,consultation")).toBe(
      "handoff,consultation",
    );
  });

  test("une question au registre peut choisir la consultation : la vérification la garde, la relecture la dit", () => {
    const { filters, problems } = checkAskAnswer(
      answer({ initiatorKinds: ["consultation"] }),
      vocabulary,
      asked,
    );
    expect(problems).toEqual([]);
    expect(filters).toEqual({ initiatorKind: ["consultation"] });

    // La relecture la dit en mots, et pas comme le relais.
    const [ligne] = describeFilters(filters, NO_LABELS, asked.timeZone);
    expect(ligne).toBe("Started by any of: a consulting Bot");
    const [relais] = describeFilters(
      { initiatorKind: ["handoff"] },
      NO_LABELS,
      asked.timeZone,
    );
    expect(relais).not.toBe(ligne);

    // Le modèle sait ce qu'elle désigne.
    expect(
      askPrompt("Qu'ont lu les spécialistes consultés ?", vocabulary, asked),
    ).toContain(
      '"consultation" is a consulting Bot asking a colleague, who only reads',
    );
  });
});

/*
 * Par la vraie route, le modèle servi par aimock. La réponse du modèle est écrite pour ce test, au
 * format des réponses enregistrées (`fixtures/audit-ask-recorded.json`) : aucune n'y choisit la
 * consultation.
 */
describe("POST /api/admin/audit-events/ask choisit la consultation (#711)", () => {
  const mock = new LLMock();
  const originalBaseUrl = process.env.OPENAI_BASE_URL;
  const ADMIN = {
    id: "admin-711",
    email: "admin@openbot.test",
    name: "Administrateur",
    image: null,
  };

  beforeAll(async () => {
    process.env.OPENAI_BASE_URL = await mock.start();
  });
  afterEach(() => {
    mock.clearFixtures();
    mock.clearRequests();
  });
  afterAll(async () => {
    await mock.stop();
    if (originalBaseUrl === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = originalBaseUrl;
  });

  function appli() {
    const audit: AuditEventInput[] = [];
    const args: never[] = Array.from({ length: 35 }) as never[];
    args[0] = loadConfig(testEnvironment()) as never;
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: ADMIN }) },
    } as never;
    args[2] = { rolesForUser: async () => ["admin"] } as never;
    args[12] = {
      insert: async (event: AuditEventInput) => {
        audit.push(event);
      },
    } as never;
    args[33] = {
      auditQuestions: {
        complete: createModelCompleter({
          model: { provider: "openai", defaultModel: "gpt-5.6-terra" },
          resolveApiKey: async () => "test-key",
        }),
        vocabulary: async () => vocabulary,
        now: () => asked.now,
      },
    } as never;
    // Par position, comme `audit-ask.test.ts` : un paramètre ajouté ne décale rien.
    const build = createApp as (
      ...positional: never[]
    ) => ReturnType<typeof createApp>;
    return { app: build(...args), audit };
  }

  test("les filtres rendus à l'écran portent le code enregistré, et le modèle avait la consultation à choisir", async () => {
    const lecture = "Rows started by a consulting Bot.";
    mock.on(
      { userMessage: /<question>/ },
      {
        content: JSON.stringify({
          notes: "Rows from a Bot consulted by another Bot.",
          ...answer({ initiatorKinds: ["consultation"] }),
        }),
      },
    );
    mock.on(
      { userMessage: /You read one set of filters/ },
      { content: JSON.stringify({ reading: lecture }) },
    );
    const { app } = appli();

    const response = await app.request(
      "http://localhost:3001/api/admin/audit-events/ask",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3001",
        },
        body: JSON.stringify({
          question: "Qu'ont lu les spécialistes consultés cette semaine ?",
          timeZone: asked.timeZone,
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      answerable: "yes",
      unanswered: null,
      filters: { initiatorKind: ["consultation"] },
      reading: lecture,
      labels: NO_LABELS,
    });

    // Le modèle choisit dans une liste fermée : la consultation y est.
    const [premier, second] = mock.getRequests();
    const schema = (
      premier?.body as {
        response_format?: {
          json_schema?: {
            schema?: {
              properties?: {
                initiatorKinds?: { items?: { enum?: string[] } };
              };
            };
          };
        };
      }
    )?.response_format?.json_schema?.schema;
    expect(schema?.properties?.initiatorKinds?.items?.enum).toContain(
      "consultation",
    );
    // La relecture reçoit les filtres en mots, jamais la question.
    const relu = String(
      (second?.body as { messages?: { content?: unknown }[] })?.messages?.at(-1)
        ?.content,
    );
    expect(relu).toContain("Started by any of: a consulting Bot");
    expect(relu).not.toContain("spécialistes consultés");
  });
});
