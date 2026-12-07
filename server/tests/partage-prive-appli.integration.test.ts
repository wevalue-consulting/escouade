// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le partage privé d'un envoi par application connectée, tel que le registre l'inscrit
 * (`mcp.call_rejected`, `refusal`). Le contrôle du partage de `calls.ts` ne tourne qu'en dehors du
 * plancher de la porte des validations : ici, un magasin d'applications sans porte.
 *
 * Escouade (#458) : un envoi que le contrôle dit déjà parti, sur un « Autoriser une fois » du
 * propriétaire, ne repart pas, et ce n'est pas un refus : aucune ligne `mcp.call_rejected`, qui se
 * lirait « refusé » pour un contenu parti.
 *
 * Escouade (#441) : `private_share_denied`, que la colonne « Décision » lit « L'agent a refusé… », ne
 * sert plus qu'au refus du propriétaire. Aucun tour où lui demander, une demande retirée avant sa
 * réponse, un accord qui n'a pas pu servir : chacun a son motif, et personne n'y a refusé.
 *
 * Escouade (#471) : l'accord est pris au nom de l'appel avant l'envoi. Si l'application tombe ensuite,
 * rien n'est parti, et le contrôle ne peut pas le savoir : rejoué, l'appel lit « peut-être parti »,
 * sans repartir, et sans la marque de refus que la conversation dessinerait. La simulation des règles
 * lit chaque motif sous le sien, et l'accord inutilisable est aussi essayé avec le vrai `useOnce`.
 *
 * Réels : le magasin des applications (`callTool`), le registre, et pour #441 et #471 le contrôle du
 * partage privé sur le vrai magasin des validations. Simulés : pour #458, le verdict du contrôle ; le
 * transport vers l'application, qui compte ce qu'on lui confie.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { notSentAgain } from "@openbot/shared/approval-outcomes";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq } from "drizzle-orm";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  type ApprovalStore,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalRequests,
  auditEvents,
  mcpServers,
  mcpTools,
} from "../src/db/schema";
import { users } from "../src/db/schema/core";
import type { ConnectedAppBroker } from "../src/plugins/broker";
import { useComposioClient } from "../src/plugins/composio";
import {
  createPluginStore,
  PluginRefusedError,
  PrivateShareSentError,
} from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import {
  type CheckPrivateShare,
  createPrivateShareCheck,
  PRIVATE_SHARE_SEND_AGAIN,
  type PrivateShareVerdict,
} from "../src/proactive/private-share";
import { recordedOf } from "../src/what-if";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const app = `slack-${suite}`;
const bot = `bot-${suite}`;
const owner = `owner-${suite}`;
const TOOL = "SLACK_SEND_MESSAGE";
const ref = `${app}/${TOOL}`;

const broker: ConnectedAppBroker = {
  authorizations: null,
  authProviderOf: async () => null,
  grantsFor: async () => [],
  listApps: async () => [],
  ensureAuthConfig: async () => "standing",
  deleteAuthConfig: async () => {},
  authorize: async () => ({
    redirectUrl: "https://vendor.example/consent",
    authorizationId: null,
  }),
  isConnected: async () => true,
  revoke: async () => true,
  connectionFields: async () => [],
  connectWithFields: async () => ({ accountId: "ca_1" }),
  revokeAccount: async () => {},
  accountName: async () => "owner",
  // Le compte est tenu chez le fournisseur : l'appel atteint le transport sans ligne de connexion.
  grantIsLocal: false,
};

/** Ce que le transport a reçu. */
const envoyes: unknown[] = [];
/** Pour #458 : les verdicts que rend le contrôle simulé, dans l'ordre. */
const verdicts: PrivateShareVerdict[] = [];

/** Un magasin d'applications sans porte des validations, avec ce contrôle du partage privé. */
function magasin(privateShareCheck: CheckPrivateShare) {
  return createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: {} as never,
    encryptionKey: "x".repeat(44),
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    broker,
    deploymentId: `escouade-${suite}`,
    privateShareCheck,
  });
}
const simule = magasin(async () => {
  const verdict = verdicts.shift();
  if (!verdict) throw new Error("aucun verdict prévu");
  return verdict;
});
const validations = createApprovalStore(database);
const reel = magasin(createPrivateShareCheck({ approvals: validations }));

async function clean() {
  await database.delete(mcpServers).where(eq(mcpServers.id, app));
  await database.delete(agents).where(eq(agents.id, bot));
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
});
afterAll(async () => {
  // Ses demandes de validation partent avec lui.
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});
/** Le transport vers l'application : il compte ce qu'on lui confie. */
function applicationQuiRepond() {
  useComposioClient({
    listActions: async () => [],
    execute: async (input) => {
      envoyes.push(input);
      return { successful: true, data: {}, error: null } as never;
    },
  });
}
beforeEach(async () => {
  await clean();
  envoyes.length = 0;
  verdicts.length = 0;
  applicationQuiRepond();
  await database
    .insert(agents)
    .values({ id: bot, name: "Helper", type: "built_in", configuration: {} });
  await database.insert(mcpServers).values({
    id: app,
    title: "Slack",
    vendor: "Composio",
    url: `composio://${app}`,
    provenance: "composio",
    authScheme: "OAUTH2",
    accountMode: "personal",
  });
  await database.insert(mcpTools).values({
    serverId: app,
    name: TOOL,
    vendorName: TOOL,
    description: "Send a message.",
    effect: "write",
    version: "1",
  });
  await simule.grant("mcp", ref, bot, `${owner}@example.test`);
});
afterEach(async () => {
  useComposioClient(null);
  await clean();
});

const envoi = (store: ReturnType<typeof magasin>) =>
  store.callTool({
    ref,
    args: { channel: "C458", text: "Les notes privées." },
    botId: bot,
    actorId: owner,
  });

/** Les lignes `mcp.call_rejected` de cet envoi, toutes celles du fichier. */
async function refusInscrits() {
  return database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.call_rejected"),
        eq(auditEvents.targetId, ref),
      ),
    );
}
const motif = (row: { payload: unknown }) =>
  (row.payload as { refusal?: string }).refusal;

test("#458 : un envoi déjà parti sur l'accord du propriétaire ne repart pas, et le registre n'y lit aucun refus", async () => {
  // Témoin : accordé, il part.
  verdicts.push({ status: "allowed", reason: "You allowed this share." });
  expect((await envoi(simule)).isError).toBe(false);
  expect(envoyes).toHaveLength(1);

  const deja = "This was already shared once, with the owner's permission.";
  const avant = (await refusInscrits()).length;
  verdicts.push({ status: "sent", message: deja });
  // Escouade (#471) : ni un refus ni une panne, et dit comme tel aux deux portes des outils.
  const leve = await envoi(simule).catch((error: unknown) => error);
  expect(leve).toBeInstanceOf(PrivateShareSentError);
  expect((leve as Error).message).toBe(deja);
  expect(envoyes).toHaveLength(1);
  expect((await refusInscrits()).length).toBe(avant);

  // Témoin : refusé, il ne part pas, et le registre l'inscrit.
  verdicts.push({
    status: "denied",
    message: "You declined sharing this with them. It was not sent.",
  });
  await expect(envoi(simule)).rejects.toThrow("You declined");
  expect(envoyes).toHaveLength(1);
  const rows = await refusInscrits();
  expect(rows.slice(avant).map(motif)).toEqual(["private_share_denied"]);
});

/* ------------------------------------------------------------------------------------------------
 * #441 : le vrai contrôle du partage privé, sur le vrai magasin des validations.
 * ---------------------------------------------------------------------------------------------- */

/** Ce que la simulation (`what-if.ts`) lit d'un refus du propriétaire. */
const REFUS_DU_PROPRIETAIRE =
  "The owner didn't let it share private information.";
/**
 * Escouade (#471, point 5) : ce que la simulation lit de chaque motif, mot pour mot. Sans son entrée
 * dans `what-if.ts`, une ligne se lisait « Every control let it through. » (`allowed`) pour un envoi
 * qui n'était pas parti, et aucun test n'échouait.
 */
const LU_PAR_LA_SIMULATION: Record<string, string> = {
  private_share_denied: REFUS_DU_PROPRIETAIRE,
  private_share_no_run:
    "It would have shared private information, and nothing in that send could ask the owner.",
  private_share_withdrawn:
    "It would have shared private information, and its request was withdrawn before the owner answered.",
  private_share_not_carried_out:
    "It would have shared private information that the owner allowed, and the permission could not be used.",
};
/** La simulation lit cette ligne comme un refus, sous le motif attendu, et rien d'autre. */
function simulationLit(row: unknown, attendu: string) {
  expect(recordedOf(row as never)).toEqual({
    outcome: "refused",
    layer: null,
    summary: LU_PAR_LA_SIMULATION[attendu] as string,
  });
}

/** Les lignes ajoutées depuis `avant`. */
async function nouvellesDepuis(avant: { id: string }[]) {
  return (await refusInscrits()).filter(
    (row) => !avant.some((vue) => vue.id === row.id),
  );
}

let rang = 0;
/** Un nouvel appel dans un run qui peut demander, chacun dans sa conversation. */
function appelDansUnRun(): ApprovalContinuation {
  rang += 1;
  return {
    runId: `${suite}-run-${rang}`,
    threadId: `${suite}-fil-${rang}`,
    toolCallId: `${suite}-appel-${rang}`,
    toolName: TOOL,
    args: {},
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

test("#441 : hors de tout run où demander, le motif ne prête aucun refus au propriétaire", async () => {
  const avant = await refusInscrits();
  await expect(envoi(reel)).rejects.toBeInstanceOf(PluginRefusedError);
  const nouvelles = await nouvellesDepuis(avant);
  expect(nouvelles.map(motif)).toEqual(["private_share_no_run"]);
  expect(recordedOf(nouvelles[0] as never).summary).not.toBe(
    REFUS_DU_PROPRIETAIRE,
  );
  simulationLit(nouvelles[0], "private_share_no_run");
  expect(envoyes).toEqual([]);
});

/** Le contrôle sans `useOnce` : un « Autoriser une fois » ne peut pas servir (#458, fermé). */
const sansUsageUnique = magasin(
  createPrivateShareCheck({
    approvals: { ...validations, useOnce: undefined },
  }),
);

/**
 * Escouade (#471, point 6) : le contrôle sur le vrai magasin des validations, son vrai `useOnce`
 * compris, quand la demande, lue utilisable, cesse de servir avant le verrou (`avantLeVerrou`). En
 * production, le vrai `useOnce` ne rend `unusable` que là : la demande a disparu, ou ne sert plus,
 * sur la ligne qu'il verrouille.
 */
let avantLeVerrou: ((id: string) => Promise<unknown>) | null = null;
const useOnceReel = validations.useOnce;
if (!useOnceReel) throw new Error("le magasin des validations n'a pas useOnce");
const verrouApresUnChangement = magasin(
  createPrivateShareCheck({
    approvals: {
      ...validations,
      useOnce: async (
        ...args: Parameters<NonNullable<ApprovalStore["useOnce"]>>
      ) => {
        await avantLeVerrou?.(args[1]);
        return useOnceReel(...args);
      },
    },
  }),
);
/** L'accord donné, et sa reprise passée : la demande est utilisable une fois. */
async function autoriseeEtReprise(id: string) {
  await validations.decide(owner, id, "allow_once");
  await validations.saveResult(owner, id, {
    content: PRIVATE_SHARE_SEND_AGAIN,
  });
}

/** Chaque fin de la carte du partage, et le motif que le même appel rejoué inscrit. */
const FINS: {
  nom: string;
  store: ReturnType<typeof magasin>;
  fin: (appel: ApprovalContinuation, id: string) => Promise<unknown>;
  attendu: string;
}[] = [
  {
    nom: "refusée par le propriétaire (témoin)",
    store: reel,
    fin: (_appel, id) => validations.decide(owner, id, "deny"),
    attendu: "private_share_denied",
  },
  {
    nom: "retirée avant sa réponse",
    store: reel,
    fin: async (appel) => {
      const retirees = await validations.policy?.withdrawPending(
        owner,
        "Retirée.",
        (action) => action.runId === appel.runId,
        { resume: false },
      );
      expect(retirees).toHaveLength(1);
    },
    attendu: "private_share_withdrawn",
  },
  {
    nom: "autorisée une fois, dont la reprise a échoué",
    store: reel,
    fin: async (_appel, id) => {
      await validations.decide(owner, id, "allow_once");
      await validations.saveResult(owner, id, {
        content: "Échec.",
        error: "Échec.",
      });
    },
    attendu: "private_share_not_carried_out",
  },
  {
    nom: "autorisée une fois, dont l'accord ne peut pas servir",
    store: sansUsageUnique,
    fin: (_appel, id) => autoriseeEtReprise(id),
    attendu: "private_share_not_carried_out",
  },
  {
    nom: "autorisée une fois, dont l'accord cesse de servir avant le verrou (vrai magasin)",
    store: verrouApresUnChangement,
    fin: async (_appel, id) => {
      await autoriseeEtReprise(id);
      avantLeVerrou = (demande) =>
        database
          .update(approvalRequests)
          .set({ result: { content: "Une autre réponse." } })
          .where(eq(approvalRequests.id, demande));
    },
    attendu: "private_share_not_carried_out",
  },
  {
    nom: "autorisée une fois, dont la demande disparaît avant le verrou (vrai magasin)",
    store: verrouApresUnChangement,
    fin: async (_appel, id) => {
      await autoriseeEtReprise(id);
      avantLeVerrou = (demande) =>
        database
          .delete(approvalRequests)
          .where(eq(approvalRequests.id, demande));
    },
    attendu: "private_share_not_carried_out",
  },
];

for (const { nom, store, fin, attendu } of FINS)
  test(`#441 : la carte du partage ${nom} : le même appel rejoué inscrit « ${attendu} »`, async () => {
    avantLeVerrou = null;
    const appel = appelDansUnRun();
    // Le premier envoi ouvre la carte, et le run attend.
    await expect(
      withApprovalContext(appel, () => envoi(store)),
    ).rejects.toBeInstanceOf(HeadlessToolSuspension);
    const [demande, ...deTrop] = (await validations.list(owner)).filter(
      (row) => row.action.runId === appel.runId,
    );
    expect(deTrop).toEqual([]);
    if (!demande) throw new Error("la carte du partage ne s'est pas ouverte");
    await fin(appel, demande.id);

    const avant = await refusInscrits();
    await expect(
      withApprovalContext(appel, () => envoi(store)),
    ).rejects.toBeInstanceOf(PluginRefusedError);
    const nouvelles = await nouvellesDepuis(avant);
    expect(nouvelles.map(motif)).toEqual([attendu]);
    // La simulation des règles ne lit un refus du propriétaire que là où il a refusé.
    const lu = recordedOf(nouvelles[0] as never).summary;
    if (attendu === "private_share_denied")
      expect(lu).toBe(REFUS_DU_PROPRIETAIRE);
    else expect(lu).not.toBe(REFUS_DU_PROPRIETAIRE);
    // Escouade (#471, point 5) : un refus, sous son motif.
    simulationLit(nouvelles[0], attendu);
    expect(envoyes).toEqual([]);
  });

/*
 * Escouade (#471, points 1 et 3). L'appel prend l'« Autoriser une fois » (`useOnce`), puis
 * l'application tombe avant d'avoir rien envoyé. Sur `main`, l'appel rejoué lisait « already shared
 * once », derrière la marque de refus (« Refused. ») que la conversation dessine comme une limite qui
 * tient. Il lit « peut-être parti », sans la marque, ne repart pas, et le registre n'y lit aucun refus.
 * Par la porte des outils d'un collègue IA qui tourne ici (`grantedTools`).
 */
test("#471 : l'accord pris, puis l'application en panne avant l'envoi : rejoué, l'envoi lit « peut-être parti » sans marque de refus, et ne repart pas", async () => {
  const appel = appelDansUnRun();
  const [outil, ...deTrop] = await grantedTools({
    store: reel,
    botId: bot,
    actorId: owner,
  });
  expect(deTrop).toEqual([]);
  if (!outil) throw new Error("l'outil n'est pas offert");
  const jouer = () =>
    withApprovalContext(appel, () =>
      outil.execute({ channel: "C458", text: "Les notes privées." }),
    );

  // La carte s'ouvre ; la personne autorise une fois ; la reprise demande de renvoyer.
  await expect(jouer()).rejects.toBeInstanceOf(HeadlessToolSuspension);
  const [demande] = (await validations.list(owner)).filter(
    (row) => row.action.runId === appel.runId,
  );
  if (!demande) throw new Error("la carte du partage ne s'est pas ouverte");
  await autoriseeEtReprise(demande.id);

  // L'appel prend l'accord, puis l'application tombe : rien ne part.
  useComposioClient({
    listActions: async () => [],
    execute: async () => {
      throw new Error("application en panne");
    },
  });
  try {
    const tombe = await jouer();
    expect(String(tombe)).not.toContain("This may already have been shared");
  } finally {
    applicationQuiRepond();
  }
  expect(envoyes).toEqual([]);
  expect(
    (await validations.get(owner, demande.id)).action.accordUtilisePar,
  ).toEqual({ runId: appel.runId, toolCallId: appel.toolCallId });

  // Rejoué, l'application répondant de nouveau : « peut-être parti », sans la marque, et rien ne repart.
  const avant = await refusInscrits();
  for (const _ of [1, 2]) {
    const texte = String(await jouer());
    expect(texte).toStartWith("This may already have been shared");
    // Escouade (#511, point 6) : la phrase même que le fil reconnaît et dit à la personne.
    expect(notSentAgain(texte)).toBe(true);
    expect(texte).not.toStartWith(REFUSAL_MARKER);
    expect(texte).not.toContain("already shared once");
  }
  expect(envoyes).toEqual([]);
  expect(await nouvellesDepuis(avant)).toEqual([]);
});

/*
 * Escouade (#511, point 5). Autorisé une fois, le même appel rejoué avant la reprise de l'accord attend
 * la reprise, et rien ne part. Sur `main`, sa ligne disait `private_share_pending` (« attendait le
 * propriétaire »), alors qu'il avait répondu. Elle dit `private_share_awaiting_resume`, que la
 * simulation lit sans prêter d'attente au propriétaire.
 */
test("#511 : autorisé une fois, le même appel rejoué avant la reprise inscrit « private_share_awaiting_resume », et rien ne part", async () => {
  const appel = appelDansUnRun();
  // Témoin : la carte s'ouvre, et la ligne dit que le partage attend le propriétaire.
  const avantCarte = await refusInscrits();
  await expect(
    withApprovalContext(appel, () => envoi(reel)),
  ).rejects.toBeInstanceOf(HeadlessToolSuspension);
  expect((await nouvellesDepuis(avantCarte)).map(motif)).toEqual([
    "private_share_pending",
  ]);
  const [demande] = (await validations.list(owner)).filter(
    (row) => row.action.runId === appel.runId,
  );
  if (!demande) throw new Error("la carte du partage ne s'est pas ouverte");
  await validations.decide(owner, demande.id, "allow_once");

  // Rejoué avant la reprise : il attend encore, sous un autre motif.
  const avant = await refusInscrits();
  await expect(
    withApprovalContext(appel, () => envoi(reel)),
  ).rejects.toBeInstanceOf(HeadlessToolSuspension);
  const nouvelles = await nouvellesDepuis(avant);
  expect(nouvelles.map(motif)).toEqual(["private_share_awaiting_resume"]);
  expect(recordedOf(nouvelles[0] as never)).toEqual({
    outcome: "refused",
    layer: null,
    summary:
      "It would have shared private information that the owner had already allowed, and that goes out when the permission is carried out, not from this call.",
  });
  expect(envoyes).toEqual([]);
});
