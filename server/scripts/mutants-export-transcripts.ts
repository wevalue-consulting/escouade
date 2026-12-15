// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1490) : les mutants de la note d'un export Markdown de Transcripts joint
 * (`server/src/channels/export-transcripts.ts`, et son appel dans `attachment-parts.ts`). Ses types
 * vivent dans `shared/export-transcripts.ts` depuis #1504.
 *  - où va la note : après la pièce, hors de l'enveloppe, après la note de coupe, avec et sans
 *    l'outil qui relit la suite ;
 *  - ce qui ne la reçoit pas : un fichier qui n'est ni du Markdown ni du texte, une transcription
 *    Visio, qui n'a aucun repère ;
 *  - ce qu'elle dit : la phrase du repère, sans le numéro de passage que seul Docs donne.
 *
 *   cd server && bun scripts/mutants-export-transcripts.ts        # tous
 *   cd server && bun scripts/mutants-export-transcripts.ts 2 5    # les numéros donnés
 *   TEST_DATABASE_URL=... bun scripts/mutants-export-transcripts.ts   # avec la suite du tour complet
 *
 * Le banc est commun (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites
 * échoue. Seule la suite du tour complet (`texte-joint.test.ts`) demande une base.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const EXPORT = "server/src/channels/export-transcripts.ts";
const PARTS = "server/src/channels/attachment-parts.ts";
/** #1504 : la règle de Transcripts et ses types, partagés avec le navigateur. */
const PARTAGE = "shared/export-transcripts.ts";

/** La pièce telle que le tour la reçoit, sans base. */
const UNITE = "server/tests/export-transcripts.test.ts";
/** Le tour complet : la vraie route d'envoi, le vrai chargeur, l'outil `read_attached_text`. */
const TOUR = "server/tests/texte-joint.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "aucune pièce jointe ne reçoit la note : l'appel de la coupe n'y passe plus",
    group: "appel",
    file: PARTS,
    from: "      avecLaNoteTranscripts(\n        attachment.mimeType,\n        avecLesTrous(",
    to: "      ((_type: string, cut: (full: string) => { text: string; note?: string }) => cut)(\n        attachment.mimeType,\n        avecLesTrous(",
    suites: [UNITE, TOUR],
  },
  {
    name: "la note de l'export entre dans l'enveloppe des contenus non fiables",
    group: "appel",
    file: EXPORT,
    from: "      text: coupe.text,\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "      text: `${coupe.text}\\n\\n${note}`,\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "la note de l'export passe avant la note de coupe",
    group: "appel",
    file: EXPORT,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "      note: coupe.note === undefined ? note : `${coupe.note}\\n${note}`,\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "      note: coupe.note === undefined ? note : `${note}\\n${coupe.note}`,\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "un CSV ou un JSON au texte d'un export reçoit la note",
    group: "type",
    file: EXPORT,
    from: "  if (!TYPES_DE_L_EXPORT.has(mimeType)) return undefined;\n",
    to: "",
    suites: [UNITE],
  },
  {
    name: "un export rangé en texte simple (un .txt, ou un .md que le poste n'a pas su typer) ne reçoit plus la note",
    group: "type",
    file: PARTAGE,
    from: '  "text/plain",\n',
    to: "",
    suites: [UNITE, TOUR],
  },
  {
    name: "une transcription Visio, sans repère, reçoit la note des repères de Transcripts",
    group: "format",
    file: EXPORT,
    from: '  if (transcriptOf("", texte)?.format !== "transcripts") return undefined;\n',
    to: '  if (transcriptOf("", texte) === null) return undefined;\n',
    suites: [UNITE],
  },
  {
    name: "la note demande de citer le numéro de passage, qu'un export n'a pas",
    group: "texte",
    file: EXPORT,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "${TRANSCRIPTS_TIMESTAMPS} Cite it exactly as written. ${TRANSCRIPTS_SPEAKERS}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "${TRANSCRIPTS_TIMESTAMPS} Cite it exactly as written, with the passage number. ${TRANSCRIPTS_SPEAKERS}",
    suites: [UNITE],
  },
  {
    name: "#1514 : le dernier bloc, coupé, du début d'un fichier long compte pour décider l'en-tête de l'export",
    group: "début",
    file: PARTAGE,
    from: "  return passagesTranscripts(blocsMarkdown(texte).slice(0, -1)) !== null;\n",
    to: "  return passagesTranscripts(blocsMarkdown(texte)) !== null;\n",
    suites: [UNITE],
  },
  {
    name: "#1618 : l'en-tête de l'export décode le début en UTF-8 strict, et un export en Windows-1252 n'est plus signalé",
    group: "codage",
    file: PARTAGE,
    from: "    texte = decoderTexte(debut, entier);\n",
    to: '    texte = new TextDecoder("utf-8", { fatal: true }).decode(debut, {\n      stream: !entier,\n    });\n',
    suites: [UNITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([TOUR]) });
