import {
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { PRODUCT, queProduit } from "@/lib/product-name";

/**
 * What this deployment can do, as the server is willing to say it.
 *
 * A projection, not the runtime. `/api/capabilities` is reachable before anybody has signed in, so
 * only fields somebody may know unauthenticated appear on it; the Intelligence contract and every
 * deployment secret stay on the server. See server/src/app.ts.
 */
export type DeploymentCapabilities = {
  /**
   * Whether a Bot may answer with an interface it wrote itself.
   *
   * Read by the browser because the browser owns half of this capability: the SDK's provider is what
   * offers the model the tool that generates one. A deployment that turned the server half off while
   * the browser kept offering the tool would have Bots writing whole interfaces that nothing draws,
   * so both halves read this one answer.
   */
  generativeUi: boolean;
  /**
   * Escouade (#490) : si un collègue IA peut aussi répondre par une interface écrite en HTML
   * (`OPENBOT_GENERATIVE_UI_HTML`), qui a son propre interrupteur, fermé par défaut, et ne s'ouvre
   * qu'avec les interfaces A2UI. Absent, ou serveur illisible : non.
   */
  generativeHtml?: boolean;
  /**
   * Escouade (#1041) : si les composants du banc d'essai (`custom_*`) sont proposés aux collègues IA
   * et dessinés dans les conversations (`OPENBOT_SANDBOXED_COMPONENTS`, fermé par défaut). Absent,
   * ou serveur illisible : non.
   */
  sandboxedComponents?: boolean;
  /**
   * Whether this is somebody trying OpenBot on their own machine rather than an organization's
   * deployment: single-user mode on the server, which only a local, unreachable install can be in.
   */
  localEvaluation: boolean;
  /**
   * Which product this is. `personal` is one person on their own machine: no Admin, and what they
   * need of it under Settings. A server from before the switch reads as `team`.
   */
  /** Déploiement à services : le poste d'un collègue IA public ou publié suit chaque personne. */
  servicesEnabled?: boolean;
  edition: "team" | "personal";
  transcription?: boolean;
  /**
   * Escouade (#110) : si le composeur peut dicter avec la reconnaissance vocale du navigateur, sans
   * fournisseur de transcription. Absent, ou serveur illisible : non, et aucun micro « live ».
   */
  browserDictation?: boolean;
  /**
   * Escouade (#108) : si un PDF scanné joint est lu par OCR. Le composeur prévient alors que l'envoi
   * d'un PDF peut durer. Absent, ou serveur illisible : non.
   */
  pdfOcr?: boolean;
  voice?: boolean;
};

export const deploymentKeys = {
  all: ["deployment"] as const,
  capabilities: () => ["deployment", "capabilities"] as const,
};

/**
 * What this deployment can do.
 *
 * From the server rather than from the build, like the sign-in options beside it: the container image
 * is built once and knows nothing about the deployment that will run it, so a capability compiled
 * into the bundle can only ever describe the build machine.
 *
 * Absent fields read as off. A server too old to answer, or one that failed to, is a server this app
 * should not assume a capability of — and for generated interfaces the fail-closed direction is the
 * safe one, because claiming it wrongly is what makes a Bot generate something nothing renders.
 */
export function deploymentCapabilitiesQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.capabilities(),
    // Configuration, not data. It cannot change without the process restarting.
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<DeploymentCapabilities> => {
      /*
       * The whole body, then one field off it. `/api/capabilities` answers with a bare object rather
       * than the envelope most endpoints use, which is why this reads the Response itself instead of
       * naming a key — the same shape the sign-in query uses.
       */
      const body = (await (
        await client("/api/capabilities", {
          fallback: t(
            `Impossible de charger ce ${queProduit()} sait faire.`,
            `Couldn't load what ${PRODUCT} can do.`,
          ),
        })
      ).json()) as {
        generativeUi?: boolean;
        generativeHtml?: boolean;
        sandboxedComponents?: boolean;
        localEvaluation?: boolean;
        edition?: string;
        servicesEnabled?: boolean;
        transcription?: boolean;
        browserDictation?: boolean;
        pdfOcr?: boolean;
        voice?: boolean;
      };

      return {
        generativeUi: body.generativeUi === true,
        generativeHtml: body.generativeHtml === true,
        sandboxedComponents: body.sandboxedComponents === true,
        localEvaluation: body.localEvaluation === true,
        servicesEnabled: body.servicesEnabled === true,
        edition: body.edition === "personal" ? "personal" : "team",
        transcription: body.transcription === true,
        browserDictation: body.browserDictation === true,
        pdfOcr: body.pdfOcr === true,
        voice: body.voice === true,
      };
    },
  });
}

/**
 * Whether this deployment offers memory: what a person's Bots remember about them, and the apps a
 * Bot learns it from. Every memory screen, row and link reads this.
 *
 * NOT IN THE PERSONAL EDITION: the personal edition has no memory to show. Read from the edition,
 * as the server does (`editionHasMemory` in `server/src/edition.ts`).
 *
 * Escouade (#31) : la mémoire vit dans les tables du déploiement ; aucun droit d'Intelligence ne
 * décide plus où elle est gardée.
 *
 * An edition that could not be read is the team edition, as everywhere else.
 */
export function offersMemory(
  capabilities: Pick<DeploymentCapabilities, "edition"> | undefined,
): boolean {
  return capabilities?.edition !== "personal";
}

/**
 * {@link offersMemory} for a component. False until the edition is known, so the personal edition
 * never draws a memory row for a moment or asks the server for memory it doesn't have.
 */
export function useOffersMemory(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return !capabilities.isPending && offersMemory(capabilities.data);
}

/** {@link offersMemory} for a route guard, which has the query client and no component. */
export async function deploymentOffersMemory(
  queryClient: QueryClient,
): Promise<boolean> {
  return offersMemory(
    await queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined),
  );
}
