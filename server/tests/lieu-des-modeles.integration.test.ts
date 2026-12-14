// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import {
  type BootDatabase,
  createBootDatabase,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Escouade (#589) : `MODELES_EN_UE=exige`, lue par le serveur complet, lancé en sous-processus
 * (`support/serveur-complet.ts`) comme sur une instance.
 *
 * - une instance qui tourne déjà, avec une adresse de modèle servie hors de l'Union européenne, ne
 *   redémarre pas sans le dire : elle écrit pourquoi, et quoi changer ;
 * - une adresse de la boucle locale non déclarée refuse aussi le démarrage : une passerelle peut
 *   y relayer ailleurs, et seul l'exploitant peut attester que non ;
 * - déclarée dans `MODELES_HOTES_UE`, l'exigence est tenue : le serveur démarre, et
 *   Administration > Fournisseurs lit où chaque modèle est servi (`GET /api/models/lieux`) ;
 * - une liste des modèles autorisés enregistrée avant l'exigence est signalée au démarrage, sans
 *   empêcher l'administrateur d'ouvrir l'écran qui la corrige.
 */

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;

beforeAll(async () => {
  model = startFakeModel();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  await database?.drop();
});

describe("Escouade : MODELES_EN_UE=exige sur le serveur complet", () => {
  test("une adresse servie hors de l'Union européenne refuse le démarrage, et le dit", async () => {
    let refus = "";
    try {
      const server = await startServer({
        databaseUrl: database.url,
        modelPort: model.port as number,
        extraEnv: {
          MODELES_EN_UE: "exige",
          MODELES_HOTES_UE: "127.0.0.1",
          TRANSCRIPTION_PROVIDER: "openai-compatible",
          TRANSCRIPTION_BASE_URL: "https://api.openai.com/v1",
          TRANSCRIPTION_MODEL: "whisper-1",
          TRANSCRIPTION_API_KEY: "cle-de-test",
        },
      });
      await server.stop();
    } catch (error) {
      refus = String(error);
    }
    expect(refus).toContain("Le serveur n'a pas démarré");
    expect(refus).toContain(
      "MODELES_EN_UE=exige : Escouade n'envoie rien à un modèle servi hors de l'Union européenne",
    );
    expect(refus).toContain(
      "- TRANSCRIPTION_BASE_URL nomme api.openai.com, servi hors de l'Union européenne (OpenAI)",
    );
    expect(refus).toContain("Puis redémarrez Escouade.");
    // Le modèle de la boucle locale, déclaré, n'est pas nommé.
    expect(refus).not.toContain("- OPENAI_BASE_URL");
  }, 120_000);

  test("une adresse de la boucle locale non déclarée refuse le démarrage, et dit comment l'attester", async () => {
    let refus = "";
    try {
      const server = await startServer({
        databaseUrl: database.url,
        modelPort: model.port as number,
        extraEnv: { MODELES_EN_UE: "exige" },
      });
      await server.stop();
    } catch (error) {
      refus = String(error);
    }
    expect(refus).toContain("Le serveur n'a pas démarré");
    expect(refus).toContain(
      "- OPENAI_BASE_URL nomme 127.0.0.1, une adresse locale ou privée : Escouade ne voit pas si elle relaie plus loin, vers une passerelle ou un fournisseur. Si rien n'en sort hors de l'Union européenne, ajoutez 127.0.0.1 à MODELES_HOTES_UE",
    );
  }, 120_000);

  test("sur la boucle locale déclarée, le serveur démarre, et l'écran lit où chaque modèle est servi", async () => {
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      extraEnv: { MODELES_EN_UE: "exige", MODELES_HOTES_UE: "127.0.0.1" },
    });
    try {
      const response = await fetch(
        `http://127.0.0.1:${server.port}/api/models/lieux`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        exigeUe: true,
        usages: [
          {
            usage: "conversations",
            variable: "OPENAI_BASE_URL",
            lieu: "instance",
            hote: "127.0.0.1",
            origine: "exploitant",
            admis: true,
          },
        ],
        parFournisseur: {
          openai: {
            lieu: "instance",
            hote: "127.0.0.1",
            origine: "exploitant",
            admis: true,
          },
          anthropic: {
            lieu: "inconnu",
            hote: null,
            origine: null,
            admis: false,
          },
        },
        inconnu: { lieu: "inconnu", hote: null, origine: null, admis: false },
      });
    } finally {
      await server.stop();
    }
  }, 120_000);

  test("une liste enregistrée avant l'exigence est signalée au démarrage, qui ne refuse pas", async () => {
    const sql = new SQL(database.url);
    try {
      await sql`INSERT INTO enterprise_settings (key, value)
        VALUES ('model_allowlist', ${{ value: { enabled: true, models: ["openai/albert-test", "albert-distant"] } }})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    } finally {
      await sql.close();
    }
    // En équipe : une personne seule voit tous les modèles, et sa liste est coupée.
    const authority = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 401 }),
    });
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      extraEnv: {
        MODELES_EN_UE: "exige",
        MODELES_HOTES_UE: "127.0.0.1",
        OPENBOT_SINGLE_USER: "false",
        OPENBOT_SERVICES: "instance",
        OPENBOT_ORGANIZATION_AUTH_URL: `http://127.0.0.1:${authority.port}`,
      },
    });
    try {
      const avertissement = server
        .output()
        .split("\n")
        .map((ligne) => ligne.trim())
        .filter((ligne) => ligne.includes('"model-allowlist-outside-eu"'))
        .map(
          (ligne) =>
            JSON.parse(ligne.slice(ligne.indexOf("{"))) as {
              type?: string;
              entries?: string[];
            },
        )
        .find((ligne) => ligne.type === "model-allowlist-outside-eu");
      expect(avertissement?.entries).toEqual(["albert-distant"]);
    } finally {
      await server.stop();
      authority.stop(true);
    }
  }, 120_000);
});
