/**
 * A few words saying what a conversation is about, since a channel's name is only its Bots' names.
 *
 * Not a headless turn: `run-turn.ts` takes the thread lock, which would refuse the person's own next
 * message with 409 for the lock's TTL. `getThreadMessages` takes no lock, so this reads and asks.
 *
 * Offer then claim, like `routines/sweep.ts`. The offer is derived from the table rather than from
 * an event, so a missed sweep costs two seconds where a missed event would cost the name entirely.
 */

import type { TokenUsage } from "@ag-ui/client";
import {
  isMinutesMessage,
  isMinutesRequest,
} from "@openbot/shared/meeting-minutes";
import { readFiring } from "@openbot/shared/routine-firing";
import { and, asc, eq, isNotNull, isNull, notExists, sql } from "drizzle-orm";
import { refusDeTitrage } from "../consommation/budget";
import { lignesDeLExecution } from "../consommation/enregistrement";
import { enregistrerExecution } from "../consommation/store";
import type { Database } from "../db/client";
import {
  channelMemberships,
  channels,
  channelThreads,
  workItems,
} from "../db/schema";
import type { EcartDeLaPersonne } from "../people/ecart";
import { DEFAULT_MAX_ATTEMPTS, type WorkQueue } from "../work/queue";
import { A_PLUSIEURS } from "./apercu";
import { CHANNEL_ACTIVITY_TOPIC, type ChannelActivityEvent } from "./events";
import { MAX_TITLE_GRAPHEMES, oneLine, plainLine } from "./text";

export const CHANNEL_SUMMARY_KIND = "channel.summary";

/**
 * More words than a sidebar title holds. An answer this long is the model replying to the
 * conversation, not naming it, and is not written as its name.
 */
const MAX_TITLE_WORDS = 8;

/** How much of the opening exchange the model is shown. Enough to see the topic, not the whole run. */
const MAX_EXCERPT_GRAPHEMES = 600;

/** A seam, so a test drives every path with no key and no network. Null means nothing worth writing. */
export type ChannelTitler = ((
  excerpt: string,
  record: (usage: TokenUsage) => Promise<void>,
  maySend: () => Promise<boolean>,
) => Promise<string | null>) & { mesure?: boolean };

/** The one method of the Intelligence client this file uses. Narrowed for the same reason. */
export type ThreadTranscript = {
  getThreadMessages(params: { threadId: string; userId: string }): Promise<{
    messages: { id?: string; role: string; content?: unknown }[];
  }>;
};

export type ChannelSummaryOptions = {
  database: Database;
  queue: WorkQueue;
  ecart: EcartDeLaPersonne;
  transcript: ThreadTranscript;
  title: ChannelTitler;
  /** Who this replica is, for the lease. */
  owner: string;
  leaseMs?: number;
  maxAttempts?: number;
  /** How many channels one pass will offer, and how many it will claim. */
  limit?: number;
};

export type SummaryReport = {
  considered: number;
  written: string[];
  skipped: { channelId: string; reason: string }[];
};

/**
 * Offer unnamed conversations once a Bot has spoken.
 *
 * `channels_awaiting_summary_idx` keeps this off a full scan; `offer` is idempotent on (kind, key),
 * so every replica and every later pass collapse onto one row.
 */
export async function offerChannelsAwaitingSummary(
  options: Pick<ChannelSummaryOptions, "database" | "queue" | "limit">,
): Promise<{ offered: string[] }> {
  const rows = await options.database
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        isNull(channels.summary),
        // A conversation its owner named needs no name from the model. Cleared, it is offered again.
        isNull(channels.title),
        isNull(channels.deletedAt),
        isNotNull(channels.lastMessageAt),
        // #1070. Ne pas épuiser les essais en attendant une première réponse.
        // Après un arrêt, la prochaine réponse remet le sujet en lice.
        isNotNull(channels.lastMessageAgentId),
        // Escouade (#1859) : à plusieurs, le modèle ne propose pas de titre (`apercu.ts`).
        sql`not ${A_PLUSIEURS}`,
        /*
         * Not one the queue already holds a row for, pending or settled.
         *
         * Offering it again changes nothing, but it takes one of the `limit` places. A conversation
         * this cannot name keeps no summary and so never leaves the set above, and enough of them
         * ahead of a new conversation left the new one unoffered on every pass. Once its settled row
         * is forgotten it is offered again, as before.
         */
        notExists(
          options.database
            .select({ key: workItems.key })
            .from(workItems)
            .where(
              and(
                eq(workItems.kind, CHANNEL_SUMMARY_KIND),
                eq(workItems.key, channels.id),
              ),
            ),
        ),
      ),
    )
    .limit(options.limit ?? 20);

  const offered: string[] = [];
  for (const row of rows) {
    await options.queue.offer({
      kind: CHANNEL_SUMMARY_KIND,
      key: row.id,
      payload: { channelId: row.id },
    });
    offered.push(row.id);
  }
  return { offered };
}

// Comparer le même instant côté PostgreSQL, sans dépendre du fuseau du serveur.
const activity = sql<string>`coalesce(extract(epoch from ${channels.lastMessageAt})::text, '')`;

/** Name what this replica can claim. The lease is renewed per item: a model call is not instant. */
export async function summariseClaimedChannels(
  options: ChannelSummaryOptions,
): Promise<SummaryReport> {
  const leaseMs = options.leaseMs ?? 60_000;
  const claimed = await options.queue.claim({
    kind: CHANNEL_SUMMARY_KIND,
    owner: options.owner,
    leaseMs,
    limit: options.limit ?? 5,
    // Après deux lectures sans réponse, attendre une nouvelle activité. Un échec
    // de tâche peut laisser un aperçu sans qu'aucune réponse ne suive.
    only: sql`${workItems.payload}->>'waitingAt' is null or not exists (
      select 1 from ${channels} where ${channels.id} = ${workItems.key}
        and ${channels.deletedAt} is null and ${channels.title} is null and ${channels.summary} is null
        and ${activity} = ${workItems.payload}->>'waitingAt'
    )`,
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
  });

  const report: SummaryReport = {
    considered: claimed.length,
    written: [],
    skipped: [],
  };

  for (const item of claimed) {
    const channelId = String(item.payload.channelId ?? item.key);
    if (
      !(await options.queue.renew({
        kind: CHANNEL_SUMMARY_KIND,
        key: item.key,
        owner: options.owner,
        leaseMs,
      }))
    ) {
      report.skipped.push({
        channelId,
        reason: "the lease went to another replica",
      });
      continue;
    }

    try {
      const attempt = await summariseOne(options, channelId);
      if (typeof attempt === "object") {
        // L'aperçu peut précéder la persistance. Relire une fois, sans
        // entamer le nombre de tentatives réservé au modèle.
        await options.queue.release({
          kind: CHANNEL_SUMMARY_KIND,
          key: item.key,
          owner: options.owner,
          delayMs: 15_000,
          uncounted: true,
          payload: {
            readAt: attempt.readAt,
            waitingAt:
              item.payload.readAt === attempt.readAt ? attempt.readAt : null,
          },
          reason: "the conversation is not readable yet",
        });
        report.skipped.push({ channelId, reason: "not readable yet" });
        continue;
      }
      await options.queue.finish({
        kind: CHANNEL_SUMMARY_KIND,
        key: item.key,
        owner: options.owner,
      });
      if (attempt === "written") report.written.push(channelId);
      else report.skipped.push({ channelId, reason: attempt });
    } catch (error) {
      // Released and pushed out: a model that just refused will refuse again, and nothing is broken meanwhile.
      const reason =
        error instanceof Error ? error.message : "could not be summarised";
      await options.queue.release({
        kind: CHANNEL_SUMMARY_KIND,
        key: item.key,
        owner: options.owner,
        delayMs: 60_000,
        reason,
      });
      // Said out loud when it gives up, because at the cap this loop simply never sees the channel
      // again and every pass afterwards looks clean.
      if (item.attempts >= (options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)) {
        console.warn(
          JSON.stringify({
            type: "channel-summary-gave-up",
            channelId,
            attempts: item.attempts,
            reason,
          }),
        );
      }
      report.skipped.push({ channelId, reason });
    }
  }

  return report;
}

type Attempt =
  | "written"
  | "nothing to name it with"
  | "title access refused"
  | "title budget refused"
  | { readAt: string };

async function summariseOne(
  options: ChannelSummaryOptions,
  channelId: string,
): Promise<Attempt> {
  /* A queue key is not a foreign key, so work outlives its channel. Gone is final, not not-yet. */
  const [existing] = await options.database
    .select({
      deletedAt: channels.deletedAt,
      readAt: activity,
      title: channels.title,
      summary: channels.summary,
      aPlusieurs: A_PLUSIEURS,
      ouvertLe: channels.createdAt,
    })
    .from(channels)
    .where(eq(channels.id, channelId));
  if (!existing || existing.deletedAt !== null || existing.aPlusieurs)
    return "nothing to name it with";

  // Un nom a pu arriver entre la mise en file et la prise.
  if (existing.title !== null || existing.summary !== null) return "written";

  /* Threads are per person, so the one read must be chosen: the earliest member opened it. */
  const [owner] = await options.database
    .select({
      userId: channelMemberships.userId,
      threadId: channelThreads.threadId,
    })
    .from(channelMemberships)
    .innerJoin(
      channelThreads,
      and(
        eq(channelThreads.channelId, channelMemberships.channelId),
        eq(channelThreads.userId, channelMemberships.userId),
      ),
    )
    .where(eq(channelMemberships.channelId, channelId))
    .orderBy(asc(channelMemberships.createdAt), asc(channelMemberships.userId))
    .limit(1);

  // No member holds a thread for this channel yet, so there is nothing to read — yet.
  if (!owner) return { readAt: existing.readAt };

  // #1269. La lecture puis le départ du modèle peuvent être séparés par
  // une attente. Un refus clôt cette tâche. Une panne remonte à la file.
  if (await options.ecart(owner.userId)) return "title access refused";
  const opening = await openingOf(options.transcript, owner, existing.ouvertLe);
  if (!opening) return { readAt: existing.readAt };
  if ("title" in opening)
    return await ecrireLeTitre(options.database, channelId, opening.title);
  const { excerpt } = opening;

  // Le titre est un nouvel appel, même après une réponse admise. Un refus garde le
  // libellé provisoire et clôt cette tâche sans relance ni relevé de jetons fictif.
  if (await refusDeTitrage(owner.userId, options.title.mesure === true))
    return "title budget refused";

  // Le plan part directement. Un fournisseur avec clé contrôle aussi le départ
  // après la lecture asynchrone du coffre.
  const maySend = async () => (await options.ecart(owner.userId)) === null;
  if (!(await maySend())) return "title access refused";
  const answer = await options.title(
    excerpt,
    async (usage) => {
      // Une tentative de titre a sa propre identité, même en cas de refus ou de
      // relance. Un relevé manqué ne doit surtout pas refaire partir la demande.
      const lines = lignesDeLExecution(
        { ...owner, agentId: CHANNEL_SUMMARY_KIND, runId: crypto.randomUUID() },
        [usage],
      );
      try {
        await enregistrerExecution(options.database, lines);
      } catch {
        console.error(
          JSON.stringify({
            type: "consommation-ecriture-echouee",
            agentId: CHANNEL_SUMMARY_KIND,
          }),
        );
      }
    },
    maySend,
  );
  if (!answer) return "nothing to name it with";

  const title = titleFrom(answer);
  if (!title) return "nothing to name it with";
  return await ecrireLeTitre(options.database, channelId, title);
}

async function ecrireLeTitre(
  database: Database,
  channelId: string,
  title: string,
): Promise<Attempt> {
  return await database.transaction<Attempt>(
    async (transaction) => {
      // Conditional, not check-then-write: a second replica changes no rows and announces nothing.
      const applied = await transaction
        .update(channels)
        .set({ summary: title, summaryAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(channels.id, channelId),
            isNull(channels.summary),
            sql`not ${A_PLUSIEURS}`,
            /*
             * Renamed while the model worked: the person's name stands, and announcing the summary
             * would put the model's words on every member's row in its place until they reload.
             */
            isNull(channels.title),
            isNull(channels.deletedAt),
          ),
        )
        .returning({ id: channels.id });
      if (applied.length === 0) {
        // Another writer's title stands, and so does a name the person gave it, but a conversation
        // deleted while the model worked is gone. All settle the queue item; only a surviving
        // conversation counts as named.
        const [remaining] = await transaction
          .select({ id: channels.id })
          .from(channels)
          .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
          .limit(1);
        return remaining ? "written" : "nothing to name it with";
      }

      const members = await transaction
        .select({ userId: channelMemberships.userId })
        .from(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));
      // Escouade (#1859) : une personne arrivée depuis l'écriture ne reçoit pas ce titre.
      if (members.length > 1) return "written";

      // Announced inside the transaction, so it is delivered on commit and a write that rolls back
      // is never announced — the rule every other writer in this area follows.
      const event: ChannelActivityEvent = {
        channelId,
        memberIds: members.map((member) => member.userId),
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        summary: title,
      };
      await transaction.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
      return "written";
    },
    { isolationLevel: "read committed" },
  );
}

/* The opening exchange only: a conversation that wandered is still filed under what it opened for. */
async function openingOf(
  transcript: ThreadTranscript,
  owner: { threadId: string; userId: string },
  ouvertLe: Date,
): Promise<{ excerpt: string } | { title: string } | null> {
  let history: Awaited<ReturnType<ThreadTranscript["getThreadMessages"]>>;
  try {
    history = await transcript.getThreadMessages({
      threadId: owner.threadId,
      userId: owner.userId,
    });
  } catch (error) {
    // A channel holds its thread id from the moment it is created; Intelligence creates the thread
    // only when the first run starts. A sweep on any replica can get there first and be told 404,
    // which is the same "not yet" as an empty history. Duck-typed as in thread-status.ts.
    if ((error as { status?: unknown } | null)?.status === 404) return null;
    throw error;
  }
  // L'activité peut aussi annoncer un échec. Exiger une réponse dans le fil.
  // Deux demandes de suite après un arrêt : seule la seconde a reçu une réponse.
  // La réponse sert de témoin, son contenu et les résultats d'outils restent ici.
  let question = "";
  let demande: unknown;
  for (const message of history.messages) {
    if (message.role === "user") {
      question = textOf(message.content);
      demande = message.content;
    } else if (
      question &&
      message.role === "assistant" &&
      // recordDeadlineLine inscrit les avis du serveur sous le rôle assistant.
      // Leur texte dépend de la langue, leur identifiant distingue les deux reprises.
      !/^(?:approval|person-response):.+:deadline$/.test(message.id ?? "") &&
      textOf(message.content)
    ) {
      const title = titreDuCompteRendu(
        demande,
        textOf(message.content),
        ouvertLe,
      );
      if (title) return { title };
      const asked = readFiring(question) ?? question;
      return { excerpt: oneLine(`Asked: ${asked}`, MAX_EXCERPT_GRAPHEMES) };
    }
  }
  return null;
}

/**
 * Les mots qui ne nomment aucune réunion, dans un nom de fichier ou un titre : ceux des exports (Teams,
 * Zoom, Webex, Visio, Transcripts), d'un compte rendu et de ses rubriques, et les mots vides. Sans
 * accent. Un nom qui n'a que ceux-là ne distingue pas deux réunions.
 */
const MOTS_SANS_REUNION = new Set(
  `a an and au aux avec ce cette d dans de des du en et for from in is l la le les my of on par pour sans
  sur the to un une with
  anglais audio auto automatique caption captioned captions cc chat closed copie copy default defaut
  document documents download draft en english enregistrement enregistrements export exports fichier file
  final finale fr francais french generated gmt google live meet meeting meetings microsoft minutes minute
  new nom note notes nouveau nouvel nouvelle original recorded recording recordings reunion reunions rev
  saved seance session sous sub subs subtitle subtitles teams telechargement text texte titre titres
  transcribed transcript transcription transcriptions transcripts transcripteur untitled utc version video
  visio visioconference visios webex webvtt zoom
  docx m4a md mp3 mp4 srt txt vtt wav
  action actions brouillon compte comptes confirmer cr date decision decisions diffusion duree ecartees
  extrait heure integral jour ordre participants point points projet propositions provisoire rendu rendus
  synthese validation
  completer detaille detaillee diffuse non rec review synthetique`.split(/\s+/),
);

/** Ce texte a-t-il un mot qui nomme la réunion ? Ni un mot de la liste, ni une date, ni un identifiant. */
function nommeUneReunion(texte: string): boolean {
  return texte
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some(
      (mot) =>
        !MOTS_SANS_REUNION.has(mot) &&
        !/^(?=.*\d)[\da-f]{4,}$/.test(mot) &&
        (mot.match(/\p{L}/gu)?.length ?? 0) >= 2 &&
        !MOTS_SANS_REUNION.has(mot.replace(/\d+/g, "")),
    );
}

/** Le jour écrit dans un nom de fichier (`2026-12-10`, `GMT20261210-…`, `10-12-2026`), ou null. */
function jourDuNom(nom: string): Date | null {
  const iso =
    /(?<!\d)(20\d\d)([-_. ]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?!\d)/.exec(
      nom,
    );
  const francais =
    /(?<!\d)(0[1-9]|[12]\d|3[01])([-_. ])(0[1-9]|1[0-2])\2(20\d\d)(?!\d)/.exec(
      nom,
    );
  const [annee, mois, jour] = iso
    ? [iso[1], iso[3], iso[4]]
    : francais
      ? [francais[4], francais[3], francais[1]]
      : [];
  if (!annee || !mois || !jour) return null;
  // À midi : le même jour à Paris. Un 31 février, lui, change de mois.
  const date = new Date(`${annee}-${mois}-${jour}T12:00:00Z`);
  return date.getUTCDate() === Number(jour) ? date : null;
}

/** Un jour en toutes lettres : les titres sont en français, et le jour est celui de Paris, pas d'UTC. */
const JOUR = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "long",
  timeZone: "Europe/Paris",
});
const enLettres = (date: Date) => JOUR.format(date).replace(/^1 /, "1er ");
const HEURE = new Intl.DateTimeFormat("fr-FR", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Europe/Paris",
});
/** « 14 h 10 », à Paris : deux comptes rendus demandés le même jour gardent deux titres. */
const heureEnLettres = (date: Date) =>
  HEURE.format(date)
    .replace(/^0(?=\d)/, "")
    .replace(":", " h ");

/**
 * Escouade (#2215) : le titre d'un sujet ouvert par « Préparer le compte rendu ». La demande de ce
 * bouton est toujours la même : le modèle, qui ne lit qu'elle, nommait toutes les réunions pareil. Le
 * nom du fichier joint les distingue, et la personne le cherche. S'il ne dit rien, le premier titre du
 * compte rendu ; puis le jour écrit dans le nom du fichier ; à défaut, le jour et l'heure de la demande, dits
 * comme tels, car la réunion a pu avoir lieu avant. Lus ici seulement : rien de plus ne part chez le
 * fournisseur, et aucun appel n'est fait.
 */
function titreDuCompteRendu(
  demande: unknown,
  reponse: string,
  ouvertLe: Date,
): string | null {
  if (!isMinutesMessage(demande, nomMentionne(demande))) return null;
  const nom = nomDuFichier((demande as unknown[])[1])
    // Une extension commence par une lettre : « .12.2026 » est la fin d'une date.
    .replace(/(?:\.[a-z][a-z0-9]{1,4})+$/i, "")
    .replace(/[_\s]+/g, " ")
    .trim();
  if (nommeUneReunion(nom))
    return oneLine(`Compte rendu : ${nom}`, MAX_TITLE_GRAPHEMES);
  const titre = plainLine(
    /^#{1,3}[ \t]+(.+)$/m.exec(reponse)?.[1] ?? "",
    MAX_TITLE_GRAPHEMES,
  );
  // Une rubrique (« Décisions du comité ») n'est pas un titre : il doit dire qu'il est un compte rendu.
  if (
    /\b(?:comptes?[ -]rendus?|minutes)\b/i.test(titre) &&
    nommeUneReunion(titre)
  )
    return titre;
  const jour = jourDuNom(nom);
  return jour
    ? `Compte rendu du ${enLettres(jour)}`
    : `Compte rendu demandé le ${enLettres(ouvertLe)}, ${heureEnLettres(ouvertLe)}`;
}

/** #1554 : le nom du collègue IA, quand sa mention précède la demande du bouton (`@Nom Prépare…`). */
function nomMentionne(demande: unknown): string | undefined {
  const texte = Array.isArray(demande) ? textOf(demande.slice(0, 1)) : "";
  if (!texte.startsWith("@")) return;
  for (
    let fin = texte.indexOf(" ");
    fin > 0 && fin <= 120;
    fin = texte.indexOf(" ", fin + 1)
  )
    if (isMinutesRequest(texte.slice(fin + 1))) return texte.slice(1, fin);
}

function nomDuFichier(piece: unknown): string {
  const metadata = (piece as { metadata?: { filename?: unknown } } | null)
    ?.metadata;
  return typeof metadata?.filename === "string" ? metadata.filename : "";
}

/* `content` is a string or an array of parts; anything else is no text, not `[object Object]`. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part &&
      typeof part === "object" &&
      part.type === "text" &&
      typeof part.text === "string"
        ? part.text
        : "",
    )
    .join(" ")
    .trim();
}

/**
 * The model's answer as a sidebar title, or null when it is not one.
 *
 * Plain, because the model writes Markdown as readily as a Bot does, and the roster draws text, not
 * Markdown. Refused when it runs to more than a title's words: that is the model answering the
 * conversation, a status report in the format the person asked the Bot for, say, and written as the
 * name it would stay the name. Refused, the conversation keeps its opening.
 */
function titleFrom(answer: string): string | null {
  const title = plainLine(stripWrappingQuotes(answer), MAX_TITLE_GRAPHEMES);
  if (!title || title.split(" ").length > MAX_TITLE_WORDS) return null;
  return title;
}

/* Only a matched pair wrapping the whole answer: a title containing a quote keeps it. */
function stripWrappingQuotes(text: string): string {
  const trimmed = text.trim();
  const pairs: [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ["\u201c", "\u201d"],
    ["\u00ab", "\u00bb"],
  ];
  for (const [open, close] of pairs) {
    if (
      trimmed.length > 1 &&
      trimmed.startsWith(open) &&
      trimmed.endsWith(close)
    ) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/* Finished rows kept an hour, given-up rows a day. That day IS the backoff before a fresh offer. */
export async function forgetSettledSummaries(
  options: Pick<ChannelSummaryOptions, "queue" | "maxAttempts">,
): Promise<number> {
  return await options.queue.purge({
    kind: CHANNEL_SUMMARY_KIND,
    olderThanMs: 24 * 60 * 60 * 1_000,
    finishedOlderThanMs: 60 * 60 * 1_000,
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
  });
}
