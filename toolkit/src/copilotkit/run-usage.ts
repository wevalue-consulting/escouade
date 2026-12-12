// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type BaseEvent,
  EventType,
  type RunAgentInput,
  type TokenUsage,
} from "@ag-ui/client";
import {
  type BuiltInAgentClassicConfig,
  type BuiltInAgentConfiguration,
  resolveModel,
} from "@copilotkit/runtime/v2";
import { map, type Observable, tap } from "rxjs";

/**
 * Les jetons d'une exécution d'un collègue IA intégré, comptés appel par appel au modèle (#69).
 *
 * POURQUOI ICI. Le runtime met l'usage de l'exécution sur son RUN_FINISHED (le `totalUsage` de l'AI
 * SDK, champ `usage` d'AG-UI), mais seulement quand l'exécution finit normalement. Une exécution
 * suspendue pour une validation (`NativeApprovalMiddleware` émet son propre RUN_FINISHED), arrêtée
 * par la personne, ou en erreur, se termine sans `usage`, alors que ses premiers pas ont consommé
 * des jetons. Ce sont souvent les longues exécutions à outils, celles qu'un budget doit voir.
 *
 * COMMENT. Le modèle est enveloppé (comme `answersOnLastStep`) : chaque appel qui rend sa fin de pas
 * (`finish` d'un flux, `usage` d'un `doGenerate`) ajoute ses jetons au compteur de l'exécution. Puis
 * l'événement de fin qui n'a pas d'`usage` reçoit celui du compteur. Un événement qui en a un le
 * garde, à une exception près : quand le runtime additionne des mesures incomplètes, la somme
 * ne constitue pas un total (#1045). Les quantités connues restent imputées au budget.
 *
 * UNE EXÉCUTION EN ERREUR PEUT N'AVOIR AUCUN ÉVÉNEMENT DE FIN AU-DEHORS. Le runtime émet RUN_ERROR
 * puis l'erreur, aussitôt. `runNextWithState` d'AG-UI 1.0.2 retarde chaque événement d'un
 * `setTimeout(0)` dans un `concatMap` : l'erreur passe sans attendre, et ce RUN_ERROR en attente est
 * perdu. La validation native (`nativeApprovalRun`) le garde depuis #322, et les outils répondus
 * sans navigateur (`headless-tools.ts`) depuis #344 (`middleware-sans-perte.ts`), mais tout autre
 * middleware qui passe par `runNextWithState` entre l'agent et son lecteur le perd encore. L'usage
 * compté est donc toujours confié à l'erreur
 * elle-même, sans la modifier, dans une table à clés faibles que le serveur lit
 * ({@link usageDeLErreur}) ; c'est au lecteur de ne pas le compter deux fois s'il a vu une fin qui
 * le portait. Le flux d'événements n'est pas changé : les tours sans navigateur, les relais et le
 * navigateur le reçoivent comme avant.
 *
 * Trois cas, dits tels quels sur l'événement :
 * - aucun appel au modèle (un tour refusé avant l'appel) : zéro jeton, mesuré ;
 * - des appels mesurés : leur somme. Un pas coupé avant sa fin n'est pas compté ;
 * - des appels dont aucun n'a rendu d'usage : rien n'est ajouté, l'usage reste inconnu.
 *
 * Une configuration par fabrique, ou un modèle que le runtime ne résout pas ici, n'est pas enveloppé :
 * le compteur reste inactif et ne complète rien.
 */

// Le contrat de modèle du runtime livré, comme `last-step.ts` le lit.
type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type CallOptions = Parameters<Model["doStream"]>[0];
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
type GenerateResult = Awaited<ReturnType<Model["doGenerate"]>>;

/** Le compteur d'une exécution. Un par agent, donc un par exécution : le runtime clone avant chacune. */
export type CompteurJetons = {
  /** Le modèle a été enveloppé. Sinon, rien n'est compté et aucun événement n'est complété. */
  actif: boolean;
  fournisseur?: string;
  modele?: string;
  /** Appels tentés. Une coupure avant la réponse ne prouve pas qu'ils étaient gratuits. */
  appels: number;
  /** Appels qui ont rendu un nombre de jetons. */
  mesures: number;
  /** Pas mesurés qui n'ont rendu qu'un côté. Une valeur de zéro est une mesure. */
  sansEntree: number;
  sansSortie: number;
  entree: number;
  sortie: number;
  /** Sous-ensembles observés, déjà compris dans les totaux. */
  details: Pick<
    TokenUsage,
    "cachedInputTokens" | "cacheWriteInputTokens" | "reasoningTokens"
  >;
};

export function nouveauCompteur(): CompteurJetons {
  return {
    actif: false,
    appels: 0,
    mesures: 0,
    sansEntree: 0,
    sansSortie: 0,
    entree: 0,
    sortie: 0,
    details: {},
  };
}

/** Une nouvelle exécution compte à partir de rien, jamais de là où la précédente s'est arrêtée. */
export function remettreAZero(compteur: CompteurJetons) {
  compteur.appels = 0;
  compteur.mesures = 0;
  compteur.sansEntree = 0;
  compteur.sansSortie = 0;
  compteur.entree = 0;
  compteur.sortie = 0;
  compteur.details = {};
}

/**
 * #1186. Stop (takeUntil de RunBuiltAgent) ou le détachement du lecteur peuvent
 * désabonner le middleware sans événement de fin ni erreur. AG-UI transmet le
 * même objet au middleware et à run, même quand la construction est différée.
 * Ne jamais rapprocher deux exécutions par un runId fourni par le navigateur.
 * Aucun compteur ne voyage dans les messages ni dans le flux.
 */
const compteurs = new WeakMap<RunAgentInput, CompteurJetons>();

export function associerCompteur(
  input: RunAgentInput,
  compteur: CompteurJetons,
) {
  if (compteur.actif) compteurs.set(input, compteur);
}

export function retirerCompteur(input: RunAgentInput) {
  const compteur = compteurs.get(input);
  compteurs.delete(input);
  return compteur;
}

/** Un nombre de jetons, sous la forme v3 (`{ total }`) ou plus ancienne (un nombre). */
function total(valeur: unknown): number | undefined {
  const nombre =
    typeof valeur === "number"
      ? valeur
      : valeur && typeof valeur === "object" && "total" in valeur
        ? (valeur as { total?: unknown }).total
        : undefined;
  return typeof nombre === "number" && Number.isFinite(nombre) && nombre >= 0
    ? nombre
    : undefined;
}

function ajouter(compteur: CompteurJetons, usage: unknown) {
  if (!usage || typeof usage !== "object") return;
  const { inputTokens, outputTokens } = usage as {
    inputTokens?: unknown;
    outputTokens?: unknown;
  };
  const entreeDetail = inputTokens as
    | { cacheRead?: unknown; cacheWrite?: unknown }
    | undefined;
  const sortieDetail = outputTokens as { reasoning?: unknown } | undefined;
  let detail = false;
  for (const [nom, valeur] of [
    ["cachedInputTokens", entreeDetail?.cacheRead],
    ["cacheWriteInputTokens", entreeDetail?.cacheWrite],
    ["reasoningTokens", sortieDetail?.reasoning],
  ] as const) {
    const n = total(valeur);
    if (n === undefined || !Number.isSafeInteger(n)) continue;
    detail = true;
    compteur.details[nom] = (compteur.details[nom] ?? 0) + n;
  }
  const entree = total(inputTokens);
  const sortie = total(outputTokens);
  // Un sous-compteur seul indique une activité, jamais un total.
  if (entree === undefined && sortie === undefined && !detail) return;
  compteur.mesures += 1;
  if (entree === undefined) compteur.sansEntree += 1;
  else compteur.entree += entree;
  if (sortie === undefined) compteur.sansSortie += 1;
  else compteur.sortie += sortie;
}

/**
 * #1045 : le client Chat Completions de l'AI SDK remplace les deux compteurs
 * absents ou nuls par zéro. Seul le relevé brut distingue une absence d'un
 * zéro explicite. Les sous-totaux calculés par différence en dépendent aussi.
 * Les autres protocoles ont leur propre format de relevé.
 */
function usageDuFournisseur(
  fournisseur: string,
  usage: GenerateResult["usage"],
): GenerateResult["usage"] {
  const brut = usage?.raw;
  if (fournisseur !== "openai.chat" || !brut) return usage;
  const entree = brut.prompt_tokens != null;
  const sortie = brut.completion_tokens != null;
  // Le SDK invente également des zéros pour le cache lu et le raisonnement.
  const cache = brut.prompt_tokens_details as
    | { cached_tokens?: unknown }
    | undefined;
  const raisonnement = brut.completion_tokens_details as
    | { reasoning_tokens?: unknown }
    | undefined;
  return {
    ...usage,
    inputTokens: {
      ...usage.inputTokens,
      ...(!entree && { total: undefined, noCache: undefined }),
      ...(cache?.cached_tokens == null && { cacheRead: undefined }),
    },
    outputTokens: {
      ...usage.outputTokens,
      ...(!sortie && { total: undefined, text: undefined }),
      ...(raisonnement?.reasoning_tokens == null && { reasoning: undefined }),
    },
  };
}

/**
 * Compter chaque requête avant que answersOnLastStep additionne plusieurs
 * réponses dans un pas. Son dernier relevé brut ne décrit que la dernière.
 */
export function compteLesJetons(
  configuration: BuiltInAgentConfiguration,
  compteur: CompteurJetons,
): BuiltInAgentConfiguration {
  if ("factory" in configuration) return configuration;
  let model: unknown;
  try {
    model = resolveModel(configuration.model, configuration.apiKey);
  } catch {
    return configuration;
  }
  if (!isModel(model)) return configuration;
  const inner = model;
  compteur.actif = true;
  compteur.fournisseur = inner.provider;
  compteur.modele = inner.modelId;

  const doStream = async (options: CallOptions): Promise<StreamResult> => {
    compteur.appels += 1;
    const result = await inner.doStream(options);
    // Une lecture à la demande. Un pipeThrough peut encore vider le flux
    // précédent pendant une relance et différer l'annulation du fournisseur.
    const lecteur = result.stream.getReader();
    return {
      ...result,
      stream: new ReadableStream<Part>(
        {
          async pull(controller) {
            const { done, value: part } = await lecteur.read();
            if (done) {
              controller.close();
              return;
            }
            if (part.type !== "finish") {
              controller.enqueue(part);
              return;
            }
            const usage = usageDuFournisseur(inner.provider, part.usage);
            ajouter(compteur, usage);
            controller.enqueue({ ...part, usage });
          },
          cancel: (raison) => lecteur.cancel(raison),
        },
        { highWaterMark: 0 },
      ),
    };
  };

  const doGenerate = async (options: CallOptions): Promise<GenerateResult> => {
    compteur.appels += 1;
    const result = await inner.doGenerate(options);
    const usage = usageDuFournisseur(inner.provider, result.usage);
    ajouter(compteur, usage);
    return { ...result, usage };
  };

  const wrapped: Model = {
    specificationVersion: "v3",
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate,
    doStream,
  };
  return { ...configuration, model: wrapped };
}

// #1045 : un pas coupé ou sans mesure ne vaut pas zéro. Même si les autres
// pas ont fourni des jetons des deux côtés, leur somme reste un minimum.
export function incomplet(compteur: CompteurJetons): boolean {
  return (
    compteur.mesures < compteur.appels ||
    compteur.sansEntree > 0 ||
    compteur.sansSortie > 0
  );
}

/** L'usage que le compteur peut affirmer, ou rien s'il ne sait pas. */
export function usageDuCompteur(
  compteur: CompteurJetons,
): TokenUsage[] | undefined {
  if (!compteur.actif) return undefined;
  if (compteur.appels > 0 && compteur.mesures === 0) return undefined;
  return [
    {
      ...compteur.details,
      ...(compteur.fournisseur ? { provider: compteur.fournisseur } : {}),
      ...(compteur.modele ? { model: compteur.modele } : {}),
      ...(compteur.appels === 0 || compteur.sansEntree < compteur.mesures
        ? { inputTokens: compteur.entree }
        : {}),
      ...(compteur.appels === 0 || compteur.sansSortie < compteur.mesures
        ? { outputTokens: compteur.sortie }
        : {}),
      ...(incomplet(compteur)
        ? {}
        : { totalTokens: compteur.entree + compteur.sortie }),
    },
  ];
}

/** Un événement relayé d'un sous-agent : sa fin n'est pas celle de cette exécution. */
function relaye(event: BaseEvent): boolean {
  const id = (event as { subagentRunId?: unknown }).subagentRunId;
  return typeof id === "string" && id.length > 0;
}

function estFin(event: BaseEvent) {
  return (
    (event.type === EventType.RUN_FINISHED ||
      event.type === EventType.RUN_ERROR) &&
    !relaye(event)
  );
}

// Une tentative sans mesure laisse une trace distincte de l'absence de tentative.
const usageDesErreurs = new WeakMap<object, TokenUsage[] | null>();

export function tentativeSansMesure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    usageDesErreurs.get(error) === null
  );
}

/**
 * L'usage compté d'une exécution qui a échoué, ou rien. Lu par le serveur sur l'erreur qui termine
 * le flux (`server/src/consommation/enregistrement.ts`), quand aucune fin ne l'a porté jusqu'à lui.
 */
export function usageDeLErreur(error: unknown): TokenUsage[] | undefined {
  return typeof error === "object" && error !== null
    ? (usageDesErreurs.get(error) ?? undefined)
    : undefined;
}

/**
 * L'exécution, son événement de fin complété de l'usage compté quand il n'en porte pas. Si elle
 * échoue, l'usage compté est aussi confié à l'erreur : sa fin a pu se perdre en chemin.
 */
export function completerUsage(
  run: Observable<BaseEvent>,
  compteur: CompteurJetons,
): Observable<BaseEvent> {
  if (!compteur.actif) return run;
  return run.pipe(
    map((event) => {
      if (!estFin(event)) return event;
      const porte = (event as { usage?: unknown }).usage;
      const ligne: TokenUsage | undefined =
        Array.isArray(porte) && porte.length === 1 ? porte[0] : undefined;
      // CopilotKit omet les écritures en cache. Restaurer ce détail
      // uniquement sur le modèle du compteur, sans addition aux entrées.
      const completerCache =
        ligne &&
        compteur.details.cacheWriteInputTokens !== undefined &&
        ligne.provider === compteur.fournisseur &&
        ligne.model === compteur.modele &&
        ligne.cacheWriteInputTokens === undefined;
      // Le SDK additionne les seuls jetons connus et en fait un total.
      const retirerTotal =
        ligne &&
        incomplet(compteur) &&
        ligne.totalTokens === compteur.entree + compteur.sortie;
      if (ligne && (retirerTotal || completerCache)) {
        const mesure = { ...ligne };
        if (retirerTotal) delete mesure.totalTokens;
        if (completerCache)
          mesure.cacheWriteInputTokens = compteur.details.cacheWriteInputTokens;
        return { ...event, usage: [mesure] } as BaseEvent;
      }
      if (Array.isArray(porte) && porte.length > 0) return event;
      const usage = usageDuCompteur(compteur);
      return usage ? ({ ...event, usage } as BaseEvent) : event;
    }),
    tap({
      error: (error: unknown) => {
        if (typeof error !== "object" || error === null) return;
        const usage = usageDuCompteur(compteur);
        // Compteur actif sans mesure possible uniquement après une tentative.
        // Écraser aussi la valeur précédente si une erreur est réutilisée.
        usageDesErreurs.set(error, usage ?? null);
      },
    }),
  );
}

function isModel(model: unknown): model is Model {
  return (
    typeof model === "object" &&
    model !== null &&
    (model as { specificationVersion?: unknown }).specificationVersion === "v3"
  );
}
