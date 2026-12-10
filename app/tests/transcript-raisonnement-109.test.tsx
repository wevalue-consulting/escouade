// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { turnsOf } from "@/components/channels/transcript-turns";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#109) : le raisonnement du modèle dans le fil. Le serveur le rend en message `reasoning`
 * d'AG-UI (`server/src/agents/chat-reasoning.ts`). Depuis #838, il est replié même pendant qu'il
 * arrive : une ligne « Réflexion… » à la place de la ligne d'attente, puis « Raisonnement », que la
 * personne déroule si elle veut (`raisonnement-replie-838.test.tsx`).
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  // La langue des tests hérités, comme le demande `preload.ts`.
  setLocale("en");
  GlobalRegistrator.unregister();
});

const REASONING =
  "La personne veut l'offre la moins chère. Je compare les trois devis.";
const ANSWER = "Le devis B est le moins cher.";
const SHIMMER = "tool-line-running";

const user = (id: string, text: string): Message => ({
  id,
  role: "user",
  content: text,
});
const reasoning = (id: string, text: string): Message => ({
  id,
  role: "reasoning",
  content: text,
});
const assistant = (id: string, text: string): Message => ({
  id,
  role: "assistant",
  content: text,
});
const call = (id: string): Message => ({
  id: `appel-${id}`,
  role: "assistant",
  toolCalls: [
    {
      id,
      type: "function",
      function: {
        name: "computer_navigate",
        arguments: '{"url":"https://devis.exemple.fr/"}',
      },
    },
  ],
});

/** Le fil, avec ce qu'une ligne d'outil demande autour d'elle. */
function Fil({ busy, messages }: { busy?: boolean; messages: Message[] }) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

function reasoningBlock(container: HTMLElement) {
  return container.querySelector<HTMLDetailsElement>(
    '[data-testid="transcript-reasoning"]',
  );
}

function summaryText(details: HTMLDetailsElement | null) {
  return details?.querySelector("summary")?.textContent?.replace("▸", "");
}

describe("le raisonnement, projeté dans le fil", () => {
  test("un message `reasoning` devient un élément à sa place, avant la réponse", () => {
    const items = toVisibleChatItems([
      user("u1", "Quel devis ?"),
      reasoning("r1", REASONING),
      assistant("a1", ANSWER),
    ]);
    expect(items.map((item) => item.kind)).toEqual([
      "text",
      "reasoning",
      "text",
    ]);
    expect(items[1]).toEqual({ kind: "reasoning", id: "r1", text: REASONING });
  });

  test("un raisonnement vide, ou dont le contenu n'est pas du texte, n'est pas dessiné", () => {
    const items = toVisibleChatItems([
      user("u1", "Quel devis ?"),
      reasoning("r1", ""),
      { id: "r2", role: "reasoning", content: [] } as unknown as Message,
      assistant("a1", ANSWER),
    ]);
    expect(items.map((item) => item.kind)).toEqual(["text", "text"]);
  });

  test("il n'est ni un tour, ni la réponse d'un tour", () => {
    const turns = turnsOf(
      toVisibleChatItems([
        user("u1", "Quel devis ?"),
        reasoning("r1", REASONING),
        assistant("a1", ANSWER),
      ]),
    );
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ prompt: "Quel devis ?", reply: ANSWER });
  });
});

describe("le raisonnement, dessiné", () => {
  test("pendant qu'il arrive : replié, une ligne « Réflexion… » à la place de la ligne d'attente, et il grandit", () => {
    const question = [user("u1", "Quel devis ?")];
    const view = render(<Fil busy messages={question} />);
    // Rien n'est encore arrivé : la ligne d'attente.
    expect(view.getByRole("status").textContent).toBe("Réflexion…");

    view.rerender(
      <Fil
        busy
        messages={[...question, reasoning("r1", "La personne veut")]}
      />,
    );
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(false);
    expect(summaryText(details)).toBe("Réflexion…");
    expect(
      details
        ?.querySelector("summary span:last-child")
        ?.classList.contains(SHIMMER),
    ).toBe(true);
    // Une seule chose dit qu'il travaille : le raisonnement, plus la ligne d'attente.
    expect(view.queryByRole("status")).toBeNull();

    view.rerender(
      <Fil busy messages={[...question, reasoning("r1", REASONING)]} />,
    );
    // Replié, il grandit dans la page : la personne le trouve entier si elle l'ouvre.
    expect(reasoningBlock(view.container)?.textContent).toContain(REASONING);
    expect(reasoningBlock(view.container)?.open).toBe(false);
  });

  test("la réponse arrive : toujours replié, « Raisonnement », et la réponse en dessous", () => {
    const live = [user("u1", "Quel devis ?"), reasoning("r1", REASONING)];
    const view = render(<Fil busy messages={live} />);
    expect(reasoningBlock(view.container)?.open).toBe(false);

    view.rerender(<Fil busy messages={[...live, assistant("a1", ANSWER)]} />);
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(false);
    expect(summaryText(details)).toBe("Raisonnement");
    expect(
      details?.querySelector(`.${SHIMMER}`),
      "plus rien ne scintille sur un raisonnement fini",
    ).toBeNull();
    // Le raisonnement passe avant la réponse dans le fil.
    const answer = view.container.querySelector('[data-message-id="a1"]');
    expect(answer).not.toBeNull();
    expect(
      details && answer
        ? details.compareDocumentPosition(answer) &
            Node.DOCUMENT_POSITION_FOLLOWING
        : 0,
    ).toBeTruthy();
  });

  test("un appel d'outil arrive : replié aussi", () => {
    const live = [user("u1", "Quel devis ?"), reasoning("r1", REASONING)];
    const view = render(<Fil busy messages={live} />);
    view.rerender(<Fil busy messages={[...live, call("c1")]} />);
    expect(reasoningBlock(view.container)?.open).toBe(false);
  });

  test("le tour s'arrête sur le raisonnement : replié", () => {
    const live = [user("u1", "Quel devis ?"), reasoning("r1", REASONING)];
    const view = render(<Fil busy messages={live} />);
    view.rerender(<Fil busy={false} messages={live} />);
    expect(reasoningBlock(view.container)?.open).toBe(false);
  });

  test("dans l'historique : replié, et la personne peut l'ouvrir", async () => {
    const view = render(
      <Fil
        messages={[
          user("u1", "Quel devis ?"),
          reasoning("r1", REASONING),
          assistant("a1", ANSWER),
        ]}
      />,
    );
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(false);
    expect(summaryText(details)).toBe("Raisonnement");
    // Replié, son texte reste dans la page : la recherche du navigateur le trouve.
    expect(details?.textContent).toContain(REASONING);

    await act(async () => {
      if (!details) return;
      details.open = true;
      fireEvent(details, new Event("toggle"));
    });
    expect(reasoningBlock(view.container)?.open).toBe(true);
  });

  test("deux pas, deux raisonnements : tous deux repliés, seul le dernier, en cours, dit « Réflexion… »", () => {
    const view = render(
      <Fil
        busy
        messages={[
          user("u1", "Quel devis ?"),
          reasoning("r1", "J'ouvre le tableau."),
          call("c1"),
          { id: "t1", role: "tool", toolCallId: "c1", content: "Trois devis." },
          reasoning("r2", "Je compare."),
        ]}
      />,
    );
    const blocks = view.container.querySelectorAll<HTMLDetailsElement>(
      '[data-testid="transcript-reasoning"]',
    );
    expect([...blocks].map((block) => block.open)).toEqual([false, false]);
    expect([...blocks].map((block) => summaryText(block))).toEqual([
      "Raisonnement",
      "Réflexion…",
    ]);
  });
});
