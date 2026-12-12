// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  currentApprovalContext,
  withApprovalContext,
} from "@openbot/toolkit/continuation";
import { withSourceThread } from "../src/agents/source-thread";
import type { AuditInitiator } from "../src/audit";
import {
  ALREADY_FETCHED,
  runCalls,
  withAppCallsOf,
} from "../src/plugins/run-calls";
import { PluginRefusedError } from "../src/plugins/store";
import { grantedTools } from "../src/plugins/tools";

const lireEnContexte = (id: string, travail: () => Promise<string>) =>
  withApprovalContext(
    {
      runId: "tour",
      threadId: "fil",
      toolCallId: id,
      toolName: "lire",
      args: {},
      messages: [],
      context: [],
      state: {},
      forwardedProps: {},
    },
    travail,
  );

test("un appel différé et son contrôle de réutilisation gardent chacun leur continuation", async () => {
  const file = runCalls(1);
  const liberer = Promise.withResolvers<void>();
  const courant = () => currentApprovalContext()?.toolCallId;
  const premier = lireEnContexte("premier", () =>
    file.call(null, async () => {
      await liberer.promise;
      return { text: String(courant()) };
    }),
  );
  const second = lireEnContexte("second", () =>
    file.call("page", async () => ({
      text: String(courant()),
      canReuse: async () => courant() === "troisième",
    })),
  );
  const troisieme = lireEnContexte("troisième", () =>
    file.call(
      "page",
      async () => {
        throw new Error("Lecture déjà faite");
      },
      async (canReuse) => ((await canReuse()) ? null : "mauvaise continuation"),
    ),
  );
  liberer.resolve();
  expect(await Promise.all([premier, second, troisieme])).toEqual([
    "premier",
    "second",
    `${ALREADY_FETCHED}\n\nsecond`,
  ]);
});

function banc() {
  const file = runCalls();
  const envois: string[] = [];
  const controles: string[] = [];
  let autorisation: "permanente" | "unique" | "retirée" | "autre compte" =
    "permanente";
  const lecture = async (
    acteur = "Alice",
    botId = "Olivier",
    fil = "source",
    initiator: AuditInitiator = { kind: "person" },
  ) => {
    const [outil] = await withSourceThread(fil, () =>
      withAppCallsOf(file, () =>
        grantedTools({
          actorId: acteur,
          botId,
          initiator,
          store: {
            listForAgent: async () => ({
              tools: [
                {
                  ref: "notion/notion-fetch",
                  toolName: "lire",
                  description: "",
                  inputSchema: { type: "object" },
                  destructive: false,
                  read: true,
                },
              ],
              skills: [],
            }),
            accountChoicesForServers: async () => new Map(),
            callTool: async ({ beforeVendorCall, onReusableRead }) => {
              onReusableRead?.(async () => true);
              await beforeVendorCall?.();
              return {
                text: `document de ${acteur} pour ${botId}`,
                isError: false,
              };
            },
          },
          credentialActorFor: async () => {
            controles.push(acteur);
            if (autorisation === "retirée")
              throw new PluginRefusedError("Accord retiré", null);
            return autorisation === "autre compte" ? "inconnu" : acteur;
          },
          spendOneTimeConsent: async () => {
            envois.push(acteur);
            if (autorisation === "unique") autorisation = "retirée";
          },
        }),
      ),
    );
    if (!outil) throw new Error("Lecture absente");
    return outil;
  };
  return {
    lecture,
    envois,
    controles,
    autoriser: (mode: typeof autorisation) => {
      autorisation = mode;
    },
  };
}

test("les copies de même autorité partagent une lecture, les autres repassent par leur propre porte", async () => {
  const { lecture, envois, controles } = banc();
  const [a, b] = await Promise.all([lecture(), lecture()]);
  const ref = { id: "page" };
  const [premiere, copie] = await Promise.all([a.execute(ref), b.execute(ref)]);
  expect(premiere).toContain("document de Alice pour Olivier");
  expect(copie).toContain(ALREADY_FETCHED);
  expect(envois).toEqual(["Alice"]);
  expect(controles).toEqual(["Alice", "Alice"]);
  for (const outil of [
    await lecture("Béatrice"),
    await lecture("Alice", "Camille"),
    await lecture("Alice", "Olivier", "autre fil"),
    await lecture("Alice", "Olivier", "source", {
      kind: "consultation",
      id: "consultation",
    }),
  ])
    expect(await outil.execute(ref)).not.toContain(ALREADY_FETCHED);
  expect(envois).toEqual(["Alice", "Béatrice", "Alice", "Alice", "Alice"]);
});

test("l'accord unique consommé, un autre compte et l'arrêt empêchent de réutiliser une réponse", async () => {
  const { lecture, autoriser, envois, controles } = banc();
  autoriser("unique");
  const outil = await lecture();
  const [accord, second] = await Promise.all([
    outil.execute({}),
    outil.execute({}),
  ]);
  expect(accord).toContain("document de Alice");
  expect(second).toContain("Accord retiré");
  expect(second).not.toContain("document de Alice");
  autoriser("autre compte");
  expect(await outil.execute({})).toContain(
    "Impossible de confirmer votre compte.",
  );
  autoriser("permanente");
  expect(await outil.execute({}, { signal: AbortSignal.abort() })).toContain(
    "arrêté",
  );
  expect(controles).toHaveLength(3);
  expect(envois).toEqual(["Alice"]);
});
