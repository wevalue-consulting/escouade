// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCT_NAME,
  setProductName,
} from "@openbot/shared/product-name";
import { alwaysAsks, notShownWholeRefusal } from "../src/approvals/always-ask";
import { decideAction } from "../src/approvals/policy";
import {
  type ApprovalCandidate,
  type ApprovalRule,
  type ApprovalTeamRule,
  shownWhole,
} from "../src/approvals/types";
import { accessFor } from "../src/plugins/access";
import {
  type AppAccessFacts,
  accountOf,
  appAccessState,
  ownerGrantsOf,
  unavailableReason,
} from "../src/plugins/app-access";
import {
  CATALOGUE,
  catalogueEntry,
  classifyTool,
  closedEntryRefusal,
  configurationRefusal,
  GRIST_WRITE_REASON,
  gristFor,
  hostAdmissible,
  offeredCatalogue,
  resolveServerUrl,
  reviewedRead,
  serverCredentialKind,
} from "../src/plugins/catalogue";
import * as gristTransport from "../src/plugins/grist";
import {
  GRIST_VARIABLES,
  gristConfiguration,
} from "../src/plugins/grist-config";
import { effectiveUrl } from "../src/plugins/plugin-store/model";
import { adminInputFor } from "../src/plugins/route-groups/app-access";
import { transportFor } from "../src/plugins/transport";

/**
 * La configuration Grist et l'entrée `grist` du catalogue (spec 05, « Ce qu'on ajoute », 1).
 *
 * Ce que ces tests tiennent : l'application est fermée tant que l'exploitant n'a pas écrit les trois
 * variables, et une valeur douteuse la ferme au lieu d'être corrigée, avec une phrase qui nomme la
 * variable ; l'hôte est celui de la configuration et jamais celui d'un appelant ou de la base ; la
 * clé n'est jamais choisie par le magasin ; chaque outil est rangé (lecture ou écriture) ; les
 * écritures sont soumises à la personne à chaque fois, Vigilance renforcée désactivée comprise ; et
 * une colonne « Passation » ne fait pas refuser l'écriture avant la carte.
 */

const NONE = new Set<string>();
const KEY = "0123456789abcdef0123456789abcdef01234567";
const PUBLIC = {
  LASUITE_GRIST_URL: "https://grist.ministere.example",
  LASUITE_GRIST_API_KEY: KEY,
  LASUITE_GRIST_ORG: "escouade",
};

const found = catalogueEntry("grist");
if (!found) throw new Error("grist is not in the catalogue");
const entry = found;

const configured = (environment: Record<string, string>) =>
  gristConfiguration(environment, NONE);
const causeOf = (environment: Record<string, string>) => {
  const read = configured(environment);
  return read.ok ? null : read.cause;
};

describe("la configuration Grist", () => {
  test("trois variables https : l'API est l'origine suivie de /api, l'organisation et la clé telles quelles", () => {
    expect(configured(PUBLIC)).toEqual({
      ok: true,
      configuration: {
        origin: "https://grist.ministere.example",
        apiUrl: "https://grist.ministere.example/api",
        apiKey: KEY,
        org: "escouade",
      },
    });
    // Une barre finale est admise, et retirée.
    expect(
      configured({
        ...PUBLIC,
        LASUITE_GRIST_URL: "https://grist.ministere.example/",
      }),
    ).toMatchObject({ ok: true });
  });

  test("une variable absente est nommée, et rien n'est complété", () => {
    for (const name of GRIST_VARIABLES) {
      const environment: Record<string, string> = { ...PUBLIC };
      delete environment[name];
      expect(causeOf(environment)).toBe(`${name} n'est pas posée.`);
      // Vide ou faite d'espaces : absente aussi.
      expect(causeOf({ ...PUBLIC, [name]: "   " })).toBe(
        `${name} n'est pas posée.`,
      );
    }
    expect(causeOf({})).toBe(
      "LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG ne sont pas posées.",
    );
    expect(causeOf({ LASUITE_GRIST_ORG: "escouade" })).toBe(
      "LASUITE_GRIST_URL et LASUITE_GRIST_API_KEY ne sont pas posées.",
    );
  });

  test("l'adresse suit les règles de Docs (lasuite.ts), dites en français", () => {
    const with_ = (url: string, hosts = NONE) =>
      (() => {
        const read = gristConfiguration(
          { ...PUBLIC, LASUITE_GRIST_URL: url },
          hosts,
        );
        return read.ok ? null : read.cause;
      })();
    expect(with_("pas une adresse")).toBe(
      "LASUITE_GRIST_URL n'est pas une adresse.",
    );
    expect(with_("ftp://grist.ministere.example")).toBe(
      "LASUITE_GRIST_URL doit être une adresse https.",
    );
    expect(with_("https://grist.ministere.example.")).toBe(
      "LASUITE_GRIST_URL doit nommer son hôte sans point final.",
    );
    expect(with_("http://grist:8484")).toBe(
      "LASUITE_GRIST_URL doit être une adresse https, sauf pour un hôte nommé dans MCP_ALLOWED_HOSTS.",
    );
    // http admis pour un hôte nommé, avec ou sans son port.
    expect(with_("http://grist:8484", new Set(["grist:8484"]))).toBeNull();
    expect(with_("http://grist:8484", new Set(["grist"]))).toBeNull();
    expect(with_("https://moi:secret@grist.ministere.example")).toBe(
      "LASUITE_GRIST_URL ne doit porter ni nom d'utilisateur ni mot de passe.",
    );
    expect(with_("https://grist.ministere.example/?org=autre")).toBe(
      "LASUITE_GRIST_URL ne doit porter ni paramètre ni fragment.",
    );
    expect(with_("https://grist.ministere.example/#x")).toBe(
      "LASUITE_GRIST_URL ne doit porter ni paramètre ni fragment.",
    );
    expect(with_("http://169.254.169.254", new Set(["169.254.169.254"]))).toBe(
      "LASUITE_GRIST_URL nomme l'adresse qui garde les identifiants du cloud de ce déploiement.",
    );
    expect(with_("https://grist.ministere.example/o/escouade")).toBe(
      "LASUITE_GRIST_URL doit être l'origine de Grist seule, sans chemin.",
    );
  });

  test("une clé qui ne tient pas dans un en-tête ferme tout, et n'est jamais recopiée", () => {
    for (const key of [
      "cle avec espace",
      "cle\nInjectee: oui",
      "é".repeat(10),
    ]) {
      const cause = causeOf({ ...PUBLIC, LASUITE_GRIST_API_KEY: key });
      expect(cause).toContain("LASUITE_GRIST_API_KEY");
      expect(cause).not.toContain(key);
    }
    expect(
      causeOf({ ...PUBLIC, LASUITE_GRIST_API_KEY: "x".repeat(513) }),
    ).toContain("LASUITE_GRIST_API_KEY");
    expect(
      causeOf({ ...PUBLIC, LASUITE_GRIST_API_KEY: "x".repeat(512) }),
    ).toBeNull();
  });

  test("l'organisation : lettres minuscules, chiffres et tirets, et rien que Grist lise autrement", () => {
    // « o- » ailleurs qu'en tête reste un nom : Grist ne lit que le préfixe.
    for (const org of ["escouade", "suivi-2026", "a", "budget-o-3", "o3"]) {
      expect(causeOf({ ...PUBLIC, LASUITE_GRIST_ORG: org })).toBeNull();
    }
    // `getOrgKey` (ApiServer.ts:95-106) : current, un nombre. `_wherePlainOrg`
    // (HomeDBManager.ts:4778-4795) : un site personnel, et o-… pour l'identifiant d'une
    // organisation, avec ou sans le préfixe de GRIST_ID_PREFIX (#1682).
    for (const org of [
      "Escouade",
      "escouade_ia",
      "o/autre",
      "current",
      "42",
      "docs",
      "docs-12",
      "o-3",
      "o-s3",
      "o-finances",
      "o-",
      "x".repeat(64),
    ]) {
      expect(causeOf({ ...PUBLIC, LASUITE_GRIST_ORG: org })).toBe(
        "LASUITE_GRIST_ORG doit être le nom d'une organisation Grist, tel qu'il paraît dans /o/<nom>/ : lettres minuscules, chiffres et tirets, et ni current, ni un nombre, ni un site personnel (docs, docs-…), ni o-…, que Grist lit comme l'identifiant d'une organisation.",
      );
    }
  });
});

describe("fermé sans configuration, et le serveur démarre", () => {
  test("le modèle lit la phrase de la spec, qui nomme la variable", () => {
    const environment: Record<string, string> = { ...PUBLIC };
    delete environment.LASUITE_GRIST_URL;
    expect(closedEntryRefusal(entry, environment)).toBe(
      "Grist n'est pas configuré sur ce déploiement : LASUITE_GRIST_URL n'est pas posée. Rien n'a été envoyé à Grist.",
    );
    // Invalide : la variable en cause et la règle qu'elle ne suit pas.
    expect(
      closedEntryRefusal(entry, {
        ...PUBLIC,
        LASUITE_GRIST_URL: "http://grist:8484",
      }),
    ).toBe(
      "Grist n'est pas configuré sur ce déploiement : LASUITE_GRIST_URL doit être une adresse https, sauf pour un hôte nommé dans MCP_ALLOWED_HOSTS. Rien n'a été envoyé à Grist.",
    );
  });

  test("l'administrateur lit la phrase de la spec, avec le nom du produit", () => {
    expect(closedEntryRefusal(entry, {}, "admin")).toBe(
      "Grist n'est pas configuré : posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la configuration du serveur, puis redémarrez Escouade. LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG ne sont pas posées.",
    );
    setProductName("Brigade");
    try {
      expect(closedEntryRefusal(entry, {}, "admin")).toContain(
        "puis redémarrez Brigade.",
      );
    } finally {
      setProductName(DEFAULT_PRODUCT_NAME);
    }
  });

  test("configurée, rien ne la ferme ; sans elle, rien ne casse : l'entrée reste offerte, fermée", () => {
    expect(closedEntryRefusal(entry, PUBLIC)).toBeNull();
    expect(gristFor({})).toBeNull();
    expect(offeredCatalogue({}).map((offered) => offered.key)).toContain(
      "grist",
    );
    expect(resolveServerUrl("grist", undefined, {})).toBeNull();
  });
});

describe("l'entrée Grist du catalogue", () => {
  test("sans hôte écrit dans le code, réglée par la configuration, servie dans le processus", () => {
    expect(entry.host).toBeNull();
    expect(entry.hostPattern).toBeUndefined();
    expect(entry.configuredBy).toBe("grist");
    expect(entry.path).toBe("/api");
    expect(entry.transport).toBe("grist");
    expect(transportFor("grist")).toBe(
      gristTransport as unknown as ReturnType<typeof transportFor>,
    );
    // Ni par personne, ni réservée au compte de la personne : une clé de service, pour tous.
    expect(entry.askerAccountOnly).toBeUndefined();
  });

  test("la clé est celle de la configuration : ni coffre, ni jeton choisi par le magasin", () => {
    expect(entry.auth).toEqual({ kind: "deployment-config" });
    // Aucun identifiant de clé n'est pris à l'ajout de l'application.
    expect(serverCredentialKind(entry)).toBeNull();
    expect(
      accessFor(
        {
          provenance: "first-party",
          url: "https://ailleurs.example",
          authScheme: null,
        },
        entry,
      ),
    ).toEqual({
      transport: "grist",
      credential: "none",
      reachedAs: "deployment",
      ownCredential: false,
      toolkit: null,
    });
  });

  test("chaque outil du transport est rangé : trois lectures, deux écritures, rien d'autre", async () => {
    const tools = (await gristTransport.listTools({ url: "" })).map(
      (tool) => tool.name,
    );
    expect(tools).toEqual([
      "list_documents",
      "list_tables",
      "read_records",
      "add_records",
      "update_records",
    ]);
    expect(entry.readTools).toEqual([
      "list_documents",
      "list_tables",
      "read_records",
    ]);
    expect(entry.writeTools).toEqual(["add_records", "update_records"]);
    // Aucun outil de suppression, de schéma ni de formule.
    for (const name of tools) {
      expect(name).not.toMatch(
        /delete|remove|column|table_|formula|schema|sql/,
      );
    }
    expect(gristTransport.listNeedsCredential).toBe(false);
    expect(gristTransport.listIsThisCode).toBe(true);
  });

  test("classifyTool classe chaque outil selon l'entrée revue", () => {
    for (const name of entry.readTools ?? []) {
      expect(classifyTool(entry, name, true, null)).toBe("read");
      // Une écriture enregistrée par la liste resserre une lecture revue ; l'inverse n'arrive jamais.
      expect(classifyTool(entry, name, true, "write")).toBe("write");
    }
    for (const name of entry.writeTools) {
      expect(classifyTool(entry, name, true, null)).toBe("write");
      // Une écriture revue reste une écriture, quoi que dise la liste.
      expect(classifyTool(entry, name, true, "read")).toBe("write");
    }
    // Un outil que l'entrée ne nomme pas est une écriture.
    expect(classifyTool(entry, "delete_records", true, null)).toBe("write");
    expect(classifyTool(entry, "read_records", false, null)).toBe("write");
  });

  test("reviewedRead : vrai pour chaque lecture, faux pour chaque écriture, avec la clé de service", () => {
    const access = accessFor(
      { provenance: "first-party", url: "", authScheme: null },
      entry,
    );
    // La clé de service n'est pas le compte de la personne.
    expect(access.ownCredential).toBe(false);
    // `reviewedRead` ne lit que la liste revue : chaque lecture y est, aucune écriture.
    for (const name of entry.readTools ?? []) {
      expect(reviewedRead(entry, name, { destructive: false })).toBe(true);
    }
    for (const name of entry.writeTools) {
      expect(reviewedRead(entry, name, { destructive: false })).toBe(false);
    }
    expect(reviewedRead(entry, "delete_records", { destructive: false })).toBe(
      false,
    );
  });

  test("l'hôte est celui de la configuration, jamais celui d'un appelant", () => {
    expect(resolveServerUrl("grist", undefined, PUBLIC)?.url).toBe(
      "https://grist.ministere.example/api",
    );
    expect(
      resolveServerUrl("grist", "https://ailleurs.example", PUBLIC)?.url,
    ).toBe("https://grist.ministere.example/api");
    expect(hostAdmissible(entry, "https://ailleurs.example", PUBLIC)).toBe(
      false,
    );
    expect(
      hostAdmissible(entry, "https://grist.ministere.example", PUBLIC),
    ).toBe(true);
    expect(hostAdmissible(entry, "https://grist.ministere.example", {})).toBe(
      false,
    );
  });

  describe("l'adresse appelée suit la configuration, pas la ligne en base", () => {
    const saved = { ...process.env };
    afterEach(() => {
      for (const key of [...GRIST_VARIABLES, "MCP_ALLOWED_HOSTS"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });

    test("une ligne modifiée en base ne détourne pas la clé", () => {
      Object.assign(process.env, PUBLIC);
      expect(
        effectiveUrl(
          { id: "grist", url: "https://ailleurs.example/api" },
          entry,
        ),
      ).toBe("https://grist.ministere.example/api");
    });
  });
});

describe("l'application dit à qui la regarde si elle est configurée", () => {
  const facts = (hasCredential: boolean): AppAccessFacts => ({
    provider: "catalogue",
    present: true,
    composioConfigured: false,
    authScheme: null,
    accountMode: null,
    catalogueAuth: entry.auth,
    hasCredential,
    granted: true,
    ownerGrants: null,
    mayGiveOwn: false,
    personal: null,
    shared: null,
    sharedAdmitted: null,
  });

  test("la « clé manquante » est celle de la configuration", () => {
    expect(unavailableReason(facts(false))).toBe("token_missing");
    expect(appAccessState(facts(false))).toBe("disabled");
    expect(unavailableReason(facts(true))).toBeNull();
    expect(appAccessState(facts(true))).toBe("ready");
  });

  test("le compte du déploiement, donné aux collègues IA par un administrateur seulement", () => {
    expect(accountOf(facts(true))).toBe("deployment");
    expect(ownerGrantsOf(facts(true))).toBe("admin");
  });

  test("approuver une demande : rien à saisir à l'écran, la phrase dit les variables à poser", () => {
    // Ni adresse, ni jeton, ni client OAuth : tout est dans la configuration du serveur.
    expect(adminInputFor(entry)).toBeNull();
    expect(configurationRefusal(entry, {})).toBe(
      closedEntryRefusal(entry, {}, "admin"),
    );
    expect(configurationRefusal(entry, {})).toStartWith(
      "Grist n'est pas configuré : posez LASUITE_GRIST_URL",
    );
    expect(configurationRefusal(entry, PUBLIC)).toBeNull();
    // Docs, réglé par la configuration lui aussi, demande son client OAuth et non une adresse.
    const docs = catalogueEntry("lasuite-docs");
    if (!docs) throw new Error("lasuite-docs is not in the catalogue");
    expect(adminInputFor(docs)).toBe(
      "an OAuth client registered with the vendor",
    );
    expect(configurationRefusal(docs, {})).toBeNull();
  });
});

describe("les écritures sont soumises à la personne, à chaque fois", () => {
  test("une carte fermée, avec la phrase de Grist", () => {
    for (const tool of entry.writeTools) {
      expect(alwaysAsks({ toolRef: `grist/${tool}` })).toEqual({
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        closed: true,
        reason: GRIST_WRITE_REASON,
      });
    }
    expect(GRIST_WRITE_REASON).toBe(
      "L'enregistrement est écrit dans Grist et aussitôt visible de toutes les personnes qui ont accès au document. Chaque écriture vous est soumise.",
    );
  });

  test("les lectures ne demandent rien", () => {
    for (const tool of entry.readTools ?? []) {
      expect(alwaysAsks({ toolRef: `grist/${tool}` })).toBeUndefined();
    }
  });

  test("Vigilance renforcée désactivée, une écriture Grist affiche une carte fermée, une lecture non", async () => {
    const open = {
      team: [] as ApprovalTeamRule[],
      personal: [] as ApprovalRule[],
      customRulesEnabled: true,
      autoReview: false,
      // La Vigilance renforcée (`approval_preferences.enabled`), désactivée par défaut.
      askBeforeChanges: false,
    };
    const candidate = (tool: string, effect: "read" | "write") =>
      ({
        actorId: "alice",
        botId: "assistant",
        toolRef: `grist/${tool}`,
        effect,
        scope: "grist",
        args: { docId: "Suivi1", tableId: "Dossiers" },
        target: { serverId: "grist", toolName: tool },
      }) satisfies ApprovalCandidate;
    for (const tool of entry.writeTools) {
      expect(
        await decideAction({ ...open, candidate: candidate(tool, "write") }),
      ).toMatchObject({
        behaviour: "ask",
        closed: true,
        reason: GRIST_WRITE_REASON,
      });
    }
    // Sans l'entrée revue, la même écriture passait sans carte : c'est ce que la règle répare.
    const unlisted = await decideAction({
      ...open,
      candidate: {
        ...candidate("add_records", "write"),
        toolRef: "grist-mcp/add_records",
        scope: "grist-mcp",
        target: { serverId: "grist-mcp", toolName: "add_records" },
      },
    });
    expect(unlisted.behaviour).not.toBe("ask");
    for (const tool of entry.readTools ?? []) {
      expect(
        (await decideAction({ ...open, candidate: candidate(tool, "read") }))
          .behaviour,
      ).not.toBe("ask");
    }
  });

  test("une colonne « Passation » tient en entier sur la carte : rien n'est refusé avant elle", () => {
    const args = {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Passation", "Secretariat", "Tokens_emis", "Statut"],
      rows: [["Mme Martin", "Bureau 2", 12, "Ouvert"]],
    };
    expect(shownWhole(args)).toBe(true);
    expect(notShownWholeRefusal(entry, "add_records", args)).toBeNull();
    const update = {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Passation"],
      updates: [{ id: 3, values: ["M. Durand"] }],
    };
    expect(notShownWholeRefusal(entry, "update_records", update)).toBeNull();
    // Avec l'objet `fields` de l'API de Grist, la même colonne aurait été masquée sur la carte.
    expect(
      shownWhole({
        docId: "Suivi1",
        records: [{ fields: { Passation: "x" } }],
      }),
    ).toBe(false);
  });

  test("les deux écritures nomment docId : la carte montre tout, ou l'écriture est refusée avant", () => {
    expect(entry.shownWholeWhen).toEqual({
      add_records: "docId",
      update_records: "docId",
    });
    const tooLong = {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Note"],
      rows: [["x".repeat(2001)]],
    };
    expect(notShownWholeRefusal(entry, "add_records", tooLong)).not.toBeNull();
  });
});

test("le catalogue n'a qu'une entrée Grist", () => {
  expect(
    CATALOGUE.filter((candidate) => candidate.transport === "grist"),
  ).toHaveLength(1);
});
