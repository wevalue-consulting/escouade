// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2127) : ce qu'un lecteur d'écran entend du fil. Relevé sous Orca : le journal relisait
 * tout le fil à chaque message, et la réponse par morceaux. L'essai écoute toute région vive du fil,
 * comme le fait un lecteur : ce qui change sous `aria-live="off"` est muet.
 */

const originalFetch = globalThis.fetch;
let entendu: string[] = [];
let oreille: MutationObserver;

/** La région vive la plus proche, et si elle parle. */
function regionQuiParle(noeud: Node): Element | null {
  const depart = noeud instanceof Element ? noeud : noeud.parentElement;
  const region = depart?.closest(
    "[aria-live], [role='log'], [role='status'], [role='alert']",
  );
  return region && region.getAttribute("aria-live") !== "off" ? region : null;
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/approvals")
        return Response.json({
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  oreille = new MutationObserver((changements) => {
    for (const { target, addedNodes, type } of changements) {
      if (type === "childList" && addedNodes.length === 0) continue;
      const region = regionQuiParle(target);
      const mots = region?.textContent?.trim();
      if (mots && entendu.at(-1) !== mots) entendu.push(mots);
      // Une alerte ou un statut inséré déjà plein : dit aussi.
      for (const noeud of addedNodes)
        if (!region && noeud instanceof Element)
          for (const plein of [
            noeud,
            ...noeud.querySelectorAll("[role='status'], [role='alert']"),
          ])
            if (regionQuiParle(plein) === plein && plein.textContent?.trim())
              entendu.push(plein.textContent.trim());
    }
  });
});

afterEach(() => {
  oreille.disconnect();
  cleanup();
  queryClient.clear();
  setLocale("en");
  entendu = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const demande = (n: number): Message => ({
  id: `u${n}`,
  role: "user",
  content: `Question ${n}`,
});
const reponse = (n: number, content: string): Message => ({
  id: `a${n}`,
  role: "assistant",
  content,
});
const appel = (id: string, name: string, result?: string): Message[] => [
  {
    id: `m-${id}`,
    role: "assistant",
    content: "",
    toolCalls: [{ id, type: "function", function: { name, arguments: "{}" } }],
  },
  ...(result === undefined
    ? []
    : [
        {
          id: `t-${id}`,
          role: "tool" as const,
          toolCallId: id,
          content: result,
        },
      ]),
];

type Etat = {
  busy?: boolean;
  stopped?: string;
  etat?: "done" | "idle";
};

const fil = (messages: Message[], { busy = false, stopped, etat }: Etat) => (
  <QueryClientProvider client={queryClient}>
    <CopilotKitProvider>
      <ChatTranscript
        busy={busy}
        messages={[...messages]}
        restoring={false}
        speaker={{
          id: "veille",
          name: "Veille",
          avatarSeed: "veille",
          ...(etat ? { state: etat } : {}),
        }}
        {...(stopped ? { stopped } : {})}
      />
    </CopilotKitProvider>
  </QueryClientProvider>
);

/** Le fil dessiné, puis chaque état joué l'un après l'autre, le temps que tout soit dit. */
async function jouer(depart: [Message[], Etat], ...suite: [Message[], Etat][]) {
  setLocale("fr");
  oreille.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  const vue = render(fil(...depart));
  await act(() => Bun.sleep(500));
  for (const etape of suite) {
    vue.rerender(fil(...etape));
    await act(() => Bun.sleep(30));
  }
  await act(() => Bun.sleep(500));
  return vue;
}

test("une réponse qui arrive par morceaux, après une étape, est dite une fois, entière", async () => {
  const avant = [demande(1), reponse(1, "Première réponse.")];
  const etape = [...avant, demande(2), ...appel("c1", "list_bots", "Veille")];
  await jouer(
    [avant, {}],
    [[...avant, demande(2)], { busy: true }],
    [[...avant, demande(2), ...appel("c1", "list_bots")], { busy: true }],
    [etape, { busy: true }],
    [[...etape, reponse(2, "La Bretagne")], { busy: true }],
    [[...etape, reponse(2, "La Bretagne compte")], { busy: true }],
    [[...etape, reponse(2, "La Bretagne compte **2 391** écoles.")], {}],
  );
  expect(entendu).toEqual([
    "Veille réfléchit…",
    "Veille : La Bretagne compte 2 391 écoles.",
  ]);
});

test("une conversation rouverte ne se lit pas toute seule", async () => {
  await jouer([
    [
      demande(1),
      reponse(1, "Première réponse."),
      demande(2),
      reponse(2, "Fin."),
    ],
    {},
  ]);
  expect(entendu).toEqual([]);
});

test("une question posée est annoncée, le tour encore en cours", async () => {
  await jouer(
    [[demande(1)], { busy: true }],
    [[demande(1), ...appel("q1", "askChoice")], { busy: true }],
    [[demande(1), ...appel("q1", "askChoice")], { busy: true }],
  );
  expect(entendu.filter((mots) => mots.startsWith("Veille "))).toEqual([
    "Veille réfléchit…",
    "Veille vous pose une question.",
  ]);
});

test("une réponse longue est annoncée, et se lit dans le fil", async () => {
  const longue = "Un mot. ".repeat(200);
  const vue = await jouer(
    [[demande(1)], { busy: true }],
    [[demande(1), reponse(1, longue)], {}],
  );
  expect(entendu.at(-1)).toBe(
    "Veille a répondu. La réponse est longue : lisez-la dans la conversation.",
  );
  expect(vue.getByRole("log").textContent).toContain("Un mot.");
});

test("un tour arrêté dit sa raison, pas la réponse coupée", async () => {
  await jouer(
    [[demande(1)], { busy: true }],
    [
      [demande(1), reponse(1, "Je comm")],
      { stopped: "Le modèle ne répond pas." },
    ],
  );
  expect(entendu).toEqual(["Veille réfléchit…", "Le modèle ne répond pas."]);
});

test("un tour qui finit sans texte dit qu'il a fini", async () => {
  const fait = [demande(1), ...appel("c1", "list_bots", "Veille")];
  await jouer([[demande(1)], { busy: true }], [fait, { etat: "done" }]);
  expect(entendu).toEqual(["Veille réfléchit…", "Veille a fini."]);
});
