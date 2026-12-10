// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la trace obligatoire (#549, décision du 10 décembre 2026) : un changement et sa trace
 * s'écrivent dans la même transaction, et les gestes d'arrêt se font même quand le registre est en
 * panne. Un mutant au moins par classement :
 *
 * - **changement** : l'inscription sur la transaction du changement, le refus du registre qui la
 *   défait, la réponse 503 `audit.write_failed`, et la trace d'un changement par magasin (créer un
 *   collègue IA, le reprendre, le réinitialiser, rendre l'accès par l'annuaire) ;
 * - **geste d'arrêt** : la pause, la suppression d'un collègue IA et la désactivation d'une routine
 *   se font sans attendre le registre ;
 * - **refus** : un refus reste un refus quand sa ligne ne s'écrit pas ;
 * - **évènement extérieur** : un évènement qui lance le travail d'un collègue IA est rangé avec sa
 *   trace, ou pas du tout.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-trace-obligatoire.ts        # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-trace-obligatoire.ts 1 4    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Sans
 * `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non mesurés,
 * et le script sort en erreur.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const INTEGRATION = "server/tests/trace-obligatoire.integration.test.ts";
const UNITAIRE = "server/tests/trace-obligatoire.test.ts";
const COLLEGUES = "server/tests/bot-lifecycle-audit.test.ts";
const CYCLE = "server/tests/bot-lifecycle-routes.test.ts";
const DECLENCHEURS = "server/tests/responsibility-triggers.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([INTEGRATION]);

// Les fichiers mutés.
const TRACE = "server/src/trace-obligatoire.ts";
const PROFILS = "server/src/agents/profile-store.ts";
const CYCLE_DE_VIE = "server/src/agents/lifecycle.ts";
const REINITIALISER = "server/src/agents/lifecycle-reset.ts";
const ROUTES_CYCLE = "server/src/agents/lifecycle-routes.ts";
const ROUTES_COLLEGUES = "server/src/agents/routes.ts";
const CONTROLES = "server/src/admin/controls.ts";
const SCIM = "server/src/auth/scim.ts";
const DECLENCHEMENT = "server/src/responsibilities/trigger-routes.ts";
const EVENEMENTS = "server/src/responsibilities/store.ts";

/** Le passage qui écrit au journal une ligne manquée, dans les deux fichiers de routes. */
const AU_MIEUX =
  '    } catch (error) {\n      console.error(\n        JSON.stringify({\n          type: "bot-audit-write-failed",';
const AU_MIEUX_ATTEND =
  '    } catch (error) {\n      if (error) throw error;\n      console.error(\n        JSON.stringify({\n          type: "bot-audit-write-failed",';

const MUTANTS: Mutant[] = [
  // Changement : l'inscription.
  {
    name: "la trace s'écrit à côté de la transaction du changement, pas dedans",
    group: "changement",
    file: TRACE,
    from: "    const registre = auditStore.dans\n      ? auditStore.dans(transaction)\n      : auditStore;",
    to: "    const registre = auditStore;",
    suites: [UNITAIRE, INTEGRATION],
  },
  {
    name: "un refus du registre est avalé, et le changement se fait sans trace",
    group: "changement",
    file: TRACE,
    from: "      throw new TraceRefuseeError(event.eventType, error);",
    to: "      void error;",
    suites: [UNITAIRE, INTEGRATION],
  },
  {
    name: "un changement refusé faute de trace répond 500, sans code",
    group: "changement",
    file: TRACE,
    from: '  return context.json(personError("audit.write_failed"), 503);',
    to: '  return context.json({ error: "Internal error" }, 500);',
    suites: [UNITAIRE, COLLEGUES],
  },
  // Changement : chaque magasin écrit la trace dans sa transaction.
  {
    name: "créer un collègue IA n'écrit pas sa trace",
    group: "changement",
    file: PROFILS,
    from: "        await inscrire?.(transaction, profile);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "reprendre un collègue IA s'écrit hors de la transaction de sa trace",
    group: "changement",
    file: CYCLE_DE_VIE,
    from: "        await upsert(ownerUserId, agentId, { pausedAt: null }, transaction);",
    to: "        await upsert(ownerUserId, agentId, { pausedAt: null });",
    suites: [INTEGRATION],
  },
  {
    name: "réinitialiser un collègue IA n'écrit pas sa trace",
    group: "changement",
    file: REINITIALISER,
    from: "        await inscrire?.(transaction, plan);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "l'annuaire rend l'accès hors de la transaction de sa trace",
    group: "changement",
    file: SCIM,
    from: "      await transaction\n        .delete(revokedAccess)",
    to: "      await deps.database\n        .delete(revokedAccess)",
    suites: [INTEGRATION],
  },
  // Geste d'arrêt.
  {
    name: "la pause attend le registre : un registre en panne empêche d'arrêter un collègue IA",
    group: "geste d'arrêt",
    file: ROUTES_CYCLE,
    from: AU_MIEUX,
    to: AU_MIEUX_ATTEND,
    suites: [CYCLE, INTEGRATION],
  },
  {
    name: "supprimer un collègue IA, et un refus, attendent le registre",
    group: "geste d'arrêt",
    file: ROUTES_COLLEGUES,
    from: AU_MIEUX,
    to: AU_MIEUX_ATTEND,
    suites: [COLLEGUES, INTEGRATION],
  },
  {
    name: "désactiver une routine attend le registre",
    group: "geste d'arrêt",
    file: CONTROLES,
    from: "    await setEnabled(ownerUserId, id, false);\n    await stop(event);",
    to: "    await setEnabled(\n      ownerUserId,\n      id,\n      false,\n      inscription(auditStore, () => event),\n    );",
    suites: [INTEGRATION],
  },
  // Refus.
  {
    name: "un refus dont la ligne ne s'écrit pas devient une panne du serveur",
    group: "refus",
    file: ROUTES_COLLEGUES,
    from: '    await record(context, "bot.isolation_refused", agentId, {',
    to: '    await inscription(auditStore, () =>\n      ligne(context, "bot.isolation_refused", agentId),\n    )({} as never, undefined);\n    await record(context, "bot.isolation_refused", agentId, {',
    suites: [COLLEGUES],
  },
  // Évènement extérieur.
  {
    name: "un évènement extérieur est rangé et lancé sans sa trace",
    group: "évènement extérieur",
    file: DECLENCHEMENT,
    from: "    inscription<ResponsibilityEventResult>(deps.auditStore, (ingested) => ({",
    to: "    inscription<ResponsibilityEventResult>(undefined, (ingested) => ({",
    suites: [DECLENCHEURS],
  },
  {
    name: "le magasin range l'évènement sans écrire sa trace",
    group: "évènement extérieur",
    file: EVENEMENTS,
    from: "        await inscrire?.(transaction, result);\n",
    to: "",
    suites: [INTEGRATION],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
