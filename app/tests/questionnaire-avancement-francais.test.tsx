// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import {
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#197) : une question en plusieurs parties dit où l'on en est en français. Avant, sous
 * une question en français, la bibliothèque du questionnaire écrivait « Question 1 of 2 », et un
 * lecteur d'écran lisait « Questionnaire progress ». L'anglais reste le sien
 * (`question-parts.test.tsx`).
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const question: WaitingQuestion = {
  id: "q1",
  botId: "assistant",
  threadId: "thread",
  channelId: "c1",
  question: "Deux décisions pour la commission",
  parts: [
    {
      header: "Montant",
      question: "Quel montant proposer ?",
      options: ["Tout", "La moitié"],
    },
    { header: "Date", question: "Pour quelle séance ?" },
  ],
  createdAt: "2026-12-07T10:00:00Z",
};

test("« Question 1 sur 2 », lu de même par un lecteur d'écran, puis « Question 2 sur 2 »", async () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <QuestionNotice
        avatarSeed="assistant"
        botName="Assistant général"
        onAnswered={async () => {}}
        question={question}
      />
    </QueryClientProvider>,
  );

  const avancement = view.getByRole("progressbar", {
    name: "Avancement du questionnaire",
  });
  expect(avancement.textContent).toBe("Question 1 sur 2");
  expect(avancement.getAttribute("aria-valuetext")).toBe("Question 1 sur 2");
  expect(view.queryByText(/ of /)).toBeNull();

  fireEvent.click(view.getByRole("radio", { name: /La moitié/ }));
  fireEvent.click(view.getByRole("button", { name: "Suivant" }));
  await view.findByText("Question 2 sur 2");
  expect(avancement.getAttribute("aria-valuetext")).toBe("Question 2 sur 2");
});
