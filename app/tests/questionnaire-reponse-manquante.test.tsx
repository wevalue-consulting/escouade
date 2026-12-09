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
 * Escouade (#602) : passer à la suite d'une question sans y répondre le dit dans la langue de
 * l'interface. Avant, sous une question en français, cliquer sur « Suivant » sans répondre affichait
 * le texte de la bibliothèque du questionnaire, « Choose an answer to continue. ». L'anglais reste le
 * sien, mot pour mot.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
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

function afficher(asked: WaitingQuestion) {
  const sent: string[] = [];
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <QuestionNotice
        avatarSeed="assistant"
        botName="Assistant général"
        onAnswered={async (answer) => {
          sent.push(answer);
        }}
        question={asked}
      />
    </QueryClientProvider>,
  );
  return { view, sent };
}

test("en français, « Suivant » sans réponse dit que la question attend une réponse", async () => {
  setLocale("fr");
  const { view } = afficher(question);
  expect(view.queryByRole("alert")).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Suivant" }));

  const alerte = await view.findByRole("alert");
  expect(alerte.textContent).toBe(
    "Cette question attend une réponse. Répondez-y pour continuer.",
  );
  expect(view.queryByText(/Choose an answer/)).toBeNull();
  expect(view.getByText("Question 1 sur 2")).toBeTruthy();
});

test("en français, la dernière question sans réponse le dit aussi, et rien ne part", async () => {
  setLocale("fr");
  const { view, sent } = afficher({
    ...question,
    parts: [{ header: "Date", question: "Pour quelle séance ?" }],
  });

  fireEvent.click(view.getByRole("button", { name: "Envoyer la réponse" }));

  const alerte = await view.findByRole("alert");
  expect(alerte.textContent).toBe(
    "Cette question attend une réponse. Répondez-y pour continuer.",
  );
  expect(sent).toEqual([]);
});

test("en anglais, le texte reste celui de la bibliothèque", async () => {
  setLocale("en");
  const { view } = afficher(question);

  fireEvent.click(view.getByRole("button", { name: "Next" }));

  const alerte = await view.findByRole("alert");
  expect(alerte.textContent).toBe("Choose an answer to continue.");
});
