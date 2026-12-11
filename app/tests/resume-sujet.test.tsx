// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  CARRIED_SUMMARY_HEADER,
  type CarriedSummaryWire,
  carriedSummaryId,
  carriedSummaryText,
} from "@openbot/shared/resume-sujet";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  CarryingPreviousTopic,
  summaryAbsentNotice,
} from "@/components/channels/carried-summary";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { isPersonSentMessage } from "@/components/channels/transcript-turns";
import { carrySummaryMutationOptions } from "@/lib/channels/mutations";
import { carryFailedQueryOptions, channelKeys } from "@/lib/channels/queries";
import { startWithModel } from "@/lib/channels/start";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#507, spec 15 §4) : le résumé du sujet précédent, tel que la personne le voit. En tête du
 * sujet, « Repris du sujet précédent », replié, avec le lien vers le sujet d'où il vient et Retirer ;
 * jamais comme son message. « Reprise du sujet précédent… » pendant l'appel au modèle, et le sujet
 * qui commence sans résumé le dit.
 */

const SUJET = "sujet-2";
const SOURCE = "sujet-1";
const TEXTE = "La personne préparait la note budgétaire 2027.";

const summaryMessage = (outside = false, removed = false): Message => ({
  id: carriedSummaryId(SUJET),
  role: "user",
  content: carriedSummaryText({ text: TEXTE, outside, removed }),
});

function wire(overrides: Partial<CarriedSummaryWire> = {}): CarriedSummaryWire {
  return {
    state: "carried",
    reason: null,
    outside: false,
    removed: false,
    source: { id: SOURCE, title: "Note budgétaire", deleted: false },
    message: {
      id: carriedSummaryId(SUJET),
      role: "user",
      content: String(summaryMessage().content),
    },
    createdAt: "2026-12-10T09:00:00.000Z",
    ...overrides,
  };
}

/** Ce que le serveur garde, et les retraits demandés. */
let kept: CarriedSummaryWire | null = null;
let removals: string[] = [];
/** Comment répond l'appel qui porte le résumé. */
let carrying: "ok" | "500" | "network" = "ok";
const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method = init?.method ?? "GET";
      if (url.pathname === `/api/channels/${SUJET}/summary/remove`) {
        removals.push(method);
        kept = kept ? { ...kept, removed: true } : kept;
        return Response.json({ summary: kept });
      }
      if (
        url.pathname === `/api/channels/${SUJET}/summary` &&
        method === "POST"
      ) {
        if (carrying === "network") throw new TypeError("Failed to fetch");
        if (carrying === "500")
          return Response.json({ error: "Internal error" }, { status: 500 });
        return Response.json({ summary: kept });
      }
      if (url.pathname === `/api/channels/${SUJET}/summary`)
        return Response.json({ summary: kept });
      return Response.json({ error: "non servi" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

beforeEach(() => {
  queryClient.clear();
});

afterEach(() => {
  cleanup();
  kept = null;
  removals = [];
  carrying = "ok";
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setLocale("en");
  GlobalRegistrator.unregister();
});

function onScreen(content: () => ReactNode) {
  const root = createRootRoute({ component: content });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

const transcriptOf = (messages: Message[]) => () => (
  <ChatTranscript messages={messages} restoring={false} />
);

describe("le résumé en tête du sujet", () => {
  test("se dessine replié, repris du sujet précédent, et non comme un message de la personne", async () => {
    kept = wire();
    const { view } = onScreen(
      transcriptOf([
        summaryMessage(),
        { id: "u1", role: "user", content: "Reprenons." },
        { id: "a1", role: "assistant", content: "Bien sûr." },
      ]),
    );
    const titre = await view.findByText("Repris du sujet précédent");
    const details = titre.closest("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain(TEXTE);
    // L'en-tête lu par le modèle n'est jamais montré, ni la bulle de la personne.
    expect(view.container.textContent).not.toContain(CARRIED_SUMMARY_HEADER);
    const bulles = [
      ...view.container.querySelectorAll(".conversation-person-message"),
    ].map((bulle) => bulle.textContent);
    expect(bulles).toEqual(["Reprenons."]);
  });

  test("avec le lien vers le sujet d'où il vient, et Retirer, qui le retire des tours suivants", async () => {
    kept = wire();
    const { view, user } = onScreen(transcriptOf([summaryMessage()]));
    const lien = await view.findByRole("link", {
      name: "Sujet précédent : Note budgétaire",
    });
    expect(lien.getAttribute("href")).toBe(`/channel/${SOURCE}`);
    await user.click(view.getByRole("button", { name: "Retirer" }));
    expect(removals).toEqual(["POST"]);
    await view.findByText(
      "Vous avez retiré ce résumé. Votre collègue IA ne le reçoit plus.",
    );
    expect(view.queryByRole("button", { name: "Retirer" })).toBeNull();
    expect(view.container.textContent).not.toContain(TEXTE);
  });

  test("un onglet resté ouvert montre le résumé retiré, comme le serveur le garde", async () => {
    kept = wire({ removed: true, outside: true });
    const { view } = onScreen(transcriptOf([summaryMessage(true)]));
    await view.findByText(
      "Vous avez retiré ce résumé. Votre collègue IA ne le reçoit plus.",
    );
    expect(view.container.textContent).not.toContain(TEXTE);
    // La phrase du contenu extérieur, dite à la personne, reste.
    expect(view.container.textContent).toContain(
      "Le sujet précédent avait lu un contenu extérieur.",
    );
  });

  test("le sujet source supprimé : le lien le dit", async () => {
    kept = wire({ source: { id: SOURCE, title: null, deleted: true } });
    const { view } = onScreen(transcriptOf([summaryMessage()]));
    await view.findByText("Sujet supprimé");
    expect(view.queryByRole("link")).toBeNull();
  });

  test("le défilement ne le prend pas pour un message que la personne vient d'envoyer", () => {
    expect(isPersonSentMessage("user", String(summaryMessage().content))).toBe(
      false,
    );
    expect(isPersonSentMessage("user", "Reprenons.")).toBe(true);
  });
});

describe("pendant l'appel, et sans résumé", () => {
  test("« Reprise du sujet précédent… » pendant l'appel au modèle", () => {
    const view = render(<CarryingPreviousTopic />);
    expect(view.getByRole("status").textContent).toBe(
      "Reprise du sujet précédent…",
    );
  });

  test("le sujet qui commence sans résumé le dit, quelle que soit la raison", () => {
    for (const reason of ["timeout", "no-key", "error"] as const)
      expect(
        summaryAbsentNotice(wire({ state: "absent", reason, message: null })),
      ).toBe(
        "Ce sujet a commencé sans le résumé du sujet précédent : il n'a pas pu être écrit.",
      );
    expect(
      summaryAbsentNotice(
        wire({ state: "absent", reason: "empty", message: null }),
      ),
    ).toContain("rien à reprendre");
    expect(summaryAbsentNotice(wire())).toBeNull();
    expect(summaryAbsentNotice(null)).toBeNull();
    // L'appel a échoué dans l'onglet et le serveur n'a rien gardé : l'écran le dit aussi.
    expect(summaryAbsentNotice(null, true)).toBe(
      "Ce sujet a commencé sans le résumé du sujet précédent : il n'a pas pu être écrit.",
    );
    // Le serveur l'a quand même porté : c'est lui qui compte.
    expect(summaryAbsentNotice(wire(), true)).toBeNull();
  });

  test("un appel du résumé qui échoue, par le réseau ou par une erreur du serveur, est gardé par l'onglet", async () => {
    for (const how of ["network", "500"] as const) {
      queryClient.clear();
      carrying = how;
      const carry = queryClient
        .getMutationCache()
        .build(queryClient, carrySummaryMutationOptions(queryClient));
      await expect(
        carry.execute({ channelId: SUJET, from: SOURCE }),
      ).rejects.toThrow();
      expect(await queryClient.fetchQuery(carryFailedQueryOptions(SUJET))).toBe(
        true,
      );
    }
    queryClient.clear();
    carrying = "ok";
    kept = wire();
    await queryClient
      .getMutationCache()
      .build(queryClient, carrySummaryMutationOptions(queryClient))
      .execute({ channelId: SUJET, from: SOURCE });
    expect(await queryClient.fetchQuery(carryFailedQueryOptions(SUJET))).toBe(
      false,
    );
  });

  test("le résumé est demandé après la création et le modèle choisi, avant le premier message ; un échec ne l'arrête pas", async () => {
    for (const fails of [false, true]) {
      const calls: string[] = [];
      await startWithModel({
        pick: { model: "albert-large", effort: null },
        create: async () => {
          calls.push("create");
          return { id: SUJET };
        },
        save: async (channelId) => {
          calls.push(`save ${channelId}`);
        },
        discard: async (channelId) => {
          calls.push(`discard ${channelId}`);
        },
        carry: async (channelId) => {
          calls.push(`carry ${channelId}`);
          if (fails) throw new Error("hors ligne");
        },
        open: async (channelId) => {
          calls.push(`open ${channelId}`);
        },
      });
      expect(calls).toEqual([
        "create",
        `save ${SUJET}`,
        `carry ${SUJET}`,
        `open ${SUJET}`,
      ]);
    }
  });
});

test("la clé du résumé est celle du sujet", () => {
  expect(channelKeys.summary(SUJET)).toEqual(["channels", "summary", SUJET]);
});
