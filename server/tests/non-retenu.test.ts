// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planModelForEnvironment } from "../src/agents/plan-model";
import {
  type ApprovedActionDependencies,
  createApprovedActionExecutor,
} from "../src/approvals/execute";
import { approvalAction } from "../src/approvals/types";
import { runtimeModelForEnvironment } from "../src/copilot";
import { fermerLesFonctionsNonRetenues } from "../src/fonctions-non-retenues";
import { modelSourceFor } from "../src/model-catalogue";

/**
 * Fonctions d'OpenBot non retenues par Escouade (#181, spec 09 §1, trois points en v1) : les
 * abonnements ne font plus tomber le serveur, et le courtier `host-access` n'est plus branché. Le
 * démarrage du serveur complet avec ces variables est dans `non-retenu.integration.test.ts`.
 */

/** Ce que le bureau d'OpenBot écrivait pour chaque abonnement, harnais compris. */
const abonnements = {
  claude: {
    CLAUDE_CODE_OAUTH_TOKEN: "jeton-d-abonnement",
    PICKED_HARNESS_IMAGE: "ghcr.io/copilotkit/openbot-agent-claude-sdk:0.3.3",
    PICKED_HARNESS_URL: "http://127.0.0.1:9876",
    MANAGED_AGENT_TOKEN: "jeton-du-harnais",
  },
  chatgpt: {
    CHATGPT_AUTH_FILE: "/run/openbot/chatgpt-auth.json",
    PICKED_HARNESS_IMAGE:
      "ghcr.io/copilotkit/openbot-agent-langgraph-agui:0.3.3",
    PICKED_HARNESS_URL: "http://127.0.0.1:9876",
    MANAGED_AGENT_TOKEN: "jeton-du-harnais",
  },
} as const;

describe("les abonnements ChatGPT et Claude", () => {
  test.each([
    ["CLAUDE_CODE_OAUTH_TOKEN seule", { CLAUDE_CODE_OAUTH_TOKEN: "jeton" }],
    ["CHATGPT_AUTH_FILE seule", { CHATGPT_AUTH_FILE: "/auth.json" }],
    [
      "les deux à la fois",
      { CLAUDE_CODE_OAUTH_TOKEN: "jeton", CHATGPT_AUTH_FILE: "/auth.json" },
    ],
    ["l'abonnement Claude et son harnais", abonnements.claude],
    ["l'abonnement ChatGPT et son harnais", abonnements.chatgpt],
    [
      "un harnais apporté",
      { ...abonnements.chatgpt, PICKED_HARNESS_SOURCE: "byo" },
    ],
  ] as const)("%s : aucun plan, et rien ne lève", (_cas, environnement) => {
    expect(planModelForEnvironment(environnement)).toBeUndefined();
  });

  test.each(["claude", "chatgpt"] as const)(
    "le modèle chargé au démarrage n'a pas de plan, et sa source n'est pas « Abonnement » (%s)",
    (abonnement) => {
      const environnement = {
        ...abonnements[abonnement],
        OPENAI_BASE_URL: "https://albert.example/v1",
      };
      // `index.ts` l'appelle au chargement : il levait, et le serveur ne démarrait pas.
      const modele = runtimeModelForEnvironment(
        { provider: "openai", defaultModel: "albert-large" },
        environnement,
      );
      expect(modele.plan).toBeUndefined();
      expect(modelSourceFor(modele, environnement)).toBe("gateway");
    },
  );

  // Escouade (#206) : la porte de `sovereign-defaults.ts` les retire avant tout autre module, et
  // le démarrage nomme celles qui étaient posées (`fonctions-non-retenues.ts`).
  test("le démarrage nomme les variables posées, et elles seules", () => {
    const nommees = (environnement: Record<string, string | undefined>) =>
      fermerLesFonctionsNonRetenues({ ...environnement })
        .variablesDuBureauEtDuMobile;
    expect(nommees({})).toEqual([]);
    expect(
      nommees({
        CLAUDE_CODE_OAUTH_TOKEN: "  ",
        CHATGPT_AUTH_FILE: "",
        OPENAI_API_KEY: "cle",
      }),
    ).toEqual([]);
    expect(nommees(abonnements.claude)).toEqual(["CLAUDE_CODE_OAUTH_TOKEN"]);
    expect(nommees({ ...abonnements.claude, ...abonnements.chatgpt })).toEqual([
      "CHATGPT_AUTH_FILE",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ]);
  });
});

/**
 * `index.ts` ne s'importe pas : il démarre le serveur. Ce qu'il branche se lit donc dans son texte,
 * comme `apprentissage-cablage.test.ts` le fait.
 */
describe("index.ts ne branche plus le courtier `host-access`", () => {
  const index = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");

  test("ni courtier, ni outils `host_*`, ni garde, ni jeton du bureau", () => {
    expect(index).not.toContain("./host-access/");
    expect(index).not.toContain("createHostAccessBroker");
    expect(index).not.toContain("hostAccessTools");
    expect(index).not.toContain("guardHostAccess");
    expect(index).not.toContain("OPENBOT_DESKTOP_HOST_TOKEN");
  });

  test("une approbation qui nomme un outil `host_*` ne trouve aucun outil", () => {
    expect(index).toContain("hostTools: () => [],");
  });

  test("autorisée, une validation en attente sur `host_list_folders` est refusée, et rien ne part", async () => {
    const appels: unknown[] = [];
    // Les dépendances qu'`index.ts` donne à l'exécuteur, pour ce qui compte ici : aucun outil `host_*`.
    const execute = createApprovedActionExecutor({
      sourceFor: async () => ({ channelId: "canal" }),
      gate: async () => undefined,
      computerTools: async () => [],
      hostTools: () => [],
      callTool: async (input: unknown) => {
        appels.push(input);
        return { text: "parti", isError: false };
      },
      answer: (result: { text: string }) => result.text,
      privateShareToolRef: "openbot/private_share",
      refusalMarker: "REFUSED:",
      personInitiator: { kind: "person", id: "" },
      coordinationCall: async (input: unknown) => {
        appels.push(input);
        return null;
      },
      credentialActorFor: async () => "personne",
    } as unknown as ApprovedActionDependencies);
    const action = approvalAction({
      actorId: "personne",
      botId: "general",
      toolRef: "host-access/list_folders",
      effect: "read",
      scope: "host-access",
      args: {},
      target: { serverId: "host-access", toolName: "list_folders" },
      continuation: {
        runId: "run",
        threadId: "fil",
        toolCallId: "appel",
        toolName: "host_list_folders",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    });
    await expect(execute(action)).rejects.toThrow(
      "That host tool is no longer available.",
    );
    expect(appels).toEqual([]);
  });
});

describe("`.env.example`", () => {
  const exemple = readFileSync(
    join(import.meta.dir, "../../.env.example"),
    "utf8",
  );
  const section = "# Non retenu par Escouade\n";

  test("ne propose plus les abonnements", () => {
    expect(exemple).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(exemple).not.toContain("CHATGPT_AUTH_FILE");
  });

  test("range Twilio, Expo et SES sous « Non retenu par Escouade », et nulle part ailleurs", () => {
    expect(exemple.split(section)).toHaveLength(2);
    const [avant, apres] = exemple.split(section) as [string, string];
    for (const variable of [
      "TWILIO_ACCOUNT_SID=",
      "TWILIO_AUTH_TOKEN=",
      "TWILIO_VERIFY_SERVICE_SID=",
      "TWILIO_FROM_NUMBER=",
      "DELIVERY_PUBLIC_URL=",
      "EXPO_PROJECT_ID=",
      "EXPO_ACCESS_TOKEN=",
      "OPENBOT_EXPO_PUSH=",
      "OPENBOT_INBOUND_EMAIL_DOMAIN=",
      "OPENBOT_INBOUND_EMAIL_SNS_TOPIC_ARNS=",
    ]) {
      expect({ variable, avant: avant.includes(variable) }).toEqual({
        variable,
        avant: false,
      });
      expect({ variable, apres: apres.includes(`# ${variable}`) }).toEqual({
        variable,
        apres: true,
      });
    }
  });
});
