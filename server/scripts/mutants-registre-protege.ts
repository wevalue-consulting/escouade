// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du registre protégé et de son export (#549).
 *
 * - la procédure de l'exploitant (`server/sql/registre/proteger.sql`) : la table, sa fonction, le
 *   schéma `public` et la base quittent le compte de l'application ; il garde ajouter et lire ; la
 *   vérification finale ; ce que le compte a pu poser avant ; le corps des deux fonctions ;
 * - le compte ordinaire de la composition et de l'image (`compte-application.sql`,
 *   `docker/s6/scripts/registre-proteger.sh`) ;
 * - la purge, par la seule fonction du rôle propriétaire, qui garde la plus longue des deux durées
 *   (`server/src/audit-retention.ts`, migration 0108) ;
 * - ce que le serveur dit de la protection (`server/src/registre-protection.ts`, la route
 *   d'administration) ;
 * - l'export d'une période entière : sans plafond, tiré par le client, l'empreinte SHA-256 des
 *   octets envoyés, les deux lignes au registre (`server/src/audit.ts`, `server/src/app.ts`).
 *
 * La procédure se juge sous un vrai compte d'application : il faut `TEST_DATABASE_URL`, avec un
 * compte qui crée des rôles.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-registre-protege.ts        # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-registre-protege.ts 1 4    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Sans
 * `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non mesurés,
 * et le script sort en erreur.
 *
 * Non couvert ici : l'écran (`app/src/components/admin/controls/registre-section.tsx`), qui ne décide
 * rien et montre ce que le serveur répond (`app/tests/audit-export-lien.test.tsx`), et
 * `docker/s6/scripts/postgres-init.sh`, qui ne tourne que dans l'image.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const INTEGRATION = "server/tests/registre-protege.integration.test.ts";
const UNITAIRE = "server/tests/registre-protege.test.ts";
const EXPORT = "server/tests/audit-export.test.ts";
const RETENTION = "server/tests/audit-retention.integration.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([INTEGRATION, RETENTION]);

// Les fichiers mutés.
const PROTEGER = "server/sql/registre/proteger.sql";
const COMPTE = "server/sql/registre/compte-application.sql";
const AIDE = "docker/s6/scripts/registre-proteger.sh";
const MIGRATION = "server/drizzle/0108_registre_protege.sql";
const PURGE = "server/src/audit-retention.ts";
const PROTECTION = "server/src/registre-protection.ts";
const AUDIT = "server/src/audit.ts";
const APP = "server/src/app.ts";

const MUTANTS: Mutant[] = [
  // La procédure.
  {
    name: "la procédure rend la table au compte de l'application après l'avoir protégée",
    group: "procédure",
    file: PROTEGER,
    from: "$proteger$;\n\nCOMMIT;",
    to: "$proteger$;\n\nDO $rendre$ BEGIN EXECUTE format('ALTER TABLE public.audit_events OWNER TO %I', current_setting('escouade.compte_application')); END $rendre$;\n\nCOMMIT;",
    suites: [INTEGRATION],
  },
  {
    name: "la table reste au compte de l'application, et la vérification finale ne le voit pas",
    group: "procédure",
    file: PROTEGER,
    from: "  EXECUTE format('ALTER TABLE public.audit_events OWNER TO %I', proprietaire);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "le schéma public reste au compte de l'application, qui peut supprimer la table entière",
    group: "procédure",
    file: PROTEGER,
    from: "    EXECUTE format('ALTER SCHEMA public OWNER TO %I', proprietaire);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "le compte de l'application garde le droit de supprimer des lignes",
    group: "procédure",
    file: PROTEGER,
    from: "  EXECUTE format('GRANT SELECT, INSERT ON public.audit_events TO %I', application);",
    to: "  EXECUTE format('GRANT SELECT, INSERT, DELETE ON public.audit_events TO %I', application);",
    suites: [INTEGRATION],
  },
  {
    name: "la procédure accepte un superutilisateur comme compte de l'application",
    group: "procédure",
    file: PROTEGER,
    from: "  IF (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = application) THEN",
    to: "  IF false THEN",
    suites: [INTEGRATION],
  },
  {
    name: "la procédure garde un déclencheur posé par le compte de l'application",
    group: "procédure",
    file: PROTEGER,
    from: "      AND tgname NOT IN ('audit_events_append_only', 'audit_events_no_truncate')\n",
    to: "      AND tgname NOT IN ('audit_events_append_only', 'audit_events_no_truncate', 'porte_derobee')\n",
    suites: [INTEGRATION],
  },
  {
    name: "la purge réécrite par la procédure garde la plus courte des deux durées",
    group: "purge",
    file: PROTEGER,
    from: "    duree := greatest(jours_demandes, plancher);",
    to: "    duree := least(jours_demandes, plancher);",
    suites: [INTEGRATION, UNITAIRE],
  },
  {
    name: "la purge réécrite par la procédure ne déclare plus la durée au déclencheur",
    group: "purge",
    file: PROTEGER,
    from: "  PERFORM set_config('openbot.audit_retention_days', duree::text, true);\n\n  DELETE FROM public.audit_events",
    to: "  DELETE FROM public.audit_events",
    suites: [INTEGRATION, UNITAIRE],
  },
  {
    name: "la purge de la migration 0108 perd son chemin de recherche fixé",
    group: "purge",
    file: MIGRATION,
    from: "  SECURITY DEFINER\n  SET search_path = pg_catalog, pg_temp\n",
    to: "  SECURITY DEFINER\n",
    suites: [UNITAIRE],
  },
  {
    name: "la purge supprime elle-même, sans passer par la fonction du rôle propriétaire",
    group: "purge",
    file: PURGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "        select public.escouade_purger_registre(${retentionDays}::integer, ${BATCH}::integer) as supprimees",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "        with parties as (delete from audit_events where ctid in (select ctid from audit_events where created_at < now() - (${retentionDays} || ' days')::interval limit ${BATCH}) returning 1) select count(*)::int as supprimees from parties",
    suites: [INTEGRATION, RETENTION],
  },

  // Le compte ordinaire.
  {
    name: "le journal des migrations reste au superutilisateur, et les mises à jour échouent sous le nouveau compte",
    group: "compte",
    file: COMPTE,
    from: "    EXECUTE format('ALTER SCHEMA %I OWNER TO %I', objet.nspname, application);",
    to: "    NULL;",
    suites: [INTEGRATION],
  },
  {
    name: "le nouveau compte n'a pas le droit de créer dans public, et un compte d'administration ordinaire ne peut pas lui donner les tables",
    group: "compte",
    file: COMPTE,
    from: "  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I', application);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "le script de l'image accepte une conservation de zéro jour",
    group: "compte",
    file: AIDE,
    from: '  "" | *[!0-9]* | 0 | 0*) usage ;;',
    to: '  "" | *[!0-9]*) usage ;;',
    suites: [INTEGRATION],
  },

  // Ce que dit le serveur.
  {
    name: "le serveur ne compte plus le propriétaire de la table comme une faille",
    group: "état",
    file: PROTECTION,
    from: '  if (faits.proprietaire === null || faits.membreDuProprietaire)\n    failles.push("proprietaire");',
    to: '  if (faits.proprietaire === null) failles.push("proprietaire");',
    suites: [UNITAIRE, INTEGRATION],
  },
  {
    name: "le serveur lit les droits du compte sans DELETE",
    group: "état",
    file: PROTECTION,
    from: "         or has_table_privilege(registre.oid, 'DELETE')\n",
    to: "",
    suites: [UNITAIRE, INTEGRATION],
  },
  {
    name: "au démarrage, un registre non protégé n'est qu'une information",
    group: "état",
    file: PROTECTION,
    from: '      niveau: "warn",\n      ligne: {\n        type: "registre-non-protege",',
    to: '      niveau: "info",\n      ligne: {\n        type: "registre-non-protege",',
    suites: [UNITAIRE],
  },
  {
    name: "la protection se lit sans être administrateur",
    group: "état",
    file: APP,
    from: '    app.get("/api/admin/registre/protection", requireUser, async (context) => {\n      const denied = requireAdmin(context);\n      if (denied) return denied;\n',
    to: '    app.get("/api/admin/registre/protection", requireUser, async (context) => {\n',
    suites: [UNITAIRE],
  },

  // L'export.
  {
    name: "l'export s'arrête de nouveau à 5 000 lignes",
    group: "export",
    file: AUDIT,
    from: "        if (page.nextCursor) {\n          cursor = page.nextCursor;",
    to: "        if (page.nextCursor && rows < 5_000) {\n          cursor = page.nextCursor;",
    suites: [EXPORT, INTEGRATION],
  },
  {
    name: "l'empreinte ne porte pas sur les octets envoyés",
    group: "export",
    file: AUDIT,
    from: "    empreinte.update(chunk);\n",
    to: "",
    suites: [EXPORT, INTEGRATION],
  },
  {
    name: "le nombre d'octets se compte en caractères",
    group: "export",
    file: AUDIT,
    from: "    bytes += chunk.byteLength;",
    to: "    bytes += text.length;",
    suites: [EXPORT],
  },
  {
    name: "l'export lit toute la période d'avance, sans attendre le client",
    group: "export",
    file: AUDIT,
    from: "    { highWaterMark: 1 },",
    to: "    { highWaterMark: 1_000_000 },",
    suites: [EXPORT],
  },
  {
    name: "un fichier dont la fin n'est pas inscrite au registre arrive comme complet",
    group: "export",
    file: AUDIT,
    from: "          controller.error(error);\n          return;\n        }\n        controller.close();",
    to: "          controller.close();\n          return;\n        }\n        controller.close();",
    suites: [EXPORT],
  },
  {
    name: "l'export part sans ligne au registre avant le premier octet",
    group: "export",
    file: APP,
    from: '            eventType: "audit.export_started",',
    to: '            eventType: "audit.exported",',
    suites: [EXPORT],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
