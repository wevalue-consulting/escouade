// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#823, suite de la PR 821) : `GET /api/approvals` ne porte en entier que le texte d'une
 * action d'un ordinateur qui attend encore sa décision.
 *
 * Depuis #804, la carte d'une action de l'ordinateur d'un collègue IA ou d'un dossier partagé de
 * l'ordinateur de l'agent reçoit ses textes en entier (`cardLimitsOf`). La route rend les cent
 * dernières demandes, que l'écran relit toutes les dix secondes : une commande ou un fichier de
 * plusieurs centaines de kilo-octets, déjà décidé, repartait en entier à chaque lecture, alors
 * qu'aucune carte ne le montre plus. Une demande décidée reprend l'aperçu ordinaire (2 000
 * caractères par texte) ; une demande en attente, et toute autre action, ne changent pas.
 */
import { describe, expect, test } from "bun:test";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalAction,
  type ApprovalRecord,
  type ApprovalStore,
} from "../src/approvals/types";

const OWNER = "personne-823";

/** Plus long que ce qu'une carte ordinaire montre, avec une fin qu'on reconnaît. */
const long = (fin: string) =>
  `debut ${"x".repeat(APPROVAL_PREVIEW_CHARS * 20)} ${fin}`;

function record(
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  target: Record<string, unknown> | null,
  status: ApprovalRecord["status"],
  decision: ApprovalRecord["decision"],
): ApprovalRecord {
  return {
    id,
    ownerUserId: OWNER,
    action: {
      actorId: OWNER,
      botId: "bot-823",
      toolRef,
      effect: "write",
      scope: toolRef.startsWith("host/") ? "dossier-823" : "workspace",
      args,
      target,
      runId: `run-${id}`,
      threadId: `fil-${id}`,
      toolCallId: `appel-${id}`,
      actionDigest: `empreinte-${id}`,
    } as unknown as ApprovalAction,
    status,
    decision,
    result: null,
    createdAt: new Date("2026-12-15T10:00:00Z"),
    decidedAt: decision ? new Date("2026-12-15T10:01:00Z") : null,
    consumedAt: null,
    completedAt: null,
  };
}

const COMMANDE = long("fin-commande-823");
const CONTENU = long("fin-fichier-823");
const TEXTE = long("fin-texte-823");

const DEMANDES = [
  // En attente : la carte la montre, en entier.
  record(
    "attend",
    "computer_run_command",
    { command: COMMANDE },
    { command: COMMANDE },
    "pending",
    null,
  ),
  // Autorisée, en cours : sa carte s'est repliée sur sa réponse.
  record(
    "autorisee",
    "computer_run_command",
    { command: COMMANDE },
    { command: COMMANDE },
    "approved",
    "allow_once",
  ),
  // Décidée mais encore marquée « pending » : elle n'attend plus la personne.
  record(
    "decidee",
    "computer_type",
    { text: TEXTE },
    null,
    "pending",
    "allow_once",
  ),
  // Terminée, dans un dossier partagé de l'ordinateur de l'agent.
  record(
    "terminee",
    "host/write_file",
    {
      kind: "write_file",
      botId: "bot-823",
      actorId: OWNER,
      grantId: "dossier-823",
      relativePath: "rapport.md",
      content: CONTENU,
    },
    {
      grantId: "dossier-823",
      displayName: "Rapports",
      relativePath: "rapport.md",
    },
    "completed",
    "allow_once",
  ),
  // Refusée, sur l'ordinateur de l'agent : la commande est aussi dans la cible.
  record(
    "refusee",
    "host/run_command",
    {
      kind: "run_command",
      botId: "bot-823",
      actorId: OWNER,
      grantId: "dossier-823",
      command: COMMANDE,
    },
    { grantId: "dossier-823", displayName: "Rapports", command: COMMANDE },
    "denied",
    "deny",
  ),
  // L'envoi d'une application, décidé : sa carte le montre en entier (#232), et rien ne change.
  record(
    "application",
    "slack/send_message",
    { channel: "equipe", text: CONTENU },
    null,
    "completed",
    "allow_once",
  ),
];

function memoryStore(): ApprovalStore {
  return {
    enabled: async () => true,
    list: async (owner: string) =>
      DEMANDES.filter((row) => row.ownerUserId === owner).map((row) =>
        structuredClone(row),
      ),
    rules: async () => [],
  } as unknown as ApprovalStore;
}

type Demande = {
  id: string;
  action: {
    args: Record<string, unknown>;
    target: Record<string, unknown> | null;
  };
};

async function boite(): Promise<Map<string, Demande>> {
  const service = createApprovalService(memoryStore());
  const routes = createApprovalRoutes(service, async (context, next) => {
    context.set("actor", {
      id: OWNER,
      email: "personne@atlas.test",
      role: "user",
    } as never);
    await next();
  });
  const response = await routes.request("/");
  expect(response.status).toBe(200);
  const { requests } = (await response.json()) as { requests: Demande[] };
  return new Map(requests.map((request) => [request.id, request]));
}

/** Coupé comme sur une carte ordinaire : le début, pas la fin, et pas plus de 2 000 caractères. */
function coupe(text: unknown, fin: string) {
  expect(typeof text).toBe("string");
  expect(text as string).toStartWith("debut ");
  expect(text as string).not.toContain(fin);
  expect((text as string).length).toBeLessThanOrEqual(APPROVAL_PREVIEW_CHARS);
}

describe("GET /api/approvals ne porte en entier que le texte d'une action d'un ordinateur en attente (#823)", () => {
  test("une action d'un ordinateur en attente : son texte entier, appel et cible", async () => {
    const attend = (await boite()).get("attend");
    expect(attend?.action.args.command).toBe(COMMANDE);
    expect(attend?.action.target?.command).toBe(COMMANDE);
  });

  test("une action d'un ordinateur décidée : l'aperçu ordinaire, appel et cible", async () => {
    const demandes = await boite();
    const autorisee = demandes.get("autorisee");
    coupe(autorisee?.action.args.command, "fin-commande-823");
    coupe(autorisee?.action.target?.command, "fin-commande-823");
    coupe(demandes.get("decidee")?.action.args.text, "fin-texte-823");
  });

  test("dans un dossier partagé de l'ordinateur de l'agent, décidée : l'aperçu ordinaire, appel et cible", async () => {
    const demandes = await boite();
    coupe(demandes.get("terminee")?.action.args.content, "fin-fichier-823");
    const refusee = demandes.get("refusee");
    coupe(refusee?.action.args.command, "fin-commande-823");
    coupe(refusee?.action.target?.command, "fin-commande-823");
    // Le reste de l'appel ne change pas : la coupe ne vise que les textes longs.
    expect(refusee?.action.target?.displayName).toBe("Rapports");
    expect(demandes.get("terminee")?.action.args.relativePath).toBe(
      "rapport.md",
    );
  });

  test("l'envoi d'une application, décidé : tel que le service le rend, en entier", async () => {
    const service = createApprovalService(memoryStore());
    const attendu = (await service.inbox(OWNER)).requests.find(
      (request) => request.id === "application",
    );
    const application = (await boite()).get("application");
    expect(application?.action.args.text).toBe(CONTENU);
    expect(application?.action.args).toEqual(
      attendu?.action.args as Record<string, unknown>,
    );
  });

  test("la réponse pèse le texte de la seule demande en attente, pas celui des demandes décidées", async () => {
    const service = createApprovalService(memoryStore());
    const routes = createApprovalRoutes(service, async (context, next) => {
      context.set("actor", {
        id: OWNER,
        email: "personne@atlas.test",
        role: "user",
      } as never);
      await next();
    });
    const poids = (await (await routes.request("/")).text()).length;
    // La commande de la demande en attente, deux fois (appel et cible), et l'envoi de l'application
    // (#232), mais aucun des cinq textes entiers des actions d'un ordinateur déjà décidées.
    expect(poids).toBeLessThan(COMMANDE.length * 2 + CONTENU.length + 30_000);
  });
});
