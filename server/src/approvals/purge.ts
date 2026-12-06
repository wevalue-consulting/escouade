// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#397) : ce que la file garde des validations, et combien de temps.
 *
 * Une boucle horaire, dont le premier passage vient une minute après le démarrage, retire :
 * - les reprises réglées (`approval.resume`), depuis la PR 395 (`purgeSettledResumes`) ;
 * - les questions posées à une personne (`person.question`) et ses réponses (`person.response`),
 *   finies depuis {@link PERSON_QUESTION_RETENTION_MS}.
 *
 * Les cartes de décision (`person.decision`) ne sont JAMAIS purgées. La raison est écrite plus bas,
 * à {@link purgeAnsweredQuestions}, et dans `decision-waits.ts`.
 */
import { sql } from "drizzle-orm";
import { GROUP_TURN_KIND } from "../channels/group";
import { type Repeating, repeatAfterEach } from "../work/loop";
import type { WorkQueue } from "../work/queue";
import { PERSON_RESPONSE_ATTEMPTS } from "./questions";
import { purgeSettledResumes, RESUME_RETENTION_MS } from "./resume-sweep";

/**
 * Combien de temps une question finie, ou sa réponse finie, reste en file. Le même délai que les
 * reprises : ce qui lit une ligne finie la lit dans les minutes qui suivent (voir plus bas), et une
 * question comme sa réponse portent les mots de la personne, qu'il n'y a pas de raison de garder
 * plus longtemps. La conversation garde la réponse, et le registre ce qui a été fait.
 */
export const PERSON_QUESTION_RETENTION_MS = RESUME_RETENTION_MS;

/**
 * L'identifiant du message que la réponse écrit dans la conversation de la question :
 * `person-response:` suivi de l'identifiant de la question. Dans un groupe, le message de groupe
 * (`respond`, dans `questions.ts`) ; dans une conversation directe, le message de la personne que
 * la reprise ajoute au fil (`person-response-sweep.ts`).
 */
const ANSWER_MESSAGE_PREFIX = "person-response:";

/**
 * Une question dont aucune réponse n'est restée, sous sa clé (l'identifiant de la question, voir
 * `respond` dans `questions.ts`) :
 * - ni une `person.response` ;
 * - ni, pour une question répondue dans un groupe, le message de groupe ou le tour de groupe que
 *   la réponse y a écrits (`submitGroupTurn`) ;
 * - ni, pour une question reprise dans une conversation directe, le message de la réponse que le
 *   fil garde (`local_threads`, la conversation de la question, `threadId`).
 */
const NO_ANSWER_LEFT = sql`not exists (
  select 1 from "work_items" as "reponse"
  where ("reponse"."kind" = 'person.response'
      and "reponse"."key" = "work_items"."key")
    or ("reponse"."kind" = ${GROUP_TURN_KIND}
      and "reponse"."key" = ${ANSWER_MESSAGE_PREFIX}::text || "work_items"."key")
) and not exists (
  select 1 from "group_messages"
  where "group_messages"."id" = ${ANSWER_MESSAGE_PREFIX}::text || "work_items"."key"
) and not exists (
  select 1 from "local_threads"
  where "local_threads"."id" = "work_items"."payload" ->> 'threadId'
    and "local_threads"."messages" @> jsonb_build_array(
      jsonb_build_object('id', ${ANSWER_MESSAGE_PREFIX}::text || "work_items"."key")
    )
)`;

/**
 * Retire les questions et les réponses finies depuis {@link PERSON_QUESTION_RETENTION_MS}. Les
 * réponses d'abord, pour qu'une question parte au même passage que sa réponse.
 *
 * CE QUI LIT UNE LIGNE FINIE, et pourquoi la purger ne change rien à ce qui se lit :
 *
 * `person.response` (la réponse, reprise par `person-response-sweep.ts`) :
 * - la boucle ne prend que les réponses non finies ; `tasks/state.ts` aussi, pour dire qu'une tâche
 *   travaille. Personne ne lit une réponse finie ;
 * - sa clé ne peut pas revenir : `respond` ne l'écrit que dans la transaction qui verrouille la
 *   question, et seulement si elle n'est pas finie. Rien ne rouvre une question finie ;
 * - une réponse ARRÊTÉE (son unique essai a échoué, {@link PERSON_RESPONSE_ATTEMPTS}) n'est pas
 *   finie, mais plus rien ne la lit depuis #410 : la boucle ne la reprend plus, et `tasks/state.ts`
 *   compte le même nombre d'essais, donc ne dit plus sa tâche au travail. La personne a appris, dans
 *   la conversation, que sa réponse n'a pas été reprise. Elle part donc comme une réponse finie,
 *   sept jours après son dernier essai. Avant #410, l'état des tâches comptait jusqu'au plafond par
 *   défaut (5) : la ligne arrêtée y était encore lue, et la purge la gardait pour toujours.
 *
 * `person.question` (la question, dans la boîte de la personne) :
 * - les listes, les comptes, la vue Activité et l'état des tâches ne lisent que les questions non
 *   finies ;
 * - `respond` lit la question sous verrou : finie, il refuse (« You already answered this
 *   question. ») ; purgée, il refuse aussi, comme introuvable. Une réponse ne passe donc jamais deux
 *   fois, purge ou pas. Seul le message change, pour un onglet resté ouvert une semaine ;
 * - `route` (`coordination-wiring.ts`) offre une question sous une clé tirée de la personne, du
 *   collègue IA, du run et du texte. Tant que la question finie est là, la même question reposée
 *   par le même run est un doublon (`"already"`) ; purgée, la question reposée s'ouvre de nouveau.
 *   Un tour rejoué sous le même identifiant (un nouvel essai qui le tire de sa ligne de file, comme
 *   un tour de groupe ou un message reçu) l'est dans les minutes qui suivent, pas une semaine après
 *   la réponse ; mais rien ne l'interdit ;
 * - c'est pourquoi une question n'est retirée que si aucune réponse n'est restée sous sa clé
 *   ({@link NO_ANSWER_LEFT}). Sans cette condition, la question reposée s'ouvrait, et sa réponse
 *   se heurtait à l'ancienne, gardée sous le même identifiant :
 *   - `respond` close la question et n'écrit rien (`person.response` arrêtée, ou pas encore
 *     purgée) ;
 *   - dans un groupe, `submitGroupTurn` refuse ou ne fait rien (le message de groupe de la première
 *     réponse, gardé avec la conversation) ;
 *   - dans une conversation directe, la reprise ajoute la réponse au fil sous
 *     `person-response:<clé>`, l'identifiant de la première, que le fil garde : `turnMessages`
 *     (`toolkit/src/run-turn.ts`) la prend pour un nouvel essai d'un message déjà là, et ne
 *     l'ajoute pas. Le collègue IA tourne sur l'ancienne réponse.
 *   La réponse de la personne n'était jamais reprise. Une question reprise ou répondue dans une
 *   conversation reste donc tant que cette conversation garde le message de sa réponse ;
 * - une fois la question et sa réponse parties de partout, la même question reposée par le même
 *   run reprend encore des identifiants tirés de sa clé, que d'autres tables peuvent garder : la
 *   ligne d'activité (`question:<clé>`), l'avis envoyé (la clé), et la ligne et la remise de la
 *   réponse du collègue IA (`person-response:<clé>`). Au pire, l'une ou l'autre n'est pas annoncée
 *   de nouveau ; la question est dans la boîte de la personne, et sa réponse est reprise. Accepté :
 *   un tour n'est rejoué sous son identifiant que dans les minutes qui suivent.
 *
 * `person.decision` (une carte du navigateur qui attend la personne) : JAMAIS PURGÉE.
 * - `lireChaineDeReprise` (`chaine-reprise.ts`) lit la carte, finie ou non, chaque fois qu'un run
 *   du navigateur se termine sur sa réponse : la relance qui suit la réponse, mais aussi un nouvel
 *   essai ou une réponse régénérée, sans limite de temps. La carte porte la chaîne de la demande,
 *   qui relie ce run à elle dans le registre. Purgée, ce run ouvrirait une chaîne neuve ;
 * - `answered` (`decision-waits.ts`) écrit une ligne finie pour chaque carte dont les messages d'un
 *   run portent la réponse, et le navigateur envoie à chaque run l'historique de la conversation.
 *   Une carte purgée y revient donc au run suivant, sans sa chaîne ni sa personne : la purge ne
 *   réduirait pas la file des conversations vivantes, et perdrait la chaîne pour de bon.
 */
export async function purgeAnsweredQuestions(
  queue: Pick<WorkQueue, "purge">,
): Promise<{ responses: number; questions: number }> {
  const responses = await queue.purge({
    kind: "person.response",
    olderThanMs: PERSON_QUESTION_RETENTION_MS,
    // Escouade (#410) : le nombre d'essais de la boucle, que `tasks/state.ts` lit aussi.
    maxAttempts: PERSON_RESPONSE_ATTEMPTS,
  });
  const questions = await queue.purge({
    kind: "person.question",
    olderThanMs: PERSON_QUESTION_RETENTION_MS,
    only: NO_ANSWER_LEFT,
  });
  return { responses, questions };
}

/** Escouade (#397) : le premier passage, une minute après le démarrage, comme `audit-retention.ts`. */
export const APPROVAL_PURGE_FIRST_MS = 60_000;
/** Puis toutes les heures. */
export const APPROVAL_PURGE_EVERY_MS = 60 * 60_000;

/**
 * Escouade (#385, #397) : la boucle de purge des validations, à part de celles qui reprennent, pour
 * qu'une purge en échec ne retarde aucune reprise. Chaque réplica purge : ce sont des suppressions
 * par âge, deux font comme une.
 *
 * Le premier passage vient {@link APPROVAL_PURGE_FIRST_MS} après le démarrage, sur une minuterie
 * qui ne le retarde pas. Il venait au bout d'une heure : un serveur redémarré plus d'une fois par
 * heure ne purgeait jamais.
 */
export function repeatApprovalPurges(
  queue: Pick<WorkQueue, "purge">,
  schedule?: Parameters<typeof repeatAfterEach>[2],
): Repeating {
  return repeatAfterEach(
    async () => {
      // Chacune pour soi : une purge en échec n'empêche pas l'autre.
      try {
        const purged = await purgeSettledResumes(queue);
        if (purged > 0)
          console.info(
            JSON.stringify({ type: "approval-resumes-purged", purged }),
          );
      } catch (error) {
        console.warn(
          JSON.stringify({
            type: "approval-resume-purge-error",
            error: error instanceof Error ? error.message : String(error),
            timestamp: new Date().toISOString(),
          }),
        );
      }
      try {
        const { responses, questions } = await purgeAnsweredQuestions(queue);
        if (responses > 0 || questions > 0)
          console.info(
            JSON.stringify({
              type: "person-questions-purged",
              questions,
              responses,
            }),
          );
      } catch (error) {
        console.warn(
          JSON.stringify({
            type: "person-question-purge-error",
            error: error instanceof Error ? error.message : String(error),
            timestamp: new Date().toISOString(),
          }),
        );
      }
    },
    APPROVAL_PURGE_EVERY_MS,
    schedule,
    APPROVAL_PURGE_FIRST_MS,
  );
}
