// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, expect, test } from "bun:test";
import {
  callTool,
  GRIST_REFUSALS,
  prepareWrite,
  refusalBeforeApproval,
} from "../src/plugins/grist";
import { gristOrganizationId } from "../src/plugins/grist-config";

const origine = "https://grist.example.invalid";
const url = `${origine}/api`;
const organisation = "service-un";
const commune = "partage";
const variable = "LASUITE_GRIST_CLE_SERVICE_UN";
const cleCommune = "LASUITE_GRIST_CLE_PARTAGE";
const env = {
  OPENBOT_SERVICES: "Service un",
  LASUITE_GRIST_URL: origine,
  LASUITE_GRIST_SERVICES: JSON.stringify({
    services: [{ service: "Service un", organisation, variableCle: variable }],
    commune: { organisation: commune, variableCle: cleCommune },
  }),
  [variable]: crypto.randomUUID(),
  [cleCommune]: crypto.randomUUID(),
};
const transportReel = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = transportReel;
});

function inventaire() {
  const traces: string[] = [];
  let documentPresent = true;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const requete = new Request(input, init);
      const adresse = new URL(requete.url);
      const chemin = adresse.pathname;
      const compte =
        requete.headers.get("authorization") === `Bearer ${env[variable]}`
          ? organisation
          : requete.headers.get("authorization") === `Bearer ${env[cleCommune]}`
            ? commune
            : null;
      if (!compte || adresse.origin !== origine)
        throw new Error("Compte ou adresse inattendue.");
      traces.push(`${compte} ${requete.method} ${chemin}`);
      if (chemin === `/api/orgs/${compte}/workspaces`) {
        return Response.json([
          {
            name: "Exercices",
            docs:
              compte === organisation && documentPresent
                ? [{ id: "Exercice", name: "Exercice" }]
                : [],
          },
        ]);
      }
      if (compte === organisation) {
        if (chemin === `/api/orgs/${compte}`) return Response.json({ id: 12 });
        if (chemin === "/api/docs/Exercice")
          return Response.json({
            id: "Exercice",
            access: "editors",
            workspace: { id: 2, org: { id: 12 } },
          });
        if (chemin === "/api/docs/Exercice/tables")
          return Response.json({
            tables: [
              {
                id: "Liste",
                fields: { tableRef: 1 },
                columns: [
                  {
                    id: "Objet",
                    fields: {
                      colRef: 2,
                      type: "Text",
                      isFormula: false,
                      formula: "",
                    },
                  },
                ],
              },
            ],
          });
        if (
          chemin === "/api/docs/Exercice/tables/Liste/records" &&
          requete.method === "GET"
        )
          return Response.json({
            records: [{ id: 1, fields: { Objet: "Initial" } }],
          });
        if (
          chemin === "/api/docs/Exercice/tables/Liste/records" &&
          requete.method === "POST"
        )
          return Response.json({ records: [{ id: 1 }] });
      }
      throw new Error("Chemin inattendu sur le faux Grist.");
    },
    { preconnect: transportReel.preconnect },
  );
  return {
    traces,
    retirerDocument: () => {
      documentPresent = false;
    },
  };
}

test("les organisations de l'inventaire sont nommées et sa preuve désigne leur origine", async () => {
  const { traces } = inventaire();
  const result = await callTool(
    { url, gristServices: ["Service un"] },
    "list_documents",
    {},
    env,
  );
  expect(result.text).toContain(
    `Organisations Grist : ${organisation}, ${commune}`,
  );
  const preuve = (org: string) =>
    gristOrganizationId({ org, origin: origine, apiUrl: url, apiKey: "" });
  expect(result.gristOrganizations).toEqual([
    preuve(organisation),
    preuve(commune),
  ]);
  expect(traces).toEqual([
    `${organisation} GET /api/orgs/${organisation}/workspaces`,
    `${commune} GET /api/orgs/${commune}/workspaces`,
  ]);
});

test("l'organisation commune demande une personne identifiée par la porte", async () => {
  const { traces } = inventaire();
  await expect(callTool({ url }, "list_documents", {}, env)).rejects.toThrow(
    "Le périmètre Grist de cette personne est indisponible.",
  );
  expect(traces).toEqual([]);
  const result = await callTool(
    { url, gristServices: [] },
    "list_documents",
    {},
    env,
  );
  expect(result.text).toContain(`Organisation Grist ${commune}`);
  expect(traces).toEqual([`${commune} GET /api/orgs/${commune}/workspaces`]);
});

test("l'écriture vérifie l'inventaire avant la carte et de nouveau à l'exécution", async () => {
  const { traces, retirerDocument } = inventaire();
  const args = {
    docId: "Exercice",
    tableId: "Liste",
    columns: ["Objet"],
    rows: [["Essai"]],
  };
  const connexion = { url, gristServices: ["Service un"] };
  expect(
    await refusalBeforeApproval("add_records", args, env, 1000, connexion),
  ).toBeNull();
  const lectures = [
    `${organisation} GET /api/orgs/${organisation}/workspaces`,
    `${organisation} GET /api/orgs/${organisation}`,
    `${organisation} GET /api/docs/Exercice`,
    `${organisation} GET /api/docs/Exercice/tables`,
  ];
  expect(traces).toEqual(lectures);
  traces.length = 0;
  await expect(callTool(connexion, "add_records", args, env)).rejects.toThrow(
    "Impossible de confirmer les droits",
  );
  expect(traces).toEqual(lectures);
  traces.length = 0;
  const succes = await callTool(
    { ...connexion, reloadGristServices: async () => ["Service un"] },
    "add_records",
    args,
    env,
  );
  expect(succes.isError).toBe(false);
  expect(traces).toEqual([
    ...lectures,
    `${organisation} POST /api/docs/Exercice/tables/Liste/records`,
  ]);
  retirerDocument();
  traces.length = 0;
  await expect(callTool(connexion, "add_records", args, env)).rejects.toThrow(
    GRIST_REFUSALS.outsideSpace(),
  );
  expect(traces).toEqual([
    `${organisation} GET /api/orgs/${organisation}/workspaces`,
    `${commune} GET /api/orgs/${commune}/workspaces`,
  ]);
});

test("#1191 : une réponse tardive de l'annuaire ne débloque pas l'écriture", async () => {
  const { traces } = inventaire();
  const directory = Promise.withResolvers<string[]>();
  const args = {
    docId: "Exercice",
    tableId: "Liste",
    columns: ["Objet"],
    rows: [["Essai"]],
  };
  await expect(
    callTool(
      {
        url,
        gristServices: ["Service un"],
        reloadGristServices: () => directory.promise,
      },
      "add_records",
      args,
      env,
      100,
    ),
  ).rejects.toThrow("Impossible de confirmer les droits");
  directory.resolve(["Service un"]);
  await Bun.sleep(0);
  expect(traces.at(-1)).toContain("GET /api/docs/Exercice/tables");
  expect(traces.some((trace) => trace.includes("POST"))).toBe(false);
});

test("une mise à jour en attente perd son accès quand le service ou le document est retiré", async () => {
  const { traces, retirerDocument } = inventaire();
  const connexion = { url, gristServices: ["Service un"] };
  const carte = await prepareWrite(
    "update_records",
    {
      docId: "Exercice",
      tableId: "Liste",
      columns: ["Objet"],
      updates: [{ id: 1, values: ["Révisé"] }],
    },
    env,
    1000,
    connexion,
  );
  if (!carte || typeof carte === "string" || !("args" in carte))
    throw new Error("La carte Grist manque.");
  expect(carte.organizationId).toBe(
    gristOrganizationId({
      org: organisation,
      origin: origine,
      apiUrl: url,
      apiKey: "",
    }),
  );
  expect(carte.args).not.toHaveProperty("organizationId");
  traces.length = 0;
  await expect(
    callTool({ url, gristServices: [] }, "update_records", carte.args, env),
  ).rejects.toThrow(GRIST_REFUSALS.outsideSpace());
  expect(traces).toEqual([`${commune} GET /api/orgs/${commune}/workspaces`]);
  retirerDocument();
  traces.length = 0;
  await expect(
    callTool(connexion, "update_records", carte.args, env),
  ).rejects.toThrow(GRIST_REFUSALS.outsideSpace());
  expect(traces).toEqual([
    `${organisation} GET /api/orgs/${organisation}/workspaces`,
    `${commune} GET /api/orgs/${commune}/workspaces`,
  ]);
});

test("les diagnostics du mode services nomment les réglages de l'organisation concernée", async () => {
  for (const [status, reglage] of [
    [401, variable],
    [403, "LASUITE_GRIST_SERVICES"],
  ] as const) {
    globalThis.fetch = Object.assign(
      async () => new Response(null, { status }),
      { preconnect: transportReel.preconnect },
    );
    const result = await callTool(
      { url, gristServices: ["Service un"] },
      "list_documents",
      {},
      env,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain(reglage);
  }
});
