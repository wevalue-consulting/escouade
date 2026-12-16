// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { loadServerConfig } from "../src/config";
import {
  catalogueEntry,
  closedEntryRefusal,
  gristDeploymentFor,
  gristFor,
  hostAdmissible,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import {
  gristForServices,
  gristOrganizationId,
} from "../src/plugins/grist-config";
import { testEnvironment } from "./support/environment";
import { startServer } from "./support/serveur-complet";

const finances = {
  service: "Finances",
  organisation: "finances",
  variableCle: "LASUITE_GRIST_CLE_FINANCES",
};
const rh = {
  service: "RH",
  organisation: "rh",
  variableCle: "LASUITE_GRIST_CLE_RH",
};
const commune = {
  organisation: "commun",
  variableCle: "LASUITE_GRIST_CLE_COMMUN",
};
const cleFinances = randomUUID();
const configuration = {
  LASUITE_GRIST_URL: "https://tableaux.example.test",
  OPENBOT_SERVICES: "Finances,RH",
  [finances.variableCle]: cleFinances,
  [rh.variableCle]: randomUUID(),
  [commune.variableCle]: randomUUID(),
};
const env = (
  definition: unknown,
  modifications: Record<string, string | undefined> = {},
) => ({
  ...configuration,
  LASUITE_GRIST_SERVICES: JSON.stringify(definition),
  ...modifications,
});
const principal =
  "Grist est activé sur une instance à services. Dans LASUITE_GRIST_SERVICES, associez chaque service à son organisation Grist et à sa variable de clé, ou déclarez une organisation commune.";
/** #1682 : le refus d'un nom d'organisation, comparé en entier. */
const nomRefuse =
  "Dans LASUITE_GRIST_SERVICES, chaque organisation doit être nommée comme dans /o/<nom>/ : lettres minuscules, chiffres et tirets, et ni current, ni un nombre, ni un site personnel (docs, docs-…), ni o-…, que Grist lit comme l'identifiant d'une organisation, peut-être celle d'un autre service.";

const erreurDeDemarrage = (valeurs: Record<string, string | undefined>) => {
  try {
    loadServerConfig(testEnvironment(valeurs));
  } catch (e) {
    if (e instanceof Error) return e.message;
    throw e;
  }
  throw new Error("Le serveur a accepté un classement Grist incorrect.");
};

test("le guide d'administration cite en entier les refus de démarrage d'un service sans organisation et d'un nom que Grist lit autrement", async () => {
  const guide = await Bun.file(
    new URL("../../docs/guide/administrateurs.md", import.meta.url),
  ).text();
  for (const refus of [principal, nomRefuse]) {
    expect(
      guide.split("\n").some((ligne) => ligne.trim() === `> ${refus}`),
    ).toBe(true);
  }
});

test("#1682 : le démarrage refuse o-…, second nom que Grist donne à l'organisation d'un autre service", () => {
  // Le banc du 16/12 : Finances → finances (id 3), Ressources humaines → o-3, chacun sa clé.
  // Accepté, ce réglage a fait lire le budget des finances avec la clé des RH.
  for (const definition of [
    { services: [finances, { ...rh, organisation: "o-3" }] },
    { services: [finances, { ...rh, organisation: "o-s3" }] },
    { services: [finances, rh], commune: { ...commune, organisation: "o-3" } },
    // Les autres noms que Grist lit autrement, et un nom hors de la règle : la même phrase.
    { services: [finances, { ...rh, organisation: "current" }] },
    { services: [finances, { ...rh, organisation: "3" }] },
    { services: [finances, { ...rh, organisation: "docs" }] },
    { services: [finances, { ...rh, organisation: "docs-7" }] },
    { services: [finances, { ...rh, organisation: "Ressources" }] },
  ]) {
    const valeurs = env(definition);
    expect(erreurDeDemarrage(valeurs)).toBe(nomRefuse);
    expect(gristDeploymentFor(valeurs)).toBeNull();
  }
  // « o- » ailleurs qu'en tête reste un nom.
  expect(
    loadServerConfig(
      testEnvironment(
        env({ services: [finances, { ...rh, organisation: "rh-o-3" }] }),
      ),
    ).services,
  ).toEqual(["Finances", "RH"]);
});

test("les comptes sont distincts et les organisations suivent l'ordre des services déclarés", () => {
  const valeurs = env({ services: [rh, finances], commune });
  const configurationLue = gristDeploymentFor(valeurs);
  if (configurationLue?.mode !== "services")
    throw new Error("Les organisations Grist devraient être configurées.");
  expect(gristFor(valeurs) === null).toBe(true);
  const accessibles = (services: string[]) =>
    gristForServices(configurationLue, services).map((g) => g.org);
  expect(accessibles(["RH", "Finances", "RH"])).toEqual([
    "finances",
    "rh",
    "commun",
  ]);
  expect(accessibles(["RH"])).toEqual(["rh", "commun"]);
  expect(accessibles([])).toEqual(["commun"]);
  const compte = configurationLue.services.get("Finances");
  if (!compte) throw new Error("Le compte des finances manque.");
  expect(compte.apiKey === cleFinances).toBe(true);
  expect(compte.keyVariable).toBe(finances.variableCle);
  const preuve = gristOrganizationId(compte);
  expect(preuve).toMatch(/^[a-f0-9]{64}$/);
  expect(gristOrganizationId({ ...compte, apiKey: randomUUID() })).toBe(preuve);
  expect(gristOrganizationId({ ...compte, org: "autre" })).not.toBe(preuve);
  const entree = catalogueEntry("grist");
  if (!entree) throw new Error("Grist manque au catalogue.");
  expect(closedEntryRefusal(entree, valeurs, "admin")).toBeNull();
  expect(resolveServerUrl("grist", undefined, valeurs)?.url).toBe(
    `${configuration.LASUITE_GRIST_URL}/api`,
  );
  expect(hostAdmissible(entree, configuration.LASUITE_GRIST_URL, valeurs)).toBe(
    true,
  );
});

test("le démarrage accepte chaque service couvert ou une organisation commune explicite", () => {
  for (const definition of [
    { services: [finances, rh] },
    { services: [], commune },
    { services: [finances], commune },
  ]) {
    expect(loadServerConfig(testEnvironment(env(definition))).services).toEqual(
      ["Finances", "RH"],
    );
  }
  // Sans l'adresse, sans correspondance ni ancien réglage, Grist reste désactivé.
  expect(
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: "Finances,RH" }))
      .services,
  ).toEqual(["Finances", "RH"]);
  const grist = catalogueEntry("grist");
  if (!grist) throw new Error("Grist manque au catalogue.");
  expect(
    closedEntryRefusal(grist, { OPENBOT_SERVICES: "Finances,RH" }, "admin"),
  ).toBe(
    "Grist est fermé. Pour activer Grist sur cette instance à services, renseignez LASUITE_GRIST_URL et LASUITE_GRIST_SERVICES.",
  );
  expect(
    loadServerConfig(
      testEnvironment({
        OPENBOT_SERVICES: "instance",
        LASUITE_GRIST_URL: configuration.LASUITE_GRIST_URL,
      }),
    ).services,
  ).toEqual([]);
});

test("le démarrage et le catalogue refusent les configurations ambiguës sans recopier une valeur de clé", () => {
  const complet = { services: [finances, rh] };
  const erreur = erreurDeDemarrage;
  expect(erreur({ ...configuration })).toBe(principal);
  expect(erreur(env({ services: [rh] }))).toBe(principal);
  const echecs = [
    env(complet, { LASUITE_GRIST_API_KEY: cleFinances }),
    env(complet, { LASUITE_GRIST_ORG: "historique" }),
    env(complet, { OPENBOT_SERVICES: "instance" }),
    env(complet, { LASUITE_GRIST_SERVICES: cleFinances }),
    env(complet, { LASUITE_GRIST_URL: "https://tableaux.example.test/chemin" }),
    env(complet, { LASUITE_GRIST_URL: "" }),
    env(complet, { [finances.variableCle]: "" }),
    env(complet, { [finances.variableCle]: "cle invalide" }),
    env(complet, { [finances.variableCle]: configuration[rh.variableCle] }),
    env({ services: [rh, finances, finances] }),
    env({ services: [rh, { ...finances, service: "Autre" }] }),
    env({ services: [finances, { ...rh, organisation: "finances" }] }),
    env({ services: [finances, { ...rh, variableCle: finances.variableCle }] }),
    env({
      services: [finances],
      commune: { ...commune, organisation: "finances" },
    }),
    env({
      services: [finances],
      commune: { ...commune, variableCle: finances.variableCle },
    }),
    env({ services: [rh, { ...finances, variableCle: "AUTRE_VARIABLE" }] }),
    env({ services: [rh, { ...finances, organisation: "current" }] }),
    env({ services: [rh, { ...finances, cle: cleFinances }] }),
    env({ services: [rh, finances], commune: null }),
  ];
  const entree = catalogueEntry("grist");
  if (!entree) throw new Error("Grist manque au catalogue.");
  for (const valeur of echecs) {
    const message = erreur(valeur);
    expect(message.length > 0 && !message.includes(cleFinances)).toBe(true);
    const affichageAdmin = closedEntryRefusal(entree, valeur, "admin");
    expect(
      Boolean(affichageAdmin) && !affichageAdmin?.includes(cleFinances),
    ).toBe(true);
    expect(gristDeploymentFor(valeur) === null).toBe(true);
    expect(resolveServerUrl("grist", undefined, valeur) === null).toBe(true);
  }
});

test("le serveur complet refuse le service non couvert avant la première connexion", async () => {
  const echec = await startServer({
    databaseUrl: "postgres://127.0.0.1:9/aucune",
    modelPort: 9,
    extraEnv: {
      OPENBOT_SERVICES: "Finances,RH",
      LASUITE_GRIST_URL: configuration.LASUITE_GRIST_URL,
      LASUITE_GRIST_SERVICES: JSON.stringify({ services: [finances] }),
      [finances.variableCle]: cleFinances,
    },
  }).then(
    async (serveur) => {
      await serveur.stop();
      return "";
    },
    (err: unknown) => (err instanceof Error ? err.message : ""),
  );
  expect(echec.includes(principal)).toBe(true);
  expect(echec.includes(cleFinances)).toBe(false);
}, 70_000);
