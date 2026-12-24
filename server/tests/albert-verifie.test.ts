// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import type { CredentialStatus } from "../src/credentials";
import {
  listingOutcome,
  type ModelCheckOutcome,
  reportModelAvailability,
} from "../src/model-availability-check";
import { createModelCatalogue } from "../src/model-catalogue";
import {
  createSetupSources,
  modelKeyOf,
  type SetupFacts,
  setupRows,
} from "../src/setup/checklist";

/**
 * Escouade (#192) : la ligne du modèle de Paramètres > Configuration vérifie Albert.
 *
 * Derrière un point d'accès compatible OpenAI, le verdict vient de la liste des modèles que lit déjà
 * le catalogue, `GET <OPENAI_BASE_URL>/models`, avec la même clé : 2xx qui liste le modèle, Prêt ; 401
 * ou 403, clé refusée ; 2xx sans le modèle, modèle refusé ; rien, Non vérifié. Aucune requête ne part
 * ailleurs. Les textes de l'administrateur nomment l'hôte, jamais « OpenAI ».
 */

const ALBERT = "https://albert.api.etalab.gouv.fr/v1";
const HOST = "albert.api.etalab.gouv.fr";
const MODEL = "albert-large";
const PRODUCT = "Escouade";

type Seen = { url: string; authorization: string | null; redirect?: string };

/** Un Albert simulé : chaque requête est notée, la réponse dépend de la clé. */
function fakeAlbert(
  answer: (key: string | null) => Response | Promise<Response>,
) {
  const seen: Seen[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    seen.push({
      url: String(input),
      authorization,
      ...(init?.redirect ? { redirect: init.redirect } : {}),
    });
    return answer(authorization?.replace(/^Bearer /, "") ?? null);
  }) as typeof fetch;
  return { seen, fetcher };
}

const listing = (ids: string[]) =>
  Response.json({ object: "list", data: ids.map((id) => ({ id })) });

const credential = (id: string) =>
  ({
    id,
    kind: "model",
    provider: "openai",
    keyId: "openai-api-key",
    metadata: {},
    revokedAt: null,
  }) satisfies CredentialStatus;

/**
 * Le câblage de `server/src/index.ts` : le vrai catalogue, la vraie vérification et les vraies
 * sources de la liste, devant un Albert simulé. La clé est celle du coffre (`credentials`).
 */
function deployment(input: {
  answer: (key: string | null) => Response | Promise<Response>;
  key: { current: string };
  credentials: { current: CredentialStatus[] };
}) {
  const environment = { OPENAI_BASE_URL: ALBERT };
  const albert = fakeAlbert(input.answer);
  const apiKey = async () => input.key.current;
  const logs: string[] = [];
  const catalogue = createModelCatalogue({
    model: { provider: "openai", defaultModel: MODEL },
    apiKey,
    environment,
    fetch: albert.fetcher,
    capabilitiesUrl: null,
    log: (line) => logs.push(line),
  });
  const check = (reuse?: boolean) =>
    reportModelAvailability({
      provider: "openai",
      model: MODEL,
      apiKey,
      environment,
      fetch: albert.fetcher,
      log: (line) => logs.push(line),
      listing: () => catalogue.listingAnswer({ reuse: reuse === true }),
    });
  const credentials = { list: async () => input.credentials.current };
  const keyFacts = {
    plan: false,
    provider: "openai" as const,
    keyId: "openai-api-key",
    credentials,
    environment,
  };
  const stop = catalogue.start();
  const modelCheckAtBoot = (async () => {
    const { stamp } = await modelKeyOf(keyFacts);
    return { outcome: await check(true), stamp };
  })();
  const sources = createSetupSources({
    productName: PRODUCT,
    config: { singleUser: false, edition: "team" },
    environment,
    model: {
      provider: "openai",
      keyId: "openai-api-key",
      defaultModel: MODEL,
      plan: false,
      check: () => check(),
    },
    credentials,
    modelCheckAtBoot,
    computer: false,
    apps: { configured: false, provider: "composio" },
    chat: false,
  });
  const modelRow = async (audience: "admin" | "member" = "admin") => {
    const facts = await sources.facts();
    const row = setupRows(facts, { productName: PRODUCT, audience }).find(
      (candidate) => candidate.id === "model",
    );
    if (!row) throw new Error("no model row");
    return { row, facts };
  };
  return { albert, sources, modelRow, stop, logs, catalogue };
}

describe("ce que la liste d'Albert dit du modèle et de la clé", () => {
  const outcome = (
    answer: { status: number | null; ids: string[] } | undefined,
  ) => listingOutcome({ endpoint: HOST, model: MODEL, answer });
  const type = (result: ModelCheckOutcome) =>
    result.kind === "warning" ? result.line.type : result.kind;

  test("une liste qui contient le modèle : disponible", () => {
    expect(type(outcome({ status: 200, ids: ["albert-small", MODEL] }))).toBe(
      "available",
    );
  });

  test("401 ou 403 : clé refusée ; 2xx sans le modèle : modèle refusé", () => {
    expect(type(outcome({ status: 401, ids: [] }))).toBe(
      "model-credential-rejected",
    );
    expect(type(outcome({ status: 403, ids: [] }))).toBe(
      "model-credential-rejected",
    );
    expect(type(outcome({ status: 200, ids: ["albert-small"] }))).toBe(
      "model-unavailable",
    );
  });

  test("pas de réponse, ou un autre statut : rien n'est dit", () => {
    expect(type(outcome(undefined))).toBe("model-check-unreadable");
    expect(type(outcome({ status: null, ids: [] }))).toBe(
      "model-check-unreadable",
    );
    expect(type(outcome({ status: 500, ids: [] }))).toBe(
      "model-check-unreadable",
    );
    expect(type(outcome({ status: 404, ids: [] }))).toBe(
      "model-check-unreadable",
    );
  });

  test("le journal nomme l'hôte, jamais OpenAI", () => {
    const refused = outcome({ status: 401, ids: [] });
    if (refused.kind !== "warning") throw new Error("expected a warning");
    expect(refused.line.endpoint).toBe(HOST);
    expect(refused.line.fix).toContain(HOST);
    expect(refused.line.fix).not.toMatch(/openai\b(?!_)/i);
  });
});

describe("Paramètres > Configuration, derrière Albert", () => {
  test("Albert liste le modèle : la ligne est Prête, et la seule requête va à <OPENAI_BASE_URL>/models", async () => {
    const { albert, modelRow, stop } = deployment({
      answer: () => listing(["albert-small", MODEL]),
      key: { current: "jeton-albert" },
      credentials: { current: [credential("cle-1")] },
    });
    const { row } = await modelRow();
    expect(row.status).toBe("ready");
    expect(row.detailCode).toBe("setup.model.ready");
    // Un membre lit la même phrase, sans l'hôte ni le modèle dans ses valeurs (#2108).
    const member = await modelRow("member");
    expect(member.row.detailCode).toBe("setup.model.ready");
    expect(member.row.detailParams).toEqual({ product: PRODUCT });
    // Le démarrage reprend la lecture que `start()` a lancée : une seule requête.
    expect(albert.seen).toEqual([
      {
        url: `${ALBERT}/models`,
        authorization: "Bearer jeton-albert",
        redirect: "error",
      },
    ]);
    for (const request of albert.seen) {
      expect(new URL(request.url).host).toBe(HOST);
      expect(request.url).not.toContain("api.openai.com");
    }
    stop();
  });

  test.each([401, 403])(
    "un %d refuse la clé, et l'administrateur lit l'hôte, jamais OpenAI",
    async (status) => {
      const { modelRow, stop, albert } = deployment({
        answer: () => new Response("refusé", { status }),
        key: { current: "jeton-faux" },
        credentials: { current: [credential("cle-1")] },
      });
      const { row, facts } = await modelRow();
      expect(facts.model.verdict).toBe("refused_key");
      expect(facts.model.endpoint).toBe(HOST);
      expect(row.status).toBe("needs_setup");
      expect(row.detail).toBe(
        `${HOST} refused the model key, so ${PRODUCT} can't answer.`,
      );
      expect(row.detail).not.toContain("OpenAI");
      expect(row.detailCode).toBe("setup.model.refused_key");
      expect(row.detailParams).toMatchObject({ endpoint: HOST, host: HOST });
      // La correction d'aujourd'hui : Identifiants, ou la variable.
      expect(row.fix).toMatchObject({
        kind: "env",
        names: ["OPENAI_API_KEY"],
        page: { path: "/admin/credentials" },
      });
      // Ce que lit un membre ne change pas.
      const member = await modelRow("member");
      expect(member.row.detail).toBe("Your admin sets this up.");
      // Sa phrase a un code (#2108), sans l'hôte ni le modèle que lit l'administrateur.
      expect(member.row.detailCode).toBe("setup.member.missing");
      expect(member.row.detailParams).toEqual({});
      for (const request of albert.seen)
        expect(new URL(request.url).host).toBe(HOST);
      stop();
    },
  );

  test("une liste sans le modèle refuse le modèle", async () => {
    const { modelRow, stop } = deployment({
      answer: () => listing(["albert-small"]),
      key: { current: "jeton-albert" },
      credentials: { current: [credential("cle-1")] },
    });
    const { row, facts } = await modelRow();
    expect(facts.model.verdict).toBe("refused_model");
    expect(row.status).toBe("needs_setup");
    expect(row.detail).toBe(
      `${HOST} doesn't offer ${MODEL} to the model key, so ${PRODUCT} can't answer.`,
    );
    expect(row.detailCode).toBe("setup.model.refused_model");
    stop();
  });

  test("pas de réponse : Non vérifié, redemandé par la lecture suivante", async () => {
    let up = false;
    const { modelRow, stop, albert } = deployment({
      answer: () => {
        if (!up) throw new TypeError("fetch failed");
        return listing([MODEL]);
      },
      key: { current: "jeton-albert" },
      credentials: { current: [credential("cle-1")] },
    });
    const first = await modelRow();
    expect(first.facts.model.verdict).toBe("not_checked");
    expect(first.row.status).toBe("not_checked");
    expect(first.row.detail).toBe(
      `The key is set but hasn't been checked. Check again to ask ${HOST}.`,
    );
    expect(first.row.detail).not.toContain("OpenAI");
    up = true;
    // La lecture a relancé une vérification en arrière-plan (`unanswered`) : la suivante l'a.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await modelRow();
    expect(second.row.status).toBe("ready");
    for (const request of albert.seen)
      expect(request.url).toBe(`${ALBERT}/models`);
    stop();
  });

  test("après une clé corrigée, « Vérifier à nouveau » fait passer la ligne à Prêt", async () => {
    const key = { current: "jeton-faux" };
    const credentials = { current: [credential("cle-1")] };
    const { modelRow, sources, stop, albert } = deployment({
      answer: (sent) =>
        sent === "jeton-bon"
          ? listing([MODEL])
          : new Response("", { status: 401 }),
      key,
      credentials,
    });
    expect((await modelRow()).row.status).toBe("needs_setup");
    // L'administrateur remplace la clé dans Identifiants : une nouvelle ligne du coffre.
    key.current = "jeton-bon";
    credentials.current = [credential("cle-2")];
    await sources.recheck();
    const { row } = await modelRow();
    expect(row.status).toBe("ready");
    expect(albert.seen.map((request) => request.authorization)).toContain(
      "Bearer jeton-bon",
    );
    for (const request of albert.seen)
      expect(request.url).toBe(`${ALBERT}/models`);
    stop();
  });

  test("une réponse sur une autre clé ne compte pas", async () => {
    const credentials = { current: [credential("cle-1")] };
    const { modelRow, stop } = deployment({
      answer: () => listing([MODEL]),
      key: { current: "jeton-albert" },
      credentials,
    });
    expect((await modelRow()).row.status).toBe("ready");
    // Une clé ajoutée depuis la dernière lecture : rien n'a encore été demandé pour elle.
    credentials.current = [credential("cle-3")];
    expect((await modelRow()).facts.model.verdict).toBe("not_checked");
    stop();
  });
});

describe("une lecture de la liste à la fois", () => {
  test("des vérifications simultanées partagent une lecture, et chacune vient après la demande", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const albert = fakeAlbert(async () => {
      await gate;
      return listing([MODEL]);
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: MODEL },
      apiKey: async () => "jeton-albert",
      environment: { OPENAI_BASE_URL: ALBERT },
      fetch: albert.fetcher,
      capabilitiesUrl: null,
      log: () => {},
    });
    const first = catalogue.listingAnswer();
    const second = catalogue.listingAnswer();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a?.status).toBe(200);
    expect(b?.status).toBe(200);
    // Les deux demandes ont trouvé la même lecture en cours, puis une seconde pour celle venue après.
    expect(albert.seen.length).toBeLessThanOrEqual(2);
    // Une demande plus tard relit la liste.
    const before = albert.seen.length;
    await new Promise((resolve) => setTimeout(resolve, 2));
    await catalogue.listingAnswer();
    expect(albert.seen.length).toBe(before + 1);
  });
});

describe("les textes de l'administrateur nomment le point d'accès", () => {
  const facts = (model: Partial<SetupFacts["model"]>): SetupFacts => ({
    model: {
      provider: "openai",
      source: "environment",
      verdict: "not_checked",
      model: MODEL,
      endpoint: HOST,
      ...model,
    },
    computer: false,
    apps: { configured: false, provider: "composio" },
    chat: false,
  });
  const detail = (model: Partial<SetupFacts["model"]>) =>
    setupRows(facts(model), { productName: PRODUCT, audience: "admin" }).find(
      (row) => row.id === "model",
    )?.detail ?? "";

  test("derrière un point d'accès compatible, aucune phrase ne dit OpenAI", () => {
    for (const verdict of [
      "refused_key",
      "refused_model",
      "not_checked",
      "cannot_check",
    ] as const) {
      expect(detail({ verdict })).toContain(HOST);
      expect(detail({ verdict })).not.toContain("OpenAI");
    }
  });

  test("l'API d'OpenAI écrite en clair garde son nom", () => {
    expect(detail({ verdict: "refused_key", endpoint: null })).toBe(
      `OpenAI refused the model key, so ${PRODUCT} can't answer.`,
    );
  });
});
