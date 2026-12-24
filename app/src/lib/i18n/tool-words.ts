// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { isAgendaEvent } from "@openbot/shared/agenda-event";
import { GRIST_ADD } from "@openbot/shared/grist-update";
import {
  appToolName as appNameIn,
  approvalDetails as approvalDetailsIn,
  approvalPhrase as approvalPhraseIn,
  approvalWords as approvalWordsIn,
  ownToolAttempt as attemptIn,
  inFolder as inFolderIn,
  ownToolLabel as labelIn,
  readToolName as nameIn,
  ruleTitle as ruleTitleIn,
  type ToolName,
} from "@openbot/shared/tool-name";
import type { AgendaName } from "@/lib/approvals";
import { SEND_MAIL } from "@/lib/plugins/recu-courriel";
import { gristAddDetails } from "./grist-add";
import { locale, t } from "./index";

/**
 * Escouade (#24) : les étapes d'un collègue IA (« A ouvert la page », « Enregistrer un fichier »),
 * dans la langue de l'interface. `shared/tool-name.ts` les dit en anglais par défaut, pour le
 * serveur ; l'interface passe toujours par ici, et jamais directement par `shared`, ce que vérifie
 * `app/tests/interface-en-francais-imports.test.ts`.
 */

/** Une étape nommée comme la personne la nommerait. Voir `readToolName` dans `shared/tool-name.ts`. */
export function readToolName(name: string, running = false): ToolName {
  return nameIn(name, running, locale());
}

/**
 * L'outil d'une application, nommé comme la personne le nommerait. Escouade (#115) : les recherches
 * (« Rechercher sur le web ») sont dites dans la langue de l'interface. Voir `appToolName` dans
 * `shared/tool-name.ts`.
 */
export function appToolName(server: string, tool: string): ToolName {
  return appNameIn(server, tool, locale());
}

/** Une étape propre d'un collègue IA, ou null pour tout autre nom. */
export function ownToolLabel(name: string, running = false): string | null {
  return labelIn(name, running, locale());
}

/** Ce qu'une étape bloquée a tenté (« Enregistrer un fichier »), ou null. */
export function ownToolAttempt(name: string): string | null {
  return attemptIn(name, locale());
}

/** Ce qu'une validation attend, en un mot comme en plusieurs : voir `approvalWords` et `approvalPhrase`. */
type ApprovalAction = Parameters<typeof approvalWordsIn>[0];

/**
 * Escouade (#255) : ce qu'une validation demande de faire, et où, dans la langue de l'interface : le
 * titre de sa carte, sa ligne dans « Vous attendent » et dans ce que la personne a autorisé pour la
 * conversation. « Enregistrer un fichier todo.txt dans share », « Send email sur Gmail » : le nom de
 * l'action d'une application reste celui que l'application lui donne (spec 11, non-objectifs). Voir
 * `approvalPhrase` dans `shared/tool-name.ts`.
 */
export function approvalPhrase(action: ApprovalAction): string {
  return approvalPhraseIn(action, locale());
}

/** L'action et l'endroit à part, pour une ligne qui les montre séparément. Voir `approvalWords`. */
export function approvalWords(action: ApprovalAction): {
  action: string;
  place: string;
} {
  return approvalWordsIn(action, locale());
}

/**
 * Escouade (#470) : ce qu'une validation enverrait, une ligne par argument, dans la langue de
 * l'interface : « Texte », « Oui ». `toolRef` dit de quel outil viennent les arguments : celui d'une
 * application garde le nom qu'elle leur donne. Voir `approvalDetails` dans `shared/tool-name.ts`.
 *
 * Escouade (#819) : `target`, la cible que la carte reçoit, donne l'adresse qu'ouvrira un lien suivi.
 */
export function approvalDetails(
  args: unknown,
  toolRef: string,
  destination?: unknown,
  target?: unknown,
): { label: string; value: string }[] {
  // #1163 : l'interface peut faire défiler toutes les lignes. Le calcul de
  // ce qui tient en entier sur une carte Slack ou Teams reste inchangé.
  if (toolRef === GRIST_ADD) {
    const rows = gristAddDetails(args);
    if (rows) return rows;
    return [
      {
        label: t("Ajout à vérifier", "Check this addition"),
        value: t(
          "La carte ne permet pas de vérifier chaque valeur avec sa colonne. Refusez cet ajout et demandez une nouvelle proposition.",
          "The card cannot match every value to a column. Decline this addition and request a new proposal.",
        ),
      },
      ...approvalDetailsIn(args, locale(), toolRef, destination, target),
    ];
  }
  return approvalDetailsIn(args, locale(), toolRef, destination, target);
}

/**
 * #1904 : les arguments d'une écriture d'agenda à afficher, chaque identifiant d'agenda remplacé par
 * le nom que le serveur a lu. Pour l'affichage seulement : l'écriture se fait sur l'identifiant. Deux
 * agendas qui se lisent pareil gardent le leur à côté du nom ; sans nom connu (une carte d'avant), il
 * reste seul.
 */
export function withAgendaNames(
  args: unknown,
  toolRef: string,
  agendaNames?: readonly AgendaName[],
): unknown {
  if (
    !isAgendaEvent(toolRef) ||
    !agendaNames?.length ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args)
  )
    return args;
  const nommer = (valeur: unknown) => {
    if (typeof valeur !== "string") return valeur;
    const agenda = agendaNames.find(({ id }) => id === valeur.trim());
    if (!agenda) return valeur;
    const { id, name } = agenda;
    return agenda.ambiguous
      ? t(`${name} (identifiant : ${id})`, `${name} (ID: ${id})`)
      : name;
  };
  return Object.fromEntries(
    Object.entries(args).map(([cle, valeur]) => {
      if (cle === "calendar") return [cle, nommer(valeur)];
      if (cle === "checkCalendars" && Array.isArray(valeur))
        return [cle, valeur.map(nommer)];
      return [cle, valeur];
    }),
  );
}

// #1286. La carte et la comparaison avec la transcription utilisent la même
// adresse, fournie séparément dans la boîte privée de validations.
export function withMailSender(
  details: ReturnType<typeof approvalDetails>,
  toolRef: string,
  mailSender?: string,
) {
  if (toolRef !== SEND_MAIL && toolRef !== "messagerie/create_draft")
    return details;
  const label = t("Expéditeur", "Sender");
  const value =
    typeof mailSender === "string" && mailSender.trim()
      ? mailSender
      : t(
          "Adresse non vérifiée. Refusez cette demande et demandez une nouvelle proposition.",
          "Unverified address. Decline this request and ask for a new proposal.",
        );
  // En anglais, les noms de champs libres du modèle deviennent des libellés.
  return [
    { label, value },
    ...details.map((line) =>
      /^(sender|from|mail sender)$/i.test(line.label)
        ? {
            ...line,
            label: t(
              `Autre champ « ${line.label} »`,
              `Other field “${line.label}”`,
            ),
          }
        : line,
    ),
  ];
}

/**
 * Escouade (#470) : le titre d'une règle de validation, avec les mots de sa carte : « Cliquer »,
 * « Toute action sur Gmail ». Voir `ruleTitle` dans `shared/tool-name.ts`.
 */
export function ruleTitle(rule: { toolRef: string; scope: string }): {
  title: string;
  place: boolean;
} {
  return ruleTitleIn(rule, locale());
}

/**
 * Escouade (#493) : un fichier et le dossier partagé où il est, dans la langue de l'interface :
 * « todo.txt dans share », « dans share » pour le dossier entier. Pour une étape dans la conversation
 * et une ligne du registre, comme pour la carte. Voir `inFolder` dans `shared/tool-name.ts`.
 */
export function inFolder(
  file: string | undefined,
  folder: string | undefined,
): string | undefined {
  return inFolderIn(file, folder, locale());
}
