// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, like, or, type SQL, sql } from "drizzle-orm";
import { lireChaineDeReprise } from "../src/approvals/chaine-reprise";
import { DECISION_KIND } from "../src/approvals/decision-waits";
import {
  PERSON_QUESTION_RETENTION_MS,
  purgeAnsweredQuestions,
} from "../src/approvals/purge";
import { createApprovalQuestions } from "../src/approvals/questions";
import { ApprovalRefusedError } from "../src/approvals/types";
import { GROUP_TURN_KIND } from "../src/channels/group";
import { createDatabase } from "../src/db/client";
import {
  channels,
  groupMessages,
  localThreads,
  users,
  workItems,
} from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#397) : les questions posées à une personne, ses réponses et les cartes de décision
 * restaient en file pour toujours. Les questions et les réponses finies depuis plus de sept jours
 * partent ; ce qui se lit encore reste : la question qui attend, la question dont une réponse est
 * restée sous sa clé (en file, dans le fil d'une conversation directe, ou dans un groupe son message
 * et son tour), et toute carte de décision (dont la chaîne se lit encore). Les dates sont posées par
 * la base, qui est l'horloge de la purge.
 *
 * Escouade (#410) : une réponse arrêtée à son unique essai n'est plus lue par l'état des tâches. Elle
 * part sept jours après son dernier essai, comme une réponse finie.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const queue = createWorkQueue(database);
const suite = randomUUID().slice(0, 8);
const qui = `pq-personne-${suite}`;
const cle = (nom: string) => `pq-${nom}-${suite}`;
const canalDeGroupe = `pq-canal-groupe-${suite}`;

const jours = PERSON_QUESTION_RETENTION_MS / (24 * 60 * 60_000);
const ilYA = (nombre: number) => sql`now() - make_interval(days => ${nombre})`;
const ancien = ilYA(jours + 1);
const recent = ilYA(jours - 1);

const question = (nom: string) => ({
  actorId: qui,
  botId: `pq-bot-${suite}`,
  threadId: `pq-fil-${nom}-${suite}`,
  runId: `pq-run-${nom}-${suite}`,
  question: `Quelle date retenir (${nom}) ?`,
  mode: "completed_question" as const,
});

type Ligne = {
  attempts: number;
  finishedAt: SQL | null;
  updatedAt: SQL;
};

async function poser(kind: string, nom: string, ligne: Ligne) {
  await database.insert(workItems).values({
    kind,
    key: cle(nom),
    payload:
      kind === "person.question"
        ? question(nom)
        : { ownerUserId: qui, question: question(nom), response: "Mardi." },
    createdAt: ligne.updatedAt,
    ...ligne,
  });
}

/** Le fil de la conversation où la question `nom` a été posée, tel que le serveur le garde. */
async function fil(nom: string, messages: Record<string, unknown>[]) {
  await database.insert(localThreads).values({
    id: question(nom).threadId,
    ownerId: qui,
    agentId: `pq-bot-${suite}`,
    messages,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/** Ce qui reste des lignes de ce fichier, `genre:nom`. */
async function restent(): Promise<string[]> {
  const lignes = await database
    .select({ kind: workItems.kind, key: workItems.key })
    .from(workItems)
    .where(like(workItems.key, `pq-%-${suite}`));
  return lignes
    .map(
      (ligne) =>
        `${ligne.kind}:${ligne.key.slice("pq-".length, -(suite.length + 1))}`,
    )
    .sort();
}

afterAll(async () => {
  await database
    .delete(workItems)
    .where(
      or(
        like(workItems.key, `pq-%-${suite}`),
        like(workItems.key, `person-response:pq-%-${suite}`),
        like(workItems.key, `pq-fil-carte-${suite}:%`),
      ),
    );
  await database
    .delete(localThreads)
    .where(like(localThreads.id, `pq-fil-%-${suite}`));
  // Le message de groupe part avec eux.
  await database.delete(channels).where(eq(channels.id, canalDeGroupe));
  await database.delete(users).where(eq(users.id, qui));
  await database.$client.end({ timeout: 5 });
});

describe("les questions et les réponses finies quittent la file", () => {
  test("finies depuis plus de sept jours ; pas ce qui se lit encore", async () => {
    const finie = { attempts: 0, finishedAt: ancien, updatedAt: ancien };
    // Une question finie, sans réponse en file : écartée, close avec sa tâche, ou répondue en
    // conversation.
    await poser("person.question", "seule", finie);
    // Une question répondue, et sa réponse reprise : les deux partent au même passage.
    await poser("person.question", "repondue", finie);
    await poser("person.response", "repondue", { ...finie, attempts: 1 });
    // Escouade (#410) : sa réponse s'est arrêtée à son unique essai, il y a plus de sept jours. Plus
    // rien ne la lit (l'état des tâches compte le même nombre d'essais que la boucle) : elle part
    // comme une réponse finie, et sa question avec elle.
    await poser("person.question", "arretee", finie);
    await poser("person.response", "arretee", {
      attempts: 1,
      finishedAt: null,
      updatedAt: ancien,
    });
    // Arrêtée il y a moins de sept jours : elle reste, et la question aussi.
    await poser("person.question", "arreteeRecente", finie);
    await poser("person.response", "arreteeRecente", {
      attempts: 1,
      finishedAt: null,
      updatedAt: recent,
    });
    // Sa réponse attend encore la boucle : elle reste, et la question aussi.
    await poser("person.question", "attente", finie);
    await poser("person.response", "attente", {
      attempts: 0,
      finishedAt: null,
      updatedAt: ancien,
    });
    // Sa réponse est finie depuis moins longtemps : la question attend qu'elle parte.
    await poser("person.question", "reponseRecente", finie);
    await poser("person.response", "reponseRecente", {
      attempts: 1,
      finishedAt: recent,
      updatedAt: recent,
    });
    // Finie depuis moins de sept jours.
    await poser("person.question", "recente", {
      attempts: 0,
      finishedAt: recent,
      updatedAt: recent,
    });
    // Elle attend toujours la personne, posée il y a longtemps.
    await poser("person.question", "ouverte", {
      attempts: 0,
      finishedAt: null,
      updatedAt: ancien,
    });
    // Répondues dans un groupe : la réponse n'est pas une `person.response`, mais un tour de groupe
    // et un message de groupe, sous `person-response:<clé>` (`submitGroupTurn`). Chacun suffit à
    // garder la question.
    await poser("person.question", "groupeTour", finie);
    await database.insert(workItems).values({
      kind: GROUP_TURN_KIND,
      key: `person-response:${cle("groupeTour")}`,
      payload: {},
      attempts: 1,
      createdAt: ancien,
      finishedAt: ancien,
      updatedAt: ancien,
    });
    await poser("person.question", "groupeMessage", finie);
    await database
      .insert(users)
      .values({ id: qui, email: `${qui}@exemple.test` });
    await database
      .insert(channels)
      .values({ id: canalDeGroupe, name: canalDeGroupe, description: "" });
    await database.insert(groupMessages).values({
      id: `person-response:${cle("groupeMessage")}`,
      channelId: canalDeGroupe,
      ownerUserId: qui,
      text: "Mardi.",
      createdAt: ancien,
    });
    // Reprise dans une conversation directe : sa réponse est partie de la file, mais le fil garde
    // le message de la réponse, sous `person-response:<clé>`. Rouverte, la question recevrait une
    // réponse que `turnMessages` prendrait pour ce message déjà là : elle reste.
    await poser("person.question", "fil", finie);
    await fil("fil", [
      { id: "question-posee", role: "assistant", content: "Quelle date ?" },
      {
        id: `person-response:${cle("fil")}`,
        role: "user",
        content: "In response to your question: Quelle date ?\n\nMardi.",
      },
    ]);
    // Le fil de la question écartée tient d'autres messages, pas celui d'une réponse : elle part.
    await fil("seule", [
      { id: "question-posee", role: "assistant", content: "Quelle date ?" },
      { id: "autre-chose", role: "user", content: "Parlons d'autre chose." },
    ]);

    const retirees = await purgeAnsweredQuestions(queue);
    expect(retirees.questions).toBeGreaterThanOrEqual(3);
    expect(retirees.responses).toBeGreaterThanOrEqual(2);

    expect(await restent()).toEqual(
      [
        "person.question:arreteeRecente",
        "person.response:arreteeRecente",
        "person.question:attente",
        "person.response:attente",
        "person.question:reponseRecente",
        "person.response:reponseRecente",
        "person.question:recente",
        "person.question:ouverte",
        "person.question:groupeTour",
        "person.question:groupeMessage",
        "person.question:fil",
      ].sort(),
    );
  });

  /** Une question posée, répondue, et dont la reprise de la réponse a échoué à son unique essai. */
  async function reponseArretee(nom: string, depuis: SQL) {
    const questions = createApprovalQuestions(database, async () => undefined);
    expect(
      await queue.offer({
        kind: "person.question",
        key: cle(nom),
        payload: question(nom),
      }),
    ).toBe("queued");
    expect(await questions.respond(qui, cle(nom), "Mardi.")).toEqual({
      id: cle(nom),
      queued: true,
    });
    await database
      .update(workItems)
      .set({ finishedAt: depuis, updatedAt: depuis })
      .where(
        and(eq(workItems.kind, "person.question"), eq(workItems.key, cle(nom))),
      );
    await database
      .update(workItems)
      .set({ attempts: 1, lastError: "Échec du tour.", updatedAt: depuis })
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, cle(nom))),
      );
    return questions;
  }

  test("une question dont la réponse est restée ne se rouvre pas : sa réponse ne se perdrait pas", async () => {
    // Escouade (#410) : la reprise a échoué il y a moins de sept jours, la réponse arrêtée est encore
    // en file.
    const nom = "reposee";
    const questions = await reponseArretee(nom, recent);

    await purgeAnsweredQuestions(queue);

    // Le même run qui repose la même question tombe sur la question gardée : un doublon, comme
    // avant toute purge. Rouverte, elle aurait reçu une réponse que `respond` ne pouvait plus
    // écrire (la clé de l'ancienne réponse est prise), et que rien n'aurait reprise.
    expect(
      await queue.offer({
        kind: "person.question",
        key: cle(nom),
        payload: question(nom),
      }),
    ).toBe("already");
    await expect(
      questions.respond(qui, cle(nom), "Mercredi."),
    ).rejects.toBeInstanceOf(ApprovalRefusedError);
  });

  test("#410 : une réponse arrêtée depuis plus de sept jours part avec sa question, et la question reposée reçoit sa nouvelle réponse", async () => {
    const nom = "reposeeAncienne";
    const questions = await reponseArretee(nom, ancien);

    await purgeAnsweredQuestions(queue);

    // Rien n'est resté sous la clé : la question reposée se rouvre, et sa réponse s'écrit, donc sera
    // reprise. Aucune ancienne réponse ne prend sa place.
    expect(
      await queue.offer({
        kind: "person.question",
        key: cle(nom),
        payload: question(nom),
      }),
    ).toBe("queued");
    expect(await questions.respond(qui, cle(nom), "Mercredi.")).toEqual({
      id: cle(nom),
      queued: true,
    });
    const [reponse] = await database
      .select()
      .from(workItems)
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, cle(nom))),
      );
    expect(reponse).toMatchObject({ attempts: 0, finishedAt: null });
    expect(reponse?.payload).toMatchObject({ response: "Mercredi." });
  });
});

describe("les cartes de décision ne sont jamais purgées", () => {
  test("une carte répondue il y a longtemps reste, et la relance qui se termine sur sa réponse reprend encore sa chaîne", async () => {
    const fil = `pq-fil-carte-${suite}`;
    const appel = randomUUID();
    const chaine = randomUUID();
    await database.insert(workItems).values({
      kind: DECISION_KIND,
      key: `${fil}:${appel}`,
      payload: {
        actorId: qui,
        botId: `pq-bot-${suite}`,
        threadId: fil,
        channelId: `pq-canal-${suite}`,
        runId: `pq-run-carte-${suite}`,
        toolCallId: appel,
        toolName: "confirm_action",
        title: "Envoyer le courrier ?",
        chaine,
      },
      createdAt: ilYA(jours + 30),
      finishedAt: ilYA(jours + 20),
      updatedAt: ilYA(jours + 20),
    });
    // Et une carte qui attend la personne depuis longtemps.
    const attente = randomUUID();
    await database.insert(workItems).values({
      kind: DECISION_KIND,
      key: `${fil}:${attente}`,
      payload: { actorId: qui, threadId: fil, toolCallId: attente },
      createdAt: ancien,
      updatedAt: ancien,
    });

    await purgeAnsweredQuestions(queue);

    const cartes = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(eq(workItems.kind, DECISION_KIND), like(workItems.key, `${fil}:%`)),
      );
    expect(cartes.map((carte) => carte.key).sort()).toEqual(
      [`${fil}:${appel}`, `${fil}:${attente}`].sort(),
    );
    expect(
      await lireChaineDeReprise(database)({
        personneId: qui,
        threadId: fil,
        reprise: appel,
      }),
    ).toBe(chaine);
  });
});
