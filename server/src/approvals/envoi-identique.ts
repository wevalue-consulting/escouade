// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { reviewedMail } from "./mail";
import type {
  ApprovalPolicyOutcome,
  ApprovalRecord,
  ApprovalStore,
} from "./types";

/*
 * Escouade (#1492, case 3 de #1050) : la carte d'un envoi identique dit qu'il est déjà parti, ou
 * peut-être parti. Un envoi au retour incertain le disait au collègue IA, avec pour consigne de
 * vérifier avant de recommencer ; rien ne le disait à la personne quand une nouvelle carte du même
 * courriel arrivait. Sur le modèle du partage privé (#471, #511, #524 :
 * `withUsedBeforeWarning` de proactive/private-share.ts), décidé à chaque lecture de la carte.
 */

/** L'envoi de la messagerie, seul outil que lit ce module. */
export const ENVOI_DE_LA_MESSAGERIE = "messagerie/send_mail";

/**
 * Ce que la carte d'un envoi identique dit en plus, quand un même courriel autorisé une fois dans la
 * même conversation est parti : le serveur d'envoi l'a accepté pour au moins une adresse.
 */
export const COURRIEL_DEJA_PARTI =
  "Ce même courriel est déjà parti : vous l'avez autorisé dans cette conversation. L'autoriser de nouveau l'enverra une seconde fois.";

/**
 * Ce qu'elle dit quand l'envoi de ce même courriel est peut-être parti : l'accord a été pris par
 * l'envoi, et rien ne dit qu'il n'est pas parti (retour incertain, réponse perdue, envoi en cours).
 */
export const COURRIEL_PEUT_ETRE_PARTI =
  "Ce même courriel a peut-être déjà été envoyé : vous l'avez autorisé dans cette conversation. Vérifiez auprès d'un destinataire avant de l'autoriser de nouveau.";

/** Ce qu'il est advenu d'un envoi : parti, ou peut-être parti. */
export type EnvoiFait = "parti" | "peut-etre";

/**
 * Ce qu'a fait l'« Autoriser une fois » de cette demande d'envoi, ou `undefined` quand rien n'est
 * parti sur lui.
 *
 * Rien n'est parti quand l'accord n'a jamais été pris par l'envoi (`consumedAt` nul) : une demande
 * refusée, en attente, autorisée mais pas encore reprise, ou refusée à la reprise avant l'envoi. Ni
 * quand le reçu de l'envoi le prouve : `not_sent` (rien n'a été transmis) ou `rejected` (le serveur
 * a refusé toutes les adresses), lus comme la carte les lit (`reviewedMail`), sur les arguments de la
 * demande, que la carte d'un envoi montre en entier.
 *
 * Parti, quand le reçu dit `accepted` ou `partial`. Peut-être parti, dans tous les autres cas où
 * l'accord a été pris : un retour incertain (`uncertain`), une réponse perdue (`OUTCOME_UNKNOWN`), un
 * envoi pris dont le résultat n'est pas encore enregistré, ou un résultat sans reçu qui tienne. La
 * carte de cet envoi dit alors elle aussi « Envoi incertain » (`mailWords` de l'application).
 */
export function envoiFait(record: ApprovalRecord): EnvoiFait | undefined {
  if (record.decision !== "allow_once" || !record.consumedAt) return;
  // Une réponse perdue (`OUTCOME_UNKNOWN`) : `reviewedMail` rend `uncertain`, quel que soit le reçu.
  const issue = record.result
    ? reviewedMail(record, record.action.args)?.outcome
    : undefined;
  if (issue === "not_sent" || issue === "rejected") return;
  return issue === "accepted" || issue === "partial" ? "parti" : "peut-etre";
}

type DemandeLue = {
  id?: string;
  action: {
    toolRef: string;
    threadId: string;
    actionDigest?: string;
    args?: unknown;
    botId?: string;
    mailSender?: string;
  };
};

/**
 * #2169 : le même courriel (expéditeur, destinataires, objet, texte), que l'envoi soit rattaché ou non
 * au fil d'un courriel reçu. L'empreinte, elle, lit aussi ce rattachement.
 */
function memeCourriel(
  a: DemandeLue["action"],
  b: DemandeLue["action"],
): boolean {
  const de = ({ args, botId, mailSender }: DemandeLue["action"]) => {
    const { to, cc, subject, body } = (args ?? {}) as Record<string, unknown>;
    return JSON.stringify([botId, mailSender, to, cc ?? [], subject, body]);
  };
  return a.args !== undefined && b.args !== undefined && de(a) === de(b);
}

/**
 * Parmi `records`, ce qu'il est advenu d'un même courriel autorisé une fois dans la même
 * conversation : une autre demande d'envoi de même empreinte (mêmes arguments, même expéditeur, même
 * collègue IA : `actionDigest`), ou du même courriel répondu dans un autre fil ({@link memeCourriel}), dans la même conversation, dont l'accord a servi ({@link envoiFait}).
 * « Parti » l'emporte sur « peut-être parti ».
 */
export function envoiIdentique(
  request: DemandeLue,
  records: readonly ApprovalRecord[],
): EnvoiFait | undefined {
  if (
    request.action.toolRef !== ENVOI_DE_LA_MESSAGERIE ||
    !request.action.actionDigest
  )
    return;
  let vu: EnvoiFait | undefined;
  for (const record of records) {
    if (
      record.id === request.id ||
      record.action.toolRef !== ENVOI_DE_LA_MESSAGERIE ||
      (record.action.actionDigest !== request.action.actionDigest &&
        !memeCourriel(record.action, request.action)) ||
      record.action.threadId !== request.action.threadId
    )
      continue;
    const fait = envoiFait(record);
    if (fait === "parti") return fait;
    vu = fait ?? vu;
  }
  return vu;
}

/**
 * {@link envoiIdentique}, quel que soit le nombre de demandes ouvertes depuis l'envoi : parmi
 * `records`, les demandes que l'appelant a déjà lues (`list`, les 100 dernières de la personne), puis
 * parmi les « Autoriser une fois » du même courriel, dans la même conversation, que le magasin
 * retrouve par son index (`servedLike`, comme pour le partage privé, #524). `servedLike` ne rend que
 * les demandes qui ont une réponse (`result` non nul, store.ts) : un envoi pris dont le résultat
 * n'est pas encore enregistré n'est vu que parmi `records`.
 */
export async function envoiIdentiqueOuQueCeSoit(
  store: Pick<ApprovalStore, "servedLike">,
  ownerUserId: string,
  request: DemandeLue,
  records: readonly ApprovalRecord[],
): Promise<EnvoiFait | undefined> {
  const vu = envoiIdentique(request, records);
  const digest = request.action.actionDigest;
  if (
    vu === "parti" ||
    !store.servedLike ||
    request.action.toolRef !== ENVOI_DE_LA_MESSAGERIE ||
    !digest
  )
    return vu;
  const retrouve = envoiIdentique(
    request,
    await store.servedLike(ownerUserId, {
      toolRef: request.action.toolRef,
      actionDigest: digest,
      threadId: request.action.threadId,
      ...(request.id ? { exceptId: request.id } : {}),
    }),
  );
  return retrouve === "parti" ? retrouve : (vu ?? retrouve);
}

/**
 * La demande d'envoi telle que sa carte la montre maintenant. Une demande encore en attente dont un
 * même courriel est parti, ou peut-être parti ({@link envoiIdentiqueOuQueCeSoit}), porte la phrase
 * qui le dit et `readReasonFirst`. Rien n'est écrit : la demande garde ce qu'elle était, la lecture
 * le dit. La phrase s'ajoute à `reason`, et à `reasonMore` quand la raison a son identifiant, comme
 * celle des destinataires (`nommerDestinataires`, ./destinataires-ecrits.ts) : la carte française
 * montre alors la phrase de l'identifiant suivie de `reasonMore`.
 *
 * Slack et Teams n'autorisent déjà aucun envoi de la messagerie (`usesMailSender` dans
 * `notDecidedInChat`, delivery/opentag-agent.ts) : `readReasonFirst` ne change rien là-bas
 * aujourd'hui, il garde la carte fermée à la messagerie si cette garde changeait.
 */
export async function avecEnvoiIdentique<
  T extends {
    id?: string;
    status: string;
    action: {
      toolRef: string;
      threadId: string;
      actionDigest?: string;
      args?: unknown;
      botId?: string;
      mailSender?: string;
      policy?: ApprovalPolicyOutcome;
    };
  },
>(
  store: Pick<ApprovalStore, "servedLike">,
  ownerUserId: string,
  request: T,
  records: readonly ApprovalRecord[],
): Promise<T> {
  if (request.status !== "pending") return request;
  const fait = await envoiIdentiqueOuQueCeSoit(
    store,
    ownerUserId,
    request,
    records,
  );
  if (!fait) return request;
  const phrase =
    fait === "parti" ? COURRIEL_DEJA_PARTI : COURRIEL_PEUT_ETRE_PARTI;
  const policy = request.action.policy;
  return {
    ...request,
    action: {
      ...request.action,
      policy: policy
        ? {
            ...policy,
            reason: `${policy.reason} ${phrase}`,
            ...(policy.reasonId
              ? {
                  reasonMore: policy.reasonMore
                    ? `${policy.reasonMore} ${phrase}`
                    : phrase,
                }
              : {}),
            readReasonFirst: true,
          }
        : {
            behaviour: "ask",
            source: "safety",
            closed: true,
            reason: phrase,
            readReasonFirst: true,
          },
    },
  };
}
