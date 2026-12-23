// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1868) : LA REPRISE D'UN TOUR ARRÊTÉ SUR SON ORDINATEUR.
 *
 * La main rendue, ou le secret donné, par la personne du travail : le tour reprend une seule fois, par
 * la boucle commune (`work/reprise-d-une-attente.ts`), et ce qui l'attendait porte son vrai résultat.
 *
 * Toute autre fin ne lance aucun tour : ce qui attendait est clos, et la personne lit pourquoi. Un tour
 * repris pour apprendre que personne n'a répondu pourrait redemander de l'aide, toutes les dix minutes,
 * toute la nuit.
 *
 * Le secret n'est nulle part ici. L'ordinateur ne le garde pas, et dit seulement que le champ est
 * rempli.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import type { ApprovalContinuation } from "../approvals/types";
import type { Database } from "../db/client";
import { routineRuns, workItems } from "../db/schema";
import { groupMessages } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";
import { localThreadRuns, localThreads } from "../db/schema/threads";
import { aideNonRepriseParce } from "../people/ecart";
import type { WorkQueue } from "../work/queue";
import {
  createRepriseTick,
  type DependancesDeReprise,
  purgerLesReprises,
} from "../work/reprise-d-une-attente";
import { HELP_RESUME_KIND, HELP_WATCH_KIND, RIEN_N_ATTEND } from "./help-queue";
import { FINS, type Fin } from "./help-watch";

const payloadSchema = z.object({
  ownerUserId: z.string().min(1),
  botId: z.string().min(1),
  demande: z.enum(["aide", "secret"]),
  fin: z.enum(FINS),
  requestId: z.string().optional(),
  threadId: z.string().optional(),
  runId: z.string().optional(),
});

const NOM = "computer-help";

export const AIDE_NON_REPRISE =
  "Je n'ai pas pu reprendre mon travail dans le navigateur après votre aide. Demandez-moi de continuer.";
export const AIDE_REPRISE_COUPEE =
  "J'ai été interrompu en reprenant mon travail dans le navigateur. Une partie est peut-être déjà faite : vérifiez avant de me la redemander.";
export const AIDE_REPRISE_AU_DELAI =
  "J'ai repris mon travail dans le navigateur, mais le délai a expiré avant la fin. Certaines actions ont pu aboutir.";

/** L'ordinateur refuse tout tant que personne n'a repris puis rendu la main. */
const MAIN_PERDUE =
  "Le navigateur s'est fermé pendant qu'une personne avait la main, et la page est perdue : je me suis arrêté là. Il faut prendre la main, vérifier la page et la rendre, puis me demander de recommencer.";

/** Escouade (#1872) : pour une saisie seulement. Une demande d'aide ne finit jamais ainsi. */
const SAISIE_ECHOUEE = {
  champDisparu:
    "Rien n'a été saisi : le champ que je demandais n'est plus dans la page. Je me suis arrêté là. Demandez-moi de recommencer.",
  champRefuse:
    "Rien n'a été saisi : la page n'a pas pris la valeur donnée. Je me suis arrêté là. Prenez la main pour regarder la page, ou demandez-moi de recommencer.",
  saisieNonConfirmee:
    "Le navigateur n'a pas confirmé la saisie que je demandais : je me suis arrêté là. Regardez la page, puis demandez-moi de continuer ou de recommencer.",
};

/** Ce que lit la personne, et tout un groupe, quand la demande se termine sans que le travail continue. */
export const SANS_REPRISE: Record<
  "aide" | "secret",
  Record<Exclude<Fin, "rendue">, string>
> = {
  aide: {
    annulee:
      "La demande d'aide dans le navigateur a été annulée : je me suis arrêté là. Demandez-moi de continuer si besoin.",
    expiree:
      "Personne n'a répondu à la demande d'aide dans le navigateur : je me suis arrêté là. Demandez-moi de continuer quand vous serez disponible.",
    interrompue:
      "Le navigateur s'est fermé pendant la demande d'aide, et la page est perdue : je me suis arrêté là. Demandez-moi de recommencer.",
    mainPerdue: MAIN_PERDUE,
    ...SAISIE_ECHOUEE,
    autre:
      "C'est une autre personne qui a rendu la main sur le navigateur : je n'ai pas continué sans la personne qui m'a confié ce travail. Demandez-moi de continuer.",
  },
  secret: {
    annulee:
      "La saisie demandée dans la page a été annulée : je me suis arrêté là. Demandez-moi de continuer si besoin.",
    expiree:
      "Personne n'a rempli le champ que je demandais dans la page : je me suis arrêté là. Demandez-moi de continuer quand vous serez disponible.",
    interrompue:
      "La page où je demandais une saisie n'est plus là : je me suis arrêté là. Demandez-moi de recommencer.",
    mainPerdue: MAIN_PERDUE,
    ...SAISIE_ECHOUEE,
    autre:
      "Une autre personne a rempli le champ que je demandais dans la page : je n'ai pas continué sans la personne qui m'a confié ce travail. Demandez-moi de continuer.",
  },
};

const D_ABORD =
  "Take a fresh computer_snapshot before you act on the page, then carry on with the task.";

/**
 * Ce que lit le collègue IA à la place du résultat de son outil. Un appel que la main prise a arrêté
 * n'a rien fait, et le dit.
 */
function resultatPour(
  { toolName }: ApprovalContinuation,
  demande: "aide" | "secret",
  surUnePage: boolean,
): string {
  const fait = (result: string) =>
    JSON.stringify({ ok: true, result: `${result} ${D_ABORD}` });
  if (demande === "secret")
    return fait(
      "The person has entered the value you asked for straight into the field. You were not told what it is, and must never ask for it another way. If the form needs submitting, do that yourself.",
    );
  if (toolName === "computer_request_secret")
    return fait(
      "The person took control of the browser instead of filling the field, and has handed control back. Check whether the field is filled. You were not told what it is, and must never ask for it another way.",
    );
  if (toolName === "computer_request_help")
    return fait(
      "The person took control, did what you asked, and has handed control back.",
    );
  if (surUnePage)
    return fait(
      "The page needed a person. They took control, dealt with it, and have handed control back.",
    );
  return JSON.stringify({
    ok: false,
    notPerformed: true,
    reason: `A person had control of the browser, so this call did nothing. They have handed control back. ${D_ABORD} Make this call again only if it is still needed.`,
  });
}

/** Ce qui attend cette demande : un passage, un objectif ou une ligne de groupe. */
async function attenteDe(
  database: Database,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const [passages, objectifs, lignes] = await Promise.all([
    database
      .select({ waiting: routineRuns.waiting })
      .from(routineRuns)
      .where(
        and(
          eq(routineRuns.status, "waiting"),
          sql`${routineRuns.waiting}->>'computerWaitId' = ${id}`,
        ),
      )
      .limit(1),
    database
      .select({ waiting: responsibilityRuns.waiting })
      .from(responsibilityRuns)
      .where(
        and(
          eq(responsibilityRuns.status, "waiting"),
          sql`${responsibilityRuns.waiting}->>'computerWaitId' = ${id}`,
        ),
      )
      .limit(1),
    database
      .select({ waiting: groupMessages.details })
      .from(groupMessages)
      .where(
        and(
          eq(groupMessages.status, "waiting"),
          sql`${groupMessages.details}->>'computerWaitId' = ${id}`,
        ),
      )
      .limit(1),
  ]);
  return (passages[0] ?? objectifs[0] ?? lignes[0])?.waiting ?? undefined;
}

/**
 * Escouade (#1871) : le tour arrêté d'une tâche confiée ou d'une conversation à deux, tel que la
 * conversation le garde. `undefined` : il n'est pas encore écrit. `null` : il n'y a plus rien à faire.
 */
async function tourDuFil(
  database: Database,
  id: string,
  { threadId, runId, requestId, fin }: z.infer<typeof payloadSchema>,
  coupee: boolean,
): Promise<Record<string, unknown> | null | undefined> {
  if (!threadId || !runId) return undefined;
  const [tour] = await database
    .select({
      finiLe: localThreadRuns.createdAt,
      waiting: sql<Record<string, unknown> | null>`jsonb_path_query_first(
        ${localThreadRuns.events},
        '$[*] ? (@.type == "CUSTOM" && @.name == "openbot.headless.waiting").value ? (@.computerWaitId == $id)',
        jsonb_build_object('id', ${id}::text)
      )`,
      dejaRepris: sql<boolean>`jsonb_path_exists(
        ${localThreads.messages},
        '$[*] ? (@.id starts with $debut)',
        jsonb_build_object('debut', ${`${NOM}-result:${id}:`}::text)
      )`,
    })
    .from(localThreadRuns)
    .innerJoin(localThreads, eq(localThreads.id, localThreadRuns.threadId))
    .where(
      and(
        eq(localThreadRuns.threadId, threadId),
        eq(localThreadRuns.runId, runId),
      ),
    )
    .limit(1);
  if (!tour?.waiting) return undefined;
  // Coupée après son tour, qui est dans la conversation : elle n'a pas été interrompue.
  if (coupee && fin === "rendue" && tour.dejaRepris) return null;
  return (await depasse(
    database,
    id,
    { threadId, requestId, fin },
    tour.finiLe,
  ))
    ? null
    : tour.waiting;
}

/**
 * La conversation est allée plus loin dans le navigateur. La main rendue ne fait reprendre que le dernier
 * tour arrêté sur elle. Et une demande finie autrement ne dit pas « je me suis arrêté là » quand un tour
 * suivant s'est servi du navigateur : un code redemandé remplace la première demande, par exemple.
 */
async function depasse(
  database: Database,
  id: string,
  {
    threadId,
    requestId,
    fin,
  }: { threadId: string; requestId?: string; fin: Fin },
  finiLe: Date,
): Promise<boolean> {
  if (fin !== "rendue") {
    const [suite] = await database
      .select({ runId: localThreadRuns.runId })
      .from(localThreadRuns)
      .where(
        and(
          eq(localThreadRuns.threadId, threadId),
          gt(localThreadRuns.createdAt, finiLe),
          sql`jsonb_path_exists(${localThreadRuns.events}, '$[*] ? (@.type == "TOOL_CALL_START" && @.toolCallName starts with "computer_")')`,
        ),
      )
      .limit(1);
    return suite !== undefined;
  }
  if (!requestId) return false;
  const [suivante] = await database
    .select({ key: workItems.key })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, HELP_WATCH_KIND),
        sql`${workItems.payload} ->> 'threadId' = ${threadId}`,
        sql`${workItems.payload} ->> 'requestId' = ${requestId}`,
        sql`${workItems.payload} ->> 'runId' is not null`,
        sql`${workItems.createdAt} > (
          select premiere.created_at from ${workItems} premiere
          where premiere.kind = ${HELP_WATCH_KIND} and premiere.key = ${id}
        )`,
      ),
    )
    .limit(1);
  return suivante !== undefined;
}

export const purgeSettledHelp = async (queue: Pick<WorkQueue, "purge">) =>
  (await purgerLesReprises(queue, HELP_WATCH_KIND)) +
  (await purgerLesReprises(queue, HELP_RESUME_KIND));

export function createHelpResumeTick(
  deps: DependancesDeReprise,
): () => Promise<void> {
  return createRepriseTick(deps, {
    kind: HELP_RESUME_KIND,
    champ: "computerWaitId",
    nom: NOM,
    work: "computer_help_resume",
    textes: {
      nonReprise: AIDE_NON_REPRISE,
      coupee: AIDE_REPRISE_COUPEE,
      auDelai: AIDE_REPRISE_AU_DELAI,
    },
    raisons: {
      coupee:
        "The turn resumed after a person helped in the browser was cut off partway through, by a restart or a crash, and is never run again.",
      conversationPartie:
        "The conversation is gone, so the work was not picked up after a person helped in the browser.",
      demandePartie:
        "What waited for this help in the browser was already closed, or the conversation had gone on in the browser since.",
      jamaisAttendue: RIEN_N_ATTEND,
      ecart: aideNonRepriseParce,
    },
    lire: async (item) => {
      const lue = payloadSchema.parse(item.payload);
      const { ownerUserId, botId, demande, fin } = lue;
      const ligne = await attenteDe(deps.database, item.key);
      const waiting =
        ligne ??
        (await tourDuFil(deps.database, item.key, lue, item.cutOff === true));
      if (waiting === null) return null;
      // Le tour arrêté se termine à peine. Coupée, la reprise a déjà vu ce qui l'attendait.
      if (!waiting) return item.cutOff ? null : "pas-encore";
      return {
        id: item.key,
        ownerUserId,
        botId,
        continuation: waiting.continuation,
        ...(ligne ? {} : { prevenir: true as const }),
        resultat: (snapshot) =>
          resultatPour(snapshot, demande, typeof waiting.source === "string"),
        ...(fin === "rendue"
          ? {}
          : {
              sansTour: {
                status:
                  fin === "annulee" || fin === "autre" ? "skipped" : "failed",
                texte: SANS_REPRISE[demande][fin],
              } as const,
            }),
      };
    },
  });
}
