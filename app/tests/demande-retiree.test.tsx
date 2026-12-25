// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} from "@openbot/shared/approval-outcomes";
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
 * Escouade (#1599) : une demande retirée pendant qu'elle attendait la personne (une règle enregistrée
 * l'autorise désormais, la validation avant les modifications est désactivée, ou le collègue IA
 * consulté s'est arrêté). Le serveur la clôt sans décision et sans rien exécuter
 * (`withdrawPending`, `server/src/approvals/store.ts`) : `decision` reste vide, `consumedAt` aussi,
 * et le résultat dit pourquoi. Le courriel disait « Envoi incertain » dans le fil, et le bilan
 * « Envoi incertain » ou « À vérifier » une fois la conversation reprise, ou rien avant.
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
  ["messagerie/send_mail", "Messagerie · Envoi retiré, non envoyé"],
  ["lasuite-docs/create_document", "Docs · Demande retirée, non faite"],
  [
    "microsoft-365/create_event",
    "Agenda Microsoft · Demande retirée, non faite",
  ],
  ["agenda/create_reminder", "Agenda · Demande retirée, non faite"],
  ["messagerie/create_draft", "Messagerie · Brouillon retiré, non enregistré"],
] as const;

const nomDeLOutil = (toolRef: string) => `mcp__${toolRef.replace("/", "__")}`;

/**
 * Une demande retirée, telle que `GET /api/approvals` la rend : « denied » tant que la conversation
 * n'a pas repris (ou jamais, pour un collègue consulté arrêté), « completed » ensuite.
 */
function retiree(toolRef: string, status: string, raison: string) {
  return {
    id: `demande-${toolRef}`,
    status,
    createdAt: "2026-12-15T10:00:00Z",
    decision: null,
    consumedAt: null,
    result: { error: raison },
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
    },
  };
}

function boite(requests: unknown[]) {
  return {
    enabled: true,
    rules: [],
    teamRules: [],
    questions: [],
    requests,
    conversationGrants: [],
  };
}

for (const [status, raison] of [
  ["denied", WITHDRAWN_RULE_ALLOWS],
  ["completed", WITHDRAWN_APPROVALS_OFF],
] as const)
  test(`#1599, un courriel retiré avant d'être validé ne se dit pas « Envoi incertain » dans le fil (${status})`, async () => {
    const demande = retiree("messagerie/send_mail", status, raison);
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
            toolResult={raison}
            fallback={<ServerToolLine name={name} result={raison} />}
          />
        </ApprovalScopeContext.Provider>
      </QueryClientProvider>,
    );
    await view.findByText("Demande retirée : le courriel n'a pas été envoyé.");
    expect(view.container.textContent).not.toMatch(
      /Envoi incertain|Demandez à un destinataire|withdrawn/,
    );
  });

for (const status of ["denied", "completed"])
  test(`#1599, le bilan dit qu'une demande retirée n'a pas été faite (${status})`, async () => {
    const demandes = ACTIONS.map(([toolRef]) =>
      retiree(toolRef, status, WITHDRAWN_RULE_ALLOWS),
    );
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
        result: WITHDRAWN_RULE_ALLOWS,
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
    expect(lignes).toEqual(ACTIONS.map(([, ligne]) => ligne));
    expect(view.container.textContent).not.toMatch(
      /Envoi incertain|À vérifier|withdrawn/,
    );
  });
