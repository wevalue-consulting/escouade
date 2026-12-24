// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApprovalCard, ChoiceCard } from "@/components/gallery/decisions";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { horlogePressee } from "./horloge-pressee";
import { settleReactWork } from "./settle-react-work";

horlogePressee();

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function gallery() {
  const answers: unknown[] = [];
  const respond = async (value: unknown) => {
    answers.push(value);
  };
  const question = (
    <ChoiceCard
      key="transmettre"
      status="executing"
      result={undefined}
      respond={respond}
      args={{
        title: "Transmettre ?",
        options: [
          { id: "no", label: "Ne pas transmettre" },
          { id: "yes", label: "Transmettre" },
        ],
      }}
    />
  );
  const approval = (title: string, ready = true) => (
    <ApprovalCard
      key={title}
      args={{ title, summary: "Confirmer.", approveLabel: "Valider" }}
      result={undefined}
      {...(ready
        ? ({ status: "executing", respond } as const)
        : ({ status: "inProgress", respond: undefined } as const))}
    />
  );
  const refund = approval("Rembourser ?");
  const thread = (...cards: React.ReactNode[]) => (
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport tabIndex={0}>
          <MessageScrollerContent>{cards}</MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>
  );
  return { answers, question, refund, approval, thread };
}

for (const shiftKey of [false, true]) {
  const digit = { key: "1", code: "Digit1", shiftKey };
  for (const from of ["document", "Messages"]) {
    for (const delayed of [false, true]) {
      test(`validation sans date depuis ${from} (arrivée tardive ${delayed}, Maj ${shiftKey})`, async () => {
        const { answers, question, approval, refund, thread } = gallery();
        const view = render(
          thread(approval("Rembourser ?", !delayed), question),
        );
        const user = userEvent.setup({ document });
        if (from === "Messages") await user.tab();
        const source =
          from === "Messages"
            ? view.getByRole("region", { name: from })
            : document.body;
        if (delayed) view.rerender(thread(refund, question));
        expect(document.activeElement).toBe(source);
        fireEvent.keyDown(source, digit);
        fireEvent.keyUp(document.activeElement!, digit);
        await user.keyboard("{Enter}");
        expect(answers).toEqual([]);
        expect(document.activeElement).toBe(source);
        expect(
          view.getByRole("radio", { name: "Valider", checked: false }),
        ).toBeTruthy();

        // Un choix local reste possible même après inversion des deux cartes.
        view.rerender(thread(question, refund));
        const radio = view.getByRole("radio", { name: "Ne pas transmettre" });
        radio.focus();
        fireEvent.keyDown(radio, digit);
        fireEvent.keyUp(radio, digit);
        await user.keyboard("{Enter}");
        expect(answers).toEqual([
          { choice: "no", label: "Ne pas transmettre" },
        ]);
      });
    }
  }

  test(`validation explicite au clavier parmi deux cartes sans date (Maj ${shiftKey})`, async () => {
    const { answers, question, refund, thread } = gallery();
    const view = render(thread(refund, question));
    const user = userEvent.setup({ document });
    await user.tab();
    await user.tab();
    const radio = view.getByRole("radio", { name: "Valider" });
    expect(document.activeElement).toBe(radio);
    fireEvent.keyDown(radio, digit);
    fireEvent.keyUp(radio, digit);
    await user.keyboard("{Enter}");
    expect(answers).toEqual([{ decision: "approved" }]);
  });

  test(`deux validations sans date, puis une seule pendant la frappe (Maj ${shiftKey})`, async () => {
    const { answers, refund, approval, thread } = gallery();
    const view = render(thread(approval("Partager ?"), refund));
    const user = userEvent.setup({ document });
    fireEvent.keyDown(document.body, digit);
    expect(view.queryByRole("radio", { checked: true })).toBeNull();
    view.rerender(thread(refund));
    fireEvent.keyDown(document.body, { ...digit, repeat: true });
    fireEvent.keyUp(document.body, digit);
    await user.keyboard("{Enter}");
    expect(answers).toEqual([]);
    await user.keyboard("2{Enter}");
    expect(answers).toEqual([{ decision: "declined" }]);
  });
}

test("le clic et la réponse libre restent propres à chaque carte sans date", async () => {
  const { answers, question, refund, thread } = gallery();
  const view = render(thread(refund, question));
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("radio", { name: "Valider" }));
  await user.click(view.getByRole("button", { name: "Valider" }));
  await user.type(
    within(view.getByRole("group", { name: "Transmettre ?" })).getByRole(
      "textbox",
    ),
    "Attendre 1 jour{Enter}",
  );
  expect(answers).toEqual([
    { decision: "approved" },
    { answer: "Attendre 1 jour" },
  ]);
});

for (const ajout of [true, false]) {
  for (const clavier of [true, false]) {
    for (const bouton of [true, false]) {
      test(`#1107 : la saisie reste active quand une question ${ajout ? "arrive" : "disparaît"} (clavier ${clavier}, bouton ${bouton})`, async () => {
        const { answers, question, refund, thread } = gallery();
        const view = render(ajout ? thread(refund) : thread(refund, question));
        const user = userEvent.setup({ document });
        const card = within(view.getByRole("group", { name: "Rembourser ?" }));
        const box = card.getByRole("textbox");
        await user.type(box, "Attendre 1 jour");
        if (bouton) await user.tab();
        const cible = bouton ? view.getByRole("button", { name: "Send" }) : box;
        expect(document.activeElement).toBe(cible);
        view.rerender(ajout ? thread(refund, question) : thread(refund));
        expect(document.activeElement).toBe(cible);
        expect(answers).toEqual([]);
        if (clavier) await user.keyboard("{Enter}");
        else await user.click(view.getByRole("button", { name: "Send" }));
        expect(answers).toEqual([
          { decision: "other", note: "Attendre 1 jour" },
        ]);
      });
    }
  }
}
