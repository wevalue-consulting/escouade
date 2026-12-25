// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, beforeEach, expect, test } from "bun:test";
import { CAPABILITY_ACTIVITY } from "../../server/src/admin/capability-changes";
import {
  CAPABILITIES,
  CAPABILITY_LABELS,
} from "../../server/src/admin/capabilities";
import { subjectText } from "../src/components/audit/audit-cells";
import {
  type CapabilityPreview,
  capabilityChangesPreviewQueryOptions,
} from "../src/lib/capability-changes/queries";
import {
  type EnterpriseOverview,
  enterpriseOverviewQueryOptions,
} from "../src/lib/enterprise/queries";
import {
  AUTORISATIONS_FR,
  capabilityTitle,
  capabilityUse,
  capabilityWords,
} from "../src/lib/enterprise/capability-words";
import { type Locale, locale, setLocale } from "../src/lib/i18n";

/** #2240 : la page Autorisations montrait les mots anglais du serveur. */

let before: Locale;
beforeEach(() => {
  before = locale();
  setLocale("fr");
});
afterEach(() => setLocale(before));

const envoyee = (capability: (typeof CAPABILITIES)[number]) => ({
  capability,
  ...CAPABILITY_LABELS[capability],
});

test("chaque autorisation du serveur a son nom et sa description en français", () => {
  expect(Object.keys(AUTORISATIONS_FR).sort()).toEqual(
    [...CAPABILITIES].sort(),
  );
  const noms = CAPABILITIES.map((capability) => {
    const anglais = CAPABILITY_LABELS[capability];
    const mots = capabilityWords(envoyee(capability));
    expect(mots.title).not.toBe(anglais.title);
    expect(mots.description).not.toBe(anglais.description);
    expect(`${mots.title} ${mots.description}`).not.toMatch(
      /\b(Bots?|cloud|people|may)\b/i,
    );
    return mots.title;
  });
  expect(new Set(noms).size).toBe(CAPABILITIES.length);
});

test("l'interface anglaise garde les mots du serveur", () => {
  setLocale("en");
  for (const capability of CAPABILITIES)
    expect(capabilityWords(envoyee(capability))).toEqual(envoyee(capability));
});

test("une autorisation inconnue de l'interface garde le nom du serveur", () => {
  expect(capabilityTitle("nouvelle", "New one")).toBe("New one");
  expect(capabilityTitle("constructor", "New one")).toBe("New one");
});

test("ce que compte l'aperçu d'un changement se dit en français, pour chaque autorisation", () => {
  for (const capability of CAPABILITIES) {
    const compte = CAPABILITY_ACTIVITY[capability]?.counts;
    if (compte === undefined) {
      expect(AUTORISATIONS_FR[capability].utilisation).toBeNull();
      continue;
    }
    const mots = capabilityUse(capability, compte);
    expect(mots).not.toBe(compte);
    expect(mots).not.toMatch(/\b(Bots?|cloud|their|own)\b/i);
    setLocale("en");
    expect(capabilityUse(capability, compte)).toBe(compte);
    setLocale("fr");
  }
});

test("la page lit les autorisations en français, et s'appelle comme le menu", async () => {
  const fetchDAvant = global.fetch;
  global.fetch = Object.assign(
    async () =>
      Response.json({
        capabilities: CAPABILITIES.map((capability) => ({
          ...envoyee(capability),
          default: true,
          organization: null,
          roles: {},
          groups: {},
        })),
      }),
    { preconnect: fetchDAvant.preconnect },
  );
  try {
    const { queryFn } = enterpriseOverviewQueryOptions();
    const lue = await (queryFn as () => Promise<EnterpriseOverview>)();
    expect(lue.capabilities.map(({ title }) => title)).toEqual(
      CAPABILITIES.map((capability) => AUTORISATIONS_FR[capability].title),
    );
  } finally {
    global.fetch = fetchDAvant;
  }
  for (const page of ["permissions", "permissions_.describe", "index"])
    expect(
      await Bun.file(
        new URL(`../src/routes/_authed/admin/${page}.tsx`, import.meta.url),
      ).text(),
    ).toContain('t("Autorisations", "Permissions")');
});

test("le registre nomme l'autorisation en français, les lignes d'avant aussi", () => {
  const ligne = (payload: Record<string, unknown>) =>
    subjectText({
      id: "1",
      actorUserId: "admin-1",
      initiatorKind: "person",
      initiatorId: "admin-1",
      eventType: "capability.changed",
      targetType: "capability",
      targetId: "useBots",
      createdAt: "2026-12-24T10:00:00.000Z",
      payload: { capability: "useBots", scopeKind: "organization", ...payload },
    });
  expect(ligne({ title: "Use Bots" })).toBe(
    "Utiliser les collègues IA · Tout le monde",
  );
  expect(ligne({})).toBe("Utiliser les collègues IA · Tout le monde");
});

test("l'aperçu d'un changement nomme les autorisations en français", async () => {
  const fetchDAvant = global.fetch;
  const reponse = { allowed: true, decidedBy: "default", scopeId: "" };
  global.fetch = Object.assign(
    async () =>
      Response.json({
        check: { ok: true },
        people: [
          {
            id: "p1",
            capabilities: [
              {
                capability: "localComputer",
                title: "Local computer access",
                before: reponse,
                after: { ...reponse, allowed: false },
                activity: {
                  what: "actions on their own computer",
                  count: 2,
                  more: false,
                  recent: [],
                },
              },
            ],
          },
        ],
        activity: {
          days: 30,
          unmapped: [{ capability: "teamBots", title: "Team Bots" }],
        },
      }),
    { preconnect: fetchDAvant.preconnect },
  );
  try {
    const { queryFn } = capabilityChangesPreviewQueryOptions([]);
    const apercu = await (queryFn as () => Promise<CapabilityPreview>)();
    const ligne = apercu.people[0]?.capabilities[0];
    expect(ligne?.title).toBe("Ordinateur de la personne");
    expect(ligne?.activity?.what).toBe(
      "actions sur l'ordinateur de la personne",
    );
    expect(apercu.activity.unmapped[0]?.title).toBe("Partage avec l'équipe");
  } finally {
    global.fetch = fetchDAvant;
  }
});
