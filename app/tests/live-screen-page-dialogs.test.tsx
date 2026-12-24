// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/** Escouade (#1970) : l'avis d'une boîte de dialogue de la page, à la personne qui a la main. */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { LiveScreen } from "@/components/computer/live-screen";
import { setLocale } from "@/lib/i18n";

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static latest: SocketDouble | undefined;

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];

  constructor(_url: string) {
    SocketDouble.latest = this;
    queueMicrotask(() => this.onopen?.());
  }

  send(payload: string) {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }

  close() {
    this.readyState = SocketDouble.CLOSED;
    this.onclose?.();
  }
}

let originalWebSocket: typeof WebSocket;

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
  originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
});

afterEach(() => {
  cleanup();
  SocketDouble.latest = undefined;
});

afterAll(() => {
  setLocale("en");
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

async function ecran(driving = true) {
  const vue = render(<LiveScreen computerId="avis" driving={driving} />);
  await waitFor(() => expect(SocketDouble.latest?.onmessage).toBeTruthy());
  const recoit = (dialogs: unknown, reste: object = {}) =>
    act(() =>
      SocketDouble.latest?.onmessage?.({
        data: JSON.stringify({ type: "page-dialogs", dialogs, ...reste }),
      }),
    );
  return {
    vue,
    recoit,
    zone: () => vue.container.querySelector('[role="status"]') as HTMLElement,
    bouton: () => vue.queryByRole("button"),
  };
}

const CONFIRM = { kind: "confirm", text: "Envoyer ?", answer: "cancelled" };

test("« Envoyer ? » : la personne lit que c'est annulé, le texte de la page à part, et quoi faire", async () => {
  const { vue, recoit, zone, bouton } = await ecran();
  // La zone annoncée existe avant l'avis : sinon un lecteur d'écran peut le manquer.
  const avant = zone();
  expect(avant.textContent).toBe("");
  recoit([CONFIRM]);
  expect(zone()).toBe(avant);
  expect(
    [...zone().querySelectorAll("p")].map((each) => each.textContent),
  ).toEqual([
    "La page demandait une confirmation. Elle a reçu « Annuler » : votre action n'est sans doute pas partie. Faites-la dans votre propre navigateur.",
    "Texte de la page : « Envoyer ? »",
  ]);
  // Rien qui réponde à la page : le seul bouton ferme l'avis, et rend le clavier à l'écran.
  expect(vue.queryAllByRole("button")).toHaveLength(1);
  fireEvent.click(bouton() as HTMLElement);
  expect(zone().textContent).toBe("");
  expect(document.activeElement).toBe(vue.container.querySelector("canvas"));
  expect(SocketDouble.latest?.sent).toEqual([]);
});

test("chaque genre de boîte a sa phrase, et un texte vide ne se cite pas", async () => {
  const { recoit, zone } = await ecran();
  recoit([
    { kind: "alert", text: "Enregistré", answer: "closed" },
    { kind: "prompt", text: "Votre nom ?", answer: "cancelled" },
    { kind: "beforeunload", text: "", answer: "left" },
    { kind: "confirm", text: "", answer: "failed" },
  ]);
  const lu = zone().textContent;
  expect(lu).toContain("La page a affiché un message, qui a été fermé.");
  expect(lu).toContain("La page demandait une saisie.");
  expect(lu).toContain("Elle a été quittée");
  expect(lu).toContain("l'ordinateur n'a pas pu y répondre");
  expect(lu?.match(/Texte de la page/g)).toHaveLength(2);
});

test("le texte de la page reste du texte ; en boucle ou mal formé, l'avis reste borné et ne se répète pas", async () => {
  const { recoit, zone } = await ecran();
  recoit([{ ...CONFIRM, text: "<img src=x onerror=alert(1)>" }]);
  expect(zone().querySelector("img")).toBeNull();
  expect(zone().textContent).toContain("<img src=x");
  recoit([null, 3, { kind: "autre", text: "x", answer: "closed" }]);
  recoit("rien");
  recoit([CONFIRM]);
  recoit([{ ...CONFIRM, times: 4 }]);
  expect(zone().textContent?.match(/Envoyer \?/g)).toHaveLength(1);
  for (let tour = 0; tour < 12; tour++)
    recoit([{ ...CONFIRM, text: `n${tour} ${"a".repeat(5_000)}` }]);
  expect(zone().textContent?.match(/Texte de la page/g)).toHaveLength(5);
  expect(zone().textContent?.length).toBeLessThan(5_000);
  expect(zone().textContent).toContain("La page a ouvert d'autres fenêtres.");
});

test("à la personne qui a la main seulement : rien pour qui regarde, et rien ne reste une fois la main rendue", async () => {
  const regarde = await ecran(false);
  regarde.recoit([CONFIRM]);
  expect(regarde.vue.container.textContent).not.toContain("Envoyer");
  regarde.vue.rerender(<LiveScreen computerId="avis" driving />);
  expect(regarde.zone().textContent).toBe("");
  regarde.recoit([CONFIRM]);
  expect(regarde.zone().textContent).toContain("Envoyer ?");
  regarde.vue.rerender(<LiveScreen computerId="avis" driving={false} />);
  regarde.vue.rerender(<LiveScreen computerId="avis" driving />);
  expect(regarde.zone().textContent).toBe("");
});
