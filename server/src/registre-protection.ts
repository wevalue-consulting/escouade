// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#549) : le registre d'audit tient-il contre le compte de base de données de
 * l'application ?
 *
 * Le déclencheur de `audit_events` refuse toute modification et toute suppression hors de la durée
 * de conservation. Mais le propriétaire d'une table peut retirer ou désactiver ses déclencheurs, un
 * superutilisateur passe outre, et le propriétaire du schéma ou de la base peut supprimer la table
 * entière. Tant que le compte de l'application est l'un d'eux, la garantie ne vaut que contre ce
 * qui ne passe pas par lui.
 *
 * La protection elle-même est posée par l'exploitant, hors de l'application, qui n'a pas le droit de
 * se la retirer : `server/sql/registre/proteger.sql` (docs/guide/rssi.md, « Protéger le registre »).
 * Ce module ne fait que lire le catalogue de PostgreSQL, sous le compte de l'application, et dire ce
 * qui lui reste possible. Au démarrage, le serveur l'écrit au journal ; l'écran Administration →
 * Registre l'affiche (`GET /api/admin/registre/protection`).
 *
 * Une lecture faite par l'application ne prouve rien à un RSSI contre une application compromise :
 * le guide lui donne aussi les commandes à lancer lui-même sous ce compte, qui doivent toutes être
 * refusées.
 */
import { sql } from "drizzle-orm";
import type { Database } from "./db/client";

/**
 * Ce qui laisse le compte de l'application modifier ou supprimer le registre, une raison par code.
 * L'écran les dit en mots (`app/src/components/admin/controls/registre-section.tsx`).
 */
export const FAILLES_DU_REGISTRE = [
  /** Le compte est superutilisateur : aucun droit ne le retient. */
  "superutilisateur",
  /** Le compte peut créer et modifier des rôles : il pourrait se donner le rôle propriétaire. */
  "creation_de_roles",
  /** Le compte possède la table, ou est membre du rôle qui la possède. */
  "proprietaire",
  /** Le compte a le droit de modifier, supprimer, vider ou poser un déclencheur sur la table. */
  "droits",
  /** Un des deux déclencheurs du registre manque ou est désactivé. */
  "declencheurs",
  /** Le compte possède la fonction des déclencheurs : il pourrait la réécrire. */
  "fonction",
  /** Le compte possède le schéma `public` : il pourrait supprimer la table entière. */
  "schema",
  /** Le compte possède la base : il pourrait la supprimer entière. */
  "base",
  /** Le compte peut poser `session_replication_role`, qui coupe les déclencheurs. */
  "replication",
] as const;

export type FailleDuRegistre = (typeof FAILLES_DU_REGISTRE)[number];

/** Ce que le catalogue dit, lu sous le compte de l'application. */
export type FaitsDuRegistre = {
  compte: string;
  superutilisateur: boolean;
  creationDeRoles: boolean;
  /** Le rôle qui possède `audit_events`, ou `null` si la table manque. */
  proprietaire: string | null;
  membreDuProprietaire: boolean;
  droitDeModifier: boolean;
  declencheursActifs: boolean;
  membreDuProprietaireDeLaFonction: boolean;
  membreDuProprietaireDuSchema: boolean;
  membreDuProprietaireDeLaBase: boolean;
  peutCouperLesDeclencheurs: boolean;
  /** La purge passe par la fonction du rôle propriétaire de la table (migration 0108, protégée). */
  purgeParLeProprietaire: boolean;
  /**
   * La durée écrite par le rôle propriétaire (`registre_conservation`) : un nombre de jours, `null`
   * pour illimitée. Absente quand la table n'existe pas (registre jamais protégé) ou ne se lit pas.
   */
  conservation?: { jours: number | null };
};

export type ProtectionDuRegistre = {
  protege: boolean;
  compte: string;
  proprietaire: string | null;
  failles: FailleDuRegistre[];
  purgeParLeProprietaire: boolean;
  conservation?: { jours: number | null };
};

/** Les failles que ces faits laissent ouvertes. Aucune : le registre est protégé. */
export function faillesDuRegistre(faits: FaitsDuRegistre): FailleDuRegistre[] {
  const failles: FailleDuRegistre[] = [];
  if (faits.superutilisateur) failles.push("superutilisateur");
  if (faits.creationDeRoles) failles.push("creation_de_roles");
  if (faits.proprietaire === null || faits.membreDuProprietaire)
    failles.push("proprietaire");
  if (faits.droitDeModifier) failles.push("droits");
  if (!faits.declencheursActifs) failles.push("declencheurs");
  if (faits.membreDuProprietaireDeLaFonction) failles.push("fonction");
  if (faits.membreDuProprietaireDuSchema) failles.push("schema");
  if (faits.membreDuProprietaireDeLaBase) failles.push("base");
  if (faits.peutCouperLesDeclencheurs) failles.push("replication");
  return failles;
}

export function protectionDuRegistre(
  faits: FaitsDuRegistre,
): ProtectionDuRegistre {
  const failles = faillesDuRegistre(faits);
  return {
    protege: failles.length === 0,
    compte: faits.compte,
    proprietaire: faits.proprietaire,
    failles,
    purgeParLeProprietaire: faits.purgeParLeProprietaire,
    ...(faits.conservation ? { conservation: faits.conservation } : {}),
  };
}

type Ligne = {
  compte: string;
  superutilisateur: boolean;
  creation_de_roles: boolean;
  proprietaire: string | null;
  membre_du_proprietaire: boolean | null;
  droit_de_modifier: boolean | null;
  declencheurs_actifs: number;
  membre_du_proprietaire_de_la_fonction: boolean | null;
  membre_du_proprietaire_du_schema: boolean | null;
  membre_du_proprietaire_de_la_base: boolean | null;
  purge_par_le_proprietaire: boolean | null;
  version: number;
  conservation_existe: boolean;
};

/**
 * Le catalogue, en une requête. Chaque question sans réponse (une table qui manque, une fonction
 * absente) se lit comme une faille : dans le doute, le registre n'est pas dit protégé.
 */
async function lireLesFaits(database: Database): Promise<FaitsDuRegistre> {
  const lignes = await database.execute<Ligne>(sql`
    with registre as (
      select to_regclass('public.audit_events') as oid
    )
    select
      current_user::text as compte,
      role.rolsuper as superutilisateur,
      role.rolcreaterole as creation_de_roles,
      (select pg_get_userbyid(classe.relowner) from pg_class classe where classe.oid = registre.oid)
        as proprietaire,
      (select pg_has_role(current_user, classe.relowner, 'MEMBER')
         from pg_class classe where classe.oid = registre.oid) as membre_du_proprietaire,
      (has_table_privilege(registre.oid, 'UPDATE')
         or has_table_privilege(registre.oid, 'DELETE')
         or has_table_privilege(registre.oid, 'TRUNCATE')
         or has_table_privilege(registre.oid, 'TRIGGER')) as droit_de_modifier,
      (select count(*)::int from pg_trigger declencheur
         where declencheur.tgrelid = registre.oid
           and declencheur.tgname in ('audit_events_append_only', 'audit_events_no_truncate')
           and declencheur.tgenabled in ('O', 'A')) as declencheurs_actifs,
      (select bool_or(pg_has_role(current_user, fonction.proowner, 'MEMBER'))
         from pg_trigger declencheur join pg_proc fonction on fonction.oid = declencheur.tgfoid
         where declencheur.tgrelid = registre.oid
           and declencheur.tgname in ('audit_events_append_only', 'audit_events_no_truncate'))
        as membre_du_proprietaire_de_la_fonction,
      (select pg_has_role(current_user, schema.nspowner, 'MEMBER')
         from pg_namespace schema where schema.nspname = 'public') as membre_du_proprietaire_du_schema,
      (select pg_has_role(current_user, base.datdba, 'MEMBER')
         from pg_database base where base.datname = current_database())
        as membre_du_proprietaire_de_la_base,
      (select fonction.prosecdef
              and fonction.proowner = classe.relowner
              and not pg_has_role(current_user, fonction.proowner, 'MEMBER')
         from pg_proc fonction, pg_class classe
         where fonction.oid = to_regprocedure('public.escouade_purger_registre(integer,integer)')
           and classe.oid = registre.oid) as purge_par_le_proprietaire,
      current_setting('server_version_num')::int as version,
      to_regclass('public.registre_conservation') is not null as conservation_existe
    from registre, pg_roles role
    where role.rolname = current_user
  `);
  const ligne = [...lignes][0];
  if (!ligne) throw new Error("Le catalogue n'a rien rendu pour ce compte.");

  // `has_parameter_privilege` n'existe que depuis PostgreSQL 15 ; avant, seul un superutilisateur
  // pose `session_replication_role`.
  let peutCouperLesDeclencheurs = ligne.superutilisateur;
  if (!peutCouperLesDeclencheurs && Number(ligne.version) >= 150000) {
    const droits = await database.execute<{ peut: boolean }>(
      sql`select has_parameter_privilege('session_replication_role', 'SET') as peut`,
    );
    peutCouperLesDeclencheurs = [...droits][0]?.peut === true;
  }

  let conservation: FaitsDuRegistre["conservation"];
  if (ligne.conservation_existe) {
    try {
      const durees = await database.execute<{ jours: number | null }>(
        sql`select max(jours)::int as jours from public.registre_conservation`,
      );
      const jours = [...durees][0]?.jours;
      conservation = {
        jours: jours === null || jours === undefined ? null : Number(jours),
      };
    } catch {
      conservation = undefined;
    }
  }

  return {
    compte: ligne.compte,
    superutilisateur: ligne.superutilisateur === true,
    creationDeRoles: ligne.creation_de_roles === true,
    proprietaire: ligne.proprietaire ?? null,
    membreDuProprietaire: ligne.membre_du_proprietaire !== false,
    droitDeModifier: ligne.droit_de_modifier !== false,
    declencheursActifs: Number(ligne.declencheurs_actifs) === 2,
    membreDuProprietaireDeLaFonction:
      ligne.membre_du_proprietaire_de_la_fonction !== false,
    membreDuProprietaireDuSchema:
      ligne.membre_du_proprietaire_du_schema !== false,
    membreDuProprietaireDeLaBase:
      ligne.membre_du_proprietaire_de_la_base !== false,
    peutCouperLesDeclencheurs,
    purgeParLeProprietaire: ligne.purge_par_le_proprietaire === true,
    ...(conservation ? { conservation } : {}),
  };
}

export async function lireProtectionDuRegistre(
  database: Database,
): Promise<ProtectionDuRegistre> {
  return protectionDuRegistre(await lireLesFaits(database));
}

/** Les mots du journal pour chaque faille : ce que le compte peut faire. */
const RAISONS: Record<FailleDuRegistre, string> = {
  superutilisateur: "il est superutilisateur",
  creation_de_roles: "il peut créer et modifier des rôles (CREATEROLE)",
  proprietaire: "il possède la table audit_events",
  droits: "il a le droit de modifier ou de supprimer des lignes",
  declencheurs: "un déclencheur du registre manque ou est désactivé",
  fonction: "il possède la fonction des déclencheurs",
  schema: "il possède le schéma public",
  base: "il possède la base",
  replication: "il peut couper les déclencheurs (session_replication_role)",
};

/**
 * La ligne du journal au démarrage : un avertissement tant que le registre n'est pas protégé, une
 * information sinon.
 */
export function ligneDuJournal(
  protection: ProtectionDuRegistre,
  retentionDays: number | undefined,
): { niveau: "warn" | "info"; ligne: Record<string, unknown> } {
  if (!protection.protege) {
    return {
      niveau: "warn",
      ligne: {
        type: "registre-non-protege",
        note: `Le registre d'audit n'est pas protégé contre le compte de base de données de l'application (${protection.compte}) : ${protection.failles.map((faille) => RAISONS[faille]).join(" ; ")}. Il peut donc modifier ou supprimer des lignes du registre, ou retirer ce qui l'en empêche. Pour le protéger, suivez docs/guide/rssi.md, « Protéger le registre ».`,
        compte: protection.compte,
        proprietaire: protection.proprietaire,
        failles: protection.failles,
      },
    };
  }
  const purgeBloquee =
    retentionDays !== undefined && !protection.purgeParLeProprietaire;
  return {
    niveau: purgeBloquee ? "warn" : "info",
    ligne: {
      type: "registre-protege",
      note: purgeBloquee
        ? `Le registre d'audit est protégé, mais sa purge (AUDIT_RETENTION_DAYS=${retentionDays}) ne passe pas par la fonction du rôle propriétaire : elle échouera. Relancez server/sql/registre/proteger.sql.`
        : "Le registre d'audit est protégé contre le compte de base de données de l'application.",
      compte: protection.compte,
      proprietaire: protection.proprietaire,
      conservationJours: protection.conservation?.jours ?? null,
    },
  };
}
