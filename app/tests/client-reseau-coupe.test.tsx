// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { client, tryClient } from "@/lib/client";
import { setLocale } from "@/lib/i18n";
import { horlogePressee } from "./horloge-pressee";
import { settleReactWork } from "./settle-react-work";

horlogePressee();

/**
 * Escouade (#1612) : quand le réseau coupe, `fetch` lève une `TypeError` dont le texte est celui du
 * navigateur, en anglais : « Failed to fetch » (Chrome, Edge), « Load failed » (Safari),
 * « NetworkError when attempting to fetch resource. » (Firefox). `client` ne la rattrapait pas, et
 * la centaine d'écrans qui montrent `error.message` l'affichaient telle quelle : la décision d'une
 * carte de validation, Relire, l'accueil, la barre de gauche, les connexions.
 *
 * Le réseau est joué comme le navigateur le joue : `fetch` lève, et `navigator.onLine` dit si le
 * navigateur se sait hors ligne.
 */

const TEXTES_DU_NAVIGATEUR = [
  "Failed to fetch",
  "Load failed",
  "NetworkError when attempting to fetch resource.",
];
const BRUT = /Failed to fetch|Load failed|NetworkError/;

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  network(true);
});
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
}

function coupe(texte = "Failed to fetch") {
  globalThis.fetch = (async () => {
    throw new TypeError(texte);
  }) as unknown as typeof fetch;
}

async function echec(appel: () => Promise<unknown>): Promise<Error> {
  try {
    await appel();
  } catch (error) {
    return error as Error;
  }
  throw new Error("L'appel n'a pas échoué.");
}

for (const texte of TEXTES_DU_NAVIGATEUR)
  test(`une lecture coupée (« ${texte} ») le dit en français, avec ce qui n'a pas été chargé`, async () => {
    coupe(texte);
    const erreur = await echec(() =>
      client("/api/agents", "agents", {
        fallback: "Vos collègues IA n'ont pas pu être chargés.",
      }),
    );
    expect(erreur.message).toBe(
      "Vos collègues IA n'ont pas pu être chargés. Le serveur n'a pas pu être joint. Vérifiez votre connexion, puis réessayez.",
    );
    expect(erreur.message).not.toMatch(BRUT);
    expect(erreur.cause).toBeInstanceOf(TypeError);
  });

test("hors ligne, une lecture coupée dit que la personne est hors ligne", async () => {
  network(false);
  coupe();
  const erreur = await echec(() => client("/api/agents"));
  expect(erreur.message).toBe(
    "Vous êtes hors ligne. Réessayez au retour du réseau.",
  );
});

test("un envoi coupé ne dit pas qu'il a échoué : il dit de vérifier avant de recommencer", async () => {
  coupe("Load failed");
  const erreur = await echec(() =>
    client("/api/approvals/a/decision", {
      method: "POST",
      body: { decision: "deny" },
      fallback: "Votre décision n'a pas pu être enregistrée.",
    }),
  );
  // La demande a pu arriver au serveur avant la coupure : « n'a pas pu être enregistrée » serait
  // peut-être faux, et pousserait à la refaire.
  expect(erreur.message).toBe(
    "La réponse du serveur n'est pas arrivée. Vérifiez votre connexion, puis si le changement a été pris en compte avant de recommencer.",
  );
  network(false);
  const horsLigne = await echec(() => client("/api/x", { method: "DELETE" }));
  expect(horsLigne.message).toBe(
    "Vous êtes hors ligne : la réponse du serveur n'est pas arrivée. Au retour du réseau, vérifiez si le changement a été pris en compte avant de recommencer.",
  );
});

test("tryClient dit la coupure de la même façon", async () => {
  coupe();
  const erreur = await echec(() => tryClient("/api/host-access"));
  expect(erreur.message).not.toMatch(BRUT);
  expect(erreur.message).toContain("Le serveur n'a pas pu être joint.");
});

test("un arrêt demandé reste un arrêt, pas une coupure", async () => {
  const controller = new AbortController();
  globalThis.fetch = (async () => {
    controller.abort();
    throw new DOMException("The operation was aborted.", "AbortError");
  }) as unknown as typeof fetch;
  const erreur = await echec(() =>
    client("/api/x", { signal: controller.signal }),
  );
  expect(erreur).toBeInstanceOf(DOMException);
  expect(erreur.name).toBe("AbortError");
  globalThis.fetch = (async () => {
    throw new DOMException("Délai dépassé", "TimeoutError");
  }) as unknown as typeof fetch;
  const delai = await echec(() => client("/api/x"));
  expect(delai.name).toBe("TimeoutError");
});

test("la décision d'une carte de validation coupée par le réseau se lit en français sur la carte", async () => {
  const demande = {
    id: "notion",
    status: "pending",
    createdAt: "2026-12-07T10:00:00Z",
    action: {
      botId: "assistant",
      effect: "write",
      threadId: "thread-notion",
      toolCallId: "notion-call",
      toolRef: "notion/notion-create-pages",
      scope: "notion",
      args: { title: "Compte rendu" },
      target: null,
      policy: {
        behaviour: "ask",
        source: "default",
        reason: "You asked to review changes before they happen.",
        reasonId: "review_changes",
      },
    },
  };
  const posts: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      posts.push(url);
      throw new TypeError("Failed to fetch");
    }
    if (url === "/api/approvals")
      return Response.json({
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [demande],
        conversationGrants: [],
      });
    if (url.startsWith("/api/agents"))
      return Response.json({
        agents: [{ id: "assistant", name: "Assistant général" }],
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={cache}>
      <InlineApproval approvalId="notion" fallback={null} />
    </QueryClientProvider>,
  );
  await view.findByRole("region", { name: "En attente de votre validation" });
  await userEvent.setup({ document }).keyboard("1{Enter}");
  await waitFor(() => expect(posts).toHaveLength(1));
  const alerte = await view.findByText(
    /La réponse du serveur n'est pas arrivée/,
  );
  expect(alerte.textContent).toContain(
    "Vérifiez votre connexion, puis si le changement a été pris en compte",
  );
  expect(view.container.textContent).not.toMatch(BRUT);
  expect(posts).toEqual(["/api/approvals/notion/decision"]);
});
