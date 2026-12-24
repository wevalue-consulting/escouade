// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { cataloguePourAccueil } from "../src/accueil/catalogue";
import { createAccueil } from "../src/accueil/propositions";
import { CATALOGUE_LIVRE, chargerCatalogue } from "../src/catalogue/fiches";

const { fiches } = await chargerCatalogue(CATALOGUE_LIVRE);
const personne = { id: "alice", role: "user" as const };
function fiche(id: string) {
  const trouvee = fiches.find((f) => f.id === id);
  if (!trouvee) throw Error(id);
  return structuredClone(trouvee);
}

function profil(id: string, name: string) {
  return {
    id,
    name,
    avatarSeed: id,
    roleDescription: name,
    systemOwned: false,
  };
}

test("Veille installée avant son homonyme du paquet, chaque sujet garde sa propre tâche", async () => {
  const veille = fiche("veille");
  const suggestion = veille.agents[0].starterSuggestions[0];
  const ligne = {
    installId: "a",
    entryId: veille.id,
    memberKey: "veille",
    version: veille.version,
    agentId: "installe",
  };
  const accueil = createAccueil({
    paquet: [
      {
        id: "general-assistant",
        starterSuggestions: [
          { title: "Découvrir", message: "Découvrir", tools: [] },
        ],
      },
      { id: "veille", starterSuggestions: [suggestion] },
      {
        id: "autre",
        starterSuggestions: [
          { title: "Résumer", message: "Résumer", tools: [] },
        ],
      },
    ],
    collegues: async () => [
      {
        ...profil("installe", "Veille"),
        catalogue: { entryId: "veille", ficheInstructions: "confidentiel" },
      },
      profil("veille", "Veille"),
      profil("autre", "Autre"),
      profil("general-assistant", "Assistant général"),
    ],
    connexions: async () => new Set(),
    accesAuCoffre: async () => false,
    serveurs: async () => [],
    catalogue: cataloguePourAccueil({
      catalogue: { fiches, ecartees: [] },
      installations: async (ids) => {
        expect(ids).toEqual(["installe"]);
        return [ligne];
      },
      enPause: async () => false,
      equipes: {
        equipe: async () => {
          throw Error("Pas de consultation");
        },
      },
    }),
  });
  const a = await accueil.pour(personne);
  expect(a.cible).toBe("general-assistant");
  expect(a.collegues.at(-1)).toEqual({
    id: "installe",
    name: "Veille",
    roleDescription: "Veille",
    avatarSeed: "installe",
    catalogue: true,
  });
  expect(a.propositions.map((p) => p.agentId)).toEqual([
    "general-assistant",
    "installe",
    "autre",
  ]);
  expect(
    a.retenues
      .filter((p) => p.title === suggestion.title)
      .map((p) => p.agentId),
  ).toEqual(["veille", "installe"]);
  expect(a.depart).toContain("installe");
  ligne.version++;
  const ancienne = await accueil.pour(personne);
  expect(ancienne.retenues.map((p) => p.agentId)).not.toContain("installe");
  expect(ancienne.propositions.map((p) => p.agentId)).toContain("veille");
});

function equipe() {
  // La vraie fiche Grist est en attente de #93. Copie fictive pour tester les mêmes lectures.
  const essai = fiche("equipe-subventions");
  essai.id = "essai";
  const [coordination, suivi] = essai.agents;
  const lignes = essai.agents.map((m) => ({
    agentId: `id-${m.key}`,
    memberKey: m.key,
    entryId: essai.id,
    installId: "a",
    version: essai.version,
  }));
  const [porteur, lecteur] = lignes;
  const outils = coordination.starterSuggestions[0].tools.map((ref) => ({
    ref,
    reviewedRead: true,
    grantedTo: [lecteur.agentId],
  }));
  const options = {
    visible: true,
    droit: true,
    pause: false,
    distant: false,
    service: true,
  };
  const accueil = createAccueil({
    paquet: [],
    collegues: async () =>
      lignes
        .filter((l) => l !== lecteur || options.visible)
        .map((l) => ({
          ...profil(l.agentId, l.memberKey),
          catalogue: { entryId: l.entryId },
        })),
    serveurs: async () => [
      {
        id: "grist",
        hasCredential: false,
        ownCredential: false,
        tools: outils,
      },
    ],
    connexions: async () => new Set(),
    accesAuCoffre: async () => false,
    ouverte: () => true,
    sourceOuverte: async (actorId, serveur) =>
      actorId === personne.id && serveur === "grist" && options.service,
    catalogue: cataloguePourAccueil({
      catalogue: { fiches: [essai, ...fiches], ecartees: [] },
      installations: async () => lignes,
      enPause: async (_, id) => id === lecteur.agentId && options.pause,
      equipes: {
        equipe: async (actorId, id) => ({
          chef: { id, name: "Coordination", integre: true },
          membres:
            actorId === personne.id && id === porteur.agentId && options.droit
              ? [
                  {
                    id: lecteur.agentId,
                    name: "Suivi",
                    role: "Suivi",
                    enPause: options.pause,
                    distant: options.distant,
                  },
                ]
              : [],
        }),
      },
    }),
  });
  const propose = async () =>
    (await accueil.pour(personne)).retenues.some(
      (p) =>
        p.agentId === porteur.agentId &&
        p.title === "Faire le point sur les dossiers",
    );
  return {
    accueil,
    propose,
    coordination,
    suivi,
    lecteur,
    porteur,
    outils,
    options,
    lignes,
  };
}

test("les trois lectures sont accordées au suivi de cette installation, jamais empruntées à Coordination", async () => {
  const { accueil, propose, lecteur, porteur, outils } = equipe();
  const a = await accueil.pour(personne);
  expect(a.propositions[0]?.agentId).toBe(porteur.agentId);
  expect(a.propositions[0]?.title).toBe("Faire le point sur les dossiers");
  outils[1].grantedTo = [porteur.agentId, "homonyme"];
  expect(await propose()).toBe(false);
  outils[1].grantedTo = [lecteur.agentId];
  expect(await propose()).toBe(true);
  outils[1].reviewedRead = false;
  expect(await propose()).toBe(false);
});

test("droit bot retiré, lecteur masqué, distant ou en pause, service inaccessible", async () => {
  const { propose, options } = equipe();
  for (const refus of [
    { droit: false },
    { visible: false },
    { distant: true },
    { pause: true },
    { service: false },
  ]) {
    const avant = { ...options };
    Object.assign(options, refus);
    expect(await propose()).toBe(false);
    Object.assign(options, avant);
    expect(await propose()).toBe(true);
  }
});

test("une autre installation, une autre version ou un autre lecteur ne remplacent pas le lecteur déclaré", async () => {
  const { propose, lecteur, coordination, suivi } = equipe();
  lecteur.installId = "b";
  expect(await propose()).toBe(false);
  lecteur.installId = "a";
  lecteur.version++;
  expect(await propose()).toBe(false);
  lecteur.version--;
  coordination.applications = suivi.applications;
  expect(await propose()).toBe(false);
  coordination.applications = [];
  coordination.canAsk = [];
  expect(await propose()).toBe(false);
});

test("une écriture annoncée par erreur comme lecture reste exclue", async () => {
  const { propose, coordination, outils, lecteur } = equipe();
  coordination.starterSuggestions[0].tools = ["grist/add_records"];
  outils.push({
    ref: "grist/add_records",
    reviewedRead: true,
    grantedTo: [lecteur.agentId],
  });
  expect(await propose()).toBe(false);
});

test("les fiches de Grist en attente de #93 restent absentes", async () => {
  const { accueil, lignes } = equipe();
  for (const ligne of lignes) ligne.entryId = "equipe-subventions";
  expect((await accueil.pour(personne)).collegues).toEqual([]);
});
