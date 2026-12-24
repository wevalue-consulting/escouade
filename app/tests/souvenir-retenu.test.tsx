// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { locale, setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** #2186 : ce qu'un collègue IA a retenu de lui-même se lit sous son étape, et s'oublie de là. */
const FAIT = "Idriss vérifie les horaires de correspondance.";
const originalFetch = globalThis.fetch;
const langueAvant = locale();
let souvenirs: { id: string; content: string }[] = [];
let suppressions: string[] = [];
let statutSuppression = 204;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const requete = new Request(
        input instanceof Request
          ? input
          : new URL(String(input), "http://localhost"),
        init,
      );
      const { pathname } = new URL(requete.url);
      if (pathname === "/api/approvals")
        return Response.json({
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
      if (pathname === "/api/memory")
        return Response.json({ memories: souvenirs });
      if (pathname.startsWith("/api/memory/") && requete.method === "DELETE") {
        if (statutSuppression !== 204)
          return Response.json({}, { status: statutSuppression });
        const id = pathname.split("/").at(-1) ?? "";
        suppressions.push(id);
        souvenirs = souvenirs.filter((souvenir) => souvenir.id !== id);
        return new Response(null, { status: 204 });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
beforeEach(() => {
  setLocale("fr");
  souvenirs = [{ id: "s1", content: FAIT }];
  suppressions = [];
  statutSuppression = 204;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  setLocale(langueAvant);
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const appel = (nom: string, result: string): Message[] => [
  {
    id: `a-${nom}`,
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: `call-${nom}`,
        type: "function",
        function: {
          name: nom,
          arguments: JSON.stringify({ content: "TEXTE DE L'APPEL" }),
        },
      },
    ],
  },
  { id: `r-${nom}`, role: "tool", toolCallId: `call-${nom}`, content: result },
];
const RETENU = '{"id":"s1","duplicate":false,"forgotten":false}';
const conversation = (messages: Message[]) => (
  <QueryClientProvider client={queryClient}>
    <CopilotKitProvider>
      <ChatTranscript
        messages={[
          { id: "u1", role: "user", content: "Voici le compte rendu." },
          ...messages,
          { id: "fin", role: "assistant", content: "C'est noté." },
        ]}
      />
    </CopilotKitProvider>
  </QueryClientProvider>
);
const fil = (messages: Message[]) => render(conversation(messages));

test("le fait retenu se lit sans rien déplier, même après une autre étape, et s'oublie", async () => {
  const vue = fil([
    ...appel("search_tools", "[]"),
    ...appel("save_observed_memory", RETENU),
  ]);
  const fait = await vue.findByText(FAIT);
  expect(fait.closest("details")).toBeNull();
  fireEvent.click(
    vue.getByRole("button", { name: `Oublier ce souvenir : ${FAIT}` }),
  );
  const dit = await vue.findByText("Souvenir oublié.");
  expect(suppressions).toEqual(["s1"]);
  await waitFor(() => expect(document.activeElement).toBe(dit));
  expect(vue.queryByText(FAIT)).toBeNull();
});

test("oublié par le collègue IA, le fait ne reste pas affiché", async () => {
  const messages = appel("save_observed_memory", RETENU);
  const vue = fil(messages);
  await vue.findByText(FAIT);
  souvenirs = [];
  vue.rerender(
    conversation([
      ...messages,
      ...appel("forget_personal_memory", '{"forgotten":true}'),
    ]),
  );
  await waitFor(() => expect(vue.queryByText(FAIT)).toBeNull());
  expect(vue.queryByRole("button", { name: /^Oublier/ })).toBeNull();
});

test("sans ce souvenir dans sa liste, la personne n'a ni la ligne ni le bouton", async () => {
  souvenirs = [{ id: "le-sien", content: "Un autre fait." }];
  const vue = fil(appel("save_observed_memory", RETENU));
  await waitFor(() =>
    expect(queryClient.getQueryData<unknown[]>(["memory"])).toHaveLength(1),
  );
  await settleReactWork();
  expect(vue.queryByRole("button", { name: /^Oublier/ })).toBeNull();
  expect(vue.container.textContent).not.toMatch(
    /Retenu|TEXTE DE L'APPEL|autre fait/,
  );
});

test("un refus d'oublier se dit, et le fait reste", async () => {
  statutSuppression = 500;
  const vue = fil(appel("save_observed_memory", RETENU));
  fireEvent.click(await vue.findByRole("button", { name: /^Oublier/ }));
  expect((await vue.findByRole("alert")).textContent).toContain(
    "Impossible d'oublier ce souvenir",
  );
  expect(vue.getByText(FAIT)).toBeTruthy();
});

test("rien sous une étape refusée, ni sous un autre outil", async () => {
  const vue = fil([
    ...appel("save_observed_memory", "Refused. Invalid memory arguments."),
    ...appel("recall_personal_memory", RETENU),
  ]);
  await settleReactWork();
  expect(vue.queryByRole("button", { name: /^Oublier/ })).toBeNull();
});
