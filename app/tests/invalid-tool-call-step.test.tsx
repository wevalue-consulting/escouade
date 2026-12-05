// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { browserStepDetails } from "@/components/channels/browser-activity";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { stepDetails } from "@/components/channels/tool-activity";
import { readOutcome } from "@/lib/computers/activity";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#251) : un appel d'outil d'une application distante, refusé par la validation des
 * entrées avant toute exécution.
 *
 * Relevé avec `notion-create-pages` : le modèle avait placé `parent` dans chaque page, et la
 * conversation montrait à la personne `Error: Invalid input for tool …: Type validation failed: …`,
 * brut et en anglais. Elle lit maintenant une phrase dans sa langue ; le texte exact du runtime reste
 * là, replié sous « Détail technique ». Ce que le modèle en reçoit est vérifié dans
 * `toolkit/tests/invalid-calls.test.ts`, sur le même texte produit par le vrai runtime.
 */

const TOOL = "mcp__notion__notion-create-pages";

/** Ce que le runtime renvoie, mot pour mot : `InvalidToolInputError`, `Error: ` devant. */
const RAW = `Error: Invalid input for tool ${TOOL}: Type validation failed: Value: {"pages":[{"parent":{"page_id":"page-parente"},"properties":{"title":"Compte rendu"}}]}.\nError message: ${JSON.stringify(
  [
    {
      code: "unrecognized_keys",
      keys: ["parent"],
      path: ["pages", 0],
      message: 'Unrecognized key: "parent"',
    },
  ],
  null,
  2,
)}`;

const FRENCH =
  "L'appel à l'outil était mal formé ; le collègue IA corrige et réessaie.";
const ENGLISH =
  "The tool call was malformed; the Bot fixes it and tries again.";

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The line asks whether Escouade is waiting on the person about this call; nothing is.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/approvals")
        return Response.json({
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setLocale("en");
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function call(id: string, name: string, args = "{}") {
  return { id, type: "function" as const, function: { name, arguments: args } };
}

function draw(messages: Message[]) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={false} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const ASK: Message = {
  id: "u1",
  role: "user",
  content: "Crée la page « Compte rendu » sous la page parente.",
};

function lone(result: string): Message[] {
  return [
    ASK,
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [
        call(
          "c1",
          TOOL,
          '{"pages":[{"parent":{"page_id":"page-parente"},"properties":{"title":"Compte rendu"}}]}',
        ),
      ],
    },
    { id: "t1", role: "tool", toolCallId: "c1", content: result },
    { id: "a2", role: "assistant", content: "Je corrige l'appel." },
  ];
}

/**
 * The sentence is drawn outside the technical disclosure, and the runtime's text only inside it,
 * closed. `textContent` reads closed `<details>` too, so where the text sits is what is checked.
 */
function expectSentenceThenFoldedDetail(
  container: HTMLElement,
  sentence: string,
  summary: string,
) {
  const said = [...container.querySelectorAll("p")].find(
    (paragraph) => paragraph.textContent === sentence,
  );
  expect(said).toBeTruthy();

  const raw = [...container.querySelectorAll("pre")].find((block) =>
    block.textContent?.includes('Unrecognized key: \\"parent\\"'),
  );
  expect(raw?.textContent).toBe(RAW.slice("Error: ".length));
  const folded = raw?.closest("details");
  expect(folded?.open).toBe(false);
  expect(folded?.querySelector("summary")?.textContent).toContain(summary);
  // The sentence is not behind that disclosure: opening the step shows it at once.
  expect(said && folded?.contains(said)).toBe(false);

  // Nowhere else: not as the step's body, not with the runtime's `Error: ` in front.
  expect(container.textContent).not.toContain("Error: Invalid input for tool");
  expect(container.textContent?.split("Invalid input for tool").length).toBe(2);
}

test("interface en français : une phrase en français, le détail technique replié, et l'étape n'a pas abouti", async () => {
  setLocale("fr");
  const view = draw(lone(RAW));
  expect(await view.findByText(/, sans succès$/)).toBeTruthy();
  expectSentenceThenFoldedDetail(view.container, FRENCH, "Détail technique");
  expect(view.container.textContent).not.toContain(ENGLISH);
});

test("in English, the same step reads in English", async () => {
  const view = draw(lone(RAW));
  expect(await view.findByText(/, didn't work$/)).toBeTruthy();
  expectSentenceThenFoldedDetail(view.container, ENGLISH, "Technical detail");
  expect(view.container.textContent).not.toContain(FRENCH);
});

test("the runtime's text JSON-encoded in the transcript reads the same", async () => {
  setLocale("fr");
  const view = draw(lone(JSON.stringify(RAW)));
  expect(await view.findByText(/, sans succès$/)).toBeTruthy();
  expectSentenceThenFoldedDetail(view.container, FRENCH, "Détail technique");
});

test("among other steps, the call counts as an issue and opens to the same sentence", async () => {
  setLocale("fr");
  const view = draw([
    ASK,
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [
        call("c1", TOOL, '{"pages":[{"parent":{"page_id":"page-parente"}}]}'),
        call("c2", "list_bots"),
      ],
    },
    { id: "t1", role: "tool", toolCallId: "c1", content: RAW },
    { id: "t2", role: "tool", toolCallId: "c2", content: "Scout: yours" },
    { id: "a2", role: "assistant", content: "Je corrige l'appel." },
  ]);
  expect(await view.findByText("1 problème")).toBeTruthy();
  expectSentenceThenFoldedDetail(view.container, FRENCH, "Détail technique");
});

/**
 * Un outil du navigateur, une action de l'ordinateur : la validation de CopilotKit ne dit pas quel
 * champ (« Invalid arguments for tool … »), mais l'appel est refusé de la même façon.
 */
const COMPUTER_RAW =
  'Error: Invalid input for tool computer_click: Type validation failed: Value: {"element":3}.\nError message: Invalid arguments for tool computer_click';

test("an action on the computer refused the same way reads the same sentence, on its line and in the Activity pane", () => {
  setLocale("fr");
  expect(readOutcome(COMPUTER_RAW)).toEqual({ ok: false, reason: FRENCH });
  const step = {
    kind: "tool" as const,
    id: "c1",
    toolCall: call("c1", "computer_click", '{"element":3}'),
    result: COMPUTER_RAW,
  };
  expect(browserStepDetails(step)).toMatchObject({
    failed: true,
    reason: FRENCH,
  });
  expect(stepDetails(step)).toMatchObject({ failed: true, reason: FRENCH });
  setLocale("en");
  expect(readOutcome(COMPUTER_RAW)).toEqual({ ok: false, reason: ENGLISH });
});

test("any other answer that starts with Error is still the tool's own words", async () => {
  setLocale("fr");
  const view = draw(lone("Error: the page did not load."));
  expect(await view.findByText("Error: the page did not load.")).toBeTruthy();
  expect(view.container.textContent).not.toContain(FRENCH);
});
