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
import * as outcomes from "@openbot/shared/approval-outcomes";
import { NO_ANSWER_CAME } from "@openbot/shared/bot-prompt";
import {
  POLICY_CONTROLS_UNCHECKED,
  POLICY_NO_RULE_PERMITS,
  type PolicyRefusalSubject,
  policyRefusal,
} from "@openbot/shared/policy-refusal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import { EarlierSteps } from "@/components/channels/sujet-separation";
import { stepDetails } from "@/components/channels/tool-activity";
import { RoutinesList } from "@/components/routines/routines-list";
import { client } from "@/lib/client";
import { setLocale } from "@/lib/i18n";
import {
  activityDetail,
  activityStatus,
  activityTitle,
  memorySourceStatus,
  outcomeForPerson,
  serverWords,
} from "@/lib/i18n/server-words";
import { REFUSAL_MARKER } from "@/lib/plugins/tool-result";
import type { RoutinesPage } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { ENGLISH } from "./english-fragments";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#37) : l'interface ne montre plus en anglais ce que le serveur écrit en anglais.
 *
 * Relevé sur l'instance v0.1.0 : « Bloqué : Enregistrer un fichier · You declined it. », « Non
 * exécuté · This deployment's policy does not allow that: … », « Every day at 10:00 · Europe/Paris ».
 * Le serveur garde ses phrases anglaises (le collègue IA les lit) ; l'interface les dit en français.
 *
 * Ce test passe l'interface en français et vérifie, pour chaque phrase que le serveur peut renvoyer
 * pour une étape (toutes celles que `shared/approval-outcomes.ts` exporte, la politique du
 * déploiement variante par variante), pour la fréquence d'une tâche programmée, les erreurs
 * courantes et l'activité d'un collègue IA, qu'aucun des fragments anglais ci-dessous n'est montré.
 * Une phrase ajoutée plus tard sans traduction le fait échouer.
 */

function expectFrench(text: string | null | undefined) {
  expect(text).toBeTruthy();
  for (const fragment of ENGLISH) {
    if (text?.includes(fragment))
      throw new Error(`« ${fragment} » est montré en anglais dans : ${text}`);
  }
}

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

describe("l'issue d'une étape que le collègue IA n'a pas faite", () => {
  test("chaque phrase exportée par shared/approval-outcomes se lit en français", () => {
    const sentences = Object.values(outcomes).filter(
      (value): value is string => typeof value === "string",
    );
    expect(sentences.length).toBeGreaterThan(5);
    for (const sentence of sentences) expectFrench(outcomeForPerson(sentence));
  });

  test("y compris celles qui portent une raison", () => {
    for (const sentence of [
      NO_ANSWER_CAME,
      outcomes.notDoneOnRecheck(
        "The rule that allowed this was removed before it ran.",
      ),
      outcomes.notDoneOnRecheck(
        "The approved action or resolved target has changed.",
      ),
      // Les raisons de `permanentReason` (server/src/approvals/service.ts).
      outcomes.notDoneOnRecheck("it is waiting for another decision first."),
      outcomes.notDoneOnRecheck(
        "the saved request no longer has a valid shape.",
      ),
      outcomes.notDoneOnRecheck("the app it needs is no longer available."),
      outcomes.notCarriedOut("disk full"),
    ])
      expectFrench(outcomeForPerson(sentence));
    expect(outcomeForPerson(outcomes.DECLINED_BY_PERSON)).toBe(
      "Vous l'avez refusé.",
    );
    expect(outcomeForPerson(outcomes.notCarriedOut("disk full"))).toBe(
      "Non fait : cette action n'a pas pu être menée à bien (disk full).",
    );
  });

  test("une raison qu'on ne sait pas traduire est gardée, plutôt que tue", () => {
    expect(
      outcomeForPerson(
        outcomes.notDoneOnRecheck("The calendar refused the invitation."),
      ),
    ).toBe("Non fait : The calendar refused the invitation.");
    expect(outcomeForPerson(outcomes.notRun("something new happened."))).toBe(
      "Non exécuté : something new happened.",
    );
  });
});

describe("un refus par la politique du déploiement", () => {
  const subjects: PolicyRefusalSubject[] = [
    { kind: "command", command: "ls -la" },
    { kind: "tool", tool: "search_notes", server: "notes" },
    { kind: "file", path: "/workspace/secrets.env" },
    { kind: "page", host: "example.com", element: "Envoyer", action: "click" },
    { kind: "page", host: "example.com", action: "click" },
  ];

  test("chaque variante, et les refus sans règle nommée, se lisent en français", () => {
    for (const subject of subjects) {
      const french = outcomeForPerson(
        policyRefusal(subject, 'intent == "run_command"'),
      );
      expect(french).toStartWith(
        "La politique de ce déploiement ne le permet pas : ",
      );
      expectFrench(french);
    }
    expectFrench(outcomeForPerson(POLICY_NO_RULE_PERMITS));
    expectFrench(outcomeForPerson(POLICY_CONTROLS_UNCHECKED));
  });
});

describe("ce que la conversation montre", () => {
  function line(name: string, args: string, result: string) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <ServerToolLine args={args} name={name} result={result} />
      </QueryClientProvider>,
    );
  }

  test("un outil refusé par la politique, ou refusé par la personne", () => {
    const policy = line(
      "search_notes",
      "{}",
      `${REFUSAL_MARKER} ${policyRefusal({ kind: "tool", tool: "search_notes", server: "notes" }, 'mcp.server == "notes"')}`,
    );
    expect(policy.container.textContent).toContain(
      "La politique de ce déploiement ne le permet pas",
    );
    expectFrench(policy.container.textContent);
    policy.unmount();

    const declined = line(
      "host_run_command",
      JSON.stringify({ grantId: "g", command: "wc -c notes.txt" }),
      outcomes.DECLINED_BY_PERSON,
    );
    expect(declined.container.textContent).toContain("Vous l'avez refusé.");
    expectFrench(declined.container.textContent);
  });

  test("#1995 : un appel coupé par la carte d'un autre ne dit pas que le tour a été arrêté", () => {
    for (const name of [
      "mcp__lasuite-drive__upload_file",
      "mcp__lasuite-docs__create_document",
      "mcp__grist__list_tables",
    ]) {
      const coupe = line(
        name,
        JSON.stringify({ filename: "note.md", title: "Note", content: "x" }),
        `${REFUSAL_MARKER} ${outcomes.APPEL_COUPE_PAR_UNE_ATTENTE}`,
      );
      const texte = coupe.container.textContent ?? "";
      expect(texte).toContain(
        "une autre étape demandée en même temps attendait votre réponse",
      );
      expect(texte).toContain("redemandez cette action");
      expect(texte).not.toContain("Stop");
      expectFrench(texte);
      coupe.unmount();
    }
  });

  test("une étape refusée dans une suite d'étapes repliée", () => {
    const item: Extract<VisibleChatItem, { kind: "tool" }> = {
      kind: "tool",
      id: "d",
      toolCall: {
        id: "d",
        type: "function",
        function: {
          name: "host_write_file",
          arguments: JSON.stringify({ grantId: "g", path: "essai.txt" }),
        },
      },
      result: outcomes.DECLINED_BY_PERSON,
    };
    expect(stepDetails(item).output).toBe("Vous l'avez refusé.");
  });

  test("les étapes d'un sujet précédent gardent les données Grist privées", () => {
    for (const action of ["add_records", "update_records"]) {
      const view = render(
        <EarlierSteps
          steps={[
            {
              kind: "tool",
              id: "g",
              toolCall: {
                id: "g",
                type: "function",
                function: {
                  name: `mcp__grist__${action}`,
                  arguments: JSON.stringify({ docId: "BudgetFictif" }),
                },
              },
              result: "Résultat confidentiel",
            },
          ]}
        />,
      );
      expect(view.container.textContent).toContain("détails indisponibles");
      expect(view.container.innerHTML).not.toContain("BudgetFictif");
      expect(view.container.innerHTML).not.toContain("Résultat confidentiel");
      view.unmount();
    }
  });

  // #1181 : seule la carte accessible peut attester la reprise en main (#696).
  test("un ajout Grist sans carte ne reprend ni décision ni valeurs du fil", () => {
    const name = "mcp__grist__add_records";
    const args = JSON.stringify({ docId: "BudgetFictif", tableId: "Tableau" });
    for (const result of [
      outcomes.HANDLED_BY_PERSON,
      "Updated 1 record",
      "Dossier confidentiel",
    ]) {
      const view = line(name, args, result);
      const neutral = "Ajout dans Grist, détails indisponibles";
      expect(view.container.textContent).toBe(neutral);
      expectFrench(view.container.textContent);
      view.unmount();
      const details = stepDetails({
        kind: "tool",
        id: "g",
        toolCall: {
          id: "g",
          type: "function",
          function: { name, arguments: args },
        },
        result,
      });
      expect(details.label).toBe(neutral);
      expect(details.inputs).toEqual([]);
      expect(details.output).toBeUndefined();
      expect(details.technical).toBeUndefined();
    }
  });

  test("une étape que la personne a faite elle-même, seule ou dans une suite d'étapes repliée", () => {
    const name = "mcp__notion__notion-create-pages";
    const args = JSON.stringify({ docId: "BudgetFictif", tableId: "Tableau" });
    const done = line(name, args, outcomes.HANDLED_BY_PERSON);
    expect(done.container.textContent).toContain("Vous l'avez fait vous-même.");
    expect(done.container.textContent).not.toContain(
      outcomes.HANDLED_BY_PERSON,
    );
    expectFrench(done.container.textContent);
    done.unmount();

    const item: Extract<VisibleChatItem, { kind: "tool" }> = {
      kind: "tool",
      id: "g",
      toolCall: {
        id: "g",
        type: "function",
        function: { name, arguments: args },
      },
      result: outcomes.HANDLED_BY_PERSON,
    };
    const details = stepDetails(item);
    expect(details.output).toBe("Vous l'avez fait vous-même.");
    expect(details.refused).toBe(false);
    expect(details.failed).toBe(false);
  });
});

describe("la page Tâches programmées", () => {
  const PAGE: RoutinesPage = {
    routines: [
      {
        id: "routine",
        agentId: "general-assistant",
        schedule: "Every day at 10:00",
        scheduleFr: "Tous les jours à 10:00",
        timezone: "Europe/Paris",
        instruction: "Résumer les messages de la nuit.",
        title: "Point du matin",
        channel: {
          id: "conversation",
          name: "Assistant",
          title: "Points",
          gone: false,
        },
        enabled: true,
        nextRunAt: "2026-12-05T09:00:00.000Z",
        lastRun: null,
      },
    ],
    sweep: { lastSweptAt: "2026-12-04T09:00:00.000Z", working: true },
  };

  test("dit la fréquence en français", async () => {
    global.fetch = (async (input: RequestInfo | URL) =>
      String(input).startsWith("/api/routines")
        ? Response.json(PAGE)
        : Response.json({})) as unknown as typeof fetch;
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      routeTree: createRootRoute({ component: () => <RoutinesList /> }),
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(
      await view.findByText("Tous les jours à 10:00 · Europe/Paris"),
    ).toBeTruthy();
    expectFrench(view.container.textContent);
  });
});

describe("les erreurs courantes et l'activité d'un collègue IA", () => {
  test("une erreur connue du serveur est montrée en français", async () => {
    global.fetch = (async () =>
      Response.json(
        { error: "Couldn't find that Bot." },
        { status: 404 },
      )) as unknown as typeof fetch;
    await expect(client("/api/agents/x", "agent")).rejects.toThrow(
      "Ce collègue IA est introuvable.",
    );
    global.fetch = (async () =>
      new Response("", { status: 500 })) as unknown as typeof fetch;
    await expect(client("/api/agents/x", "agent")).rejects.toThrow(
      "La requête a échoué.",
    );
    expectFrench(serverWords("Routines may run at most every 15 minutes."));
  });

  test("statuts, titres et détails", () => {
    for (const status of [
      "scheduled",
      "running",
      "active",
      "waiting for you",
      "stopped",
      "delivered",
      "failed",
      "done",
      "succeeded",
    ])
      expect(activityStatus(status)).not.toBe(status);
    expectFrench(activityTitle("Delegated task"));
    expectFrench(activityTitle("Run of Point du matin"));
    expectFrench(activityDetail({ detail: "Delegated to Assistant" }));
    expectFrench(activityDetail({ detail: "Asked by Assistant" }));
    // Escouade (#740) : un relais est un passage de relais, jamais une « Tâche confiée », le mot de
    // la tâche démarrée depuis un point de suivi.
    expect(activityTitle("Delegated task")).toBe("Passage de relais");
    expect(activityDetail({ detail: "Delegated to Assistant" })).toBe(
      "Confié à Assistant",
    );
    expect(activityDetail({ detail: "Asked by Assistant" })).toBe(
      "Demandé par Assistant",
    );
    expectFrench(
      activityDetail({
        detail: "Runs when asked",
        detailFr: "S'exécute à la demande",
      }),
    );
  });
});

describe("l'état d'une source de Mémoire", () => {
  // Escouade (#188) : un état autre que « À jour » s'affichait brut, `running` ou `error`.
  test("chaque état de lecture se lit en français", () => {
    expect(memorySourceStatus("running")).toBe("Lecture en cours");
    expect(memorySourceStatus("error")).toBe("Échec de la dernière lecture");
    expect(memorySourceStatus("idle")).toBe("Pas encore lue");
    expect(memorySourceStatus("succeeded")).toBe("À jour");
  });

  test("en anglais, l'état reste celui du serveur, comme avant", () => {
    setLocale("en");
    try {
      for (const status of ["idle", "running", "succeeded", "error"])
        expect(memorySourceStatus(status)).toBe(status);
    } finally {
      setLocale("fr");
    }
  });
});

// Que le code de l'interface passe toujours par la version traduite : voir
// `interface-en-francais-imports.test.ts`, hors du DOM simulé, où la lecture des sources est rapide.
