// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1488) : les mutants de la note des passages manquants d'une transcription SRT ou WebVTT
 * jointe (`server/src/channels/trous-transcription.ts`, et son appel dans `attachment-parts.ts`).
 *  - ce qui est relevé : un saut et un retour de la numérotation SRT, un passage qui commence avant
 *    le précédent, un repère sans texte, un fichier qui finit au milieu d'un passage ;
 *  - ce qui ne l'est pas : un fichier qui n'est ni SRT ni WebVTT, l'en-tête et les commentaires d'un
 *    WebVTT, le numéro du passage suivant collé au précédent ;
 *  - où va la note : après la pièce, hors de l'enveloppe, après la note de coupe, sur le texte entier,
 *    avec et sans l'outil qui relit la suite, et brève.
 *
 *   cd server && bun scripts/mutants-trous-transcription.ts        # tous
 *   cd server && bun scripts/mutants-trous-transcription.ts 2 5    # les numéros donnés
 *   TEST_DATABASE_URL=... bun scripts/mutants-trous-transcription.ts   # avec la suite du tour complet
 *
 * Le banc est commun (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites
 * échoue. Seule la suite du tour complet (`texte-joint.test.ts`) demande une base.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const TROUS = "server/src/channels/trous-transcription.ts";
const PARTS = "server/src/channels/attachment-parts.ts";

/** La pièce telle que le tour la reçoit, sans base. */
const UNITE = "server/tests/trous-transcription.test.ts";
/** Le tour complet : la vraie route d'envoi, le vrai chargeur, l'outil `read_attached_text`. */
const TOUR = "server/tests/texte-joint.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "aucune pièce jointe ne reçoit la note : l'appel de la coupe n'y passe plus",
    group: "appel",
    file: PARTS,
    from: "        avecLesTrous(\n          attachment.mimeType,\n          relire\n            ? (full) => relire(id, attachment.mimeType, full)\n            : cutForModel,\n        ),\n",
    to: "        relire ? (full) => relire(id, attachment.mimeType, full) : cutForModel,\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "la note des trous entre dans l'enveloppe des contenus non fiables",
    group: "appel",
    file: TROUS,
    from: "      text: coupe.text,\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "      text: `${coupe.text}\\n\\n${trous}`,\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "la note des trous passe avant la note de coupe",
    group: "appel",
    file: TROUS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "      note: coupe.note === undefined ? trous : `${coupe.note}\\n${trous}`,\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "      note: coupe.note === undefined ? trous : `${trous}\\n${coupe.note}`,\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "les trous ne se cherchent que dans la partie que le tour lit d'emblée",
    group: "appel",
    file: TROUS,
    from: "    const trous = noteDesTrous(mimeType, full);\n",
    to: "    const trous = noteDesTrous(mimeType, coupe.text);\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "un texte ou un JSON qui ressemble à un SRT reçoit la note",
    group: "type",
    file: TROUS,
    from: "  if (!srt && mimeType !== VTT_MIME) return [];\n",
    to: "",
    suites: [UNITE],
  },
  {
    name: "un saut de la numérotation SRT n'est plus relevé",
    group: "relevé",
    file: TROUS,
    from: "    if (numeroLu > attendu) {\n",
    to: "    if (false) {\n",
    suites: [UNITE, TOUR],
  },
  {
    name: "un retour en arrière de la numérotation SRT n'est plus relevé",
    group: "relevé",
    file: TROUS,
    from: "    } else if (numeroLu < attendu && precedent) {\n",
    to: "    } else if (false) {\n",
    suites: [UNITE],
  },
  {
    name: "un passage qui commence avant le précédent n'est plus relevé",
    group: "relevé",
    file: TROUS,
    from: "    if (precedent && passage.startMs < precedent.startMs) {\n",
    to: "    if (false) {\n",
    suites: [UNITE],
  },
  {
    name: "un chevauchement de passages est relevé comme un désordre",
    group: "relevé",
    file: TROUS,
    from: "    if (precedent && passage.startMs < precedent.startMs) {\n",
    to: "    if (precedent && passage.startMs < millisecondes(precedent.end)) {\n",
    suites: [UNITE],
  },
  {
    name: "un repère sans texte n'est plus relevé",
    group: "relevé",
    file: TROUS,
    from: '    if (!passage.text) trous.push({ kind: "empty", passage: repere });\n',
    to: "",
    suites: [UNITE],
  },
  {
    name: "un passage fait de balises seules a un texte",
    group: "relevé",
    file: TROUS,
    from: '    passage.text = lignes.join(" ").replace(BALISES, "").trim() !== "";\n',
    to: '    passage.text = lignes.join(" ").trim() !== "";\n',
    suites: [UNITE],
  },
  {
    name: "un fichier qui finit sur un numéro seul ou un repère coupé n'est plus relevé",
    group: "fin",
    file: TROUS,
    from: "  if (passageEntame) {\n",
    to: "  if (false) {\n",
    suites: [UNITE],
  },
  {
    name: "un fichier qui finit sur un repère sans texte est un repère sans texte, pas une fin coupée",
    group: "fin",
    file: TROUS,
    from: "  } else if (!horsPassage && dernier && !dernier.lines) {\n",
    to: "  } else if (false) {\n",
    suites: [UNITE],
  },
  {
    name: "une ligne de texte après le dernier passage fait dire que la fin est coupée (#1502)",
    group: "fin",
    file: TROUS,
    from: "    if (DEBUT_DE_PASSAGE.test(valeur)) passageEntame = true;\n",
    to: "    passageEntame = true;\n",
    suites: [UNITE],
  },
  {
    name: "un repère sans texte suivi d'un pied de page devient une fin coupée (#1502)",
    group: "fin",
    file: TROUS,
    from: "  } else if (!horsPassage && dernier && !dernier.lines) {\n",
    to: "  } else if (dernier && !dernier.lines) {\n",
    suites: [UNITE],
  },
  {
    name: "un repère coupé fait de chiffres seuls n'est plus un passage entamé (#1502)",
    group: "fin",
    file: TROUS,
    from: "const DEBUT_DE_PASSAGE = /-->|^\\d[\\d:.,]*$/;\n",
    to: "const DEBUT_DE_PASSAGE = /-->|^\\d+$/;\n",
    suites: [UNITE],
  },
  {
    name: "le numéro du passage suivant, collé au précédent, en devient la parole",
    group: "relevé",
    file: TROUS,
    from: '      if (srt && courant && NUMERO.test(courant.lignes.at(-1) ?? ""))\n        numero = Number(courant.lignes.pop());\n',
    to: "",
    suites: [UNITE],
  },
  {
    name: "un commentaire WebVTT qui cite un repère compte comme un passage",
    group: "relevé",
    file: TROUS,
    from: "    if (!srt && !courant && BLOC_VTT_IGNORE.test(valeur)) {\n",
    to: "    if (false) {\n",
    suites: [UNITE],
  },
  {
    name: "la note détaille tous les écarts, sans borne",
    group: "brève",
    file: TROUS,
    from: "  const detail = trous.slice(0, TROUS_DETAILLES).map(phrase);\n",
    to: "  const detail = trous.map(phrase);\n",
    suites: [UNITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([TOUR]) });
