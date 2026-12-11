// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { bilan, demandes, plan } from "../budget-demandes";

function simulation() {
  const cadre = plan(2);
  return {
    ...cadre,
    origine: "simulation",
    tarifs: [{ entree: 5, sortie: 10, cache: 1 }, null],
    passages: cadre.passages.map((p) => ({
      ...p,
      duree_ms: [2500, 1000, 3000][p.repetition - 1],
      attente_humaine_ms: p.repetition === 1 ? 2000 : 0,
      premiere_reponse_ms: 400,
      appels_outils: 2,
      appels_modele: 3,
      consultations: 1,
      reprises: 0,
      erreurs: 0,
      entree: p.reglage * 100,
      sortie: 100,
      cache: 50,
      raisonnement: 90,
      resultat_ok: true,
      sources_ok: true,
      validations_ok: true,
    })),
  };
}

describe("Trois demandes sur les mêmes pièces (#1045)", () => {
  test("trois blocs équilibrés et rejouables, sans résultat prérempli", () => {
    const cadre = plan(2);
    expect(plan(2)).toEqual(cadre);
    expect(cadre.origine).toBeNull();
    expect(cadre.passages).toHaveLength(18);
    for (const n of [1, 2, 3]) {
      const bloc = cadre.passages.filter((p) => p.repetition === n);
      expect(new Set(bloc.map((p) => p.cas + p.reglage)).size).toBe(6);
    }
    expect(() => bilan(cadre)).toThrow();
    expect(() => bilan({ ...cadre, origine: "essai" })).toThrow();
    for (const n of [0, -1, 1.5, 9, Number.NaN])
      expect(() => plan(n)).toThrow();
    expect(demandes.lot.match(/^Pièce /gm)).toHaveLength(20);
    expect(demandes.lot).toContain("Pièce 7, dossier non renseigné");
    expect(demandes.lot).toContain(
      "Pièce 16, dossier 0056, mention déjà présente",
    );
    expect(demandes.reunion).toContain("[CR3] Bilatérale Horizon");
  });

  test("durée active par demande, entrée et sortie sans recompter le cache ni le raisonnement", () => {
    const r = bilan(simulation());
    expect(r.origine).toBe("simulation");
    expect(r.comparaisons).toHaveLength(6);
    for (const c of r.comparaisons) {
      expect(c.duree_ms).toEqual({
        connus: 3,
        min: 1000,
        mediane: 2500,
        max: 3000,
      });
      expect(c.actif_ms).toEqual({
        connus: 3,
        min: 500,
        mediane: 1000,
        max: 3000,
      });
      expect(c.jetons.mediane).toBe(c.reglage === 1 ? 200 : 300);
      expect(c.cout_usd.mediane).toBe(c.reglage === 1 ? 0.0013 : undefined);
      expect(c.reussis).toBe(3);
    }
  });

  test("un passage partiel ou sans réponse reste au dénominateur, sans médiane biaisée", () => {
    const jeu = simulation();
    const p = jeu.passages.find((p) => p.cas === "semaine" && p.reglage === 1)!;
    Object.assign(p, {
      sources_ok: false,
      validations_ok: false,
      erreurs: 2,
      premiere_reponse_ms: null,
      entree: null,
      cache: null,
      appels_modele: null,
    });
    const [semaine] = bilan(jeu).comparaisons;
    expect(semaine).toMatchObject({
      cas: "semaine",
      reglage: 1,
      reussis: 2,
      passages: 3,
      defauts_sources: 1,
      defauts_validation: 1,
    });
    expect(semaine.erreurs.max).toBe(2);
    for (const mesure of [
      semaine.jetons,
      semaine.cout_usd,
      semaine.appels_modele,
      semaine.premiere_reponse_ms,
    ])
      expect(mesure).toEqual({ connus: 2 });
  });

  test("un cache inconnu compte à tarif plein et le bilan le dit", () => {
    const jeu = simulation();
    for (const p of jeu.passages) Object.assign(p, { cache: null });
    const [semaine] = bilan(jeu).comparaisons;
    expect(semaine.cout_usd.mediane).toBe(0.0015);
    expect(semaine.couts_sans_remise).toBe(3);
  });

  test("refuse les doublons, les impasses, les champs libres et les mesures incohérentes", () => {
    const jeu = simulation();
    expect(() => bilan({ ...jeu, origine: "indéterminée" })).toThrow();
    expect(() => bilan({ ...jeu, passages: jeu.passages.slice(1) })).toThrow();
    expect(() =>
      bilan({ ...jeu, tarifs: [{ entree: 1, sortie: 2, cache: 3 }, null] }),
    ).toThrow();
    for (const erreur of [
      jeu.passages[1],
      { texte: "à ne pas recopier" },
      { resultat_ok: "oui" },
      { attente_humaine_ms: 4000 },
      { premiere_reponse_ms: 4000 },
      { appels_outils: -1 },
      { cache: 201 },
      { raisonnement: 101 },
      { entree: 0.5 },
      { sortie: Number.MAX_SAFE_INTEGER },
    ]) {
      const mauvais = simulation();
      Object.assign(mauvais.passages[0], erreur);
      expect(() => bilan(mauvais)).toThrow("Passage 1 invalide");
    }
  });

  test("la commande traite le JSON sur l'entrée standard et ne recopie jamais un relevé refusé", () => {
    const lancer = (texte: string) =>
      Bun.spawnSync({
        cmd: [
          process.execPath,
          `${import.meta.dir}/../budget-demandes.ts`,
          "--bilan",
        ],
        stdin: Buffer.from(texte),
        stdout: "pipe",
        stderr: "pipe",
      });
    const jeu = simulation();
    const simulationLue = lancer(JSON.stringify(jeu));
    expect(simulationLue.exitCode).toBe(0);
    expect(JSON.parse(simulationLue.stdout.toString())).toEqual(bilan(jeu));
    for (const contenu of [
      '{"nom":"personne-fictive"',
      JSON.stringify({ ...jeu, nom: "personne-fictive" }),
    ]) {
      const refuse = lancer(contenu);
      expect(refuse.exitCode).toBe(2);
      expect(refuse.stdout.toString()).toBe("");
      expect(refuse.stderr.toString()).not.toContain("personne-fictive");
    }
  });
});
