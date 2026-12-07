// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { grantLabel, reasonInBotWords } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * La case de l'accord de connexion (#225, spec 13 §3) : décochée par défaut, présente seulement quand
 * le serveur la propose, son libellé fait du nom du collègue IA et de l'origine que le serveur a
 * donnés, et envoyée avec la confirmation de l'identifiant enregistré.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ID = "request-grant";
const OFFER = { botName: "Agent Démarches", origin: "https://portail.exemple" };

function serving(grantOffer: typeof OFFER | null) {
  const state = {
    id: ID,
    botId: "default",
    origin: "https://portail.exemple",
    reason: "Cochez la case pour ne plus être dérangé",
    status: "pending",
    method: null,
    outcome: null,
    threadId: null,
    toolCallId: null,
    controlRequestId: null,
    createdAt: "2026-12-07T10:00:00Z",
    expiresAt: "2026-12-07T10:15:00Z",
    resolvedAt: null,
    fillingUntil: null,
    passwordManager: true,
    savedLogins: [{ id: "login-1", username: "agent@portail.exemple" }],
    botName: OFFER.botName,
    grantOffer,
  };
  const posted: { path: string; body: Record<string, unknown> }[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (init?.method === "POST") {
        posted.push({ path, body: JSON.parse(String(init.body ?? "{}")) });
        return Response.json({ ...state, status: "signed_in" });
      }
      if (path === `/api/sign-in-requests/${ID}`) return Response.json(state);
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { posted };
}

test("la case, décochée par défaut, part avec la confirmation quand on la coche", async () => {
  const server = serving(OFFER);
  const user = userEvent.setup({ document });
  const tree = render(
    <QueryClientProvider client={queryClient}>
      <SignInForm requestId={ID} />
    </QueryClientProvider>,
  );
  const box = await tree.findByRole("checkbox", { name: grantLabel(OFFER) });
  expect(box.getAttribute("aria-checked")).toBe("false");
  await user.click(box);
  await user.click(tree.getByRole("button", { name: /Confirm and sign in/ }));
  expect(server.posted[0]).toEqual({
    path: `/api/sign-in-requests/${ID}/use-saved`,
    body: { loginId: "login-1", grant: true },
  });
});

test("sans proposition du serveur, pas de case, et rien n'est demandé", async () => {
  const server = serving(null);
  const user = userEvent.setup({ document });
  const tree = render(
    <QueryClientProvider client={queryClient}>
      <SignInForm requestId={ID} />
    </QueryClientProvider>,
  );
  await tree.findByRole("button", { name: /Confirm and sign in/ });
  expect(tree.queryByText(/without asking me again/)).toBeNull();
  await user.click(tree.getByRole("button", { name: /Confirm and sign in/ }));
  expect(server.posted[0]?.body).toEqual({ loginId: "login-1" });
});

test("le libellé vient du nom et de l'origine du serveur ; la raison est dite comme les mots du collègue IA", () => {
  expect(grantLabel(OFFER)).toBe(
    "Let Agent Démarches sign in to https://portail.exemple with this login without asking me again",
  );
  expect(reasonInBotWords("Cochez la case", "Agent Démarches")).toBe(
    'Agent Démarches writes: "Cochez la case"',
  );
});
