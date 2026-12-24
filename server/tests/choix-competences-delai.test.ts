// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import type { RuntimeModel } from "../src/copilot";
import { createModelCatalogue } from "../src/model-catalogue";
import {
  SELECTION_FLOOR,
  type SelectableSkill,
  selectTools,
} from "../src/plugins/selection";
import {
  createSkillChooser,
  SKILL_CHOICE_PAUSE_MS,
  SKILL_CHOICE_TIMEOUT_MS,
  SkillChoicePausedError,
} from "../src/routing/model";

/*
 * Escouade (#1801) : la personne n'attend plus dix secondes à chaque message un choix de compétences qui
 * n'arrive pas. Un faux modèle tient la place du vrai : ces tests prouvent la borne, le repli, la pause et
 * ce qui part dans la requête. Ils ne disent rien de la vitesse d'un vrai modèle.
 */

const LISTE = (await Bun.file(
  `${import.meta.dir}/fixtures/model-listings/mistral-models.json`,
).json()) as unknown;
const CHOIX = '{"skills": ["veille"]}';

type Demande = { model?: string; reasoning_effort?: string };
let demandes: Demande[] = [];
/** Ce que fait le faux modèle : répondre, se taire, ou répondre en erreur. */
let repondre: (demande: Demande) => Response | Promise<Response>;
const lent = () => new Promise<Response>(() => undefined);
const rapide = () =>
  Response.json({ choices: [{ message: { content: CHOIX } }] });

const faux = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  fetch: async (requete) => {
    const demande = (await requete.json()) as Demande;
    demandes.push(demande);
    return repondre(demande);
  },
});

const adresseDAvant = process.env.OPENAI_BASE_URL;
let avertissements: ReturnType<typeof spyOn>;
beforeAll(() => {
  process.env.OPENAI_BASE_URL = `${faux.url.href}v1`;
});
afterAll(() => {
  if (adresseDAvant === undefined) delete process.env.OPENAI_BASE_URL;
  else process.env.OPENAI_BASE_URL = adresseDAvant;
  faux.stop(true);
});
beforeEach(() => {
  demandes = [];
  repondre = rapide;
  avertissements = spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => avertissements.mockRestore());

const GLM: RuntimeModel = { provider: "openai", defaultModel: "zai-glm-5-4" };
const cle = async () => "cle-factice";
const DELAI = 60;

const OUTILS = Array.from({ length: SELECTION_FLOOR + 2 }, (_, rang) => ({
  ref: `app/outil_${rang}`,
}));
const COMPETENCES: SelectableSkill[] = [
  { slug: "veille", title: "Veille", summary: "", tools: ["app/outil_0"] },
  { slug: "agenda", title: "Agenda", summary: "", tools: ["app/outil_1"] },
];
const trier = (
  choose: ReturnType<typeof createSkillChooser>,
  signal?: AbortSignal,
) =>
  selectTools({
    tools: OUTILS,
    skills: COMPETENCES,
    text: "Rédigez ici le courriel.",
    choose,
    signal,
  });

describe("#1801 : le délai de la passe", () => {
  test("cinq secondes, la moitié de l'attente d'avant", () => {
    expect(SKILL_CHOICE_TIMEOUT_MS).toBe(5_000);
  });

  test("au-delà du délai, tout reste offert et le tour part", async () => {
    repondre = lent;
    const debut = performance.now();
    const choix = await trier(
      createSkillChooser(GLM, cle, { timeoutMs: DELAI }),
    );
    // Très en dessous des dix secondes d'avant, avec de la marge pour une machine chargée.
    expect(performance.now() - debut).toBeLessThan(3_000);
    expect(choix.reason).toBe("unavailable");
    expect(choix.offered).toEqual(OUTILS);
  });

  test("le niveau refusé puis la reprise tiennent dans un seul délai", async () => {
    repondre = (demande) =>
      demande.reasoning_effort ? new Response("", { status: 400 }) : lent();
    const choisir = createSkillChooser(GLM, cle, {
      timeoutMs: DELAI,
      effort: () => "low",
    });
    const debut = performance.now();
    await expect(choisir("?")).rejects.toThrow();
    expect(performance.now() - debut).toBeLessThan(3_000);
    expect(demandes).toHaveLength(2);
  });

  test("un modèle qui répond à temps trie comme avant", async () => {
    const choix = await trier(createSkillChooser(GLM, cle));
    expect(choix.reason).toBe("selected");
    expect(choix.skills).toEqual(["veille"]);
    expect(choix.offered.map((outil) => outil.ref)).not.toContain(
      "app/outil_1",
    );
  });
});

describe("#1801 : la pause après des délais dépassés", () => {
  let heure = 0;
  const chooser = () =>
    createSkillChooser(GLM, cle, { timeoutMs: DELAI, now: () => heure });
  beforeEach(() => {
    heure = 1_000_000;
  });

  test("après deux de suite, le modèle n'est plus appelé et tout reste offert", async () => {
    repondre = lent;
    const choisir = chooser();
    await trier(choisir);
    await trier(choisir);
    expect(demandes).toHaveLength(2);

    repondre = rapide;
    const choix = await trier(choisir);
    expect(demandes).toHaveLength(2);
    expect(choix.reason).toBe("unavailable");
    expect(choix.offered).toEqual(OUTILS);
    await expect(choisir("?")).rejects.toBeInstanceOf(SkillChoicePausedError);
    const lignes = avertissements.mock.calls.map(([ligne]: unknown[]) =>
      String(ligne),
    );
    expect(
      lignes.filter((ligne: string) => ligne.includes("tool-selection-paused")),
    ).toHaveLength(1);
  });

  test("à la fin de la pause, un essai réussi rend le tri à tous", async () => {
    repondre = lent;
    const choisir = chooser();
    await trier(choisir);
    await trier(choisir);
    repondre = rapide;
    heure += SKILL_CHOICE_PAUSE_MS - 1;
    expect((await trier(choisir)).reason).toBe("unavailable");
    heure += 1;
    expect((await trier(choisir)).reason).toBe("selected");
    // Le compte repart de zéro : un seul délai dépassé ne remet pas la passe en pause.
    repondre = lent;
    await trier(choisir);
    repondre = rapide;
    expect((await trier(choisir)).reason).toBe("selected");
  });

  test("l'essai d'après la pause est seul : les autres messages ne l'attendent pas", async () => {
    repondre = lent;
    const choisir = chooser();
    await trier(choisir);
    await trier(choisir);
    heure += SKILL_CHOICE_PAUSE_MS;
    const essai = choisir("?").catch((erreur: unknown) => erreur);
    await expect(choisir("?")).rejects.toBeInstanceOf(SkillChoicePausedError);
    expect(await essai).not.toBeInstanceOf(SkillChoicePausedError);
    expect(demandes).toHaveLength(3);
    // L'essai a dépassé son délai : une nouvelle pause entière commence.
    heure += SKILL_CHOICE_PAUSE_MS - 1;
    await expect(choisir("?")).rejects.toBeInstanceOf(SkillChoicePausedError);
  });

  test("une réponse à temps entre deux délais dépassés remet le compte à zéro", async () => {
    const choisir = chooser();
    for (const suite of [lent, rapide, lent, rapide]) {
      repondre = suite;
      await trier(choisir);
    }
    expect(demandes).toHaveLength(4);
  });

  test("une erreur rendue à temps ne met pas la passe en pause", async () => {
    repondre = () => new Response("", { status: 500 });
    const choisir = chooser();
    for (let fois = 0; fois < 4; fois += 1) await trier(choisir);
    expect(demandes).toHaveLength(4);
  });

  test("un message arrêté par la personne ne compte pas comme un délai dépassé", async () => {
    repondre = lent;
    const choisir = chooser();
    for (let fois = 0; fois < 3; fois += 1) {
      const arret = new AbortController();
      const tour = trier(choisir, arret.signal);
      arret.abort();
      await expect(tour).rejects.toThrow();
    }
    repondre = rapide;
    expect((await trier(choisir)).reason).toBe("selected");
  });
});

describe("#1801 : la réflexion demandée pour cette passe", () => {
  const catalogue = (defaultModel: string) =>
    createModelCatalogue({
      model: { provider: "openai", defaultModel },
      apiKey: cle,
      environment: { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
      fetch: (async () => Response.json(LISTE)) as unknown as typeof fetch,
      capabilitiesUrl: null,
      log: () => undefined,
    });

  test("le niveau le plus bas de la liste, pour un modèle qui raisonne sans réglage", async () => {
    const liste = catalogue("zai-glm-5-4");
    // Pas encore lue : rien n'est demandé, et rien n'attend.
    expect(liste.niveauLePlusBas("zai-glm-5-4")).toBeUndefined();
    await liste.refresh();
    expect(liste.niveauLePlusBas("zai-glm-5-4")).toBe("low");
    expect(liste.niveauLePlusBas("mistral-large-4-0")).toBe("low");
    // Il ne raisonne que si on le lui demande : on ne lui demande rien.
    expect(liste.niveauLePlusBas("mistral-small-2603")).toBeUndefined();
    // Hors du registre des essais.
    expect(liste.niveauLePlusBas("zai-glm-5-3")).toBeUndefined();
    // La personne ne voit toujours aucun de ces niveaux (#1837).
    expect(await liste.effortsFor("zai-glm-5-4")).toEqual([]);
  });

  test("il part dans la requête, et rien ne part sans lui", async () => {
    const liste = catalogue("zai-glm-5-4");
    const choisir = createSkillChooser(GLM, cle, {
      effort: () => liste.niveauLePlusBas(GLM.defaultModel),
    });
    await choisir("?");
    await liste.refresh();
    await choisir("?");
    expect(demandes.map((demande) => demande.reasoning_effort)).toEqual([
      undefined,
      "low",
    ]);
    expect(demandes[0]).not.toHaveProperty("reasoning_effort");
  });

  test("un hôte qui le refuse répond quand même, et ne le reçoit plus", async () => {
    repondre = (demande) =>
      demande.reasoning_effort ? new Response("", { status: 400 }) : rapide();
    const choisir = createSkillChooser(GLM, cle, { effort: () => "low" });
    expect(await choisir("?")).toBe(CHOIX);
    expect(await choisir("?")).toBe(CHOIX);
    expect(demandes.map((demande) => demande.reasoning_effort)).toEqual([
      "low",
      undefined,
      undefined,
    ]);
  });

  test("le serveur branche la passe sur la liste des modèles", async () => {
    const index = await Bun.file(`${import.meta.dir}/../src/index.ts`).text();
    expect(index).toContain(
      "effort: () => modelCatalogue.niveauLePlusBas(runtimeModel.defaultModel)",
    );
  });
});
