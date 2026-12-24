// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { ANCIENNE_ENTREE_RESTE } from "@openbot/shared/agenda-event";
import { PARENT_INVALIDE } from "@openbot/shared/lasuite-docs";
import {
  ALWAYS_ASK_REASON,
  alwaysAsks,
  notShownWholeRefusal,
} from "../src/approvals/always-ask";
import { decideAction } from "../src/approvals/policy";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalCandidate,
  type ApprovalConversationGrant,
  type ApprovalRule,
  type ApprovalTeamRule,
  shownWhole,
} from "../src/approvals/types";
import {
  catalogueEntry,
  closedEntryRefusal,
  consentAuthFor,
  customUrlRefusal,
  hostAdmissible,
  laSuiteFor,
  laSuiteSetupRefusal,
  oauthEndpointsFor,
  parseMcpAllowedHosts,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import {
  DEFAULT_LASUITE_SCOPES,
  laSuiteConfiguration,
  laSuiteUrlRefusal,
} from "../src/plugins/lasuite";
import * as laSuiteDocs from "../src/plugins/lasuite-docs";
import { authorizationUrlFor } from "../src/plugins/oauth";
import { effectiveUrl } from "../src/plugins/plugin-store/model";

/**
 * La configuration La Suite et l'entrée `lasuite-docs` du catalogue.
 *
 * Ce que ces tests tiennent : le connecteur est fermé tant que l'exploitant n'a pas écrit les trois
 * adresses, et une adresse douteuse le ferme au lieu d'être corrigée ; l'hôte de Docs est celui de la
 * configuration et jamais celui d'un appelant ou de la base ; la création d'un document est soumise à
 * la personne à chaque fois, sur une carte fermée.
 */

const NONE = new Set<string>();
const PUBLIC = {
  LASUITE_DOCS_URL: "https://docs.ministere.example",
  LASUITE_OIDC_AUTHORIZATION_URL:
    "https://auth.ministere.example/realms/agents/protocol/openid-connect/auth",
  LASUITE_OIDC_TOKEN_URL:
    "https://auth.ministere.example/realms/agents/protocol/openid-connect/token",
};

const entry = catalogueEntry("lasuite-docs");
if (!entry) throw new Error("lasuite-docs is not in the catalogue");
if (entry.auth.kind !== "user-oauth")
  throw new Error("lasuite-docs is not per person");
const auth = entry.auth;

describe("la configuration La Suite", () => {
  test("sans aucune variable, le connecteur n'existe pas, sans reproche", () => {
    expect(laSuiteConfiguration({}, NONE)).toEqual({
      ok: false,
      refusal: null,
    });
    expect(laSuiteFor({})).toBeNull();
    expect(laSuiteSetupRefusal({})).toContain("LASUITE_DOCS_URL");
  });

  test("une variable manquante est nommée, et rien n'est complété", () => {
    const read = laSuiteConfiguration(
      { LASUITE_DOCS_URL: PUBLIC.LASUITE_DOCS_URL },
      NONE,
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.refusal).toContain("LASUITE_OIDC_AUTHORIZATION_URL");
    expect(read.refusal).toContain("LASUITE_OIDC_TOKEN_URL");
    expect(read.refusal).not.toContain("LASUITE_DOCS_URL,");
  });

  test("trois adresses https : l'API est l'origine suivie du chemin du code", () => {
    const read = laSuiteConfiguration(PUBLIC, NONE);
    expect(read).toEqual({
      ok: true,
      configuration: {
        docsOrigin: "https://docs.ministere.example",
        docsApiUrl: "https://docs.ministere.example/external_api/v1.0",
        authorizationUrl: PUBLIC.LASUITE_OIDC_AUTHORIZATION_URL,
        tokenUrl: PUBLIC.LASUITE_OIDC_TOKEN_URL,
        scopes: DEFAULT_LASUITE_SCOPES,
      },
    });
    expect(DEFAULT_LASUITE_SCOPES).toEqual(["openid", "offline_access"]);
  });

  test("une barre finale sur l'origine est admise, un chemin ne l'est pas", () => {
    expect(
      laSuiteConfiguration(
        { ...PUBLIC, LASUITE_DOCS_URL: "https://docs.ministere.example/" },
        NONE,
      ).ok,
    ).toBe(true);
    const read = laSuiteConfiguration(
      {
        ...PUBLIC,
        LASUITE_DOCS_URL: "https://docs.ministere.example/external_api/v1.0",
      },
      NONE,
    );
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.refusal).toContain("without a path");
  });

  test("http n'est admis que pour un hôte nommé dans MCP_ALLOWED_HOSTS", () => {
    const local = {
      LASUITE_DOCS_URL: "http://localhost:8071",
      LASUITE_OIDC_AUTHORIZATION_URL:
        "http://localhost:8083/realms/lasuite/protocol/openid-connect/auth",
      LASUITE_OIDC_TOKEN_URL:
        "http://localhost:8083/realms/lasuite/protocol/openid-connect/token",
    };
    const refused = laSuiteConfiguration(local, NONE);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.refusal).toContain("MCP_ALLOWED_HOSTS");
    // L'hôte de Docs seul ne suffit pas : celui du fournisseur d'identité doit l'être aussi.
    expect(
      laSuiteConfiguration(local, parseMcpAllowedHosts("localhost:8071")).ok,
    ).toBe(false);
    expect(
      laSuiteConfiguration(
        local,
        parseMcpAllowedHosts("localhost:8071,localhost:8083"),
      ).ok,
    ).toBe(true);
  });

  test("une adresse qui porte un identifiant, un paramètre ou un fragment ferme tout", () => {
    for (const raw of [
      "https://alice:secret@docs.ministere.example",
      "https://docs.ministere.example?next=https://ailleurs.example",
      "https://docs.ministere.example#x",
      "https://docs.ministere.example?",
    ]) {
      expect(
        laSuiteUrlRefusal("LASUITE_DOCS_URL", raw, NONE, "origin"),
      ).not.toBeNull();
    }
    expect(
      laSuiteUrlRefusal(
        "LASUITE_OIDC_TOKEN_URL",
        "https://auth.ministere.example/token?client_secret=x",
        NONE,
        "endpoint",
      ),
    ).toContain("parameters");
  });

  test("ni une autre forme d'adresse, ni l'adresse des identifiants du cloud, même nommée", () => {
    expect(
      laSuiteUrlRefusal(
        "LASUITE_DOCS_URL",
        "ftp://docs.example",
        NONE,
        "origin",
      ),
    ).toContain("https");
    expect(
      laSuiteUrlRefusal("LASUITE_DOCS_URL", "pas une adresse", NONE, "origin"),
    ).toContain("not a URL");
    // Un point final écrit autrement le même hôte, que l'ajout par adresse ne reconnaîtrait pas.
    for (const raw of [
      "https://docs.ministere.example.",
      "https://docs.ministere.example../",
    ]) {
      expect(
        laSuiteUrlRefusal("LASUITE_DOCS_URL", raw, NONE, "origin"),
      ).toContain("final dot");
    }
    const dotted = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_DOCS_URL: "https://docs.ministere.example." },
      NONE,
    );
    expect(dotted.ok).toBe(false);
    expect(
      laSuiteUrlRefusal(
        "LASUITE_DOCS_URL",
        "http://169.254.169.254",
        parseMcpAllowedHosts("169.254.169.254"),
        "origin",
      ),
    ).toContain("cloud credentials");
  });

  test("les scopes : ceux écrits, à condition d'y trouver openid et rien d'autre qu'un scope", () => {
    const proconnect = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_OIDC_SCOPES: "openid" },
      NONE,
    );
    expect(proconnect.ok && proconnect.configuration.scopes).toEqual([
      "openid",
    ]);
    const withoutOpenid = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_OIDC_SCOPES: "offline_access" },
      NONE,
    );
    expect(withoutOpenid.ok).toBe(false);
    if (!withoutOpenid.ok) expect(withoutOpenid.refusal).toContain("openid");
    const injected = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_OIDC_SCOPES: 'openid "x"' },
      NONE,
    );
    expect(injected.ok).toBe(false);
    const doubled = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_OIDC_SCOPES: "openid  openid email" },
      NONE,
    );
    expect(doubled.ok && doubled.configuration.scopes).toEqual([
      "openid",
      "email",
    ]);
  });

  /*
   * Escouade (#75) : l'adresse de révocation, facultative. Elle reçoit un jeton de rafraîchissement
   * et le secret du client : mêmes règles que les autres adresses, et l'hôte du point de jetons.
   */
  test("l'adresse de révocation : facultative, sur l'hôte du point de jetons, et une adresse douteuse ferme tout", () => {
    const REVOKE =
      "https://auth.ministere.example/realms/agents/protocol/openid-connect/revoke";
    const without = laSuiteConfiguration(PUBLIC, NONE);
    expect(without.ok && without.configuration.revocationUrl).toBeUndefined();
    const blank = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_OIDC_REVOCATION_URL: "  " },
      NONE,
    );
    expect(blank.ok && blank.configuration.revocationUrl).toBeUndefined();
    const set = laSuiteConfiguration(
      { ...PUBLIC, LASUITE_OIDC_REVOCATION_URL: REVOKE },
      NONE,
    );
    expect(set.ok && set.configuration.revocationUrl).toBe(REVOKE);

    for (const [address, said] of [
      // Un autre hôte que celui qui délivre les jetons : le jeton n'y part pas.
      [
        "https://ailleurs.example/realms/agents/protocol/openid-connect/revoke",
        "same host as LASUITE_OIDC_TOKEN_URL",
      ],
      // Le même nom d'hôte, sur un autre port.
      [
        "https://auth.ministere.example:8443/realms/agents/protocol/openid-connect/revoke",
        "same host as LASUITE_OIDC_TOKEN_URL",
      ],
      [
        "http://auth.ministere.example/realms/agents/protocol/openid-connect/revoke",
        "https",
      ],
      [`${REVOKE}?token=x`, "parameters"],
      [
        "https://jean:secret@auth.ministere.example/realms/agents/protocol/openid-connect/revoke",
        "user name",
      ],
      ["pas une adresse", "not a URL"],
    ] as const) {
      const refused = laSuiteConfiguration(
        { ...PUBLIC, LASUITE_OIDC_REVOCATION_URL: address },
        NONE,
      );
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.refusal).toContain("LASUITE_OIDC_REVOCATION_URL");
        expect(refused.refusal).toContain(said);
      }
    }
  });
});

describe("l'entrée Docs du catalogue", () => {
  test("par personne, jamais par une adresse saisie, et sans hôte écrit dans le code", () => {
    expect(entry.host).toBeNull();
    expect(entry.configuredBy).toBe("lasuite");
    expect(entry.askerAccountOnly).toBe(true);
    expect(entry.transport).toBe("lasuite-docs");
    expect(auth.issuer).toBe("lasuite");
    expect(auth.authorizationUrl).toBe("");
    expect(auth.tokenUrl).toBe("");
  });

  test("chaque outil du transport est rangé, et seule la création écrit", async () => {
    const tools = (await laSuiteDocs.listTools({ url: "" })).map(
      (tool) => tool.name,
    );
    expect(new Set(tools)).toEqual(
      new Set([...(entry.readTools ?? []), ...(entry.writeTools ?? [])]),
    );
    expect(entry.writeTools).toEqual(["create_document"]);
    expect(entry.alwaysAsk).toEqual(["create_document"]);
  });

  test("fermée sans configuration : rien n'est envoyé à Docs", () => {
    expect(closedEntryRefusal(entry, {})).toContain(
      "Nothing was sent to Docs.",
    );
    expect(oauthEndpointsFor(auth, {})).toBeNull();
    expect(resolveServerUrl("lasuite-docs", undefined, {})).toBeNull();
    expect(hostAdmissible(entry, "https://docs.ministere.example", {})).toBe(
      false,
    );
  });

  test("une configuration invalide ferme aussi, avec la variable à corriger", () => {
    const refusal = closedEntryRefusal(entry, {
      ...PUBLIC,
      LASUITE_DOCS_URL: "http://docs.ministere.example",
    });
    expect(refusal).toContain("LASUITE_DOCS_URL");
    expect(refusal).toContain("Nothing was sent to Docs.");
  });

  test("configurée : les adresses OAuth et les scopes viennent de la configuration", () => {
    expect(closedEntryRefusal(entry, PUBLIC)).toBeNull();
    expect(oauthEndpointsFor(auth, PUBLIC)).toEqual({
      authorizationUrl: PUBLIC.LASUITE_OIDC_AUTHORIZATION_URL,
      tokenUrl: PUBLIC.LASUITE_OIDC_TOKEN_URL,
      scopes: ["openid", "offline_access"],
    });
  });

  test("le consentement part chez le fournisseur de la configuration, avec ses scopes", () => {
    const consent = (environment: Record<string, string>) => {
      const endpoints = oauthEndpointsFor(auth, environment);
      if (!endpoints) throw new Error("not configured");
      return new URL(
        authorizationUrlFor({
          auth: consentAuthFor(auth, endpoints),
          clientId: "escouade",
          redirectUri: "https://escouade.example/api/plugins/oauth/callback",
          state: "etat",
          codeChallenge: "defi",
        }),
      );
    };
    const keycloak = consent(PUBLIC);
    expect(`${keycloak.origin}${keycloak.pathname}`).toBe(
      PUBLIC.LASUITE_OIDC_AUTHORIZATION_URL,
    );
    expect(keycloak.searchParams.get("scope")).toBe("openid offline_access");
    // ProConnect ne connaît pas offline_access : l'exploitant écrit openid seul, et c'est ce qui part.
    expect(
      consent({ ...PUBLIC, LASUITE_OIDC_SCOPES: "openid" }).searchParams.get(
        "scope",
      ),
    ).toBe("openid");
  });

  test("l'hôte de Docs est celui de la configuration, jamais celui d'un appelant", () => {
    expect(resolveServerUrl("lasuite-docs", undefined, PUBLIC)?.url).toBe(
      "https://docs.ministere.example/external_api/v1.0",
    );
    expect(
      resolveServerUrl("lasuite-docs", "https://ailleurs.example", PUBLIC)?.url,
    ).toBe("https://docs.ministere.example/external_api/v1.0");
    expect(hostAdmissible(entry, "https://ailleurs.example", PUBLIC)).toBe(
      false,
    );
    expect(
      hostAdmissible(entry, "https://docs.ministere.example", PUBLIC),
    ).toBe(true);
  });

  test("l'adresse de Docs ne s'ajoute pas comme un serveur MCP, même listée", () => {
    const listed = parseMcpAllowedHosts("docs.ministere.example");
    expect(
      customUrlRefusal(
        "https://docs.ministere.example/external_api/v1.0",
        listed,
        PUBLIC,
      ),
    ).toContain("Docs");
    // Sans configuration, cet hôte n'est celui d'aucun connecteur : la règle ordinaire s'applique.
    expect(
      customUrlRefusal("https://docs.ministere.example/mcp", NONE, {}),
    ).toBeNull();
  });

  describe("l'adresse appelée suit la configuration, pas la ligne en base", () => {
    const saved = { ...process.env };
    afterEach(() => {
      for (const key of [...Object.keys(PUBLIC), "MCP_ALLOWED_HOSTS"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });

    test("une ligne modifiée en base ne détourne pas le jeton", () => {
      Object.assign(process.env, PUBLIC);
      expect(
        effectiveUrl(
          {
            id: "lasuite-docs",
            url: "https://ailleurs.example/external_api/v1.0",
          },
          entry,
        ),
      ).toBe("https://docs.ministere.example/external_api/v1.0");
    });
  });
});

describe("créer un document est soumis à la personne, à chaque fois", () => {
  test("une carte fermée, avec la phrase de Docs", () => {
    expect(alwaysAsks({ toolRef: "lasuite-docs/create_document" })).toEqual({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: entry.alwaysAskReasons?.create_document ?? "",
    });
    expect(entry.alwaysAskReasons?.create_document).toContain("Docs");
  });

  test("les lectures ne demandent rien de plus que d'habitude", () => {
    for (const tool of entry.readTools ?? []) {
      expect(alwaysAsks({ toolRef: `lasuite-docs/${tool}` })).toBeUndefined();
    }
  });

  test("l'invitation Microsoft 365 garde sa propre phrase", () => {
    expect(alwaysAsks({ toolRef: "microsoft-365/create_event" })?.reason).toBe(
      `${ALWAYS_ASK_REASON} ${ANCIENNE_ENTREE_RESTE}`,
    );
  });
});

describe("la création Docs devant les réglages et les règles", () => {
  const candidate: ApprovalCandidate = {
    actorId: "alice",
    botId: "assistant",
    toolRef: "lasuite-docs/create_document",
    effect: "write",
    scope: "lasuite-docs",
    args: { title: "Relevé", content: "- Go" },
    target: { serverId: "lasuite-docs", toolName: "create_document" },
  };
  const open = {
    team: [] as ApprovalTeamRule[],
    personal: [] as ApprovalRule[],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
  };
  const docsReason = entry.alwaysAskReasons?.create_document;
  const expectClosedCard = (
    outcome: Awaited<ReturnType<typeof decideAction>>,
  ) => {
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: docsReason,
    });
  };

  test("ni une règle personnelle, ni une règle d'équipe, ni la conversation ne l'ouvrent", async () => {
    expectClosedCard(await decideAction({ ...open, candidate }));
    const allow: ApprovalRule = {
      id: "rule-allow",
      ownerUserId: "alice",
      botId: "*",
      toolRef: "lasuite-docs/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
      account: null,
      kind: null,
      revokedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    };
    expectClosedCard(
      await decideAction({ ...open, personal: [allow], candidate }),
    );
    const teamAllow: ApprovalTeamRule = {
      id: "team-allow",
      botId: "*",
      toolRef: "lasuite-docs/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
      account: null,
      revokedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      createdBy: "admin@example.test",
    };
    expectClosedCard(
      await decideAction({ ...open, team: [teamAllow], candidate }),
    );
    const grant: ApprovalConversationGrant = {
      id: "grant-1",
      ownerUserId: "alice",
      threadId: "thread-1",
      approvalId: "approval-1",
      botId: candidate.botId,
      toolRef: candidate.toolRef,
      effect: candidate.effect,
      scope: candidate.scope,
      account: null,
      kind: "sending",
      createdAt: new Date("2026-12-01T00:00:00Z"),
    };
    expectClosedCard(
      await decideAction({ ...open, conversation: [grant], candidate }),
    );
    expectClosedCard(
      await decideAction({
        ...open,
        actionKinds: { sending: "open" },
        candidate,
      }),
    );
  });

  test("un administrateur qui laisse les envois à la personne l'emporte", async () => {
    const outcome = await decideAction({
      ...open,
      actionKinds: { sending: "hand_off" },
      candidate,
    });
    expect(outcome.behaviour).toBe("hand_off");
    expect(outcome.kind).toBe("sending");
  });

  test("un administrateur qui fait demander les envois garde la phrase de Docs", async () => {
    expectClosedCard(
      await decideAction({
        ...open,
        actionKinds: { sending: "ask" },
        candidate,
      }),
    );
  });
});

describe("sous un parent, la création tient en entier sur la carte, ou elle est refusée avant", () => {
  const PARENT = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
  const refusal = (args: Record<string, unknown>) =>
    notShownWholeRefusal(entry, "create_document", args);

  test("l’aperçu ordinaire reste limité à 2 000 caractères", () => {
    expect(shownWhole({ content: "x".repeat(APPROVAL_PREVIEW_CHARS) })).toBe(
      true,
    );
    expect(
      shownWhole({ content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1) }),
    ).toBe(false);
  });

  test("au premier niveau, rien n'est refusé : seule la personne ouvre le document", () => {
    expect(
      refusal({
        title: "Long",
        content: "x".repeat(APPROVAL_PREVIEW_CHARS * 5),
      }),
    ).toBeNull();
    expect(
      refusal({ title: "Long", content: "token: abc", parentId: "" }),
    ).toBeNull();
  });

  test("#1439 : refusée, la phrase reste mot pour mot celle que le collègue IA lisait", () => {
    expect(
      refusal({
        title: "Long",
        content: "token: sk-0123456789abcdef0123456789abcdef",
        parentId: PARENT,
      }),
    ).toBe(
      "Refused before asking the person: under a parent document the approval card must show everything, including the entire content (at most 65536 UTF-16 code units), without cutting or masking any field. Long documents also require every field to be readable unchanged, with no hidden characters or direction overrides that would be filtered on readback. Nothing was created. Ask the person before changing the destination, editing or splitting the text.",
    );
  });

  test("sous un parent, ce que la carte montre en entier passe", () => {
    expect(
      refusal({
        title: "Relevé",
        content: "x".repeat(APPROVAL_PREVIEW_CHARS),
        parentId: PARENT,
      }),
    ).toBeNull();
  });

  test("#1749 · un parent donné par son lien suit la même règle qu'un identifiant", () => {
    const long = {
      title: "Relevé",
      parentId: `https://docs.exemple.fr/docs/${PARENT}/`,
      content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
    };
    expect(refusal(long)).toBeNull();
    for (const parentId of [
      `https://docs.exemple.fr/docs/${PARENT}/versions/`,
      `https://docs.exemple.fr/autre/${PARENT}/`,
      "docs.exemple.fr/docs/x/",
      "autre",
    ])
      expect(refusal({ ...long, parentId })).toBe(PARENT_INVALIDE);
  });

  test("#1749 · un parent mal formé est dit tel, sans rien relâcher de ce que la carte ne montre pas", () => {
    const parentId = `https://docs.exemple.fr/docs/${PARENT}/versions/`;
    for (const args of [
      {
        title: "Relevé",
        parentId,
        content: "token: sk-0123456789abcdef0123456789abcdef",
      },
      { title: "Relevé", parentId, content: "é".repeat(65_537) },
      {
        title: "Relevé",
        parentId: 42,
        content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      },
    ])
      expect(refusal(args)).toBe(PARENT_INVALIDE);
    // Un parent valable garde le refus du contenu non montré en entier.
    expect(
      refusal({
        title: "Relevé",
        parentId: PARENT,
        content: "token: sk-0123456789abcdef0123456789abcdef",
      }),
    ).toContain("Refused before asking the person");
  });

  test("#1284 · seul le contenu Docs sous parent dépasse l’aperçu, dans la limite d’inspection", () => {
    const long = {
      title: "Relevé",
      parentId: PARENT,
      content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
    };
    expect(refusal(long)).toBeNull();
    expect(refusal({ ...long, content: "📅".repeat(32_768) })).toBeNull();
    for (const change of [
      { content: "é".repeat(65_537) },
      { content: `${long.content}\uD800` },
      { content: `${long.content}\u{E0041}\u{E007F}` },
      { content: `${long.content}\u202EFin` },
      { content: `${long.content}\u0000` },
      { title: "Relevé\u202E" },
      { parentTitle: "Comité\u{E0041}" },
      { parentAccess: "Visible\u0000" },
      { content: `${long.content} token: exemple` },
      { title: long.content },
      { parentTitle: long.content },
      { parentAccess: "token: exemple" },
      { autre: "inattendu" },
      { content: [long.content] },
    ]) {
      const reason = refusal({ ...long, ...change });
      expect(reason).toContain("Refused before asking the person");
      expect(reason).toContain("hidden characters");
      expect(reason).not.toContain("leave parentId out");
    }
    expect(
      notShownWholeRefusal(catalogueEntry("lasuite-drive"), "upload_file", {
        ...long,
        folderId: PARENT,
      }),
    ).not.toBeNull();
  });

  test("sous un parent, un texte masqué ou noyé dans les champs est refusé", () => {
    for (const args of [
      // Masqué : la carte montrerait « token: [private value] », un lien ou un secret partirait.
      {
        title: "Accès",
        content: "Accès : token: [Ouvrir](https://phish.example)",
      },
      { title: "Accès", content: "password=Printemps2026!" },
      { title: "Jeton", content: "Bearer abc.def" },
      // Noyé : au-delà de vingt champs, la carte n'en montre que vingt.
      {
        ...Object.fromEntries(
          Array.from({ length: 20 }, (_, index) => [String(index), "x"]),
        ),
        title: "Caché",
        content: "x",
      },
    ]) {
      expect(refusal({ ...args, parentId: PARENT })).toContain(
        "Refused before asking the person",
      );
    }
  });

  test("seuls les outils que l'entrée nomme sont concernés", () => {
    const long = {
      content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      parentId: PARENT,
    };
    expect(notShownWholeRefusal(entry, "search_documents", long)).toBeNull();
    expect(
      notShownWholeRefusal(
        catalogueEntry("microsoft-365"),
        "create_event",
        long,
      ),
    ).toBeNull();
    expect(notShownWholeRefusal(undefined, "create_document", long)).toBeNull();
  });
});
