// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/components/channels/composer/composer";
import { DecisionCard } from "@/components/decisions/decision-card";
import { authKeys } from "@/lib/auth/queries";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2191) : au clavier dans une conversation. Une touche seule ne répond à une carte que si
 * la personne ne l'a pas coupée (RGAA 12.10), la zone de message montre son focus (10.7) et garde un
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
afterEach(cleanup);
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

function dessiner(choix?: "on" | "off") {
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
      <DecisionCard
        onSubmit={(valeur) => envois.push(valeur)}
        options={REPONSES}
        pickFirst={false}
        title="Créer une tâche programmée"
      />
    </QueryClientProvider>,
  );
  const radio = (name: string) =>
    vue.getByRole("radio", { name }) as HTMLInputElement;
  return {
    envois,
    radio,
    regler: (valeur: "on" | "off") =>
      act(() => client.setQueryData(cle, preferences(valeur))),
  };
}

test("raccourcis coupés : un numéro tapé hors de la carte ne choisit rien, et Entrée n'envoie rien", async () => {
  const { envois, radio } = dessiner("off");
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1{Enter}");
  expect(radio("Autoriser une fois").checked).toBe(false);
  await clavier.keyboard("2{Enter}");
  expect(radio("Refuser").checked).toBe(false);
  expect(envois).toEqual([]);
});

test("raccourcis coupés : depuis la carte, le numéro et Entrée répondent toujours", async () => {
  const { envois, radio } = dessiner("off");
  const clavier = userEvent.setup({ document });
  act(() => radio("Autoriser une fois").focus());
  await clavier.keyboard("2");
  await waitFor(() => expect(radio("Refuser").checked).toBe(true));
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("coupés entre le numéro et Entrée : le choix déjà fait ne part pas", async () => {
  const { envois, regler } = dessiner("on");
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1");
  regler("off");
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual([]);
});

for (const choix of [undefined, "on"] as const)
  test(`raccourcis ${choix ?? "jamais réglés"} : le numéro puis Entrée répondent depuis la page`, async () => {
    const { envois, radio } = dessiner(choix);
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("2");
    await waitFor(() => expect(radio("Refuser").checked).toBe(true));
    await clavier.keyboard("{Enter}");
    expect(envois).toEqual(["deny"]);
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
