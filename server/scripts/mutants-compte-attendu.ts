// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants d'une tâche programmée arrêtée sur un compte à connecter (#2021) : son passage attend la
 * personne au lieu de se lire « Exécutée », reprend une seule fois après la connexion, et n'attend ni
 * sans fin ni pour quelqu'un d'autre.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-compte-attendu.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-compte-attendu.ts 1 4   # seulement ces numéros
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const SUITE = "server/tests/tache-attend-un-compte.integration.test.ts";
const ECRAN = "app/tests/tache-vous-attend.test.tsx";

const ATTENTE = "server/src/plugins/connexion-attendue.ts";
const REPRISE = "server/src/plugins/connexion-reprise.ts";
const CARTE = "server/src/plugins/app-access-tool.ts";
const OUTILS = "server/src/plugins/tools.ts";
const PAGE = "app/src/components/routines/routines-list.tsx";

const mutant = (
  name: string,
  file: string,
  from: string,
  to: string,
  suite = SUITE,
): Mutant => ({ name, group: "compte", file, from, to, suites: [suite] });

const MUTANTS: Mutant[] = [
  mutant(
    "le refus rendu au modèle : le passage se lit « Exécutée », comme avant",
    OUTILS,
    "          if (attente) throw attente;\n",
    "",
  ),
  mutant(
    "un sous-agent arrête son tour sur une attente que rien ne reprend",
    ATTENTE,
    "fil && fil !== contexte.threadId",
    "fil && false",
  ),
  mutant(
    "un compte partagé fait attendre une personne qui n'y peut rien",
    ATTENTE,
    'refus.reason !== "shared"',
    "true",
  ),
  mutant(
    "la carte demandée par le collègue IA arrête le tour",
    ATTENTE,
    'refus.reason !== "access"',
    "true",
  ),
  mutant(
    "la tâche d'une autre personne",
    ATTENTE,
    "          eq(routines.ownerUserId, ownerUserId),\n",
    "",
  ),
  mutant(
    "une relance ou un point de suivi attend sans passage",
    ATTENTE,
    "    if (!tache) return null;\n",
    "",
  ),
  mutant(
    "une connexion d'avant l'appel relance le tour",
    REPRISE,
    "connecte && Date.parse(connecte) > depuis",
    "connecte",
  ),
  mutant(
    "un compte dont l'accès est retiré passe pour connecté",
    REPRISE,
    'app?.access.state === "ready" ? app.access.connectedAt : null',
    "app?.access.connectedAt ?? null",
  ),
  mutant(
    "toutes les nuits manquées repartent ensemble",
    REPRISE,
    "  return suivant ? EXECUTION_REMPLACEE : null;\n",
    "  return suivant && false ? EXECUTION_REMPLACEE : null;\n",
  ),
  mutant(
    "la plus ancienne reprend, et non la plus récente",
    REPRISE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte cherché dans le code.
    "${routineRuns.startedAt} > (select",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte mis à sa place.
    "${routineRuns.startedAt} < (select",
  ),
  mutant(
    "le passage attend sans fin",
    REPRISE,
    "age > COMPTE_ATTENDU_MAX_MS",
    "age > Number.POSITIVE_INFINITY",
  ),
  mutant(
    "la veille d'une tâche supprimée ne finit jamais",
    REPRISE,
    "(age < PASSAGE_ECRIT_MS ? encore() : finir(item))",
    "encore()",
  ),
  mutant(
    "une veille finie avant que le passage soit écrit",
    REPRISE,
    "(age < PASSAGE_ECRIT_MS ? encore() : finir(item))",
    "finir(item)",
  ),
  mutant(
    "la conversation ne dit pas ce qui est attendu",
    REPRISE,
    "    if (!suite.success || !error) return true;\n",
    "    return true;\n",
  ),
  mutant(
    "le collègue IA croit son appel fait",
    REPRISE,
    "so this call did nothing.",
    "and is now.",
  ),
  mutant(
    "la carte demandée au lieu de l'application laisse le passage « Exécutée »",
    CARTE,
    "          if (attente) throw attente;\n",
    "",
  ),
  mutant(
    "un accès retiré, vu par la carte, ne fait pas attendre",
    CARTE,
    ' || access.state === "reconnect") {',
    ") {",
  ),
  mutant(
    "une tâche désactivée repart à la connexion",
    REPRISE,
    "  if (!passage.enabled) return TACHE_DESACTIVEE;\n",
    "",
  ),
  mutant(
    "un passage plus récent qui tourne encore ne compte pas",
    REPRISE,
    "          isNull(routineRuns.status),\n",
    "",
  ),
  mutant(
    "rien n'est relu juste avant la reprise",
    REPRISE,
    "      const raison = item.cutOff\n",
    "      const raison = item\n",
  ),
  mutant(
    "la page dit « Terminée »",
    PAGE,
    '  if (lastRun.status === "waiting") {\n',
    '  if (lastRun.status === "waiting" && false) {\n',
    ECRAN,
  ),
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([SUITE]) });
