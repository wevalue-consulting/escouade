// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApprovalBubble } from "@/components/approvals/approval-bubble";
import { Composer } from "@/components/channels/composer/composer";
import {
  CALME_AVANT_TOUCHES_MS,
  DecisionCard,
} from "@/components/decisions/decision-card";
import { authKeys } from "@/lib/auth/queries";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2191) : au clavier dans une conversation. Une touche seule ne répond à une carte que si
 * la personne ne l'a pas coupée (RGAA 12.10) et n'est pas en train de taper, la zone de message montre son focus (10.7) et garde un
 * nom visible (11.1).
 */

const fetchDOrigine = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  // La zone de message demande si la dictée est en place : aucun serveur ici.
  globalThis.fetch = (async () =>
    new Response("{}", { status: 404 })) as unknown as typeof fetch;
});
/** L'heure que lit la carte. Elle n'avance que par `attendre`. */
let heure = 0;
let horloge: { mockRestore: () => void } | undefined;
beforeEach(() => {
  heure = Date.UTC(2026, 11, 24);
  horloge = spyOn(Date, "now").mockImplementation(() => heure);
});
afterEach(() => {
  horloge?.mockRestore();
  cleanup();
});
const attendre = (ms: number) => {
  heure += ms;
};
afterAll(async () => {
  // La langue est commune à tous les fichiers d'une même passe.
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
  globalThis.fetch = fetchDOrigine;
});

const REPONSES = [
  { value: "allow", label: "Autoriser une fois" },
  { value: "deny", label: "Refuser" },
];

/** `cartes` à zéro : la bulle d'aide seule. */
function dessiner(choix?: "on" | "off", cartes = 1) {
  const client = new QueryClient();
  client.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
  });
  const cle = userPreferencesQueryOptions("maya").queryKey;
  const preferences = (valeur?: "on" | "off") => ({
    messageListEmphasis: "thread" as const,
    approvalCardExplained: false,
    narration: null,
    skin: "openbot" as const,
    proactive: "on" as const,
    ...(valeur ? { characterKeyShortcuts: valeur } : {}),
  });
  client.setQueryData(cle, preferences(choix));
  const envois: string[] = [];
  const vue = render(
    <QueryClientProvider client={client}>
      {Array.from({ length: cartes }, (_, rang) => (
        <DecisionCard
          createdAt={new Date(Date.UTC(2026, 11, 1, rang)).toISOString()}
          // biome-ignore lint/suspicious/noArrayIndexKey: des cartes fixes, sans autre identité.
          key={rang}
          onSubmit={(valeur) => envois.push(valeur)}
          options={REPONSES}
          pickFirst={false}
          title={`Créer une tâche programmée ${rang + 1}`}
        />
      ))}
      {cartes === 0 ? (
        <ApprovalBubble
          denyLabel="Refuser"
          id="aide"
          onClose={() => {}}
          options={[]}
        />
      ) : null}
    </QueryClientProvider>,
  );
  const radio = (name: string) =>
    vue.getByRole("radio", { name }) as HTMLInputElement;
  return {
    envois,
    vue,
    radio,
    regler: (valeur: "on" | "off") =>
      act(() => client.setQueryData(cle, preferences(valeur))),
  };
}

test("raccourcis coupés : un numéro tapé hors de la carte ne choisit rien, et Entrée n'envoie rien", async () => {
  const { envois, radio } = dessiner("off");
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1{Enter}");
  expect(radio("Autoriser une fois").checked).toBe(false);
  await clavier.keyboard("2{Enter}");
  expect(radio("Refuser").checked).toBe(false);
  expect(envois).toEqual([]);
});

test("raccourcis coupés : depuis la carte, le numéro et Entrée répondent toujours", async () => {
  const { envois, radio } = dessiner("off");
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  act(() => radio("Autoriser une fois").focus());
  await clavier.keyboard("2");
  await waitFor(() => expect(radio("Refuser").checked).toBe(true));
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("coupés entre le numéro et Entrée : le choix déjà fait ne part pas", async () => {
  const { envois, regler } = dessiner("on");
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1");
  regler("off");
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual([]);
});

for (const choix of [undefined, "on"] as const)
  test(`raccourcis ${choix ?? "jamais réglés"} : le numéro puis Entrée répondent depuis la page`, async () => {
    const { envois, radio } = dessiner(choix);
    attendre(CALME_AVANT_TOUCHES_MS);
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("2");
    await waitFor(() => expect(radio("Refuser").checked).toBe(true));
    await clavier.keyboard("{Enter}");
    expect(envois).toEqual(["deny"]);
  });

test("une demande qui arrive pendant une frappe ne la prend pas pour une réponse", async () => {
  const { envois, radio } = dessiner();
  const clavier = userEvent.setup({ document });
  attendre(CALME_AVANT_TOUCHES_MS - 1);
  await clavier.keyboard("1{Enter}");
  expect(radio("Autoriser une fois").checked).toBe(false);
  // Chaque frappe fait repartir l'attente.
  attendre(CALME_AVANT_TOUCHES_MS - 1);
  await clavier.keyboard("1{Enter}");
  expect(envois).toEqual([]);

  attendre(CALME_AVANT_TOUCHES_MS);
  await clavier.keyboard("2");
  await waitFor(() => expect(radio("Refuser").checked).toBe(true));
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("une rafale commencée après une pause n'est pas une réponse", async () => {
  for (const rafale of [
    "m1{Enter}",
    "merci 1{Enter}",
    "1a{Enter}",
    "1a1{Enter}",
  ]) {
    const { envois } = dessiner();
    const clavier = userEvent.setup({ document });
    attendre(CALME_AVANT_TOUCHES_MS);
    await clavier.keyboard(rafale);
    expect([rafale, envois]).toEqual([rafale, []]);
    cleanup();
  }
});

test("un chiffre pris se corrige aussitôt, et Maj ne compte pas pour une frappe (AZERTY)", async () => {
  const { envois } = dessiner();
  const clavier = userEvent.setup({ document });
  attendre(CALME_AVANT_TOUCHES_MS);
  await clavier.keyboard("{Shift>}1{/Shift}{Shift>}2{/Shift}{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("une carte reprend l'attente quand elle reprend les touches", async () => {
  const envois: string[] = [];
  const carte = (occupee: boolean) => (
    <DecisionCard
      onSubmit={(valeur) => envois.push(valeur)}
      options={REPONSES}
      pickFirst={false}
      submitting={occupee}
      title="Créer une tâche programmée"
    />
  );
  const vue = render(carte(false));
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["deny"]);
  vue.rerender(carte(true));
  vue.rerender(carte(false));
  await clavier.keyboard("1{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("une question d'un collègue IA attend le même calme", async () => {
  const envois: string[] = [];
  render(
    <DecisionCard
      onSubmit={(valeur) => envois.push(valeur)}
      options={REPONSES}
      title="Quelle réponse ?"
    />,
  );
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual([]);
  attendre(CALME_AVANT_TOUCHES_MS);
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("une demande qui prend les touches après une autre attend aussi une seconde de calme", async () => {
  const envois: string[] = [];
  const carte = (titre: string) => (
    <DecisionCard
      key={titre}
      onSubmit={(valeur) => envois.push(`${titre} ${valeur}`)}
      options={REPONSES}
      pickFirst={false}
      title={titre}
    />
  );
  const vue = render(carte("Première"));
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["Première deny"]);

  vue.rerender(carte("Seconde"));
  await clavier.keyboard("1{Enter}");
  expect(envois).toEqual(["Première deny"]);
});

test("depuis la carte, une réponse au clavier n'attend pas", async () => {
  const { envois, radio } = dessiner();
  const clavier = userEvent.setup({ document });
  act(() => radio("Autoriser une fois").focus());
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["deny"]);
});

for (const choix of ["on", "off"] as const)
  test(`deux demandes, raccourcis ${choix} : « 2 » tapé sur le bouton de la plus ancienne ne perd ni le choix ni le focus`, async () => {
    const { envois, vue } = dessiner(choix, 2);
    const clavier = userEvent.setup({ document });
    const [ancienne, recente] = vue.getAllByRole("group");
    if (!ancienne || !recente) throw new Error("deux cartes attendues");
    const refuser = (carte: HTMLElement) =>
      within(carte).getByRole("radio", { name: "Refuser" }) as HTMLInputElement;
    act(() =>
      within(ancienne)
        .getByRole("radio", { name: "Autoriser une fois" })
        .focus(),
    );
    await clavier.keyboard("1");
    act(() => vue.getByRole("button", { name: "Autoriser une fois" }).focus());
    await clavier.keyboard("2");
    // Actifs, le refus va à la plus récente. Coupés, la touche reste à la carte où l'on est.
    const visee = refuser(choix === "on" ? recente : ancienne);
    expect(document.activeElement).toBe(visee);
    expect(refuser(recente).checked).toBe(choix === "on");
    expect(envois).toEqual([]);
  });

test("la bulle d'aide dit d'aller sur la carte quand les raccourcis sont coupés", () => {
  const aide = (choix: "on" | "off") => {
    const { vue } = dessiner(choix, 0);
    const texte = vue.container.textContent ?? "";
    cleanup();
    return texte.includes("allez sur la carte avec Tab");
  };
  expect([aide("on"), aide("off")]).toEqual([false, true]);
});

for (const variante of ["compact", "ample"] as const)
  test(`la zone de message garde un nom visible (${variante})`, () => {
    const vue = render(
      <QueryClientProvider client={new QueryClient()}>
        <Composer compact={variante === "compact"} onSubmit={() => {}} />
      </QueryClientProvider>,
    );
    expect(
      vue.getByRole("textbox", { name: "Message" }).getAttribute("title"),
    ).toBe("Message");
  });

test("la zone de message montre son focus par un contour, gardé en couleurs forcées", () => {
  const css = readFileSync(join(import.meta.dir, "../src/theme.css"), "utf8");
  const regle = css.match(
    /\[data-slot="composer"\]:has\(\[role="textbox"\]:focus\) \{([^}]*)\}/,
  )?.[1];
  expect(regle).toContain("outline: 2px solid var(--ring);");
});
