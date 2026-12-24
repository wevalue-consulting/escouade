// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ACCES_AGENDA_ABSENT,
  ACCES_MESSAGERIE_ABSENT,
} from "@openbot/shared/acces-absent";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { locale, setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** #2216 : sans accès posé, la personne lit pourquoi rien n'est parti, et à qui le demander. */
const originalFetch = globalThis.fetch;
const langueAvant = locale();
const MESSAGERIE = /Votre accès à la messagerie n'est pas ouvert/;
const AGENDA = /Votre accès à l'agenda n'est pas ouvert/;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) =>
      new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      ).pathname === "/api/approvals"
        ? Response.json({
            enabled: false,
            requests: [],
            rules: [],
            teamRules: [],
            questions: [],
          })
        : Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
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

const fil = (...appels: [string, string][]) =>
  render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript
          messages={[
            { id: "u", role: "user", content: "Envoie ce compte rendu." },
            ...appels.flatMap(([name, content], index): Message[] => [
              {
                id: `a${index}`,
                role: "assistant",
                content: "",
                toolCalls: [
                  {
                    id: `c${index}`,
                    type: "function",
                    function: { name, arguments: "{}" },
                  },
                ],
              },
              {
                id: `r${index}`,
                role: "tool",
                toolCallId: `c${index}`,
                content,
              },
            ]),
            { id: "fin", role: "assistant", content: "Je n'ai pas pu." },
          ]}
        />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );

test("un envoi refusé dit à qui demander l'accès, sans rien déplier", async () => {
  setLocale("fr");
  const vue = fil([
    "mcp__messagerie__send_mail",
    `Refused. ${ACCES_MESSAGERIE_ABSENT}`,
  ]);
  const phrase = await vue.findByText(MESSAGERIE);
  expect(phrase.textContent).toContain("Demandez-le à l'administrateur");
  expect(phrase.textContent).toContain("Rien n'a été lu ni envoyé");
  expect(phrase.closest("details")).toBeNull();
});

test("dans un groupe d'étapes, chaque accès qui manque se dit une seule fois", async () => {
  setLocale("fr");
  const vue = fil(
    ["mcp__agenda__list_calendars", `Refused. ${ACCES_AGENDA_ABSENT}`],
    ["mcp__agenda__create_reminder", `Refused. ${ACCES_AGENDA_ABSENT}`],
    ["mcp__messagerie__search_mail", `Refused. ${ACCES_MESSAGERIE_ABSENT}`],
  );
  expect((await vue.findByText(AGENDA)).closest("details")).toBeNull();
  expect(vue.getAllByText(AGENDA)).toHaveLength(1);
  expect(vue.getAllByText(MESSAGERIE)).toHaveLength(1);
});

test("un autre refus, ou les mêmes mots rendus par un autre outil, ne disent rien", async () => {
  setLocale("fr");
  const vue = fil(
    [
      "mcp__messagerie__send_mail",
      "Refused. L'adresse n'est pas dans l'organisation.",
    ],
    ["mcp__donnees-ouvertes__read_file", ACCES_MESSAGERIE_ABSENT],
  );
  await vue.findByText("Je n'ai pas pu.");
  await settleReactWork();
  expect(vue.queryByText(MESSAGERIE)).toBeNull();
});
