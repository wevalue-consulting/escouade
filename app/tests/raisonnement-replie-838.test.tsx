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
import {
  CopilotChatConfigurationProvider,
  CopilotChatMessageView,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { BOT_MESSAGE_VIEW } from "@/components/channels/bot-chat-view";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { chatLabels } from "@/lib/copilot/chat-labels";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#838) : le raisonnement du collègue IA reste replié pendant qu'il arrive. Une seule
 * ligne, « Réflexion… » tant qu'il arrive puis « Raisonnement », avec le chevron des lignes d'outil ;
 * la personne le déroule si elle veut, et ce qu'elle a ouvert ne se referme pas sous ses yeux. Dans
 * une conversation (`TranscriptReasoning`) comme sur la page `/bot` (`BotReasoningMessage`, dans le
 * slot `reasoningMessage` du chat du SDK).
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

const DEBUT = "The person wants the cheapest quote.";
const SUITE = " I compare the three quotes before answering.";
const ANSWER = "Le devis B est le moins cher.";
const SHIMMER = "tool-line-running";

const question: Message = { id: "u1", role: "user", content: "Quel devis ?" };
const reasoning = (text: string): Message => ({
  id: "r1",
  role: "reasoning",
  content: text,
});
const answer: Message = { id: "a1", role: "assistant", content: ANSWER };

function reasoningBlock(container: HTMLElement) {
  return container.querySelector<HTMLDetailsElement>(
    '[data-testid="transcript-reasoning"]',
  );
}

function summaryText(details: HTMLDetailsElement | null) {
  return details?.querySelector("summary")?.textContent?.replace("▸", "");
}

/** Le clic de la personne sur la ligne : happy-dom ouvre ou ferme le `<details>`, comme un navigateur. */
async function clickLine(details: HTMLDetailsElement | null) {
  const summary = details?.querySelector("summary");
  if (!summary) throw new Error("pas de ligne de raisonnement");
  await act(async () => {
    fireEvent.click(summary);
  });
}

/** Le fil d'une conversation, avec ce qu'une ligne d'outil demande autour d'elle. */
function Fil({ busy, messages }: { busy?: boolean; messages: Message[] }) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

/** La page `/bot` : le chat du SDK, avec ses libellés et ce que `bot.tsx` lui passe. */
function Bot({
  running,
  messages,
  view = BOT_MESSAGE_VIEW,
}: {
  running: boolean;
  messages: Message[];
  view?: Partial<typeof BOT_MESSAGE_VIEW>;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <CopilotChatConfigurationProvider
          labels={chatLabels()}
          threadId="fil-838"
        >
          <CopilotChatMessageView
            isRunning={running}
            messages={messages}
            {...view}
          />
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

describe("dans une conversation", () => {
  test("un raisonnement en cours est replié : une seule ligne « Réflexion… », au lieu de son texte", () => {
    const view = render(
      <Fil busy messages={[question, reasoning(DEBUT + SUITE)]} />,
    );
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(false);
    expect(summaryText(details)).toBe("Réflexion…");
    // L'indication « en cours » des lignes d'outil, et le même chevron qu'elles.
    expect(details?.querySelector(`summary .${SHIMMER}`)?.textContent).toBe(
      "Réflexion…",
    );
    expect(
      details?.querySelector("summary .tool-line-chevron")?.textContent,
    ).toBe("▸");
    expect(details?.classList.contains("tool-line")).toBe(true);
    // Une seule ligne dit qu'il travaille : pas la ligne d'attente en plus.
    expect(view.queryByRole("status")).toBeNull();
    // La ligne est le résumé du `<details>`, son premier enfant : le navigateur l'ouvre au clavier
    // (Tab, puis Entrée ou Espace), comme une ligne d'outil.
    expect(details?.firstElementChild?.tagName).toBe("SUMMARY");
  });

  test("la personne l'ouvre pendant qu'il arrive : il reste ouvert pendant que le texte arrive, puis quand la réponse arrive", async () => {
    const view = render(<Fil busy messages={[question, reasoning(DEBUT)]} />);
    await clickLine(reasoningBlock(view.container));
    expect(reasoningBlock(view.container)?.open).toBe(true);

    view.rerender(<Fil busy messages={[question, reasoning(DEBUT + SUITE)]} />);
    expect(reasoningBlock(view.container)?.open).toBe(true);
    expect(reasoningBlock(view.container)?.textContent).toContain(
      DEBUT + SUITE,
    );
    expect(summaryText(reasoningBlock(view.container))).toBe("Réflexion…");

    // Son choix tient pendant le tour : la réponse arrive, rien ne le referme.
    view.rerender(
      <Fil busy messages={[question, reasoning(DEBUT + SUITE), answer]} />,
    );
    expect(reasoningBlock(view.container)?.open).toBe(true);
    expect(summaryText(reasoningBlock(view.container))).toBe("Raisonnement");

    view.rerender(
      <Fil messages={[question, reasoning(DEBUT + SUITE), answer]} />,
    );
    expect(reasoningBlock(view.container)?.open).toBe(true);
  });

  test("refermé par la personne, il reste fermé pendant que le texte arrive", async () => {
    const view = render(<Fil busy messages={[question, reasoning(DEBUT)]} />);
    await clickLine(reasoningBlock(view.container));
    await clickLine(reasoningBlock(view.container));
    expect(reasoningBlock(view.container)?.open).toBe(false);

    view.rerender(<Fil busy messages={[question, reasoning(DEBUT + SUITE)]} />);
    expect(reasoningBlock(view.container)?.open).toBe(false);
  });
});

describe("sur la page `/bot`", () => {
  test("le piège : le repli du SDK, seul, ouvre le raisonnement pendant qu'il arrive", () => {
    // `CopilotChatReasoningMessage` (1.85.0) : un effet l'ouvre à chaque début de flux. Si une montée
    // du SDK change cela, ce test le dit, et `BotReasoningMessage` peut être relu.
    const { reasoningMessage: _escouade, ...sdk } = BOT_MESSAGE_VIEW;
    const view = render(
      <Bot messages={[question, reasoning(DEBUT)]} running view={sdk} />,
    );
    const header = view.getByRole("button", { name: /Réflexion…/ });
    expect(header.getAttribute("aria-expanded")).toBe("true");
  });

  test("un raisonnement en cours est replié : une seule ligne « Réflexion… »", () => {
    const view = render(
      <Bot messages={[question, reasoning(DEBUT + SUITE)]} running />,
    );
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(false);
    expect(summaryText(details)).toBe("Réflexion…");
    expect(details?.querySelector(`summary .${SHIMMER}`)).not.toBeNull();
    // Plus rien du repli du SDK : ni son bouton, ni son texte ouvert.
    expect(view.container.querySelector("[aria-expanded]")).toBeNull();
    // Le texte, replié, passe toujours par le rendu Markdown de l'application (#387).
    expect(details?.textContent).toContain(DEBUT + SUITE);
  });

  test("la personne l'ouvre : il reste ouvert pendant que le texte arrive, puis dit « Raisonnement », sans libellé anglais", async () => {
    const view = render(
      <Bot messages={[question, reasoning(DEBUT)]} running />,
    );
    await clickLine(reasoningBlock(view.container));
    expect(reasoningBlock(view.container)?.open).toBe(true);

    view.rerender(
      <Bot messages={[question, reasoning(DEBUT + SUITE)]} running />,
    );
    expect(reasoningBlock(view.container)?.open).toBe(true);
    expect(reasoningBlock(view.container)?.textContent).toContain(SUITE.trim());

    view.rerender(
      <Bot messages={[question, reasoning(DEBUT + SUITE)]} running={false} />,
    );
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(true);
    expect(summaryText(details)).toBe("Raisonnement");
    expect(details?.querySelector(`.${SHIMMER}`)).toBeNull();
    expect(view.container.textContent).not.toContain("Thought for");
  });

  test("dans l'historique : replié, « Raisonnement »", () => {
    const view = render(
      <Bot messages={[question, reasoning(DEBUT), answer]} running={false} />,
    );
    const details = reasoningBlock(view.container);
    expect(details?.open).toBe(false);
    expect(summaryText(details)).toBe("Raisonnement");
  });

  test("vide : la ligne « Réflexion… » tant qu'il arrive, rien une fois fini", () => {
    const live = render(<Bot messages={[question, reasoning("")]} running />);
    expect(summaryText(reasoningBlock(live.container))).toBe("Réflexion…");
    cleanup();
    const done = render(
      <Bot messages={[question, reasoning(""), answer]} running={false} />,
    );
    expect(reasoningBlock(done.container)).toBeNull();
  });
});
