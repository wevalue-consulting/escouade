import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { runtimeModelForEnvironment } from "../src/copilot";
import {
  type ListingAnswer,
  listingOutcome,
  modelCheckOutcome,
  reportModelAvailability,
} from "../src/model-availability-check";
import { stripComments } from "./support/source-scan";

const KEY = "sk-proj-not-a-real-key-0123456789";

function fakeFetch(status: number) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return new Response("{}", { status });
  }) as typeof fetch;
  return { fetcher, calls };
}

describe("what the provider's answer means", () => {
  test("2xx is available", () => {
    expect(
      modelCheckOutcome({ provider: "openai", model: "gpt-x", status: 200 }),
    ).toEqual({ kind: "available" });
  });

  test("404 says the key cannot call the model, and how to fix it", () => {
    // The state a project key with a model allowlist reaches: every Bot turn fails with "does not
    // exist or you do not have access to it", and nothing said so before the first message.
    const outcome = modelCheckOutcome({
      provider: "openai",
      model: "gpt-5.6-terra",
      status: 404,
    });
    expect(outcome.kind).toBe("warning");
    if (outcome.kind !== "warning") return;
    expect(outcome.line.type).toBe("model-unavailable");
    expect(outcome.line.fix).toContain("gpt-5.6-terra");
    expect(outcome.line.fix).toContain("model.yaml");
  });

  test.each([401, 403])("%i says the key itself was refused", (status) => {
    const outcome = modelCheckOutcome({
      provider: "anthropic",
      model: "claude-x",
      status,
    });
    expect(outcome.kind === "warning" && outcome.line.type).toBe(
      "model-credential-rejected",
    );
    expect(outcome.kind === "warning" && outcome.line.fix).toContain(
      "ANTHROPIC_API_KEY",
    );
  });

  test("anything else is reported as unreadable, not as a missing model", () => {
    const outcome = modelCheckOutcome({
      provider: "openai",
      model: "gpt-x",
      status: 503,
    });
    expect(outcome.kind === "warning" && outcome.line.type).toBe(
      "model-check-unreadable",
    );
  });
});

/**
 * OpenAI en direct, écrit en toutes lettres. Escouade ne demande rien à api.openai.com tant que
 * `OPENAI_BASE_URL` ne le nomme pas.
 */
const OPENAI_DIRECT = { OPENAI_BASE_URL: "https://api.openai.com/v1" };

describe("asking at boot", () => {
  test("Escouade : sans OPENAI_BASE_URL, rien n'est demandé à OpenAI, même avec une clé", async () => {
    const { fetcher, calls } = fakeFetch(200);
    const outcome = await reportModelAvailability({
      provider: "openai",
      model: "gpt-x",
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      log: () => {},
    });
    expect(outcome).toEqual({ kind: "skipped" });
    expect(calls).toHaveLength(0);
  });

  test("asks OpenAI for the one model, with the key as a bearer token, and logs nothing when it is there", async () => {
    const { fetcher, calls } = fakeFetch(200);
    const lines: string[] = [];
    const outcome = await reportModelAvailability({
      provider: "openai",
      model: "gpt-5.6-terra",
      apiKey: async () => KEY,
      environment: { ...OPENAI_DIRECT },
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    expect(outcome).toEqual({ kind: "available" });
    expect(lines).toEqual([]);
    expect(calls[0]?.url).toBe(
      "https://api.openai.com/v1/models/gpt-5.6-terra",
    );
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  test("Escouade (#175) : sans ANTHROPIC_BASE_URL, rien n'est demandé à Anthropic, même avec une clé", async () => {
    const { fetcher, calls } = fakeFetch(200);
    const outcome = await reportModelAvailability({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      log: () => {},
    });
    expect(outcome).toEqual({ kind: "skipped" });
    expect(calls).toHaveLength(0);
  });

  test("asks Anthropic with its own headers, at the address written", async () => {
    const { fetcher, calls } = fakeFetch(200);
    await reportModelAvailability({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: async () => KEY,
      // As `normalizeModelBaseUrls` leaves it: with its version.
      environment: { ANTHROPIC_BASE_URL: "https://api.anthropic.com/v1" },
      fetch: fetcher,
      log: () => {},
    });
    expect(calls[0]?.url).toBe(
      "https://api.anthropic.com/v1/models/claude-sonnet-4-5",
    );
    expect(calls[0]?.headers["x-api-key"]).toBe(KEY);
    expect(calls[0]?.headers["anthropic-version"]).toBeDefined();
  });

  test("logs one line for a model the key cannot call, without the key in it", async () => {
    const { fetcher } = fakeFetch(404);
    const lines: string[] = [];
    await reportModelAvailability({
      provider: "openai",
      model: "gpt-5.6-terra",
      apiKey: async () => KEY,
      environment: { ...OPENAI_DIRECT },
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "model-unavailable",
      model: "gpt-5.6-terra",
    });
    expect(lines[0]).not.toContain(KEY);
  });

  test("leaves an OpenAI-compatible endpoint alone, where a 404 would mean nothing", async () => {
    const { fetcher, calls } = fakeFetch(404);
    const outcome = await reportModelAvailability({
      provider: "openai",
      model: "qwen3",
      apiKey: async () => KEY,
      environment: { OPENAI_BASE_URL: "http://localhost:11434/v1" },
      fetch: fetcher,
      log: () => {},
    });
    expect(outcome).toEqual({ kind: "skipped" });
    expect(calls).toHaveLength(0);
  });

  test("checks the provider's own address the same as no address, wherever a deployment wrote it", async () => {
    for (const [provider, base] of [
      ["openai", "https://api.openai.com/v1"],
      ["openai", "https://api.openai.com/v1/"],
      ["anthropic", "https://api.anthropic.com"],
    ] as const) {
      const { fetcher, calls } = fakeFetch(200);
      const outcome = await reportModelAvailability({
        provider,
        model: "m",
        apiKey: async () => KEY,
        environment:
          provider === "openai"
            ? { OPENAI_BASE_URL: base }
            : { ANTHROPIC_BASE_URL: base },
        fetch: fetcher,
        log: () => {},
      });
      expect(outcome).toEqual({ kind: "available" });
      expect(calls).toHaveLength(1);
    }
  });

  test("says nothing while no key is configured yet", async () => {
    const { fetcher, calls } = fakeFetch(200);
    const lines: string[] = [];
    const outcome = await reportModelAvailability({
      provider: "openai",
      model: "gpt-x",
      apiKey: async () => null,
      environment: {},
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    expect(outcome).toEqual({ kind: "skipped" });
    expect(calls).toHaveLength(0);
    expect(lines).toEqual([]);
  });

  test("a provider it cannot reach is reported and does not throw", async () => {
    const lines: string[] = [];
    const outcome = await reportModelAvailability({
      provider: "openai",
      model: "gpt-x",
      apiKey: async () => KEY,
      environment: { ...OPENAI_DIRECT },
      fetch: (async () => {
        throw new Error("getaddrinfo ENOTFOUND api.openai.com");
      }) as unknown as typeof fetch,
      log: (line) => lines.push(line),
    });
    expect(outcome.kind === "warning" && outcome.line.type).toBe(
      "model-check-unreadable",
    );
    expect(JSON.parse(lines[0] ?? "{}").reason).toContain("ENOTFOUND");
  });
});

/**
 * Escouade (#1578) : la ligne du démarrage dit en français quoi changer. Avec `BOT_MODEL` posé,
 * `runtimeModelForEnvironment` le prend et ignore `default_model` du paquet : la ligne d'un modèle
 * refusé nomme `BOT_MODEL`, et ne renvoie pas à `model.yaml`, qui n'y changerait rien. Derrière
 * Albert, elle renvoie à `scripts/albert-models.sh`.
 */
describe("Escouade (#1578) : la ligne du démarrage, en français", () => {
  const ALBERT = "https://albert.api.etalab.gouv.fr/v1";
  const ALBERT_HOST = "albert.api.etalab.gouv.fr";
  const PACKAGE = { provider: "openai" as const, defaultModel: "albert-large" };

  /** Le câblage de `server/src/index.ts`, devant une liste d'Albert simulée. */
  async function bootLine(input: {
    environment: Record<string, string | undefined>;
    answer: ListingAnswer | undefined;
  }) {
    const runtimeModel = runtimeModelForEnvironment(PACKAGE, input.environment);
    const lines: string[] = [];
    const outcome = await reportModelAvailability({
      provider: runtimeModel.provider,
      model: runtimeModel.defaultModel,
      pinned: runtimeModel.pinned === true,
      apiKey: async () => KEY,
      environment: input.environment,
      fetch: (async () => {
        throw new Error("rien d'autre n'est demandé");
      }) as unknown as typeof fetch,
      log: (line) => lines.push(line),
      listing: async () => input.answer,
    });
    expect(lines).toHaveLength(1);
    return { outcome, line: JSON.parse(lines[0] ?? "{}") };
  }

  test("BOT_MODEL posé et absent de la liste d'Albert : la ligne nomme BOT_MODEL et albert-models.sh, jamais model.yaml", async () => {
    const { line } = await bootLine({
      environment: { OPENAI_BASE_URL: ALBERT, BOT_MODEL: "mistral-small" },
      answer: { status: 200, ids: ["albert-large", "albert-small"] },
    });
    expect(line).toMatchObject({
      type: "model-unavailable",
      endpoint: ALBERT_HOST,
      model: "mistral-small",
    });
    expect(line.fix).toBe(
      "albert.api.etalab.gouv.fr ne propose pas mistral-small à la clé de ce déploiement : " +
        "chaque tour d'un collègue IA sur ce modèle échouera. Prenez une clé qui l'a, ou écrivez dans " +
        "BOT_MODEL un modèle que la clé propose (BOT_MODEL passe devant default_model du paquet). " +
        "Les modèles que la clé propose : scripts/albert-models.sh.",
    );
    expect(line.fix).not.toContain("model.yaml");
  });

  test("sans BOT_MODEL, la ligne nomme BOT_MODEL ou default_model du paquet", async () => {
    const { line } = await bootLine({
      environment: { OPENAI_BASE_URL: ALBERT },
      answer: { status: 200, ids: ["albert-small"] },
    });
    expect(line).toMatchObject({
      type: "model-unavailable",
      model: "albert-large",
    });
    expect(line.fix).toBe(
      "albert.api.etalab.gouv.fr ne propose pas albert-large à la clé de ce déploiement : " +
        "chaque tour d'un collègue IA sur ce modèle échouera. Prenez une clé qui l'a, ou choisissez " +
        "un modèle que la clé propose, dans BOT_MODEL ou dans default_model du fichier model.yaml du " +
        "paquet. Les modèles que la clé propose : scripts/albert-models.sh.",
    );
  });

  test("un autre point d'accès compatible ne renvoie pas à albert-models.sh", () => {
    const outcome = listingOutcome({
      endpoint: "passerelle.exemple.fr",
      model: "mistral-small",
      answer: { status: 200, ids: [] },
      pinned: true,
    });
    if (outcome.kind !== "warning") throw new Error("expected a warning");
    expect(outcome.line.fix).toContain("BOT_MODEL");
    expect(outcome.line.fix).not.toContain("albert-models.sh");
    expect(outcome.line.fix).not.toContain("model.yaml");
  });

  test("OpenAI en direct, BOT_MODEL posé : la ligne d'un 404 nomme BOT_MODEL, jamais model.yaml", async () => {
    const { fetcher } = fakeFetch(404);
    const environment = { ...OPENAI_DIRECT, BOT_MODEL: "gpt-x" };
    const runtimeModel = runtimeModelForEnvironment(
      { provider: "openai", defaultModel: "gpt-5.6-terra" },
      environment,
    );
    const lines: string[] = [];
    await reportModelAvailability({
      provider: runtimeModel.provider,
      model: runtimeModel.defaultModel,
      pinned: runtimeModel.pinned === true,
      apiKey: async () => KEY,
      environment,
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    expect(JSON.parse(lines[0] ?? "{}").fix).toBe(
      "La clé OpenAI de ce déploiement ne peut pas appeler gpt-x : chaque tour d'un collègue IA sur " +
        "ce modèle échouera. Donnez à la clé l'accès à gpt-x (une clé de projet peut limiter ses " +
        "modèles), prenez une clé qui l'a, ou écrivez dans BOT_MODEL un modèle que la clé peut appeler " +
        "(BOT_MODEL passe devant default_model du paquet).",
    );
  });

  test("OpenAI en direct, sans BOT_MODEL : la ligne d'un 404 nomme BOT_MODEL ou default_model", () => {
    const outcome = modelCheckOutcome({
      provider: "openai",
      model: "gpt-5.6-terra",
      status: 404,
    });
    if (outcome.kind !== "warning") throw new Error("expected a warning");
    expect(outcome.line.fix).toBe(
      "La clé OpenAI de ce déploiement ne peut pas appeler gpt-5.6-terra : chaque tour d'un collègue " +
        "IA sur ce modèle échouera. Donnez à la clé l'accès à gpt-5.6-terra (une clé de projet peut " +
        "limiter ses modèles), prenez une clé qui l'a, ou choisissez un modèle que la clé peut appeler, " +
        "dans BOT_MODEL ou dans default_model du fichier model.yaml du paquet.",
    );
  });

  test("une clé refusée se dit en français", () => {
    const albert = listingOutcome({
      endpoint: ALBERT_HOST,
      model: "albert-large",
      answer: { status: 401, ids: [] },
    });
    const direct = modelCheckOutcome({
      provider: "anthropic",
      model: "claude-x",
      status: 403,
    });
    if (albert.kind !== "warning" || direct.kind !== "warning")
      throw new Error("expected warnings");
    expect(albert.line.type).toBe("model-credential-rejected");
    expect(albert.line.fix).toBe(
      "albert.api.etalab.gouv.fr a refusé la clé du modèle (OPENAI_API_KEY, ou la clé de genre " +
        "« Modèle » d'Administration > Identifiants) : chaque tour d'un collègue IA échouera tant " +
        "qu'elle n'est pas remplacée.",
    );
    expect(direct.line.type).toBe("model-credential-rejected");
    expect(direct.line.fix).toBe(
      "Anthropic a refusé la clé du modèle (ANTHROPIC_API_KEY, ou l'identifiant enregistré dans " +
        "Escouade) : chaque tour d'un collègue IA échouera tant qu'elle n'est pas remplacée.",
    );
  });

  test("une réponse illisible se dit en français", async () => {
    const fix = (outcome: ReturnType<typeof listingOutcome>) => {
      if (outcome.kind !== "warning") throw new Error("expected a warning");
      expect(outcome.line.type).toBe("model-check-unreadable");
      return outcome.line.fix;
    };
    expect(
      fix(
        listingOutcome({
          endpoint: ALBERT_HOST,
          model: "albert-large",
          answer: undefined,
        }),
      ),
    ).toBe(
      "albert.api.etalab.gouv.fr n'a pas répondu à la lecture de la liste des modèles. C'est souvent passager.",
    );
    expect(
      fix(
        listingOutcome({
          endpoint: ALBERT_HOST,
          model: "albert-large",
          answer: { status: 500, ids: [] },
        }),
      ),
    ).toBe(
      "albert.api.etalab.gouv.fr n'a pas dit si albert-large est disponible (HTTP 500). C'est souvent passager.",
    );
    expect(
      fix(
        modelCheckOutcome({ provider: "openai", model: "gpt-x", status: 503 }),
      ),
    ).toBe(
      "OpenAI n'a pas dit si gpt-x est disponible (HTTP 503). C'est souvent passager.",
    );
    const lines: string[] = [];
    await reportModelAvailability({
      provider: "anthropic",
      model: "claude-x",
      apiKey: async () => KEY,
      environment: { ANTHROPIC_BASE_URL: "https://api.anthropic.com/v1" },
      fetch: (async () => {
        throw new Error("getaddrinfo ENOTFOUND api.anthropic.com");
      }) as unknown as typeof fetch,
      log: (line) => lines.push(line),
    });
    expect(JSON.parse(lines[0] ?? "{}").fix).toBe(
      "Impossible de demander à Anthropic si claude-x est disponible. C'est souvent passager.",
    );
  });
});

/**
 * Escouade (#1578) : `index.ts` ne se lance pas dans un test, il démarre tout le serveur. Le seul
 * appel de la vérification, au démarrage comme pour « Vérifier à nouveau », se lit donc dans sa
 * source : sans `pinned`, la ligne d'un modèle épinglé par `BOT_MODEL` renverrait de nouveau à
 * `model.yaml` (revue de la PR 1646).
 */
describe("Escouade (#1578) : index.ts dit à la vérification si BOT_MODEL a choisi le modèle", () => {
  test("l'unique appel passe le modèle du runtime et son épinglage", async () => {
    const source = stripComments(
      await Bun.file(resolve(import.meta.dir, "../src/index.ts")).text(),
    );
    const appels = source.match(/reportModelAvailability\(\{[^}]*\}/g) ?? [];
    expect(appels).toHaveLength(1);
    expect(appels[0]).toContain("model: runtimeModel.defaultModel,");
    expect(appels[0]).toContain("pinned: runtimeModel.pinned === true,");
  });
});
