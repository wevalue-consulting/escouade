// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#423, #454) : ce qu'un appel resté sans réponse a pu faire, décidé une fois pour les
 * trois endroits qui en répondent :
 * - le navigateur, au message suivant (`repairUnansweredToolCalls`, `app/src/lib/copilot/repair-history.ts`) ;
 * - le serveur, dans un tour sans navigateur (routine, tâche, consultation), qui relit le fil
 *   enregistré (`sanitizeSeededHistory`, `toolkit/src/history-sanitize.ts`) ;
 * - les harnais livrés, en dernier recours (`NO_ANSWER_CAME`, `agent-bot`, `agent-langgraph`).
 *
 * LA RÈGLE DU PILOTE : DANS LE DOUTE, C'EST « PEUT-ÊTRE FAIT ». Un outil qui peut écrire n'est
 * jamais dit « non exécuté » sans preuve qu'il n'est pas parti. Après un Stop, un appel déjà parti
 * va à son terme (PR 417 pour les applications ; une commande, un fichier écrit, un relais aussi),
 * mais sa réponse n'arrive pas dans le fil. Dit « Not run: … Run it again », il était refait.
 *
 * Un appel sans réponse reçoit `MAYBE_RUN` quand il a pu écrire :
 * - un outil d'application (`mcp__<serveur>__<outil>`) que la liste des outils du collègue IA ne
 *   marque pas comme lecture (`reads`, #423) ; sans liste, tout outil d'application ;
 * - un outil hors application, exécuté par le serveur ou par le harnais du collègue IA, qui écrit
 *   (`WRITES_OUTSIDE_APPS`, outil par outil ci-dessous, #454) ;
 * - dans un tour sans navigateur seulement, une action d'ordinateur qui n'est pas un regard
 *   (`computerActionMayHaveRun`, #454) : là, c'est le serveur qui l'exécute
 *   (`server/src/computer/headless-tools.ts`), et un tour arrêté par son délai ou par un Stop se
 *   démonte sans en rendre la réponse, alors que l'ordinateur a pu l'avoir reçue.
 *
 * Dans un tour sans navigateur, une action d'ordinateur, un relais ou un sous-agent dont le travail
 * peut continuer après l'arrêt du tour (`MAY_STILL_RUN`, #516) reçoivent une phrase à eux : la
 * consigne de ne pas les refaire dans ce tour, au lieu de « vérifie avant de refaire ».
 *
 * Tout autre appel garde « non exécuté » : une lecture refaite ne fait rien deux fois. Dans la
 * conversation ouverte dans le navigateur, une étape qu'il exécute lui-même (ordinateur, carte,
 * composant) et qu'il n'a jamais faite parce que le flux a cassé n'a pas eu lieu ; un Stop pendant
 * qu'elle partait, lui, la dit peut-être faite (`stoppedComputerCall`). Le nom d'un outil qu'un
 * collègue IA externe exécute lui-même, inconnu ici, garde aussi « non exécuté » : rien ne dit ce
 * qu'il fait (limite écrite dans la PR de #454).
 */

/** Le nom que porte, dans la conversation, l'appel d'un outil d'application (`toolNameFor`). */
export const APP_TOOL_PREFIX = "mcp__";

/** Aucune lecture connue : tout appel d'application y est une écriture. */
export const NO_KNOWN_READS: ReadonlySet<string> = new Set();

/**
 * Escouade (#454) : les outils hors application qui peuvent écrire, par leur nom dans la
 * conversation, avec ce qu'ils écrivent. Aucun ne passe par le navigateur : le serveur les exécute
 * (`server/src/index.ts`, `server/src/agents/`, `server/src/memory/`, `server/src/host-access/`), ou
 * le harnais du collègue IA (Claude Code, `app/src/lib/copilot/coding-tools.tsx`).
 *
 * Restent « non exécutés », parce qu'ils ne font que lire ou ne laissent rien derrière eux :
 * `host_list_folders`, `host_list_files`, `host_read_file`, `recall_personal_memory`,
 * `list_follow_ups`, `list_goals`, `search_tools`, `load_skill`, `show_app_access` et `offer_check_in` (leur carte
 * vient de leur réponse, perdue avec elle), et, dans le harnais, `Read`, `Grep`, `Glob`, `LS`,
 * `WebFetch`, `WebSearch`, `TodoWrite` et `TaskUpdate` (la liste de tâches du harnais, réécrite à
 * l'identique). Les actions d'ordinateur ont leur propre règle (`computerActionMayHaveRun`).
 */
export const WRITES_OUTSIDE_APPS: ReadonlyMap<string, string> = new Map([
  // Le harnais de Claude Code, sur la machine du collègue IA.
  ["Bash", "une commande lancée"],
  ["Write", "un fichier écrit"],
  ["Edit", "un fichier modifié"],
  ["MultiEdit", "un fichier modifié"],
  ["NotebookEdit", "un carnet modifié"],
  ["Task", "un sous-agent du harnais, qui peut écrire"],
  ["Agent", "un sous-agent du harnais, qui peut écrire"],
  ["TaskCreate", "une tâche ajoutée à la liste du harnais"],
  // Les dossiers du poste de la personne (`host-access/tools.ts`).
  ["host_write_file", "un fichier écrit sur le poste"],
  ["host_run_command", "une commande lancée sur le poste"],
  // Le relais et la consultation (`agents/handoff-tool.ts`, `agents/subagent.ts`).
  ["message_bot", "un travail remis à un autre collègue IA"],
  [
    "run_subagent",
    "un sous-agent, qui peut écrire, ou une consultation, qui a pu commencer",
  ],
  ["ask_person", "une question posée à la personne"],
  // Escouade (#429) : la réaction sur un message de la personne (`toolkit/src/copilotkit/reactions.ts`).
  ["react_to_message", "une réaction posée sur le message de la personne"],
  // La mémoire de la personne (`memory/tools.ts`).
  ["remember_personal_fact", "un souvenir enregistré"],
  ["save_observed_memory", "un souvenir enregistré"],
  ["forget_personal_memory", "un souvenir effacé"],
  // Les points de suivi (`agents/wake-up.ts`).
  ["schedule_follow_up", "un point de suivi programmé"],
  ["cancel_follow_up", "un point de suivi annulé"],
  // Les objectifs (`responsibilities/tools.ts`, `responsibilities/chat-tools.ts`).
  ["create_goal", "un objectif créé"],
  ["update_goal", "un objectif modifié"],
  ["report_goal_progress", "un avancement enregistré"],
  ["run_goal", "un objectif lancé"],
  ["pause_goal", "un objectif mis en pause"],
  ["resume_goal", "un objectif repris"],
  ["complete_goal", "un objectif terminé, pour de bon"],
  // Le registre, dans un tour sans navigateur (`computer/headless-tools.ts`).
  ["report_refusal", "un refus inscrit au registre"],
  // Le bilan proactif (`proactive/engine.ts`).
  ["suggest_next_step", "une prochaine étape proposée"],
  ["clear_next_step", "une prochaine étape retirée"],
  ["form_memory", "un souvenir formé"],
]);

/**
 * Si un appel resté sans réponse a pu écrire. `reads` : les outils d'application connus pour ne
 * faire que lire (`readsOf` côté navigateur) ; sans eux, tout outil d'application a pu écrire.
 */
export function mayHaveWritten(
  name: string,
  reads: ReadonlySet<string> = NO_KNOWN_READS,
): boolean {
  if (name.startsWith(APP_TOOL_PREFIX)) return !reads.has(name);
  return WRITES_OUTSIDE_APPS.has(name);
}

/** Le nom que portent, dans la conversation, les outils de l'ordinateur du collègue IA. */
export const COMPUTER_TOOL_PREFIX = "computer_";

/**
 * Escouade (#454) : les regards de l'ordinateur, qui ne changent rien. Les mêmes que les chemins
 * `LOOKS_ONLY` de `app/src/lib/computers/call.ts`, par le nom de leur outil.
 */
export const COMPUTER_LOOKS: ReadonlySet<string> = new Set([
  "computer_snapshot",
  "computer_screenshot",
  "computer_read",
  "computer_list_files",
  "computer_read_file",
]);

/**
 * Escouade (#454) : si une action d'ordinateur restée sans réponse a pu avoir lieu, quand c'est le
 * serveur qui l'exécute (un tour sans navigateur). Toute action qui n'est pas un regard : un clic,
 * une saisie, une page ouverte, une commande, un fichier écrit, une demande faite à la personne.
 * Un outil d'ordinateur ajouté plus tard est une action tant qu'il n'est pas inscrit ici en regard.
 */
export function computerActionMayHaveRun(name: string): boolean {
  return name.startsWith(COMPUTER_TOOL_PREFIX) && !COMPUTER_LOOKS.has(name);
}

/**
 * Escouade (#516) : les outils hors application dont le travail peut continuer après l'arrêt du tour
 * qui les a appelés, mesuré outil par outil. Dans un tour sans navigateur, restés sans réponse, ils
 * reçoivent la consigne de ne pas être refaits dans ce tour (`MAYBE_STILL_RUNNING`), comme une action
 * d'ordinateur, et non « vérifie avant de refaire » : vérifier ne voit pas encore leur effet.
 * - `message_bot`, le relais : l'outil n'écoute pas l'arrêt du tour. Coupé pendant l'appel, il peut
 *   partir quand même, après le tour (`server/tests/agent-handoff-tool.test.ts`), sauf si une
 *   validation, le partage privé ou le bureau des relais le retiennent ; parti, l'autre collègue IA
 *   répond plus tard, dans un message à part.
 * - `run_subagent`, le sous-agent et la consultation : leur tour s'arrête avec celui qui les a
 *   demandés, mais l'appel qu'il avait en cours peut aller à son terme après lui
 *   (`server/tests/subagent.integration.test.ts`) : une écriture chez une application, une action
 *   d'ordinateur, un relais.
 *
 * `host_run_command` n'y est pas : le courtier des dossiers du poste n'est pas branché dans Escouade
 * (`server/tests/non-retenu.test.ts`), et aucune commande du poste ne part de son serveur. Un outil
 * ajouté ici l'est avec la mesure qui le montre.
 */
export const MAY_STILL_RUN: ReadonlySet<string> = new Set([
  "message_bot",
  "run_subagent",
]);
