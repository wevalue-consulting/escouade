// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config";

/**
 * Escouade (#2056) : une installation d'essai, sans ProConnect, telle que le README la décrit : les
 * lignes de `.env.example`, puis celles de `.env.souverain.example`, la dernière l'emportant. Les deux
 * fichiers sont lus tels qu'ils sont livrés.
 */
const racine = join(import.meta.dir, "../..");
const lire = (nom: string) => readFileSync(join(racine, nom), "utf8");
const lignes = (texte: string) =>
  Object.fromEntries(
    texte.split("\n").flatMap((ligne) => {
      const [, nom, valeur] =
        /^([A-Z][A-Z0-9_]*)=(.*?)(?:\s+#.*)?$/.exec(ligne) ?? [];
      return nom ? [[nom, valeur ?? ""]] : [];
    }),
  );

const profil = lire(".env.souverain.example");
const debut = profil.indexOf("# --- Identité : ProConnect");
const fin = profil.indexOf("\n# --- ", debut);
const sansIdentite = profil.slice(0, debut) + profil.slice(fin);

/** Ce que la personne ajoute : la clé du coffre, sa clé de modèle, un modèle. */
const saisi = {
  KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  OPENAI_API_KEY: "cle-d-essai",
  BOT_MODEL: "openai/gpt-oss-120b",
};
const env = (texte: string, plus: Record<string, string> = {}) => ({
  ...lignes(lire(".env.example")),
  ...lignes(texte),
  ...saisi,
  ...plus,
});
const refus = (environnement: Record<string, string>) => {
  try {
    loadConfig(environnement);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
};

describe("une installation d'essai sans ProConnect (#2056)", () => {
  test("le profil a une section d'identité, que le README dit de ne pas reporter", () => {
    expect(debut).toBeGreaterThan(0);
    expect(fin).toBeGreaterThan(debut);
    expect(lignes(sansIdentite)).not.toHaveProperty("PROCONNECT_DOMAIN");
    expect(lignes(sansIdentite)).not.toHaveProperty("BETTER_AUTH_URL");
    expect(lire("README.md")).toContain("ne reportez pas la section");
  });

  test("sans cette section, le serveur démarre pour une seule personne", () => {
    const config = loadConfig(env(sansIdentite));
    expect(config.singleUser).toBe(true);
    expect(config.auth).toBeUndefined();
  });

  test("reportée sans être remplie, elle est refusée, et le refus dit les lignes à changer", () => {
    const dit = refus(env(profil));
    expect(dit).toContain("PROCONNECT_DOMAIN est remplie");
    for (const ligne of [
      "PROCONNECT_CLIENT_ID",
      "PROCONNECT_CLIENT_SECRET",
      "videz PROCONNECT_DOMAIN, BETTER_AUTH_URL et BETTER_AUTH_SECRET",
      "OPENBOT_SINGLE_USER=true",
    ])
      expect(dit).toContain(ligne);
    // Ce que dit le refus suffit.
    const corrige = env(profil, {
      PROCONNECT_DOMAIN: "",
      BETTER_AUTH_URL: "",
      BETTER_AUTH_SECRET: "",
      OPENBOT_SINGLE_USER: "true",
    });
    expect(loadConfig(corrige).singleUser).toBe(true);
  });

  test("corrigée à moitié, elle est refusée jusqu'au bout, et rien ne s'ouvre à plusieurs", () => {
    const sansDomaine = { PROCONNECT_DOMAIN: "" };
    expect(refus(env(profil, sansDomaine))).toContain(
      "BETTER_AUTH_SECRET ou BETTER_AUTH_URL est remplie",
    );
    expect(
      refus(env(profil, { ...sansDomaine, BETTER_AUTH_URL: "" })),
    ).toContain("pour ne pas faire de chaque visiteur un administrateur");
  });

  test("avec ProConnect, sans administrateur nommé : le refus dit quoi écrire", () => {
    const dit = refus(
      env(profil, {
        PROCONNECT_CLIENT_ID: "client",
        PROCONNECT_CLIENT_SECRET: "secret",
        BETTER_AUTH_SECRET: "x".repeat(32),
      }),
    );
    expect(dit).toContain("INITIAL_ADMIN_EMAILS manque");
  });
});
