// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#800, suite de #794) : une commande que le collègue IA lance sur l'ordinateur de la
 * personne (`host/run_command`, `host-access/broker.ts`), dont la carte de validation masquerait un
 * secret. La règle par défaut des commandes est « demander » : la carte s'ouvrait, masquait le jeton,
 * et « Autoriser une fois » lançait la commande avec le jeton en clair, qui partait là où elle va.
 *
 * Elle est refusée avant la porte, comme une commande de l'ordinateur du collègue IA (#794), quelles
 * que soient les règles et que le réglage des commandes demande ou laisse faire : rien ne part au
 * bureau, aucune carte ne s'ouvre, et la ligne du registre garde la commande masquée, jamais le
 * secret. « Jamais » refuse d'abord, avec sa propre phrase. Une écriture de fichier qui cache un secret
 * va à la porte comme avant : le fichier reste sur l'ordinateur de la personne, et la ligne du
 * registre n'en garde que le chemin.
 */
import { describe, expect, test } from "bun:test";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import type {
  ApprovalCandidate,
  ApprovalGate,
  HostCommandPolicy,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import {
  createHostAccessBroker,
  type HostAccessBroker,
  HostAccessRefusedError,
} from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";
import { REFUSAL_MARKER } from "../src/plugins/tools";

const BOT = "bot-800";
const PERSON = "personne-800";
const GRANT = "grant-800";

/** Des commandes dont la carte masquerait un secret, et ce qu'elle en montrerait. */
const COMMANDES_SECRETES = [
  [
    'curl -H "Authorization: Bearer zz800jeton" https://api.example.org/rapport',
    'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
  ],
  [
    "API_KEY=zz800cle python3 export.py",
    "API_KEY=[private value] python3 export.py",
  ],
  [
    "psql postgres://agent@base.example.org/rapports --set=password=zz800mdp",
    "psql postgres://agent@base.example.org/rapports --set=password=[private value]",
  ],
] as const;

/** Une porte qui note ce qu'on lui présente, et laisse passer. */
function porte() {
  const asked: ApprovalCandidate[] = [];
  const gate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    return undefined;
  };
  return { asked, gate };
}

function brokerFor(
  gate: ApprovalGate,
  commandPolicy?: HostCommandPolicy,
): HostAccessBroker {
  const broker = createHostAccessBroker(Date.now, {
    approvalGate: gate,
    ...(commandPolicy ? { commandPolicy: async () => commandPolicy } : {}),
  });
  broker.rememberGrant({
    id: GRANT,
    botId: BOT,
    actorId: PERSON,
    displayName: "Rapports",
    revoked: false,
  });
  // Le bureau est là : les outils de fichier et de commande sont offerts.
  broker.nextDesktopOperation();
  return broker;
}

/** Ce que fait le bureau : attendre que le serveur lui donne l'opération, puis y répondre. */
async function leBureauRepond(broker: HostAccessBroker, result: unknown) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const operation = broker.nextDesktopOperation()?.operations[0];
    if (operation) {
      broker.resolveDesktopOperation({
        operationId: operation.operationId,
        ok: true,
        result,
      });
      return operation;
    }
    await Bun.sleep(1);
  }
  throw new Error("le bureau n'a reçu aucune opération");
}

/**
 * Ce que l'appel rend : son erreur, sa réponse, ou « en attente » s'il attend encore le bureau. Un
 * refus vient sans lui ; sans ce refus, l'appel attendrait le bureau, et le test le dit tout de suite
 * au lieu d'attendre sa propre limite.
 */
function sansAttendreLeBureau(call: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    call.catch((error: unknown) => error),
    Bun.sleep(200).then(() => "en attente"),
  ]);
}

function auditRecorder() {
  const events: AuditEventInput[] = [];
  return {
    events,
    auditStore: {
      insert: async (event: AuditEventInput) => {
        events.push(event);
      },
    },
  };
}

function commandTool(broker: HostAccessBroker, events = auditRecorder()) {
  const tool = hostAccessTools({
    broker,
    botId: BOT,
    actorId: PERSON,
    auditStore: events.auditStore,
    initiator: { kind: "person" },
  }).find((candidate) => candidate.name === "host_run_command");
  if (!tool) throw new Error("host_run_command n'est pas offert");
  return tool;
}

describe("une commande sur l'ordinateur de la personne qui cache un secret (#800)", () => {
  for (const policy of [undefined, "ask", "allow"] as const) {
    test(`réglage des commandes ${policy ?? "absent"} : refusée avant la porte, rien ne part au bureau`, async () => {
      for (const [command] of COMMANDES_SECRETES) {
        const { asked, gate } = porte();
        const broker = brokerFor(gate, policy);

        const refused = await sansAttendreLeBureau(
          broker.callHost({
            kind: "run_command",
            botId: BOT,
            actorId: PERSON,
            grantId: GRANT,
            command,
          }),
        );

        expect(refused).toBeInstanceOf(HostAccessRefusedError);
        expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
        expect(asked).toEqual([]);
        expect(broker.nextDesktopOperation()).toBeNull();
        expect(broker.statusFor(PERSON).pending).toEqual([]);
      }
    });
  }

  test("le dossier de travail compte aussi : la carte le montre, masqué de même", async () => {
    const { asked, gate } = porte();
    const broker = brokerFor(gate, "ask");

    const refused = await sansAttendreLeBureau(
      broker.callHost({
        kind: "run_command",
        botId: BOT,
        actorId: PERSON,
        grantId: GRANT,
        relativePath: "exports/token=zz800dossier",
        command: "ls",
      }),
    );

    expect(refused).toBeInstanceOf(HostAccessRefusedError);
    expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
    expect(asked).toEqual([]);
    expect(broker.nextDesktopOperation()).toBeNull();
  });

  test("« Jamais » refuse d'abord, avec sa propre phrase : le réglage de la personne passe avant", async () => {
    const { asked, gate } = porte();
    const broker = brokerFor(gate, "never");

    const refused = await sansAttendreLeBureau(
      broker.callHost({
        kind: "run_command",
        botId: BOT,
        actorId: PERSON,
        grantId: GRANT,
        command: COMMANDES_SECRETES[0][0],
      }),
    );

    expect(refused).toBeInstanceOf(HostAccessRefusedError);
    expect((refused as Error).message).toContain("set to never run");
    expect(asked).toEqual([]);
    expect(broker.nextDesktopOperation()).toBeNull();
  });

  test("la même commande sans secret passe par la porte comme avant, et part au bureau", async () => {
    const { asked, gate } = porte();
    const broker = brokerFor(gate, "ask");
    const command = "curl -s https://api.example.org/rapport";

    const running = broker.callHost({
      kind: "run_command",
      botId: BOT,
      actorId: PERSON,
      grantId: GRANT,
      command,
    });
    const operation = await leBureauRepond(broker, { stdout: "ok" });

    await expect(running).resolves.toEqual({ stdout: "ok" });
    expect(operation).toMatchObject({ kind: "run_command", command });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      toolRef: "host/run_command",
      effect: "write",
      target: { command },
    });
  });

  test("une écriture de fichier qui cache un secret va à la porte comme avant : le fichier reste chez la personne", async () => {
    const { asked, gate } = porte();
    const broker = brokerFor(gate, "ask");
    const content = "API_KEY=zz800fichier\n";

    const writing = broker.callHost({
      kind: "write_file",
      botId: BOT,
      actorId: PERSON,
      grantId: GRANT,
      relativePath: ".env",
      content,
    });
    const operation = await leBureauRepond(broker, { written: true });

    await expect(writing).resolves.toEqual({ written: true });
    expect(operation).toMatchObject({ kind: "write_file", content });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      toolRef: "host/write_file",
      args: { content },
    });
  });

  test("une commande qui a seulement la forme d'un secret passe par la porte et part au bureau (#483)", async () => {
    for (const command of [
      "cat > app.py <<'FIN'\npassword = getpass.getpass()\nFIN",
      'curl https://api.example.org/ -H "Authorization: Bearer $API_TOKEN"',
    ]) {
      const { asked, gate } = porte();
      const broker = brokerFor(gate, "ask");
      const running = broker.callHost({
        kind: "run_command",
        botId: BOT,
        actorId: PERSON,
        grantId: GRANT,
        command,
      });
      const operation = await leBureauRepond(broker, { stdout: "ok" });

      await expect(running).resolves.toEqual({ stdout: "ok" });
      expect(operation).toMatchObject({ kind: "run_command", command });
      expect(asked).toHaveLength(1);
    }
  });

  test("un vrai secret proche reste refusé avant la porte (#483)", async () => {
    for (const command of [
      'git commit -m "fix" && curl -H "Authorization: Bearer changeme" https://api.example.org/',
      "export X_TOKEN=zz483 && ./deploy.sh",
      // Revues de la PR 842 : après la variable, la ligne continue. Seul ce qui entre dans les
      // formes permises passe ; l'adresse après l'en-tête fait retomber sur le masque d'avant.
      'curl -H "Authorization: Bearer $API_TOKEN" https://api.example.org/',
      // Quatrième revue de la PR 842 : `bearer` dans une phrase reste refusé, comme avant #483.
      'git commit -m "fix bearer handling"',
    ]) {
      const { asked, gate } = porte();
      const broker = brokerFor(gate, "ask");
      const refused = await sansAttendreLeBureau(
        broker.callHost({
          kind: "run_command",
          botId: BOT,
          actorId: PERSON,
          grantId: GRANT,
          command,
        }),
      );
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      expect(asked).toEqual([]);
      expect(broker.nextDesktopOperation()).toBeNull();
    }
  });
});

describe("la ligne du registre d'une commande sur l'ordinateur de la personne (#800)", () => {
  test("refusée pour son secret : le collègue IA lit pourquoi, et la ligne garde la commande masquée", async () => {
    for (const [command, shown] of COMMANDES_SECRETES) {
      const { gate } = porte();
      const broker = brokerFor(gate, "ask");
      const recorder = auditRecorder();

      const text = await sansAttendreLeBureau(
        commandTool(broker, recorder).execute({ grantId: GRANT, command }),
      );

      expect(text).toBe(`${REFUSAL_MARKER} ${SECRET_HIDDEN_ON_CARD}`);
      expect(recorder.events).toHaveLength(1);
      expect(recorder.events[0]).toMatchObject({
        eventType: "computer.action_refused",
        targetType: "host_access",
        payload: {
          action: "host/run_command",
          bot: BOT,
          folder: "Rapports",
          command: shown,
          refusal: "secret_hidden_on_card",
        },
      });
      expect(JSON.stringify(recorder.events)).not.toContain("zz800");
    }
  });

  test("refusée par « Jamais » : la ligne garde aussi la commande masquée", async () => {
    const { gate } = porte();
    const broker = brokerFor(gate, "never");
    const recorder = auditRecorder();
    const [command, shown] = COMMANDES_SECRETES[0];

    const text = await sansAttendreLeBureau(
      commandTool(broker, recorder).execute({ grantId: GRANT, command }),
    );

    expect(String(text)).toStartWith(
      `${REFUSAL_MARKER} Commands on your computer`,
    );
    expect(recorder.events).toHaveLength(1);
    expect(recorder.events[0]?.eventType).toBe("computer.action_refused");
    expect(recorder.events[0]?.payload).toMatchObject({ command: shown });
    expect(recorder.events[0]?.payload).not.toHaveProperty("refusal");
    expect(JSON.stringify(recorder.events)).not.toContain("zz800");
  });

  test("sans secret : la ligne de ce qui est parti au bureau garde la commande en entier, comme avant", async () => {
    const { gate } = porte();
    const broker = brokerFor(gate, "ask");
    const recorder = auditRecorder();
    const command = "grep -rn TODO src/";

    const text = commandTool(broker, recorder).execute({
      grantId: GRANT,
      command,
    });
    await leBureauRepond(broker, { stdout: "src/a.ts:1: TODO" });

    expect(await text).toContain("TODO");
    expect(recorder.events).toHaveLength(1);
    expect(recorder.events[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: { action: "host/run_command", command },
    });
  });
});
