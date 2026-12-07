// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  COMPUTER_MAYBE_RUN,
  MAYBE_RUN,
  UNANSWERED,
} from "@openbot/shared/approval-outcomes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import {
  CommandCard,
  codingOutcome,
} from "../src/components/channels/coding-tool-cards";
import { stepDetails } from "../src/components/channels/tool-activity";
import { commandStatus } from "../src/components/computer/terminal-block";
import { setLocale } from "../src/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#454) : une étape réparée, à l'écran.
 *
 * Au message suivant, le navigateur répond à un appel resté sans réponse : « Not run: … » ou, pour
 * un appel qui a pu écrire, « Maybe run: … » (PR 436). L'étape montrait cette réponse telle quelle,
 * écrite pour le collègue IA, en anglais, et sans statut : elle se lisait comme faite. Elle dit
 * maintenant à la personne, dans sa langue, ce qu'on en sait, avec un statut.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function line(name: string, result: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerToolLine args="{}" name={name} result={result} />
    </QueryClientProvider>,
  );
}

function step(
  name: string,
  result: string,
): Extract<VisibleChatItem, { kind: "tool" }> {
  return {
    kind: "tool",
    id: "c1",
    toolCall: {
      id: "c1",
      type: "function",
      function: { name, arguments: '{"command":"ls"}' },
    },
    result,
  };
}

test("une écriture d'application réparée se lit « peut-être faite », en français", () => {
  const text = line("mcp__agenda__create_event", MAYBE_RUN).container
    .textContent;
  expect(text).toContain("peut-être fait");
  expect(text).toContain("Peut-être exécuté. Aucun résultat n'est revenu");
  expect(text).not.toContain("Maybe run");
  expect(text).not.toContain("Check whether");
});

test("une lecture réparée se lit « non exécutée », raison comprise, en français", () => {
  const text = line("mcp__agenda__list_events", UNANSWERED).container
    .textContent;
  expect(text).toContain("non exécuté");
  expect(text).toContain(
    "Non exécuté : aucun résultat n'est revenu pour cet appel avant que la conversation ne continue.",
  );
  expect(text).not.toContain("Not run");
  expect(text).not.toContain("no result came back");
});

test("l'étape dépliée dit son statut et la phrase de la personne", () => {
  const ecriture = stepDetails(step("mcp__agenda__create_event", MAYBE_RUN));
  expect(ecriture.unfinished).toBe("maybe-run");
  expect(ecriture.failed).toBe(false);
  expect(ecriture.output).toStartWith("Peut-être exécuté.");
  const lecture = stepDetails(step("host_read_file", UNANSWERED));
  expect(lecture.unfinished).toBe("not-run");
  expect(lecture.output).toStartWith("Non exécuté : aucun résultat");
});

test("une commande du harnais réparée dit « peut-être fait », pas la phrase anglaise", () => {
  const outcome = codingOutcome(MAYBE_RUN, false);
  expect(outcome.state).toBe("maybe-run");
  expect(outcome.text).toStartWith("Peut-être exécuté.");
  const text = render(<CommandCard command="rm -rf build" outcome={outcome} />)
    .container.textContent;
  expect(text).toContain("Peut-être fait");
  expect(text).not.toContain("Maybe run");
  expect(stepDetails(step("Bash", MAYBE_RUN)).unfinished).toBe("maybe-run");
});

test("une commande d'ordinateur arrêtée en route n'est ni « non exécutée » ni « sans succès »", () => {
  expect(
    commandStatus({ running: false, failed: false, maybeDone: true }),
  ).toEqual({ state: "maybe-done" });
  // La phrase du collègue IA n'est pas celle de la personne.
  expect(COMPUTER_MAYBE_RUN).toStartWith("Maybe run: ");
});
