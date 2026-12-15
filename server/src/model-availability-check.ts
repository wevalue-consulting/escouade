/**
 * Whether the model this deployment's Bots run on is one its key can call, said once at boot.
 *
 * The tenant package names the model (`model.yaml`'s `default_model`), and the provider decides
 * whether a key may use it. A project key without access to that model passes every check OpenBot
 * makes at start-up and fails at the first message, as "The model `…` does not exist or you do not
 * have access to it", in front of whoever sent it. One read of the provider's own model endpoint at
 * boot moves that to the log, where the person who can fix it is looking.
 *
 * Only the providers' own APIs are asked, and only when their address is written in
 * `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL` (Escouade, #175). An OpenAI-compatible endpoint often
 * serves no single-model lookup, so a 404 there would say nothing about the model; those are left
 * alone. No key configured yet is also left alone: an administrator may still be about to add one.
 * Never blocks start-up and never throws.
 *
 * Escouade (#192) : derrière un point d'accès compatible OpenAI (Albert), la réponse est celle de la
 * liste des modèles que lit déjà le catalogue (`GET <OPENAI_BASE_URL>/models`, même clé, mêmes
 * en-têtes, aucune redirection suivie) : 2xx qui liste le modèle, il est disponible ; 401 ou 403, la
 * clé est refusée ; 2xx sans le modèle, le modèle est refusé ; le reste ne dit rien. Aucune autre
 * adresse n'est demandée.
 *
 * Escouade (#1578) : chaque ligne dit en français quoi changer. Le modèle refusé nomme ce qui l'a
 * choisi : `BOT_MODEL` quand il est posé (`pinned`, voir `runtimeModelForEnvironment`), qui passe
 * devant `default_model` du paquet, de sorte que changer `model.yaml` n'y ferait rien ; sinon
 * `BOT_MODEL` ou `default_model`. Derrière Albert, la ligne renvoie à `scripts/albert-models.sh`.
 */
import { DEFAULT_PRODUCT_NAME } from "@openbot/shared/product-name";
import { HOTES_CONNUS } from "./lieu-des-modeles";

export type ModelCheckOutcome =
  | { kind: "available" }
  | { kind: "skipped" }
  | {
      kind: "warning";
      line: {
        type:
          | "model-unavailable"
          | "model-credential-rejected"
          | "model-check-unreadable";
        provider: "openai" | "anthropic";
        /** Escouade (#192) : l'hôte du point d'accès compatible qui a répondu, quand ce n'est pas le fournisseur. */
        endpoint?: string;
        model: string;
        status?: number;
        reason?: string;
        fix: string;
      };
    };

type Provider = "openai" | "anthropic";

/** Escouade (#1578) : le nom du fournisseur dans une ligne du journal. */
const PROVIDER_NAMES: Record<Provider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
};

/**
 * Escouade (#1578) : où choisir un autre modèle. `BOT_MODEL` posé (`pinned`) choisit le modèle et
 * passe devant `default_model` du paquet : la ligne ne renvoie alors qu'à lui. Sans lui, c'est
 * `default_model` de `model.yaml`, ou `BOT_MODEL` à poser.
 */
function modelToChange(pinned: boolean | undefined, offered: string): string {
  return pinned
    ? `écrivez dans BOT_MODEL un modèle que la clé ${offered} (BOT_MODEL passe devant default_model du paquet)`
    : `choisissez un modèle que la clé ${offered}, dans BOT_MODEL ou dans default_model du fichier model.yaml du paquet`;
}

/** Escouade (#1578) : la liste des modèles d'une clé d'Albert, pour la ligne d'un modèle refusé. */
function albertModelsHint(endpoint: string): string {
  return HOTES_CONNUS[endpoint]?.fournisseur === "Albert"
    ? " Les modèles que la clé propose : scripts/albert-models.sh."
    : "";
}

/**
 * Each provider's own host, to recognise a written base URL that names it. Escouade (#175) : never
 * an address called by default. The lookup is asked under the base URL the operator wrote, and
 * without one nothing is asked.
 */
const PROVIDER_HOSTS: Record<Provider, string> = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
};

/** The single-model lookup under a written base URL, which may or may not end in its version. */
function modelEndpoint(base: string, model: string): string {
  const root = base.trim().replace(/\/+$/, "");
  const versioned = /\/v\d+$/.test(root) ? root : `${root}/v1`;
  return `${versioned}/models/${encodeURIComponent(model)}`;
}

/** What a provider's answer to "may this key use this model" means for the deployment. */
export function modelCheckOutcome(input: {
  provider: Provider;
  model: string;
  status: number;
  /** Escouade (#1578) : `BOT_MODEL` a choisi le modèle (`RuntimeModel.pinned`). */
  pinned?: boolean;
}): ModelCheckOutcome {
  const { provider, model, status } = input;
  const keyName =
    provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
  const name = PROVIDER_NAMES[provider];
  if (status >= 200 && status < 300) return { kind: "available" };
  if (status === 404) {
    return {
      kind: "warning",
      line: {
        type: "model-unavailable",
        provider,
        model,
        status,
        fix:
          `La clé ${name} de ce déploiement ne peut pas appeler ${model} : chaque tour d'un collègue IA sur ce modèle échouera. ` +
          `Donnez à la clé l'accès à ${model} (une clé de projet peut limiter ses modèles), prenez une clé qui l'a, ` +
          `ou ${modelToChange(input.pinned, "peut appeler")}.`,
      },
    };
  }
  if (status === 401 || status === 403) {
    return {
      kind: "warning",
      line: {
        type: "model-credential-rejected",
        provider,
        model,
        status,
        fix: `${name} a refusé la clé du modèle (${keyName}, ou l'identifiant enregistré dans ${DEFAULT_PRODUCT_NAME}) : chaque tour d'un collègue IA échouera tant qu'elle n'est pas remplacée.`,
      },
    };
  }
  return {
    kind: "warning",
    line: {
      type: "model-check-unreadable",
      provider,
      model,
      status,
      fix: `${name} n'a pas dit si ${model} est disponible (HTTP ${status}). C'est souvent passager.`,
    },
  };
}

/**
 * Whether a configured base URL is just the provider's own API, written out. A deployment may well
 * spell it out, and the provider's own lookup vouches for its own address as well as for none.
 */
function isProvidersOwn(provider: Provider, base: string): boolean {
  try {
    return PROVIDER_HOSTS[provider] === new URL(base.trim()).host;
  } catch {
    return false;
  }
}

/** Ce qu'a entendu une lecture de la liste des modèles (voir `listingAnswer` du catalogue). */
export type ListingAnswer = { status: number | null; ids: readonly string[] };

/**
 * Escouade (#192) : ce que la liste d'un point d'accès compatible dit du modèle et de la clé. Le
 * point d'accès est nommé par son hôte, jamais « OpenAI ».
 */
export function listingOutcome(input: {
  endpoint: string;
  model: string;
  answer: ListingAnswer | undefined;
  /** Escouade (#1578) : `BOT_MODEL` a choisi le modèle (`RuntimeModel.pinned`). */
  pinned?: boolean;
}): ModelCheckOutcome {
  const { endpoint, model, answer } = input;
  const status = answer?.status ?? null;
  const base = { provider: "openai" as const, endpoint, model };
  if (status !== null && status >= 200 && status < 300) {
    if (answer?.ids.includes(model)) return { kind: "available" };
    return {
      kind: "warning",
      line: {
        type: "model-unavailable",
        ...base,
        status,
        fix:
          `${endpoint} ne propose pas ${model} à la clé de ce déploiement : chaque tour d'un collègue IA sur ce modèle échouera. ` +
          `Prenez une clé qui l'a, ou ${modelToChange(input.pinned, "propose")}.` +
          albertModelsHint(endpoint),
      },
    };
  }
  if (status === 401 || status === 403) {
    return {
      kind: "warning",
      line: {
        type: "model-credential-rejected",
        ...base,
        status,
        fix: `${endpoint} a refusé la clé du modèle (OPENAI_API_KEY, ou la clé de genre « Modèle » d'Administration > Identifiants) : chaque tour d'un collègue IA échouera tant qu'elle n'est pas remplacée.`,
      },
    };
  }
  return {
    kind: "warning",
    line: {
      type: "model-check-unreadable",
      ...base,
      ...(status !== null ? { status } : {}),
      fix:
        status === null
          ? `${endpoint} n'a pas répondu à la lecture de la liste des modèles. C'est souvent passager.`
          : `${endpoint} n'a pas dit si ${model} est disponible (HTTP ${status}). C'est souvent passager.`,
    },
  };
}

/** L'hôte d'une adresse écrite, ou null quand elle ne se lit pas. */
export function endpointHost(base: string | undefined): string | null {
  const trimmed = base?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).host || null;
  } catch {
    return null;
  }
}

/**
 * Escouade (#192) : l'hôte d'un point d'accès qui n'est pas l'API du fournisseur lui-même, celui que
 * la ligne du modèle nomme. Null sans adresse écrite, ou quand l'adresse est celle du fournisseur.
 */
export function compatibleEndpoint(
  provider: Provider,
  environment: Record<string, string | undefined>,
): string | null {
  const host = endpointHost(
    provider === "anthropic"
      ? environment.ANTHROPIC_BASE_URL
      : environment.OPENAI_BASE_URL,
  );
  return host && host !== PROVIDER_HOSTS[provider] ? host : null;
}

/** Ask once and log what was found. Resolves either way and never throws. */
export async function reportModelAvailability(options: {
  provider: Provider;
  model: string;
  apiKey: () => Promise<string | null>;
  /**
   * Escouade (#1578) : `BOT_MODEL` a choisi le modèle (`RuntimeModel.pinned`). La ligne d'un modèle
   * refusé renvoie alors à `BOT_MODEL`, et non à `default_model` du paquet, qu'il remplace.
   */
  pinned?: boolean;
  environment?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  timeoutMs?: number;
  /**
   * Escouade (#192) : la lecture de `<OPENAI_BASE_URL>/models` par le catalogue, pour un point
   * d'accès compatible. Absente, un point d'accès compatible n'est pas vérifié (`skipped`).
   */
  listing?: () => Promise<ListingAnswer | undefined>;
}): Promise<ModelCheckOutcome> {
  const environment = options.environment ?? process.env;
  const log = options.log ?? ((message: string) => console.warn(message));
  const request = options.fetch ?? fetch;
  const { provider, model, pinned } = options;

  const customBase = (
    provider === "anthropic"
      ? environment.ANTHROPIC_BASE_URL
      : environment.OPENAI_BASE_URL
  )?.trim();
  // Escouade (#192) : un point d'accès compatible OpenAI répond par sa liste, lue par le catalogue à
  // l'adresse écrite, et rien d'autre n'est demandé.
  const compatible = customBase
    ? compatibleEndpoint(provider, environment)
    : null;
  if (provider === "openai" && compatible && options.listing) {
    let outcome: ModelCheckOutcome;
    try {
      const key = await options.apiKey();
      if (!key) return { kind: "skipped" };
      outcome = listingOutcome({
        endpoint: compatible,
        model,
        answer: await options.listing(),
        pinned,
      });
    } catch {
      outcome = listingOutcome({
        endpoint: compatible,
        model,
        answer: undefined,
        pinned,
      });
    }
    if (outcome.kind === "warning") log(JSON.stringify(outcome.line));
    return outcome;
  }
  // Escouade (#175) : jamais d'appel implicite à api.openai.com ni à api.anthropic.com (voir
  // `listingRequest` dans model-catalogue.ts). Le fournisseur en direct s'ouvre en écrivant son
  // adresse dans OPENAI_BASE_URL ou ANTHROPIC_BASE_URL ; sans adresse, rien n'est demandé.
  if (!customBase || !isProvidersOwn(provider, customBase))
    return { kind: "skipped" };

  let outcome: ModelCheckOutcome;
  try {
    const key = await options.apiKey();
    if (!key) return { kind: "skipped" };
    const headers: Record<string, string> =
      provider === "anthropic"
        ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${key}` };
    const response = await request(modelEndpoint(customBase, model), {
      headers,
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    outcome = modelCheckOutcome({
      provider,
      model,
      status: response.status,
      pinned,
    });
  } catch (error) {
    outcome = {
      kind: "warning",
      line: {
        type: "model-check-unreadable",
        provider,
        model,
        reason: error instanceof Error ? error.message : String(error),
        fix: `Impossible de demander à ${PROVIDER_NAMES[provider]} si ${model} est disponible. C'est souvent passager.`,
      },
    };
  }
  if (outcome.kind === "warning") log(JSON.stringify(outcome.line));
  return outcome;
}
