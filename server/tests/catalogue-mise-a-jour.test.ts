// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { CATALOGUE_LIVRE, chargerCatalogue } from "../src/catalogue/fiches";
import {
  CatalogueRefus,
  FICHES_EN_ATTENTE,
  ficheDeLaMiseAJour,
} from "../src/catalogue/installation";
import {
  type CatalogueAdmin,
  createCatalogueAdmin,
  lireLivre,
} from "../src/catalogue/mise-a-jour";
import { loadConfig } from "../src/config";
import type { Database } from "../src/db/client";
import { testEnvironment } from "./support/environment";

/*
 * Escouade (#98, spec 02 §4) : ce que la mise à jour propose, et ses routes, sans base de données.
 * Le différentiel et son application, contre de vraies tables : `catalogue-mise-a-jour.integration`.
 */

const livre = await chargerCatalogue(CATALOGUE_LIVRE, () => {});

describe("la version qu'une mise à jour proposerait", () => {
  const [veille] = livre.fiches.filter(({ id }) => id === "veille");
  if (!veille) throw new Error("La fiche « veille » n'est pas livrée.");
  const places = veille.agents.map(({ key }) => key);
  const plusRecente = { ...veille, version: veille.version + 1 };

  test("seulement une version plus récente, d'une fiche proposée, qui a encore l'une de leurs places", () => {
    expect(
      ficheDeLaMiseAJour([plusRecente], "veille", veille.version, places),
    ).toBe(plusRecente);
    // La même version, ou une plus ancienne : rien.
    expect(
      ficheDeLaMiseAJour([veille], "veille", veille.version, places),
    ).toBeNull();
    expect(
      ficheDeLaMiseAJour([veille], "veille", veille.version + 1, places),
    ).toBeNull();
    // Une fiche qui n'est pas proposée, ou une place qu'elle n'a plus.
    expect(ficheDeLaMiseAJour([], "veille", 0, places)).toBeNull();
    expect(
      ficheDeLaMiseAJour([plusRecente], "veille", 0, ["une-autre-place"]),
    ).toBeNull();
  });

  test("une fiche que l'écran tait (#93) n'est pas proposée comme mise à jour, même plus récente", () => {
    const admin = createCatalogueAdmin({
      database: {} as Database,
      catalogue: livre,
      paquet: [],
      reglesDEquipe: {
        async createTeamRules() {
          throw new Error("Rien ne s'écrit ici.");
        },
      },
    });
    const enAttente = Object.keys(FICHES_EN_ATTENTE);
    expect(enAttente.length).toBeGreaterThan(0);
    for (const id of enAttente) {
      const fiche = livre.fiches.find((candidate) => candidate.id === id);
      if (!fiche) throw new Error(`La fiche ${id} n'est pas livrée.`);
      const leursPlaces = fiche.agents.map(({ key }) => key);
      // Lue dans le catalogue entier, elle le serait : c'est l'écran qui la tait.
      expect(ficheDeLaMiseAJour(livre.fiches, id, 0, leursPlaces)).toBe(fiche);
      expect({
        id,
        proposee: ficheDeLaMiseAJour(admin.proposees(), id, 0, leursPlaces),
      }).toEqual({ id, proposee: null });
    }
    expect(admin.proposees().map(({ id }) => id)).toContain("veille");
  });
});

describe("le collègue livré, tel que l'origine le garde", () => {
  test("une ligne abîmée se lit vide, sans lever", () => {
    const vide = {
      name: "",
      title: "",
      roleDescription: "",
      avatarSeed: "",
      systemPrompt: "",
      skills: [],
      tools: [],
      actionRules: [],
      canAsk: [],
    };
    for (const abimee of [null, 42, "texte", [], {}])
      expect(lireLivre(abimee)).toEqual(vide);
    expect(
      lireLivre({
        name: "Veille",
        tools: ["searxng/web_search", 42],
        actionRules: [
          { toolRef: "messagerie/create_draft", behaviour: "ask" },
          { toolRef: "messagerie/send", behaviour: "allow" },
          "règle",
        ],
        canAsk: "synthese",
      }),
    ).toEqual({
      ...vide,
      name: "Veille",
      tools: ["searxng/web_search"],
      actionRules: [
        {
          toolRef: "messagerie/create_draft",
          effect: "*",
          scope: "*",
          behaviour: "ask",
        },
      ],
    });
  });
});

describe("le contenu livré d'une compétence (#901)", () => {
  test("un contenu incomplet ne compte pas, et une ligne d'avant #901 n'en a pas", () => {
    const entier = {
      title: "Synthèse",
      summary: "Résume.",
      instructions: "Écris court.",
      tools: ["searxng/web_search"],
    };
    expect(lireLivre({ skills: ["synthese"] }).skillContents).toBeUndefined();
    expect(
      lireLivre({
        skillContents: {
          entier,
          sansConsignes: { ...entier, instructions: undefined },
          sansOutils: { ...entier, tools: "searxng/web_search" },
          texte: "Écris court.",
        },
      }).skillContents,
    ).toEqual({ entier });
  });
});

describe("les routes de la mise à jour", () => {
  const appels: string[] = [];
  const faux = {
    async differentiel(installId: string) {
      appels.push(`differentiel ${installId}`);
      return installId === "inconnue" ? null : { installId };
    },
    async mettreAJour(installId: string) {
      appels.push(`mettreAJour ${installId}`);
      if (installId === "inconnue")
        throw new CatalogueRefus("catalogue.update_unknown", 404);
      if (installId === "changee")
        throw new CatalogueRefus("catalogue.update_changed", 409);
      if (installId === "non-confirmee")
        throw new CatalogueRefus("catalogue.update_unconfirmed", 409);
      return { installId };
    },
  } as unknown as CatalogueAdmin;

  function app(role: "admin" | "user") {
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = loadConfig(testEnvironment());
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: {
            id: `${role}-1`,
            email: `${role}@example.test`,
            name: role,
            image: null,
          },
        }),
      },
    } as unknown as Parameters<typeof createApp>[1];
    args[2] = {
      rolesForUser: async () => [role],
    } as unknown as Parameters<typeof createApp>[2];
    args[33] = { catalogue: faux } as unknown as Parameters<
      typeof createApp
    >[33];
    return createApp(...args);
  }

  const adresse = (installId: string) =>
    `http://localhost:3001/api/admin/catalogue/installations/${installId}/mise-a-jour`;
  const CONFIRMATION = {
    version: 2,
    empreinte: "a".repeat(64),
    choix: ["veille:title"],
    droits: ["veille mcp searxng/web_search"],
  };
  const poster = (role: "admin" | "user", installId: string, body: unknown) =>
    app(role).request(adresse(installId), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3001",
      },
      body: JSON.stringify(body),
    });

  test("une personne qui n'administre pas ne lit ni n'applique une mise à jour, et rien n'est appelé", async () => {
    appels.length = 0;
    const lecture = await app("user").request(adresse("i"));
    expect(lecture.status).toBe(403);
    expect(await lecture.json()).toMatchObject({ code: "auth.admin_only" });
    const application = await poster("user", "i", CONFIRMATION);
    expect(application.status).toBe(403);
    expect(await application.json()).toMatchObject({
      code: "auth.admin_only",
    });
    expect(appels).toEqual([]);
  });

  test("un administrateur lit et applique ; une mise à jour absente ou refusée porte son code", async () => {
    appels.length = 0;
    expect((await app("admin").request(adresse("i"))).status).toBe(200);
    const absente = await app("admin").request(adresse("inconnue"));
    expect(absente.status).toBe(404);
    expect(await absente.json()).toMatchObject({
      code: "catalogue.update_unknown",
    });
    expect((await poster("admin", "i", CONFIRMATION)).status).toBe(200);
    for (const [installId, status, code] of [
      ["inconnue", 404, "catalogue.update_unknown"],
      ["changee", 409, "catalogue.update_changed"],
      ["non-confirmee", 409, "catalogue.update_unconfirmed"],
    ] as const) {
      const refus = await poster("admin", installId, CONFIRMATION);
      expect({ installId, status: refus.status }).toEqual({
        installId,
        status,
      });
      expect(await refus.json()).toMatchObject({ code });
    }
    expect(appels).toEqual([
      "differentiel i",
      "differentiel inconnue",
      "mettreAJour i",
      "mettreAJour inconnue",
      "mettreAJour changee",
      "mettreAJour non-confirmee",
    ]);
  });

  test("une confirmation qui n'a pas sa forme est refusée avant la mise à jour", async () => {
    appels.length = 0;
    for (const body of [
      {},
      { version: 2, empreinte: "a".repeat(64), droits: [] },
      { version: 2, empreinte: "a".repeat(64), choix: [] },
      { version: 0, empreinte: "a".repeat(64), choix: [], droits: [] },
      { version: 2, empreinte: "pas-une-empreinte", choix: [], droits: [] },
      { ...CONFIRMATION, plus: true },
    ]) {
      const reponse = await poster("admin", "i", body);
      expect(reponse.status).toBe(400);
      expect(await reponse.json()).toMatchObject({ code: "request.invalid" });
    }
    expect(appels).toEqual([]);
  });
});
