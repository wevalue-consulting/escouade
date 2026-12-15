// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computerGuidance,
  destructiveToolNote,
} from "@openbot/shared/bot-prompt";
import { elide } from "@openbot/shared/elision";
import {
  DEFAULT_PRODUCT_NAME,
  productName,
  setProductName,
} from "@openbot/shared/product-name";
import {
  externalBotLaunchRefusal,
  externalEndpointNotAdmin,
} from "../src/agents/external-endpoint";
import { frameworkOf } from "../src/agents/framework";
import { ManagedAgentUnavailableError } from "../src/agents/profile-store";
import { OPENBOT_TOOL_LIMIT, toolLimitRefusal } from "../src/agents/tool-limit";
import { SENTENCES as BOT_BROWSER_SENTENCES } from "../src/browser/bot-browser";
import { RECORDING_WITHOUT_DESTINATION } from "../src/browser/host";
import { SENTENCES as BROWSER_SENTENCES } from "../src/browser/routes";
import { internalNameRefusal } from "../src/computer/client";
import { checkNavigationTarget } from "../src/computer/target";
import { REFUS_NON_MESURE } from "../src/consommation/budget";
import {
  builtInAgentConfiguration,
  MASTRA_CONTEXT,
  registeredAgentFromRow,
  standingRoleMessage,
} from "../src/copilot";
import { type PdfRefusal, pdfFileRefusal } from "../src/documents/pdf-text";
import { noFolders } from "../src/host-access/tools";
import { IdentityConflictError } from "../src/identity/types";
import { PERSONAL_MEMORY_CONTEXT } from "../src/memory/tools";
import { withReadRetries } from "../src/plugins/transient";
import { pingText } from "../src/proactive/ping";
import { RECORDER_SENTENCES } from "../src/recorder/guard";
import { loadTenantPackage } from "../src/tenant-package";

/**
 * Escouade (#24) : un collègue IA dit qui il est avec le nom du produit que donne le paquet de
 * déploiement (`tenant.product_name` dans `brand.yaml`), « Escouade » par défaut, et jamais
 * « OpenBot ». Constaté en production le 2026-12-04 : à « qui es-tu ? », l'Assistant général
 * répondait « l'Assistant général d'OpenBot ».
 *
 * Le paquet de ce test nomme le produit « Brigade », ni Escouade ni OpenBot : une consigne qui dirait
 * encore l'un des deux montre une phrase oubliée, ou une constante de module figée sur le nom connu à
 * l'import (voir `shared/product-name.ts`). D'où une vérification sur la consigne entière, et pas
 * seulement sur sa première ligne.
 */

const SERVICE_PUBLIC = fileURLToPath(
  new URL("../../examples/service-public", import.meta.url),
);

const temporary: string[] = [];

afterEach(async () => {
  setProductName(DEFAULT_PRODUCT_NAME);
  for (const directory of temporary.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Le paquet par défaut d'Escouade, recopié avec un autre nom de produit. */
async function packageNamed(product: string) {
  const directory = await mkdtemp(join(tmpdir(), "escouade-produit-"));
  temporary.push(directory);
  await cp(SERVICE_PUBLIC, directory, { recursive: true });
  const brand = join(directory, "brand.yaml");
  const original = await readFile(brand, "utf8");
  const renamed = original.replace(
    /product_name: .*/,
    `product_name: ${product}`,
  );
  expect(renamed).not.toBe(original);
  await writeFile(brand, renamed);
  return loadTenantPackage(directory);
}

/** La consigne entière d'un collègue IA intégré du paquet, pour une tâche programmée avec ordinateur. */
function builtInPrompt(
  agents: Awaited<ReturnType<typeof packageNamed>>["agents"],
) {
  const row = agents.find((agent) => agent.id === "general-assistant");
  if (!row) throw new Error("le paquet ne livre pas l'Assistant général");
  const agent = registeredAgentFromRow(row);
  if (agent?.type !== "built_in")
    throw new Error("l'Assistant général n'est pas un collègue IA intégré");
  const configuration = builtInAgentConfiguration(
    agent,
    { provider: "openai", defaultModel: "gpt-5.5" },
    "clé-de-test",
    [],
    computerGuidance,
    [],
    undefined,
    undefined,
    new Set(),
    new Date("2026-12-04T10:00:00Z"),
    undefined,
    undefined,
    undefined,
    // Une tâche programmée : ses règles nomment aussi le produit (`runModeGuidance`).
    { mode: "routine" },
  );
  return {
    name: row.name,
    prompt: String((configuration as { prompt?: unknown }).prompt),
  };
}

describe("l'identité d'un collègue IA", () => {
  test("dit Escouade par défaut, sans paquet qui nomme le produit", () => {
    expect(productName()).toBe("Escouade");
    expect(frameworkOf({ type: "built_in", configuration: {} })).toBe(
      "Escouade",
    );
  });

  test("reprend le nom de produit du paquet, dans toute la consigne d'un collègue IA intégré", async () => {
    const tenantPackage = await packageNamed("Brigade");
    expect(tenantPackage.productName).toBe("Brigade");
    // Ce que fait le démarrage (`server/src/index.ts`), juste après la lecture du paquet.
    setProductName(tenantPackage.productName);

    const { name, prompt } = builtInPrompt(tenantPackage.agents);
    expect(prompt).toContain(`You are ${name}, a Bot in Brigade.`);
    expect(prompt).toContain("The agent framework you run on is Brigade.");
    expect(prompt).toContain("Brigade asks the person itself");
    expect(prompt).toContain("Brigade will still ask the person");
    expect(prompt).not.toContain("OpenBot");
    expect(prompt).not.toContain("Escouade");
  });

  test("reprend le nom de produit du paquet dans les règles d'un collègue IA externe", async () => {
    setProductName((await packageNamed("Brigade")).productName);
    const role = standingRoleMessage(
      {
        id: "risque",
        name: "Risque",
        title: "Contrôle et conformité",
        roleDescription: "Vérifie les dossiers avant leur envoi.",
      },
      undefined,
      "LangChain",
    );
    expect(role.content).toContain(
      "When you use the apps and tools Brigade gives you, Brigade asks the person itself",
    );
    expect(role.content).not.toContain("OpenBot");
    expect(role.content).not.toContain("Escouade");
  });

  test("reprend le nom de produit du paquet sur un outil destructif et dans une notification", async () => {
    setProductName((await packageNamed("Brigade")).productName);
    expect(destructiveToolNote()).toContain("so Brigade asks the person");
    expect(frameworkOf({ type: "built_in", configuration: {} })).toBe(
      "Brigade",
    );
    const { text } = pingText([
      {
        suggestionId: "s1",
        agentId: "courrier",
        agentName: "Courrier",
        title: "Répondre à la mairie.",
        why: "Le dossier attend une réponse.",
        sourceApp: null,
      },
    ]);
    expect(text).toEndWith("Start or hide it in Brigade.");
  });

  /*
   * Escouade (#115) : les refus et les erreurs d'outils que le collègue IA lit, et qu'il peut répéter
   * à la personne. Chacun est construit à l'appel : une phrase figée à l'import dirait Escouade ici.
   */
  test("reprend le nom de produit dans les refus et les erreurs d'outils", async () => {
    setProductName("Brigade");
    const said: string[] = [];
    for (const address of [
      "http://169.254.169.254/latest",
      "http://10.0.0.5/",
    ]) {
      const verdict = checkNavigationTarget(address);
      if (verdict.allowed) throw new Error(`${address} devait être refusée.`);
      said.push(verdict.reason);
    }
    said.push(
      new ManagedAgentUnavailableError().message,
      noFolders(),
      // Des accesseurs, dans un objet de module : une propriété simple y figerait le nom.
      BROWSER_SENTENCES.notSetUp,
      BROWSER_SENTENCES.clearedNotFinished,
      BOT_BROWSER_SENTENCES.notSetUp,
      BOT_BROWSER_SENTENCES.clearedNotFinished,
    );
    const failure = Object.assign(new Error("The app is busy"), {
      status: 503,
    });
    await withReadRetries(
      async (): Promise<{ text: string; isError: boolean }> => {
        throw failure;
      },
      async () => {},
    ).catch(() => {});
    said.push(failure.message);

    expect(said.filter((text) => !text.includes("Brigade"))).toEqual([]);
    expect(said.filter((text) => /OpenBot|Escouade/.test(text))).toEqual([]);
  });

  /*
   * Escouade (#193, spec 10 §6) : les refus, erreurs et textes du modèle qui disaient encore
   * « OpenBot » ou « Escouade » en dur. Chacun cite le nom du paquet, construit à l'appel, ou dit
   * « ce déploiement ».
   */
  test("reprend le nom de produit dans les refus et erreurs restés sous OpenBot ou Escouade (#193)", () => {
    setProductName("Brigade");
    const named = [
      new IdentityConflictError().message,
      internalNameRefusal(),
      BROWSER_SENTENCES.notSetUpSingleUser,
      BROWSER_SENTENCES.notAnsweringSingleUser,
      BOT_BROWSER_SENTENCES.notSetUpSingleUser,
      RECORDER_SENTENCES.signedOut(),
      RECORDER_SENTENCES.organizationEnded(),
      RECORDER_SENTENCES.codeSpent(),
      externalEndpointNotAdmin(),
      externalBotLaunchRefusal("Courrier"),
      toolLimitRefusal("Courrier", 200, {
        provider: OPENBOT_TOOL_LIMIT,
        limit: 128,
      }),
      ...(
        [
          "too-large",
          "not-pdf",
          "scanned",
          "encrypted",
          "protected",
          "malformed",
          "timeout",
          "memory",
          "busy",
          "failed",
          "ocr-failed",
          "ocr-empty",
          "ocr-not-sent",
          "ocr-stopped",
        ] satisfies PdfRefusal[]
      ).map((reason) => pdfFileRefusal(reason, "rapport.pdf")),
    ];
    expect(named.filter((text) => !text.includes("Brigade"))).toEqual([]);

    // Ceux qui disent « ce déploiement » plutôt qu'un nom.
    const unnamed = [REFUS_NON_MESURE, RECORDING_WITHOUT_DESTINATION];
    expect(unnamed.filter((text) => !/ce déploiement/i.test(text))).toEqual([]);

    expect(
      [...named, ...unnamed].filter((text) => /OpenBot|Escouade/.test(text)),
    ).toEqual([]);
  });

  test("élide le nom du paquet là où le français l'exige (#193)", () => {
    setProductName("Atelier");
    expect(externalEndpointNotAdmin()).toContain("hors d'Atelier");
    setProductName("Brigade");
    expect(externalEndpointNotAdmin()).toContain("hors de Brigade");
    // Les textes de l'exploitant, au nom du logiciel (`DEFAULT_PRODUCT_NAME`).
    expect(elide("de", "Escouade")).toBe("d'Escouade");
    expect(elide("que", "Escouade")).toBe("qu'Escouade");
    expect(elide("de", "Brigade")).toBe("de Brigade");
    expect(elide("que", "Brigade")).toBe("que Brigade");
  });

  test("ne nomme aucun produit dans les textes que lit le modèle (#193)", () => {
    setProductName("Brigade");
    const forTheModel = [
      ...Object.values(MASTRA_CONTEXT),
      PERSONAL_MEMORY_CONTEXT,
    ];
    expect(
      forTheModel.filter((text) => /OpenBot|Escouade|Brigade/.test(text)),
    ).toEqual([]);
  });

  test("un nom vide garde le nom par défaut", () => {
    setProductName("   ");
    expect(productName()).toBe("Escouade");
  });
});
