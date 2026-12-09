// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des validations réglées par le déploiement (#132) : « Vigilance renforcée » par défaut
 * (OPENBOT_ASK_BEFORE_CHANGES_DEFAULT), lue aux deux lectures et jamais écrite, et la carte fermée
 * d'une règle d'équipe qui demande, ou d'une règle d'équipe « Agir si c'est déjà autorisé » (#158),
 * d'une règle personnelle qui bat les réponses durables, ou de règles personnelles désactivées (#169),
 * gardée dans la carte d'une tâche, que la messagerie ne laisse autoriser qu'en entier (#171), et la
 * carte fermée d'un partage d'information privée (#174), refusé avant la carte quand elle ne le
 * montrerait pas en entier (#217). Enfin, les catégories d'actions sensibles fermées par défaut, et la
 * règle « Vous laisser la main » qui passe avant ce « Demander » (#177, mutants 57 et suivants), et
 * le refus d'une réponse longue dans une conversation de groupe, qui invite à la découper, et d'un
 * envoi dont un argument hors du texte serait coupé ou masqué sur la carte (#232, mutants 65 et
 * suivants) ; enfin, la carte d'un envoi reconnu par la porte des validations, qui ne masque jamais
 * un secret et montre ses textes en entier dans Escouade, et un secret refusé avant toute règle
 * (#232, point 2, mutants 71 et suivants), envoi par l'ordinateur des collègues IA compris (#482,
 * mutants 85 et suivants) ; enfin, un envoi reconnu que sa carte ne montrerait pas en entier, plus
 * d'éléments par liste ou plus de niveaux d'imbrication qu'elle n'en montre, refusé avant elle, et
 * les limites de la carte dites à la même source par la carte et par le refus (#485, mutants 91 et
 * suivants), jugé sur le candidat de la porte et sur ce qui partirait, étiquette de version comprise,
 * car la carte la montre et la relit en base dans l'ordre de `jsonb` (revue de la PR 748, mutants
 * 106 et suivants) ; enfin, par l'ordinateur, une frappe qui cache un secret refusée à la frappe,
 * avant la touche ou le clic qui l'enverrait sans la porter, et, sans conversation, la route directe
 * qui passe à la porte le texte et `submit`, et y rend un refus comme un refus (#721, mutants 110 et
 * suivants) ; enfin, un envoi par l'ordinateur reconnu à un libellé de bouton ou à un nom de champ
 * français, dans ses variantes (casse, accents, espaces insécables, apostrophe typographique, marques
 * invisibles), sans qu'un mot ordinaire qui contient « envoyer » devienne un envoi (#793, mutants 114
 * et suivants) ; enfin, une adresse ouverte, lien suivi compris, ou une commande lancée dont la
 * carte masquerait un secret, refusée avant la porte, et la ligne du registre qui garde l'adresse
 * et la commande masquées (#794, mutants 135 et suivants).
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-vigilance.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-vigilance.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Le banc est commun (`support/mutants.ts`, #207) : un mutant est tué quand un test
 * nommé de ses suites échoue (une erreur d'import ou un plantage ne compte pas), le script dit
 * lesquelles, et une interruption (Ctrl-C, SIGTERM, SIGHUP) arrête la suite en cours, rend le
 * fichier et sort en erreur. Le script sort aussi en erreur si une suite échoue sans mutant, si un
 * texte à muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un
 * mutant survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont
 * annoncés non mesurés, et le script sort en erreur.
 *
 * La ligne de `server/src/index.ts` qui passe la variable au magasin des validations n'est tenue que
 * par la lecture de son texte (`vigilance-defaut.test.ts`), car aucun test ne démarre le serveur :
 * le mutant n° 7 la remplace par `false` (#84).
 *
 * Sur le modèle de `mutants-chef-equipe.ts`.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const CONFIG_SUITE = "server/tests/vigilance-defaut.test.ts";
const DEFAULT_SUITE = "server/tests/vigilance-defaut.integration.test.ts";
const CARD_SUITE = "server/tests/regle-equipe-fermee.test.ts";
const REFUSAL_SUITE = "server/tests/regle-equipe-fermee.integration.test.ts";
const TASK_SUITE = "server/tests/tasks.integration.test.ts";
const WHAT_IF_SUITE = "server/tests/what-if.integration.test.ts";
const SLACK_SUITE = "server/tests/delivery-routes.test.ts";
const SHARE_SUITE = "server/tests/partage-prive-ferme.integration.test.ts";
const SHARE_UNIT_SUITE = "server/tests/proactive.test.ts";
const TASK_APPS_SUITE = "server/tests/tasks-connected-apps.integration.test.ts";
const SEND_CARD_SUITE = "server/tests/carte-envoi-secret.test.ts";
const COMPUTER_SEND_SUITE = "server/tests/ordinateur-envoi-secret.test.ts";
const NO_CONVERSATION_SUITE =
  "server/tests/ordinateur-envoi-sans-conversation.integration.test.ts";
const ADDRESS_COMMAND_SUITE =
  "server/tests/ordinateur-secret-adresse-commande.test.ts";
const ADDRESS_COMMAND_DB_SUITE =
  "server/tests/ordinateur-secret-adresse-commande.integration.test.ts";
const SEND_WHOLE_SUITE = "server/tests/carte-envoi-entiere.test.ts";
const BROKERED_SUITE =
  "server/tests/brokered-multiple-accounts.integration.test.ts";
const GROUP_SUITE = "server/tests/group-conversations.integration.test.ts";
const CLOSED_KINDS_SUITE = "server/tests/defauts-fermes.test.ts";
const POLICY_UNIT_SUITE = "server/tests/approvals-policy.test.ts";
const KINDS_SUITE =
  "server/tests/approvals-open-by-default.integration.test.ts";
const LABELS_SUITE = "server/tests/envoi-libelles-francais.test.ts";
const CONSEQUENTIAL_SUITE =
  "server/tests/approvals-consequential.integration.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([
  KINDS_SUITE,
  DEFAULT_SUITE,
  REFUSAL_SUITE,
  TASK_SUITE,
  WHAT_IF_SUITE,
  SHARE_SUITE,
  TASK_APPS_SUITE,
  GROUP_SUITE,
  BROKERED_SUITE,
  NO_CONVERSATION_SUITE,
  CONSEQUENTIAL_SUITE,
  ADDRESS_COMMAND_DB_SUITE,
]);

const CONFIG = "server/src/config.ts";
const STORE = "server/src/approvals/store.ts";
const POLICY = "server/src/approvals/policy.ts";
const SERVICE = "server/src/approvals/service.ts";
const STANDING = "shared/standing-rule.ts";
const INDEX = "server/src/index.ts";
const SHARE = "server/src/proactive/private-share.ts";
const CALLS = "server/src/plugins/plugin-store/calls.ts";
const TYPES = "server/src/approvals/types.ts";
const GATEWAY = "server/src/computer/gateway.ts";
const COMPUTER_ROUTES = "server/src/computer/routes.ts";
const CARD_LIMITS_FILE = "shared/approval-card-limits.ts";
const OUTCOMES = "shared/approval-outcomes.ts";
const WHAT_IF = "server/src/what-if.ts";

type MutantDeVigilance = Mutant & {
  group: "variable" | "lecture" | "carte" | "refus" | "défaut";
};

const MUTANTS: MutantDeVigilance[] = [
  // La variable, lue dans config.ts.
  {
    name: "1 n'active plus la vigilance",
    group: "variable",
    file: CONFIG,
    from: '  if (value === "true" || value === "1") return true;',
    to: '  if (value === "true") return true;',
    suites: [CONFIG_SUITE],
  },
  {
    name: "0 ne la désactive plus",
    group: "variable",
    file: CONFIG,
    from: '  if (value === undefined || value === "false" || value === "0") return false;',
    to: '  if (value === undefined || value === "false") return false;',
    suites: [CONFIG_SUITE],
  },
  {
    name: "absente, elle active la vigilance",
    group: "variable",
    file: CONFIG,
    from: '  if (value === undefined || value === "false" || value === "0") return false;',
    to: '  if (value === undefined) return true;\n  if (value === "false" || value === "0") return false;',
    suites: [CONFIG_SUITE],
  },
  {
    name: "une valeur inconnue démarre, désactivée",
    group: "variable",
    file: CONFIG,
    from: "  throw new Error(\n    `La valeur “",
    to: "  return false;\n  throw new Error(\n    `La valeur “",
    suites: [CONFIG_SUITE],
  },
  {
    name: "le refus ne dit plus les valeurs admises",
    group: "variable",
    file: CONFIG,
    from: "les valeurs admises sont true, 1, false et 0.`",
    to: "les valeurs admises sont true et false.`",
    suites: [CONFIG_SUITE],
  },
  {
    name: "la configuration ignore la variable",
    group: "variable",
    file: CONFIG,
    from: "    askBeforeChangesDefault: askBeforeChangesDefault(environment),",
    to: "    askBeforeChangesDefault: false,",
    suites: [CONFIG_SUITE],
  },
  // #84 : le branchement d'index.ts, que seul le texte de la source montre.
  {
    name: "le serveur ne passe plus la variable aux validations",
    group: "variable",
    file: INDEX,
    from: "  askBeforeChangesDefault: config.askBeforeChangesDefault,",
    to: "  askBeforeChangesDefault: false,",
    suites: [CONFIG_SUITE],
  },
  // Les deux lectures du magasin, dans les deux éditions, sans jamais écrire.
  {
    name: "le magasin ignore l'option du déploiement",
    group: "lecture",
    file: STORE,
    from: "  const askBeforeChanges = options.askBeforeChangesDefault === true;",
    to: "  const askBeforeChanges = false;",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "l'interrupteur et la file des demandes ignorent la variable",
    group: "lecture",
    file: STORE,
    from: "      if (!row) return defaultPreferences(askBeforeChanges).enabled;",
    to: "      if (!row) return false;",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "la décision ignore la variable",
    group: "lecture",
    file: STORE,
    from: "    policy: createPolicyStore(database, askBeforeChanges),",
    to: "    policy: createPolicyStore(database, false),",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "la lecture de la décision ignore la variable",
    group: "lecture",
    file: STORE,
    from: "      : defaultPreferences(askBeforeChanges);",
    to: "      : defaultPreferences(false);",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "l'interrupteur de l'édition personnelle reste désactivé",
    group: "lecture",
    file: STORE,
    from: "      if (!row) return defaultPreferences(askBeforeChanges).enabled;",
    to: '      if (!row)\n        return currentEdition() === "personal"\n          ? false\n          : defaultPreferences(askBeforeChanges).enabled;',
    suites: [DEFAULT_SUITE],
  },
  {
    name: "la décision de l'édition personnelle ne demande pas",
    group: "lecture",
    file: STORE,
    from: "      : defaultPreferences(askBeforeChanges);",
    to: '      : defaultPreferences(currentEdition() !== "personal" && askBeforeChanges);',
    suites: [DEFAULT_SUITE],
  },
  {
    name: "lire l'interrupteur écrit la ligne de la personne",
    group: "lecture",
    file: STORE,
    from: "      if (!row) return defaultPreferences(askBeforeChanges).enabled;",
    to: "      if (!row) {\n        await database\n          .insert(approvalPreferences)\n          .values({ ownerUserId: owner, enabled: askBeforeChanges })\n          .onConflictDoNothing();\n        return askBeforeChanges;\n      }",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "lire la décision écrit la ligne de la personne",
    group: "lecture",
    file: STORE,
    from: "      : defaultPreferences(askBeforeChanges);",
    to: "      : await database\n          .insert(approvalPreferences)\n          .values({ ownerUserId: owner, ...defaultPreferences(askBeforeChanges) })\n          .onConflictDoNothing()\n          .then(() => defaultPreferences(askBeforeChanges));",
    suites: [DEFAULT_SUITE],
  },
  // La carte d'une règle d'équipe qui demande.
  {
    name: "une règle d'équipe qui demande ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: "    teamRuleAsking(input.candidate, input.team) ??\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "toute carte se ferme, même sans règle d'équipe",
    group: "carte",
    file: POLICY,
    from: "  return beaten ? { ...outcome, closed: true } : outcome;",
    to: "  return { ...outcome, closed: true };",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle d'équipe qui autorise ferme aussi la carte",
    group: "carte",
    file: POLICY,
    from: '      rule.behaviour === "ask" && ruleMatches(rule, candidate, "team_rule"),',
    to: '      ruleMatches(rule, candidate, "team_rule"),',
    suites: [CARD_SUITE],
  },
  {
    name: "une règle d'équipe ferme la carte d'une action qu'elle ne vise pas",
    group: "carte",
    file: POLICY,
    from: '      rule.behaviour === "ask" && ruleMatches(rule, candidate, "team_rule"),',
    to: '      rule.behaviour === "ask",',
    suites: [CARD_SUITE],
  },
  {
    name: "une action laissée à la personne se dit fermée",
    group: "carte",
    file: POLICY,
    from: '  if (outcome.behaviour !== "ask" || outcome.closed) return outcome;',
    to: "  if (outcome.closed) return outcome;",
    suites: [CARD_SUITE],
  },
  // La carte d'une règle d'équipe « Agir si c'est déjà autorisé » (#158).
  {
    name: "une règle d'équipe « Agir si c'est déjà autorisé » ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: "    teamRulePreApproving(input.candidate, input.team, outcome.kind) ??\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "elle ferme aussi la carte d'un genre d'action, où « Toujours ici » prend effet",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "team_rule") &&\n      reachesKind(rule, kind),',
    to: '      ruleMatches(rule, candidate, "team_rule"),',
    suites: [CARD_SUITE],
  },
  {
    name: "elle ferme la carte d'une action qu'elle ne vise pas",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "team_rule") &&\n      reachesKind(rule, kind),',
    to: "      reachesKind(rule, kind),",
    suites: [CARD_SUITE],
  },
  {
    name: "elle se lit comme une règle personnelle, qui n'atteint pas l'action d'un compte nommé",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "team_rule") &&\n      reachesKind(rule, kind),',
    to: "      ruleMatches(rule, candidate) &&\n      reachesKind(rule, kind),",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle d'équipe qui autorise sans condition ferme aussi la carte",
    group: "carte",
    file: POLICY,
    from: '      rule.behaviour === "pre_approved" &&\n',
    to: "",
    suites: [CARD_SUITE],
  },
  // La carte d'une règle personnelle, ou de règles personnelles désactivées (#169).
  {
    name: "une règle personnelle qui bat les réponses durables ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: " ??\n    personalRuleBeating(input.candidate, input.personal, outcome.kind);",
    to: ";",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "règles personnelles désactivées, la carte reste ordinaire",
    group: "carte",
    file: POLICY,
    from: "  if (!input.customRulesEnabled) return { ...outcome, closed: true };\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "une règle personnelle « Agir si c'est déjà autorisé » ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: '      (rule.behaviour === "ask" || rule.behaviour === "pre_approved") &&\n',
    to: '      rule.behaviour === "ask" &&\n',
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle qui demande ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: '      (rule.behaviour === "ask" || rule.behaviour === "pre_approved") &&\n',
    to: '      rule.behaviour === "pre_approved" &&\n',
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "règles personnelles désactivées, seule la carte d'une catégorie se ferme",
    group: "carte",
    file: POLICY,
    from: "  if (!input.customRulesEnabled) return { ...outcome, closed: true };",
    to: "  if (!input.customRulesEnabled && outcome.kind) return { ...outcome, closed: true };",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "une règle personnelle ferme la carte d'une action qu'elle ne vise pas",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n',
    to: "",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle ferme la carte de tout outil et de tout collègue IA",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n',
    to: '      ruleMatches({ ...rule, botId: "*", toolRef: "*", effect: "*", scope: "*" }, candidate, "personal_rule") &&\n',
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle qui autorise ferme aussi la carte",
    group: "carte",
    file: POLICY,
    from: '      (rule.behaviour === "ask" || rule.behaviour === "pre_approved") &&\n',
    to: "",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle « Agir si c'est déjà autorisé » ferme la carte d'une catégorie",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n      reachesKind(rule, kind),',
    to: '      ruleMatches(rule, candidate, "personal_rule"),',
    suites: [CARD_SUITE],
  },
  {
    name: "sans compte, elle ferme la carte d'un compte nommé",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n',
    to: '      ruleMatches(rule, candidate, "team_rule") &&\n',
    suites: [CARD_SUITE],
  },
  // Ce que le serveur refuse, et ce qu'il montre au navigateur.
  {
    name: "le serveur accepte une réponse durable sur une carte fermée",
    group: "refus",
    file: STANDING,
    from: "    policy?.closed !== true &&\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "le navigateur ne sait pas que la carte est fermée",
    group: "refus",
    file: SERVICE,
    from: "              ...(action.policy.closed ? { closed: true } : {}),",
    to: "",
    suites: [REFUSAL_SUITE],
  },
  {
    name: "la carte d'une tâche oublie qu'elle est fermée, et Slack l'autorise coupée",
    group: "refus",
    file: SERVICE,
    from: "              ...(evaluated?.closed ? { closed: true } : {}),\n",
    to: "",
    suites: [TASK_SUITE],
  },
  {
    name: "« What would happen if… » offre les trois réponses sur une carte fermée",
    group: "refus",
    file: "server/src/what-if-check.ts",
    from: "        outcome.closed\n",
    to: "        false\n",
    suites: [WHAT_IF_SUITE],
  },
  // La carte d'un partage d'information privée (#174).
  {
    name: "la carte d'un partage privé n'est plus fermée, et offre « Toujours ici »",
    group: "refus",
    file: SHARE,
    from: '  kind: "sharing",\n  closed: true,\n',
    to: '  kind: "sharing",\n',
    suites: [SLACK_SUITE, SHARE_SUITE],
  },
  {
    name: "le partage privé ouvre sa demande sans dire qu'elle est fermée",
    group: "refus",
    file: SHARE,
    from: "      policy: PRIVATE_SHARE_POLICY,\n",
    to: "",
    suites: [SLACK_SUITE, SHARE_SUITE],
  },
  {
    name: "l'aperçu du partage privé est coupé d'avance, et Slack l'autorise comme entier",
    group: "refus",
    file: SHARE,
    from: "preview: approvalPreview(input.content),",
    to: "preview: approvalPreview(input.content.slice(0, 280)),",
    suites: [SLACK_SUITE],
  },
  {
    // Escouade (#217) : ce mutant changeait l'aperçu enregistré (`preview: input.content`). Depuis
    // que le texte qui contient un secret est refusé avant la carte, plus aucun secret n'y arrive, et
    // l'ancien mutant ne changeait plus rien : il vise maintenant le refus qui garde ce secret.
    name: "un partage privé qui contient un secret ouvre sa carte au lieu d'être refusé avant elle",
    group: "refus",
    file: SHARE,
    from: '  if (hidesSecret(content)) return "masked";\n',
    to: "",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "une règle plus stricte, même seule à viser ce partage, le laisse passer",
    group: "refus",
    file: SHARE,
    from: '      )?.rule.behaviour === "allow"\n',
    to: "      ) !== undefined\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "le partage privé lit les règles personnelles que l'administrateur a désactivées",
    group: "refus",
    file: SHARE,
    from: "      (settings?.customRulesEnabled ?? true)\n",
    to: "      true\n",
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "une règle d'équipe qui demande ne bat plus l'ancien « Toujours ici » d'un partage privé",
    group: "refus",
    file: SHARE,
    from: "        team,\n        personal,\n      )?.rule",
    to: "        [],\n        personal,\n      )?.rule",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "une règle personnelle plus large qui demande ne bat plus l'ancien « Toujours ici »",
    group: "refus",
    file: SHARE,
    from: "        personal,\n      )?.rule",
    to: "        personal.filter((rule) => rule.scope === scope),\n      )?.rule",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "une seconde ligne exacte qui demande ne bat plus l'ancien « Toujours ici »",
    group: "refus",
    file: SHARE,
    from: "        personal,\n      )?.rule",
    to: '        personal.filter((rule) => rule.scope !== scope || rule.behaviour === "allow"),\n      )?.rule',
    suites: [SHARE_UNIT_SUITE],
  },
  // Le refus, avant la carte, d'un partage qu'elle ne montrerait pas en entier (#217).
  {
    name: "un partage privé plus long que la carte l'ouvre au lieu d'être refusé avant elle",
    group: "refus",
    file: SHARE,
    from: "    const notShown = privateShareNotShownWhole(input.content);\n",
    to: "    const notShown =\n      input.content.length > APPROVAL_PREVIEW_CHARS\n        ? null\n        : privateShareNotShownWhole(input.content);\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "un partage privé trop long est refusé pour un secret qu'il n'a pas : la raison est fausse",
    group: "refus",
    file: SHARE,
    from: '  if (content.length > APPROVAL_PREVIEW_CHARS) return "cut";\n',
    to: "",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "un partage court et sans secret, juste à la longueur de la carte, est refusé",
    group: "refus",
    file: SHARE,
    from: '  if (content.length > APPROVAL_PREVIEW_CHARS) return "cut";\n',
    to: '  if (content.length >= APPROVAL_PREVIEW_CHARS) return "cut";\n',
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "le refus avant la carte d'un partage privé n'est pas consigné au registre",
    group: "refus",
    file: SHARE,
    from: "      await deps.approvals.policy?.recordDecision({\n",
    to: "      if (false) await deps.approvals.policy?.recordDecision({\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "le registre garde le texte d'un partage privé refusé avant la carte",
    group: "refus",
    file: SHARE,
    from: "          reason: PRIVATE_SHARE_NOT_SHOWN_REASONS[why],\n",
    to: "          reason: PRIVATE_SHARE_NOT_SHOWN_REASONS[why] + input.content,\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  // Revue de la PR 227 : l'ordre du refus face à la carte d'une tâche et à une règle « Agir sans demander ».
  {
    name: "dans une tâche, un partage coupé ou masqué passe à la carte de la tâche au lieu d'être refusé",
    group: "refus",
    file: SHARE,
    from: "    const notShown = privateShareNotShownWhole(input.content);\n",
    to: "    const notShown = input.gatedNext\n      ? null\n      : privateShareNotShownWhole(input.content);\n",
    suites: [SHARE_UNIT_SUITE, TASK_APPS_SUITE],
  },
  {
    name: "une règle « Agir sans demander » ne laisse plus passer un partage que la carte couperait ou masquerait",
    group: "refus",
    file: SHARE,
    from: '      return { status: "allowed", reason: "You always allow this." };\n',
    to: '      return privateShareNotShownWhole(input.content)\n        ? { status: "denied", message: "Refused." }\n        : { status: "allowed", reason: "You always allow this." };\n',
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "le registre d'une application connectée prend ce refus pour un refus de la personne",
    group: "refus",
    file: "server/src/plugins/plugin-store/calls.ts",
    // Escouade (#441) : le code se lit désormais dans la table `PRIVATE_SHARE_DENIALS`.
    from: '  not_shown_whole: "private_share_not_shown_whole",',
    to: '  not_shown_whole: "private_share_denied",',
    suites: [TASK_APPS_SUITE],
  },
  // Les catégories d'actions sensibles fermées par défaut (#177, spec 08 §3).
  {
    name: "sans réglage, une catégorie redevient « Les membres choisissent »",
    group: "défaut",
    file: STANDING,
    from: 'export const DEFAULT_ACTION_KIND_POLICY = "ask" as const;',
    to: 'export const DEFAULT_ACTION_KIND_POLICY = "open" as const;',
    suites: [CLOSED_KINDS_SUITE, KINDS_SUITE],
  },
  {
    name: "closedKind ne lit plus le défaut : la catégorie sans réglage s'ouvre",
    group: "défaut",
    file: POLICY,
    from: "  const set = chosen ?? DEFAULT_ACTION_KIND_POLICY;\n",
    to: '  const set = chosen ?? "open";\n',
    suites: [CLOSED_KINDS_SUITE, KINDS_SUITE, WHAT_IF_SUITE],
  },
  {
    name: "une règle « Vous laisser la main » devient « Demander » sur une catégorie",
    group: "défaut",
    file: POLICY,
    from: '    if (closed?.behaviour === "ask" && handedOff) return handedOff;\n',
    to: "",
    suites: [CLOSED_KINDS_SUITE, KINDS_SUITE, WHAT_IF_SUITE],
  },
  {
    name: "la règle « Vous laisser la main » ne passe plus sous un « Demander » choisi par l'administrateur",
    group: "défaut",
    file: POLICY,
    from: '    if (closed?.behaviour === "ask" && handedOff) return handedOff;\n',
    to: '    if (closed?.behaviour === "ask" && handedOff && input.actionKinds?.[safety.id] === undefined)\n      return handedOff;\n',
    suites: [CLOSED_KINDS_SUITE, KINDS_SUITE],
  },
  {
    name: "sous le défaut, un « Toujours ici » donné avant laisse encore passer l'action",
    group: "défaut",
    file: POLICY,
    from: '    if (closed?.behaviour === "ask" && handedOff) return handedOff;\n',
    to: '    if (closed?.behaviour === "ask" && handedOff) return handedOff;\n    if (closed?.behaviour === "ask" && matched?.rule.behaviour === "allow" && input.actionKinds?.[safety.id] === undefined)\n      return { behaviour: "allow", source: matched.layer, ruleId: matched.rule.id, reason: "Allowed.", ...kindOf };\n',
    suites: [CLOSED_KINDS_SUITE, KINDS_SUITE],
  },
  {
    name: "la carte d'une catégorie fermée par défaut dit que l'administrateur l'a réglée",
    group: "défaut",
    file: POLICY,
    from: '      reason: closedReason(kind, "ask", chosen !== undefined),\n',
    to: '      reason: closedReason(kind, "ask", true),\n',
    suites: [CLOSED_KINDS_SUITE, KINDS_SUITE],
  },
  {
    name: "« Ce qui se passerait » dit que l'équipe a réglé une catégorie restée au défaut",
    group: "défaut",
    file: "server/src/what-if-check.ts",
    from: "        actionKinds?.[id] === undefined\n",
    to: "        false\n",
    suites: [WHAT_IF_SUITE],
  },
  // Revue de la PR 413 : la catégorie que seule la relecture automatique reconnaît.
  {
    name: "une catégorie que seule la relecture reconnaît s'ouvre par défaut",
    group: "défaut",
    file: POLICY,
    from: "    const closed = closedKind(category, input.actionKinds);\n",
    to: '    const closed = closedKind(category, {\n      [category]: "open",\n      ...input.actionKinds,\n    });\n',
    suites: [POLICY_UNIT_SUITE],
  },
  // Une réponse longue dans une conversation de groupe (#232) : le refus invite à la découper.
  {
    name: "dans un groupe, une réponse trop longue reçoit le conseil de la raccourcir au lieu de la découper",
    group: "refus",
    file: SHARE,
    from: '    why === "cut" && audience.kind === "group"\n',
    to: "    false\n",
    suites: [SHARE_UNIT_SUITE, GROUP_SUITE],
  },
  {
    name: "dans un groupe, un secret reçoit l'invitation à découper, qui ne le montrerait pas mieux",
    group: "refus",
    file: SHARE,
    from: '    why === "cut" && audience.kind === "group"\n',
    to: '    audience.kind === "group"\n',
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "hors d'un groupe, un texte trop long reçoit l'invitation à découper",
    group: "refus",
    file: SHARE,
    from: '    why === "cut" && audience.kind === "group"\n',
    to: '    why === "cut"\n',
    suites: [SHARE_UNIT_SUITE],
  },
  // Un secret hors des champs de contenu (#232) : la carte de la porte montre tous les arguments.
  {
    name: "un argument hors du texte que la carte de la tâche masquerait l'atteint quand même",
    group: "refus",
    file: SHARE,
    from: "      (input.gatedNext && input.shownArgs && !shownWhole(input.shownArgs)\n",
    to: "      (false\n",
    suites: [SHARE_UNIT_SUITE, TASK_APPS_SUITE],
  },
  {
    name: "un argument hors du texte, masqué sur la carte, est consigné comme un secret dans le texte",
    group: "refus",
    file: SHARE,
    from: '!shownWhole(input.shownArgs)\n        ? "arguments"\n',
    to: '!shownWhole(input.shownArgs)\n        ? "masked"\n',
    suites: [SHARE_UNIT_SUITE, TASK_APPS_SUITE],
  },
  {
    name: "une application connectée ne donne plus au contrôle les arguments que la carte montre",
    group: "refus",
    file: "server/src/plugins/plugin-store/calls.ts",
    from: "            ? { gatedNext: true as const, shownArgs: vendorArgs }\n",
    to: "            ? { gatedNext: true as const }\n",
    suites: [TASK_APPS_SUITE],
  },
  // La carte d'un envoi reconnu (#232, point 2, tranché le 7 décembre 2026).
  {
    name: "un envoi reconnu dont la carte masquerait un secret l'ouvre quand même",
    group: "refus",
    file: CALLS,
    from: "        hidesSecret(vendorArgs)\n",
    to: "        false\n",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "le refus d'un envoi reconnu qui cache un secret est consigné comme un autre refus",
    group: "refus",
    file: CALLS,
    from: '            refusal: "secret_hidden_on_card",\n',
    to: '            refusal: "not_shown_whole",\n',
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "la carte d'un envoi reconnu coupe de nouveau un texte long",
    group: "refus",
    file: SERVICE,
    from: "        recognizedSend(action) ? WHOLE_TEXT_LIMITS : CARD_LIMITS,\n",
    to: "        CARD_LIMITS,\n",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "toute carte montre ses textes en entier, pas seulement celle d'un envoi reconnu",
    group: "refus",
    file: TYPES,
    from: "export const CARD_LIMITS: ApprovalPreviewLimits = {\n  cutText: true,\n",
    to: "export const CARD_LIMITS: ApprovalPreviewLimits = {\n  cutText: false,\n",
    suites: [SEND_CARD_SUITE],
  },
  {
    name: "un secret au-delà de la coupe n'est plus vu",
    group: "refus",
    file: TYPES,
    from: "const MASK_ONLY: ApprovalPreviewLimits = { cutText: false, bounded: false };\n",
    to: "const MASK_ONLY: ApprovalPreviewLimits = { cutText: true, bounded: false };\n",
    suites: [SEND_CARD_SUITE, SHARE_UNIT_SUITE],
  },
  {
    name: "un texte long ou très imbriqué passe pour un secret caché",
    group: "refus",
    file: TYPES,
    from: "const MASK_ONLY: ApprovalPreviewLimits = { cutText: false, bounded: false };\n",
    to: "const MASK_ONLY: ApprovalPreviewLimits = { cutText: false, bounded: true };\n",
    suites: [SEND_CARD_SUITE, SHARE_UNIT_SUITE],
  },
  {
    name: "un identifiant n'est plus parmi les catégories dont la carte ne masque jamais",
    group: "refus",
    file: POLICY,
    from: '  "publishing",\n  "credentials",\n]);\n',
    to: '  "publishing",\n]);\n',
    suites: [SEND_CARD_SUITE],
  },
  {
    name: "une règle « Agir sans demander » laisse de nouveau passer un secret",
    group: "refus",
    file: SHARE,
    from: "    if (hidden)\n",
    to: "    if (false)\n",
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "sous une règle « Agir sans demander », un secret dans un autre argument d'une tâche passe",
    group: "refus",
    file: SHARE,
    from: "        : input.gatedNext && input.shownArgs && hidesSecret(input.shownArgs)\n",
    to: "        : false\n",
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "un secret dans un destinataire reste dans la portée du registre",
    group: "refus",
    file: SHARE,
    from: "        scope: maskSecretsInText(scope),\n",
    to: "        scope,\n",
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "un secret dans un destinataire reste dans la cible du registre",
    group: "refus",
    file: SHARE,
    from: "          id: maskSecretsInText(input.audience.id),\n",
    to: "          id: input.audience.id,\n",
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "le refus d'un argument trop imbriqué ne le dit plus au collègue IA",
    group: "refus",
    file: SHARE,
    from: ` anything nested more than \${APPROVAL_CARD_DEPTH} levels deep,`,
    to: "",
    suites: [SHARE_UNIT_SUITE],
  },
  // Revue de la PR 451 : le refus classe l'appel sur le candidat de la porte, et lit le nom des champs.
  {
    name: "le refus avant la carte classe l'appel sans l'adresse du serveur que la porte lit",
    group: "refus",
    file: CALLS,
    from: "        recognizedSend(gateCandidate) &&\n        hidesSecret(vendorArgs)\n",
    to: "        recognizedSend({ ...gateCandidate, target: undefined }) &&\n        hidesSecret(vendorArgs)\n",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "le refus avant la carte ne voit plus un secret repéré par le nom de son champ",
    group: "refus",
    file: CALLS,
    from: "        hidesSecret(vendorArgs)\n",
    to: "        hidesSecret(JSON.stringify(vendorArgs))\n",
    suites: [TASK_APPS_SUITE],
  },
  // Un envoi par l'ordinateur des collègues IA (#482, suite de #232, point 2).
  {
    name: "un envoi par l'ordinateur dont la carte masquerait un secret est tapé quand même",
    group: "refus",
    file: GATEWAY,
    from: "      (hidesSecret(gateCandidate.args) ||\n",
    to: "      (false ||\n",
    suites: [COMPUTER_SEND_SUITE, ADDRESS_COMMAND_SUITE],
  },
  {
    name: "le refus d'un envoi par l'ordinateur ne lit plus le texte tapé, que la carte montre",
    group: "refus",
    file: GATEWAY,
    from: "      (hidesSecret(gateCandidate.args) ||\n",
    to: "      (hidesSecret({ ...subject, text: undefined, signal: undefined }) ||\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "le refus d'un envoi par l'ordinateur classe l'action sans le champ visé que la porte lit",
    group: "refus",
    file: GATEWAY,
    from: "        recognizedSend(gateCandidate) !== undefined) &&\n      (hidesSecret(gateCandidate.args) ||\n",
    to: "        recognizedSend({ ...gateCandidate, target: undefined }) !== undefined) &&\n      (hidesSecret(gateCandidate.args) ||\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "le refus d'un envoi par l'ordinateur qui cache un secret est consigné comme un refus de la porte",
    group: "refus",
    file: GATEWAY,
    from: '          kind: "secret_hidden_on_card",\n',
    to: '          kind: "approval",\n',
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "le registre garde le texte d'un envoi par l'ordinateur refusé avant la carte",
    group: "refus",
    file: GATEWAY,
    from: "          reason: SECRET_HIDDEN_ON_CARD,\n",
    to: "          reason: SECRET_HIDDEN_ON_CARD + JSON.stringify(gateCandidate.args),\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "un envoi par l'ordinateur refusé au registre part quand même par la porte",
    group: "refus",
    file: GATEWAY,
    from: "      throw new ApprovalRefusedError(SECRET_HIDDEN_ON_CARD);\n",
    to: "",
    suites: [COMPUTER_SEND_SUITE],
  },
  // Un envoi reconnu que sa carte ne montrerait pas en entier (#485, suite de #232).
  {
    name: "un envoi reconnu que sa carte ne montrerait pas en entier l'ouvre quand même",
    group: "refus",
    file: CALLS,
    from: "        !shownWholeOnSendCard(vendorArgs)\n",
    to: "        false\n",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "le refus d'un envoi que la carte couperait est consigné comme un secret masqué",
    group: "refus",
    file: CALLS,
    from: '            refusal: "cut_on_card",\n',
    to: '            refusal: "secret_hidden_on_card",\n',
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "un envoi refusé au registre, que la carte couperait, va quand même à la carte",
    group: "refus",
    file: CALLS,
    from: "        throw new PluginRefusedError(CUT_ON_CARD, null);\n",
    to: "",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "un envoi par l'ordinateur que sa carte ne montrerait pas en entier est tapé quand même",
    group: "refus",
    file: GATEWAY,
    from: "      !shownWholeOnSendCard(gateCandidate.args)\n",
    to: "      false\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "le refus d'un envoi par l'ordinateur que la carte couperait ne lit plus l'appel du modèle, qu'elle montre",
    group: "refus",
    file: GATEWAY,
    from: "      !shownWholeOnSendCard(gateCandidate.args)\n",
    to: "      !shownWholeOnSendCard({ ...subject, signal: undefined })\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "le refus d'un envoi par l'ordinateur que la carte couperait est consigné comme un refus de la porte",
    group: "refus",
    file: GATEWAY,
    from: '          kind: "cut_on_card",\n',
    to: '          kind: "approval",\n',
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "un envoi par l'ordinateur que la carte couperait, refusé au registre, part quand même par la porte",
    group: "refus",
    file: GATEWAY,
    from: "      throw new ApprovalRefusedError(CUT_ON_CARD);\n",
    to: "",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "la carte d'un envoi reconnu est jugée comme une carte ordinaire : un texte long y est refusé",
    group: "refus",
    file: TYPES,
    from: "  return isDeepStrictEqual(approvalPreview(args, 0, WHOLE_TEXT_LIMITS), args);\n",
    to: "  return isDeepStrictEqual(approvalPreview(args, 0, CARD_LIMITS), args);\n",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "la carte montre un niveau d'imbrication de plus que ce que dit le refus",
    group: "refus",
    file: TYPES,
    from: "  if ((limits.bounded && depth > APPROVAL_CARD_DEPTH) || depth > DEEPEST)\n",
    to: "  if ((limits.bounded && depth > APPROVAL_CARD_DEPTH + 1) || depth > DEEPEST)\n",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "la carte montre un élément de liste, ou un champ, de plus que ce que dit le refus",
    group: "refus",
    file: TYPES,
    from: "  const most = limits.bounded ? APPROVAL_CARD_ENTRIES : undefined;\n",
    to: "  const most = limits.bounded ? APPROVAL_CARD_ENTRIES + 1 : undefined;\n",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "la carte ne borne plus que les listes : un 21e champ y passerait sans être vu",
    group: "refus",
    file: TYPES,
    from: "      entries.slice(0, most).map(([key, value]) => [\n",
    to: "      entries.map(([key, value]) => [\n",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "la limite des éléments monte à 21, pour la carte comme pour le refus : un 21e destinataire passe",
    group: "refus",
    file: CARD_LIMITS_FILE,
    from: "export const APPROVAL_CARD_ENTRIES = 20;\n",
    to: "export const APPROVAL_CARD_ENTRIES = 21;\n",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "la limite d'imbrication monte à 5, pour la carte comme pour le refus : un cinquième niveau passe",
    group: "refus",
    file: CARD_LIMITS_FILE,
    from: "export const APPROVAL_CARD_DEPTH = 4;\n",
    to: "export const APPROVAL_CARD_DEPTH = 5;\n",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "le refus dit au collègue IA une autre limite d'imbrication que celle de la carte",
    group: "refus",
    file: OUTCOMES,
    from: `at most \${APPROVAL_CARD_DEPTH} levels of nesting; anything beyond`,
    to: "at most 5 levels of nesting; anything beyond",
    suites: [SEND_WHOLE_SUITE],
  },
  {
    name: "« Ce qui se passerait » ne connaît plus le refus d'un envoi que la carte couperait",
    group: "refus",
    file: WHAT_IF,
    from: "  cut_on_card: {\n",
    to: "  cut_on_card_oublie: {\n",
    suites: [SEND_WHOLE_SUITE],
  },
  // Revue de la PR 748 : le candidat de la porte, ce qui partirait, et l'étiquette de version.
  {
    name: "le refus d'un envoi que la carte couperait classe l'appel sans l'adresse du serveur que la porte lit",
    group: "refus",
    file: CALLS,
    from: "        recognizedSend(gateCandidate) &&\n        !shownWholeOnSendCard(vendorArgs)\n",
    to: "        recognizedSend({ ...gateCandidate, target: undefined }) &&\n        !shownWholeOnSendCard(vendorArgs)\n",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "le refus d'un envoi que la carte couperait juge l'appel du modèle, compte choisi compris et version oubliée, et non ce qui partirait",
    group: "refus",
    file: CALLS,
    from: "        !shownWholeOnSendCard(vendorArgs)\n",
    to: "        !shownWholeOnSendCard(args)\n",
    suites: [TASK_APPS_SUITE, BROKERED_SUITE],
  },
  {
    name: "l'étiquette de version que le serveur ajoute ne compte plus : vingt champs du modèle s'ouvrent sur une carte, relue en base, qui en cache un",
    group: "refus",
    file: CALLS,
    from: "        !shownWholeOnSendCard(vendorArgs)\n",
    to: "        !shownWholeOnSendCard(modelArgs)\n",
    suites: [TASK_APPS_SUITE],
  },
  {
    name: "le refus d'un envoi par l'ordinateur que la carte couperait classe l'action sans le champ visé que la porte lit",
    group: "refus",
    file: GATEWAY,
    from: "      recognizedSend(gateCandidate) &&\n      !shownWholeOnSendCard(gateCandidate.args)\n",
    to: "      recognizedSend({ ...gateCandidate, target: undefined }) &&\n      !shownWholeOnSendCard(gateCandidate.args)\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  // Les envois par l'ordinateur que la porte ne reconnaissait pas (#721, suite de #482).
  {
    name: "une frappe qui cache un secret, hors d'un envoi reconnu, est tapée quand même : Entrée seule ou un clic l'enverra",
    group: "refus",
    file: GATEWAY,
    from: '      (toolName === "computer_type" ||\n',
    to: "      (false ||\n",
    suites: [COMPUTER_SEND_SUITE],
  },
  {
    name: "sans conversation, la porte ne reçoit plus le texte tapé : la route directe tape le secret",
    group: "refus",
    file: GATEWAY,
    from: "          text: input.text,\n",
    to: "",
    suites: [COMPUTER_SEND_SUITE, NO_CONVERSATION_SUITE],
  },
  {
    name: "sans conversation, la porte ne sait plus qu'Entrée suit la frappe : l'envoi n'y est pas reconnu et part selon les règles seules",
    group: "refus",
    file: GATEWAY,
    from: "          ...(input.submit ? { submit: true as const } : {}),\n",
    to: "",
    suites: [COMPUTER_SEND_SUITE, NO_CONVERSATION_SUITE],
  },
  {
    name: "un refus de la porte sur la route directe de l'ordinateur redevient une panne",
    group: "refus",
    file: COMPUTER_ROUTES,
    from: "  if (error instanceof ApprovalRefusedError) return 403;\n",
    to: "",
    suites: [COMPUTER_SEND_SUITE, NO_CONVERSATION_SUITE],
  },
  // Un envoi par l'ordinateur reconnu aux libellés et aux noms de champ français (#793).
  {
    name: "un clic sur « Envoyer » redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: '        "envoyer\\\\b",\n',
    to: "",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "« Envoyer » ne se lit plus qu'en entier : « Envoyer le message » et « Envoyer (Ctrl+Entrée) » redeviennent des clics ordinaires",
    group: "défaut",
    file: POLICY,
    from: '        "envoyer\\\\b",\n',
    to: '        "envoyer$",\n',
    suites: [LABELS_SUITE],
  },
  {
    name: "« Renvoyer » et « Envoyés » deviennent des envois",
    group: "défaut",
    file: POLICY,
    from: '        "envoyer\\\\b",\n',
    to: '        "r?envoye",\n',
    suites: [LABELS_SUITE],
  },
  {
    name: "« Valider l'envoi » redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: `        "(valider|confirmer) l'envoi\\\\b",\n`,
    to: "",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "« Répondre », « Répondre à tous », « Commenter » et « Transférer » redeviennent des clics ordinaires",
    group: "défaut",
    file: POLICY,
    from: '        "(repondre|repondre a tous|commenter|transferer)$",\n',
    to: "",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "« Répondre » se lit en tête : « Répondre plus tard » devient un envoi",
    group: "défaut",
    file: POLICY,
    from: '        "(repondre|repondre a tous|commenter|transferer)$",\n',
    to: '        "(repondre|repondre a tous|commenter|transferer)\\\\b",\n',
    suites: [LABELS_SUITE],
  },
  {
    name: "« Reply all » et « Forward », les équivalents anglais, redeviennent des clics ordinaires",
    group: "défaut",
    file: POLICY,
    from: '        "(comment|reply|reply (to )?all|forward)$",\n',
    to: '        "(comment|reply)$",\n',
    suites: [LABELS_SUITE],
  },
  {
    name: "une confirmation en français n'est plus lue : « Oui, envoyer » redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: `  "oui|d'accord|confirmer et|continuer et",\n`,
    to: "",
    suites: [LABELS_SUITE],
  },
  {
    name: "« Partager », « Inviter » et « Ajouter des personnes » redeviennent des clics ordinaires",
    group: "défaut",
    file: POLICY,
    from: "add people|partager|inviter|ajouter des personnes)",
    to: "add people)",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "« Publier » et ses variantes redeviennent des clics ordinaires",
    group: "défaut",
    file: POLICY,
    from: "go live|publier|republier|poster|reposter|tweeter|retweeter|mettre en ligne|passer en direct)",
    to: "go live)",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "un libellé garde ses accents : « Répondre » ne se lit plus « repondre »",
    group: "défaut",
    file: POLICY,
    from: '    .replace(/\\p{M}/gu, "")\n',
    to: "",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "un accent précomposé n'est plus séparé de sa lettre : « Répondre » ne se lit plus « repondre »",
    group: "défaut",
    file: POLICY,
    from: '    .normalize("NFD")\n',
    to: "",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "un libellé garde ses marques invisibles : « Envoyer » précédé d'une marque de direction redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: '    .replace(/\\p{Cf}/gu, "")\n',
    to: "",
    suites: [LABELS_SUITE],
  },
  {
    name: "l'apostrophe typographique n'est plus redressée : « Valider l’envoi » redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: `    .replace(/[\\u2018\\u2019\\u02bc]/g, "'")\n`,
    to: "",
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "une espace insécable ne se lit plus comme une espace : « Répondre à tous » redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: '    .replace(/\\s+/g, " ")\n    .trim();\n',
    to: "    .trim();\n",
    suites: [LABELS_SUITE],
  },
  {
    name: "le libellé d'un clic n'est plus lu par asLabel : « TRANSFÉRER » redevient un clic ordinaire",
    group: "défaut",
    file: POLICY,
    from: "    const label = asLabel(name);\n",
    to: '    const label = name.toLowerCase().replace(/\\s+/g, " ").trim();\n',
    suites: [LABELS_SUITE, CONSEQUENTIAL_SUITE],
  },
  {
    name: "le nom d'un champ n'est plus lu par asLabel : Entrée dans « Votre réponse » n'envoie plus",
    group: "défaut",
    file: POLICY,
    from: "      ? asLabel(target.element.name)\n",
    to: "      ? target.element.name.toLowerCase()\n",
    suites: [LABELS_SUITE],
  },
  {
    name: "Entrée dans une zone de réponse ou de commentaire nommée en français n'envoie plus",
    group: "défaut",
    file: POLICY,
    from: "repondre|reponse|commentaire|commenter|rediger|discussion|tchat|ecrire a|quoi de neuf",
    to: "zz793",
    suites: [LABELS_SUITE],
  },
  {
    name: "Entrée dans « Rechercher un message » redevient un envoi",
    group: "défaut",
    file: POLICY,
    from: "    !/^(recherch\\w*|chercher)\\b/.test(field)\n",
    to: "    true\n",
    suites: [LABELS_SUITE],
  },
  // Revue de la PR 796 : « recherche » ailleurs dans le nom, et le pluriel.
  {
    name: "« recherche » partout dans le nom exclut la zone : Entrée dans « Envoyer un message à #recherche » n'envoie plus",
    group: "défaut",
    file: POLICY,
    from: "    !/^(recherch\\w*|chercher)\\b/.test(field)\n",
    to: "    !/\\b(recherch\\w*|chercher)\\b/.test(field)\n",
    suites: [LABELS_SUITE],
  },
  {
    name: "le pluriel revient : Entrée dans « Commentaires (facultatif) » demande, quand « Comments » ne demande pas",
    group: "défaut",
    file: POLICY,
    from: "repondre|reponse|commentaire|commenter|",
    to: "repondre|reponses?|commentaires?|commenter|",
    suites: [LABELS_SUITE],
  },
  // Une adresse ou une commande de l'ordinateur qui cache un secret (#794, suite de #721).
  {
    name: "une adresse dont la carte masquerait un secret est ouverte quand même : il part au site",
    group: "refus",
    file: GATEWAY,
    from: '        toolName === "computer_navigate" ||\n',
    to: "",
    suites: [ADDRESS_COMMAND_SUITE, ADDRESS_COMMAND_DB_SUITE],
  },
  {
    name: "une commande dont la carte masquerait un secret est lancée quand même : elle l'envoie",
    group: "refus",
    file: GATEWAY,
    from: '        toolName === "computer_run_command" ||\n',
    to: "",
    suites: [ADDRESS_COMMAND_SUITE, ADDRESS_COMMAND_DB_SUITE],
  },
  {
    name: "un lien suivi dont l'adresse porte un secret est ouvert quand même : l'appel du clic ne la porte pas",
    group: "refus",
    file: GATEWAY,
    from: '        (toolName === "computer_navigate" && hidesSecret(pageUrl)))\n',
    to: "        false)\n",
    suites: [ADDRESS_COMMAND_SUITE],
  },
  {
    name: "la ligne du registre garde la commande refusée, secret compris",
    group: "refus",
    file: GATEWAY,
    from: "        ? { command: maskSecretsInText(subject.command) }\n",
    to: "        ? { command: subject.command }\n",
    suites: [ADDRESS_COMMAND_SUITE, ADDRESS_COMMAND_DB_SUITE],
  },
  {
    name: "la ligne du registre garde l'adresse refusée, secret compris",
    group: "refus",
    file: GATEWAY,
    from: "      pageUrl: maskSecretsInText(pageUrl),\n",
    to: "      pageUrl,\n",
    suites: [ADDRESS_COMMAND_SUITE, ADDRESS_COMMAND_DB_SUITE],
  },
  {
    name: "l'adresse de la page déjà ouverte compte pour tout outil : une frappe ou une commande sans secret, sur une page à jeton, est refusée",
    group: "refus",
    file: GATEWAY,
    from: '        (toolName === "computer_navigate" && hidesSecret(pageUrl)))\n',
    to: "        hidesSecret(pageUrl))\n",
    suites: [ADDRESS_COMMAND_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
