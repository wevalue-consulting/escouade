// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1316) : relire un classeur JOINT à la conversation à partir d'une feuille et d'une cellule.
 *
 * Un classeur joint est lu à l'envoi, et cette lecture est rejouée à chaque tour : elle s'arrête au
 * plafond d'une pièce jointe (120 000 caractères). Sur le classeur fictif de l'essai de #579, elle
 * s'arrête à `Fonctionnement!E519`, et la feuille Investissement manque. La PR 674 (#658) a donné aux
 * connecteurs (`read_file`, `read_file_content`) `startSheet` et `startCell` ; une pièce jointe n'avait
 * aucun outil pour cela. C'est celui-ci : `read_attached_spreadsheet`.
 *
 * LA FORME LA PLUS SIMPLE. Le même chemin que la PR 674 de bout en bout : `sheetStartArgument`
 * revérifie le départ, `officeToolResult` lit le classeur avec le même lecteur isolé, dans la voie de
 * la personne, avec le même plafond (environ 19 000 caractères) et la même note de coupe hors de
 * l'enveloppe. Seule change la source des octets : la ligne de la pièce jointe, pas un téléchargement.
 * Ni état gardé entre deux appels, ni plage à interpréter, ni écriture, ni table.
 *
 * UN OUTIL PAR TOUR, PAS UN OUTIL DU COLLÈGUE. Il est construit pour un tour (`attachedSpreadsheetTools`,
 * appelé par `copilot.ts` pour un collègue IA intégré comme pour un collègue IA distant), parce qu'il
 * a besoin de ce que seul le tour connaît : sa personne, son fil et ses messages. Il n'est offert
 * qu'au tour dont les messages nomment au moins une pièce jointe, et jamais au tour d'un spécialiste
 * consulté ni à un point de suivi, qui ne font que lire ce qu'on leur a ouvert et dont les fils ne
 * sont rattachés à aucun sujet.
 *
 * LE CONTRÔLE D'ACCÈS EST CELUI DU CHARGEMENT DES PIÈCES, ET RIEN D'AUTRE NE DONNE LES OCTETS. Les
 * octets viennent de `load`, la fermeture que le tour reçoit déjà pour remettre les pièces au modèle
 * (`LoadAttachment` de `copilot.ts`, `loadAttachmentForTurn` de `attachments.ts`), appelée avec le fil
 * du tour, comme `inlineAttachments` l'appelle. Une personne ne relit donc que les pièces des sujets
 * dont elle est membre ; sur le fil d'un sujet, seulement les pièces de ce sujet ; jamais une pièce
 * encore en attente chez un autre membre, ni celle d'un sujet supprimé. Le collègue IA qui travaille
 * dans un sujet ne relit que les pièces de ce sujet. Une pièce refusée et un identifiant qui n'en
 * nomme aucune donnent la même réponse.
 *
 * `known`, LES PIÈCES QUE LES MESSAGES DU TOUR NOMMENT, N'EST PAS LA GARDE. Sur un tour de
 * conversation, ces messages viennent du navigateur : la personne peut y nommer l'identifiant qu'elle
 * veut, et c'est `load` qui décide, comme pour la remise des pièces. `known` borne seulement ce que
 * le MODÈLE peut demander : un identifiant qu'il inventerait, ou qu'un contenu lu lui soufflerait, et
 * qu'aucun message du tour ne nomme, n'est pas même cherché en base. Sur un fil qu'aucun sujet ne
 * tient (un relais, le `/bot` direct), où `load` admet toute pièce des sujets de la personne, l'outil
 * ne relit ainsi que les pièces de l'historique qu'on lui a remis.
 *
 * Un classeur seulement : une pièce dont le type rangé à l'envoi (`sniffMimeType`, lu dans le
 * contenu) n'est pas `.xlsx` ni `.ods` est refusée sans être lue.
 */
import { ODS_MIME, XLSX_MIME } from "@openbot/shared/attachments";
import { CLASSEUR_JOINT_NON_LU } from "@openbot/shared/lecture-echouee";
import { productName } from "@openbot/shared/product-name";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { z } from "zod";
import { isConsultationInitiator } from "../agents/consultation";
import {
  officeToolResult,
  SHEET_START_PROPERTIES,
  sheetStartArgument,
} from "../documents/office-result";
import {
  OFFICE_LIMITS,
  type OfficeExtractor,
  type OfficeText,
  officeCutNote,
} from "../documents/office-text";
import type { McpCallResult } from "../plugins/mcp";
import { isProactiveInitiator } from "../proactive/initiator";
import { markUntrusted } from "../untrusted-content";
import {
  attachmentIdsIn,
  attachmentName,
  type StoredAttachment,
} from "./attachment-parts";

/** Le nom de l'outil, tel que le modèle l'appelle et que la note d'une pièce jointe le cite. */
export const READ_ATTACHED_SPREADSHEET = "read_attached_spreadsheet";

const DESCRIPTION =
  "Read again an Excel or OpenDocument spreadsheet attached to this conversation, starting from a sheet and a cell. Use it when the note after an attached spreadsheet says it was cut, to read what follows, or to read another sheet from a given cell. Give the attachmentId that note names. Every value keeps its own sheet and cell. Each call reads about 19,000 characters at most and says where it stopped.";

/** Les paramètres, lâches : `sheetStartArgument` et `load` revérifient tout. */
const PARAMETERS = z.object({
  attachmentId: z
    .string()
    .describe(
      "The id of the attached spreadsheet, as the note after it names it.",
    ),
  startSheet: z
    .number()
    .int()
    .optional()
    .describe(SHEET_START_PROPERTIES.startSheet.description),
  startCell: z
    .string()
    .optional()
    .describe(SHEET_START_PROPERTIES.startCell.description),
});

/** La source que l'enveloppe des contenus non fiables nomme, comme pour la pièce jointe elle-même. */
const SOURCE = "document attachment";

/** Un refus : jamais relancé, puisque le même appel donnerait le même. */
const refusal = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
  definitive: true,
});

/** La même phrase pour une pièce absente, d'un autre sujet, d'un autre compte, ou jamais nommée. */
const UNKNOWN = `${productName()} n'a rien relu : aucune pièce jointe de cette conversation ne porte cet identifiant. Donnez celui que nomme la note qui suit le classeur joint.`;

/**
 * Relit un classeur joint, à partir d'une feuille et d'une cellule. `load` est la fermeture du tour,
 * déjà liée à sa personne et à son fil ; `known`, les identifiants des pièces que les messages du tour
 * nomment ; `reader`, la voie de la personne chez le lecteur.
 */
export async function readAttachedSpreadsheet(input: {
  args: Record<string, unknown>;
  load: (id: string) => Promise<StoredAttachment | null>;
  known: ReadonlySet<string>;
  reader: string;
  extract?: OfficeExtractor;
}): Promise<McpCallResult> {
  const { args, load, known, reader } = input;
  const asked =
    typeof args.attachmentId === "string"
      ? args.attachmentId.trim().toLowerCase()
      : "";
  // Une pièce que les messages du tour ne nomment pas n'est pas cherchée. `load` revérifie ensuite
  // la forme de l'identifiant, la personne et le sujet : c'est lui, la garde.
  if (!known.has(asked)) return refusal(UNKNOWN);
  const start = sheetStartArgument(args);
  if (!start.ok) return refusal(start.message);
  const attachment = await load(asked);
  if (attachment === null) return refusal(UNKNOWN);
  const name = attachmentName(attachment.name);
  if (attachment.mimeType !== XLSX_MIME && attachment.mimeType !== ODS_MIME) {
    return refusal(
      `${productName()} n'a pas relu « ${name} » : cet outil ne relit qu'un classeur Excel ou OpenDocument joint (.xlsx, .ods), et cette pièce n'en est pas un. Son contenu est déjà dans la conversation, là où elle a été jointe.`,
    );
  }
  return await officeToolResult({
    // Les octets de la pièce, déjà chargés par le contrôle d'accès du tour : rien n'est téléchargé.
    response: new Response(new Uint8Array(attachment.bytes)),
    head: `Classeur joint « ${name} »`,
    name,
    reader,
    source: "la conversation",
    // Escouade (#1547) : un classeur, déjà vérifié à son type : une seule lecture, à la limite d'un appel.
    claimsSpreadsheet: true,
    ...(start.start === undefined ? {} : { start: start.start }),
    ...(input.extract === undefined ? {} : { extract: input.extract }),
  });
}

/**
 * Ce que le modèle lit du résultat : le texte dans l'enveloppe des contenus non fiables, puis la note,
 * qui est de nous, après elle. La règle de `vendorAnswer` (`plugins/tools.ts`), sous la source d'une
 * pièce jointe. Un refus est enveloppé aussi : il cite le nom du fichier, qu'un membre a choisi.
 */
export function attachedSpreadsheetAnswer(result: McpCallResult): string {
  if (result.isError)
    return `${CLASSEUR_JOINT_NON_LU}\n${markUntrusted(result.text, `${SOURCE} error`)}`;
  const answer = markUntrusted(result.text, SOURCE);
  return result.note ? `${answer}\n\n${result.note}` : answer;
}

/** Les pièces que nomment les messages de la personne, sous leur forme canonique (minuscules). */
function attachmentsNamedIn(messages: readonly unknown[]): Set<string> {
  const known = new Set<string>();
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    if (role !== "user") continue;
    for (const id of attachmentIdsIn(content)) known.add(id.toLowerCase());
  }
  return known;
}

/**
 * L'outil de ce tour, ou aucun : une liste, pour qu'un appelant l'ajoute aux autres sans condition.
 * Aucun pour un spécialiste consulté ou un point de suivi, ni pour un tour dont les messages ne
 * nomment aucune pièce jointe.
 */
export function attachedSpreadsheetTools(run: {
  messages: readonly unknown[];
  /** Le fil du tour, passé à chaque chargement comme `inlineAttachments` le passe. */
  threadId: string;
  load: (id: string, threadId: string) => Promise<StoredAttachment | null>;
  reader: string;
  initiator?: AuditInitiator;
}): GrantedTool[] {
  if (
    isConsultationInitiator(run.initiator) ||
    isProactiveInitiator(run.initiator)
  )
    return [];
  const known = attachmentsNamedIn(run.messages);
  if (known.size === 0) return [];
  const { threadId, load, reader } = run;
  return [
    {
      name: READ_ATTACHED_SPREADSHEET,
      ref: `attachments/${READ_ATTACHED_SPREADSHEET}`,
      description: DESCRIPTION,
      parameters: PARAMETERS,
      execute: async (args) =>
        attachedSpreadsheetAnswer(
          await readAttachedSpreadsheet({
            args:
              typeof args === "object" && args !== null
                ? (args as Record<string, unknown>)
                : {},
            load: (id) => load(id, threadId),
            known,
            reader,
          }),
        ),
    },
  ];
}

/**
 * Escouade (#1316) : la note d'un classeur joint lu en partie, quand le tour a l'outil. La note de
 * coupe dit où reprendre (`startSheet`, `startCell`), et une seconde ligne dit avec quel outil et
 * quel identifiant. Hors de l'enveloppe, comme toute note : rien que des nombres, des rangs, des
 * références de cellule revérifiés par le serveur et l'identifiant de la pièce, déjà chargée par
 * `load`, donc de la forme d'un UUID. Sans reprise possible (toutes les valeurs lues), la note est
 * celle d'avant.
 */
export function attachedSpreadsheetNote(id: string, read: OfficeText): string {
  const cut = officeCutNote(read, {
    maxCharacters: OFFICE_LIMITS.maxCharacters,
    resumable: true,
  });
  const resumes =
    read.truncated !== false &&
    read.truncated.readPercent < 100 &&
    (read.truncated.sheet !== undefined || read.truncated.next !== undefined);
  if (!resumes) return cut;
  return `${cut}\n[Ce classeur joint se relit avec l'outil ${READ_ATTACHED_SPREADSHEET}, attachmentId ${id.toLowerCase()}, à partir de la feuille et de la cellule voulues.]`;
}
