// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { HANDLED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import {
  ApprovalScopeContext,
  InlineApproval,
} from "@/components/approvals/inline-approval";
import { BilanActions } from "@/components/channels/bilan-actions";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import { approvalInboxOptions } from "@/lib/approvals";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1571) : une action laissée à la personne (« Les membres le font eux-mêmes », règle
 * « Vous laisser la main »), qu'elle dit avoir faite par « Je l'ai fait moi-même ». La demande est
 * close sur `handled`, avec `HANDLED_BY_PERSON` pour résultat et sans reçu d'envoi. Le courriel
 * disait « Envoi incertain » dans le fil et dans le bilan, Docs et l'événement Outlook « À vérifier »
 * dans le bilan, et le rappel de l'agenda n'y figurait pas.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ACTIONS = [
  ["messagerie/send_mail", "Messagerie"],
  ["lasuite-docs/create_document", "Docs"],
  ["microsoft-365/create_event", "Agenda Microsoft"],
  ["agenda/create_reminder", "Agenda"],
] as const;

const nomDeLOutil = (toolRef: string) => `mcp__${toolRef.replace("/", "__")}`;

/** Une demande close par « Je l'ai fait moi-même », telle que `GET /api/approvals` la rend. */
function faitParLaPersonne(toolRef: string) {
  return {
    id: `demande-${toolRef}`,
    status: "completed",
    createdAt: "2026-12-15T10:00:00Z",
    decision: "handled",
    consumedAt: null,
    result: { content: HANDLED_BY_PERSON },
    action: {
      botId: "assistant",
      effect: "write",
      threadId: "fil",
      toolCallId: `appel-${toolRef}`,
      toolRef,
      scope: toolRef.split("/")[0],
      args: {
        to: ["ines@atlas.test"],
        subject: "Compte rendu du comité",
        body: "Bonjour Inès",
        attendees: [],
        title: "Compte rendu du comité",
        start: "2026-12-16T10:00:00+01:00",
        end: "2026-12-16T11:00:00+01:00",
      },
      target: null,
      policy: {
        behaviour: "hand_off",
        source: "personal_rule",
        reason: "A rule hands this kind of action to the person.",
        reasonId: "rule_hands_off",
      },
    },
  };
}

function boite(requests: unknown[]) {
  return {
    enabled: false,
    rules: [],
    teamRules: [],
    questions: [],
    requests,
    conversationGrants: [],
  };
}

test("#1571, un courriel fait par la personne ne se dit plus « Envoi incertain » dans le fil", async () => {
  const demande = faitParLaPersonne("messagerie/send_mail");
  global.fetch = (async (input: RequestInfo | URL) =>
    String(input) === "/api/approvals"
      ? Response.json(boite([demande]))
      : Response.json(
          { error: "not served" },
          { status: 404 },
        )) as unknown as typeof fetch;
  const name = nomDeLOutil(demande.action.toolRef);
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ApprovalScopeContext.Provider
        value={{
          threadId: "fil",
          tools: new Map([[demande.action.toolCallId, name]]),
        }}
      >
        <InlineApproval
          toolCallId={demande.action.toolCallId}
          toolResult={HANDLED_BY_PERSON}
          fallback={<ServerToolLine name={name} result={HANDLED_BY_PERSON} />}
        />
      </ApprovalScopeContext.Provider>
    </QueryClientProvider>,
  );
  await view.findByText("Vous avez traité le courriel vous-même");
  expect(
    view.getByText("Le collègue IA n'a envoyé aucun courriel."),
  ).toBeTruthy();
  expect(view.container.textContent).not.toMatch(
    /Envoi incertain|Demandez à un destinataire|The person did this/,
  );
});

test("#1571, le bilan dit « Fait par vous » pour chaque action faite par la personne", async () => {
  const demandes = ACTIONS.map(([toolRef]) => faitParLaPersonne(toolRef));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    approvalInboxOptions().queryKey,
    boite(demandes) as never,
  );
  const steps = demandes.map((demande, index) => ({
    index,
    step: {
      kind: "tool",
      id: `etape-${index}`,
      toolCall: {
        id: demande.action.toolCallId,
        type: "function",
        function: {
          name: nomDeLOutil(demande.action.toolRef),
          arguments: "{}",
        },
      },
      result: HANDLED_BY_PERSON,
    },
  })) as unknown as ComponentProps<typeof BilanActions>["steps"];
  const view = render(
    <QueryClientProvider client={client}>
      <BilanActions
        onJump={() => undefined}
        onRead={() => undefined}
        steps={steps}
        threadId="fil"
      />
    </QueryClientProvider>,
  );
  await view.findByText(/Bilan des actions/);
  const lignes = [...view.container.querySelectorAll("li button")].map(
    (bouton) => bouton.textContent,
  );
  expect(lignes).toEqual(
    ACTIONS.map(([, service]) => `${service} · Fait par vous`),
  );
  expect(view.container.textContent).not.toMatch(/Envoi incertain|À vérifier/);
});

test("#1571, le brouillon fait par la personne garde ses propres mots au bilan", async () => {
  const demande = faitParLaPersonne("messagerie/create_draft");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    approvalInboxOptions().queryKey,
    boite([demande]) as never,
  );
  const steps = [
    {
      index: 0,
      step: {
        kind: "tool",
        id: "etape-brouillon",
        toolCall: {
          id: demande.action.toolCallId,
          type: "function",
          function: {
            name: nomDeLOutil(demande.action.toolRef),
            arguments: "{}",
          },
        },
        result: HANDLED_BY_PERSON,
      },
    },
  ] as unknown as ComponentProps<typeof BilanActions>["steps"];
  const view = render(
    <QueryClientProvider client={client}>
      <BilanActions
        onJump={() => undefined}
        onRead={() => undefined}
        steps={steps}
        threadId="fil"
      />
    </QueryClientProvider>,
  );
  await view.findByText(/Bilan des actions/);
  expect(view.container.querySelector("li button")?.textContent).toBe(
    "Messagerie · Vous avez traité le brouillon vous-même",
  );
});
