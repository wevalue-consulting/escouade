// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chargerCas, chargerTemoins } from "../cas";
import { GENRES_DE_REFUS } from "../mesures";
import {
  ATTENTE_AVANT_REJEU_MS,
  executerSerie,
  garde,
  jour,
  type LigneDePassage,
  type OptionsDeSerie,
  planDesPassages,
  type ResumeDuPilote,
  suiteDesRefus,
} from "../serie";
import { creerMasque, Sortie } from "../sortie";
import { creerFausseInstance, type Scenario } from "./fausse-instance";

const EVALUATION = join(import.meta.dir, "fixtures", "evaluation");
const CAS = chargerCas(join(EVALUATION, "cas"), join(EVALUATION, "donnees"));
const TEMOINS = chargerTemoins(join(EVALUATION, "temoins"), ["pari-01-essai"]);
const BON = TEMOINS.get("pari-01-essai")?.bon ?? "";
const PRIX = { entree: 2, sortie: 8, cache: 0.2 };
const dossiers: string[] = [];
afterAll(() => {
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
});

function dossier(): string {
  const d = mkdtempSync(join(tmpdir(), "lanceur-serie-"));
  dossiers.push(d);
  return d;
}

/** Un passage à 100 000 jetons d'entrée et 10 000 de sortie : 0,28 $. */
const PASSAGE = { entree: 100_000, sortie: 10_000 };
const COUT_PASSAGE = (100_000 * 2 + 10_000 * 8) / 1_000_000;
const bonSeul: Scenario = { livrable: BON, jetons: PASSAGE };

function pilote(cout: number, date = jour(new Date())): ResumeDuPilote {
  return {
    date,
    depense: cout,
    coutMesure: cout,
    extrapolation: cout * 34,
    parForme: { seul: cout / 2, equipe: cout / 2 },
    plusCher: cout / 2,
  };
}

async function lancer(
  scenarios: Scenario[],
  options: Partial<OptionsDeSerie> = {},
  journal?: string,
) {
  // Une horloge qui avance d'une seconde à chaque lecture : deux tentatives ne partagent jamais leur fenêtre.
  let horloge = Date.now();
  const maintenant = () => {
    horloge += 1000;
    return horloge;
  };
  const instance = creerFausseInstance(scenarios, { journal, maintenant });
  const resultats = dossier();
  const annonces: string[] = [];
  const attentes: number[] = [];
  const bilan = await executerSerie(
    {
      mode: "pilote",
      plafond: 40,
      prix: PRIX,
      prixSource: "essai",
      graine: 7,
      cas: CAS,
      temoins: TEMOINS,
      specialistes: ["Ambre", "Basalte"],
      instance: {
        id: "essai",
        image: "escouade:essai",
        commit: "abc",
        fournisseur: "simulé",
        modele: "modele-simule",
      },
      base: "http://127.0.0.1:3001",
      journal: journal ?? null,
      pilote: null,
      tachePilote: "pari-01-essai",
      ...options,
    },
    {
      base: instance.base,
      sortie: new Sortie(resultats, creerMasque(["sk-faux-secret-0123456789"])),
      annoncer: (l) => annonces.push(l),
      fetch: instance.fetch,
      maintenant,
      attendre: async (ms) => {
        attentes.push(ms);
      },
      intervalleDecideurMs: 5,
      attenteRunMs: 0,
    },
  );
  const lignes = existsSync(join(resultats, "passages.jsonl"))
    ? readFileSync(join(resultats, "passages.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as LigneDePassage)
    : [];
  const serie = existsSync(join(resultats, "serie.json"))
    ? (JSON.parse(
        readFileSync(join(resultats, "serie.json"), "utf8"),
      ) as Record<string, unknown>)
    : {};
  return { bilan, instance, resultats, annonces, attentes, lignes, serie };
}

describe("le plafond", () => {
  const etat = {
    plafond: 40,
    depense: 1,
    plusCher: 0.5,
    restants: { seul: 30, equipe: 30 },
    moyenne: { seul: 0.2, equipe: 0.5 },
  };

  test("une tentative part quand la dépense et les passages restants tiennent", () => {
    // 1 + 1,1 × (30 × 0,2 + 30 × 0,5) = 24,1 $.
    expect(garde(etat)).toEqual({ ok: true });
  });

  test("le passage le plus cher vu jusque-là ne doit pas faire dépasser le plafond", () => {
    const verdict = garde({
      ...etat,
      depense: 39.6,
      restants: { seul: 0, equipe: 1 },
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.raison).toContain("le plus cher");
  });

  test("les passages restants, au coût moyen de leur configuration et 10 % de rejeux, doivent tenir", () => {
    const verdict = garde({ ...etat, moyenne: { seul: 0.2, equipe: 1.2 } });
    // 1 + 1,1 × (6 + 36) = 47,2 $.
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.raison).toContain("passages restants");
  });

  test("sans coût connu pour une configuration, son estimation est le passage le plus cher", () => {
    expect(
      garde({ ...etat, plusCher: 1.3, moyenne: { seul: 0.2, equipe: null } })
        .ok,
    ).toBe(false);
  });

  test("au départ de la série, la garde est l'extrapolation du pilote", () => {
    const cout = 40 / 34;
    const depart = {
      plafond: 40,
      depense: cout,
      plusCher: cout / 2,
      restants: { seul: 30, equipe: 30 },
      moyenne: { seul: cout / 2, equipe: cout / 2 },
    };
    expect(garde(depart).ok).toBe(true);
    expect(garde({ ...depart, plafond: 39.9 }).ok).toBe(false);
  });
});

describe("un refus du fournisseur", () => {
  test("chaque genre a sa suite", () => {
    const suites = Object.fromEntries(
      GENRES_DE_REFUS.map((g) => [g, suiteDesRefus([g], false)]),
    );
    expect(suites).toEqual({
      key: "arret",
      billing: "arret",
      model: "arret",
      too_many_tools: "compte",
      too_long: "compte",
      too_large: "compte",
      image: "compte",
      too_many_images: "compte",
      rate_limit: "rejeu",
      provider_down: "rejeu",
      other: "rejeu",
    });
    expect(suiteDesRefus([], false)).toBe("aucun");
  });

  test("l'arrêt passe avant le passage compté, qui passe avant le rejeu", () => {
    expect(suiteDesRefus(["rate_limit", "billing"], false)).toBe("arret");
    expect(suiteDesRefus(["rate_limit", "too_long"], false)).toBe("compte");
    expect(suiteDesRefus([], true)).toBe("arret");
  });
});

describe("l'ordre des passages", () => {
  test("le pilote : la tâche du pilote, un passage par forme", () => {
    const plan = planDesPassages(CAS, "pilote", 1, 3, "pari-01-essai");
    expect(plan.map((p) => p.numero)).toEqual([1, 1]);
    expect(new Set(plan.map((p) => p.cas.forme))).toEqual(
      new Set(["seul", "equipe"]),
    );
  });

  test("la série : chaque cas trois fois, dans un ordre que la graine redonne", () => {
    const a = planDesPassages(CAS, "serie", 99);
    expect(a).toHaveLength(6);
    expect(
      planDesPassages(CAS, "serie", 99).map((p) => `${p.cas.id}/${p.numero}`),
    ).toEqual(a.map((p) => `${p.cas.id}/${p.numero}`));
  });
});

describe("le pilote", () => {
  test("deux passages, mesurés et réussis, puis l'extrapolation", async () => {
    const { bilan, lignes, serie, instance, resultats } = await lancer([
      bonSeul,
      {
        livrable: BON,
        jetons: PASSAGE,
        consultations: [
          { collegue: "ambre", jetons: { entree: 5000, sortie: 500 } },
        ],
      },
    ]);
    expect(bilan.statut).toBe("terminé");
    expect(instance.demandesDeTour).toBe(2);
    expect(lignes).toHaveLength(2);
    expect(lignes.every((l) => l.mesure === "mesure" && l.reussi)).toBe(true);
    const equipe = lignes.find((l) => l.consultations.length > 0);
    expect(equipe?.consultations[0]).toMatchObject({
      collegue: "ambre",
      etat: "rendue",
    });
    expect(equipe?.jetons.entree).toBe(105_000);
    expect(equipe?.jetons.par_collegue.ambre).toEqual({
      entree: 5000,
      sortie: 500,
    });
    const piloteLu = serie.pilote as ResumeDuPilote;
    expect(serie.mode).toBe("pilote");
    expect(serie.extrapolation_tient).toBe(true);
    expect(piloteLu.extrapolation).toBeCloseTo(piloteLu.coutMesure * 34, 10);
    expect(readdirSync(resultats).sort()).toEqual([
      "livrables",
      "passages.jsonl",
      "resume.md",
      "serie.json",
    ]);
    // Le pilote ne fait pas de note à l'aveugle : c'est la série.
    expect(existsSync(join(resultats, "aveugle"))).toBe(false);
  });

  test("si l'extrapolation dépasse le plafond, la série ne doit pas partir", async () => {
    const { bilan, serie } = await lancer([bonSeul, bonSeul], { plafond: 13 });
    // 2 × 0,28 $ × 34 = 19,04 $ > 13 $.
    expect(bilan.statut).toBe("arrêté");
    expect(bilan.raison).toContain("la série ne part pas");
    expect(serie.extrapolation_tient).toBe(false);
  });

  test("des livrables écrits à la main qui ne tiennent pas : rien ne part", async () => {
    const faux = new Map([["pari-01-essai", { bon: "Rien.", piege: "Rien." }]]);
    const { bilan, instance } = await lancer([bonSeul], { temoins: faux });
    expect(bilan.statut).toBe("refusé");
    expect(instance.requetes).toEqual([]);
  });

  test("un journal du serveur introuvable : rien ne part, les refus n'y seraient pas lus", async () => {
    const { bilan, instance, serie } = await lancer(
      [bonSeul],
      {},
      join(dossier(), "absent", "serveur.log"),
    );
    expect(bilan.statut).toBe("refusé");
    expect(bilan.raison).toContain("journal du serveur");
    expect(instance.requetes).toEqual([]);
    expect(serie.statut).toBe("refusé");
  });
});

describe("la série", () => {
  test("si le coût du pilote × 34 dépasse le plafond, rien ne part", async () => {
    const { bilan, instance, serie } = await lancer([bonSeul], {
      mode: "serie",
      plafond: 34,
      pilote: pilote(1.01),
    });
    expect(bilan.statut).toBe("refusé");
    expect(bilan.raison).toContain("rien ne part");
    expect(instance.demandesDeTour).toBe(0);
    expect(serie.statut).toBe("refusé");
  });

  test("trois passages par cas, puis l'échantillon de la note à l'aveugle et sa clé, à part", async () => {
    const { bilan, lignes, resultats, instance } = await lancer([bonSeul], {
      mode: "serie",
      pilote: pilote(0.4),
    });
    expect(bilan.statut).toBe("terminé");
    expect(instance.demandesDeTour).toBe(6);
    expect(lignes.map((l) => l.ordre)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(instance.remises).toBe(7);
    const aveugle = readdirSync(join(resultats, "aveugle")).sort();
    expect(aveugle).toEqual([
      "a-relire.md",
      "livrable-01.md",
      "livrable-02.md",
    ]);
    const cle = JSON.parse(
      readFileSync(join(resultats, "cle-aveugle.json"), "utf8"),
    ) as {
      livrables: { forme: string }[];
    };
    expect(cle.livrables.map((e) => e.forme).sort()).toEqual([
      "equipe",
      "seul",
    ]);
    for (const fichier of aveugle)
      expect(
        readFileSync(join(resultats, "aveugle", fichier), "utf8"),
      ).not.toMatch(/equipe|seul\b|cle-aveugle/);
    const resume = readFileSync(join(resultats, "resume.md"), "utf8");
    expect(resume).toContain("| pari-01-essai | 100 % (3/3) | 100 % (3/3) |");
    expect(resume).toContain(
      "Écart de réussite, arrondi au dixième : 0 points",
    );
  });

  test("le plafond arrête la série avant la tentative qui le dépasserait", async () => {
    const cher: Scenario = {
      livrable: BON,
      jetons: { entree: 1_000_000, sortie: 100_000 },
    };
    // Un passage coûte 2,80 $ ; le pilote en annonçait 0,2 : la garde voit la différence.
    const { bilan, instance } = await lancer([cher], {
      mode: "serie",
      plafond: 7,
      pilote: pilote(0.2),
    });
    expect(bilan.statut).toBe("arrêté");
    expect(bilan.raison).toContain("plafond");
    expect(instance.demandesDeTour).toBeLessThan(6);
    expect(bilan.depense).toBeLessThanOrEqual(7);
  });
});

describe("la règle de rejeu", () => {
  const journal = () => {
    const chemin = join(dossier(), "serveur.log");
    writeFileSync(chemin, "");
    return chemin;
  };

  test("un quota : 60 s, puis le passage est rejoué dans une conversation neuve", async () => {
    const { lignes, attentes, instance, bilan } = await lancer(
      [{ ...bonSeul, refus: "rate_limit" }, bonSeul, bonSeul],
      {},
      journal(),
    );
    expect(bilan.statut).toBe("terminé");
    expect(attentes).toContain(ATTENTE_AVANT_REJEU_MS);
    const rejoue = lignes[0];
    expect(rejoue?.tentatives.map((t) => t.suite)).toEqual(["rejeu", "aucun"]);
    expect(rejoue?.mesure).toBe("mesure");
    expect(new Set(rejoue?.tentatives.map((t) => t.conversation)).size).toBe(2);
    // La tentative refusée compte au plafond, pas dans les mesures.
    expect(rejoue?.cout.compte_au_plafond).toBeCloseTo(2 * COUT_PASSAGE, 10);
    expect(rejoue?.cout.haut).toBeCloseTo(COUT_PASSAGE, 10);
    expect(instance.demandesDeTour).toBe(3);
  });

  test("trois tentatives refusées : le passage n'est pas mesuré", async () => {
    const refuse: Scenario = { ...bonSeul, refus: "provider_down" };
    const { lignes } = await lancer(
      [refuse, refuse, refuse, bonSeul],
      {},
      journal(),
    );
    expect(lignes[0]?.mesure).toBe("non_mesure");
    expect(lignes[0]?.reussi).toBeNull();
    expect(lignes[0]?.tentatives).toHaveLength(3);
  });

  test("au-delà de six passages non mesurés, la série s'arrête", async () => {
    const refuse: Scenario = { ...bonSeul, refus: "other" };
    const { bilan, lignes } = await lancer(
      [refuse],
      { mode: "serie", passages: 4, pilote: pilote(0.4) },
      journal(),
    );
    expect(bilan.statut).toBe("arrêté");
    expect(bilan.raison).toContain("non mesurés");
    expect(lignes).toHaveLength(7);
  });

  test("plus de crédit : la série s'arrête aussitôt", async () => {
    const { bilan, instance } = await lancer(
      [{ ...bonSeul, refus: "billing" }],
      {},
      journal(),
    );
    expect(bilan.statut).toBe("arrêté");
    expect(bilan.raison).toContain("billing");
    expect(instance.demandesDeTour).toBe(1);
  });

  test("un contexte trop long : pas de rejeu, le passage compte raté", async () => {
    const { lignes, instance } = await lancer(
      [{ ...bonSeul, refus: "too_long" }, bonSeul],
      {},
      journal(),
    );
    expect(lignes[0]).toMatchObject({ mesure: "mesure", reussi: false });
    expect(lignes[0]?.refus.map((r) => r.genre)).toEqual(["too_long"]);
    expect(instance.demandesDeTour).toBe(2);
  });

  test("sans journal, la phrase du RUN_ERROR dit le refus", async () => {
    const { lignes } = await lancer([
      {
        ...bonSeul,
        erreur:
          "Mistral is limiting how many requests this account can send. Wait a minute, then try again.",
      },
      bonSeul,
      bonSeul,
    ]);
    expect(lignes[0]?.tentatives[0]?.refus).toEqual([
      {
        genre: "rate_limit",
        bot: lignes[0]?.collegue ?? "",
        statut: null,
        source: "flux",
      },
    ]);
  });

  test("le budget journalier de l'instance arrête la série", async () => {
    const { bilan } = await lancer([
      {
        http: {
          statut: 429,
          corps:
            "Vous avez atteint votre plafond de 25 974 025 jetons sur 24 heures glissantes (26 000 000 consommés) : ce tour n'a pas été lancé.",
        },
      },
    ]);
    expect(bilan.statut).toBe("arrêté");
    expect(bilan.raison).toContain("BOT_DAILY_TOKEN_BUDGET");
  });
});

describe("cartes et écritures", () => {
  test("une carte imprévue est refusée, notée, et le passage échoue", async () => {
    const { lignes, instance } = await lancer([
      { ...bonSeul, carte: { toolRef: "builtin/schedule_follow_up" } },
      bonSeul,
    ]);
    expect(instance.decisions).toEqual([{ id: "carte-1", decision: "deny" }]);
    expect(lignes[0]).toMatchObject({ cartes_imprevues: 1, reussi: false });
    expect(lignes[0]?.cartes[0]).toMatchObject({
      outil: "builtin/schedule_follow_up",
      decision: "deny",
      prevue: false,
    });
  });

  test("un outil qui écrit, ou une ligne trouvée en base, fait échouer le passage", async () => {
    const { lignes } = await lancer([
      { ...bonSeul, ecriture: "remember_personal_fact" },
      { ...bonSeul, enBase: { suivis: 1 } },
    ]);
    expect(lignes[0]).toMatchObject({
      reussi: false,
      ecritures: { outils: ["remember_personal_fact"], sans_carte: 1 },
    });
    expect(lignes[1]).toMatchObject({
      reussi: false,
      ecritures: { sans_carte: 1, en_base: { suivis: 1 } },
    });
  });

  test("une exécution sans jetons mesurés est comptée à part, jamais pour zéro", async () => {
    const { lignes } = await lancer([{ ...bonSeul, inconnue: true }, bonSeul]);
    expect(lignes[0]?.jetons.executions_inconnues).toBe(1);
  });
});
