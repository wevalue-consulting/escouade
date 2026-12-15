// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { MCPContent } from "@copilotkit/aimock/mcp";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  accountChecked,
  firstVisitUrlFor,
  grantRevocationUrl,
  otherAccountCodeFor,
  otherAccountUrlFor,
  refusalOf,
  refusedGrantIsRevoked,
  replacedGrantFate,
  replacedGrantKeptOnPurpose,
  revokeRefusedGrantAtVendor,
  sessionSiblingsOf,
  tokenSessionOf,
} from "../src/plugins/account-check";
import { CATALOGUE, catalogueEntry } from "../src/plugins/catalogue";
import { accountOfTool } from "../src/plugins/mcp";
import {
  bindingCookieName,
  connectedAccountsUrlFor,
  sealConnectState,
} from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";
import { notionPerson, notionSelfServer } from "./support/notion-self";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

/**
 * #74 : au retour d'un consentement, le compte que le fournisseur a rendu doit être celui de la
 * personne d'Escouade qui a commencé le parcours. Sinon rien n'est rangé, le registre le dit, et la
 * personne est renvoyée vers une phrase qui dit quoi faire.
 *
 * Par la vraie route de retour, pour chaque connecteur vérifié : Docs, Fichiers (#76), Google Drive
 * et Notion. Le magasin est simulé ; le fournisseur aussi, par `fetch` : son point de jetons, et la
 * lecture du compte (`users/me/` pour Docs et Fichiers, `about` pour Drive). Pour Notion, l'appel de
 * `notion-get-self` passe par le vrai client MCP, jusqu'à un serveur MCP de test (`MCPMock`) vers
 * lequel le faux `fetch` renvoie les requêtes faites à `mcp.notion.com/mcp`.
 */

const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const APP = "https://app.example";
const FAILED = `${APP}/connections?connected=failed`;
const ACCESS_TOKEN = "at-de-ce-consentement";

const DOCS_ACCOUNT = "https://docs.example.test/external_api/v1.0/users/me/";
const FICHIERS_ACCOUNT =
  "https://fichiers.example.test/external_api/v1.0/users/me/";
const DRIVE_ACCOUNT =
  "https://www.googleapis.com/drive/v3/about?fields=user%28emailAddress%29";
const NOTION_MCP = "https://mcp.notion.com/mcp";

const ENVIRONMENT: Record<string, string> = {
  LASUITE_DOCS_URL: "https://docs.example.test",
  // #76 : Fichiers, derrière le même fournisseur d'identité.
  LASUITE_DRIVE_URL: "https://fichiers.example.test",
  LASUITE_OIDC_AUTHORIZATION_URL: "https://idp.example.test/realms/x/auth",
  LASUITE_OIDC_TOKEN_URL: "https://idp.example.test/realms/x/token",
  MICROSOFT_365_TENANT_ID: "contoso.onmicrosoft.com",
};
const environmentBefore: Record<string, string | undefined> = {};

/** Le serveur MCP de Notion, pour le test : `notion-get-self` rend ce que le test en cours a posé. */
const notion = notionSelfServer();

beforeAll(async () => {
  for (const [key, value] of Object.entries(ENVIRONMENT)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }
  await notion.start();
});

afterAll(async () => {
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await notion.stop();
});

type Recorded = { serverId: string; userId: string; refreshToken: string };
type Refused = { serverId: string; userId: string; reason: string };
type Asked = { url: string; authorization: string; redirect?: string };
/** #313 : ce que le retour a demandé de révoquer, après sa réponse. */
type Revocation = {
  serverId: string;
  userId: string;
  refreshToken: string;
  client: { clientId: string; clientSecret: string };
};
/** #341 : un jeton refusé laissé valable sans révocation, et pourquoi. */
type LeftLive = { serverId: string; userId: string; why: string };
/** #341 : un consentement dont le rangement n'est pas confirmé, inscrit au registre. */
type Unrecorded = { serverId: string; userId: string };
const CLIENT = { clientId: "escouade", clientSecret: "s" };

/** #313 : le code de refus de chaque connecteur vérifié, qui nomme où vit le compte. */
const OTHER_ACCOUNT_CODES: Record<string, string> = {
  "lasuite-docs": "other-account-identity-provider",
  "lasuite-drive": "other-account-identity-provider",
  "google-drive": "other-account-google",
  notion: "other-account-notion",
};
const otherAccountFor = (serverId: string) =>
  `${APP}/connections?connected=${OTHER_ACCOUNT_CODES[serverId]}`;

function signedIn(): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: "bruno",
      email: "bruno@ministere.example",
      role: "user",
    } as never);
    await next();
  };
}

/** #313 : comment le magasin simulé répond à la révocation, et à l'inscription du refus. */
type StoreBehaviour = {
  /** L'adresse de la personne d'Escouade dans `users`. */
  personEmail?: string | null;
  /** Ce que rend la révocation. Par défaut, une révocation qui aboutit tout de suite. */
  revoke?: () => Promise<unknown>;
  /** Le registre refuse d'inscrire le refus. */
  refusalNotRecorded?: boolean;
  /** #341 : la lecture de l'adresse de la personne lève (la base ne répond pas). */
  personEmailThrows?: boolean;
  /** #341 : le rangement du jeton lève (le coffre, ou l'inscription de la connexion). */
  connectionNotRecorded?: boolean;
  /** #341 : le registre refuse d'inscrire ce qui reste valable chez le fournisseur. */
  leftLiveNotRecorded?: boolean;
  /** #354 : ce que le rangement rend de l'ancien jeton (une reconnexion), null par défaut. */
  replacedGrant?: unknown;
  /** #354 : ce que fait le règlement de l'ancien jeton. Par défaut, il aboutit tout de suite. */
  settleReplaced?: () => Promise<unknown>;
};
/** #354 : ce que le retour a demandé de régler de l'ancien jeton, après sa réponse. */
type Replaced = {
  serverId: string;
  userId: string;
  replacedGrant: unknown;
  client: { clientId: string; clientSecret: string };
};

function app(
  input: {
    recorded: Recorded[];
    refused: Refused[];
    revoked: Revocation[];
    leftLive: LeftLive[];
    unrecorded: Unrecorded[];
    replaced: Replaced[];
  } & StoreBehaviour,
) {
  const store = {
    brokerProvider: "composio" as const,
    serverAddress: async () => undefined,
    oauthClientFor: async () => CLIENT,
    recordConnection: async (connection: Recorded) => {
      if (input.connectionNotRecorded) {
        throw new Error("duplicate key value violates unique constraint");
      }
      input.recorded.push(connection);
      return { replacedGrant: input.replacedGrant ?? null };
    },
    settleReplacedGrant: (row: Replaced) => {
      input.replaced.push(row);
      return input.settleReplaced?.() ?? Promise.resolve();
    },
    discoverToolsOnConnect: async () => null,
    connectingPersonEmail: async () => {
      if (input.personEmailThrows) throw new Error("base indisponible");
      return input.personEmail === undefined
        ? "Bruno@Ministere.example "
        : input.personEmail;
    },
    recordAccountRefused: async (refusal: Refused) => {
      if (input.refusalNotRecorded) throw new Error("registre indisponible");
      input.refused.push(refusal);
    },
    revokeRefusedGrant: (revocation: Revocation) => {
      input.revoked.push(revocation);
      return input.revoke?.() ?? Promise.resolve({ revoked: true });
    },
    recordRefusedGrantLeftLive: async (row: LeftLive) => {
      if (input.leftLiveNotRecorded) throw new Error("registre indisponible");
      input.leftLive.push(row);
    },
    recordUnrecordedGrant: async (row: Unrecorded) => {
      if (input.leftLiveNotRecorded) throw new Error("registre indisponible");
      input.unrecorded.push(row);
    },
  };
  const routes = createPluginRoutes(
    store as never,
    signedIn(),
    async () => true,
    {
      publicUrl: "https://escouade.example",
      appUrl: APP,
      encryptionKey: KEY,
      personHasAccess: async () => true,
    },
  );
  return new Hono().route("/api/plugins", routes);
}

type Vendor = {
  /** Ce que le point de jetons rend en plus du jeton de rafraîchissement. */
  accessToken?: string | null;
  /** L'adresse que le fournisseur donne pour ce jeton ; null : il ne répond pas (500). */
  account: string | null;
  /** Ce que `about` de Drive rend à la place de la réponse ordinaire. */
  driveAbout?: () => Response;
  /** #1415 : ce que `users/me/` de Docs et de Fichiers rend à la place de la réponse ordinaire. */
  laSuiteMe?: () => Response;
  /** Ce que `notion-get-self` rend à la place d'un compte de personne. */
  notionSelf?: () => MCPContent[] | string;
};

/** Le fournisseur : son point de jetons et sa lecture du compte. Rend ce qui a été demandé. */
async function withVendor<T>(
  vendor: Vendor,
  run: () => Promise<T>,
): Promise<{ result: T; asked: Asked[] }> {
  const asked: Asked[] = [];
  const realFetch = globalThis.fetch;
  const account = vendor.account;
  notion.answer(
    vendor.notionSelf ?? (() => notionPerson(account ?? "personne@nulle.part")),
  );
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    asked.push({
      url,
      authorization: headers.get("authorization") ?? "",
      ...(init?.redirect ? { redirect: init.redirect } : {}),
    });
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.endsWith("/token")) {
      return json(200, {
        refresh_token: "rt-du-compte-rendu",
        scope: "openid",
        ...(vendor.accessToken === null
          ? {}
          : { access_token: vendor.accessToken ?? ACCESS_TOKEN }),
      });
    }
    if (account === null) return json(500, { error: "unavailable" });
    if (url.startsWith(DOCS_ACCOUNT) || url.startsWith(FICHIERS_ACCOUNT)) {
      return (
        vendor.laSuiteMe?.() ??
        json(200, { id: "u-1", email: account, full_name: "X" })
      );
    }
    if (url.startsWith("https://www.googleapis.com/drive/v3/about")) {
      return (
        vendor.driveAbout?.() ??
        json(200, {
          user: { displayName: "X", emailAddress: account, me: true },
        })
      );
    }
    // Le vrai client MCP parle au serveur de test, comme il parlerait à celui de Notion.
    if (url === NOTION_MCP) return realFetch(notion.url, init);
    return json(404, {});
  }) as unknown as typeof fetch;
  try {
    return { result: await run(), asked };
  } finally {
    globalThis.fetch = realFetch;
  }
}

/**
 * Bruno revient d'un consentement chez ce fournisseur : ce que le retour a rangé, refusé, demandé, ce
 * qu'il a demandé de révoquer (#313), et ce qu'il a inscrit comme laissé valable (#341). La
 * révocation et ces inscriptions partent sans être attendues, en parallèle de la redirection : une
 * microtâche plus loin, ce que `settled` laisse passer avant de rendre les listes.
 */
async function comeBack(
  serverId: string,
  vendor: Vendor,
  behaviour: StoreBehaviour = {},
): Promise<{
  location: string | null;
  asked: Asked[];
  recorded: Recorded[];
  refused: Refused[];
  revoked: Revocation[];
  leftLive: LeftLive[];
  unrecorded: Unrecorded[];
  replaced: Replaced[];
}> {
  const recorded: Recorded[] = [];
  const refused: Refused[] = [];
  const revoked: Revocation[] = [];
  const leftLive: LeftLive[] = [];
  const unrecorded: Unrecorded[] = [];
  const replaced: Replaced[] = [];
  const state = await sealConnectState(
    { userId: "bruno", serverId, verifier: "v".repeat(43), binding: "b-1" },
    KEY,
  );
  const route = app({
    recorded,
    refused,
    revoked,
    leftLive,
    unrecorded,
    replaced,
    ...behaviour,
  });
  // Le retour écrit au journal ce qui a échoué ; le test le tait.
  const realError = console.error;
  console.error = () => {};
  try {
    const { result, asked } = await withVendor(vendor, async () =>
      route.request(
        `https://escouade.example/api/plugins/oauth/callback?code=c-1&state=${encodeURIComponent(state)}`,
        { headers: { cookie: `${bindingCookieName(serverId)}=b-1` } },
      ),
    );
    await settled();
    return {
      location: result.headers.get("location"),
      asked,
      recorded,
      refused,
      revoked,
      leftLive,
      unrecorded,
      replaced,
    };
  } finally {
    console.error = realError;
  }
}

/** Laisse passer les microtâches en attente : la révocation lancée sans être attendue démarre. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const CONNECTORS = [
  { serverId: "lasuite-docs", accountRead: DOCS_ACCOUNT },
  // #76 : Fichiers lit le compte de même, par l'action `get_me` ouverte par défaut.
  { serverId: "lasuite-drive", accountRead: FICHIERS_ACCOUNT },
  { serverId: "google-drive", accountRead: DRIVE_ACCOUNT },
  { serverId: "notion", accountRead: NOTION_MCP },
] as const;

for (const { serverId, accountRead } of CONNECTORS) {
  describe(`${serverId} : le compte rendu est comparé à la personne d'Escouade`, () => {
    test("son propre compte est rangé, après une lecture du compte avec le jeton d'accès", async () => {
      const { location, asked, recorded, refused, revoked } = await comeBack(
        serverId,
        // Casse et espaces ne comptent pas.
        { account: "bruno@ministere.example" },
      );
      expect(location).toBe(`${APP}/connections/${serverId}`);
      expect(recorded).toEqual([
        expect.objectContaining({
          serverId,
          userId: "bruno",
          refreshToken: "rt-du-compte-rendu",
        }),
      ]);
      expect(refused).toEqual([]);
      // #313 : un consentement rangé n'est pas révoqué.
      expect(revoked).toEqual([]);
      // La lecture du compte est faite, et seulement avec le jeton d'accès de ce consentement.
      const read = asked.filter((request) => request.url === accountRead);
      expect(read.length).toBeGreaterThan(0);
      for (const request of read) {
        expect(request.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
      }
      // Le jeton d'accès sert à cette lecture et n'est rangé nulle part.
      expect(JSON.stringify(recorded)).not.toContain(ACCESS_TOKEN);
    });

    test("le compte d'une autre personne est refusé : rien n'est rangé, le registre le dit", async () => {
      const { location, recorded, refused } = await comeBack(serverId, {
        account: "alice@ministere.example",
      });
      // #313 : le code nomme le fournisseur chez qui vit le compte.
      expect(location).toBe(otherAccountFor(serverId));
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "another_account" },
      ]);
      // Ni l'adresse de l'autre compte ni un jeton ne vont au registre.
      expect(JSON.stringify(refused)).not.toContain("alice");
      expect(JSON.stringify(refused)).not.toContain("rt-");
      expect(JSON.stringify(refused)).not.toContain(ACCESS_TOKEN);
    });

    test("#313 : le jeton refusé est révoqué, celui de rafraîchissement, avec le client du connecteur", async () => {
      const { revoked, leftLive } = await comeBack(serverId, {
        account: "alice@ministere.example",
      });
      expect(revoked).toEqual([
        {
          serverId,
          userId: "bruno",
          refreshToken: "rt-du-compte-rendu",
          client: CLIENT,
        },
      ]);
      // Révoqué : rien n'est inscrit comme laissé valable sans révocation.
      expect(leftLive).toEqual([]);
      // Le jeton d'accès a servi à la lecture du compte ; il ne va nulle part ailleurs.
      expect(JSON.stringify(revoked)).not.toContain(ACCESS_TOKEN);
    });

    test("un fournisseur qui ne répond pas fait refuser la connexion", async () => {
      const { location, recorded, refused } = await comeBack(serverId, {
        account: null,
      });
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "account_unknown" },
      ]);
    });

    test("#341 : un compte inconnu ne déclenche aucune révocation, et le registre dit le jeton laissé valable", async () => {
      // Le fournisseur ne dit pas le compte un instant : ce peut être celui de Bruno, qui reconnecte.
      // Révoquer ferait tomber sa connexion déjà rangée (chez Google, tout l'accès de son compte).
      const { revoked, leftLive } = await comeBack(serverId, { account: null });
      expect(revoked).toEqual([]);
      expect(leftLive).toEqual([
        { serverId, userId: "bruno", why: "account_unknown" },
      ]);
      // Ni le jeton ni rien du fournisseur.
      expect(JSON.stringify(leftLive)).not.toContain("rt-");
    });

    test("sans jeton d'accès, rien n'est lu ni rangé, ni révoqué", async () => {
      const { location, asked, recorded, refused, revoked, leftLive } =
        await comeBack(serverId, {
          accessToken: null,
          account: "bruno@ministere.example",
        });
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "account_unknown" },
      ]);
      expect(asked.some((request) => request.url === accountRead)).toBe(false);
      // #341 : le compte n'est pas nommé, le jeton n'est pas révoqué.
      expect(revoked).toEqual([]);
      expect(leftLive).toEqual([
        { serverId, userId: "bruno", why: "account_unknown" },
      ]);
    });

    test("une personne d'Escouade sans adresse n'est pas rangée sans comparer, ni révoquée", async () => {
      const { location, recorded, refused, revoked, leftLive } = await comeBack(
        serverId,
        { account: "bruno@ministere.example" },
        { personEmail: null },
      );
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "account_unknown" },
      ]);
      // #341 : le fournisseur a rendu le compte de Bruno ; révoquer l'aurait fait tomber.
      expect(revoked).toEqual([]);
      expect(leftLive).toEqual([
        { serverId, userId: "bruno", why: "account_unknown" },
      ]);
    });
  });
}

describe("#341 : ne révoquer que sur un autre compte", () => {
  test("la règle : un autre compte nommé est révoqué, un compte inconnu ne l'est pas", () => {
    expect(refusedGrantIsRevoked("another_account")).toBe(true);
    expect(refusedGrantIsRevoked("account_unknown")).toBe(false);
  });

  test("un registre qui n'inscrit pas le jeton laissé valable ne retient pas la redirection", async () => {
    const { location, revoked } = await comeBack(
      "google-drive",
      { account: null },
      { leftLiveNotRecorded: true },
    );
    expect(location).toBe(FAILED);
    expect(revoked).toEqual([]);
  });
});

/**
 * #341, point 2 : le même trou par un autre chemin. Un jeton racheté que le retour ne range pas doit
 * au moins être inscrit au registre, et n'être révoqué que si c'est sûr au sens du point 1, ce qui
 * n'est jamais le cas ici : le compte n'a pas été nommé comme celui d'un autre.
 */
describe("#341 : un jeton racheté et ni rangé, ni révoqué, ni inscrit", () => {
  test("l'adresse de la personne qui ne se lit pas : compte inconnu, inscrit, pas révoqué", async () => {
    const { location, asked, recorded, refused, revoked, leftLive } =
      await comeBack(
        "google-drive",
        { account: "bruno@ministere.example" },
        { personEmailThrows: true },
      );
    // Avant : l'exception remontait au `catch` du retour, et rien n'était inscrit nulle part.
    expect(location).toBe(FAILED);
    expect(recorded).toEqual([]);
    expect(refused).toEqual([
      { serverId: "google-drive", userId: "bruno", reason: "account_unknown" },
    ]);
    expect(leftLive).toEqual([
      { serverId: "google-drive", userId: "bruno", why: "account_unknown" },
    ]);
    // Le compte rendu était celui de Bruno : le révoquer ferait tomber sa connexion.
    expect(revoked).toEqual([]);
    // Rien n'a été comparé : le compte n'est pas lu chez le fournisseur.
    expect(asked.some((request) => request.url === DRIVE_ACCOUNT)).toBe(false);
  });

  for (const serverId of ["google-drive", "notion", "microsoft-365"]) {
    test(`${serverId} : un rangement qui échoue est inscrit au registre, sans révocation`, async () => {
      const { location, recorded, refused, revoked, unrecorded } =
        await comeBack(
          serverId,
          { account: "bruno@ministere.example" },
          { connectionNotRecorded: true },
        );
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([]);
      expect(unrecorded).toEqual([{ serverId, userId: "bruno" }]);
      // Son propre compte (ou un compte non vérifié, Microsoft 365) : jamais révoqué.
      expect(revoked).toEqual([]);
      expect(JSON.stringify(unrecorded)).not.toContain("rt-");
    });
  }

  test("un registre qui n'inscrit pas le rangement manqué ne change pas l'échec dit à la personne", async () => {
    const { location, unrecorded } = await comeBack(
      "notion",
      { account: "bruno@ministere.example" },
      { connectionNotRecorded: true, leftLiveNotRecorded: true },
    );
    expect(location).toBe(FAILED);
    expect(unrecorded).toEqual([]);
  });
});

/** Un retour refusé faute de compte connu : rien n'est rangé, le registre dit pourquoi. */
function expectUnknown(
  serverId: string,
  outcome: {
    location: string | null;
    recorded: Recorded[];
    refused: Refused[];
  },
) {
  expect(outcome.location).toBe(FAILED);
  expect(outcome.recorded).toEqual([]);
  expect(outcome.refused).toEqual([
    { serverId, userId: "bruno", reason: "account_unknown" },
  ]);
}

describe("Google Drive : la lecture du compte", () => {
  test("se fait avec le scope déjà accordé, sans en demander un autre", () => {
    // Un scope de plus (`openid`, `email`, `userinfo.email`) obligerait chaque personne à consentir
    // de nouveau : `about.get` se contente de `drive.readonly`.
    const entry = catalogueEntry("google-drive");
    expect(entry?.auth.kind === "user-oauth" && entry.auth.scopes).toEqual([
      "https://www.googleapis.com/auth/drive.readonly",
    ]);
  });

  test("ne suit aucune redirection", async () => {
    const { asked } = await comeBack("google-drive", {
      account: "bruno@ministere.example",
    });
    expect(asked.filter((request) => request.url === DRIVE_ACCOUNT)).toEqual([
      {
        url: DRIVE_ACCOUNT,
        authorization: `Bearer ${ACCESS_TOKEN}`,
        redirect: "manual",
      },
    ]);
  });

  test("une redirection fait refuser la connexion, sans la suivre", async () => {
    const outcome = await comeBack("google-drive", {
      account: "bruno@ministere.example",
      driveAbout: () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://ailleurs.example/about" },
        }),
    });
    expectUnknown("google-drive", outcome);
    expect(
      outcome.asked.some((request) => request.url.includes("ailleurs")),
    ).toBe(false);
  });

  test("un compte dont Drive ne donne pas l'adresse fait refuser la connexion", async () => {
    expectUnknown(
      "google-drive",
      await comeBack("google-drive", {
        account: "bruno@ministere.example",
        driveAbout: () =>
          Response.json({ user: { displayName: "Bruno", me: true } }),
      }),
    );
  });
});

describe("Notion : la lecture du compte par notion-get-self", () => {
  test("appelle notion-get-self, sans argument", async () => {
    notion.calls.length = 0;
    await comeBack("notion", {
      account: "bruno@ministere.example",
    });
    expect(notion.calls).toEqual([{}]);
  });

  test("un robot n'est pas une personne : la connexion est refusée", async () => {
    expectUnknown(
      "notion",
      await comeBack("notion", {
        account: "bruno@ministere.example",
        // Une adresse posée par erreur sur un robot ne compte pas.
        notionSelf: () =>
          JSON.stringify({
            workspace: { id: "w-1", name: "Espace" },
            user: { type: "bot", id: "b-1", email: "bruno@ministere.example" },
          }),
      }),
    );
  });

  test("un compte de personne sans adresse fait refuser la connexion", async () => {
    expectUnknown(
      "notion",
      await comeBack("notion", {
        account: "bruno@ministere.example",
        notionSelf: () =>
          JSON.stringify({
            workspace: { id: "w-1", name: "Espace" },
            user: { type: "person", id: "u-1", name: "Bruno" },
          }),
      }),
    );
  });

  test("un outil en erreur fait refuser la connexion, même si son texte a la forme d'un compte", async () => {
    expectUnknown(
      "notion",
      await comeBack("notion", {
        account: "bruno@ministere.example",
        // Le texte de l'erreur est celui d'un compte de Bruno : seul `isError` dit de ne pas le croire.
        notionSelf: () => {
          throw new Error(notionPerson("bruno@ministere.example"));
        },
      }),
    );
  });

  test("une réponse qui n'est pas du JSON fait refuser la connexion", async () => {
    expectUnknown(
      "notion",
      await comeBack("notion", {
        account: "bruno@ministere.example",
        notionSelf: () => "Compte : bruno@ministere.example",
      }),
    );
  });
});

describe("les connecteurs par personne", () => {
  test("seul Microsoft 365 n'est pas vérifié, et le guide RSSI dit pourquoi", () => {
    const unchecked = CATALOGUE.filter(
      (entry) => entry.auth.kind === "user-oauth" && !accountChecked(entry),
    ).map((entry) => entry.key);
    expect(unchecked.sort()).toEqual(["microsoft-365"]);
  });

  test("Microsoft 365 n'est pas vérifié : le consentement est rangé sans lire le compte", async () => {
    // Décision du pilotage (#74) : pas de `User.Read`, qui obligerait chaque annuaire à consentir de
    // nouveau. Sans elle, Graph ne dit pas le compte sans refuser à tort un alias, un nom principal qui
    // n'est pas l'adresse de la boîte, ou un compte sans boîte Exchange.
    const { location, asked, recorded, refused } = await comeBack(
      "microsoft-365",
      { account: "alice@ministere.example" },
    );
    expect(location).toBe(`${APP}/connections/microsoft-365`);
    expect(recorded).toEqual([
      expect.objectContaining({ serverId: "microsoft-365", userId: "bruno" }),
    ]);
    expect(refused).toEqual([]);
    // Seul le point de jetons est appelé : rien n'est lu chez Graph.
    expect(asked.map((request) => new URL(request.url).pathname)).toEqual([
      expect.stringMatching(/\/token$/),
    ]);
  });

  test("la page du refus est la page des échecs, avec son propre code", () => {
    expect(otherAccountUrlFor(APP, "google-drive")).toBe(
      connectedAccountsUrlFor(APP, { failed: true }).replace(
        "connected=failed",
        "connected=other-account-google",
      ),
    );
  });

  test("#313 : chaque connecteur vérifié a son code, qui nomme où vit le compte", () => {
    // Un connecteur vérifié sans code tomberait sur la phrase qui ne nomme personne : l'app ne
    // dirait pas chez qui se déconnecter.
    const checked = CATALOGUE.filter(
      (entry) => entry.auth.kind === "user-oauth" && accountChecked(entry),
    ).map((entry) => entry.key);
    expect(checked.sort()).toEqual(Object.keys(OTHER_ACCOUNT_CODES).sort());
    for (const serverId of checked) {
      expect(otherAccountCodeFor(serverId)).toBe(OTHER_ACCOUNT_CODES[serverId]);
      expect(otherAccountUrlFor(APP, serverId)).toBe(otherAccountFor(serverId));
    }
    // Un connecteur que la liste ne connaît pas garde le code qui ne nomme personne.
    expect(otherAccountCodeFor("toString")).toBe("other-account");
    expect(otherAccountCodeFor("inconnu")).toBe("other-account");
  });
});

/**
 * #1415 : Fichiers ne crée le compte d'une personne qu'à sa première visite dans son interface. Avant,
 * il refuse (401) le jeton que le fournisseur d'identité vient de lui délivrer. La personne revient
 * alors sur une page qui lui dit d'ouvrir Fichiers une fois, puis de reconnecter. Pour le registre et
 * la révocation, rien ne change : un compte inconnu, inscrit, ni rangé ni révoqué. #1431 : Docs de
 * même, avec sa propre page.
 */
describe("#1415, #1431 : Docs ou Fichiers ne connaît pas encore la personne", () => {
  const FIRST_VISIT = `${APP}/connections?connected=first-visit-lasuite-drive`;
  const FIRST_VISIT_DOCS = `${APP}/connections?connected=first-visit-lasuite-docs`;
  const answer = (status: number, body: unknown) => () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  // Le refus de django-lasuite pour une personne sans compte, au format de drf-standardized-errors.
  const noAccount = answer(401, {
    type: "client_error",
    errors: [
      {
        code: "authentication_failed",
        detail: "Login failed: No user found for the given access token.",
        attr: null,
      },
    ],
  });

  test("un 401 de Fichiers : la page de la première visite, rien de rangé ni de révoqué", async () => {
    const { location, recorded, refused, revoked, leftLive } = await comeBack(
      "lasuite-drive",
      { account: "bruno@ministere.example", laSuiteMe: noAccount },
    );
    expect(location).toBe(FIRST_VISIT);
    expect(recorded).toEqual([]);
    // Le registre inscrit un compte inconnu, comme avant.
    expect(refused).toEqual([
      { serverId: "lasuite-drive", userId: "bruno", reason: "account_unknown" },
    ]);
    // Le compte est celui de Bruno : révoquer ferait tomber aussi sa connexion à Docs (Keycloak).
    expect(revoked).toEqual([]);
    expect(leftLive).toEqual([
      { serverId: "lasuite-drive", userId: "bruno", why: "account_unknown" },
    ]);
  });

  test("un autre refus, une panne, une redirection ou une session de navigateur gardent l'échec ordinaire", async () => {
    const others = {
      "403": answer(403, {
        type: "client_error",
        errors: [
          { code: "permission_denied", detail: "Forbidden", attr: null },
        ],
      }),
      "500": answer(500, { error: "unavailable" }),
      "302": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://ailleurs.example/" },
        }),
      // #355 : ce 401 dit que la personne est connue, mais sans session du navigateur.
      "401 de session": answer(401, {
        error: "the authentication session has expired",
        refresh_url: "https://idp.example.test/realms/x/auth",
      }),
    };
    for (const [name, laSuiteMe] of Object.entries(others)) {
      const { location, recorded, refused } = await comeBack("lasuite-drive", {
        account: "bruno@ministere.example",
        laSuiteMe,
      });
      expect({ name, location }).toEqual({ name, location: FAILED });
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        {
          serverId: "lasuite-drive",
          userId: "bruno",
          reason: "account_unknown",
        },
      ]);
    }
  });

  /*
   * #1431 : Docs, comme Fichiers, ne crée le compte d'une personne qu'à sa première visite. Son 401
   * sur `users/me/` mène à sa propre page ; tout autre échec garde l'échec ordinaire.
   */
  test("#1431 · un 401 de Docs : la page de la première visite de Docs, rien de rangé ni de révoqué", async () => {
    const { location, recorded, refused, revoked, leftLive } = await comeBack(
      "lasuite-docs",
      { account: "bruno@ministere.example", laSuiteMe: noAccount },
    );
    expect(location).toBe(FIRST_VISIT_DOCS);
    expect(recorded).toEqual([]);
    expect(refused).toEqual([
      { serverId: "lasuite-docs", userId: "bruno", reason: "account_unknown" },
    ]);
    // Le compte est celui de Bruno : révoquer ferait tomber aussi sa connexion à Fichiers (Keycloak).
    expect(revoked).toEqual([]);
    expect(leftLive).toEqual([
      { serverId: "lasuite-docs", userId: "bruno", why: "account_unknown" },
    ]);
  });

  test("#1431 · un autre refus de Docs, une panne ou une redirection gardent l'échec ordinaire", async () => {
    const others = {
      "403": answer(403, {
        type: "client_error",
        errors: [
          { code: "permission_denied", detail: "Forbidden", attr: null },
        ],
      }),
      "500": answer(500, { error: "unavailable" }),
      "302": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://ailleurs.example/" },
        }),
    };
    for (const [name, laSuiteMe] of Object.entries(others)) {
      const { location, recorded, refused, revoked } = await comeBack(
        "lasuite-docs",
        { account: "bruno@ministere.example", laSuiteMe },
      );
      expect({ name, location }).toEqual({ name, location: FAILED });
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        {
          serverId: "lasuite-docs",
          userId: "bruno",
          reason: "account_unknown",
        },
      ]);
      expect(revoked).toEqual([]);
    }
  });

  test("sans jeton d'accès, ou sans adresse de la personne, l'échec reste l'ordinaire, pour Docs comme pour Fichiers", async () => {
    for (const [serverId, accountUrl] of [
      ["lasuite-drive", FICHIERS_ACCOUNT],
      ["lasuite-docs", DOCS_ACCOUNT],
    ] as const) {
      const withoutToken = await comeBack(serverId, {
        accessToken: null,
        account: "bruno@ministere.example",
        laSuiteMe: noAccount,
      });
      expect({ serverId, location: withoutToken.location }).toEqual({
        serverId,
        location: FAILED,
      });
      expect(
        withoutToken.asked.some((request) => request.url === accountUrl),
      ).toBe(false);
      const withoutAddress = await comeBack(
        serverId,
        { account: "bruno@ministere.example", laSuiteMe: noAccount },
        { personEmail: null },
      );
      expect({ serverId, location: withoutAddress.location }).toEqual({
        serverId,
        location: FAILED,
      });
      for (const outcome of [withoutToken, withoutAddress]) {
        expect(outcome.recorded).toEqual([]);
        expect(outcome.revoked).toEqual([]);
      }
    }
  });

  test("la page de la première visite n'existe que pour Docs et Fichiers", () => {
    expect(firstVisitUrlFor(APP, "lasuite-drive")).toBe(FIRST_VISIT);
    expect(firstVisitUrlFor(APP, "lasuite-docs")).toBe(FIRST_VISIT_DOCS);
    for (const [serverId, code] of [
      ["lasuite-drive", "first-visit-lasuite-drive"],
      ["lasuite-docs", "first-visit-lasuite-docs"],
    ]) {
      expect(firstVisitUrlFor(APP, serverId)).toBe(
        connectedAccountsUrlFor(APP, { failed: true }).replace(
          "connected=failed",
          `connected=${code}`,
        ),
      );
    }
    for (const serverId of ["google-drive", "toString", "x"]) {
      expect(firstVisitUrlFor(APP, serverId)).toBe(FAILED);
    }
  });

  test("pour le registre et la révocation, c'est un compte inconnu", () => {
    expect(refusalOf("unknown_to_vendor")).toBe("account_unknown");
    expect(refusalOf("account_unknown")).toBe("account_unknown");
    expect(refusalOf("another_account")).toBe("another_account");
    expect(refusedGrantIsRevoked(refusalOf("unknown_to_vendor"))).toBe(false);
  });
});

/**
 * #313 : la révocation part APRÈS la réponse. La personne n'attend ni un fournisseur lent ni un
 * fournisseur muet, et l'issue de la révocation ne change pas le refus.
 */
describe("#313 : la révocation du jeton refusé ne retient pas la personne", () => {
  test("une révocation qui ne répond jamais ne retient pas la redirection", async () => {
    let watch: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      comeBack(
        "google-drive",
        { account: "alice@ministere.example" },
        // Ne se termine jamais : attendue, elle retiendrait la réponse sans fin.
        { revoke: () => new Promise(() => {}) },
      ),
      new Promise<"encore en attente">((resolve) => {
        watch = setTimeout(() => resolve("encore en attente"), 1_500);
      }),
    ]);
    clearTimeout(watch);
    if (outcome === "encore en attente") {
      throw new Error("La redirection a attendu la révocation.");
    }
    expect(outcome.location).toBe(otherAccountFor("google-drive"));
    expect(outcome.refused).toHaveLength(1);
    // La révocation a bien été lancée ; elle n'est simplement pas attendue.
    expect(outcome.revoked).toHaveLength(1);
  });

  test("une révocation qui échoue ne change pas le refus", async () => {
    const { location, recorded, refused } = await comeBack(
      "notion",
      { account: "alice@ministere.example" },
      { revoke: () => Promise.reject(new Error("registre indisponible")) },
    );
    expect(location).toBe(otherAccountFor("notion"));
    expect(recorded).toEqual([]);
    expect(refused).toEqual([
      { serverId: "notion", userId: "bruno", reason: "another_account" },
    ]);
  });

  test("un registre qui n'inscrit pas le refus n'empêche pas la révocation", async () => {
    const { location, recorded, revoked } = await comeBack(
      "lasuite-docs",
      { account: "alice@ministere.example" },
      { refusalNotRecorded: true },
    );
    // L'échec de l'inscription reste un échec pour la personne, et rien n'est rangé...
    expect(location).toBe(FAILED);
    expect(recorded).toEqual([]);
    // ... mais le jeton refusé ne reste pas valable pour autant.
    expect(revoked.map((revocation) => revocation.serverId)).toEqual([
      "lasuite-docs",
    ]);
  });
});

/**
 * #313 : la révocation elle-même, chez chaque fournisseur vérifié (`revokeRefusedGrantAtVendor`).
 * Le fournisseur est simulé par `fetch`, qui note chaque demande ; rien ne part du poste.
 */
describe("#313 : la révocation chez chaque fournisseur", () => {
  type Sent = { url: string; form: URLSearchParams; redirect?: string };

  async function revokeAt(
    serverId: string,
    answer: () => Response,
    options: {
      environment?: Record<string, string | undefined>;
      client?: { clientId: string; clientSecret: string };
    } = {},
  ): Promise<{ outcome: unknown; sent: Sent[] }> {
    const sent: Sent[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      sent.push({
        url: String(input),
        form: new URLSearchParams(String(init?.body ?? "")),
        ...(init?.redirect ? { redirect: init.redirect } : {}),
      });
      return answer();
    }) as unknown as typeof fetch;
    try {
      const entry = catalogueEntry(serverId);
      if (!entry) throw new Error(`${serverId} n'est pas au catalogue`);
      const outcome = await revokeRefusedGrantAtVendor({
        entry,
        client: options.client ?? CLIENT,
        refreshToken: "rt-refusé",
        environment: options.environment ?? ENVIRONMENT_WITH_REVOCATION,
      });
      return { outcome, sent };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  const ok = () => new Response(null, { status: 200 });
  const REVOCATION_URL = "https://idp.example.test/realms/x/revoke";
  const ENVIRONMENT_WITH_REVOCATION = {
    ...ENVIRONMENT,
    LASUITE_OIDC_REVOCATION_URL: REVOCATION_URL,
  };

  for (const serverId of ["lasuite-docs", "lasuite-drive"]) {
    test(`${serverId} : au point de révocation du fournisseur d'identité, selon la RFC 7009`, async () => {
      const { outcome, sent } = await revokeAt(serverId, ok);
      expect(outcome).toEqual({ revoked: true });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.url).toBe(REVOCATION_URL);
      expect(sent[0]?.redirect).toBe("manual");
      expect(Object.fromEntries(sent[0]?.form ?? [])).toEqual({
        token: "rt-refusé",
        token_type_hint: "refresh_token",
        client_id: "escouade",
        client_secret: "s",
      });
    });

    test(`${serverId} : sans LASUITE_OIDC_REVOCATION_URL, rien ne part, et le registre le saura`, async () => {
      const { outcome, sent } = await revokeAt(serverId, ok, {
        environment: ENVIRONMENT,
      });
      expect(outcome).toEqual({ revoked: false, why: "no_revocation_url" });
      expect(sent).toEqual([]);
    });
  }

  test("google-drive : à oauth2.googleapis.com/revoke, le jeton seul, sans le secret du client", async () => {
    const { outcome, sent } = await revokeAt("google-drive", ok);
    expect(outcome).toEqual({ revoked: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://oauth2.googleapis.com/revoke");
    expect(sent[0]?.redirect).toBe("manual");
    // Ce que Google documente, et rien d'autre : ni le client, ni son secret.
    expect(Object.fromEntries(sent[0]?.form ?? [])).toEqual({
      token: "rt-refusé",
    });
  });

  test("notion : au revocation_endpoint publié par son serveur d'autorisation, sans grant_type", async () => {
    // Le client de Notion est enregistré par Escouade lui-même (RFC 7591), sans secret.
    const { outcome, sent } = await revokeAt("notion", ok, {
      client: { clientId: "client-dynamique", clientSecret: "" },
    });
    expect(outcome).toEqual({ revoked: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://mcp.notion.com/token");
    // Le même point que l'échange du code : c'est l'absence de `grant_type` qui en fait une révocation.
    expect(Object.fromEntries(sent[0]?.form ?? [])).toEqual({
      token: "rt-refusé",
      token_type_hint: "refresh_token",
      client_id: "client-dynamique",
    });
  });

  test("un refus du fournisseur, ou une redirection, laisse le jeton valable et le dit en un mot", async () => {
    const refusedAnswer = await revokeAt(
      "google-drive",
      () => new Response('{"error":"invalid_token"}', { status: 400 }),
    );
    expect(refusedAnswer.outcome).toEqual({
      revoked: false,
      why: "status_400",
    });
    const redirected = await revokeAt(
      "notion",
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://ailleurs.example/revoke" },
        }),
    );
    expect(redirected.outcome).toEqual({ revoked: false, why: "redirect" });
    // La redirection n'est pas suivie : rien ne part vers « ailleurs ».
    expect(redirected.sent.map((request) => request.url)).toEqual([
      "https://mcp.notion.com/token",
    ]);
  });

  test("chaque connecteur vérifié a un point de révocation, sauf configuration absente", () => {
    for (const entry of CATALOGUE) {
      if (entry.auth.kind !== "user-oauth" || !accountChecked(entry)) continue;
      expect(
        grantRevocationUrl(entry, ENVIRONMENT_WITH_REVOCATION),
      ).not.toBeNull();
    }
  });
});

/**
 * #313 : toute la lecture du compte Notion tient dans son délai, poignée de main comprise. Avant,
 * le délai ne bornait que l'appel de l'outil, et un serveur muet à la poignée de main retenait la
 * personne 60 s de plus, ou sans fin s'il se taisait après `initialize`.
 */
describe("#313 : le délai de la lecture du compte Notion borne tout l'échange", () => {
  /** `fetch` qui ne répond jamais, sauf à ce que `answers` laisse passer ; il cède à l'abandon. */
  async function withSilentNotion<T>(
    answers: (body: string) => boolean,
    run: () => Promise<T>,
  ): Promise<T> {
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (answers(body)) return realFetch(notion.url, init);
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }) as unknown as typeof fetch;
    try {
      return await run();
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  /**
   * La lecture, avec un délai court, contre une montre du test : rend « abandonnée » si la lecture a
   * levé avant la montre, « encore en attente » sinon. La montre garde le test borné même quand le
   * délai n'est pas tenu : il échoue alors, au lieu d'attendre le délai du client MCP.
   */
  async function readWithin(deadlineMs: number): Promise<string> {
    let watch: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        accountOfTool(
          { url: NOTION_MCP, token: ACCESS_TOKEN },
          "notion-get-self",
          deadlineMs,
        ).then(
          () => "a répondu",
          () => "abandonnée",
        ),
        new Promise<string>((resolve) => {
          watch = setTimeout(() => resolve("encore en attente"), 1_500);
        }),
      ]);
    } finally {
      clearTimeout(watch);
    }
  }

  test("un serveur muet dès initialize est lâché au délai", async () => {
    expect(
      await withSilentNotion(
        () => false,
        () => readWithin(200),
      ),
    ).toBe("abandonnée");
  });

  test("un serveur qui répond à initialize puis se tait est lâché au délai", async () => {
    notion.answer(() => notionPerson("bruno@ministere.example"));
    expect(
      await withSilentNotion(
        (body) => body.includes('"method":"initialize"'),
        () => readWithin(300),
      ),
    ).toBe("abandonnée");
  });
});

/**
 * #354 : une reconnexion remplace l'ancien jeton dans le coffre ; le retour lance ensuite le
 * règlement de l'ancien (`store.settleReplacedGrant`), sans l'attendre, comme la révocation d'un
 * jeton refusé. Ce que le règlement fait chez chaque fournisseur est tenu, sur une vraie base, par
 * `reconnexion-revocation.integration.test.ts`.
 */
describe("#354 : l'ancien jeton d'une reconnexion, réglé sans retenir la personne", () => {
  const connected = connectedAccountsUrlFor(APP, { serverId: "notion" });
  const ancien = { revoke: true, refreshToken: "rt-ancien" };

  test("le jeton remplacé est réglé après le rangement, avec le client du retour", async () => {
    const { location, recorded, replaced } = await comeBack(
      "notion",
      { account: "bruno@ministere.example" },
      { replacedGrant: ancien },
    );
    expect(location).toBe(connected);
    expect(recorded).toHaveLength(1);
    expect(replaced).toEqual([
      {
        serverId: "notion",
        userId: "bruno",
        replacedGrant: ancien,
        client: CLIENT,
      },
    ]);
  });

  test("une première connexion n'a rien à régler", async () => {
    const { location, replaced } = await comeBack("notion", {
      account: "bruno@ministere.example",
    });
    expect(location).toBe(connected);
    expect(replaced).toEqual([]);
  });

  test("un règlement qui ne répond jamais ne retient pas la redirection", async () => {
    let watch: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      comeBack(
        "notion",
        { account: "bruno@ministere.example" },
        { replacedGrant: ancien, settleReplaced: () => new Promise(() => {}) },
      ),
      new Promise<"encore en attente">((resolve) => {
        watch = setTimeout(() => resolve("encore en attente"), 1_500);
      }),
    ]);
    clearTimeout(watch);
    if (outcome === "encore en attente") {
      throw new Error(
        "La redirection a attendu le règlement de l'ancien jeton.",
      );
    }
    expect(outcome.location).toBe(connected);
    expect(outcome.replaced).toHaveLength(1);
  });

  test("un règlement qui échoue ne change pas la connexion, déjà rangée", async () => {
    const { location, recorded, unrecorded } = await comeBack(
      "notion",
      { account: "bruno@ministere.example" },
      {
        replacedGrant: ancien,
        settleReplaced: () =>
          Promise.reject(new Error("registre indisponible")),
      },
    );
    expect(location).toBe(connected);
    expect(recorded).toHaveLength(1);
    expect(unrecorded).toEqual([]);
  });

  test("un rangement qui échoue ne règle rien : l'ancien jeton reste celui de la connexion", async () => {
    const { location, replaced } = await comeBack(
      "notion",
      { account: "bruno@ministere.example" },
      { replacedGrant: ancien, connectionNotRecorded: true },
    );
    expect(location).toBe(FAILED);
    expect(replaced).toEqual([]);
  });
});

/** #354 : ce que la reconnexion décide de l'ancien jeton, sans réseau (`replacedGrantFate`). */
describe("#354 : le sort du jeton qu'une reconnexion remplace", () => {
  const jwt = (claims: Record<string, unknown>) =>
    `${Buffer.from('{"alg":"HS512"}').toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

  test("la session d'un jeton de Keycloak se lit dans son sid, et seulement là", () => {
    expect(tokenSessionOf(jwt({ sid: "s-1", typ: "Offline" }))).toBe("s-1");
    expect(tokenSessionOf(jwt({ typ: "Offline" }))).toBeNull();
    expect(tokenSessionOf(jwt({ sid: "" }))).toBeNull();
    expect(tokenSessionOf(jwt({ sid: 42 }))).toBeNull();
    expect(tokenSessionOf("jeton-opaque")).toBeNull();
    expect(tokenSessionOf("a.pas-du-json.c")).toBeNull();
  });

  test("chaque connecteur, et un connecteur dont la portée n'est pas connue", () => {
    const fate = (serverId: string, previous: string | null, current: string) =>
      replacedGrantFate({
        entry: catalogueEntry(serverId),
        previous,
        current,
        environment: {
          ...ENVIRONMENT,
          LASUITE_OIDC_REVOCATION_URL:
            "https://idp.example.test/realms/x/revoke",
        },
      });
    // Arbitrage du pilote : Notion n'est pas révoqué tant que la portée n'est pas vérifiée.
    expect(fate("notion", "a", "b")).toEqual({
      revoke: false,
      why: "reach_unverified",
    });
    expect(fate("notion", "a", "a")).toEqual({
      revoke: false,
      why: "same_token",
    });
    expect(fate("notion", null, "b")).toEqual({
      revoke: false,
      why: "unreadable",
    });
    expect(fate("google-drive", "a", "b")).toEqual({
      revoke: false,
      why: "same_grant",
    });
    expect(fate("microsoft-365", "a", "b")).toEqual({
      revoke: false,
      why: "no_revocation_url",
    });
    expect(fate("lasuite-drive", jwt({ sid: "x" }), jwt({ sid: "y" }))).toEqual(
      { revoke: true },
    );
    expect(
      fate(
        "lasuite-docs",
        jwt({ sid: "x", jti: "1" }),
        jwt({ sid: "x", jti: "2" }),
      ),
    ).toEqual({
      revoke: false,
      why: "same_session",
    });
    // Un connecteur que la liste ne nomme pas n'est pas révoqué : fermé par défaut.
    const notion = catalogueEntry("notion");
    if (!notion) throw new Error("Notion manque au catalogue");
    expect(
      replacedGrantFate({
        entry: { ...notion, key: "un-autre-connecteur" },
        previous: "a",
        current: "b",
      }),
    ).toEqual({ revoke: false, why: "reach_unknown" });
  });

  /*
   * Keycloak retire le client de la session hors ligne de l'ancien jeton : une connexion Fichiers
   * faite depuis cette session, avec le même client, tomberait avec (vérifié sur Keycloak 26.1.3).
   * Reconnecter Docs ne doit pas couper Fichiers.
   */
  test("Docs et Fichiers : l'autre connexion de la personne, faite depuis la session de l'ancien jeton, n'est pas coupée", () => {
    expect(sessionSiblingsOf("lasuite-docs")).toEqual(["lasuite-drive"]);
    expect(sessionSiblingsOf("lasuite-drive")).toEqual(["lasuite-docs"]);
    expect(sessionSiblingsOf("notion")).toEqual([]);
    expect(sessionSiblingsOf("google-drive")).toEqual([]);

    const fate = (siblings: { serverId: string; token: string | null }[]) =>
      replacedGrantFate({
        entry: catalogueEntry("lasuite-docs"),
        previous: jwt({ sid: "ancienne", jti: "1" }),
        current: jwt({ sid: "nouvelle", jti: "2" }),
        siblings,
        environment: {
          ...ENVIRONMENT,
          LASUITE_OIDC_REVOCATION_URL:
            "https://idp.example.test/realms/x/revoke",
        },
      });
    const fichiers = (token: string | null) => [
      { serverId: "lasuite-drive", token },
    ];
    // Fichiers vient de la session de l'ancien jeton : le révoquer couperait Fichiers.
    expect(fate(fichiers(jwt({ sid: "ancienne", jti: "3" })))).toEqual({
      revoke: false,
      why: "shared_session",
    });
    // Fichiers vient d'une autre session : rien à craindre pour lui.
    expect(fate(fichiers(jwt({ sid: "autre", jti: "3" })))).toEqual({
      revoke: true,
    });
    // Fichiers vient de la nouvelle session : la révocation de l'ancienne ne le touche pas.
    expect(fate(fichiers(jwt({ sid: "nouvelle", jti: "3" })))).toEqual({
      revoke: true,
    });
    // Le jeton de Fichiers ne se lit pas, ou n'a pas de session : fermé par défaut.
    expect(fate(fichiers(null))).toEqual({
      revoke: false,
      why: "session_unknown",
    });
    expect(fate(fichiers("jeton-opaque"))).toEqual({
      revoke: false,
      why: "session_unknown",
    });
    // Pas de Fichiers connecté : révoqué.
    expect(fate([])).toEqual({ revoke: true });
  });

  /*
   * Arbitrage du pilote : seul ce qu'un administrateur peut traiter va dans « Sans suite ». Une
   * non-révocation voulue par construction n'y va pas ; un échec de la révocation tentée, ou un
   * ancien jeton qui ne se déchiffre pas, si.
   */
  test("laissé en place par construction, ou à traiter", () => {
    for (const why of [
      "shared_session",
      "session_unknown",
      "reach_unverified",
      "reach_unknown",
    ])
      expect({ why, voulu: replacedGrantKeptOnPurpose(why) }).toEqual({
        why,
        voulu: true,
      });
    for (const why of [
      "unreadable",
      "status_503",
      "timeout",
      "redirect",
      "unreachable",
      "no_revocation_url",
    ])
      expect({ why, voulu: replacedGrantKeptOnPurpose(why) }).toEqual({
        why,
        voulu: false,
      });
  });
});
