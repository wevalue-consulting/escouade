// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2012) : la trace d'un tour commencé, écrite avant sa fin.
 *
 * Un tour ne s'écrit en base qu'une fois fini. Le serveur arrêté pendant qu'il tourne, par une mise à
 * jour ou une panne, la demande de la personne disparaissait avec lui, ou repartait seule depuis la
 * file des messages (#2050). Dès qu'un tour du navigateur ou de la file commence, sa demande entre donc dans la conversation enregistrée, avec une ligne à part dans
 * `local_thread_runs` : la marque du tour commencé. La fin du tour l'efface en écrivant la sienne.
 * Une marque encore ouverte au démarrage suivant est celle d'un tour que l'arrêt a coupé.
 */
import { type BaseEvent, EventType } from "@ag-ui/client";
import { and, eq, gt, like, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { first, type Observable } from "rxjs";
import type { Database } from "../db/client";
import { queuedMessages } from "../db/schema/file-d-attente";
import { localThreadRuns, localThreads } from "../db/schema/threads";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Tour = { threadId: string; runId: string };
type Message = {
  id?: unknown;
  role?: unknown;
  toolCallId?: unknown;
};

/** Le début de l'identifiant d'une marque : elle se reconnaît sans lire les événements d'un tour. */
const PREFIXE = "tour-commence:";
/** Le début de l'identifiant de l'avis d'un tour coupé. */
const AVIS = "tour-coupe:";

/** Ce que le collègue IA dit au retour. Une seule phrase : un aperçu ne garde que la dernière. */
export const TOUR_COUPE_LINE =
  "Ma réponse a été interrompue par un arrêt du serveur, et ce que j'avais commencé est peut-être déjà fait : vérifiez avant de me le redemander.";

/** Vrai pour une marque, ouverte ou close : elle ne dit rien d'un tour fini. */
export const estUneMarque = (runId: SQLWrapper): SQL =>
  like(runId as never, `${PREFIXE}%`);

/** Les événements d'une marque : un écran qui les rejoue y lit un tour, sans rien de plus. */
const evenements = (tour: Tour, clos: boolean): BaseEvent[] =>
  [
    { type: EventType.RUN_STARTED, ...tour },
    ...(clos ? [{ type: EventType.RUN_FINISHED, ...tour }] : []),
  ] as BaseEvent[];

/**
 * Postgres refuse U+0000 et une moitié de paire UTF-16 dans un `jsonb`, et la demande se perdrait
 * avec eux : U+FFFD à leur place, comme dans `cleanText`. La fin du tour, elle, échoue encore sur un tel
 * caractère (#1928).
 */
const lisible = (value: unknown): unknown => {
  if (typeof value === "string")
    return value.replaceAll("\u0000", "\ufffd").toWellFormed();
  if (Array.isArray(value)) return value.map(lisible);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([cle, contenu]) => [
      lisible(cle),
      lisible(contenu),
    ]),
  );
};

/**
 * Appelle `faire` quand le tour commence vraiment. Pas avant : un message refusé avant son tour, trop
 * lourd par exemple, n'entre pas dans la conversation (`refusedBeforeStart`).
 */
export function quandLeTourCommence(
  tour: Observable<BaseEvent>,
  faire: () => void,
) {
  tour
    .pipe(first((event) => event.type === EventType.RUN_STARTED))
    .subscribe({ next: faire, error: () => undefined });
}

/**
 * La conversation enregistrée, avec ce que l'écran a de plus qu'elle : la demande, à la fin, et ce qui
 * la précède, à sa place. Un onglet resté ouvert pendant une coupure garde le début de la réponse et ses
 * étapes, que la base n'a pas : écrits après la demande suivante, ils se liraient comme faits pour elle.
 * L'avis de la coupure, que l'onglet n'a pas, reste entre les deux.
 *
 * Une réponse d'outil dont l'appel en a déjà une attend la fin du tour, qui choisit la plus sûre
 * (`keepHistory`).
 */
function avecLaDemande(
  base: readonly unknown[],
  envoyes: readonly unknown[],
): { messages: unknown[]; ajoutes: number } {
  const messages = [...base];
  const ids = messages.map((message) => (message as Message).id);
  const repondus = new Set(
    base.flatMap((message) => {
      const { role, toolCallId } = message as Message;
      return role === "tool" ? [toolCallId] : [];
    }),
  );
  let ajoutes = 0;
  let precedent: unknown;
  for (const brut of envoyes) {
    const message = lisible(brut) as Message;
    const { id, role, toolCallId } = message;
    if (!ids.includes(id)) {
      if (role === "tool" && repondus.has(toolCallId)) continue;
      const apres = role === "user" ? -1 : ids.indexOf(precedent);
      let place = apres === -1 ? messages.length : apres + 1;
      // Jamais entre un appel et ses réponses, même quand la base garde la sienne : le modèle lirait un
      // appel resté sans réponse.
      while ((messages[place] as Message | undefined)?.role === "tool")
        place += 1;
      messages.splice(place, 0, message);
      ids.splice(place, 0, id);
      ajoutes += 1;
    }
    precedent = id;
  }
  return { messages, ajoutes };
}

/**
 * Écrit la demande et la marque du tour. Seulement ce que la base n'a pas ({@link avecLaDemande}) : ni
 * coupe, ni réécriture. Rend ce qui a été fait, ou rien si la conversation est à quelqu'un d'autre
 * en base : la fin du tour le dira.
 */
export async function garderLaDemande(
  tx: Transaction,
  {
    threadId,
    runId,
    ownerId,
    agentId,
    messages,
    debut,
    duServeur,
  }: Tour & {
    ownerId: string;
    agentId: string;
    messages: readonly { role: string; id?: unknown }[];
    debut: Date;
    /**
     * Escouade (#2050, #2096) : un tour que le serveur lance. Sa demande n'est gardée que si c'est un
     * message de la file ou une tâche confiée ; les autres tours du serveur ont leur propre trace.
     */
    duServeur: boolean;
  },
): Promise<{ nouvelle: boolean; ajoutes: number } | undefined> {
  let demande = messages;
  if (duServeur) {
    const pris = await tx
      .select({
        id: sql<string>`coalesce(${queuedMessages.answerMessageId}, ${queuedMessages.messageId})`,
      })
      .from(queuedMessages)
      .where(
        and(
          eq(queuedMessages.threadId, threadId),
          eq(queuedMessages.userId, ownerId),
          eq(queuedMessages.state, "sent"),
        ),
      );
    const ids = new Set<unknown>(pris.map(({ id }) => id));
    // Une tâche confiée : sa demande est le dernier message. Plus haut dans l'histoire, le tour est la
    // reprise d'une validation ou d'une question, qui a sa propre trace.
    const derniere = messages.at(-1)?.id;
    if (estUneTacheConfiee(derniere)) ids.add(derniere);
    demande = messages.filter(({ id, role }) => role === "user" && ids.has(id));
    if (demande.length === 0) return;
  }
  const [existing] = await tx
    .select({ ownerId: localThreads.ownerId, messages: localThreads.messages })
    .from(localThreads)
    .where(eq(localThreads.id, threadId))
    .for("update");
  if (existing && existing.ownerId !== ownerId) return;
  const { messages: ecrits, ajoutes } = avecLaDemande(
    existing?.messages ?? [],
    demande,
  );
  await tx
    .insert(localThreads)
    .values({
      id: threadId,
      ownerId,
      agentId,
      messages: ecrits,
      createdAt: debut,
      updatedAt: debut,
    })
    .onConflictDoUpdate({
      target: localThreads.id,
      set: {
        updatedAt: debut,
        ...(ajoutes > 0 ? { messages: ecrits } : {}),
      },
    });
  await tx
    .insert(localThreadRuns)
    .values({
      threadId,
      runId: `${PREFIXE}${lisible(runId)}`,
      agentId,
      events: evenements({ threadId, runId: lisible(runId) as string }, false),
      createdAt: debut,
    })
    .onConflictDoNothing();
  return { nouvelle: !existing, ajoutes };
}

/**
 * Escouade (#2096) : le début de l'identifiant de la demande d'une tâche confiée (`taskExecutionId`,
 * `tasks/runner.ts`), que le serveur écrit seul.
 */
export const TACHE_CONFIEE = "task-";
const estUneTacheConfiee = (id: unknown) =>
  typeof id === "string" && id.startsWith(TACHE_CONFIEE);

/**
 * Escouade (#2096) : où en est resté le tour de cette demande, après un arrêt du serveur.
 *
 * - `jamais-commence` : la conversation n'a pas la demande. Rien n'a pu être fait.
 * - `coupe` : elle finit sur l'avis d'un tour coupé. Une partie a pu être faite.
 * - `fini` : elle a la demande, et sa suite : seule la file n'avait pas été prévenue.
 */
export async function suiteDeLaDemande(
  database: Pick<Database, "select">,
  threadId: string,
  demande: string,
): Promise<"jamais-commence" | "coupe" | "fini"> {
  const [thread] = await database
    .select({ messages: localThreads.messages })
    .from(localThreads)
    .where(eq(localThreads.id, threadId))
    .limit(1);
  const messages = (thread?.messages ?? []) as Message[];
  if (!messages.some(({ id }) => id === demande)) return "jamais-commence";
  return String(messages.at(-1)?.id ?? "").startsWith(AVIS) ? "coupe" : "fini";
}

/** Un tour fini s'écrit : les marques de sa conversation, la sienne et celle d'une coupure, partent. */
export const effacerLesMarques = (tx: Transaction, threadId: string) =>
  tx
    .delete(localThreadRuns)
    .where(
      and(
        eq(localThreadRuns.threadId, threadId),
        estUneMarque(localThreadRuns.runId),
      ),
    );

/**
 * Les tours que l'arrêt précédent a coupés. La demande est déjà dans la conversation ; le collègue IA y
 * ajoute, une fois, qu'il a été interrompu. Rien n'est relancé. Une panne ici n'empêche pas de
 * démarrer : la marque reste ouverte, et le démarrage suivant le dira.
 */
export async function direLesToursCoupes(
  database: Database,
  enPanne: (error: unknown, threadId: string) => void,
): Promise<void> {
  const ouverte = and(
    estUneMarque(localThreadRuns.runId),
    sql`not ${localThreadRuns.events} @> ${JSON.stringify([{ type: EventType.RUN_FINISHED }])}::text::jsonb`,
  );
  const coupes = await database
    .select({
      threadId: localThreadRuns.threadId,
      runId: localThreadRuns.runId,
      createdAt: localThreadRuns.createdAt,
    })
    .from(localThreadRuns)
    .where(ouverte);
  for (const { threadId, runId, createdAt } of coupes)
    await database
      .transaction(async (tx) => {
        const [thread] = await tx
          .select({ messages: localThreads.messages })
          .from(localThreads)
          .where(eq(localThreads.id, threadId))
          .for("update");
        if (!thread) return;
        const [close] = await tx
          .update(localThreadRuns)
          .set({ events: evenements({ threadId, runId }, true) })
          .where(
            and(
              eq(localThreadRuns.threadId, threadId),
              eq(localThreadRuns.runId, runId),
              ouverte,
            ),
          )
          .returning({ runId: localThreadRuns.runId });
        // Déjà dit par un autre démarrage.
        if (!close) return;
        // Un tour plus récent est enregistré : seule l'écriture de celui-ci avait manqué.
        const [suivant] = await tx
          .select({ runId: localThreadRuns.runId })
          .from(localThreadRuns)
          .where(
            and(
              eq(localThreadRuns.threadId, threadId),
              gt(localThreadRuns.createdAt, createdAt),
            ),
          )
          .limit(1);
        if (suivant) return;
        // Escouade (#2050) : lus par le collègue IA pendant ce tour, ils ont pu le faire agir. Dans la
        // conversation, la file ne les renvoie pas.
        const lus = await tx
          .select({ id: queuedMessages.id, content: queuedMessages.text })
          .from(queuedMessages)
          .where(
            and(
              eq(queuedMessages.threadId, threadId),
              eq(queuedMessages.state, "read"),
            ),
          )
          .orderBy(queuedMessages.arrival);
        // Coupée de nouveau après « Réessayer » : un seul avis, le dernier.
        const dernier = thread.messages.at(-1) as Message | undefined;
        const deja = String(dernier?.id ?? "").startsWith(AVIS);
        await tx
          .update(localThreads)
          .set({
            messages: [
              ...(deja ? thread.messages.slice(0, -1) : thread.messages),
              ...lus.map((message) => ({ ...message, role: "user" })),
              {
                id: `${AVIS}${runId.slice(PREFIXE.length)}`,
                role: "assistant",
                content: TOUR_COUPE_LINE,
              },
            ],
          })
          .where(eq(localThreads.id, threadId));
      })
      .catch((error) => enPanne(error, threadId));
}
