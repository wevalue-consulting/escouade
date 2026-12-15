// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alwaysAsks, notShownWholeRefusal } from "../src/approvals/always-ask";
import { decideAction } from "../src/approvals/policy";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalCandidate,
  type ApprovalRule,
  type ApprovalTeamRule,
} from "../src/approvals/types";
import {
  catalogueEntry,
  classifyTool,
  closedEntryRefusal,
  customUrlRefusal,
  hostAdmissible,
  laSuiteDriveFor,
  laSuiteFor,
  oauthEndpointsFor,
  parseMcpAllowedHosts,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import {
  laSuiteDriveConfiguration,
  storageUrlAdmitted,
} from "../src/plugins/lasuite";
import * as laSuiteDrive from "../src/plugins/lasuite-drive";
import { effectiveUrl } from "../src/plugins/plugin-store/model";

/**
 * Escouade (#76) : la configuration de Fichiers (Drive) et l'entrée `lasuite-drive` du catalogue.
 *
 * Ce que ces tests tiennent : Fichiers est fermé tant que l'exploitant n'a pas écrit son adresse et
 * celles du fournisseur d'identité ; il s'ouvre sans Docs, et Docs sans lui ; le stockage objet où
 * part un dépôt est nommé par l'exploitant, ou le dépôt est fermé ; l'hôte de Fichiers et celui du
 * stockage ne s'ajoutent pas comme un serveur MCP ; déposer un fichier est soumis à la personne à
 * chaque fois, sur une carte fermée, et dans un dossier tient en entier sur la carte.
 */

const NONE = new Set<string>();
const IDENTITY = {
  LASUITE_OIDC_AUTHORIZATION_URL:
    "https://auth.ministere.example/realms/agents/protocol/openid-connect/auth",
  LASUITE_OIDC_TOKEN_URL:
    "https://auth.ministere.example/realms/agents/protocol/openid-connect/token",
};
const DRIVE = {
  LASUITE_DRIVE_URL: "https://fichiers.ministere.example",
  ...IDENTITY,
};
const DRIVE_WITH_STORAGE = {
  ...DRIVE,
  LASUITE_DRIVE_STORAGE_URL: "https://s3.ministere.example/fichiers",
};

const entry = catalogueEntry("lasuite-drive");
if (!entry) throw new Error("lasuite-drive is not in the catalogue");
if (entry.auth.kind !== "user-oauth")
  throw new Error("lasuite-drive is not per person");
const auth = entry.auth;

describe("la configuration de Fichiers", () => {
  test("sans LASUITE_DRIVE_URL, Fichiers n'existe pas, même avec le fournisseur d'identité de Docs", () => {
    expect(laSuiteDriveConfiguration({}, NONE)).toEqual({
      ok: false,
      refusal: null,
    });
    expect(
      laSuiteDriveConfiguration(
        { ...IDENTITY, LASUITE_DOCS_URL: "https://docs.ministere.example" },
        NONE,
      ),
    ).toEqual({ ok: false, refusal: null });
  });

  test("son adresse sans le fournisseur d'identité : les variables manquantes sont nommées", () => {
    const read = laSuiteDriveConfiguration(
      { LASUITE_DRIVE_URL: DRIVE.LASUITE_DRIVE_URL },
      NONE,
    );
    expect(read).toEqual({
      ok: false,
      refusal:
        "Drive is not set up on this deployment: LASUITE_OIDC_AUTHORIZATION_URL, LASUITE_OIDC_TOKEN_URL are not set.",
    });
  });

  test("configuré : l'API est l'origine suivie du chemin du code, et le dépôt est fermé sans stockage", () => {
    const read = laSuiteDriveConfiguration(
      { ...DRIVE, LASUITE_DRIVE_URL: "https://fichiers.ministere.example/" },
      NONE,
    );
    expect(read).toEqual({
      ok: true,
      configuration: {
        driveOrigin: "https://fichiers.ministere.example",
        driveApiUrl: "https://fichiers.ministere.example/external_api/v1.0",
        storage: null,
        authorizationUrl: IDENTITY.LASUITE_OIDC_AUTHORIZATION_URL,
        tokenUrl: IDENTITY.LASUITE_OIDC_TOKEN_URL,
        scopes: ["openid", "offline_access"],
      },
    });
  });

  test("ses refus nomment Fichiers et sa variable, pas Docs", () => {
    const withPath = laSuiteDriveConfiguration(
      { ...DRIVE, LASUITE_DRIVE_URL: "https://fichiers.ministere.example/api" },
      NONE,
    );
    expect(withPath).toEqual({
      ok: false,
      refusal:
        "Drive is not set up correctly: LASUITE_DRIVE_URL must be the address of the Drive instance alone, without a path.",
    });
    const http = laSuiteDriveConfiguration(
      { ...DRIVE, LASUITE_DRIVE_URL: "http://fichiers.ministere.example" },
      NONE,
    );
    expect(http.ok).toBe(false);
    expect(!http.ok && http.refusal).toContain("LASUITE_DRIVE_URL");
    const scopes = laSuiteDriveConfiguration(
      { ...DRIVE, LASUITE_OIDC_SCOPES: "email" },
      NONE,
    );
    expect(!scopes.ok && scopes.refusal).toBe(
      "Drive is not set up correctly: LASUITE_OIDC_SCOPES must include openid, which Drive requires.",
    );
  });

  test("Docs et Fichiers s'ouvrent chacun sans l'autre", () => {
    expect(laSuiteDriveFor(DRIVE)).not.toBeNull();
    expect(laSuiteFor(DRIVE)).toBeNull();
    expect(
      laSuiteDriveFor({
        ...IDENTITY,
        LASUITE_DOCS_URL: "https://docs.ministere.example",
      }),
    ).toBeNull();
    expect(
      laSuiteFor({
        ...IDENTITY,
        LASUITE_DOCS_URL: "https://docs.ministere.example",
      }),
    ).not.toBeNull();
  });

  test("le stockage objet : une adresse qui suit les règles, avec ou sans le chemin du seau", () => {
    const read = laSuiteDriveConfiguration(DRIVE_WITH_STORAGE, NONE);
    expect(read.ok && read.configuration.storage).toEqual({
      origin: "https://s3.ministere.example",
      pathPrefix: "/fichiers/",
    });
    const bare = laSuiteDriveConfiguration(
      { ...DRIVE, LASUITE_DRIVE_STORAGE_URL: "https://s3.ministere.example" },
      NONE,
    );
    expect(bare.ok && bare.configuration.storage).toEqual({
      origin: "https://s3.ministere.example",
      pathPrefix: "/",
    });
  });

  test("un stockage objet douteux ferme tout Fichiers, avec la variable à corriger", () => {
    for (const storage of [
      "http://s3.ministere.example",
      "https://cle:secret@s3.ministere.example",
      "https://s3.ministere.example/?X-Amz-Signature=x",
      "https://s3.ministere.example/#seau",
      "http://169.254.169.254/latest",
      "ftp://s3.ministere.example",
      "pas une adresse",
    ]) {
      const read = laSuiteDriveConfiguration(
        { ...DRIVE, LASUITE_DRIVE_STORAGE_URL: storage },
        parseMcpAllowedHosts("169.254.169.254"),
      );
      expect(read.ok).toBe(false);
      expect(!read.ok && read.refusal).toContain("LASUITE_DRIVE_STORAGE_URL");
    }
    // En http, seulement pour un hôte nommé par l'exploitant (une pile de test).
    const listed = laSuiteDriveConfiguration(
      { ...DRIVE, LASUITE_DRIVE_STORAGE_URL: "http://localhost:9002/seau" },
      parseMcpAllowedHosts("localhost:9002"),
    );
    expect(listed.ok).toBe(true);
  });

  test("storageUrlAdmitted : l'origine et le chemin du stockage nommé, la signature dans les paramètres", () => {
    const storage = {
      origin: "https://s3.ministere.example",
      pathPrefix: "/fichiers/",
    };
    const signed =
      "https://s3.ministere.example/fichiers/item/x/note.md?X-Amz-Signature=abc&X-Amz-SignedHeaders=host";
    expect(storageUrlAdmitted(signed, storage)?.href).toBe(signed);
    for (const bad of [
      "https://s3.ailleurs.example/fichiers/item/x/note.md?X-Amz-Signature=abc",
      "http://s3.ministere.example/fichiers/item/x/note.md",
      "https://s3.ministere.example:8443/fichiers/item/x/note.md",
      "https://s3.ministere.example/autre-seau/item/x/note.md",
      "https://s3.ministere.example/fichiers-pas-le-meme/item.md",
      "https://cle:secret@s3.ministere.example/fichiers/item.md",
      "https://s3.ministere.example./fichiers/item.md",
      "https://s3.ministere.example/fichiers/item.md#fragment",
      "pas une adresse",
    ]) {
      expect(storageUrlAdmitted(bad, storage)).toBeNull();
    }
    expect(
      storageUrlAdmitted("http://169.254.169.254/fichiers/x", {
        origin: "http://169.254.169.254",
        pathPrefix: "/fichiers/",
      }),
    ).toBeNull();
  });
});

describe("l'entrée Fichiers du catalogue", () => {
  test("par personne, jamais par une adresse saisie, et sans hôte écrit dans le code", () => {
    expect(entry.host).toBeNull();
    expect(entry.configuredBy).toBe("lasuite-drive");
    expect(entry.askerAccountOnly).toBe(true);
    expect(entry.transport).toBe("lasuite-drive");
    expect(auth.issuer).toBe("lasuite-drive");
    expect(auth.authorizationUrl).toBe("");
    expect(auth.tokenUrl).toBe("");
  });

  test("les dépôts dans Fichiers et sur le poste sont classés comme des écritures", async () => {
    const tools = (await laSuiteDrive.listTools({ url: "" })).map(
      (tool) => tool.name,
    );
    expect(new Set(tools)).toEqual(
      new Set([...(entry.readTools ?? []), ...(entry.writeTools ?? [])]),
    );
    expect(entry.writeTools).toEqual(["upload_file", "save_file_to_computer"]);
    expect(entry.alwaysAsk).toEqual(["upload_file"]);
    expect(classifyTool(entry, "upload_file", true)).toBe("write");
    expect(classifyTool(entry, "save_file_to_computer", true)).toBe("write");
    expect(classifyTool(entry, "read_file", true)).toBe("read");
    // Un outil annoncé que la liste ne nomme pas est une écriture.
    expect(classifyTool(entry, "share_file", true)).toBe("write");
  });

  test("la documentation liée est celle de la version de Fichiers de la pile de test (#355)", () => {
    // Le serveur de Fichiers que `docker/lasuite/` démarre, et sur lequel le connecteur est essayé.
    const compose = readFileSync(
      join(import.meta.dir, "..", "..", "docker", "lasuite", "compose.yaml"),
      "utf8",
    );
    const versions = [
      ...compose.matchAll(/image: lasuite\/drive-backend:(v[\d.]+)\s/g),
    ].map((found) => found[1]);
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions).size).toBe(1);
    expect(entry.docsUrl).toBe(
      `https://github.com/suitenumerique/drive/blob/${versions[0]}/docs/resource_server.md`,
    );
  });

  test("fermée sans configuration : rien n'est envoyé à Fichiers", () => {
    expect(closedEntryRefusal(entry, {})).toBe(
      "Drive is not set up on this deployment: LASUITE_DRIVE_URL, LASUITE_OIDC_AUTHORIZATION_URL, LASUITE_OIDC_TOKEN_URL are not set. Nothing was sent to Drive.",
    );
    // Docs déjà branché : seule l'adresse de Fichiers manque, et seule elle est nommée.
    expect(closedEntryRefusal(entry, IDENTITY)).toBe(
      "Drive is not set up on this deployment: LASUITE_DRIVE_URL is not set. Nothing was sent to Drive.",
    );
    expect(oauthEndpointsFor(auth, {})).toBeNull();
    expect(resolveServerUrl("lasuite-drive", undefined, {})).toBeNull();
    expect(
      hostAdmissible(entry, "https://fichiers.ministere.example", {}),
    ).toBe(false);
  });

  test("configurée : les adresses OAuth du fournisseur d'identité, l'hôte de la configuration", () => {
    expect(closedEntryRefusal(entry, DRIVE)).toBeNull();
    expect(oauthEndpointsFor(auth, DRIVE)).toEqual({
      authorizationUrl: IDENTITY.LASUITE_OIDC_AUTHORIZATION_URL,
      tokenUrl: IDENTITY.LASUITE_OIDC_TOKEN_URL,
      scopes: ["openid", "offline_access"],
    });
    expect(
      resolveServerUrl("lasuite-drive", "https://ailleurs.example", DRIVE)?.url,
    ).toBe("https://fichiers.ministere.example/external_api/v1.0");
    expect(hostAdmissible(entry, "https://ailleurs.example", DRIVE)).toBe(
      false,
    );
    expect(
      hostAdmissible(entry, "https://fichiers.ministere.example", DRIVE),
    ).toBe(true);
  });

  test("ni l'adresse de Fichiers ni celle de son stockage ne s'ajoutent comme un serveur MCP, même listées", () => {
    const listed = parseMcpAllowedHosts(
      "fichiers.ministere.example,s3.ministere.example",
    );
    for (const url of [
      "https://fichiers.ministere.example/external_api/v1.0",
      "https://s3.ministere.example/mcp",
    ]) {
      expect(customUrlRefusal(url, listed, DRIVE_WITH_STORAGE)).toContain(
        "Fichiers",
      );
    }
    // Sans configuration, ces hôtes ne sont ceux d'aucun connecteur.
    expect(
      customUrlRefusal("https://s3.ministere.example/mcp", NONE, {}),
    ).toBeNull();
  });

  describe("l'adresse appelée suit la configuration, pas la ligne en base", () => {
    const saved = { ...process.env };
    afterEach(() => {
      for (const key of [...Object.keys(DRIVE), "MCP_ALLOWED_HOSTS"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });

    test("une ligne modifiée en base ne détourne pas le jeton", () => {
      Object.assign(process.env, DRIVE);
      expect(
        effectiveUrl(
          {
            id: "lasuite-drive",
            url: "https://ailleurs.example/external_api/v1.0",
          },
          entry,
        ),
      ).toBe("https://fichiers.ministere.example/external_api/v1.0");
    });
  });
});

describe("déposer un fichier est soumis à la personne, à chaque fois", () => {
  const candidate: ApprovalCandidate = {
    actorId: "alice",
    botId: "assistant",
    toolRef: "lasuite-drive/upload_file",
    effect: "write",
    scope: "lasuite-drive",
    args: { filename: "cr.md", content: "- Go" },
    target: { serverId: "lasuite-drive", toolName: "upload_file" },
  };
  const open = {
    team: [] as ApprovalTeamRule[],
    personal: [] as ApprovalRule[],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
  };
  const reason = entry.alwaysAskReasons?.upload_file;

  test("une carte fermée, avec la phrase de Fichiers ; les lectures ne demandent rien de plus", () => {
    expect(alwaysAsks({ toolRef: "lasuite-drive/upload_file" })).toEqual({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: reason ?? "",
    });
    expect(reason).toContain("Fichiers");
    for (const tool of entry.readTools ?? []) {
      expect(alwaysAsks({ toolRef: `lasuite-drive/${tool}` })).toBeUndefined();
    }
  });

  test("ni une règle personnelle, ni une règle d'équipe, ni l'ouverture des envois ne l'ouvrent", async () => {
    const closedCard = {
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason,
    };
    expect(await decideAction({ ...open, candidate })).toMatchObject(
      closedCard,
    );
    const allow: ApprovalRule = {
      id: "rule-allow",
      ownerUserId: "alice",
      botId: "*",
      toolRef: "lasuite-drive/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
      account: null,
      kind: null,
      revokedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    };
    expect(
      await decideAction({ ...open, personal: [allow], candidate }),
    ).toMatchObject(closedCard);
    const teamAllow: ApprovalTeamRule = {
      id: "team-allow",
      botId: "*",
      toolRef: "lasuite-drive/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
      account: null,
      revokedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      createdBy: "admin@example.test",
    };
    expect(
      await decideAction({ ...open, team: [teamAllow], candidate }),
    ).toMatchObject(closedCard);
    expect(
      await decideAction({
        ...open,
        actionKinds: { sending: "open" },
        candidate,
      }),
    ).toMatchObject(closedCard);
    const handOff = await decideAction({
      ...open,
      actionKinds: { sending: "hand_off" },
      candidate,
    });
    expect(handOff.behaviour).toBe("hand_off");
  });

  test("dans un dossier, l'appel tient en entier sur la carte, ou il est refusé avant elle", () => {
    const inFolder = (content: string) => ({
      filename: "cr.md",
      content,
      folderId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    });
    expect(
      notShownWholeRefusal(
        entry,
        "upload_file",
        inFolder("x".repeat(APPROVAL_PREVIEW_CHARS)),
      ),
    ).toBeNull();
    for (const content of [
      "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      "token: sk-0123456789abcdef0123456789abcdef",
    ]) {
      const refus = notShownWholeRefusal(
        entry,
        "upload_file",
        inFolder(content),
      );
      expect(refus).toContain(
        "Ask the person how to proceed before changing the destination or content.",
      );
      expect(refus).not.toContain("leave folderId out");
      // #1439 : la phrase, écrite dans `shared/`, reste mot pour mot celle que le collègue IA lisait.
      expect(refus).toBe(
        "Refused before asking the person: with folderId, what upload_file creates is visible to other people at once, so the person must read all of it on the approval card. The card shows each text up to 2000 characters, at most 20 fields, at most 20 entries in a list and at most 4 levels of nesting (anything nested deeper is left out), and hides anything that looks like a password, a key or a token. Ask the person how to proceed before changing the destination or content.",
      );
    }
    // À la racine, seule la personne ouvre le fichier : rien n'est refusé.
    expect(
      notShownWholeRefusal(entry, "upload_file", {
        filename: "cr.md",
        content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      }),
    ).toBeNull();
  });
});
