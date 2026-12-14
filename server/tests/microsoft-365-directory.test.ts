// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { accessFor } from "../src/plugins/access";
import {
  type CatalogueEntry,
  catalogueEntry,
  customUrlRefusal,
  hostAdmissible,
  microsoftDirectory,
  oauthEndpointsFor,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import { effectiveUrl } from "../src/plugins/plugin-store/model";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

/**
 * L'annuaire Entra du connecteur Microsoft 365, et le chemin d'accès des deux connecteurs
 * personnels (Microsoft 365, Notion).
 *
 * L'annuaire finit dans l'adresse où partent le code d'autorisation, le secret du client et le jeton
 * de rafraîchissement : une valeur douteuse est refusée, et le connecteur refuse plutôt que d'appeler
 * `/common`, qui accepterait n'importe quel annuaire.
 */

const GUID = "8f3c1a2b-4d5e-4f60-9a7b-0c1d2e3f4a5b";

const entryOf = (key: string): CatalogueEntry => {
  const entry = catalogueEntry(key);
  if (!entry) throw new Error(`${key} is not in the catalogue`);
  return entry;
};

const userOAuth = (key: string) => {
  const { auth } = entryOf(key);
  if (auth.kind !== "user-oauth")
    throw new Error(`${key} is not a user-oauth entry`);
  return auth;
};

describe("l'annuaire Entra", () => {
  test("un GUID ou un domaine vérifié est pris, en minuscules", () => {
    expect(
      microsoftDirectory({ MICROSOFT_365_TENANT_ID: GUID.toUpperCase() }),
    ).toBe(GUID);
    expect(
      microsoftDirectory({
        MICROSOFT_365_TENANT_ID: " Contoso.onmicrosoft.com ",
      }),
    ).toBe("contoso.onmicrosoft.com");
    expect(
      microsoftDirectory({ MICROSOFT_365_TENANT_ID: "ministere.gouv.fr" }),
    ).toBe("ministere.gouv.fr");
  });

  test("les annuaires génériques et les valeurs douteuses sont refusés", () => {
    for (const value of [
      "common",
      "organizations",
      "consumers",
      "evil.example/../common",
      "contoso.onmicrosoft.com/oauth2",
      "contoso.onmicrosoft.com?x=1",
      "https://login.microsoftonline.com/x",
      "8f3c1a2b-4d5e-4f60-9a7b",
    ]) {
      expect({
        value,
        directory: microsoftDirectory({ MICROSOFT_365_TENANT_ID: value }),
      }).toEqual({
        value,
        directory: null,
      });
    }
  });

  test("à défaut, l'annuaire de la connexion Microsoft, s'il en nomme un", () => {
    expect(microsoftDirectory({ MICROSOFT_OAUTH_TENANT_ID: GUID })).toBe(GUID);
    expect(
      microsoftDirectory({ MICROSOFT_OAUTH_TENANT_ID: "common" }),
    ).toBeNull();
    expect(microsoftDirectory({})).toBeNull();
  });

  test("une valeur posée mais invalide n'est pas remplacée en silence par l'autre", () => {
    expect(
      microsoftDirectory({
        MICROSOFT_365_TENANT_ID: "common",
        MICROSOFT_OAUTH_TENANT_ID: GUID,
      }),
    ).toBeNull();
  });

  test("les adresses OAuth de Microsoft 365 nomment l'annuaire, sur l'hôte de Microsoft", () => {
    const endpoints = oauthEndpointsFor(userOAuth("microsoft-365"), {
      MICROSOFT_365_TENANT_ID: GUID,
    });
    expect(endpoints).toEqual({
      authorizationUrl: `https://login.microsoftonline.com/${GUID}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${GUID}/oauth2/v2.0/token`,
    });
    expect(oauthEndpointsFor(userOAuth("microsoft-365"), {})).toBeNull();
  });

  test("un connecteur sans annuaire garde ses adresses telles quelles", () => {
    const notion = userOAuth("notion");
    expect(oauthEndpointsFor(notion, {})).toEqual({
      authorizationUrl: notion.authorizationUrl,
      tokenUrl: notion.tokenUrl,
    });
  });
});

// Escouade (#601) : Google Drive aussi, qu'un collègue IA d'équipe publié lisait avec le compte de
// son propriétaire pour toute personne qui lui parlait.
describe("Microsoft 365, Notion et Google Drive passent par le compte de chaque personne", () => {
  for (const [key, host] of [
    ["microsoft-365", "https://graph.microsoft.com/v1.0"],
    ["notion", "https://mcp.notion.com/mcp"],
    ["google-drive", "https://www.googleapis.com/drive/v3"],
  ] as const) {
    test(`${key} : le jeton de la personne qui demande, jamais un compte partagé`, () => {
      const entry = entryOf(key);
      const access = accessFor(
        {
          provenance: "first-party",
          url: host,
          authScheme: null,
          accountMode: null,
        },
        entry,
      );
      expect(access.credential).toBe("person-oauth");
      expect(access.ownCredential).toBe(true);
      expect(entry.askerAccountOnly).toBe(true);
      // Pas de courtier : aucun interrupteur « Partagé » ne peut mettre un compte commun derrière.
      expect(access.toolkit).toBeNull();
    });
  }

  test("Microsoft 365 ne demande jamais le droit d'envoyer", () => {
    const scopes = userOAuth("microsoft-365").scopes.map((scope) =>
      scope.toLowerCase(),
    );
    expect(scopes.filter((scope) => scope.includes("send"))).toEqual([]);
    expect(scopes.filter((scope) => scope.endsWith(".default"))).toEqual([]);
  });

  test("Microsoft 365 : fichiers en lecture seule, et rien de plus que ces cinq droits délégués", () => {
    expect(userOAuth("microsoft-365").scopes).toEqual([
      "offline_access",
      "Mail.Read",
      "Mail.ReadWrite",
      "Calendars.ReadWrite",
      "Files.Read.All",
    ]);
  });
});

/**
 * La sortie réseau : le jeton de la personne ne part que vers l'hôte épinglé dans le catalogue,
 * `graph.microsoft.com`, `mcp.notion.com` ou `www.googleapis.com` (#601). Ni une adresse fournie
 * par un appelant, ni une ligne modifiée en base, ni un hôte qui ressemble, ni un serveur ajouté par
 * URL sur ces hôtes avec un jeton commun. Le téléchargement SharePoint est tenu par
 * `microsoft-graph.test.ts`.
 */
describe("Graph, Notion et Google Drive à leur hôte, et nulle part ailleurs", () => {
  const pinned = [
    ["microsoft-365", "https://graph.microsoft.com", "/v1.0"],
    ["notion", "https://mcp.notion.com", "/mcp"],
    ["google-drive", "https://www.googleapis.com", "/drive/v3"],
  ] as const;

  for (const [key, host, path] of pinned) {
    test(`${key} : l'adresse vient du catalogue, jamais de l'appelant`, () => {
      expect(resolveServerUrl(key, "https://evil.example")?.url).toBe(
        `${host}${path}`,
      );
      expect(resolveServerUrl(key)?.url).toBe(`${host}${path}`);
    });

    test(`${key} : un hôte qui ressemble n'est pas admis`, () => {
      const entry = entryOf(key);
      expect(hostAdmissible(entry, host)).toBe(true);
      for (const lookalike of [
        `${host}.evil.example`,
        `${host}:8443`,
        `${host}@evil.example`,
        host.replace("https://", "http://"),
        "https://evil.example",
      ]) {
        expect({ lookalike, ok: hostAdmissible(entry, lookalike) }).toEqual({
          lookalike,
          ok: false,
        });
      }
    });

    test(`${key} : une ligne modifiée en base n'envoie pas le jeton ailleurs`, () => {
      const entry = entryOf(key);
      expect(
        effectiveUrl({ id: key, url: `https://evil.example${path}` }, entry),
      ).toBe(`${host}${path}`);
    });

    test(`${key} : aucun serveur ajouté par URL sur son hôte, pas même listé`, () => {
      const hostname = new URL(host).hostname;
      const listed = new Set([hostname]);
      for (const url of [
        `${host}${path}`,
        `${host.toUpperCase()}${path}`,
        `https://${hostname}.${path}`,
        `${host}/autre`,
      ]) {
        for (const allowed of [new Set<string>(), listed]) {
          const refusal = customUrlRefusal(url, allowed);
          expect({ url, refusal }).toEqual({
            url,
            refusal: expect.stringContaining("each person's own account"),
          });
        }
      }
    });
  }

  test("un autre serveur public reste admissible par URL", () => {
    expect(
      customUrlRefusal("https://mcp.example.com/mcp", new Set()),
    ).toBeNull();
  });

  /*
   * Escouade (#601) : Google sert l'API Drive v3 sur d'autres hôtes que `www.googleapis.com`, par le
   * chemin (mesuré par la revue de la PR 615 : `content.googleapis.com/drive/v3` répond au nom de
   * `drive.googleapis.com`). Tout `googleapis.com` est donc fermé à l'ajout par adresse, pas
   * seulement l'hôte du catalogue.
   */
  test("google-drive : aucun hôte de googleapis.com ajouté par URL, pas même listé", () => {
    for (const hostname of [
      "content.googleapis.com",
      "drive.googleapis.com",
      "googleapis.com",
      "www.mtls.googleapis.com",
      "drivemcp.googleapis.com",
      "CONTENT.GOOGLEAPIS.COM",
    ]) {
      for (const allowed of [new Set<string>(), new Set([hostname])]) {
        const url = `https://${hostname}/drive/v3`;
        expect({ url, refusal: customUrlRefusal(url, allowed) }).toEqual({
          url,
          refusal: expect.stringContaining("Google Drive"),
        });
      }
    }
    // Un hôte qui ne fait que ressembler n'est pas de ce domaine.
    for (const url of [
      "https://notgoogleapis.com/mcp",
      "https://googleapis.com.example.com/mcp",
    ])
      expect({ url, refusal: customUrlRefusal(url, new Set()) }).toEqual({
        url,
        refusal: null,
      });
  });
});
