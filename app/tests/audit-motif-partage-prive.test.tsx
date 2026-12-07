// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  type AuditEvent,
  decisionDetails,
} from "@/components/audit/audit-cells";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { outcomeOf, REFUSED_VIEW } from "@/lib/audit/outcome";
import { MOTIFS_DU_PARTAGE_PRIVE } from "@/lib/audit/partage-prive";
import { setLocale } from "@/lib/i18n";
import { seedAuditPage } from "./seed-audit-page";

/**
 * Escouade (#409) : la colonne « Décision » du registre dit pourquoi le partage privé a retenu un
 * envoi qui n'est pas un passage de relais.
 *
 * - Un envoi par une application connectée (`mcp.call_rejected`), retenu par le partage privé, porte
 *   son motif dans `refusal` (`server/src/plugins/plugin-store/calls.ts`). La colonne ne lisait que
 *   `person_declined` et `approval`, et disait « Refusé » seul pour celui-ci.
 * - Une question `ask_person` retenue par le partage privé écrit maintenant `agent.escalation_refused`
 *   (`escalationRefusedRow`, `server/src/agents/escalation.ts`), dans la vue « Refusés », avec son
 *   motif dans `reason` : la forme de `server/tests/question-refusee-partage-prive.integration.test.ts`.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const BOT = "bot-assistant";
const AT = new Date(Date.UTC(2026, 11, 7, 9, 0, 0)).toISOString();

/** Un envoi par application retenu par le partage privé, tel que `calls.ts` l'écrit. */
function envoiRetenu(refusal: string, id = "e1"): AuditEvent {
  return {
    id,
    actorUserId: "person",
    initiatorKind: "person",
    initiatorId: null,
    eventType: "mcp.call_rejected",
    targetType: "mcp_tool",
    targetId: "slack/post_message",
    createdAt: AT,
    payload: {
      bot: BOT,
      tool: "post_message",
      server: "slack",
      decision: {
        allowed: true,
        mode: "enforce",
        rule: "true",
        carriedOut: false,
      },
      refusal,
    },
  };
}

/** Une question retenue par le partage privé, telle que `escalationRefusedRow` l'écrit. */
function questionRetenue(reason: unknown, id = "q1"): AuditEvent {
  return {
    id,
    actorUserId: "person",
    initiatorKind: "person",
    initiatorId: null,
    eventType: "agent.escalation_refused",
    targetType: "agent",
    targetId: BOT,
    createdAt: AT,
    payload: {
      bot: BOT,
      run: "run-1",
      ...(reason === undefined ? {} : { reason }),
    },
  };
}

/** Chaque motif que le serveur écrit, et la phrase française que la colonne en dit. */
const MOTIFS_EN_FRANCAIS: Record<string, string> = {
  private_share_denied:
    "L'agent a refusé de partager une information privée avec d'autres personnes.",
  private_share_not_shown_whole:
    "Refusé avant d'être demandé à l'agent : la carte de validation n'aurait pas montré en entier ce qui serait parti.",
  // Rien n'est parti, et personne n'a rien refusé : la phrase ne lui prête pas de refus.
  private_share_pending:
    "Non envoyé : le partage d'une information privée attendait encore l'accord de l'agent.",
  // Escouade (#511, point 5) : l'agent avait répondu ; la phrase ne dit pas qu'il est attendu.
  private_share_awaiting_resume:
    "Non envoyé d'ici : l'agent avait déjà autorisé ce partage d'une information privée, qui part à la reprise de son accord.",
  // Escouade (#441) : personne n'a refusé non plus. Aucune de ces phrases ne prête un refus.
  private_share_no_run:
    "Non envoyé : le partage d'une information privée demande l'accord de l'agent, et cet envoi ne venait d'aucun échange où le lui demander.",
  private_share_withdrawn:
    "Non envoyé : la demande de partage d'une information privée a été retirée avant que l'agent y réponde.",
  private_share_not_carried_out:
    "Non envoyé : l'agent avait autorisé ce partage d'une information privée, mais son accord n'a pas pu servir.",
};

describe("#409 : le motif d'un envoi retenu par le partage privé, sous « Refusé »", () => {
  test("chaque motif de la colonne a son test ici, et chaque motif testé est dit par la colonne", () => {
    expect([...MOTIFS_DU_PARTAGE_PRIVE].sort()).toEqual(
      Object.keys(MOTIFS_EN_FRANCAIS).sort(),
    );
  });

  test("#441 : seul le refus du propriétaire se dit « refusé »", () => {
    for (const motif of MOTIFS_DU_PARTAGE_PRIVE) {
      setLocale("fr");
      const fr = decisionDetails(envoiRetenu(motif)).join(" ");
      setLocale("en");
      const en = decisionDetails(envoiRetenu(motif)).join(" ");
      const refuse = motif === "private_share_denied";
      expect(fr.includes("a refusé")).toBe(refuse);
      expect(en.includes("declined")).toBe(refuse);
    }
  });

  for (const [motif, phrase] of Object.entries(MOTIFS_EN_FRANCAIS)) {
    test(`un envoi par application, motif « ${motif} »`, () => {
      setLocale("fr");
      expect(decisionDetails(envoiRetenu(motif))).toEqual([phrase]);
      // Sur une page que tout le monde peut ouvrir (Paramètres → Activité), le même motif.
      expect(decisionDetails(envoiRetenu(motif), false)).toEqual([phrase]);
    });
  }

  test("les deux motifs d'une question retenue", () => {
    setLocale("fr");
    for (const motif of [
      "private_share_denied",
      "private_share_not_shown_whole",
    ]) {
      expect(decisionDetails(questionRetenue(motif))).toEqual([
        MOTIFS_EN_FRANCAIS[motif] as string,
      ]);
      expect(decisionDetails(questionRetenue(motif), false)).toEqual([
        MOTIFS_EN_FRANCAIS[motif] as string,
      ]);
    }
  });

  test("une question : un motif inconnu est montré tel quel, et une ligne sans motif n'ajoute rien", () => {
    setLocale("fr");
    expect(decisionDetails(questionRetenue("nouveau_motif"))).toEqual([
      "Motif : nouveau_motif",
    ]);
    expect(decisionDetails(questionRetenue(undefined))).toEqual([]);
    expect(decisionDetails(questionRetenue(42))).toEqual([]);
  });

  test("les motifs d'avant restent dits, et un code inconnu d'un envoi n'ajoute rien", () => {
    setLocale("fr");
    expect(decisionDetails(envoiRetenu("person_declined"))).toEqual([
      "L'agent l'a refusé quand on le lui a demandé.",
    ]);
    expect(decisionDetails(envoiRetenu("shared_audience"))).toEqual([]);
  });

  test("une question retenue est un refus", () => {
    expect(outcomeOf("agent.escalation_refused")).toBe("refused");
  });
});

async function renderAudit(events: AuditEvent[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  seedAuditPage(queryClient, "", { events });
  seedAuditPage(queryClient, REFUSED_VIEW, { events });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: BOT, name: "Assistant" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText("Decision");
  return view;
}

test("dans la vue « Refusés », la colonne « Décision » dit le motif sous « Refusé »", async () => {
  const view = await renderAudit([
    envoiRetenu("private_share_denied", "e1"),
    questionRetenue("private_share_not_shown_whole", "q1"),
  ]);
  fireEvent.click(view.getByRole("button", { name: "Blocked" }));
  await waitFor(() =>
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(2),
  );
  const decisions = [...view.container.querySelectorAll("tbody tr")].map(
    (tr) => tr.querySelector("[data-column=decision]")?.textContent ?? "",
  );
  // Les tests de composants tournent en anglais (`tests/preload.ts`) : la phrase anglaise du motif.
  expect(decisions).toEqual([
    "BlockedA person declined to share private information with other people.",
    "BlockedRefused before asking a person: the approval card would not have shown in full what would have been shared.",
  ]);
});
