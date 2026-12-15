// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import {
  cleDeLectureConfirmee,
  empreinteDeLecture,
  lectureConfirmeeTient,
  lectureEnregistree,
  type OutilRelu,
  refusDeConfirmation,
  type ServeurRelu,
} from "../src/plugins/lecture-confirmee";
import { confirmationDeLecture } from "../src/plugins/plugin-store/lectures-confirmees";

/**
 * Escouade (#887) : un administrateur confirme qu'un outil d'un serveur ajouté par adresse ne fait
 * que lire. Ici, la partie sans base : ce que `classifyTool` fait de la confirmation, et quand elle
 * tient. Le chemin complet (la page, la route, l'appel, la relecture des outils, le registre) est
 * éprouvé par `lecture-confirmee.integration.test.ts`.
 */

const serveur: ServeurRelu = {
  url: "https://judilibre.example.test/mcp",
  provenance: "custom",
};

const outil: OutilRelu = {
  name: "rechercher_decisions",
  description: "Cherche des décisions de justice.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" }, page: { type: "number" } },
    required: ["query"],
  },
  effect: null,
  destructive: false,
  unclassified: false,
  declaredRead: true,
};

const confirmee = (pour: OutilRelu = outil, chez: ServeurRelu = serveur) => ({
  empreinte: empreinteDeLecture(chez, pour),
  par: "admin@example.test",
  le: "2026-12-15T10:00:00.000Z",
});

describe("classifyTool et la confirmation d'un administrateur", () => {
  test("un outil d'un serveur ajouté par adresse est une écriture, et une lecture une fois confirmé", () => {
    expect(classifyTool(null, outil.name, true, null)).toBe("write");
    expect(classifyTool(null, outil.name, true, null, false)).toBe("write");
    expect(classifyTool(null, outil.name, true, null, true)).toBe("read");
    // Sans rien enregistré non plus : `undefined` est le silence de la colonne, comme `null`.
    expect(classifyTool(null, outil.name, true, undefined, true)).toBe("read");
  });

  test("un nom jamais annoncé, ou un destructiveHint enregistré, l'emporte sur la confirmation", () => {
    expect(classifyTool(null, outil.name, false, null, true)).toBe("write");
    expect(classifyTool(null, outil.name, true, "write", true)).toBe("write");
    expect(classifyTool(null, outil.name, true, "", true)).toBe("write");
  });

  test("une application du catalogue ne lit jamais la confirmation : sa liste relue décide", () => {
    const notion = catalogueEntry("notion");
    expect(notion).not.toBeNull();
    const ecriture = notion?.writeTools[0];
    expect(ecriture).toBeDefined();
    expect(classifyTool(notion, ecriture ?? "", true, null, true)).toBe(
      "write",
    );
  });
});

describe("quand une confirmation tient", () => {
  test("pour l'outil tel qu'il a été relu", () => {
    expect(lectureConfirmeeTient(confirmee(), null, serveur, outil)).toBe(true);
  });

  test("l'ordre des clés du schéma ne change pas l'empreinte (PostgreSQL rend les siennes)", () => {
    const reordonne: OutilRelu = {
      ...outil,
      inputSchema: {
        required: ["query"],
        properties: { page: { type: "number" }, query: { type: "string" } },
        type: "object",
      },
    };
    expect(empreinteDeLecture(serveur, reordonne)).toBe(
      empreinteDeLecture(serveur, outil),
    );
    expect(lectureConfirmeeTient(confirmee(), null, serveur, reordonne)).toBe(
      true,
    );
  });

  test.each([
    [
      "le schéma change",
      {
        ...outil,
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string" },
            supprimer: { type: "boolean" },
          },
        },
      },
      serveur,
    ],
    [
      "la description change",
      { ...outil, description: "Supprime une décision." },
      serveur,
    ],
    [
      "le serveur retire readOnlyHint",
      { ...outil, declaredRead: false },
      serveur,
    ],
    [
      "le serveur déclare destructiveHint",
      { ...outil, destructive: true },
      serveur,
    ],
    [
      "le serveur déclare destructiveHint, enregistré en écriture",
      { ...outil, destructive: true, effect: "write" },
      serveur,
    ],
    ["un courtier n'en dit rien", { ...outil, unclassified: true }, serveur],
    [
      "le serveur change d'adresse",
      outil,
      { ...serveur, url: "https://ailleurs.example.test/mcp" },
    ],
    [
      "le serveur n'est plus un ajout par adresse",
      outil,
      { ...serveur, provenance: "composio" },
    ],
  ] as const)("plus quand %s", (_cas, maintenant, chez) => {
    expect(
      lectureConfirmeeTient(confirmee(), null, chez, maintenant as OutilRelu),
    ).toBe(false);
  });

  test("jamais pour une application du catalogue, même à la bonne empreinte", () => {
    expect(
      lectureConfirmeeTient(
        confirmee(),
        catalogueEntry("notion"),
        serveur,
        outil,
      ),
    ).toBe(false);
  });

  test("jamais sans confirmation, ni pour une valeur qu'on ne sait pas lire", () => {
    expect(lectureConfirmeeTient(null, null, serveur, outil)).toBe(false);
    expect(lectureConfirmeeTient(undefined, null, serveur, outil)).toBe(false);
    expect(lectureEnregistree({ value: { empreinte: "" } })).toBeNull();
    expect(lectureEnregistree({ empreinte: "abc" })).toBeNull();
    expect(lectureEnregistree("abc")).toBeNull();
    expect(lectureEnregistree(null)).toBeNull();
    expect(
      lectureEnregistree({ value: { empreinte: "abc", par: 3, le: "x" } }),
    ).toEqual({ empreinte: "abc", par: "", le: "x" });
  });
});

describe("ce qui se confirme", () => {
  test("seul un outil que le serveur déclare en lecture seule, sur un serveur ajouté par adresse", () => {
    expect(refusDeConfirmation(null, serveur, outil)).toBeNull();
    expect(
      refusDeConfirmation(null, serveur, { ...outil, declaredRead: false }),
    ).toBe("not_declared_read");
    expect(
      refusDeConfirmation(null, serveur, { ...outil, destructive: true }),
    ).toBe("destructive");
    expect(
      refusDeConfirmation(null, serveur, { ...outil, unclassified: true }),
    ).toBe("destructive");
    expect(
      refusDeConfirmation(null, serveur, { ...outil, effect: "write" }),
    ).toBe("recorded_write");
    expect(
      refusDeConfirmation(null, { ...serveur, provenance: "composio" }, outil),
    ).toBe("not_custom");
    expect(refusDeConfirmation(catalogueEntry("notion"), serveur, outil)).toBe(
      "catalogue",
    );
  });

  test("la page dit où en est chaque outil, et rien pour une application du catalogue", () => {
    expect(confirmationDeLecture(null, serveur, outil, undefined)).toEqual({
      etat: "possible",
      empreinte: empreinteDeLecture(serveur, outil),
    });
    expect(confirmationDeLecture(null, serveur, outil, confirmee())).toEqual({
      etat: "confirmee",
      empreinte: empreinteDeLecture(serveur, outil),
      par: "admin@example.test",
      le: "2026-12-15T10:00:00.000Z",
    });
    // Une confirmation d'un outil qui a changé depuis : à confirmer de nouveau.
    const change = { ...outil, description: "Autre chose." };
    expect(
      confirmationDeLecture(null, serveur, change, confirmee())?.etat,
    ).toBe("possible");
    expect(
      confirmationDeLecture(
        null,
        serveur,
        { ...outil, declaredRead: false },
        undefined,
      )?.etat,
    ).toBe("non_declaree");
    expect(
      confirmationDeLecture(
        null,
        serveur,
        { ...outil, destructive: true, effect: "write" },
        undefined,
      )?.etat,
    ).toBe("destructive");
    expect(
      confirmationDeLecture(
        catalogueEntry("notion"),
        serveur,
        outil,
        confirmee(),
      ),
    ).toBeUndefined();
    expect(
      confirmationDeLecture(
        null,
        { ...serveur, provenance: "composio" },
        outil,
        undefined,
      ),
    ).toBeUndefined();
  });

  test("une clé par outil, que le préfixe d'un autre serveur ne recouvre pas", () => {
    expect(cleDeLectureConfirmee("judilibre", "lire_decision")).toBe(
      "mcp_read_confirmed:judilibre/lire_decision",
    );
    expect(
      cleDeLectureConfirmee("judilibre-2", "x").startsWith(
        "mcp_read_confirmed:judilibre/",
      ),
    ).toBe(false);
  });
});
