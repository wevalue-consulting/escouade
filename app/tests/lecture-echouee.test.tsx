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
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { stepDetails, summarise } from "@/components/channels/tool-activity";
import { answerReadBot } from "@/lib/agents/answers";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import {
  ALREADY_WAITING,
  APPROVED_IN_PROGRESS,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  MAYBE_RUN,
  OUTCOME_UNKNOWN,
} from "@openbot/shared/approval-outcomes";
import { loadSkillTool } from "../../server/src/agents/methodes";
import {
  attachedSpreadsheetAnswer,
  readAttachedSpreadsheet,
} from "../../server/src/channels/classeur-joint";
import {
  attachedTextAnswer,
  readAttachedText,
} from "../../server/src/channels/texte-joint";
import { ApprovalRefusedError } from "../../server/src/approvals/types";
import { createHostAccessBroker } from "../../server/src/host-access/broker";
import { hostAccessTools } from "../../server/src/host-access/tools";
import { vendorAnswer } from "../../server/src/plugins/tools";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2037) : une lecture qui a échoué ne se lit jamais comme faite. Le fil disait « A lu un
 * fichier joint » d'un fichier que le serveur n'avait pas pu lire. Chaque réponse vient du code qui
 * l'écrit, pas d'une copie.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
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
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setLocale("en");
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const INCONNUE = "00000000-0000-4000-8000-000000000000";
const PIECE = "Cette lecture de la pièce jointe n'a rien donné.";
const INTROUVABLE = "Ce collègue IA n'a pas trouvé ce qu'il voulait lire.";
const ETAPE = "Cette étape n'a pas abouti.";

const pieceInconnue = {
  args: { attachmentId: INCONNUE },
  known: new Set<string>(),
  load: async () => null,
  reader: "u-1",
};

/** Un dossier partagé, l'application de bureau ouverte, et la porte des validations qui lève `erreur`. */
async function dossier(erreur: Error): Promise<string> {
  const broker = createHostAccessBroker(Date.now, {
    approvalGate: async () => {
      throw erreur;
    },
  });
  broker.rememberGrant({
    id: "grant-1",
    botId: "bot-a",
    actorId: "user-a",
    displayName: "Projet",
    revoked: false,
  });
  broker.nextDesktopOperation();
  const tool = hostAccessTools({
    broker,
    botId: "bot-a",
    actorId: "user-a",
  }).find((one) => one.name === "host_run_command");
  return String(await tool?.execute({ grantId: "grant-1", command: "ls" }));
}

async function collegueInconnu(): Promise<string> {
  const client = new QueryClient();
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return answerReadBot(client, "Veille");
}

/** Les lectures propres : outil, réponse réelle, ligne attendue, phrase attendue. */
const LECTURES: [string, () => Promise<string>, string, string][] = [
  [
    "read_attached_text",
    async () => attachedTextAnswer(await readAttachedText(pieceInconnue)),
    "Lire un fichier joint",
    PIECE,
  ],
  [
    "read_attached_spreadsheet",
    async () =>
      attachedSpreadsheetAnswer(await readAttachedSpreadsheet(pieceInconnue)),
    "Lire un classeur joint",
    PIECE,
  ],
  [
    "load_skill",
    async () => String(await loadSkillTool([]).execute({ skill: "absente" })),
    "Lire une compétence",
    INTROUVABLE,
  ],
  [
    "read_bot",
    collegueInconnu,
    "Lire les consignes d'un collègue IA",
    INTROUVABLE,
  ],
  [
    "host_run_command",
    () => dossier(new Error("The approval store is down.")),
    "Exécuter une commande",
    ETAPE,
  ],
  // Une exception : CopilotKit et le runtime écrivent `Error: ` devant son message.
  ...(
    [
      ["read_skill", "Lire une compétence"],
      ["list_skills", "Consulter les compétences"],
      ["list_skill_tools", "Consulter les outils disponibles"],
      ["list_bots", "Consulter les collègues IA"],
      ["list_bot_skills", "Consulter les compétences disponibles"],
      ["recall_personal_memory", "Consulter sa mémoire à votre sujet"],
      ["list_follow_ups", "Consulter les relances"],
      ["list_goals", "Consulter les objectifs"],
      ["list_responsibilities", "Consulter les objectifs"],
    ] as const
  ).map(([name, label]): [string, () => Promise<string>, string, string] => [
    name,
    async () => "Error: Failed to fetch",
    label,
    ETAPE,
  ]),
];

const appel = (name: string) => ({
  id: `c-${name}`,
  type: "function" as const,
  function: { name, arguments: "{}" },
});

const etape = (name: string, result: string) =>
  stepDetails({ kind: "tool", id: name, toolCall: appel(name), result });

function seule(name: string, result: string): Message[] {
  return [
    { id: "u", role: "user", content: "Lis-le." },
    { id: "a", role: "assistant", content: "", toolCalls: [appel(name)] },
    { id: "t", role: "tool", toolCallId: `c-${name}`, content: result },
    { id: "s", role: "assistant", content: "Voilà." },
  ];
}

const dessiner = (messages: Message[]) =>
  render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={false} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );

describe("une lecture propre qui a échoué", () => {
  for (const [name, reponse, label, phrase] of LECTURES)
    test(`${name} : dit sans succès, dans un groupe comme seule`, async () => {
      setLocale("fr");
      const result = await reponse();
      expect(etape(name, result)).toMatchObject({
        failed: true,
        refused: false,
        label,
        output: phrase,
      });
      const vue = dessiner(seule(name, result));
      expect(await vue.findByText(`${label}, sans succès`)).toBeTruthy();
      expect(vue.getByText(phrase)).toBeTruthy();
      // Le texte écrit pour le modèle n'est que dans le détail replié.
      expect(vue.container.querySelector("pre")?.textContent).toBe(
        etape(name, result).technical ?? "",
      );
    });

  test("le détail replié perd l'enveloppe écrite pour le modèle", async () => {
    const result = attachedTextAnswer(await readAttachedText(pieceInconnue));
    expect(result).toContain("<untrusted_data");
    expect(etape("read_attached_text", result).technical).not.toContain(
      "untrusted",
    );
  });

  test("la même phrase dans la réponse d'un autre outil, ou plus loin, n'est pas un échec", async () => {
    const result = attachedTextAnswer(await readAttachedText(pieceInconnue));
    expect(etape("message_bot", result).failed).toBe(false);
    expect(etape("message_bot", "Error: cité").failed).toBe(false);
    expect(etape("read_attached_text", `Lu.\n${result}`).failed).toBe(false);
  });

  test("une lecture réussie se dit toujours faite", () => {
    setLocale("fr");
    expect(
      etape(
        "read_attached_text",
        attachedTextAnswer({
          text: "Bonjour",
          isError: false,
          truncated: false,
        }),
      ),
    ).toMatchObject({ failed: false, label: "A lu un fichier joint" });
  });
});

/**
 * La porte des validations lève ses réponses comme des erreurs, que l'outil d'un dossier rend derrière
 * sa phrase d'échec. Aucune n'est un échec : dite « sans succès », une commande en cours ou déjà faite
 * serait relancée.
 */
describe("un dossier partagé que la porte des validations arrête", () => {
  const FAIT = "A exécuté une commande";
  for (const [nom, message, statut, ligne, phrase] of [
    [
      "autorisée, en cours",
      APPROVED_IN_PROGRESS,
      { unfinished: "allowed" },
      `${FAIT}, autorisé`,
      "Vous l'avez autorisée.",
    ],
    [
      "issue inconnue",
      OUTCOME_UNKNOWN,
      { unfinished: "maybe-run" },
      `${FAIT}, peut-être fait`,
      "on ne sait pas si elle a abouti",
    ],
    [
      "peut-être faite",
      MAYBE_RUN,
      { unfinished: "maybe-run" },
      `${FAIT}, peut-être fait`,
      "",
    ],
    [
      "faite par la personne",
      HANDLED_BY_PERSON,
      {},
      FAIT,
      "Vous l'avez fait vous-même.",
    ],
    [
      "refusée par la personne",
      DECLINED_BY_PERSON,
      { refused: true },
      "Bloqué : Exécuter une commande",
      "",
    ],
    [
      "attend déjà sa réponse",
      ALREADY_WAITING,
      { refused: true },
      "Bloqué : Exécuter une commande",
      "Cette demande attend déjà votre réponse.",
    ],
  ] as const)
    test(nom, async () => {
      setLocale("fr");
      const result = await dossier(new ApprovalRefusedError(message));
      expect(result).toContain(message);
      const lue = etape("host_run_command", result);
      expect(lue).toMatchObject({ failed: false, refused: false, ...statut });
      expect(lue.output).toContain(phrase);
      expect(lue.output).not.toContain(message);
      const vue = dessiner(seule("host_run_command", result));
      expect(await vue.findByText(ligne)).toBeTruthy();
      expect(vue.container.textContent).toContain(phrase);
      expect(vue.container.textContent).not.toContain(message);
      expect(vue.container.textContent).not.toContain("sans succès");
    });
});

test("un outil que le collègue n'a pas garde sa phrase", () => {
  setLocale("fr");
  expect(
    etape(
      "read_skill",
      "Error: Model tried to call unavailable tool 'read_skill'. Available tools: a.",
    ).output,
  ).not.toBe(ETAPE);
});

/** Les outils des applications passent tous par `vendorAnswer` : une seule marque d'échec. */
describe("une lecture d'une application qui a échoué", () => {
  for (const name of [
    "mcp__savoir__search",
    "mcp__lasuite-drive__read_file",
    "mcp__lasuite-docs__read_document",
    "mcp__lecture-web__fetch",
    "mcp__messagerie__read_mail",
  ])
    test(`${name} : dit sans succès`, async () => {
      setLocale("fr");
      const result = vendorAnswer({ text: "illisible", isError: true });
      expect(etape(name, result).failed).toBe(true);
      expect(
        etape(name, vendorAnswer({ text: "lu", isError: false })).failed,
      ).toBe(false);
      const vue = dessiner(seule(name, result));
      expect(await vue.findByText(/, sans succès$/)).toBeTruthy();
    });
});

test("la ligne repliée ne compte pas une lecture échouée parmi les lectures faites", async () => {
  setLocale("fr");
  const ratee = etape(
    "load_skill",
    String(await loadSkillTool([]).execute({ skill: "absente" })),
  );
  const lue = etape("load_skill", "# Méthode");
  expect(summarise([ratee])).toBe("Essayé de lire une compétence");
  expect(summarise([lue, ratee])).toBe(
    "Lu une compétence et essayé de lire une compétence",
  );
  const page = (failed: boolean) => ({
    ...lue,
    kind: "fetch" as const,
    pages: 1,
    failed,
  });
  expect(summarise([page(false), page(true), page(true)])).toBe(
    "Lu 1 page et essayé de lire 2 pages",
  );
  const fichier = (failed: boolean) => ({
    ...lue,
    kind: "file" as const,
    failed,
  });
  expect(summarise([fichier(false), fichier(true)])).toBe(
    "Lu 1 fichier et essayé de lire 1 fichier",
  );
});
