// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { de } from "./elision";

/**
 * Le refus d'une action par la politique du déploiement : la phrase écrite pour le collègue IA, et
 * celle qu'une personne lit pour le même refus.
 *
 * Le serveur (`server/src/computer/policy.ts`) écrit la phrase anglaise avec {@link policyRefusal} :
 * le modèle la lit et la reformule. La même phrase revient ensuite comme résultat de l'étape, dans
 * la carte « A lancé une commande », l'activité de l'ordinateur et le registre. L'interface la relit
 * avec {@link policyRefusalForPerson}, qui reconnaît les quatre variantes que ce module écrit et les
 * redit en français. Producteur et lecteur sont au même endroit : une variante changée ici change
 * des deux côtés, et `app/tests/interface-en-francais.test.ts` le vérifie variante par variante.
 */

/** Le début de toute phrase de refus par la politique, telle que le modèle la reçoit. */
export const POLICY_REFUSAL_PREFIX =
  "This deployment's policy does not allow that: ";
const RULE_MARKER = " is blocked by the rule `";

/** Aucune règle d'autorisation ne couvre l'action. */
export const POLICY_NO_RULE_PERMITS =
  "No rule in this deployment's policy permits that action, so it was refused. An administrator can add one.";
/** Les contrôles de l'administration n'ont pas pu être lus : l'action est refusée. */
export const POLICY_CONTROLS_UNCHECKED =
  "This deployment's enterprise controls could not be checked, so the action was refused.";
/** Une règle d'autorisation couvre l'action. */
export const POLICY_PERMITTED = "Permitted by policy.";

/**
 * Escouade (#828, revue de la PR 831) : ajouté au refus d'une touche sans ref que la passerelle de
 * l'ordinateur a jugée sur l'élément qui avait le focus au dernier instantané (`govern`,
 * `server/src/computer/gateway.ts`). Le focus a pu bouger depuis : la touche n'aurait peut-être pas
 * pressé l'élément que le refus nomme. Le collègue IA reprend alors un instantané, comme quand
 * l'ordinateur refuse une touche dont le focus a bougé (`FOCUS_MOVED`,
 * `agent-computer/src/focused-key.ts`).
 *
 * Escouade (#835, revue de la PR 833) : seulement quand l'élément fait le refus, la touche sans lui
 * passant (`govern`) : un refus qui ne lit pas l'élément ne la porte pas.
 */
export const POLICY_REFUSAL_ON_FOCUS =
  " This key named no element, so it was judged on the one that had the focus in the last snapshot. If the focus has moved since, take a new snapshot and press it again, or pass the ref of the element to press.";

/**
 * Escouade (#828) : la même précision, pour la personne, sans la consigne donnée au collègue IA.
 *
 * Escouade (#835, revue de la PR 833) : en deux phrases simples, dans les mots de la personne (« ne
 * nommait pas d'élément » parlait comme le code), et en anglais aussi : la personne qui lit
 * l'interface en anglais lisait la consigne du collègue IA (« take a new snapshot … »).
 */
const ON_FOCUS_FOR_PERSON = {
  fr: " La touche ne visait aucun élément. Elle a été jugée sur celui qui avait le focus quand le collègue IA a lu la page pour la dernière fois.",
  en: " The key named no element. It was judged on the one that had the focus when the Bot last read the page.",
} as const;

/** Escouade (#828) : le refus d'une touche jugée sur l'élément qui avait le focus. */
export function policyRefusalOnFocus(reason: string): string {
  return `${reason}${POLICY_REFUSAL_ON_FOCUS}`;
}

/** Escouade (#828) : la phrase sans la précision du focus, et si elle la portait. */
function withoutFocusNote(text: string): { text: string; onFocus: boolean } {
  const trimmed = text.trim();
  const note = POLICY_REFUSAL_ON_FOCUS.trim();
  return trimmed.endsWith(note)
    ? { text: trimmed.slice(0, -note.length).trim(), onFocus: true }
    : { text: trimmed, onFocus: false };
}

const FIXED_FR = new Map<string, string>([
  [
    POLICY_NO_RULE_PERMITS,
    "Aucune règle de la politique de ce déploiement n'autorise cette action : elle a été refusée. Un administrateur peut en ajouter une.",
  ],
  [
    POLICY_CONTROLS_UNCHECKED,
    "Les contrôles de ce déploiement n'ont pas pu être vérifiés : l'action a été refusée.",
  ],
  [POLICY_PERMITTED, "Permis par la politique."],
]);

/** Ce que la politique a refusé : une commande, un outil, un fichier, ou une action sur une page. */
export type PolicyRefusalSubject =
  | { kind: "command"; command: string }
  | { kind: "tool"; tool: string; server: string }
  | { kind: "file"; path: string }
  /** `element` : le nom de l'élément visé ; sinon `action`, le nom court de l'outil (`click`). */
  | { kind: "page"; host: string; element?: string; action: string };

function subjectWords(subject: PolicyRefusalSubject): string {
  switch (subject.kind) {
    case "command":
      return `the command \`${subject.command}\``;
    case "tool":
      return `${subject.tool} on ${subject.server}`;
    case "file":
      return `the file ${subject.path}`;
    case "page":
      return `${subject.element ? `“${subject.element}”` : `a ${subject.action} action`} on ${subject.host}`;
  }
}

/** La phrase écrite pour le collègue IA, en anglais : ce qui est refusé, et par quelle règle. */
export function policyRefusal(
  subject: PolicyRefusalSubject,
  rule: string,
): string {
  return `${POLICY_REFUSAL_PREFIX}${subjectWords(subject)}${RULE_MARKER}${rule}\`.`;
}

/** Les actions de page que la politique peut nommer, dites comme une personne les dit. */
const PAGE_ACTIONS_FR: Readonly<Record<string, string>> = {
  navigate: "ouvrir une page",
  read: "lire une page",
  snapshot: "inspecter une page",
  click: "cliquer",
  type: "saisir du texte",
  key: "appuyer sur une touche",
  scroll: "faire défiler",
  screenshot: "faire une capture d'écran",
  hover: "survoler",
  select: "choisir une option",
  upload: "envoyer un fichier",
  download: "télécharger",
  back: "revenir en arrière",
  forward: "avancer",
  wait: "attendre",
};

const PAGE_ACTION = /^a (.+) action$/;

/**
 * Relit une phrase écrite par {@link policyRefusal} ; `undefined` pour toute autre phrase. La règle
 * est cherchée depuis la fin : une commande peut contenir n'importe quoi, la règle est écrite par un
 * administrateur.
 *
 * Escouade (#828) : suivie ou non de {@link POLICY_REFUSAL_ON_FOCUS}.
 */
export function readPolicyRefusal(
  text: string,
): { subject: PolicyRefusalSubject; rule: string } | undefined {
  const trimmed = withoutFocusNote(text).text;
  if (!trimmed.startsWith(POLICY_REFUSAL_PREFIX) || !trimmed.endsWith("`."))
    return undefined;
  const body = trimmed.slice(POLICY_REFUSAL_PREFIX.length);
  const at = body.lastIndexOf(RULE_MARKER);
  if (at === -1) return undefined;
  const words = body.slice(0, at);
  const rule = body.slice(at + RULE_MARKER.length, -2);
  if (words.startsWith("the command `") && words.endsWith("`"))
    return {
      subject: { kind: "command", command: words.slice(13, -1) },
      rule,
    };
  if (words.startsWith("the file "))
    return { subject: { kind: "file", path: words.slice(9) }, rule };
  const on = words.lastIndexOf(" on ");
  if (on === -1) return undefined;
  const what = words.slice(0, on);
  const where = words.slice(on + 4);
  if (what.startsWith("“") && what.endsWith("”"))
    return {
      subject: {
        kind: "page",
        host: where,
        element: what.slice(1, -1),
        action: "",
      },
      rule,
    };
  const action = what.match(PAGE_ACTION)?.[1];
  if (action !== undefined)
    return { subject: { kind: "page", host: where, action }, rule };
  return { subject: { kind: "tool", tool: what, server: where }, rule };
}

/**
 * La même phrase en français, pour la personne. `undefined` si ce n'est pas un refus de politique.
 *
 * Escouade (#828) : suivie de sa précision en français quand le refus porte sur l'élément qui avait
 * le focus ({@link POLICY_REFUSAL_ON_FOCUS}).
 *
 * Escouade (#835) : en anglais (`language: "en"`), la phrase reste celle du serveur, déjà écrite
 * pour être lue, et seule la précision change : celle de la personne remplace la consigne du
 * collègue IA. `undefined` pour un refus sans précision, que l'anglais montre tel quel.
 */
export function policyRefusalForPerson(
  text: string,
  language: "fr" | "en" = "fr",
): string | undefined {
  const { text: refusal, onFocus } = withoutFocusNote(text);
  if (language === "en")
    return onFocus && refusalForPerson(refusal)
      ? `${refusal}${ON_FOCUS_FOR_PERSON.en}`
      : undefined;
  const forPerson = refusalForPerson(refusal);
  return forPerson && onFocus
    ? `${forPerson}${ON_FOCUS_FOR_PERSON.fr}`
    : forPerson;
}

function refusalForPerson(text: string): string | undefined {
  const fixed = FIXED_FR.get(text.trim());
  if (fixed) return fixed;
  const read = readPolicyRefusal(text);
  if (!read) return undefined;
  const { subject, rule } = read;
  const by = `par la règle \`${rule}\`.`;
  const start = "La politique de ce déploiement ne le permet pas : ";
  switch (subject.kind) {
    case "command":
      return `${start}la commande \`${subject.command}\` est bloquée ${by}`;
    case "tool":
      return `${start}l'outil ${subject.tool} ${de(subject.server)} est bloqué ${by}`;
    case "file":
      return `${start}le fichier ${subject.path} est bloqué ${by}`;
    case "page": {
      if (subject.element)
        return `${start}l'élément « ${subject.element} » sur ${subject.host} est bloqué ${by}`;
      const action = PAGE_ACTIONS_FR[subject.action] ?? subject.action;
      return `${start}l'action « ${action} » sur ${subject.host} est bloquée ${by}`;
    }
  }
}
