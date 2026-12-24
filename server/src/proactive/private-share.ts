/**
 * Before a Bot shares something from its owner's private conversation or memory with other
 * people, the owner has to have allowed it.
 *
 * WHAT COUNTS. Any send whose audience includes someone other than the owner: a Slack or channel
 * post others can read, a group conversation, a handoff to another person's Bot. Content that came
 * only from a conversation those same people are already in is not private to the owner and passes.
 * Everything else is treated as private, because a sender cannot prove otherwise.
 *
 * WHERE PERMISSION LIVES. In the existing approvals ledger, always on, regardless of the owner's
 * general approvals switch: this is a check dots makes unconditionally. "Allow once" covers the same
 * content to the same audience in the same conversation for thirty minutes, so the Bot's retry after
 * an approval passes instead of asking again. A saved "always" rule for this Bot and this audience
 * still lets the share through (see `audienceScope`), unless a stricter rule is about this share.
 *
 * Escouade (#174) : LA CARTE EST FERMÉE ({@link PRIVATE_SHARE_POLICY}). Elle n'offre que
 * « Autoriser une fois » et « Refuser », jamais « Toujours ici » ni « Pour cette conversation » : la
 * personne doit voir chaque partage d'un contenu privé avant de l'autoriser, et une réponse durable
 * autoriserait d'avance des contenus qu'elle n'a pas lus. Fermée, la carte n'arrive dans Slack ou
 * Teams que si elle y montre tout ce qui partirait (`approvalCard` dans delivery/opentag-agent.ts,
 * qui envoie sinon un message renvoyant à Escouade ; `decideFromCard` refuse encore une carte plus
 * ancienne). Pour que ce contrôle voie un texte coupé, l'aperçu est celui des
 * validations (`approvalPreview`), qui marque sa coupe, et non plus un texte coupé d'avance à 280
 * caractères, qui passait pour entier. Une règle « Agir sans demander » (`allow`) déjà enregistrée
 * pour ce public laisse encore passer le partage, si aucune règle plus stricte ne le vise et tant que
 * l'administrateur laisse les règles personnelles actives ; la personne la retire dans
 * Paramètres → Validations. Le contrôle ne voit que les partages qu'on lui soumet : un groupe, un
 * passage de relais, un envoi par application que la politique ne reconnaît pas comme un envoi. Un
 * envoi reconnu passe par la porte des validations et sa carte d'envoi (plugins/plugin-store/calls.ts).
 * Preuves : `delivery-routes.test.ts` (Slack) et
 * `partage-prive-ferme.integration.test.ts` (la base), mutants dans `scripts/mutants-vigilance.ts`.
 *
 * Escouade (#217) : UN PARTAGE QUE LA CARTE NE MONTRERAIT PAS EN ENTIER EST REFUSÉ AVANT ELLE. Un
 * texte plus long que l'aperçu des validations, ou dont l'aperçu masque ce qui ressemble à un secret,
 * partirait en entier et en clair si la personne autorisait ce qu'elle n'a pas pu lire. Le contrôle le
 * refuse donc sans ouvrir de carte ({@link privateShareNotShownWhole}), comme `notShownWholeRefusal`
 * (approvals/always-ask.ts) pour un document visible d'autres dès sa création. Le collègue IA apprend
 * pourquoi et ce que la personne peut faire ; le registre garde la raison (`approval.evaluated`, par
 * `recordDecision`), jamais le contenu. Le refus vaut aussi devant la carte d'une tâche
 * (`gatedNext`), qui montre le même aperçu coupé et masqué. Seul un partage que rien ne soumet à la
 * personne ne le rencontre pas : un public qui a déjà tout lu, ou une règle « Agir sans demander »,
 * délégation explicite qu'elle retire dans Paramètres.
 *
 * Escouade (#232) : LES AUTRES ARGUMENTS D'UN ENVOI PAR APPLICATION CONNECTÉE. Quand la porte des
 * validations voit l'appel ensuite (`gatedNext`), sa carte, celle d'une tâche comprise, montre
 * l'aperçu de tous les arguments (`shownArgs`), pas seulement le texte que lit `shareTargetOf`. Un
 * appel dont un argument y serait coupé ou masqué est refusé de la même façon, raison `arguments`.
 * Dans une conversation de groupe, une réponse trop longue n'est pas à raccourcir : le refus invite
 * à l'envoyer en plusieurs messages plus courts, chacun montré en entier sur sa carte. Escouade
 * (#610) : une question (`ask_person`) trop longue, elle, se repose plus courte, en une fois.
 *
 * Escouade (#232, point 2, tranché le 7 décembre 2026) : UN SECRET EST REFUSÉ AVANT TOUTE RÈGLE. Un
 * texte, ou un argument d'un appel avec `gatedNext`, que l'aperçu masquerait est refusé avant même
 * une règle « Agir sans demander » : la carte de la porte s'ouvrirait ensuite et le masquerait. Une
 * telle règle ne laisse plus passer qu'un texte long. Au registre, la portée et la cible passent par
 * le masquage de l'aperçu (`maskSecretsInText`).
 *
 * OUTCOMES. `allowed`; `denied` (the person said no); or `pending`, where the caller must not send
 * and either throws the returned suspension (headless turns wait and resume on the decision) or
 * answers the model with the message.
 */
import { createHash } from "node:crypto";
import {
  APPROVAL_CARD_DEPTH,
  APPROVAL_CARD_ENTRIES,
} from "@openbot/shared/approval-card-limits";
import {
  PRIVATE_SHARE_ALREADY_SENT,
  PRIVATE_SHARE_MAYBE_SENT,
} from "@openbot/shared/approval-outcomes";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { strictestRule } from "../approvals/policy";
import type { AuditEventInput } from "../audit";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalContinuation,
  type ApprovalPolicyOutcome,
  type ApprovalRecord,
  type ApprovalStore,
  approvalAction,
  approvalPreview,
  currentApprovalContext,
  hidesSecret,
  maskSecretsInText,
  shownWhole,
} from "../approvals/types";

export const PRIVATE_SHARE_TOOL_REF = "openbot/share_private_information";
export const PRIVATE_SHARE_EFFECT = "share_private";
const ONCE_WINDOW_MS = 30 * 60_000;
/**
 * Escouade (#458) : ce que la reprise d'un partage autorisé rend au collègue IA, validations coupées
 * (`approvals/execute.ts`). Cette réponse, telle quelle, rend l'« Autoriser une fois » utilisable par
 * un envoi, un seul : le renvoi qu'elle demande, ou le même appel rejoué. Une reprise qui a rendu
 * autre chose (une erreur, un relais déjà parti) ne laisse plus rien partir sur cet accord. Si la
 * phrase change ici, elle change pour les deux : jamais une de plus, au pire une carte de plus.
 */
export const PRIVATE_SHARE_SEND_AGAIN =
  "The person allowed this share. Send it again now, unchanged.";
/**
 * Escouade (#458) : un partage déjà parti sur son accord, que le rejeu ne refait pas. Escouade (#471) :
 * dit seulement quand le départ est sûr, c'est-à-dire quand la reprise de l'accord a fait partir le
 * relais elle-même (#409) et l'a rendu dans sa réponse. Escouade (#511, point 6) : la phrase vit dans
 * `shared/approval-outcomes.ts`, où le fil la reconnaît et la dit à la personne.
 */
const ALREADY_SENT = PRIVATE_SHARE_ALREADY_SENT;
/**
 * Escouade (#471) : PEUT-ÊTRE PARTI. L'accord à usage unique est inscrit au nom d'un appel avant que
 * cet appel envoie (`useOnce`), pour qu'aucun autre ne parte dessus ; ce qu'il est advenu de l'envoi
 * ensuite, le contrôle ne le sait pas : le bureau des relais, la route d'une question ou
 * l'application ont pu tomber avant, pendant ou après. Le collègue IA lit donc « peut-être », jamais
 * « déjà parti » ni « non envoyé », et rien ne repart sur cet accord.
 */
const MAYBE_SENT = PRIVATE_SHARE_MAYBE_SENT;
/**
 * Escouade (#471) : ce que la carte d'un envoi identique dit en plus à la personne, quand l'« Autoriser
 * une fois » d'un même contenu, aux mêmes destinataires, dans la même conversation, a déjà servi à un
 * autre appel. Par exemple le renvoi que demande la reprise, quand l'appel d'origine, rejoué, a pris
 * l'accord avant lui. Cet envoi est parti, ou peut-être parti : la carte le dit, pour que la personne ne
 * l'autorise pas une seconde fois sans le savoir. La carte de Slack ou de Teams ne montre pas la
 * raison : une telle carte ne s'y autorise pas (`readReasonFirst`), la messagerie renvoie vers
 * Escouade. Escouade (#511, point 3) : décidé à chaque lecture de la carte, pas seulement à son
 * ouverture ({@link withUsedBeforeWarning}).
 */
export const PRIVATE_SHARE_USED_BEFORE =
  "Ce même contenu a peut-être déjà été envoyé aux mêmes destinataires, dans cette conversation, sur un accord que vous avez donné. L'autoriser ici le fera partir, peut-être une seconde fois.";

/**
 * Escouade (#174) : pourquoi la carte d'un partage privé demande, et qu'elle est fermée. Une
 * exigence intégrée (`safety`), comme les autres actions qui demandent à chaque fois : ni
 * l'interrupteur « Demander avant les modifications » ni une nouvelle règle personnelle ne retirent
 * une demande en attente (`withdrawAllowed` et `setPreferences` dans approvals/service.ts).
 */
export const PRIVATE_SHARE_POLICY = {
  behaviour: "ask",
  source: "safety",
  kind: "sharing",
  closed: true,
  reason:
    "Partager une information privée avec d'autres personnes vous est soumis à chaque fois que vos règles ne l'autorisent pas, avec ce qui serait partagé et à qui.",
} as const satisfies ApprovalPolicyOutcome;

/**
 * Escouade (#217) : pourquoi la carte d'un partage privé ne montrerait pas ce texte en entier, ou
 * `null` quand elle le montrerait tel quel. `masked` : l'aperçu remplace une partie du texte, ce qui
 * ressemble à un mot de passe, une clé ou un jeton (`password=…`, `Bearer …`), où qu'il soit, même
 * au-delà de la coupe (#232). `cut` : plus long que l'aperçu des validations
 * (`APPROVAL_PREVIEW_CHARS`).
 */
export function privateShareNotShownWhole(
  content: string,
): "cut" | "masked" | null {
  if (hidesSecret(content)) return "masked";
  if (content.length > APPROVAL_PREVIEW_CHARS) return "cut";
  return null;
}

/**
 * Escouade (#217) : la raison gardée au registre pour chaque refus avant la carte, sans le contenu.
 * Escouade (#232) : `arguments`, un autre argument de l'appel que la carte de la porte des
 * validations, qui montre tous les arguments, couperait ou masquerait.
 */
export const PRIVATE_SHARE_NOT_SHOWN_REASONS = {
  cut: `Partage d'une information privée refusé avant la carte : le texte dépasse les ${APPROVAL_PREVIEW_CHARS} caractères que la carte montre, et la personne l'aurait autorisé sans le lire en entier.`,
  masked:
    "Partage d'une information privée refusé avant la carte : le texte contient ce qui ressemble à un mot de passe, une clé ou un jeton, que la carte masque, et qui serait parti en clair.",
  arguments:
    "Partage d'une information privée refusé avant la carte : un argument de l'appel, hors du texte partagé, serait coupé ou masqué sur la carte qui montre l'appel, et serait parti en entier et en clair.",
} as const;

/** Escouade (#232) : pourquoi la carte ne montrerait pas en entier ce qui partirait. */
type NotShownWhy = keyof typeof PRIVATE_SHARE_NOT_SHOWN_REASONS;

/**
 * Escouade (#610) : ce que lit le collègue IA d'une question (`ask_person`) plus longue que la carte,
 * dans un groupe comme ailleurs. Elle ne se découpe pas, à la différence d'une réponse (#232) : chaque
 * morceau serait une question à part, et la même question reposée dans le même run avec d'autres
 * décisions ne les ferait pas partir (la route la retrouve à sa clé et garde la première,
 * agents/coordination-wiring.ts), alors que le collègue IA la croirait posée en entier. Le refus
 * donne la limite, que la question, son pourquoi et ses décisions partagent, et demande de la reposer
 * plus courte, une fois. La description de l'outil donne la même limite (`escalationTool`).
 */
export const QUESTION_TOO_LONG = `Do not split it up: ask it again, once and shorter, so that the question, its why and its decisions together come to ${APPROVAL_PREVIEW_CHARS} characters or fewer, without any password, key or token. Keep only what the person needs to decide.`;

/**
 * Escouade (#217) : ce que le collègue IA apprend du refus, et ce que la personne peut faire.
 *
 * Escouade (#232) : dans une conversation de groupe, une réponse trop longue n'a pas à être
 * raccourcie. Le message invite à l'envoyer en plusieurs messages plus courts : chacun passe par ce
 * contrôle, ouvre sa carte et s'y montre en entier, et rien n'est perdu. Un secret masqué reste
 * refusé de la même façon partout : le découper ne le montrerait pas mieux.
 *
 * Escouade (#610) : une question trop longue, elle, se raccourcit ({@link QUESTION_TOO_LONG}), même
 * dans un groupe. Le reste du message ne change pas.
 */
function notShownWholeMessage(
  why: NotShownWhy,
  audience: ShareAudience,
  scope: string,
  question?: true,
) {
  const because =
    why === "cut"
      ? `it is longer than the ${APPROVAL_PREVIEW_CHARS} characters the approval card shows`
      : why === "masked"
        ? "it contains something that looks like a password, a key or a token (such as password=… or Bearer …), which the approval card hides"
        : `the approval card shows every argument of this call, and one of them, besides the text being shared, would be cut or hidden there (a text longer than ${APPROVAL_PREVIEW_CHARS} characters, more than ${APPROVAL_CARD_ENTRIES} fields or list entries, anything nested more than ${APPROVAL_CARD_DEPTH} levels deep, or something that looks like a password, a key or a token)`;
  const instead =
    why === "cut" && audience.kind === "group"
      ? `In a group conversation, do not shorten it: send it as several shorter messages instead, one part after another, each of ${APPROVAL_PREVIEW_CHARS} characters or fewer and without any password, key or token. Each message is put to the person on its own card and shown whole there, so nothing is lost. Tell the person why.`
      : why === "arguments"
        ? `To share it this way, call the tool again with arguments the card can show whole: leave any password, key or token out of every argument, keep each text to ${APPROVAL_PREVIEW_CHARS} characters or fewer, and nest nothing more than ${APPROVAL_CARD_DEPTH} levels deep. Tell the person why, and that they can share it themselves if they want to.`
        : `To share it this way, write a version of ${APPROVAL_PREVIEW_CHARS} characters or fewer that leaves out any password, key or token, and send that instead. Tell the person why, and that they can share the full text themselves if they want to.`;
  return `Refused before asking the person: sharing private information with ${audience.label ?? scope} needs the person to read all of it on the approval card, and ${because}. Nothing was sent and no card was shown. ${why === "cut" && question ? QUESTION_TOO_LONG : instead}`;
}

export type ShareAudience = {
  /** Where it is going. Named in the approval the person sees. */
  kind: "slack_channel" | "channel" | "group" | "handoff" | "external";
  /** A stable id for where it is going: a Slack channel id, a group id, a person id. */
  id: string;
  /** Everyone who will be able to read it, as user ids where known. */
  recipientUserIds: readonly string[];
  /** Human label, e.g. "#design" or "Priya's Bot". */
  label?: string;
};

export type PrivateShareInput = {
  ownerUserId: string;
  botId: string;
  audience: ShareAudience;
  /**
   * The text about to be sent. The approval's arguments carry only a digest and a redacted preview.
   * Escouade (#174) : the request still stores the run's continuation (`approvalAction`), whose
   * messages and tool arguments can hold this text in full; the preview hides it from display only.
   */
  content: string;
  /**
   * Where the content came from. `shared_conversation` with `sharedWithUserIds` naming the same
   * audience is the only origin that skips the check.
   */
  origin:
    | { kind: "private_conversation" | "memory" | "unknown" }
    | { kind: "shared_conversation"; sharedWithUserIds: readonly string[] };
  /** The run and tool call this send belongs to; defaults to the current approval context. */
  continuation?: ApprovalContinuation;
  /**
   * The caller puts this exact send, with what it sends, to the approval gate next. Only a connector
   * call does (plugins/plugin-store/calls.ts). In a task's conversation that gate asks about every
   * send, so this check leaves the asking to it rather than ask the person twice about one send.
   */
  gatedNext?: true;
  /**
   * Escouade (#232) : with `gatedNext`, every argument of the call the gate is asked about next. Its
   * card shows all of them (`approvalPreview`), not only the `content` read from some of them, so a
   * call whose arguments the card would cut or mask is refused here, before it, as `content` is.
   */
  shownArgs?: Record<string, unknown>;
  /**
   * Escouade (#399) : la ligne que le registre garde si la personne refuse ce partage à sa carte,
   * construite par le code qui allait l'envoyer, pour que le refus se lise comme ses autres refus,
   * dans la vue « Refusés ». Elle part avec la demande (`declined` des validations) : le magasin
   * l'écrit avec la décision, dans la même transaction, une seule fois. Ni le contenu partagé, ni
   * rien de la conversation : seulement ce qui nomme l'action refusée. Hors de l'empreinte, comme
   * tout `declined`.
   */
  declined?: AuditEventInput;
  /**
   * Escouade (#409) : l'accord déjà donné à ce même appel, quand ce partage est contrôlé à son
   * exécution. Seul l'outil de relais le passe (`handoff-tool.ts`) : validations activées, la
   * personne a autorisé le relais à sa carte, et sa reprise arrive ici. La clé de l'appel
   * (`runId`, `toolCallId`) est prise par cet accord : la demande du partage prend la sienne
   * ({@link PRIVATE_SHARE_CALL_SUFFIX}), avec sa propre empreinte, et nomme cet accord pour que sa
   * reprise fasse partir le relais (`actionRetenue` des validations).
   */
  actionRetenue?: { approvalId: string; actionDigest: string };
  /**
   * Escouade (#942) : l'accord de ce partage même, en cours d'exécution : c'est lui qui fait partir
   * l'envoi, sans renvoi. Seuls la question et le relais d'un collègue IA appelé en relais le passent
   * (`apresAccord`, agents/handoff-tool.ts). Il ne vaut que pour la demande de ce même appel, à la
   * même empreinte : un public ou un contenu changé depuis est redemandé, donc refusé.
   */
  accordExecute?: string;
  /**
   * Escouade (#610) : ce qui part est une question (`ask_person`, agents/handoff-tool.ts), pas une
   * réponse. Plus longue que la carte, elle est refusée comme tout partage, et le refus lui demande
   * de se reposer plus courte, sans l'inviter à se découper ({@link QUESTION_TOO_LONG}). Ni le
   * contrôle, ni la carte, ni l'empreinte ne changent.
   */
  question?: true;
};

/**
 * Escouade (#409) : la clé d'une demande de partage privé faite à l'exécution d'un accord sur le même
 * appel : l'identifiant de l'appel, suivi de ceci. Sans elle, `store.open` retrouvait la demande de
 * l'accord, d'une autre empreinte, et levait « The approved action has changed. » : le relais ne
 * partait jamais. La même clé à chaque passage, pour qu'un même appel retrouve sa demande.
 */
export const PRIVATE_SHARE_CALL_SUFFIX = "#partage-prive";

/** Escouade (#441) : les refus du partage privé que le propriétaire n'a pas donnés. */
export type PrivateShareDenial =
  | "not_shown_whole"
  | "no_run"
  | "withdrawn"
  | "not_carried_out";

export type PrivateShareVerdict =
  | {
      status: "allowed";
      reason: string;
      /**
       * Escouade (#511, point 1) : l'« Autoriser une fois » que cet envoi vient de prendre
       * (`useOnce`). Il ne servira plus : si l'envoi tombe ensuite, rien ne repart, et l'appelant
       * l'inscrit au registre et le dit au propriétaire.
       */
      claimed?: { approvalId: string };
    }
  | {
      status: "denied";
      message: string;
      /**
       * Pourquoi, quand ce n'est pas le propriétaire qui a refusé : absent seulement pour son refus.
       * - `not_shown_whole` (#217) : refusé avant toute carte, qui ne montrerait pas le texte en
       *   entier ;
       * - `no_run` (#441) : aucun tour où lui demander ;
       * - `withdrawn` (#441) : la demande a été retirée avant qu'il réponde ;
       * - `not_carried_out` (#441) : il l'avait autorisé, mais son accord n'a pas pu servir (sa
       *   reprise a échoué, ou l'accord ne pouvait plus servir, #458).
       */
      refusal?: PrivateShareDenial;
    }
  | {
      status: "pending";
      approvalId: string;
      message: string;
      suspension: HeadlessToolSuspension;
      /**
       * Escouade (#471) : la personne a déjà autorisé ce partage, et il attend la reprise de son
       * accord pour partir. Le collègue IA ne lui dit pas qu'il attend sa permission.
       */
      alreadyAllowed?: true;
    }
  | {
      /**
       * Escouade (#458) : déjà parti, une fois, sur l'accord du propriétaire, par cet appel ou par
       * un appel identique : rien ne repart. Ni un refus (le registre n'écrit jamais « refusé » pour
       * un contenu parti), ni une attente. Escouade (#471) : ou peut-être parti, quand l'accord a servi
       * à un appel dont on ne sait pas si l'envoi a abouti ; le message le dit. Escouade (#524,
       * point 7) : l'une des deux phrases, rien d'autre (`PrivateShareSentError`).
       */
      status: "sent";
      message: PrivateShareSentPhrase;
    };

/**
 * Escouade (#524, point 7) : les deux seules phrases d'un partage que le contrôle ne refait pas.
 * Le fil les reconnaît en toutes lettres (`notSentAgain`, `shared/approval-outcomes.ts`) et les dit
 * « non exécutées » : une autre phrase serait dessinée comme un résultat d'outil.
 */
export type PrivateShareSentPhrase =
  | typeof PRIVATE_SHARE_ALREADY_SENT
  | typeof PRIVATE_SHARE_MAYBE_SENT;

/**
 * What a permission is for. A group or channel's people can change (any member can add someone), so
 * its scope names who was in it when the owner answered: a person added later is not covered by an
 * "always allow" given before they joined, and the owner is asked again.
 */
function audienceScope(audience: ShareAudience) {
  const where = `${audience.kind}:${audience.id}`;
  if (audience.kind !== "group" && audience.kind !== "channel") return where;
  const people = [...new Set(audience.recipientUserIds)].sort();
  const members = createHash("sha256")
    .update(people.join("\n"))
    .digest("hex")
    .slice(0, 16);
  return `${where}:members:${members}`;
}

export function sharesWithOthers(input: PrivateShareInput) {
  return (
    input.audience.recipientUserIds.some((id) => id !== input.ownerUserId) ||
    input.audience.kind === "external"
  );
}

/**
 * Escouade (#432) : SEULE UNE DEMANDE ACCORDÉE VAUT ACCORD. Une demande close sans accord ne le vaut
 * jamais : refusée par le propriétaire (`deny`, avant comme après sa reprise, qui la passe à
 * `completed`), retirée sans décision (`null`, `withdrawPending`), ou toute autre réponse. Avant, toute
 * demande qui n'était plus `pending` laissait partir le partage : refusée puis reprise, le même appel
 * rejoué partait. La liste est explicite, pour qu'une réponse ajoutée plus tard ferme aussi.
 */
const ALLOWING_DECISIONS: ReadonlySet<string> = new Set([
  "allow_once",
  "allow_conversation",
  "allow_always",
]);
function allows(record: ApprovalRecord): boolean {
  return record.decision !== null && ALLOWING_DECISIONS.has(record.decision);
}
/** Escouade (#432) : le refus d'une demande close sans accord, pour ce même appel rejoué. */
function notAllowed(record: ApprovalRecord): PrivateShareVerdict {
  return {
    status: "denied",
    message:
      record.decision === "deny"
        ? "You declined sharing this with them. It was not sent."
        : "This share was not allowed: its request was closed before anyone allowed it. It was not sent.",
    // Escouade (#441) : retirée sans réponse, personne n'a refusé.
    ...(record.decision === null ? { refusal: "withdrawn" as const } : {}),
  };
}
/**
 * Escouade (#458) : UN « AUTORISER UNE FOIS » FAIT PARTIR UN ENVOI, UNE FOIS. Validations coupées, il
 * ne sert qu'une fois sa reprise passée, qui a rendu `PRIVATE_SHARE_SEND_AGAIN` : avant, l'envoi attend
 * cette reprise ; après une autre réponse (une erreur, un relais déjà parti à la reprise même), il ne
 * sert plus. Le premier appel qui l'utilise, le renvoi demandé ou le même appel rejoué, est inscrit
 * sur la demande (`useOnce`) ; aucun autre ne part sur cet accord.
 */
function usableOnce(record: ApprovalRecord): boolean {
  return (
    record.decision === "allow_once" &&
    record.result?.content === PRIVATE_SHARE_SEND_AGAIN
  );
}
function sameCall(
  by: { runId: string; toolCallId: string } | undefined,
  call: { runId: string; toolCallId: string },
): boolean {
  return by?.runId === call.runId && by.toolCallId === call.toolCallId;
}

/**
 * Escouade (#511, points 3 et 7) : l'« Autoriser une fois » de cette demande a servi à un envoi. Pris
 * par un appel (#458), qui est parti ou peut-être parti (#471) ; ou repris en faisant partir le relais
 * lui-même (#409) : sa reprise a rendu autre chose que le renvoi, sans erreur. Une reprise en échec,
 * ou un accord pas encore repris ni pris, n'a rien fait partir.
 */
function aServi(record: ApprovalRecord): boolean {
  if (record.decision !== "allow_once" || !record.result) return false;
  if (record.result.error !== undefined) return false;
  if (usableOnce(record)) return record.action.accordUtilisePar !== undefined;
  return true;
}

/**
 * Escouade (#511, points 3 et 7) : UN MÊME CONTENU A PEUT-ÊTRE DÉJÀ ÉTÉ ENVOYÉ. Vrai quand, dans la
 * même conversation, une autre demande du même partage (même contenu, même public : même empreinte) a
 * un accord qui a servi ({@link aServi}). Lu à l'ouverture d'une carte, et à chaque lecture d'une carte
 * en attente : par la carte d'Escouade (`inbox` des validations) et par la messagerie, à la carte
 * comme à la décision (`approvalCard` et `decideFromCard` de delivery/opentag-agent.ts). Une carte
 * ouverte avant qu'un envoi identique parte avertit donc dès qu'il est parti, et ne s'autorise plus
 * depuis Slack ou Teams. Parmi les demandes `records` ; {@link privateShareUsedBeforeAnywhere} y ajoute
 * celles que le magasin retrouve au-delà (#524, point 4).
 */
export function privateShareUsedBefore(
  request: {
    id?: string;
    action: { toolRef: string; threadId: string; actionDigest?: string };
  },
  records: readonly ApprovalRecord[],
): boolean {
  if (
    request.action.toolRef !== PRIVATE_SHARE_TOOL_REF ||
    !request.action.actionDigest
  )
    return false;
  return records.some(
    (record) =>
      record.id !== request.id &&
      record.action.toolRef === PRIVATE_SHARE_TOOL_REF &&
      record.action.actionDigest === request.action.actionDigest &&
      record.action.threadId === request.action.threadId &&
      aServi(record),
  );
}

/** Escouade (#471, #511) : la politique d'une carte qui avertit, à lire avant de décider. */
function warnedPolicy(policy: ApprovalPolicyOutcome): ApprovalPolicyOutcome {
  return {
    ...policy,
    reason: `${policy.reason} ${PRIVATE_SHARE_USED_BEFORE}`,
    readReasonFirst: true,
  };
}

/**
 * Escouade (#524, point 4) : {@link privateShareUsedBefore}, quel que soit le nombre de demandes
 * ouvertes depuis l'envoi. D'abord parmi `records`, les demandes que l'appelant a déjà lues (`list`,
 * les 100 dernières de la personne) ; sinon parmi les « Autoriser une fois » du même contenu, dans la
 * même conversation, que le magasin retrouve par son index (`servedLike`). Avant, un envoi parti
 * sortait de l'avertissement dès que les collègues IA de la personne ouvraient 100 autres demandes :
 * la carte d'un envoi identique ne le disait plus, et s'autorisait de nouveau depuis Slack ou Teams.
 */
export async function privateShareUsedBeforeAnywhere(
  store: Pick<ApprovalStore, "servedLike">,
  ownerUserId: string,
  request: {
    id?: string;
    action: { toolRef: string; threadId: string; actionDigest?: string };
  },
  records: readonly ApprovalRecord[],
): Promise<boolean> {
  if (privateShareUsedBefore(request, records)) return true;
  const digest = request.action.actionDigest;
  if (
    !store.servedLike ||
    request.action.toolRef !== PRIVATE_SHARE_TOOL_REF ||
    !digest
  )
    return false;
  const alike = await store.servedLike(ownerUserId, {
    toolRef: request.action.toolRef,
    actionDigest: digest,
    threadId: request.action.threadId,
    ...(request.id ? { exceptId: request.id } : {}),
  });
  return privateShareUsedBefore(request, alike);
}

/**
 * Escouade (#511, point 3) : la demande telle que sa carte la montre maintenant. Une demande de
 * partage privé encore en attente, dont un même contenu a peut-être déjà été envoyé
 * ({@link privateShareUsedBeforeAnywhere}), porte l'avertissement et `readReasonFirst`, même si elle
 * n'avertissait pas à son ouverture. Rien n'est écrit : la demande garde ce qu'elle était, la lecture
 * le dit. Escouade (#524, point 4) : au-delà des 100 dernières demandes, par le magasin.
 */
export async function withUsedBeforeWarning<
  T extends {
    id?: string;
    status: string;
    action: {
      toolRef: string;
      threadId: string;
      actionDigest?: string;
      policy?: ApprovalPolicyOutcome;
    };
  },
>(
  store: Pick<ApprovalStore, "servedLike">,
  ownerUserId: string,
  request: T,
  records: readonly ApprovalRecord[],
): Promise<T> {
  if (
    request.status !== "pending" ||
    request.action.policy?.readReasonFirst === true ||
    !(await privateShareUsedBeforeAnywhere(
      store,
      ownerUserId,
      request,
      records,
    ))
  )
    return request;
  return {
    ...request,
    action: {
      ...request.action,
      policy: warnedPolicy(request.action.policy ?? PRIVATE_SHARE_POLICY),
    },
  };
}

export function createPrivateShareCheck(deps: {
  approvals: Pick<
    ApprovalStore,
    | "open"
    | "list"
    | "rules"
    | "asksEveryChange"
    | "policy"
    | "useOnce"
    | "servedLike"
  >;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  return async function checkPrivateShare(
    input: PrivateShareInput,
  ): Promise<PrivateShareVerdict> {
    if (!sharesWithOthers(input))
      return { status: "allowed", reason: "Only the owner can read it." };
    if (input.origin.kind === "shared_conversation") {
      const shared = new Set(input.origin.sharedWithUserIds);
      if (
        input.audience.kind !== "external" &&
        input.audience.recipientUserIds.every(
          (id) => id === input.ownerUserId || shared.has(id),
        )
      )
        return {
          status: "allowed",
          reason: "Everyone it goes to was already in the conversation.",
        };
    }
    const scope = audienceScope(input.audience);
    /*
     * Le refus avant la carte, avec sa ligne au registre : la raison, le public et l'appel, jamais le
     * texte. Escouade (#232) : le public passe par le masquage de l'aperçu, car il est bâti sur les
     * destinataires d'un appel, et un secret glissé dans un destinataire n'a pas à rester au registre.
     */
    const refuseNotShown = async (
      why: NotShownWhy,
      continuation: ApprovalContinuation | undefined,
    ): Promise<PrivateShareVerdict> => {
      await deps.approvals.policy?.recordDecision({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        toolRef: PRIVATE_SHARE_TOOL_REF,
        effect: PRIVATE_SHARE_EFFECT,
        scope: maskSecretsInText(scope),
        outcome: {
          behaviour: "deny",
          source: "safety",
          kind: "sharing",
          reason: PRIVATE_SHARE_NOT_SHOWN_REASONS[why],
        },
        target: {
          kind: input.audience.kind,
          id: maskSecretsInText(input.audience.id),
        },
        ...(continuation?.initiator
          ? { initiator: continuation.initiator }
          : {}),
        ...(continuation?.runId && continuation.toolCallId
          ? {
              call: {
                runId: continuation.runId,
                toolCallId: continuation.toolCallId,
              },
            }
          : {}),
      });
      return {
        status: "denied",
        message: notShownWholeMessage(
          why,
          input.audience,
          maskSecretsInText(scope),
          input.question,
        ),
        refusal: "not_shown_whole",
      };
    };
    /*
     * Escouade (#232, point 2, tranché le 7 décembre 2026) : un secret que la carte masquerait est
     * refusé avant toute règle, même une règle « Agir sans demander » exacte. Dans le texte, ou, quand
     * la porte des validations voit l'appel ensuite (`gatedNext`), dans un autre argument : sa carte,
     * celle d'une tâche comprise, s'ouvrirait après la règle et le masquerait, et « Autoriser une
     * fois » l'enverrait en clair. Seul un texte long reste laissé à une telle règle, qui ne cache
     * aucun secret.
     */
    const hidden: NotShownWhy | null =
      privateShareNotShownWhole(input.content) === "masked"
        ? "masked"
        : input.gatedNext && input.shownArgs && hidesSecret(input.shownArgs)
          ? "arguments"
          : null;
    if (hidden)
      return refuseNotShown(
        hidden,
        input.continuation ?? currentApprovalContext(),
      );
    /*
     * Escouade (#174) : une règle personnelle « Agir sans demander » (`allow`) écrite pour ce collègue
     * IA et exactement ce public laisse passer le partage, et elle seule : l'égalité exacte, jamais un
     * glob, car une règle `allow` en `*` laisserait passer tout partage. Encore faut-il qu'aucune
     * règle qui vise ce partage ne soit plus stricte, comme partout ailleurs (`strictestRule` de
     * approvals/policy.ts) : une règle d'équipe ou personnelle qui demande, qui laisse la main ou qui
     * n'agit que si c'est déjà autorisé, globs compris, et même une seconde ligne exacte pour le même
     * public. Le genre `sharing` n'est pas passé à `strictestRule` : les anciennes règles « Toujours
     * ici » n'en portent pas, et `reachesKind` les écarterait. Quand l'administrateur a désactivé les
     * règles personnelles, aucune n'est lue, comme dans `decideAction`.
     */
    const settings = await deps.approvals.policy?.teamSettings();
    const personal =
      (settings?.customRulesEnabled ?? true)
        ? (await deps.approvals.rules(input.ownerUserId)).filter(
            (rule) => !rule.revokedAt,
          )
        : [];
    const team = ((await deps.approvals.policy?.teamRules()) ?? []).filter(
      (rule) => !rule.revokedAt,
    );
    const exactAllow = personal.some(
      (rule) =>
        rule.behaviour === "allow" &&
        rule.botId === input.botId &&
        rule.toolRef === PRIVATE_SHARE_TOOL_REF &&
        rule.effect === PRIVATE_SHARE_EFFECT &&
        rule.scope === scope,
    );
    if (
      exactAllow &&
      strictestRule(
        {
          actorId: input.ownerUserId,
          botId: input.botId,
          toolRef: PRIVATE_SHARE_TOOL_REF,
          effect: PRIVATE_SHARE_EFFECT,
          scope,
          args: {},
        },
        team,
        personal,
      )?.rule.behaviour === "allow"
    )
      return { status: "allowed", reason: "You always allow this." };

    const continuation = input.continuation ?? currentApprovalContext();
    if (!continuation)
      return {
        status: "denied",
        message:
          "Sharing private information with other people needs your permission, and this send is not part of a run that can ask. It was not sent.",
        // Escouade (#441) : personne n'a refusé, personne ne pouvait être demandé.
        refusal: "no_run",
      };
    /*
     * Escouade (#217) : la carte ne montrerait pas ce texte en entier. Refusé ici, avant elle, avant
     * la carte d'une tâche (`gatedNext`, plus bas), qui montre le même aperçu coupé et masqué, et
     * avant de chercher un « Autoriser une fois » déjà donné : la personne n'autorise jamais ce
     * qu'elle n'a pas pu lire. Au registre, la raison et le public, jamais le texte.
     */
    const notShown = privateShareNotShownWhole(input.content);
    /*
     * Escouade (#232) : la carte de la porte des validations, celle d'une tâche comprise, montre
     * l'aperçu de tous les arguments de l'appel, pas seulement du texte lu par `shareTargetOf`. Un
     * secret ou un long texte placé dans un autre champ (`page_id: "r-1 Bearer …"`) y serait masqué
     * ou coupé, puis partirait en clair sur « Autoriser une fois ». Refusé ici de la même façon, comme
     * `notShownWholeRefusal` (approvals/always-ask.ts) pour les arguments d'un appel toujours soumis.
     */
    const refusedFor: NotShownWhy | null =
      notShown ??
      (input.gatedNext && input.shownArgs && !shownWhole(input.shownArgs)
        ? "arguments"
        : null);
    if (refusedFor) return refuseNotShown(refusedFor, continuation);
    /*
     * ONE ASK FOR ONE SEND IN A TASK. A task started from a check-in asks before every send, with
     * the send's own content on the card (`TASK_ASKS` in approvals/service.ts), so the person's
     * Allow once there is their permission to share exactly that. Asking here as well put two cards
     * in front of them for one reply, the first of them offering an "Always allow" a task never
     * offers. Only for a caller that puts the send to that gate next; anything else is asked here.
     */
    if (
      input.gatedNext &&
      (await deps.approvals.asksEveryChange?.(
        input.ownerUserId,
        continuation.threadId,
      )) === true
    )
      return {
        status: "allowed",
        reason: "The task asks before this send, with what it sends.",
      };
    const contentDigest = createHash("sha256")
      .update(input.content)
      .digest("hex");
    const candidate = {
      actorId: input.ownerUserId,
      botId: input.botId,
      toolRef: PRIVATE_SHARE_TOOL_REF,
      effect: PRIVATE_SHARE_EFFECT,
      scope,
      args: {
        audience: input.audience.label ?? scope,
        recipients: input.audience.recipientUserIds.length,
        contentDigest,
        // Escouade (#174) : l'aperçu des validations, qui coupe à 2 000 caractères en le marquant et
        // masque ce qui ressemble à un secret. La carte fermée ne s'autorise depuis une messagerie
        // que s'il tient tel quel sur sa carte (`shownWholeInChat`). Depuis #217, un texte coupé ou
        // masqué n'arrive plus ici ; l'aperçu reste celui des validations, par prudence.
        preview: approvalPreview(input.content),
      },
      target: { kind: input.audience.kind, id: input.audience.id },
      continuation,
      ...(input.declined ? { declined: input.declined } : {}),
    };
    const action = {
      ...approvalAction(candidate),
      policy: PRIVATE_SHARE_POLICY,
      // Escouade (#409) : sa propre clé, et l'accord qu'il retient, à l'exécution d'un relais validé.
      ...(input.actionRetenue
        ? {
            toolCallId: `${continuation.toolCallId}${PRIVATE_SHARE_CALL_SUFFIX}`,
            actionRetenue: input.actionRetenue,
          }
        : {}),
    };

    const records = await deps.approvals.list(input.ownerUserId);
    /*
     * Escouade (#432) : LA DEMANDE DE CET APPEL D'ABORD. Déjà répondue, sa réponse tient pour ce même
     * appel rejoué (même run, même identifiant d'appel), avant la fenêtre d'« Autoriser une fois »
     * plus bas : deux appels identiques en attente ensemble, l'un autorisé, l'autre refusé, le refusé
     * rejoué ne part pas sur l'accord de l'autre. Au-delà des lignes que rend `list`, `open` plus bas
     * retrouve la même demande et en lit la réponse de la même façon. Seulement à la même empreinte :
     * rejoué avec un autre contenu ou un autre public (une personne ajoutée au groupe depuis), l'appel
     * va à `open`, qui le refuse (« The approved action has changed. »), comme avant.
     */
    const call = { runId: action.runId, toolCallId: action.toolCallId };
    const allowed: PrivateShareVerdict = {
      status: "allowed",
      reason: "You allowed this share.",
    };
    // Escouade (#511, point 1) : autorisé sur un accord à usage unique, que cet envoi vient de prendre.
    const claimedBy = (record: ApprovalRecord): PrivateShareVerdict => ({
      ...allowed,
      claimed: { approvalId: record.id },
    });
    const sent: PrivateShareVerdict = { status: "sent", message: ALREADY_SENT };
    // Escouade (#471) : l'accord a servi à un appel, celui-ci ou un autre, sans que l'on sache si
    // l'envoi a abouti.
    const maybeSent: PrivateShareVerdict = {
      status: "sent",
      message: MAYBE_SENT,
    };
    // Escouade (#458) : utilise, sous verrou, l'accord à usage unique de cette demande pour cet appel.
    // Sans la méthode du magasin, aucun accord à usage unique ne sert.
    const useOnce = async (record: ApprovalRecord) =>
      (await deps.approvals.useOnce?.(
        input.ownerUserId,
        record.id,
        call,
        usableOnce,
      )) ?? "unusable";
    /** La réponse d'une demande close de cet appel, pour ce même appel rejoué. */
    const answered = async (
      record: ApprovalRecord,
    ): Promise<PrivateShareVerdict> => {
      if (!allows(record)) return notAllowed(record);
      // « Pour cette conversation » et « Toujours ici », réponses anciennes (la carte est fermée) :
      // elles valent pour plusieurs envois, comme leur nom le dit.
      if (record.decision !== "allow_once") return allowed;
      // Pendant la reprise de cette demande même (#409, un relais validé) : c'est elle qui l'envoie.
      if (input.actionRetenue?.approvalId === record.id) return allowed;
      // Escouade (#942) : de même pour la question d'un relais. La demande, consommée, ne sert qu'une fois.
      if (input.accordExecute === record.id) return claimedBy(record);
      if (!record.result) {
        // Autorisée, pas encore reprise : l'envoi attend sa reprise, et ne part pas d'ici.
        const message = `The person allowed sharing this with ${input.audience.label ?? scope}; it goes out once that permission is carried out, not from this call. Nothing was sent from here.`;
        return {
          status: "pending",
          approvalId: record.id,
          message,
          suspension: new HeadlessToolSuspension(message, {
            kind: "approval",
            approvalId: record.id,
            requestId: record.id,
            continuation: action.continuation,
          }),
          alreadyAllowed: true,
        };
      }
      if (record.result.error !== undefined)
        return {
          status: "denied",
          message:
            "The permission for this share could not be carried out, and it is not used again. Nothing was sent.",
          refusal: "not_carried_out",
        };
      // Une autre réponse que le renvoi : la reprise l'a envoyé elle-même (#409).
      if (!usableOnce(record)) return sent;
      const use = await useOnce(record);
      if (use === "claimed") return claimedBy(record);
      if (use === "unusable")
        return {
          status: "denied",
          message:
            "The permission for this share could not be used. Nothing was sent.",
          refusal: "not_carried_out",
        };
      // Escouade (#471) : utilisé par cet appel ou par un autre, et l'envoi a pu ne pas aboutir.
      return maybeSent;
    };

    const own = records.find(
      (record) =>
        record.action.runId === action.runId &&
        record.action.toolCallId === action.toolCallId &&
        record.action.actionDigest === action.actionDigest,
    );
    if (own && own.status !== "pending") return answered(own);
    // Escouade (#458) : cet appel a déjà utilisé l'accord qui permettait cet envoi (le renvoi
    // demandé, passé par la fenêtre) : rejoué, il ne repart pas. Escouade (#471) : peut-être parti.
    if (
      records.some(
        (record) =>
          record.action.actionDigest === action.actionDigest &&
          sameCall(record.action.accordUtilisePar, call),
      )
    )
      return maybeSent;

    /*
     * The retry after an "allow once": same content, same audience, same conversation, recently.
     * Escouade (#458) : pas pour un appel dont la demande attend encore sa réponse (elle décide) ; pas
     * sur un accord qu'un refus, ou une demande close sans accord, plus récent a suivi ; et une fois
     * seulement par « Autoriser une fois ».
     */
    /** Escouade (#471) : un accord de la fenêtre a déjà servi à un autre appel du même contenu. */
    let usedBefore = false;
    if (!own) {
      const memes = records.filter(
        (record) =>
          record.action.actionDigest === action.actionDigest &&
          record.action.threadId === action.threadId,
      );
      const suiviDUnRefus = (accord: ApprovalRecord) =>
        memes.some(
          (record) =>
            record.status !== "pending" &&
            !allows(record) &&
            record.decidedAt !== null &&
            accord.decidedAt !== null &&
            record.decidedAt.getTime() >= accord.decidedAt.getTime(),
        );
      const accords = memes
        .filter(
          (record) =>
            allows(record) &&
            record.decidedAt !== null &&
            now().getTime() - record.decidedAt.getTime() < ONCE_WINDOW_MS &&
            !suiviDUnRefus(record),
        )
        .sort(
          (left, right) =>
            (right.decidedAt?.getTime() ?? 0) -
            (left.decidedAt?.getTime() ?? 0),
        );
      for (const accord of accords) {
        if (accord.decision !== "allow_once") return allowed;
        if (!usableOnce(accord)) continue;
        const use = await useOnce(accord);
        if (use === "claimed") return claimedBy(accord);
        if (use === "same") return maybeSent;
        if (use === "other") usedBefore = true;
      }
    }

    /*
     * Escouade (#471) : un même contenu déjà parti, ou peut-être parti, sur un accord de la fenêtre
     * qui a servi à un autre appel : la carte de cet envoi le dit à la personne, dans sa raison, que
     * la carte d'Escouade montre telle quelle. Celle de Slack ou de Teams ne la montre pas : la
     * demande ne s'y autorise pas (`readReasonFirst`). La raison n'entre pas dans l'empreinte, et la
     * demande garde celle de son ouverture. Escouade (#511, point 3) : une demande déjà ouverte, que
     * `open` rend telle quelle, avertit à la lecture ({@link withUsedBeforeWarning}).
     */
    /*
     * Escouade (#511, point 7) : ou sur un accord dont la reprise a fait partir le relais elle-même
     * (#409), que la fenêtre saute sans le prendre : la carte le dit de même.
     */
    // Escouade (#524, point 4) : au-delà des 100 dernières demandes de la personne, par le magasin.
    if (!usedBefore)
      usedBefore = await privateShareUsedBeforeAnywhere(
        deps.approvals,
        input.ownerUserId,
        { ...(own ? { id: own.id } : {}), action },
        records,
      );
    const request = await deps.approvals.open(
      usedBefore
        ? { ...action, policy: warnedPolicy(PRIVATE_SHARE_POLICY) }
        : action,
    );
    if (request.status !== "pending") return answered(request);
    const message = `Waiting for permission to share private information with ${input.audience.label ?? scope}. Nothing was sent.${usedBefore ? " The same content may already have been shared with them once in this conversation, on an earlier permission. Its card says so, and it can be allowed only where that card is shown, not from Slack or Teams." : ""}`;
    return {
      status: "pending",
      approvalId: request.id,
      message,
      suspension: new HeadlessToolSuspension(message, {
        kind: "approval",
        approvalId: request.id,
        requestId: request.id,
        continuation: action.continuation,
      }),
    };
  };
}
export type CheckPrivateShare = ReturnType<typeof createPrivateShareCheck>;
