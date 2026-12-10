// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#390) : ce que le rechiffrement de la version 1 dit et lit, sans base. Le passage
 * lui-même, contre une vraie base : `rechiffrement-v1.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  resealSsoConfigVersion1,
  ssoConfigPlace,
} from "../src/auth/encrypt-sso-config";
import {
  decryptSecret,
  encryptSecret,
  envelopeVersion,
} from "../src/credentials";
import {
  type Bilan,
  codeDeLaBase,
  lignesDuBilan,
  PLACES_DU_RECHIFFREMENT,
  refusDeLaCle,
} from "../src/rechiffrement-v1";
import { legacyEnvelope } from "./support/enveloppe-v1";

const CLE = Buffer.alloc(32, 7).toString("base64");

function bilan(
  essai: boolean,
  partiels: Partial<
    Record<string, Partial<Bilan["comptes"]["sso_providers.oidc_config"]>>
  >,
  signalements: Bilan["signalements"] = [],
): Bilan {
  return {
    essai,
    comptes: Object.fromEntries(
      PLACES_DU_RECHIFFREMENT.map((place) => [
        place,
        {
          reecrites: 0,
          version2: 0,
          autres: 0,
          illisibles: 0,
          echecs: 0,
          changees: 0,
          ...partiels[place],
        },
      ]),
    ) as Bilan["comptes"],
    signalements,
  };
}

describe("le bilan affiché (#390)", () => {
  test("une ligne par table et champ, les valeurs laissées par leur place, puis le total", () => {
    expect(
      lignesDuBilan(
        bilan(
          false,
          {
            "credentials.encrypted_value": {
              reecrites: 3,
              version2: 2,
              illisibles: 1,
            },
            "credentials.encrypted_value (lignes révoquées)": { reecrites: 1 },
            "sso_providers.oidc_config": { autres: 1, changees: 2 },
            "saved_logins.encrypted_password": { echecs: 1 },
          },
          [
            {
              place: "credentials.encrypted_value",
              ligne: "id=7",
              raison: "decrypt-failed",
            },
            {
              place: "saved_logins.encrypted_password",
              ligne: "id=8",
              raison: "write-failed 57014",
            },
          ],
        ),
      ),
    ).toEqual([
      "Rechiffrement des valeurs de version 1 (#390).",
      "credentials.encrypted_value : 3 réécrites en version 2, 2 déjà en version 2, 1 illisible",
      "credentials.encrypted_value (lignes révoquées) : 1 réécrite en version 2, 0 déjà en version 2",
      "sso_providers.oidc_config : 0 réécrite en version 2, 0 déjà en version 2, 1 autre, pas une enveloppe, 2 changées entre-temps",
      "sso_providers.saml_config : 0 réécrite en version 2, 0 déjà en version 2",
      "saved_logins.encrypted_password : 0 réécrite en version 2, 0 déjà en version 2, 1 échec d'écriture",
      "recorder_connect_codes.organization_session : 0 réécrite en version 2, 0 déjà en version 2",
      "recorder_connections.organization_session : 0 réécrite en version 2, 0 déjà en version 2",
      "Laissée en version 1 : credentials.encrypted_value, id=7 (decrypt-failed).",
      "Laissée en version 1 : saved_logins.encrypted_password, id=8 (write-failed 57014).",
      "Total : 4 réécrites, 1 illisible, 1 échec d'écriture, 2 changées entre-temps.",
      "Une valeur changée entre-temps a été réécrite par le serveur : un nouveau passage la reprend si elle est encore en version 1.",
      "Les codes sont expliqués dans le guide du RSSI, « Les valeurs chiffrées et leur place ».",
    ]);
  });

  test("à l'essai, il dit ce qui serait réécrit", () => {
    const lignes = lignesDuBilan(
      bilan(true, { "sso_providers.saml_config": { reecrites: 2 } }),
    );
    expect(lignes[0]).toBe(
      "Rechiffrement des valeurs de version 1 (#390), à l'essai : rien n'est écrit.",
    );
    expect(lignes).toContain(
      "sso_providers.saml_config : 2 à réécrire en version 2, 0 déjà en version 2",
    );
    expect(lignes.at(-1)).toBe(
      "Total : 2 à réécrire, 0 illisible, 0 échec d'écriture, 0 changée entre-temps.",
    );
  });
});

describe("ce qu'on dit d'une erreur de la base (#390)", () => {
  test("le code SQLSTATE du pilote, jamais son message ni l'instruction", () => {
    const pilote = Object.assign(
      new Error('invalid input syntax for type uuid: "secret"'),
      { errno: "22P02", code: "ERR_POSTGRES_SERVER_ERROR" },
    );
    const drizzle = Object.assign(
      new Error('Failed query: update … params: {"version":1,…}'),
      { query: "update …", params: ["secret"], cause: pilote },
    );
    expect(codeDeLaBase(drizzle)).toBe("22P02");
    expect(codeDeLaBase(pilote)).toBe("22P02");
  });

  test("à défaut, le code du pilote ; ce qui n'a pas la forme d'un code n'est pas cité", () => {
    expect(
      codeDeLaBase(
        Object.assign(new Error("connexion fermée"), {
          code: "ERR_POSTGRES_CONNECTION_CLOSED",
        }),
      ),
    ).toBe("ERR_POSTGRES_CONNECTION_CLOSED");
    expect(
      codeDeLaBase(
        Object.assign(new Error("x"), { errno: "pas un code: secret" }),
      ),
    ).toBe("sans code");
    expect(codeDeLaBase("secret")).toBe("sans code");
    expect(codeDeLaBase(null)).toBe("sans code");
  });
});

describe("la clé (#390)", () => {
  test("celle du serveur : 32 octets en base64, écrits comme base64 les écrit", () => {
    expect(refusDeLaCle(CLE)).toBeNull();
    for (const cle of [
      Buffer.alloc(31, 7).toString("base64"),
      Buffer.alloc(33, 7).toString("base64"),
      CLE.replace(/=$/, ""),
      `${CLE} `,
      "pas-une-cle",
    ]) {
      const refus = refusDeLaCle(cle);
      expect(refus).toBe(
        "KEY_ENCRYPTION_KEY doit être la clé du serveur : 32 octets en base64.",
      );
    }
  });
});

describe("une configuration SSO rechiffrée comme le serveur la lit (#390)", () => {
  const config = JSON.stringify({ clientId: "client", clientSecret: "secret" });

  test("une configuration de version 1 est rechiffrée pour son fournisseur et sa colonne", async () => {
    const resultat = await resealSsoConfigVersion1(
      CLE,
      "oidcConfig",
      await legacyEnvelope(CLE, config),
      "acme",
    );
    if (resultat.kind !== "resealed") throw new Error(resultat.kind);
    expect(envelopeVersion(resultat.value)).toBe(2);
    expect(
      await decryptSecret(
        CLE,
        resultat.value,
        ssoConfigPlace("oidcConfig", "acme"),
      ),
    ).toBe(config);
    await expect(
      decryptSecret(CLE, resultat.value, ssoConfigPlace("samlConfig", "acme")),
    ).rejects.toThrow();
  });

  test("ce qui n'est pas de version 1 n'est pas lu", async () => {
    for (const valeur of [
      await encryptSecret(CLE, config, ssoConfigPlace("oidcConfig", "acme")),
      config,
    ]) {
      expect(
        await resealSsoConfigVersion1(CLE, "oidcConfig", valeur, "acme"),
      ).toEqual({ kind: "not-version-1" });
    }
  });

  test("ce que le serveur ne lirait pas reste tel quel, avec son code", async () => {
    expect(
      await resealSsoConfigVersion1(
        CLE,
        "oidcConfig",
        await legacyEnvelope(CLE, "jeton-du-coffre"),
        "acme",
      ),
    ).toEqual({ kind: "unreadable", reason: "not-a-config" });
    expect(
      await resealSsoConfigVersion1(
        CLE,
        "oidcConfig",
        await legacyEnvelope(CLE, JSON.stringify({ clientSecret: "sans-id" })),
        "acme",
      ),
    ).toEqual({ kind: "unreadable", reason: "not-a-config" });
    expect(
      await resealSsoConfigVersion1(
        CLE,
        "oidcConfig",
        await legacyEnvelope(Buffer.alloc(32, 8).toString("base64"), config),
        "acme",
      ),
    ).toEqual({ kind: "unreadable", reason: "decrypt-failed" });
    const ecrasee = JSON.stringify({
      ...JSON.parse(await legacyEnvelope(CLE, config)),
      clientId: "client",
    });
    expect(
      await resealSsoConfigVersion1(CLE, "oidcConfig", ecrasee, "acme"),
    ).toEqual({ kind: "unreadable", reason: "overwritten-without-own-secret" });
    expect(
      await resealSsoConfigVersion1(CLE, "samlConfig", ecrasee, "acme"),
    ).toEqual({ kind: "unreadable", reason: "overwritten-saml" });
  });
});
