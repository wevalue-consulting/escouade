// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SQL } from "bun";
import { credentialPlace, encryptSecret } from "../src/credentials";
import { isLoopback } from "./support/boucle-locale";
import {
  type RefusingProxy,
  startRefusingProxy,
} from "./support/proxy-refusant";
import {
  type BootDatabase,
  createBootDatabase,
  messages,
  say,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Aucun appel vers CopilotKit, ni hors de la boucle locale, au démarrage du serveur et pendant une
 * conversation.
 *
 * Le serveur complet tourne en sous-processus sous `support/egress-recorder.ts`, qui note chaque
 * tentative de connexion et refuse toute destination hors de la boucle locale, dans le serveur et
 * dans ses `Worker`. `Bun.fetch`, que ce préchargement ne peut pas remplacer, et `node-fetch` ou
 * `undici.request`, qui passent par lui, vont à `support/proxy-refusant.ts`, qui note et refuse à
 * son tour. Le préchargement refuse aussi qu'on change les variables de proxy par
 * `process.env`, et note tout autre changement. Le test attrape ainsi une sortie accidentelle par
 * les API ordinaires de Bun et de Node, pas du code écrit pour le contourner. L'en-tête du
 * préchargement liste les voies couvertes, mesurées une par une, et celles qui ne le sont pas, avec
 * la raison mesurée (#51).
 *
 * Le test démarre le serveur, le laisse tourner 3 s, fait répondre un Bot, relit la conversation,
 * puis lit les deux relevés. Il observe ainsi environ 5 s de la vie du serveur : une sortie
 * programmée plus tard lui échappe. Trois exigences, vérifiées avant tout le reste, même si le
 * serveur tombe au démarrage ou pendant la conversation :
 * - aucune tentative vers un hôte CopilotKit (`*.copilotkit.ai`, `*.copilotkit.com`) ;
 * - aucune tentative hors de la boucle locale, ni vers une destination illisible (un changement des
 *   variables de proxy en est une) : le seul modèle et la seule base de ce test y sont. Une
 *   destination nouvelle fait échouer le test, qui la nomme ;
 * - aucun sous-processus, `Worker` ni `ShadowRealm`. Le préchargement ne tourne pas dans un
 *   sous-processus, où une connexion qui ne lit pas les variables de proxy partirait : il refuse le
 *   lancement. Un `ShadowRealm` a ses propres `fetch` et `WebSocket` : sa création est refusée. Un
 *   `Worker` est gardé, mais le serveur n'en lance aucun aujourd'hui : en voir un est un changement
 *   à regarder. Le test nomme la commande.
 *
 * Le serveur tourne d'abord avec ses réglages par défaut : aucune variable n'ouvre ni ne ferme un
 * flux sortant. Le test vérifie donc la posture par défaut, celle de `src/sovereign-defaults.ts`,
 * qui ferme par exemple la lecture de models.dev (#34).
 *
 * Il tourne ensuite avec le `.env` d'un ancien déploiement CopilotKit Intelligence : chaque variable
 * que le code d'avant le retrait lisait (#31), pointée vers les vrais services de CopilotKit, et la
 * télémétrie rallumée. Le mode est retiré du code : elles ne doivent rien rallumer, et les mêmes
 * exigences valent. Enfin, `THREAD_STORE=intelligence` doit faire refuser le démarrage, avec un
 * message qui dit quoi corriger, sans rien tenter hors de la boucle locale.
 */

const RELEVE = mkdtempSync(join(tmpdir(), "escouade-egress-"));
const RECORDER = fileURLToPath(
  new URL("./support/egress-recorder.ts", import.meta.url),
);

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;
let proxy: RefusingProxy;

beforeAll(async () => {
  model = startFakeModel();
  proxy = startRefusingProxy();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  proxy?.stop();
  await database?.drop();
  rmSync(RELEVE, { recursive: true, force: true });
});

/** Une connexion (`host`) ou un processus lancé (`command`). */
type Entry = { api: string; host?: string; command?: string };

function entries(log: string): Entry[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
}

const COPILOTKIT = /(^|\.)copilotkit\.(ai|com)$/i;

/**
 * Le `.env` d'un ancien déploiement CopilotKit Intelligence : les variables d'Intelligence, de
 * Learning et de licence que lisait le code retiré par #31, relevées à 9367a84 dans `server/src`,
 * `toolkit/src` et `shared`, et dans `.env.example`, le compose et le chart d'a58f3de. Les adresses
 * pointent vers les vrais services de CopilotKit, en https et en wss. Plus la télémétrie rallumée,
 * comme un ancien `.env` pouvait l'écrire : `src/sovereign-defaults.ts` la coupe quoi qu'il écrive.
 */
const ANCIEN_ENV_INTELLIGENCE: Record<string, string> = {
  INTELLIGENCE_API_URL: "https://api.intelligence.copilotkit.ai",
  INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.copilotkit.ai",
  INTELLIGENCE_BROWSER_GATEWAY_WS_URL:
    "wss://realtime.intelligence.copilotkit.ai",
  INTELLIGENCE_CONTAINER_API_URL: "https://api.intelligence.copilotkit.ai",
  INTELLIGENCE_CONTAINER_GATEWAY_WS_URL:
    "wss://realtime.intelligence.copilotkit.ai",
  INTELLIGENCE_GATEWAY_PROXY: "on",
  INTELLIGENCE_API_KEY: "cle-de-projet-factice",
  CPK_INTELLIGENCE_API_KEY: "cpk-cle-de-projet-factice",
  INTELLIGENCE_SERVICE_TOKEN: "jeton-de-service-factice",
  INTELLIGENCE_PROJECT_ID: "7",
  COPILOTKIT_LICENSE_TOKEN: "jeton-de-licence-factice",
  CPK_INTELLIGENCE_LEARNING_CONTAINER_ID: "support",
  CPK_INTELLIGENCE_SKILLS_REVISION: "1",
  OPENBOT_LEARNING_AUTO_ASSIGN: "true",
  OPENBOT_LEARNING_MODEL_TOKEN: "jeton-de-modele-factice",
  OPENBOT_LEARNING_MODEL_UNAVAILABLE: "plan",
  COPILOTKIT_CONFIG_DIR: "/dossier/copilotkit/inexistant",
  OPENBOT_SELF_HOST_BANNER: "true",
  COPILOTKIT_TELEMETRY_DISABLED: "0",
  DO_NOT_TRACK: "0",
  OPENBOT_PRODUCT_TELEMETRY: "1",
};

/**
 * Les trois exigences sur ce que le serveur a tenté, lues dans les deux relevés ; rend les
 * connexions notées. Le proxy sert à tout le fichier : seules ses tentatives à partir de `from`
 * comptent.
 */
function expectNoEgress(log: string, from: number): Entry[] {
  const seen: Entry[] = [...entries(log), ...proxy.attempts.slice(from)];
  const connections = seen.filter((entry) => entry.command === undefined);
  const processes = seen.filter((entry) => entry.command !== undefined);

  const toCopilotKit = connections.filter((entry) =>
    COPILOTKIT.test(entry.host ?? ""),
  );
  expect(toCopilotKit).toEqual([]);

  const outside = connections.filter((entry) => !isLoopback(entry.host ?? ""));
  expect(outside).toEqual([]);

  expect(processes).toEqual([]);
  return connections;
}

/**
 * Démarre le serveur avec `extraEnv`, le laisse tourner 3 s, fait répondre un Bot, relit la
 * conversation, puis vérifie les trois exigences avant tout le reste. Rend ce que le serveur a écrit.
 */
async function expectQuietConversation(
  extraEnv: Record<string, string>,
): Promise<string> {
  const log = join(RELEVE, `${randomUUID()}.jsonl`);
  const from = proxy.attempts.length;
  let server: Awaited<ReturnType<typeof startServer>>;
  try {
    server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      preload: RECORDER,
      // Le proxy et le relevé en dernier : `extraEnv` ne les remplace pas.
      extraEnv: { ...extraEnv, ...proxy.env, ESCOUADE_EGRESS_LOG: log },
    });
  } catch (error) {
    // Un serveur qui tombe au démarrage, sur un refus qu'il ne rattrape pas par exemple : le test
    // nomme d'abord ce qu'il a tenté.
    expectNoEgress(log, from);
    throw error;
  }
  const threadId = randomUUID();
  const base = `http://127.0.0.1:${server.port}`;
  // Les réponses, et l'erreur qui aurait interrompu la conversation, sont vérifiées après le
  // relevé : une sortie refusée fait souvent échouer la conversation, voire tomber le serveur, et
  // le test doit d'abord nommer la destination.
  let info = 0;
  let asked = { status: 0, body: "" };
  let read = { status: 0, body: "" };
  let threads = 0;
  let interrupted: string | null = null;
  try {
    // Les tâches lancées après le démarrage (vérifications, balayages) ont le temps de partir.
    await Bun.sleep(3_000);
    info = (await fetch(`${base}/api/copilotkit/info`)).status;
    asked = await say(server.port, threadId, "Bonjour Escouade");
    read = await messages(server.port, threadId);
    threads = (await fetch(`${base}/api/threads`)).status;
  } catch (error) {
    interrupted = `${error}\n--- sortie du serveur ---\n${server.output().slice(-3_000)}`;
  } finally {
    await server.stop();
  }

  const connections = expectNoEgress(log, from);

  // Le relevé a bien tourné : il a vu l'appel au faux modèle.
  expect(connections).toContainEqual({ api: "fetch", host: "127.0.0.1" });

  expect(interrupted).toBeNull();
  expect(info).toBe(200);
  expect(asked.status).toBe(200);
  expect(asked.body).toContain("Reçu : Bonjour Escouade");
  expect(read.status).toBe(200);
  expect(read.body).toContain("Reçu : Bonjour Escouade");
  expect(threads).toBeLessThan(500);
  return server.output();
}

/** L'avertissement du démarrage sur les variables d'Intelligence ignorées (`index.ts`). */
const IGNORED = "intelligence-variables-ignored";

describe("aucun appel vers CopilotKit", () => {
  test("au démarrage et pendant une conversation, rien ne sort de la boucle locale", async () => {
    const output = await expectQuietConversation({});
    expect(output).not.toContain(IGNORED);
  }, 180_000);

  test("avec le .env d'un ancien déploiement Intelligence, rien ne sort non plus, et le serveur le signale", async () => {
    const output = await expectQuietConversation(ANCIEN_ENV_INTELLIGENCE);
    // L'historique d'Intelligence n'est pas dans Postgres : le démarrage nomme les variables ignorées.
    const warning = output.split("\n").find((line) => line.includes(IGNORED));
    expect(warning).toBeDefined();
    expect(warning).toContain("INTELLIGENCE_API_URL");
    expect(warning).toContain("CPK_INTELLIGENCE_API_KEY");
    // Les noms seulement, jamais les valeurs.
    expect(warning).not.toContain("copilotkit.ai");
    expect(warning).not.toContain("factice");
  }, 180_000);

  test("THREAD_STORE=intelligence refuse de démarrer, dit quoi corriger et ne tente rien au-dehors", async () => {
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    let refused = "";
    try {
      const server = await startServer({
        databaseUrl: database.url,
        modelPort: model.port as number,
        preload: RECORDER,
        extraEnv: {
          ...ANCIEN_ENV_INTELLIGENCE,
          THREAD_STORE: "intelligence",
          ...proxy.env,
          ESCOUADE_EGRESS_LOG: log,
        },
      });
      await server.stop();
    } catch (error) {
      refused = String(error);
    }

    // Le préchargement a tourné : il crée le relevé dès son chargement, même sans connexion.
    expect(existsSync(log)).toBe(true);
    expectNoEgress(log, from);
    expect(refused).toContain("Le serveur n'a pas démarré");
    // La raison est la ligne « error: … » que Bun écrit sous les lignes de source autour du
    // `throw`. Seule cette ligne compte : ces lignes de source peuvent citer un refus voisin.
    const reasons = refused
      .split("\n")
      .filter((line) => line.includes("error: "))
      .map((line) =>
        line.slice(line.indexOf("error: ") + "error: ".length).trim(),
      );
    expect(reasons).toContain(
      "THREAD_STORE=intelligence n'existe plus : Escouade garde les conversations dans Postgres, et seulement là. Retirez THREAD_STORE ou mettez « postgres ».",
    );
  }, 180_000);
});

/** Les lignes « error: … » d'un refus de démarrer, sans les lignes de source que Bun cite autour. */
function refusalReasons(refused: string): string[] {
  return refused
    .split("\n")
    .filter((line) => line.includes("error: "))
    .map((line) =>
      line.slice(line.indexOf("error: ") + "error: ".length).trim(),
    );
}

/**
 * Escouade (#175, spec 08 §1) : une clé de modèle ne part que vers l'adresse que l'exploitant a
 * écrite. Sans adresse, la bibliothèque prenait celle d'OpenAI ou d'Anthropic.
 */
describe("aucune clé de modèle sans adresse", () => {
  test.each([
    {
      key: "OPENAI_API_KEY",
      address: "OPENAI_BASE_URL",
      examples:
        "Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1",
    },
    {
      key: "ANTHROPIC_API_KEY",
      address: "ANTHROPIC_BASE_URL",
      examples: "Anthropic : https://api.anthropic.com/v1",
    },
  ])(
    "$key seule refuse de démarrer, dit quoi écrire et ne tente rien au-dehors",
    async ({ key, address, examples }) => {
      const log = join(RELEVE, `${randomUUID()}.jsonl`);
      const from = proxy.attempts.length;
      let refused = "";
      try {
        const server = await startServer({
          databaseUrl: database.url,
          modelPort: model.port as number,
          preload: RECORDER,
          extraEnv: {
            // Une ligne `X=` laissée dans un `.env` compte comme absente.
            OPENAI_API_KEY: "",
            OPENAI_BASE_URL: "",
            [key]: "cle-sans-adresse",
            [address]: "",
            ...proxy.env,
            ESCOUADE_EGRESS_LOG: log,
          },
        });
        await server.stop();
      } catch (error) {
        refused = String(error);
      }

      expect(existsSync(log)).toBe(true);
      expectNoEgress(log, from);
      expect(refused).toContain("Le serveur n'a pas démarré");
      expect(refusalReasons(refused)).toContain(
        `${key} est posée, mais pas ${address} : Escouade n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans ${address} (${examples}), puis redémarrez Escouade.`,
      );
    },
    180_000,
  );

  test("sans clé ni adresse, le serveur démarre, et le tour est refusé sans rien tenter au-dehors", async () => {
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      preload: RECORDER,
      extraEnv: {
        OPENAI_API_KEY: "",
        OPENAI_BASE_URL: "",
        ...proxy.env,
        ESCOUADE_EGRESS_LOG: log,
      },
    });
    let asked = { status: 0, body: "" };
    try {
      // Titres, routage, liste des modèles, vérification au démarrage : le temps de partir.
      await Bun.sleep(3_000);
      asked = await say(server.port, randomUUID(), "Bonjour Escouade");
    } finally {
      await server.stop();
    }

    expectNoEgress(log, from);
    expect(asked.body).not.toContain("Reçu : Bonjour Escouade");
    expect(asked.body).toContain("Model credential is not configured");
  }, 180_000);

  test("une clé du coffre sans adresse est ignorée : le serveur démarre, l'avertit, et chaque tour est refusé", async () => {
    // Une base à part : la clé du coffre servirait aux autres tests de ce fichier.
    const vault = await createBootDatabase();
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    const refusal =
      "Une clé de modèle est enregistrée dans Administration > Identifiants, mais OPENAI_BASE_URL n'est pas écrite : Escouade ne s'en sert pas. Écrivez l'adresse du fournisseur dans OPENAI_BASE_URL, puis redémarrez Escouade.";
    try {
      const id = randomUUID();
      const sql = new SQL(vault.url);
      try {
        // La clé du paquet d'exemple (`examples/service-public/model.yaml`), chiffrée pour sa ligne.
        await sql`INSERT INTO credentials (id, kind, provider, key_id, encrypted_value, metadata)
          VALUES (${id}, 'model', 'openai', 'openai-api-key', ${await encryptSecret(
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "cle-du-coffre",
            credentialPlace(id),
          )}, ${{}})`;
      } finally {
        await sql.close();
      }

      const server = await startServer({
        databaseUrl: vault.url,
        modelPort: model.port as number,
        preload: RECORDER,
        extraEnv: {
          OPENAI_API_KEY: "",
          OPENAI_BASE_URL: "",
          ...proxy.env,
          ESCOUADE_EGRESS_LOG: log,
        },
      });
      let asked = { status: 0, body: "" };
      let output = "";
      try {
        await Bun.sleep(3_000);
        asked = await say(server.port, randomUUID(), "Bonjour Escouade");
        output = server.output();
      } finally {
        await server.stop();
      }

      expectNoEgress(log, from);
      const warning = output
        .split("\n")
        .find((line) => line.includes("model-credential-without-address"));
      expect(warning).toBeDefined();
      expect(JSON.parse(warning ?? "{}").message).toBe(refusal);
      // Jamais la valeur de la clé.
      expect(output).not.toContain("cle-du-coffre");
      expect(asked.body).not.toContain("Reçu : Bonjour Escouade");
      expect(asked.body).toContain(refusal);
    } finally {
      await vault.drop();
    }
  }, 240_000);
});
