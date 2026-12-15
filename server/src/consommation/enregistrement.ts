// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type BaseEvent,
  EventType,
  type MiddlewareFunction,
  type RunAgentInput,
  type TokenUsage,
} from "@ag-ui/client";
import {
  incomplet,
  retirerCompteur,
  tentativeSansMesure,
  usageDeLErreur,
  usageDuCompteur,
} from "@openbot/toolkit/copilotkit/run-usage";
import { finalize, tap } from "rxjs";
import type { LigneConsommation } from "./store";

/**
 * L'enregistrement des jetons de chaque exécution (#69), en un seul endroit pour toutes les surfaces.
 *
 * Un middleware AG-UI posé par `agents/agent-resolver.ts` sur chaque collègue IA construit pour une
 * personne, à côté de celui de la télémétrie produit. Tout tour passe par là, celui du navigateur
 * comme celui d'une tâche programmée, d'un relais, d'un groupe ou d'une messagerie : c'est la frontière
 * par laquelle chaque surface obtient ses collègues IA.
 *
 * L'usage est lu sur l'événement de fin de l'exécution (RUN_FINISHED ou RUN_ERROR), champ `usage`
 * d'AG-UI : le runtime l'y met à la fin normale, et le toolkit le complète quand il manque
 * (`toolkit/src/copilotkit/run-usage.ts`). Un collègue IA sur un agent externe l'y met s'il le
 * mesure. Sans usage, l'exécution est enregistrée comme inconnue.
 *
 * Une exécution d'un collègue IA intégré qui échoue peut arriver ici sans événement de fin : son
 * RUN_ERROR se perd dans tout middleware qui passe par `runNextWithState` d'AG-UI, sauf la
 * validation native du toolkit, qui le garde depuis #322, et ses outils répondus sans navigateur,
 * depuis #344. Le toolkit confie donc aussi l'usage
 * compté à l'erreur qui termine le flux ({@link usageDeLErreur}). Il n'est lu là que si aucune fin
 * vue ici n'a porté d'usage : jamais deux fois.
 *
 * Les événements relayés d'un sous-agent (`subagentRunId`) ne sont pas lus : le sous-agent est
 * construit par la même frontière et enregistre sa propre exécution. Une exécution qui n'a jamais
 * démarré (aucun RUN_STARTED) n'a rien consommé et n'est pas enregistrée, sauf si son erreur porte
 * la trace d’une tentative, même sans mesure (#1045) : une exécution qui échoue avant de rendre la main à la boucle d'événements perd
 * en chemin tous ses événements encore en attente, RUN_STARTED compris.
 *
 * Une écriture qui échoue est journalisée et ne fait jamais échouer le tour.
 */

/** Le plus grand nombre qu'une colonne `integer` de Postgres accepte. */
const ENTIER_MAX = 2_147_483_647;

/**
 * Un nombre de jetons tel qu'il s'écrit en base. Au-delà de ce qu'une colonne `integer` tient (un
 * agent externe qui rend un usage absurde), il est ramené au maximum : refusée, l'écriture aurait
 * perdu toute la ligne, et l'exécution n'aurait laissé aucune trace.
 */
function compte(valeur: unknown): number | null {
  return typeof valeur === "number" &&
    Number.isFinite(valeur) &&
    valeur >= 0 &&
    Number.isSafeInteger(Math.round(valeur))
    ? Math.min(Math.round(valeur), ENTIER_MAX)
    : null;
}

function details(entree: TokenUsage) {
  const jetonsCacheLu = compte(entree.cachedInputTokens);
  const jetonsCacheEcrit = compte(entree.cacheWriteInputTokens);
  const jetonsRaisonnement = compte(entree.reasoningTokens);
  return {
    ...(jetonsCacheLu !== null && { jetonsCacheLu }),
    ...(jetonsCacheEcrit !== null && { jetonsCacheEcrit }),
    ...(jetonsRaisonnement !== null && { jetonsRaisonnement }),
  };
}

/** Une ligne par relevé, même si un modèle ne fournit que ses détails. */
export function lignesDeLExecution(
  base: Pick<LigneConsommation, "userId" | "agentId" | "threadId" | "runId">,
  usage: readonly TokenUsage[],
  partielle = false,
): LigneConsommation[] {
  if (usage.length > 0)
    return usage.map((entree): LigneConsommation => {
      const jetonsEntree = compte(entree.inputTokens);
      const jetonsSortie = compte(entree.outputTokens);
      const mesure = jetonsEntree !== null || jetonsSortie !== null;
      // Distinguer les modèles d'une même fin, y compris les détails sans total.
      const identifier = mesure || usage.length > 1;
      return {
        ...base,
        mesure: mesure ? "mesure" : "inconnu",
        fournisseur: identifier ? (entree.provider ?? null) : null,
        modele: identifier ? (entree.model ?? null) : null,
        jetonsEntree,
        jetonsSortie,
        ...(mesure && {
          mesurePartielle:
            partielle || jetonsEntree === null || jetonsSortie === null,
        }),
        ...details(entree),
      };
    });
  return [
    {
      ...base,
      mesure: "inconnu",
      fournisseur: null,
      modele: null,
      jetonsEntree: null,
      jetonsSortie: null,
    },
  ];
}

function relaye(event: BaseEvent): boolean {
  const id = (event as { subagentRunId?: unknown }).subagentRunId;
  return typeof id === "string" && id.length > 0;
}

function usageDe(event: BaseEvent): TokenUsage[] {
  const usage = (event as { usage?: unknown }).usage;
  if (!Array.isArray(usage)) return [];
  return usage.filter(
    (entree): entree is TokenUsage =>
      typeof entree === "object" && entree !== null,
  );
}

export type EnregistrerConsommation = (
  lignes: LigneConsommation[],
) => Promise<void>;

/**
 * Le middleware d'une personne et d'un collègue IA. `enregistrer` écrit les lignes ; il est appelé
 * une fois, quand l'exécution se termine, de quelque façon qu'elle se termine.
 */
export function middlewareConsommation(
  enregistrer: EnregistrerConsommation,
  personneId: string,
  agentId: string,
): MiddlewareFunction {
  return (input: RunAgentInput, next) => {
    let demarree = false;
    let finMesuree = false;
    const usage: TokenUsage[] = [];
    return next.run(input).pipe(
      tap({
        next: (event) => {
          if (relaye(event)) return;
          if (event.type === EventType.RUN_STARTED) demarree = true;
          // Deux notifications terminales du même tour ont le même relevé.
          if (
            !finMesuree &&
            (event.type === EventType.RUN_FINISHED ||
              event.type === EventType.RUN_ERROR)
          ) {
            const porte = usageDe(event);
            if (porte.length > 0) finMesuree = true;
            usage.push(...porte);
          }
        },
        error: (error: unknown) => {
          // L'usage d'une fin déjà vue ici n'est pas compté une seconde fois.
          if (finMesuree) return;
          const porte = usageDeLErreur(error);
          if (!porte) {
            if (tentativeSansMesure(error)) demarree = true;
            return;
          }
          // Elle a consommé : elle a donc démarré, même si son RUN_STARTED s'est perdu.
          demarree = true;
          usage.push(...porte);
        },
      }),
      finalize(() => {
        // #1186. Stop ou détachement : aucune fin ni erreur n'a forcément
        // traversé le flux. Ne relire que le compteur de cette exécution,
        // sans ajouter ses jetons à ceux que la fin ou l'erreur aurait livrés.
        const compteur = retirerCompteur(input);
        let partielle = false;
        if (compteur) {
          if (compteur.appels > 0) demarree = true;
          if (!usage.length) {
            usage.push(...(usageDuCompteur(compteur) ?? []));
            partielle = compteur.appels > 0;
          } else partielle = incomplet(compteur);
        }
        if (!demarree) return;
        const lignes = lignesDeLExecution(
          {
            userId: personneId,
            agentId,
            threadId: input.threadId || null,
            runId: input.runId || null,
          },
          usage,
          partielle,
        );
        void enregistrer(lignes).catch((error: unknown) =>
          console.error(
            JSON.stringify({
              type: "consommation-ecriture-echouee",
              agentId,
              erreur: error instanceof Error ? error.name : typeof error,
            }),
          ),
        );
      }),
    );
  };
}
