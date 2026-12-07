// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type AbstractAgent,
  type BaseEvent,
  EventType,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { COMPUTER_TOOL_PREFIX } from "@openbot/shared/unanswered-calls";
import { Observable } from "rxjs";
import {
  maybeRunAnswerFor,
  maybeRunAnswerId,
  unansweredCallMayHaveActed,
} from "./history-sanitize";

/**
 * Escouade (#535) : le tour sans navigateur arrêté répond lui-même à ses appels en cours, dans son
 * propre flux, avant de finir.
 *
 * LE CAS. Un tour du serveur (routine, tâche, relais, consultation, sous-agent) s'arrête : son
 * délai, une pause, une annulation, un verrou perdu, ou le Stop d'une personne. Un appel que l'agent
 * exécute lui-même (une écriture d'application, un relais, un sous-agent, un souvenir) est peut-être
 * déjà parti : l'arrêt ferme le flux de l'agent sans l'attendre (`NativeApprovalMiddleware`), et
 * l'appel va peut-être à son terme. Sa réponse n'arrive pas.
 *
 * CE QUI SE PASSAIT (mesuré pour #535). Le runtime clôt le run par `finalizeRunEvents`, qui ajoute
 * aux ÉVÉNEMENTS du run sa propre réponse à l'appel ouvert, « Run stopped by user »
 * (`stop_requested`) ; l'instantané des messages, lui, n'en a aucune. Un onglet qui ouvre la
 * conversation la rejoue par ses événements : il tenait l'appel répondu « arrêté », la réparation du
 * navigateur ne passait pas, et le collègue IA pouvait refaire l'action. Avec les outils du tour
 * (`HeadlessToolsMiddleware`), le run finit par un RUN_ERROR et l'onglet tient l'appel sans
 * réponse : il le réparait sans savoir que le serveur l'avait lancé. Compléter le seul instantané
 * ne suffisait pas : un onglet ne le lit pas pour un appel qu'il croit répondu.
 *
 * CE QUI SE PASSE. Quand le flux de l'agent finit (son événement terminal, sa fin ou son erreur)
 * et que le tour a demandé l'arrêt, ce middleware émet d'abord une réponse à chaque appel retenu,
 * puis laisse passer la fin. Un seul flux la porte : les onglets qui suivent le tour en direct, les
 * événements enregistrés (rejoués à l'ouverture), l'instantané et la base. `finalizeRunEvents` voit
 * la réponse et n'ajoute plus la sienne. L'identifiant est celui qu'écrit déjà le tour sans
 * navigateur suivant (`maybeRunAnswerId`), et le texte, sa règle (`maybeRunAnswerFor`) : relue, la
 * conversation a l'appel répondu, et rien n'est ajouté deux fois.
 *
 * UN APPEL EST RETENU s'il a été ouvert et fermé dans ce flux (TOOL_CALL_START, TOOL_CALL_END), n'y
 * a reçu aucune réponse, a pu agir (`unansweredCallMayHaveActed`), et n'est pas exécuté hors de
 * l'agent. Hors de l'agent : un outil offert dans l'entrée du run (`input.tools`), un outil des
 * middlewares du tour (`horsAgent`) ou une action d'ordinateur. Un middleware ne les lance qu'à la
 * fin du pas de l'agent, si bien qu'un pas coupé ne les a pas lancés ; et un arrêt n'atteint pas
 * celui qu'il exécute : l'outil va à son terme et sa réponse arrive. « Peut-être exécuté » serait
 * faux pour eux.
 *
 * RIEN POUR UN RUN QUI ATTEND quelqu'un (`openbot.headless.waiting`, ou une interruption) : la
 * réponse de l'étape viendra de la reprise, et les étapes demandées à côté y sont répondues
 * (`notRunBeside`). Rien non plus pour un run qui n'a pas été arrêté, ni pour un run du navigateur,
 * qui n'a pas ce middleware et répare ses propres appels.
 *
 * LE VERROU. Rien n'est attendu : les réponses sont calculées d'un trait, dans un `try/catch`, et
 * la fin passe telle quelle si le calcul échoue. Le `finally` de `run-turn.ts` qui rend le verrou
 * ne change pas.
 */
export class AppelsEnCoursMiddleware extends Middleware {
  constructor(
    private readonly options: {
      /** Vrai dès que le tour a demandé l'arrêt de ce run (son délai, une pause, un Stop…). */
      arretDemande: () => boolean;
      /** Les outils que les middlewares du tour exécutent, hors de l'agent. */
      horsAgent: ReadonlySet<string>;
    },
  ) {
    super();
  }

  run(input: RunAgentInput, next: AbstractAgent): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const offerts = new Set(input.tools.map((tool) => tool.name));
      /** Les appels ouverts dans ce flux, dans l'ordre, avec leur nom. */
      const ouverts = new Map<string, string>();
      const fermes = new Set<string>();
      const repondus = new Set<string>();
      let attend = false;
      let fini = false;

      const horsAgent = (nom: string) =>
        offerts.has(nom) ||
        this.options.horsAgent.has(nom) ||
        nom.startsWith(COMPUTER_TOOL_PREFIX);

      /** Les réponses du tour arrêté, une fois, avant sa fin ; rien si le calcul échoue. */
      const repondre = () => {
        if (fini) return;
        fini = true;
        let reponses: BaseEvent[] = [];
        try {
          if (attend || !this.options.arretDemande()) return;
          reponses = [...ouverts]
            .filter(
              ([id, nom]) =>
                fermes.has(id) &&
                !repondus.has(id) &&
                !horsAgent(nom) &&
                unansweredCallMayHaveActed(nom, { serverRunsComputer: true }),
            )
            .map(
              ([id, nom]) =>
                ({
                  type: EventType.TOOL_CALL_RESULT,
                  messageId: maybeRunAnswerId(id),
                  toolCallId: id,
                  role: "tool",
                  content: maybeRunAnswerFor(nom, { serverRunsComputer: true }),
                }) as BaseEvent,
            );
        } catch {
          // Le tour finit comme avant : la relecture du fil et le navigateur répondent à l'appel.
          return;
        }
        for (const reponse of reponses) subscriber.next(reponse);
      };

      const subscription = this.runNext(input, next).subscribe({
        next: (event) => {
          const { toolCallId } = event as { toolCallId?: unknown };
          if (
            event.type === EventType.TOOL_CALL_START &&
            typeof toolCallId === "string"
          ) {
            const { toolCallName } = event as { toolCallName?: unknown };
            if (!ouverts.has(toolCallId))
              ouverts.set(
                toolCallId,
                typeof toolCallName === "string" ? toolCallName : "",
              );
          } else if (
            event.type === EventType.TOOL_CALL_END &&
            typeof toolCallId === "string"
          ) {
            fermes.add(toolCallId);
          } else if (
            event.type === EventType.TOOL_CALL_RESULT &&
            typeof toolCallId === "string"
          ) {
            repondus.add(toolCallId);
          } else if (
            event.type === EventType.CUSTOM &&
            (event as { name?: unknown }).name === "openbot.headless.waiting"
          ) {
            attend = true;
          } else if (
            event.type === EventType.RUN_FINISHED ||
            event.type === EventType.RUN_ERROR
          ) {
            const { outcome } = event as { outcome?: { type?: unknown } };
            if (outcome?.type === "interrupt") attend = true;
            repondre();
          }
          subscriber.next(event);
        },
        error: (error: unknown) => {
          repondre();
          subscriber.error(error);
        },
        complete: () => {
          repondre();
          subscriber.complete();
        },
      });
      return () => subscription.unsubscribe();
    });
  }
}
