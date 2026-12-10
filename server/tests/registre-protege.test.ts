// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { personError } from "@openbot/shared/person-messages";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import {
  FAILLES_DU_REGISTRE,
  type FailleDuRegistre,
  type FaitsDuRegistre,
  faillesDuRegistre,
  ligneDuJournal,
  type ProtectionDuRegistre,
  protectionDuRegistre,
} from "../src/registre-protection";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#549) : ce qui se vérifie sans base. La protection elle-même, sous un vrai compte
 * d'application, est dans `registre-protege.integration.test.ts`.
 */

const SERVER = join(import.meta.dir, "..");
const MIGRATIONS = join(SERVER, "drizzle");
const PROTEGER = join(SERVER, "sql", "registre", "proteger.sql");

/** Le corps entre deux balises `$<tag>$`, tel qu'écrit. */
function corps(texte: string, tag: string) {
  const balise = `$${tag}$`;
  const debut = texte.indexOf(`AS ${balise}`);
  expect(debut).toBeGreaterThan(-1);
  const fin = texte.indexOf(`${balise};`, debut + balise.length + 3);
  expect(fin).toBeGreaterThan(debut);
  return texte.slice(debut + balise.length + 3, fin).trim();
}

describe("les deux fonctions du registre", () => {
  test("la procédure réécrit la purge avec le corps exact de la migration 0108", async () => {
    const migration = await readFile(
      join(MIGRATIONS, "0108_registre_protege.sql"),
      "utf8",
    );
    const procedure = await readFile(PROTEGER, "utf8");
    expect(corps(procedure, "purge")).toBe(corps(migration, "purge"));
    // Ce qui rend la fonction sûre sous le rôle propriétaire, des deux côtés : son en-tête, entre
    // son nom et son corps.
    for (const texte of [migration, procedure]) {
      const debut = texte.indexOf(
        "FUNCTION public.escouade_purger_registre(jours_demandes integer, lot integer)",
      );
      const entete = texte.slice(debut, texte.indexOf("AS $purge$", debut));
      expect(debut).toBeGreaterThan(-1);
      expect(entete).toContain("SECURITY DEFINER");
      expect(entete).toContain("SET search_path = pg_catalog, pg_temp");
      expect(texte).toContain(
        "REVOKE ALL ON FUNCTION public.escouade_purger_registre(integer, integer) FROM PUBLIC",
      );
    }
    // Le plancher du rôle propriétaire l'emporte sur la durée demandée, jamais l'inverse.
    expect(corps(procedure, "purge")).toContain(
      "duree := greatest(jours_demandes, plancher);",
    );
  });

  /*
   * Tant que la table est au compte de l'application, il pourrait y poser un déclencheur, une règle
   * ou un index entre les vérifications de la procédure et sa fin. Le verrou se prend donc avant
   * toute autre instruction de la transaction, et aucune course ne se rejoue dans un test : c'est le
   * texte qui le dit.
   */
  test("la procédure verrouille la table avant toute autre instruction", async () => {
    const instructions = (await readFile(PROTEGER, "utf8"))
      .split("\n")
      .map((ligne) => ligne.trim())
      .filter((ligne) => ligne !== "" && !ligne.startsWith("--"));
    expect(instructions.slice(0, 2)).toEqual([
      "BEGIN;",
      "LOCK TABLE public.audit_events IN ACCESS EXCLUSIVE MODE;",
    ]);
  });

  test("la procédure réécrit le déclencheur avec le corps exact de la migration 0012", async () => {
    const migration = await readFile(
      join(MIGRATIONS, "0012_truncate_is_not_a_way_around_append_only.sql"),
      "utf8",
    );
    const debut = migration.indexOf("AS $$") + "AS $$".length;
    const fin = migration.indexOf("$$;", debut);
    const procedure = await readFile(PROTEGER, "utf8");
    expect(corps(procedure, "declencheur")).toBe(
      migration.slice(debut, fin).trim(),
    );
  });
});

/*
 * Sur un registre protégé, le compte de l'application ne possède plus `audit_events`, sa fonction,
 * ni la purge : une migration qui les modifie échouerait sous ce compte, et la mise à jour d'une
 * instance protégée s'arrêterait là. Une telle migration doit être pensée avec la procédure
 * (`server/sql/registre/proteger.sql`, dont la définition attendue de la table, à l'étape 2) et le
 * guide (docs/guide/rssi.md, « Protéger le registre »), puis inscrite ici.
 */
test("aucune migration après 0108 ne touche au registre, que le compte de l'application ne possède plus", async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS, "meta", "_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const protege = journal.entries.find(
    (entry) => entry.tag === "0108_registre_protege",
  );
  expect(protege).toBeDefined();
  const pensees: string[] = [];
  const touchent: string[] = [];
  for (const entry of journal.entries) {
    if (entry.idx <= (protege?.idx ?? 0) || pensees.includes(entry.tag))
      continue;
    const texte = await readFile(join(MIGRATIONS, `${entry.tag}.sql`), "utf8");
    if (
      /audit_events|prevent_audit_event_mutation|escouade_purger_registre|registre_conservation/.test(
        texte,
      )
    )
      touchent.push(entry.tag);
  }
  expect(touchent).toEqual([]);
});

const protegees: FaitsDuRegistre = {
  compte: "escouade_app",
  superutilisateur: false,
  creationDeRoles: false,
  proprietaire: "escouade_registre",
  membreDuProprietaire: false,
  droitDeModifier: false,
  declencheursActifs: true,
  membreDuProprietaireDeLaFonction: false,
  membreDuProprietaireDuSchema: false,
  membreDuProprietaireDeLaBase: false,
  peutCouperLesDeclencheurs: false,
  purgeParLeProprietaire: true,
  conservation: { jours: 365 },
};

describe("ce que le serveur dit de la protection", () => {
  test("protégé seulement quand aucune porte ne reste ouverte au compte", () => {
    expect(faillesDuRegistre(protegees)).toEqual([]);
    expect(protectionDuRegistre(protegees)).toEqual({
      protege: true,
      compte: "escouade_app",
      proprietaire: "escouade_registre",
      failles: [],
      purgeParLeProprietaire: true,
      conservation: { jours: 365 },
    });

    const uneAUne: [Partial<FaitsDuRegistre>, FailleDuRegistre][] = [
      [{ superutilisateur: true }, "superutilisateur"],
      [{ creationDeRoles: true }, "creation_de_roles"],
      [{ membreDuProprietaire: true }, "proprietaire"],
      [{ proprietaire: null }, "proprietaire"],
      [{ droitDeModifier: true }, "droits"],
      [{ declencheursActifs: false }, "declencheurs"],
      [{ membreDuProprietaireDeLaFonction: true }, "fonction"],
      [{ membreDuProprietaireDuSchema: true }, "schema"],
      [{ membreDuProprietaireDeLaBase: true }, "base"],
      [{ peutCouperLesDeclencheurs: true }, "replication"],
    ];
    for (const [fait, faille] of uneAUne) {
      expect(faillesDuRegistre({ ...protegees, ...fait })).toEqual([faille]);
      expect(protectionDuRegistre({ ...protegees, ...fait }).protege).toBe(
        false,
      );
    }
    expect(new Set(uneAUne.map(([, faille]) => faille))).toEqual(
      new Set(FAILLES_DU_REGISTRE),
    );
  });

  test("au démarrage, un avertissement qui dit pourquoi et où lire la marche à suivre", () => {
    const { niveau, ligne } = ligneDuJournal(
      protectionDuRegistre({
        ...protegees,
        proprietaire: "openbot",
        membreDuProprietaire: true,
        droitDeModifier: true,
        superutilisateur: true,
      }),
      90,
    );
    expect(niveau).toBe("warn");
    expect(ligne.type).toBe("registre-non-protege");
    expect(String(ligne.note)).toContain("il est superutilisateur");
    expect(String(ligne.note)).toContain("Protéger le registre");
    expect(ligne.failles).toEqual([
      "superutilisateur",
      "proprietaire",
      "droits",
    ]);
  });

  test("protégé, une information ; protégé mais avec une purge qui échouerait, un avertissement", () => {
    expect(ligneDuJournal(protectionDuRegistre(protegees), 90)).toMatchObject({
      niveau: "info",
      ligne: { type: "registre-protege", conservationJours: 365 },
    });
    const sansPurge = protectionDuRegistre({
      ...protegees,
      purgeParLeProprietaire: false,
    });
    expect(ligneDuJournal(sansPurge, 90).niveau).toBe("warn");
    expect(String(ligneDuJournal(sansPurge, 90).ligne.note)).toContain(
      "proteger.sql",
    );
    // Sans AUDIT_RETENTION_DAYS, aucune purge ne tourne : rien à dire.
    expect(ligneDuJournal(sansPurge, undefined).niveau).toBe("info");
  });
});

describe("GET /api/admin/registre/protection", () => {
  function appFor(options: {
    role: "admin" | "user";
    protection: () => Promise<ProtectionDuRegistre>;
  }) {
    const args: never[] = Array.from({ length: 35 }) as never[];
    args[0] = loadConfig(testEnvironment()) as never;
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: { id: "admin", email: "admin@openbot.test" },
        }),
      },
    } as never;
    args[2] = { rolesForUser: async () => [options.role] } as never;
    args[33] = { registre: { protection: options.protection } } as never;
    // Positional, built by index, so an appended parameter cannot shift what lands where.
    const build = createApp as (
      ...positional: never[]
    ) => ReturnType<typeof createApp>;
    return build(...args);
  }

  test("dit à un administrateur ce que le serveur lit", async () => {
    const response = await appFor({
      role: "admin",
      protection: async () => protectionDuRegistre(protegees),
    }).request("http://localhost:3001/api/admin/registre/protection");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(protectionDuRegistre(protegees));
  });

  test("ne dit rien à qui n'est pas administrateur", async () => {
    let lu = false;
    const response = await appFor({
      role: "user",
      protection: async () => {
        lu = true;
        return protectionDuRegistre(protegees);
      },
    }).request("http://localhost:3001/api/admin/registre/protection");
    expect(response.status).toBe(403);
    expect(lu).toBe(false);
  });

  test("un catalogue illisible est un 503, pas un registre dit protégé", async () => {
    const errors: string[] = [];
    const realError = console.error;
    console.error = (line: string) => errors.push(line);
    try {
      const response = await appFor({
        role: "admin",
        protection: async () => {
          throw new Error("connexion perdue");
        },
      }).request("http://localhost:3001/api/admin/registre/protection");
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(
        personError("audit.protection_unreadable"),
      );
    } finally {
      console.error = realError;
    }
    expect(errors.join("\n")).toContain("connexion perdue");
  });
});
