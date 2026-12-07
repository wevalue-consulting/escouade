// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : un document Word ou OpenDocument lu par un connecteur, du téléchargement au
 * résultat d'outil. Le même chemin pour `read_file` de Microsoft 365, la lecture d'un fichier de
 * Fichiers (La Suite) et celle de Google Drive : chacun garde ses portes (l'hôte du téléchargement,
 * le jeton, la redirection), puis passe ici la réponse déjà reçue.
 *
 * Ce qui se fait ici, dans cet ordre :
 *  1. les octets sont lus jusqu'à `MAX_OFFICE_BYTES` au plus ; au-delà, la suite n'est pas
 *     téléchargée et le document est refusé comme trop gros ;
 *  2. ils passent par `extractOfficeText`, dans la voie de la personne (`reader`), le même lecteur
 *     isolé que pour une pièce jointe ;
 *  3. le texte doit tenir dans un résultat d'outil (`MAX_RESULT_CHARS`) : la lecture s'arrête
 *     avant, de quoi laisser la place à l'en-tête et à la note de coupe, et le dit.
 * Un refus devient une phrase en français pour le modèle (`officeFileRefusal`), rendue avec
 * `isError`, comme pour un PDF. Le résultat entier, en-tête compris, passe ensuite dans l'enveloppe
 * des contenus non fiables (`plugins/tools.ts`), comme tout résultat de connecteur.
 */
import { MAX_OFFICE_BYTES } from "@openbot/shared/attachments";
import { productName } from "@openbot/shared/product-name";
import { MAX_RESULT_CHARS, type McpCallResult } from "../plugins/mcp";
import {
  extractOfficeText,
  OFFICE_FORMAT_LABEL,
  type OfficeExtractor,
  officeCutNote,
  officeFileRefusal,
} from "./office-text";

/** Caractères lus au plus pour un résultat d'outil : la place d'un résultat, moins l'en-tête et la note. */
export const OFFICE_RESULT_CHARACTERS = MAX_RESULT_CHARS - 1_000;

/**
 * Un refus que les relances ne rejouent jamais (`definitive`, voir `plugins/transient.ts`), comme
 * celui d'un PDF (#111) : le même document relu donne le même refus, et un nom de fichier qui dit
 * « timeout » ne doit pas faire relancer trois lectures.
 */
const refusal = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
  definitive: true,
});

/**
 * Les octets d'un téléchargement, ou `null` dès qu'ils dépassent `maxBytes` : la suite n'est pas
 * téléchargée. La taille annoncée par le service a pu être vérifiée avant ; c'est le corps reçu qui
 * compte.
 */
export async function readBytesAtMost(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

/**
 * Le refus d'un document qu'un connecteur ne lit pas faute de personne : le lecteur lit pour
 * quelqu'un, dans sa voie, comme pour un PDF.
 */
export function officeWithoutReader(name: string): string {
  return `${productName()} n'a pas lu « ${name} » : la lecture d'un document se fait pour une personne, et cet appel n'en nomme aucune.`;
}

/**
 * Le texte d'un document téléchargé, ou une phrase qui dit au modèle pourquoi il n'y en a pas.
 * `head` ouvre le résultat (le nom, déjà échappé en tête de ligne, ou l'en-tête du connecteur) ;
 * `name` est le nom échappé pour une phrase ; `source` nomme le service, pour un téléchargement
 * qui n'aboutit pas.
 */
export async function officeToolResult(input: {
  response: Response;
  head: string;
  name: string;
  reader: string;
  source: string;
  extract?: OfficeExtractor;
}): Promise<McpCallResult> {
  const { response, head, name, reader, source } = input;
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesAtMost(response, MAX_OFFICE_BYTES);
  } catch {
    return refusal(
      `${productName()} n'a pas lu « ${name} » : son téléchargement depuis ${source} n'a pas abouti.`,
    );
  }
  if (bytes === null) return refusal(officeFileRefusal("too-large", name));
  const read = await (input.extract ?? extractOfficeText)(bytes, {
    maxCharacters: OFFICE_RESULT_CHARACTERS,
    reader,
  });
  if (!read.ok) return refusal(officeFileRefusal(read.reason, name));
  const label = OFFICE_FORMAT_LABEL[read.value.format];
  if (read.value.text.trim() === "") {
    return {
      text: `${head}\n(${label})\n\nCe document ne contient aucun texte.`,
      isError: false,
      truncated: false,
    };
  }
  const note = officeCutNote(read.value, {
    maxCharacters: OFFICE_RESULT_CHARACTERS,
  });
  return {
    text: `${head}\n(${label})\n\n${read.value.text}${note ? `\n\n${note}` : ""}`,
    isError: false,
    truncated: read.value.truncated !== false,
  };
}
