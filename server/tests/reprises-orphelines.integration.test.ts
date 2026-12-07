// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  createApprovalResumeTick,
  ORPHAN_RESUMES_PER_PASS,
  purgeSettledResumes,
  RESUME_RETENTION_MS,
  repeatApprovalResumes,
} from "../src/approvals/resume-sweep";
import {
  type ApprovalService,
  createApprovalService,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction } from "../src/approvals/types";
import {
  type AuditEventInput,
  type AuditStore,
  createAuditStore,
} from "../src/audit";
import type { ChannelStore } from "../src/channels/routes";
import { createDatabase } from "../src/db/client";
import { auditEvents, users, workItems } from "../src/db/schema";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createWorkQueue, type WorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { laisseEnFile } from "./support/reprises-en-file";

/**
 * Escouade (#375) : la boucle de reprise des validations contre une vraie PostgreSQL.
 *
 * Une reprise dont la demande a disparu avec sa personne était retentée cinq fois, à 10 s d'écart,
 * et chaque essai prenait le tour d'une autre reprise. Elle est maintenant close au premier passage,
 * avec une ligne au registre qui ne cite rien de la demande, et le même passage prend la reprise
 * suivante, celle d'une autre personne. Une erreur passagère (base indisponible, délai dépassé) ne
 * clôt rien : la reprise est retentée, et la décision finit par être reprise.
 *
 * Et #385 : les reprises réglées sont purgées, et plusieurs voies reprennent à la fois les
 * décisions de personnes différentes, jamais deux d'une même personne.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const store = createApprovalStore(database);
const service = createApprovalService(store);
const queue = createWorkQueue(database);
const auditStore = createAuditStore(database);
const people: string[] = [];
const demandes: string[] = [];
/** Les demandes dont la conversation a été reprise, par l'identifiant du message de la reprise. */
const reprises: string[] = [];
/** Escouade (#385) : les tours repris que le test tient en cours, jusqu'à ce qu'il les lâche. */
const retenues = new Map<string, Promise<void>>();

const runner: TurnRunner = async (input) => {
  const message = input.continuation?.messageId ?? "";
  reprises.push(message);
  await retenues.get(message);
  return { replyText: "" };
};

/** Le tour repris de cette demande ne finit que quand le test appelle la fonction rendue. */
function retenir(demande: string) {
  let lacher = () => {};
  retenues.set(
    `approval:${demande}`,
    new Promise<void>((resolve) => {
      lacher = resolve;
    }),
  );
  return () => {
    retenues.delete(`approval:${demande}`);
    lacher();
  };
}

/** Attend que la condition tienne, trois secondes au plus : avant le délai d'un test de bun. */
async function jusqua(
  quoi: string,
  condition: () => Promise<boolean> | boolean,
) {
  const limite = Date.now() + 3_000;
  while (!(await condition())) {
    if (Date.now() > limite) throw new Error(`En 3 s, ${quoi} : non.`);
    await Bun.sleep(10);
  }
}

/** Combien de fois le tour de cette demande a été repris. */
const prisesDe = (demande: string) =>
  reprises.filter((message) => message === `approval:${demande}`).length;

function passage(
  overrides: {
    approvalService?: ApprovalService;
    approvalQueue?: WorkQueue;
    auditStore?: AuditStore;
  } = {},
) {
  return createApprovalResumeTick({
    recordDeadlineLine: async () => {},
    // Escouade (#645) : personne n'est écartée ici.
    ecart: async () => null,
    approvalQueue: overrides.approvalQueue ?? queue,
    approvalOwner: `ro-replica-${suite}`,
    approvalService: overrides.approvalService ?? service,
    executeApprovedAction: async () => "Envoyé.",
    database,
    auditStore: overrides.auditStore ?? auditStore,
    // Lu seulement pour une responsabilité en attente, ce que ces demandes ne sont pas.
    responsibilityStore: {} as ResponsibilityStore,
    groupConversations: {
      continueWaiting: (_approvalId, run) => run(),
      closeWaiting: async () => false,
    },
    approvalContinuationRunner: runner,
    // Aucune de ces conversations n'a de canal : rien n'y est écrit, la reprise rend une réponse vide.
    channelStore: {} as ChannelStore,
    actorFor: async (id) => ({ id, role: "user" }),
    sourceForCoordinationRun: async () => null,
    notify: async () => undefined,
  });
}

async function personne(nom: string) {
  const id = `ro-${nom}-${suite}-${randomUUID().slice(0, 8)}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: nom });
  people.push(id);
  return id;
}

/**
 * Une demande refusée par sa personne. Sa reprise rend le refus à la conversation, sans action ;
 * c'est la plus courte qui passe par tout le chemin de la reprise.
 */
async function decisionRefusee(owner: string) {
  const action = approvalAction({
    actorId: owner,
    botId: `ro-bot-${suite}`,
    toolRef: "mail/send",
    effect: "send",
    scope: "*",
    args: { objet: `Le devis ${suite}` },
    continuation: {
      runId: randomUUID(),
      threadId: `ro-fil-${suite}-${randomUUID()}`,
      toolCallId: randomUUID(),
      toolName: "mail_send",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  });
  const demande = await store.open(action);
  demandes.push(demande.id);
  await store.decide(owner, demande.id, "deny");
  return demande.id;
}

/**
 * Des échéances pour un test, plus anciennes que celles des tests d'avant : la boucle prend la plus
 * ancienne d'abord (`work/queue.ts`), donc ni ce qu'un autre fichier aurait laissé dans la même base,
 * ni ce qu'un test de ce fichier aurait laissé en échouant, ne passe devant. `jour(0)` passe avant
 * `jour(1)`.
 */
let epoques = 0;
function echeances() {
  epoques += 1;
  const debut = Date.UTC(2000 - epoques, 0, 1);
  return (rang: number) => new Date(debut + rang * 24 * 60 * 60_000);
}

/** La reprise de cette demande, due depuis cette date. */
async function dueDepuis(demande: string, date: Date) {
  await database
    .update(workItems)
    .set({ runAt: date })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, demande)),
    );
}

async function reprise(demande: string) {
  const [row] = await database
    .select({
      finishedAt: workItems.finishedAt,
      attempts: workItems.attempts,
      lastError: workItems.lastError,
      dueLater: sql<boolean>`${workItems.runAt} > now()`,
    })
    .from(workItems)
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, demande)),
    );
  return row;
}

async function lignesDeCloture(demande: string) {
  return database
    .select({
      actorUserId: auditEvents.actorUserId,
      initiatorKind: auditEvents.initiatorKind,
      targetType: auditEvents.targetType,
      payload: auditEvents.payload,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "approval.resume_closed"),
        eq(auditEvents.targetId, demande),
      ),
    );
}

afterAll(async () => {
  await database
    .delete(workItems)
    .where(
      or(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, demandes.length ? demandes : [""]),
        ),
        inArray(
          sql<string>`${workItems.payload} ->> 'ownerUserId'`,
          people.length ? people : [""],
        ),
      ),
    );
  // Les demandes partent avec leurs personnes. Le registre est en ajout seul : ses lignes restent.
  await database.delete(users).where(inArray(users.id, people));
  const laisses = await laisseEnFile(database, people, demandes);
  await database.$client.end({ timeout: 5 });
  expect(laisses).toEqual([]);
});

describe("une reprise dont la demande n'existe plus", () => {
  test("est close au premier passage, et le même passage reprend la décision d'une autre personne", async () => {
    const bruno = await personne("bruno");
    const orpheline = await decisionRefusee(bruno);
    const alice = await personne("alice");
    const sienne = await decisionRefusee(alice);
    // Bruno est supprimé après sa décision : sa demande part avec lui, sa reprise reste en file.
    await database.delete(users).where(eq(users.id, bruno));
    // L'orpheline est la plus ancienne : c'est elle que le passage prend d'abord.
    const jour = echeances();
    await dueDepuis(orpheline, jour(0));
    await dueDepuis(sienne, jour(1));

    await passage()();

    expect(await reprise(orpheline)).toMatchObject({ attempts: 1 });
    expect((await reprise(orpheline))?.finishedAt).not.toBeNull();
    // Une ligne, au nom du déploiement, sur la demande et sa personne : rien de ce qu'elle demandait.
    expect(await lignesDeCloture(orpheline)).toEqual([
      {
        actorUserId: bruno,
        initiatorKind: "deployment",
        targetType: "approval",
        payload: { reason: "request_not_found" },
      },
    ]);
    // La décision d'Alice, prise après, est reprise dans ce même passage.
    expect((await store.get(alice, sienne)).status).toBe("completed");
    expect(reprises).toContain(`approval:${sienne}`);
    expect((await reprise(sienne))?.finishedAt).not.toBeNull();

    // Close, elle n'est plus proposée : un autre passage ne la reprend pas, ni ne l'écrit deux fois.
    await passage()();
    expect(await reprise(orpheline)).toMatchObject({ attempts: 1 });
    expect(await lignesDeCloture(orpheline)).toHaveLength(1);
  });

  test("un passage en clôt au plus ORPHAN_RESUMES_PER_PASS, cherche une reprise vivante, puis rend la main", async () => {
    // Une file qui ne rend que des reprises sans demande, sans fin : la borne arrête le passage.
    let prises = 0;
    const filtrees: boolean[] = [];
    /*
     * Escouade (#457) : chaque prise a maintenant sa condition (`TO_CARRY_ON`, les reprises coupées
     * comprises). Celle des demandes qui existent se reconnaît à la table qu'elle lit.
     */
    const dialecte = new PgDialect();
    const sansFin = {
      claim: async (input: { only?: SQL }) => {
        prises += 1;
        filtrees.push(
          input.only !== undefined &&
            dialecte.sqlToQuery(input.only).sql.includes('"approval_requests"'),
        );
        return [
          {
            kind: "approval.resume",
            key: `ro-absente-${suite}-${prises}`,
            payload: {
              ownerUserId: `ro-personne-absente-${suite}`,
              approvalId: `ro-absente-${suite}-${prises}`,
            },
            attempts: 1,
          },
        ];
      },
      finish: async () => true,
      release: async () => true,
    } as unknown as WorkQueue;
    const lignes: AuditEventInput[] = [];
    await passage({
      approvalQueue: sansFin,
      auditStore: { insert: async (event) => void lignes.push(event) },
    })();
    // Les orphelines jusqu'à la borne, puis une seule prise réservée aux demandes qui existent. Cette
    // file-ci ne trie pas : elle en rend encore une, close comme les autres, et le passage s'arrête.
    expect(prises).toBe(ORPHAN_RESUMES_PER_PASS + 1);
    expect(filtrees).toEqual([
      ...Array<boolean>(ORPHAN_RESUMES_PER_PASS).fill(false),
      true,
    ]);
    expect(lignes).toHaveLength(ORPHAN_RESUMES_PER_PASS + 1);
  });

  test("plus de deux bornes d'orphelines devant elle, la reprise d'une autre personne est faite au premier passage", async () => {
    /*
     * 120 reprises sans demande, comme celles qu'une personne supprimée laisse, toutes dues avant
     * la décision d'Alice. Avant la revue de la PR 383, chaque passage en closait 50 et rendait la
     * main : Alice n'était reprise qu'au troisième passage.
     */
    const NOMBRE = 2 * ORPHAN_RESUMES_PER_PASS + 20;
    const absente = `ro-supprimee-${suite}-${randomUUID().slice(0, 8)}`;
    const jour = echeances();
    const orphelines = Array.from({ length: NOMBRE }, () => randomUUID());
    await database.insert(workItems).values(
      orphelines.map((id, rang) => ({
        kind: "approval.resume",
        key: id,
        payload: { ownerUserId: absente, approvalId: id },
        runAt: new Date(jour(0).getTime() + rang),
      })),
    );
    people.push(absente);
    demandes.push(...orphelines);
    const alice = await personne("alice");
    const sienne = await decisionRefusee(alice);
    await dueDepuis(sienne, jour(1));
    const lignes: AuditEventInput[] = [];
    const unPassage = passage({
      auditStore: { insert: async (event) => void lignes.push(event) },
    });

    await unPassage();

    expect((await store.get(alice, sienne)).status).toBe("completed");
    expect(reprises).toContain(`approval:${sienne}`);
    // Le passage est resté borné : il n'a clos que la borne d'orphelines.
    expect(lignes).toHaveLength(ORPHAN_RESUMES_PER_PASS);
    // Les autres sont closes aux passages suivants, une ligne chacune.
    await unPassage();
    await unPassage();
    const closes = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, orphelines),
          sql`${workItems.finishedAt} is not null`,
        ),
      );
    expect(closes).toHaveLength(NOMBRE);
    expect(lignes).toHaveLength(NOMBRE);
  });
});

/*
 * Une erreur passagère, à la lecture de la demande, n'est pas une demande introuvable. La demande
 * existe ici : la clore perdrait la décision de la personne.
 */
const pannes: [string, Error][] = [
  ["la base est indisponible", new Error("Connection terminated unexpectedly")],
  [
    "le délai de la requête est dépassé",
    Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    }),
  ],
];

describe("une erreur passagère ne clôt pas la reprise", () => {
  test.each(pannes)(
    "quand %s : la reprise est retentée, puis faite",
    async (_cas, panne) => {
      const carla = await personne("carla");
      const demande = await decisionRefusee(carla);
      const jour = echeances();
      await dueDepuis(demande, jour(0));
      const enPanne = {
        ...service,
        store: {
          ...service.store,
          get: async () => {
            throw panne;
          },
        },
      } as ApprovalService;

      await passage({ approvalService: enPanne })();

      // Rendue à la file pour un autre essai, 10 s plus tard, avec la raison ; ni close ni écrite.
      expect(await reprise(demande)).toMatchObject({
        finishedAt: null,
        attempts: 1,
        lastError: panne.message,
        dueLater: true,
      });
      expect(await lignesDeCloture(demande)).toEqual([]);
      expect((await store.get(carla, demande)).status).toBe("denied");

      // La base revenue, l'essai suivant reprend la décision.
      await dueDepuis(demande, jour(0));
      await passage()();
      expect((await store.get(carla, demande)).status).toBe("completed");
      expect(reprises).toContain(`approval:${demande}`);
      expect(await lignesDeCloture(demande)).toEqual([]);
    },
  );

  test("une reprise qui échoue repasse derrière celle d'une autre personne, due avant son nouvel essai", async () => {
    const dora = await personne("dora");
    const premiere = await decisionRefusee(dora);
    const emile = await personne("emile");
    const seconde = await decisionRefusee(emile);
    const jour = echeances();
    await dueDepuis(premiere, jour(0));
    await dueDepuis(seconde, jour(1));
    const enPanne = {
      ...service,
      store: {
        ...service.store,
        get: async () => {
          throw new Error("Connection terminated unexpectedly");
        },
      },
    } as ApprovalService;

    // La première échoue : elle repart 10 s plus tard, derrière la seconde, due depuis longtemps.
    await passage({ approvalService: enPanne })();
    expect(await reprise(premiere)).toMatchObject({ dueLater: true });
    await passage()();
    expect((await store.get(emile, seconde)).status).toBe("completed");
    expect((await store.get(dora, premiere)).status).toBe("denied");
  });
});

/*
 * Escouade (#385) : rien ne purgeait les reprises. Celles qui sont finies, et celles arrêtées à
 * leurs cinq essais, restaient en base pour toujours. Les dates sont posées par la base, qui est
 * l'horloge de la purge (`work/queue.ts`).
 */
describe("les reprises réglées quittent la file", () => {
  test("finies ou arrêtées depuis plus de RESUME_RETENTION_MS ; ni les plus récentes, ni celles qui attendent, ni un autre genre", async () => {
    const jours = RESUME_RETENTION_MS / (24 * 60 * 60_000);
    const ilYA = (nombre: number) =>
      sql`now() - make_interval(days => ${nombre})`;
    const ancien = ilYA(jours + 1);
    const recent = ilYA(jours - 1);
    const qui = `ro-purge-${suite}`;
    people.push(qui);
    const cle = (nom: string) => `ro-purge-${nom}-${suite}`;
    const lignes = {
      finieAncienne: { attempts: 1, finishedAt: ancien, updatedAt: ancien },
      finieRecente: { attempts: 1, finishedAt: recent, updatedAt: recent },
      arreteeAncienne: { attempts: 5, finishedAt: null, updatedAt: ancien },
      arreteeRecente: { attempts: 5, finishedAt: null, updatedAt: recent },
      // Jamais faite : retentée, ou en attente d'un essai. Elle attend encore d'être faite.
      enAttente: { attempts: 1, finishedAt: null, updatedAt: ancien },
    };
    await database.insert(workItems).values(
      Object.entries(lignes).map(([nom, ligne]) => ({
        kind: "approval.resume",
        key: cle(nom),
        payload: { ownerUserId: qui, approvalId: cle(nom) },
        ...ligne,
      })),
    );
    demandes.push(...Object.keys(lignes).map(cle));
    // Un autre genre, fini depuis aussi longtemps : ce n'est pas à cette purge de le retirer.
    await database.insert(workItems).values({
      kind: "person.response",
      key: cle("autreGenre"),
      payload: { ownerUserId: qui },
      attempts: 1,
      finishedAt: ancien,
      updatedAt: ancien,
    });

    expect(await purgeSettledResumes(queue)).toBeGreaterThanOrEqual(2);

    const restent = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(sql`${workItems.payload} ->> 'ownerUserId' = ${qui}`);
    expect(restent.map((ligne) => ligne.key).sort()).toEqual(
      ["finieRecente", "arreteeRecente", "enAttente", "autreGenre"]
        .map(cle)
        .sort(),
    );
  });
});

/*
 * Escouade (#385) : une seule boucle prenait une reprise à la fois, et attendait la fin de son
 * tour, appel au modèle compris. Une reprise lente faisait attendre toutes les autres.
 */
describe("plusieurs reprises à la fois", () => {
  test("une reprise lente ne fait pas attendre la décision d'une autre personne", async () => {
    const alice = await personne("alice");
    const lente = await decisionRefusee(alice);
    const bruno = await personne("bruno");
    const sienne = await decisionRefusee(bruno);
    const jour = echeances();
    await dueDepuis(lente, jour(0));
    await dueDepuis(sienne, jour(1));
    const lacher = retenir(lente);
    // Les passes en vol : `stop` laisse finir celle qui tourne, et le test l'attend avant de rendre
    // la main, pour qu'aucune ne prenne une décision du test suivant.
    const unPassage = passage();
    let enVol = 0;
    const compte = async () => {
      enVol += 1;
      try {
        await unPassage();
      } finally {
        enVol -= 1;
      }
    };
    // Les voies du serveur, au rythme près : 20 ms entre deux passes au lieu de 2 s.
    const boucle = repeatApprovalResumes(compte, { everyMs: 20 });
    try {
      // Le tour d'Alice, le plus ancien, est pris le premier, et ne finit pas.
      await jusqua("le tour d'Alice est pris", () => prisesDe(lente) === 1);
      // Bruno est repris pendant ce temps, par une autre voie.
      await jusqua(
        "la décision de Bruno est reprise pendant le tour d'Alice",
        async () => (await store.get(bruno, sienne)).status === "completed",
      );
      expect((await store.get(alice, lente)).status).toBe("denied");
      lacher();
      await jusqua(
        "la décision d'Alice est reprise une fois son tour fini",
        async () => (await store.get(alice, lente)).status === "completed",
      );
      expect(prisesDe(lente)).toBe(1);
    } finally {
      lacher();
      boucle.stop();
      await jusqua("plus aucune passe en vol", () => enVol === 0);
    }
  });

  test("deux décisions d'une même personne ne sont jamais reprises ensemble, même quand le bail de la première a expiré", async () => {
    const alice = await personne("alice");
    const premiere = await decisionRefusee(alice);
    const seconde = await decisionRefusee(alice);
    const bruno = await personne("bruno");
    const sienne = await decisionRefusee(bruno);
    const jour = echeances();
    await dueDepuis(premiere, jour(0));
    await dueDepuis(seconde, jour(1));
    await dueDepuis(sienne, jour(2));
    const lacherPremiere = retenir(premiere);
    const lacherSienne = retenir(sienne);
    // Deux voies du même passage partent ensemble, comme au démarrage du serveur.
    const unPassage = passage();
    const voies = [unPassage(), unPassage()];
    try {
      await jusqua(
        "les deux voies prennent la première d'Alice et celle de Bruno",
        () => prisesDe(premiere) + prisesDe(sienne) === 2,
      );
      // La seconde décision d'Alice, pourtant due avant celle de Bruno, attend la première.
      expect(prisesDe(seconde)).toBe(0);

      // Le bail de la première expire pendant son tour (un tour plus long que lui) : une autre
      // voie ne la reprend pas pour autant, ni la seconde.
      await database
        .update(workItems)
        .set({ leaseUntil: sql`now() - interval '1 second'` })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, premiere),
          ),
        );
      await unPassage();
      expect([prisesDe(premiere), prisesDe(seconde)]).toEqual([1, 0]);

      lacherPremiere();
      lacherSienne();
      await Promise.all(voies);
      expect((await store.get(alice, premiere)).status).toBe("completed");
      expect((await store.get(bruno, sienne)).status).toBe("completed");
      // Sa première finie, la seconde d'Alice est reprise au passage suivant.
      await unPassage();
      expect((await store.get(alice, seconde)).status).toBe("completed");
      expect([prisesDe(premiere), prisesDe(seconde)]).toEqual([1, 1]);
    } finally {
      lacherPremiere();
      lacherSienne();
      await Promise.allSettled(voies);
    }
  });

  test("la borne des reprises sans demande atteinte, la prise d'une reprise vivante passe aussi les personnes en cours", async () => {
    const alice = await personne("alice");
    const premiere = await decisionRefusee(alice);
    const seconde = await decisionRefusee(alice);
    const bruno = await personne("bruno");
    const sienne = await decisionRefusee(bruno);
    const absente = `ro-supprimee-${suite}-${randomUUID().slice(0, 8)}`;
    const orphelines = Array.from({ length: ORPHAN_RESUMES_PER_PASS }, () =>
      randomUUID(),
    );
    const jour = echeances();
    await database.insert(workItems).values(
      orphelines.map((id, rang) => ({
        kind: "approval.resume",
        key: id,
        payload: { ownerUserId: absente, approvalId: id },
        runAt: new Date(jour(1).getTime() + rang),
      })),
    );
    people.push(absente);
    demandes.push(...orphelines);
    await dueDepuis(premiere, jour(0));
    await dueDepuis(seconde, jour(2));
    await dueDepuis(sienne, jour(3));
    const lacher = retenir(premiere);
    const unPassage = passage();
    const voie = unPassage();
    try {
      await jusqua("le tour d'Alice est pris", () => prisesDe(premiere) === 1);
      // Une autre voie clôt la borne d'orphelines, puis prend la plus ancienne reprise vivante
      // d'une personne qui n'est pas en cours : celle de Bruno, et non la seconde d'Alice.
      await unPassage();
      expect((await store.get(bruno, sienne)).status).toBe("completed");
      expect(prisesDe(seconde)).toBe(0);
    } finally {
      lacher();
      await voie;
    }
    await unPassage();
    expect((await store.get(alice, seconde)).status).toBe("completed");
  });
});
