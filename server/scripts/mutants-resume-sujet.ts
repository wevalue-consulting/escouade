// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du résumé porté au sujet suivant (#507, spec 15 §4) : le résumé ne lit que les mots
 * échangés, secrets masqués, tient en 1 200 caractères sans caractère de contrôle ni secret recopié,
 * part en tête du nouveau sujet sous un en-tête fixe, dans sa version gardée par le serveur à chaque
 * exécution (pièces jointes chargées comme en production), une fois par sujet ; la phrase du contenu
 * extérieur suit le sujet source, passe d'un résumé au suivant, reste après Retirer, et la règle de
 * la lecture web la reconnaît ; sans réponse en 20 secondes, sans clé, en erreur, sur un fil source
 * illisible, au bout du plafond ou sur un appel qui échoue dans l'onglet, le sujet commence sans
 * résumé et le dit ; l'appel compte dans la consommation ; ni collègue IA externe, ni autre collègue
 * IA, ni sujet commencé (avant l'appel ou pendant), ni sujet supprimé, ni autre personne ;
 * le résumé n'est ni la demande de la personne pour le titre, ni son message pour l'apprentissage, ni
 * son envoi pour le défilement. Côté application : replié, avec son lien et Retirer, le retrait
 * relu ; l'appel avant l'ouverture, son échec sans effet ; le premier tour le porte en tête, et un
 * sujet sans résumé le dit jusqu'à la première réponse. La reconnaissance de la phrase par la règle,
 * la route du poste et l'action reprise sont aussi dans `mutants-lecture-web.ts`.
 *
 *   bun server/scripts/mutants-resume-sujet.ts [numéro…]
 *
 * Avec `TEST_DATABASE_URL`, les suites d'intégration sont jouées ; sans elle, un mutant qui n'a
 * qu'une suite d'intégration est annoncé non mesuré.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const UNITE = "server/tests/resume-sujet.test.ts";
const BASE = "server/tests/resume-sujet.integration.test.ts";
const REGLE = "server/tests/outside-content-web-read.test.ts";
const ORIGINE = "server/tests/outside-content-page-origin.test.ts";
const TITRE = "server/tests/conversation-title.integration.test.ts";
const APPRENTISSAGE = "server/tests/apprentissage-unitaire.test.ts";
const APP = "app/tests/resume-sujet.test.tsx";
const APP_CONVERSATION = "app/tests/channel-failed-run-restore.test.tsx";
const NEEDS_DATABASE = new Set([BASE, TITRE]);

// Les fichiers mutés.
const PARTAGE = "shared/resume-sujet.ts";
const SERVICE = "server/src/channels/resume-sujet.ts";
const GARDE = "server/src/channels/resume-garde.ts";
const TITREUR = "server/src/channels/titler.ts";
const OUVERTURE = "server/src/channels/summary.ts";
const EXTRAIT = "server/src/apprentissage/extrait.ts";
const REGLE_SOURCE = "server/src/approvals/outside-content.ts";
const COPILOT = "server/src/copilot.ts";
const AFFICHAGE = "app/src/components/channels/carried-summary.tsx";
const TRANSCRIPTION = "app/src/components/channels/chat-transcript.tsx";
const TOURS = "app/src/components/channels/transcript-turns.ts";
const CONVERSATION = "app/src/components/channels/channel-chat.tsx";
const DEMARRAGE = "app/src/lib/channels/start.ts";
const MUTATIONS = "app/src/lib/channels/mutations.ts";

const MUTANTS: Mutant[] = [
  // Le message.
  {
    name: "le message du résumé ne porte pas la phrase du contenu extérieur",
    group: "la phrase",
    file: PARTAGE,
    from: "    ...(input.outside ? [OUTSIDE_CONTENT_CARRIED] : []),\n",
    to: "",
    suites: [UNITE, BASE, REGLE],
  },
  {
    name: "Retirer laisse le texte du résumé dans les tours suivants",
    group: "Retirer",
    file: PARTAGE,
    from: "    input.removed ? CARRIED_SUMMARY_REMOVED : input.text,",
    to: "    input.text,",
    suites: [UNITE, BASE],
  },
  {
    name: "la phrase du résumé ne compte pas quand on cherche le contenu extérieur hors des pages d'un site",
    group: "la phrase",
    file: REGLE_SOURCE,
    from: "      remainder.includes(GROUP_TRANSCRIPT) ||\n      remainder.includes(OUTSIDE_CONTENT_CARRIED),",
    to: "      remainder.includes(GROUP_TRANSCRIPT),",
    suites: [ORIGINE],
  },
  // Ce que le résumé lit, et ce qu'il rend.
  {
    name: "le résumé lit le texte d'un fichier joint",
    group: "ce qu'il lit",
    file: SERVICE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: '          if (text.startsWith(`${ATTACHED_FILE}"`)) return [];\n',
    to: "",
    suites: [UNITE],
  },
  {
    name: "masque sauté : un secret écrit dans un message part au modèle",
    group: "ce qu'il lit",
    file: SERVICE,
    from: '            typeof content === "string" ? maskSecretsInText(content) : content,',
    to: "            content,",
    suites: [UNITE, BASE],
  },
  {
    name: "masque sauté : un secret écrit dans une part de message part au modèle",
    group: "ce qu'il lit",
    file: SERVICE,
    from: "          return [{ ...(part as object), text: maskSecretsInText(text) }];",
    to: "          return [part];",
    suites: [UNITE],
  },
  {
    name: "masque sauté : un secret recopié par le modèle est gardé et porté",
    group: "ce qu'il rend",
    file: SERVICE,
    from: "  const plain = maskSecretsInText(cleaned);",
    to: "  const plain = cleaned;",
    suites: [UNITE, BASE],
  },
  {
    name: "le résumé n'est pas borné à 1 200 caractères",
    group: "ce qu'il rend",
    file: SERVICE,
    from: "  if (characters.length <= CARRIED_SUMMARY_MAX) return plain;",
    to: "  return plain;",
    suites: [UNITE],
  },
  {
    name: "le résumé garde les caractères de contrôle",
    group: "ce qu'il rend",
    file: SERVICE,
    from: '      return character === "\\n" || (code >= 0x20 && code !== 0x7f);',
    to: "      return true;",
    suites: [UNITE],
  },
  // La version gardée.
  {
    name: "un onglet qui n'a pas le résumé l'envoie sans lui",
    group: "la version gardée",
    file: SERVICE,
    from: "  return placed ? result : [kept, ...result];",
    to: "  return result;",
    suites: [UNITE, BASE],
  },
  {
    name: "la version de l'onglet passe à la place de celle du serveur",
    group: "la version gardée",
    file: SERVICE,
    from: "    if (!placed) result.push(kept);",
    to: "    if (!placed) result.push(message);",
    suites: [UNITE, BASE],
  },
  {
    name: "une exécution du collègue IA ne reçoit pas la version gardée",
    group: "la version gardée",
    file: COPILOT,
    from: "        const kept = await avecLeResumeGarde(messages, threadId);",
    to: "        const kept = messages;",
    suites: [UNITE],
  },
  {
    // La configuration de production : `index.ts` passe un chargeur de pièces jointes.
    name: "avec les pièces jointes chargées, le modèle et la porte des validations lisent l'onglet",
    group: "la version gardée",
    file: COPILOT,
    from: "            ? await inlineAttachments(\n                kept,",
    to: "            ? await inlineAttachments(\n                messages,",
    suites: [UNITE],
  },
  {
    name: "la garde installée n'est pas lue",
    group: "la version gardée",
    file: GARDE,
    from: "  return garde ? garde(messages, threadId, ownerId) : messages;",
    to: "  return messages;",
    suites: [UNITE, REGLE],
  },
  {
    name: "la garde vaut pour le fil d'une autre personne",
    group: "la version gardée",
    file: SERVICE,
    from: "            : [eq(subjectSummaries.userId, ownerId)]),",
    to: "            : []),",
    suites: [BASE],
  },
  // La phrase, d'un sujet à l'autre.
  {
    name: "un sujet source qui avait lu un courriel donne un résumé sans la phrase",
    group: "la phrase",
    file: SERVICE,
    from: "          outsideContent: carried && outside,",
    to: "          outsideContent: false,",
    suites: [BASE],
  },
  {
    name: "un sujet qui commence sans résumé reçoit quand même la phrase",
    group: "la phrase",
    file: SERVICE,
    from: "          outsideContent: carried && outside,",
    to: "          outsideContent: outside,",
    suites: [BASE],
  },
  {
    name: "le résumé suivant ne lit pas la version gardée du sujet source",
    group: "la phrase",
    file: SERVICE,
    from: "          const lus = await garde(messages, source.threadId);",
    to: "          const lus = messages;",
    suites: [BASE],
  },
  // Sans résumé.
  {
    name: "un délai dépassé se dit comme une erreur",
    group: "sans résumé",
    file: SERVICE,
    from: '      return { reason: "timeout" };',
    to: '      return { reason: "error" };',
    suites: [BASE],
  },
  {
    name: "l'appel n'est pas interrompu au bout du délai",
    group: "sans résumé",
    file: SERVICE,
    from: "        controller.abort();\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "une réponse vide fait un résumé vide",
    group: "sans résumé",
    file: SERVICE,
    from: '    return text === null ? { reason: "empty" } : { text };',
    to: '    return { text: text ?? "" };',
    suites: [BASE],
  },
  {
    name: "le plafond de jetons n'arrête pas l'appel",
    group: "sans résumé",
    file: SERVICE,
    from: '      if (refus) issue = { reason: "budget" };',
    to: '      if (false) issue = { reason: "budget" };',
    suites: [BASE],
  },
  {
    name: "un fil source illisible fait échouer l'appel au lieu de le dire",
    group: "sans résumé",
    file: SERVICE,
    from: "                }),\n              );\n              return null;",
    to: "                }),\n              );\n              throw error;",
    suites: [BASE],
  },
  {
    name: "le journal d'un fil illisible garde le texte de l'erreur",
    group: "sans résumé",
    file: SERVICE,
    from: "                  error: error instanceof Error ? error.name : typeof error,",
    to: "                  error: error instanceof Error ? error.message : typeof error,",
    suites: [BASE],
  },
  {
    name: "l'appel du résumé qui échoue n'est pas gardé par l'onglet",
    group: "sans résumé",
    file: MUTATIONS,
    from: "      queryClient.setQueryData(\n        channelKeys.carryFailed(variables.channelId),\n        true,\n      );",
    to: "      void variables;",
    suites: [APP],
  },
  {
    name: "un appel du résumé qui a échoué ne se dit pas",
    group: "sans résumé",
    file: AFFICHAGE,
    from: "  if (summary === null && carryFailed) return COULD_NOT_BE_WRITTEN();\n",
    to: "",
    suites: [APP, APP_CONVERSATION],
  },
  {
    name: "la conversation ne lit pas l'appel qui a échoué",
    group: "sans résumé",
    file: CONVERSATION,
    from: "        carryFailed.data === true,",
    to: "        false,",
    suites: [APP_CONVERSATION],
  },
  // La consommation.
  {
    name: "un résumé écrit ne compte pas dans la consommation",
    group: "consommation",
    file: SERVICE,
    from: "    await compter(personneId, sujet, answer.usage);\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "un appel en erreur ne compte pas dans la consommation",
    group: "consommation",
    file: SERVICE,
    from: '      await compter(personneId, sujet, undefined);\n      return { reason: "error" };',
    to: '      return { reason: "error" };',
    suites: [BASE],
  },
  {
    name: "les jetons du modèle ne sont pas lus",
    group: "consommation",
    file: TITREUR,
    from: "        anthropic ? body.usage?.input_tokens : body.usage?.prompt_tokens,",
    to: "        undefined,",
    suites: [UNITE, BASE],
  },
  // Les refus.
  {
    name: "un collègue IA externe reçoit un résumé",
    group: "refus",
    file: SERVICE,
    from: '      if (agent?.type !== "built_in")',
    to: "      if (false)",
    suites: [BASE],
  },
  {
    name: "le résumé passe d'un collègue IA à un autre",
    group: "refus",
    file: SERVICE,
    from: "      if (source.agentId !== cible.agentId)",
    to: "      if (false)",
    suites: [BASE],
  },
  {
    name: "un sujet déjà commencé reçoit un résumé",
    group: "refus",
    file: SERVICE,
    from: "    if (sujet.lastMessageAt !== null) return false;\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "le résumé est réécrit à chaque demande",
    group: "refus",
    file: SERVICE,
    from: "      if (deja) return versLEcran(deja);\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "la route porte un résumé sans sujet source nommé",
    group: "refus",
    file: SERVICE,
    from: "    if (!from)\n      return context.json(",
    to: "    if (false)\n      return context.json(",
    suites: [BASE],
  },
  {
    name: "un sujet supprimé reçoit un résumé",
    group: "refus",
    file: SERVICE,
    from: "      if (!cible || cible.deleted) throw new SummaryNotFoundError(channelId);",
    to: "      if (!cible) throw new SummaryNotFoundError(channelId);",
    suites: [BASE],
  },
  {
    name: "un sujet supprimé pendant l'appel reçoit son résumé",
    group: "refus",
    file: SERVICE,
    from: "      if (!encore || encore.deleted) throw new SummaryNotFoundError(channelId);",
    to: "      if (!encore) throw new SummaryNotFoundError(channelId);",
    suites: [BASE],
  },
  {
    name: "un sujet commencé pendant l'appel reçoit son résumé",
    group: "refus",
    file: SERVICE,
    from: "      if (!(await filVide(encore)))",
    to: "      if (false)",
    suites: [BASE],
  },
  {
    name: "un sujet source supprimé garde son lien",
    group: "refus",
    file: SERVICE,
    from: "        deleted: !source || source.deleted,",
    to: "        deleted: false,",
    suites: [BASE],
  },
  // Ce que le résumé n'est pas.
  {
    name: "le titre d'un sujet se tire du résumé porté",
    group: "pas la personne",
    file: OUVERTURE,
    from: '    (message) => message.role === "user" && !isCarriedSummary(message),',
    to: '    (message) => message.role === "user",',
    suites: [TITRE],
  },
  {
    name: "l'apprentissage et le résumé suivant lisent le résumé comme un message de la personne",
    group: "pas la personne",
    file: EXTRAIT,
    from: "      if (readFiring(texte) !== null || isCarriedSummary(message)) continue;",
    to: "      if (readFiring(texte) !== null) continue;",
    suites: [APPRENTISSAGE, UNITE],
  },
  {
    name: "le défilement prend le résumé pour un message que la personne vient d'envoyer",
    group: "pas la personne",
    file: TOURS,
    from: "    readFiring(text) === null &&\n    // Escouade (#507) : le résumé porté au sujet est écrit par le serveur, pas envoyé par la personne.\n    readCarriedSummary(text) === null",
    to: "    readFiring(text) === null",
    suites: [APP],
  },
  // L'écran.
  {
    name: "le résumé se dessine comme un message de la personne",
    group: "l'écran",
    file: TRANSCRIPTION,
    from: "  const carried = isUser ? readCarriedSummary(text) : null;",
    to: "  const carried = null as ReturnType<typeof readCarriedSummary>;",
    suites: [APP, APP_CONVERSATION],
  },
  {
    name: "un résumé retiré montre encore son texte",
    group: "l'écran",
    file: AFFICHAGE,
    from: "  const isRemoved = kept ? kept.removed : removed;",
    to: "  const isRemoved = removed;",
    suites: [APP],
  },
  {
    name: "l'écran tait que le sujet précédent avait lu un contenu extérieur",
    group: "l'écran",
    file: AFFICHAGE,
    from: "  const isOutside = kept ? kept.outside : outside;",
    to: "  const isOutside = false;",
    suites: [APP],
  },
  {
    name: "Retirer ne relit pas le résumé",
    group: "l'écran",
    file: MUTATIONS,
    from: "    onSuccess: (_summary, channelId) =>\n      queryClient.invalidateQueries({\n        queryKey: channelKeys.summary(channelId),\n      }),",
    to: "    onSuccess: () => undefined,",
    suites: [APP],
  },
  {
    name: "un sujet sans résumé ne le dit pas",
    group: "l'écran",
    file: AFFICHAGE,
    from: '  if (summary?.state !== "absent") return null;',
    to: "  return null;",
    suites: [APP, APP_CONVERSATION],
  },
  {
    name: "le résumé est demandé après l'ouverture du sujet",
    group: "l'écran",
    file: DEMARRAGE,
    from: "  if (input.carry) await input.carry(channel.id).catch(() => undefined);\n  await input.open(channel.id);",
    to: "  await input.open(channel.id);\n  if (input.carry) await input.carry(channel.id).catch(() => undefined);",
    suites: [APP],
  },
  {
    name: "un résumé qui échoue arrête l'ouverture du sujet",
    group: "l'écran",
    file: DEMARRAGE,
    from: "  if (input.carry) await input.carry(channel.id).catch(() => undefined);",
    to: "  if (input.carry) await input.carry(channel.id);",
    suites: [APP],
  },
  {
    name: "le premier tour du navigateur part sans le résumé",
    group: "l'écran",
    file: CONVERSATION,
    from: "          agent.setMessages([kept as Message, ...agent.messages]);",
    to: "          void kept;",
    suites: [APP_CONVERSATION],
  },
  {
    name: "la conversation d'une tâche confiée lit un résumé",
    group: "l'écran",
    file: CONVERSATION,
    from: "    const carrying = subject\n",
    to: "    const carrying = true\n",
    suites: [APP_CONVERSATION],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
