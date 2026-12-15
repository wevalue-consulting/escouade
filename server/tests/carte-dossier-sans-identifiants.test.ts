// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#823, suite de la PR 821) : la carte d'une action dans un dossier partagé de
 * l'ordinateur de l'agent (`host/*`) ne montre plus les identifiants internes de l'appel.
 *
 * La porte reçoit l'appel entier que le serveur envoie au bureau (`callHost`,
 * `host-access/broker.ts`) : la sorte d'opération, l'identifiant du collègue IA, celui de la
 * personne et celui du dossier. La carte les montrait sous « Kind », « Bot ID », « Actor ID » et
 * « Dossier partagé : host-grant-… », dans Escouade (en français comme en anglais) et sur Slack et
 * Teams, et le chemin sous « Relative path ». Le titre nomme déjà l'opération et le dossier, par le
 * nom que montrent les Paramètres. Les demandes viennent ici de la vraie porte, par les vrais outils
 * du dossier : l'appel a exactement la forme que le serveur lui donne.
 */
import { describe, expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { approvalDetails, approvalPhrase } from "@openbot/shared/tool-name";
import { createApprovalService } from "../src/approvals/service";
import {
  type ApprovalAction,
  type ApprovalContinuation,
  ApprovalNotFoundError,
  type ApprovalRecord,
  type ApprovalStore,
  withApprovalContext,
} from "../src/approvals/types";
import { approvalFields } from "../src/delivery/opentag";
import { createHostAccessBroker } from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";

const OWNER = "personne-823";
const GRANT = "host-grant-15407-1794112361547002000";

function memoryStore(): ApprovalStore {
  const records = new Map<string, ApprovalRecord>();
  const require = (owner: string, id: string) => {
    const row = records.get(id);
    if (!row || row.ownerUserId !== owner) throw new ApprovalNotFoundError();
    return row;
  };
  return {
    enabled: async () => true,
    setEnabled: async () => undefined,
    open: async (action: ApprovalAction) => {
      const row: ApprovalRecord = {
        id: crypto.randomUUID(),
        ownerUserId: action.actorId,
        action: structuredClone(action),
        status: "pending",
        decision: null,
        result: null,
        createdAt: new Date(),
        decidedAt: null,
        consumedAt: null,
        completedAt: null,
      };
      records.set(row.id, row);
      return structuredClone(row);
    },
    get: async (owner, id) => structuredClone(require(owner, id)),
    list: async (owner) =>
      [...records.values()]
        .filter((row) => row.ownerUserId === owner)
        .map((row) => structuredClone(row)),
    decide: async (owner, id) => structuredClone(require(owner, id)),
    consume: async () => false,
    saveResult: async () => false,
    finish: async () => undefined,
    rules: async () => [],
    revoke: async () => undefined,
  };
}

function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  const toolCallId = crypto.randomUUID();
  return {
    runId: crypto.randomUUID(),
    threadId: `fil-${toolCallId}`,
    toolCallId,
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** La carte d'une action du collègue IA dans le dossier « Rapports », telle qu'Escouade la reçoit. */
async function carteDuDossier(
  toolName: "host_run_command" | "host_write_file",
  args: Record<string, unknown>,
) {
  const store = memoryStore();
  const service = createApprovalService(store);
  const broker = createHostAccessBroker(Date.now, {
    approvalGate: (candidate) => service.gate(candidate),
    commandPolicy: async () => "ask",
  });
  broker.rememberGrant({
    id: GRANT,
    botId: "bot-823",
    actorId: OWNER,
    displayName: "Rapports",
    revoked: false,
  });
  broker.nextDesktopOperation();
  const tool = hostAccessTools({
    broker,
    botId: "bot-823",
    actorId: OWNER,
    auditStore: { insert: async () => undefined },
    initiator: { kind: "person" },
  }).find((candidate) => candidate.name === toolName);
  if (!tool) throw new Error(`${toolName} n'est pas offert`);
  const input = { grantId: GRANT, ...args };
  const answer = await Promise.race([
    withApprovalContext(continuation(toolName, input), () =>
      tool.execute(input),
    ).catch((error: unknown) => error),
    Bun.sleep(1_000).then(() => "en attente du bureau"),
  ]);
  expect(answer).toBeInstanceOf(HeadlessToolSuspension);
  const { requests } = await service.inbox(OWNER);
  expect(requests).toHaveLength(1);
  const action = requests[0]?.action;
  if (!action) throw new Error("Aucune carte");
  return action;
}

const INTERNES =
  /Kind|Bot ID|Actor ID|Grant ID|bot-823|personne-823|host-grant|write_file|run_command/;

describe("la carte d'un dossier partagé ne montre plus les identifiants de l'appel (#823)", () => {
  test("l'appel porte bien ces identifiants : la carte, elle, les tait, en français", async () => {
    const carte = await carteDuDossier("host_write_file", {
      path: "notes/todo.txt",
      content: "Relire le rapport",
    });
    // Ce que la porte a reçu : l'appel entier du serveur au bureau.
    expect(carte.args).toMatchObject({
      kind: "write_file",
      botId: "bot-823",
      actorId: OWNER,
      grantId: GRANT,
    });
    const lignes = approvalDetails(carte.args, "fr", carte.toolRef);
    expect(lignes).toEqual([
      { label: "Chemin", value: "notes/todo.txt" },
      { label: "Contenu", value: "Relire le rapport" },
    ]);
    // Le titre nomme l'opération et le dossier, par son nom.
    expect(approvalPhrase(carte, "fr")).toBe(
      "enregistrer un fichier notes/todo.txt dans Rapports",
    );
  });

  test("une commande : son dossier de travail, la commande et l'accès en écriture, en français", async () => {
    const carte = await carteDuDossier("host_run_command", {
      path: "sorties",
      command: "ls -la",
      writable: true,
    });
    expect(approvalDetails(carte.args, "fr", carte.toolRef)).toEqual([
      { label: "Dossier de travail", value: "sorties" },
      { label: "Commande", value: "ls -la" },
      { label: "Peut modifier le dossier", value: "Oui" },
    ]);
  });

  test("en anglais, et sur la carte Slack et Teams : sans identifiants non plus", async () => {
    const carte = await carteDuDossier("host_run_command", {
      command: "ls -la",
    });
    const anglais = approvalDetails(carte.args, "en", carte.toolRef);
    expect(anglais.map(({ label }) => label)).toEqual(["Command", "Writable"]);
    const slack = approvalFields(carte.args, carte.toolRef);
    expect(slack.map(({ label }) => label)).toEqual(["Command", "Writable"]);
    for (const { label, value } of [...anglais, ...slack]) {
      expect(label).not.toMatch(INTERNES);
      expect(value).not.toMatch(INTERNES);
    }
  });

  test("seuls les outils d'un dossier partagé taisent ces noms : une application garde son « kind »", () => {
    expect(
      approvalDetails(
        { kind: "invoice", botId: "x" },
        "fr",
        "composio-quickbooks/create",
      ).map(({ label }) => label),
    ).toEqual(["Kind", "Bot ID"]);
  });
});
