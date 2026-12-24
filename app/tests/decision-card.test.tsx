import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type DecisionAnswer,
  DecisionCard,
  OTHER,
} from "@/components/decisions/decision-card";
import { settleReactWork } from "./settle-react-work";

/**
 * The card a Bot's question and every approval are drawn in: rows with what each does, the first
 * picked, one button named for the pick, 1 to 9 and Enter on the newest waiting card, and a fold
 * into the answer once given.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const OPTIONS = [
  { value: "staging", label: "Staging", description: "Safe, and reversible" },
  { value: "production", label: "Production", description: "Live customers" },
];

function card(
  sent: [string, string][],
  props: { title?: string; answer?: DecisionAnswer; other?: boolean } = {},
) {
  return (
    <DecisionCard
      {...(props.answer ? { answer: props.answer } : {})}
      onSubmit={(value, text) => {
        sent.push([value, text]);
      }}
      options={OPTIONS}
      {...(props.other
        ? { other: { placeholder: "Answer something else…" } }
        : {})}
      title={props.title ?? "Which environment?"}
    />
  );
}

test("each answer is a row with what it does, the first is picked, and the button says it", () => {
  const view = render(card([]));
  const staging = view.getByRole("radio", { name: "Staging" });
  expect((staging as HTMLInputElement).checked).toBe(true);
  expect(staging.getAttribute("aria-describedby")).toBeTruthy();
  expect(view.getByText("Live customers")).toBeTruthy();
  expect(view.getByRole("button", { name: "Staging" })).toBeTruthy();
  expect(view.getByText("Waiting on you")).toBeTruthy();
});

test("a number picks its row and Enter sends it", async () => {
  const sent: [string, string][] = [];
  const view = render(card(sent));
  const user = userEvent.setup({ document });
  await user.keyboard("2");
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Production" })).toBeTruthy(),
  );
  await user.keyboard("{Enter}");
  expect(sent).toEqual([["production", ""]]);
});

test("only the newest waiting card takes the keys", async () => {
  const first: [string, string][] = [];
  const second: [string, string][] = [];
  const view = render(
    <>
      {card(first, { title: "First" })}
      {card(second, { title: "Second" })}
    </>,
  );
  const user = userEvent.setup({ document });
  await user.keyboard("2");
  await user.keyboard("{Enter}");
  expect(first).toEqual([]);
  expect(second).toEqual([["production", ""]]);
  expect(
    (
      within(view.getByRole("group", { name: "First" })).getByRole("radio", {
        name: "Staging",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
});

test("typing elsewhere never picks or sends", async () => {
  const sent: [string, string][] = [];
  const view = render(
    <>
      <textarea aria-label="Message" />
      {card(sent)}
    </>,
  );
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("textbox", { name: "Message" }));
  await user.keyboard("2{Enter}");
  expect(sent).toEqual([]);
  expect(view.getByRole("button", { name: "Staging" })).toBeTruthy();
});

test("the last row takes words instead, and Enter in it sends them", async () => {
  const sent: [string, string][] = [];
  const view = render(card(sent, { other: true }));
  const user = userEvent.setup({ document });
  await user.type(
    view.getByRole("textbox", { name: "Your answer" }),
    "Neither, wait for Monday{Enter}",
  );
  expect(sent).toEqual([[OTHER, "Neither, wait for Monday"]]);
});

/*
 * Modern Web Guidance (« ime-safe-enter-submit ») : en japonais, en chinois ou en coréen, Entrée
 * confirme le caractère en cours de composition. Chromium marque cette pression `isComposing`,
 * WebKit l'envoie avec le code 229. Elle n'envoie pas la réponse, pas plus que le raccourci Entrée
 * de la carte, vers lequel l'évènement remonte.
 */
test("Entrée qui confirme une composition (IME) n'envoie pas la réponse écrite", async () => {
  const sent: [string, string][] = [];
  const view = render(card(sent, { other: true }));
  const field = view.getByRole("textbox", { name: "Your answer" });
  const user = userEvent.setup({ document });
  await user.type(field, "月曜日まで待つ");
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
  expect(sent).toEqual([]);
  fireEvent.keyDown(field, { key: "Enter", keyCode: 13 });
  expect(sent).toEqual([[OTHER, "月曜日まで待つ"]]);
});

test("the words row needs words before it can be sent", async () => {
  const sent: [string, string][] = [];
  const view = render(card(sent, { other: true }));
  const user = userEvent.setup({ document });
  await user.keyboard("3");
  const button = await view.findByRole("button", { name: "Send" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
});

/** Escouade (#1997) : Tab passe par le champ libre entre la réponse cochée et le bouton d'envoi. */
for (const pickFirst of [true, false])
  test(`au clavier, passer par le champ libre garde la réponse cochée (pickFirst : ${pickFirst})`, async () => {
    const sent: [string, string][] = [];
    const view = render(
      <DecisionCard
        onSubmit={(value, text) => sent.push([value, text])}
        options={OPTIONS}
        other={{ placeholder: "Answer something else…" }}
        pickFirst={pickFirst}
        title="Which environment?"
      />,
    );
    const user = userEvent.setup({ document });
    const production = view.getByRole("radio", { name: "Production" });
    production.focus();
    await user.keyboard(" ");
    await user.tab();
    expect(document.activeElement).toBe(
      view.getByRole("textbox", { name: "Your answer" }),
    );
    expect((production as HTMLInputElement).checked).toBe(true);
    // Le champ n'a pas de contour : sa ligne, comme celle d'une réponse, montre où est le focus.
    for (const row of [
      document.activeElement?.parentElement,
      production.closest("label"),
    ])
      expect(row?.className).toContain("has-[:focus-visible]:ring-ring");
    // Rien d'écrit : Entrée dans le champ n'envoie rien.
    await user.keyboard("{Enter}");
    expect(sent).toEqual([]);
    await user.tab();
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Production" }),
    );
    await user.keyboard("{Enter}");
    expect(sent).toEqual([["production", ""]]);
  });

test("au clavier, écrire dans le champ libre choisit cette réponse", async () => {
  const sent: [string, string][] = [];
  const view = render(card(sent, { other: true }));
  const user = userEvent.setup({ document });
  view.getByRole("radio", { name: "Production" }).focus();
  await user.keyboard(" ");
  await user.tab();
  await user.keyboard("neither");
  await user.tab();
  await user.keyboard("{Enter}");
  expect(sent).toEqual([[OTHER, "neither"]]);
});

test("answered, it folds into one line with the answer, and takes no keys", async () => {
  const sent: [string, string][] = [];
  const view = render(
    card(sent, {
      answer: { label: "Answered", choice: "Production", tone: "positive" },
    }),
  );
  expect(view.queryByRole("radio")).toBeNull();
  expect(view.getByText("Answered")).toBeTruthy();
  expect(view.getByText("Production")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.keyboard("1{Enter}");
  expect(sent).toEqual([]);
});

for (const from of ["radio", "button", "page"]) {
  for (const shiftKey of [true, false]) {
    test(`réponse libre depuis ${from} (Maj ${shiftKey}) : le choix précédent ne part pas`, async () => {
      const sent: [string, string][] = [];
      const view = render(card(sent, { other: true }));
      const user = userEvent.setup({ document });
      if (from === "button") view.getByRole("button").focus();
      if (from === "radio") await user.tab();
      for (const key of ["2", "3"]) {
        const digit = { key, code: `Digit${key}`, shiftKey };
        fireEvent.keyDown(document.activeElement!, digit);
        fireEvent.keyUp(document.activeElement!, digit);
      }
      await user.keyboard("{Enter}");
      expect(sent).toEqual([]);
      expect(document.activeElement).toBe(
        view.getByRole("textbox", { name: "Your answer" }),
      );
      await user.keyboard("demain{Enter}");
      expect(sent).toEqual([[OTHER, "demain"]]);
    });
  }
  for (const key of ["0", "4", "9"]) {
    test(`réponse hors plage depuis ${from} : ${key} puis Entrée ne valide rien`, async () => {
      const sent: [string, string][] = [];
      const view = render(card(sent, { other: true }));
      const user = userEvent.setup({ document });
      if (from === "button") view.getByRole("button").focus();
      if (from === "radio") await user.tab();
      await user.keyboard(`1${key}{Enter}`);
      expect(sent).toEqual([]);
      await user.keyboard("2{Enter}");
      expect(sent).toEqual([["production", ""]]);
    });
  }
}

for (const delayed of [false, true])
  for (const words of [false, true])
    for (const shiftKey of [false, true]) {
      test(`une question ne donne pas la main à une autre (arrivée tardive ${delayed}, texte ${words}, Maj ${shiftKey})`, async () => {
        const first: [string, string][] = [];
        const second: [string, string][] = [];
        const pair = (show: boolean) => (
          <>
            {card(first, { title: "Request A", other: true })}
            {show ? card(second, { title: "Request B", other: true }) : null}
          </>
        );
        const view = render(pair(!delayed));
        const user = userEvent.setup({ document });
        if (words) await user.type(view.getAllByRole("textbox")[0]!, "Wait");
        const button = view.getAllByRole("button")[0]!;
        button.focus();
        if (delayed) view.rerender(pair(true));
        expect(document.activeElement).toBe(button);
        const event = { key: "1", code: "Digit1", shiftKey };
        fireEvent.keyDown(button, event);
        fireEvent.keyUp(button, event);
        await user.keyboard("{Enter}");
        expect(second).toEqual([]);
        expect(first).toEqual([]);
      });
    }

test("Entrée globale exige un nouveau chiffre après un changement de carte active", async () => {
  const sent: [string, string][] = [];
  const pair = (show: boolean) => (
    <>
      {card(sent)}
      {show && card([], { title: "Another question" })}
    </>
  );
  const view = render(pair(false));
  const user = userEvent.setup({ document });
  await user.keyboard("2");
  view.rerender(pair(true));
  view.rerender(pair(false));
  await user.keyboard("{Enter}");
  expect(sent).toEqual([]);
  await user.keyboard("1{Enter}");
  expect(sent).toEqual([["staging", ""]]);
});

test("viser une ancienne carte annule le raccourci de la question la plus récente", async () => {
  const sent: [string, string][] = [];
  const pair = (show: boolean) => (
    <>
      {show && card([], { title: "Older question" })}
      {card(sent)}
    </>
  );
  const view = render(pair(true));
  const user = userEvent.setup({ document });
  await user.keyboard("2");
  expect(view.getByRole("button", { name: "Production" })).toBeTruthy();
  view.getAllByRole("radio")[0]!.focus();
  await user.keyboard("1");
  view.rerender(pair(false));
  expect(document.activeElement).toBe(document.body);
  await user.keyboard("{Enter}");
  expect(sent).toEqual([]);
  await user.keyboard("1{Enter}");
  expect(sent).toEqual([["staging", ""]]);
});

test("Entrée maintenue ne confirme pas le choix numérique de la question", async () => {
  const sent: [string, string][] = [];
  render(card(sent));
  const user = userEvent.setup({ document });
  await user.keyboard("2");
  fireEvent.keyDown(document.body, {
    key: "Enter",
    code: "Enter",
    repeat: true,
  });
  fireEvent.keyUp(document.body, { key: "Enter", code: "Enter" });
  expect(sent).toEqual([]);
  await user.keyboard("{Enter}{Enter}");
  expect(sent).toEqual([["production", ""]]);
});

for (const target of ["button", "textbox"] as const) {
  test(`Entrée maintenue sur ${target} ne confirme pas une réponse libre`, async () => {
    const sent: [string, string][] = [];
    const view = render(card(sent, { other: true }));
    const user = userEvent.setup({ document });
    await user.type(view.getByRole("textbox"), "Demain");
    const control = view.getByRole(target);
    control.focus();
    const enter = { key: "Enter", code: "Enter" };
    expect(fireEvent.keyDown(control, { ...enter, repeat: true })).toBe(false);
    fireEvent.keyUp(control, enter);
    expect(sent).toEqual([]);
    await user.keyboard("{Enter}");
    expect(sent).toEqual([[OTHER, "Demain"]]);
  });
}

test("restaurer le focus d'une radio cochée ne suffit pas pour répondre", async () => {
  const sent: [string, string][] = [];
  const view = render(card(sent));
  const user = userEvent.setup({ document });
  const first = view.getByRole("radio", { name: "Staging" });
  first.focus();
  await user.keyboard("{Enter}");
  expect(sent).toEqual([]);
  await user.keyboard("2");
  const second = view.getByRole("radio", { name: "Production", checked: true });
  second.blur();
  second.focus();
  await user.keyboard("{Enter}");
  expect(sent).toEqual([]);
  await user.keyboard("2{Enter}");
  expect(sent).toEqual([["production", ""]]);
});
