// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#603) : la sonde de la revue de la PR 574, partagée par les tests d'un arrêt entre deux
 * pas du modèle (`arret-entre-deux-pas.test.ts`, `arret-ne-repart-pas.integration.test.ts`).
 *
 * Le vrai runner (`PostgresAgentRunner`, sans base), le vrai lanceur de tour, le vrai `RunBuiltAgent`
 * et un faux modèle. Au premier pas, le modèle demande un clic, qu'exécute l'outil du tour et qui est
 * lent (600 ms dans la sonde, 1,5 s ici, pour garder de la marge sur une CI chargée) ; au pas
 * suivant, il envoie un courriel, comme le ferait une application reliée que l'agent exécute
 * lui-même. Le journal compte ce que le modèle et les outils ont fait.
 */

import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { RunBuiltAgent } from "@openbot/toolkit/copilotkit/agents";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { Observable, type Subscriber } from "rxjs";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../../src/runtime/local-thread-platform";
import type { PostgresAgentRunner } from "../../src/runtime/postgres-agent-runner";

/** Ce que le faux modèle et les outils du tour ont fait. */
export type Journal = {
  /** Les pas du modèle : chaque appel au modèle. */
  pas: number;
  /** Les clics commencés, puis finis. */
  clicsCommences: number;
  clicsFinis: number;
  /** Les saisies faites (l'appel demandé à côté du clic). */
  saisies: number;
  /** Les courriels envoyés. */
  envois: number;
};

export const nouveauJournal = (): Journal => ({
  pas: 0,
  clicsCommences: 0,
  clicsFinis: 0,
  saisies: 0,
  envois: 0,
});

export const DUREE_DU_CLIC_MS = 1_500;

/**
 * Un faux modèle, un pas par run. Premier pas : il demande le clic (et, si `saisie`, une saisie dans
 * le même pas). Pas suivant, une fois le clic répondu : il envoie le courriel lui-même, comme une
 * application reliée, puis répond.
 */
class FauxModele extends AbstractAgent {
  private enCours: Subscriber<BaseEvent> | undefined;
  constructor(
    agentId: string,
    private readonly journal: Journal,
    private readonly saisie: boolean,
  ) {
    super({ agentId });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.enCours = subscriber;
      this.journal.pas += 1;
      const ids = { threadId: input.threadId, runId: input.runId };
      const emit = (event: Record<string, unknown>) =>
        subscriber.next(event as unknown as BaseEvent);
      const appel = (id: string, nom: string, parent: string) => {
        emit({
          type: EventType.TOOL_CALL_START,
          toolCallId: id,
          toolCallName: nom,
          parentMessageId: parent,
        });
        emit({ type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: "{}" });
        emit({ type: EventType.TOOL_CALL_END, toolCallId: id });
      };
      const repondu = new Set(
        input.messages.flatMap((message) =>
          message.role === "tool" ? [message.toolCallId] : [],
        ),
      );
      emit({ type: EventType.RUN_STARTED, ...ids });
      if (!repondu.has(`clic-${input.runId}`)) {
        appel(`clic-${input.runId}`, "computer_click", `pas1-${input.runId}`);
        if (this.saisie)
          appel(
            `saisie-${input.runId}`,
            "computer_type",
            `pas1-${input.runId}`,
          );
      } else {
        const envoi = `envoi-${input.runId}`;
        appel(envoi, "mcp__mail__send", `pas2-${input.runId}`);
        this.journal.envois += 1;
        emit({
          type: EventType.TOOL_CALL_RESULT,
          messageId: `resultat-${envoi}`,
          toolCallId: envoi,
          role: "tool",
          content: '{"sent":true}',
        });
        const texte = `texte-${input.runId}`;
        emit({
          type: EventType.TEXT_MESSAGE_START,
          messageId: texte,
          role: "assistant",
        });
        emit({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: texte,
          delta: "Courriel envoyé.",
        });
        emit({ type: EventType.TEXT_MESSAGE_END, messageId: texte });
      }
      emit({ type: EventType.RUN_FINISHED, ...ids });
      subscriber.complete();
    });
  }
  override abortRun(): void {
    this.enCours?.complete();
    super.abortRun();
  }
}

/** Les outils du tour : le clic, lent, et la saisie, comme l'ordinateur d'un tour sans navigateur. */
function outilsDuTour(journal: Journal): HeadlessTool[] {
  return [
    {
      definition: { name: "computer_click", description: "", parameters: {} },
      execute: async () => {
        journal.clicsCommences += 1;
        await Bun.sleep(DUREE_DU_CLIC_MS);
        journal.clicsFinis += 1;
        return '{"ok":true,"clicked":true}';
      },
    },
    {
      definition: { name: "computer_type", description: "", parameters: {} },
      execute: async () => {
        journal.saisies += 1;
        return '{"ok":true}';
      },
    },
  ];
}

/** Le lanceur de tour de la sonde, sur ce runner, pour ce collègue IA, ce journal. */
export function tourSonde(
  runner: PostgresAgentRunner,
  agentId: string,
  journal: Journal,
  options: {
    turnTimeoutMs?: number;
    abortGraceMs?: number;
    saisie?: boolean;
  } = {},
) {
  return createTurnRunner({
    admission: async ({ signal }) => signal ?? new AbortController().signal,
    intelligence: createLocalThreadPlatform(runner),
    runner: serverRunnerView(runner),
    // Le vrai `RunBuiltAgent`, qui construit le modèle à chaque pas, comme `copilot.ts`.
    buildAgentFor: async () =>
      new RunBuiltAgent(
        { agentId, description: "Collègue IA" },
        new FauxModele(agentId, journal, false),
        async () => new FauxModele(agentId, journal, options.saisie === true),
      ),
    toolsForTurn: async () => outilsDuTour(journal),
    heartbeatMs: 60_000,
    turnTimeoutMs: options.turnTimeoutMs ?? 60_000,
    abortGraceMs: options.abortGraceMs ?? 2_000,
  });
}

export async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}
