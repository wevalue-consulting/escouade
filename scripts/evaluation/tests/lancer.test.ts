// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chargerTemoins } from "../cas";
import { baseDeLInstance, main, type Outils } from "../lancer";
import { creerFausseInstance, type Scenario } from "./fausse-instance";

const EVALUATION = join(import.meta.dir, "fixtures", "evaluation");
const BON =
  chargerTemoins(join(EVALUATION, "temoins"), ["pari-01-essai"]).get(
    "pari-01-essai",
  )?.bon ?? "";

/** De faux secrets, posés dans l'environnement du lanceur. Aucun ne doit apparaître nulle part. */
const CLE = "sk-faux-secret-0123456789abcdef";
const MOT_DE_PASSE = "mdp-faux-secret-42";
const CHIFFREMENT = "Q2hpZmZyZW1lbnQtZmF1eC1zZWNyZXQtMDEyMzQ1Njc4OQ==";
const SECRETS = [CLE, MOT_DE_PASSE, CHIFFREMENT];

const ENVIRONNEMENT = {
  DATABASE_URL: `postgres://evaluation:${MOT_DE_PASSE}@escouade-eval-essai-pg:5432/evaluation`,
  EVALUATION_INSTANCE: "escouade-eval-essai",
  EVALUATION_FOURNISSEUR: "simulé",
  EVALUATION_MODELE: "modele-simule",
  EVALUATION_IMAGE: "escouade:essai",
  EVALUATION_COMMIT: "abc1234",
  OPENAI_API_KEY: CLE,
  KEY_ENCRYPTION_KEY: CHIFFREMENT,
};

const dossiers: string[] = [];
afterAll(() => {
  for (const d of dossiers) rmSync(d, { recursive: true, force: true });
});
function dossier(): string {
  const d = mkdtempSync(join(tmpdir(), "lanceur-main-"));
  dossiers.push(d);
  return d;
}

/** Tous les fichiers d'un dossier, sous-dossiers compris. */
function fichiers(racine: string): string[] {
  if (!existsSync(racine)) return [];
  return readdirSync(racine).flatMap((nom) => {
    const chemin = join(racine, nom);
    return statSync(chemin).isDirectory() ? fichiers(chemin) : [chemin];
  });
}

async function lancer(
  argv: string[],
  scenarios: Scenario[] = [],
  options: {
    environnement?: Record<string, string>;
    journal?: string;
    outils?: Outils;
  } = {},
) {
  let horloge = Date.now();
  const maintenant = () => {
    horloge += 1000;
    return horloge;
  };
  const instance = creerFausseInstance(scenarios, {
    journal: options.journal,
    maintenant,
  });
  const sortie: string[] = [];
  const erreur: string[] = [];
  const adresses: string[] = [];
  const code = await main(
    ["--evaluation", EVALUATION, ...argv],
    {
      ...ENVIRONNEMENT,
      ...(options.journal ? { EVALUATION_JOURNAL: options.journal } : {}),
      ...options.environnement,
    },
    { sortie: (l) => sortie.push(l), erreur: (l) => erreur.push(l) },
    {
      base: (adresse) => {
        adresses.push(adresse);
        return instance.base;
      },
      fetch: instance.fetch,
      maintenant,
      attendre: async () => {},
      intervalleDecideurMs: 5,
      attenteRunMs: 0,
      ...options.outils,
    },
  );
  return { code, sortie, erreur, instance, adresses };
}

const PILOTE = [
  "--pilote",
  "--plafond",
  "40",
  "--prix",
  "2,8,0.2",
  "--prix-source",
  "essai, 2026-12-05",
  "--tache-pilote",
  "pari-01-essai",
  "--graine",
  "7",
];
const bon: Scenario = {
  livrable: BON,
  jetons: { entree: 100_000, sortie: 10_000 },
};

describe("les secrets", () => {
  test("un faux secret de l'environnement n'apparaît dans aucune sortie ni aucun fichier de résultats", async () => {
    const resultats = join(dossier(), "pilote");
    const journal = join(dossier(), "serveur.log");
    writeFileSync(journal, "");
    // Le collègue recopie la clé dans son livrable, le fournisseur la cite dans son refus, et le
    // RUN_ERROR la porte : le lanceur ne l'écrit nulle part.
    const fuite = `${BON}\n\nClé : ${CLE} et ${MOT_DE_PASSE}, Bearer ${CHIFFREMENT}`;
    const { code, sortie, erreur, adresses } = await lancer(
      [...PILOTE, "--resultats", resultats],
      [
        {
          refus: "rate_limit",
          texteDuFournisseur: `Rate limit for ${CLE}`,
          erreur: `limite ${CLE}`,
          jetons: { entree: 10, sortie: 1 },
        },
        { livrable: fuite, jetons: { entree: 100_000, sortie: 10_000 } },
        { livrable: fuite, jetons: { entree: 100_000, sortie: 10_000 } },
      ],
      { journal },
    );
    expect(code).toBe(0);
    // La base est bien celle de l'environnement : le mot de passe a servi, sans s'écrire.
    expect(adresses).toEqual([ENVIRONNEMENT.DATABASE_URL]);
    const ecrits = fichiers(resultats);
    expect(
      ecrits
        .map((f) => f.slice(resultats.length + 1).replaceAll("\\", "/"))
        .sort(),
    ).toContain("serie.json");
    const tout = [
      ...sortie,
      ...erreur,
      ...ecrits.map((f) => readFileSync(f, "utf8")),
    ].join("\n");
    for (const secret of SECRETS) expect(tout).not.toContain(secret);
    // Ce qui n'est pas secret reste lisible.
    expect(tout).toContain("19 janvier 2027");
  });

  test("une erreur inattendue est écrite masquée", async () => {
    const { code, erreur } = await lancer(
      [...PILOTE, "--resultats", join(dossier(), "r")],
      [bon],
      {
        outils: {
          base: (adresse) => {
            throw new Error(`connexion refusée à ${adresse} avec ${CLE}`);
          },
        },
      },
    );
    expect(code).toBe(1);
    expect(erreur.join("\n")).toContain("Erreur inattendue");
    for (const secret of SECRETS)
      expect(erreur.join("\n")).not.toContain(secret);
  });
});

describe("le plafond", () => {
  test("si le coût du pilote × 34 dépasse le plafond, la série n'envoie aucune demande", async () => {
    const pilote = join(dossier(), "pilote");
    const premier = await lancer(
      [...PILOTE, "--resultats", pilote],
      [bon, bon],
    );
    expect(premier.code).toBe(0);
    const serie = JSON.parse(
      readFileSync(join(pilote, "serie.json"), "utf8"),
    ) as {
      pilote: { coutMesure: number };
    };
    // 2 × 0,28 $ = 0,56 $ ; × 34 = 19,04 $, au-dessus d'un plafond de 13 $.
    expect(serie.pilote.coutMesure).toBeCloseTo(0.56, 6);
    const { code, sortie, instance } = await lancer(
      [
        "--plafond",
        "13",
        "--prix",
        "2,8,0.2",
        "--prix-source",
        "essai",
        "--pilote-resultats",
        pilote,
        "--resultats",
        join(dossier(), "serie"),
      ],
      [bon],
    );
    expect(code).toBe(2);
    expect(sortie.join("\n")).toContain("rien ne part");
    expect(instance.demandesDeTour).toBe(0);
    expect(
      instance.requetes.filter((r) => r.includes("/api/copilotkit")),
    ).toEqual([]);
  });

  test("un pilote d'un autre modèle, d'une autre image ou à d'autres prix ne vaut pas pour la série", async () => {
    // Le pilote contre le modèle simulé, presque gratuit, ne doit pas ouvrir la série du vrai modèle.
    const pilote = join(dossier(), "pilote");
    expect(
      (await lancer([...PILOTE, "--resultats", pilote], [bon, bon])).code,
    ).toBe(0);
    const serie = (prix: string) => [
      "--plafond",
      "40",
      "--prix",
      prix,
      "--prix-source",
      "essai",
      "--pilote-resultats",
      pilote,
      "--resultats",
      join(dossier(), "serie"),
    ];
    for (const [quoi, argv, environnement] of [
      ["modèle", serie("2,8,0.2"), { EVALUATION_MODELE: "vrai-modele" }],
      [
        "fournisseur",
        serie("2,8,0.2"),
        { EVALUATION_FOURNISSEUR: "openai (api.fournisseur.test)" },
      ],
      ["image", serie("2,8,0.2"), { EVALUATION_IMAGE: "escouade:autre" }],
      ["prix", serie("3,8,0.2"), {}],
    ] as const) {
      const { code, erreur, instance } = await lancer([...argv], [bon], {
        environnement: { ...environnement },
      });
      expect([quoi, code]).toEqual([quoi, 2]);
      expect(erreur.join("\n")).toContain("ne vaut pas pour cette série");
      expect(instance.requetes).toEqual([]);
    }
    // Le même pilote, pour la même instance et les mêmes prix, ouvre la série.
    const memes = await lancer(serie("2,8,0.2"), [bon]);
    expect(memes.code).toBe(0);
  });

  test("la série sans le pilote du jour ne part pas", async () => {
    const { code, erreur, instance } = await lancer(
      [
        "--plafond",
        "40",
        "--prix",
        "2,8,0.2",
        "--prix-source",
        "essai",
        "--resultats",
        join(dossier(), "s"),
      ],
      [bon],
    );
    expect(code).toBe(2);
    expect(erreur.join("\n")).toContain("--pilote-resultats");
    expect(instance.requetes).toEqual([]);
  });
});

describe("ce que le lanceur refuse avant de rien envoyer", () => {
  test("une base qui n'est pas celle de l'instance", async () => {
    const { code, erreur, instance, adresses } = await lancer(
      [...PILOTE, "--resultats", join(dossier(), "r")],
      [bon],
      {
        environnement: {
          DATABASE_URL: `postgres://escouade:${MOT_DE_PASSE}@escouade-postgres:5432/escouade`,
        },
      },
    );
    expect(code).toBe(2);
    expect(erreur.join("\n")).toContain("n'est pas celle de l'instance");
    expect(erreur.join("\n")).not.toContain(MOT_DE_PASSE);
    expect(adresses).toEqual([]);
    expect(instance.requetes).toEqual([]);
  });

  test("des prix manquants ou nuls, un plafond absent, une graine hors bornes", async () => {
    for (const argv of [
      ["--pilote", "--plafond", "40", "--prix-source", "x"],
      [
        "--pilote",
        "--plafond",
        "40",
        "--prix",
        "0,8,0.2",
        "--prix-source",
        "x",
      ],
      ["--pilote", "--plafond", "40", "--prix", "2,8", "--prix-source", "x"],
      ["--pilote", "--plafond", "40", "--prix", "2,8,0.2"],
      ["--pilote", "--prix", "2,8,0.2", "--prix-source", "x"],
      [
        "--pilote",
        "--plafond",
        "40",
        "--prix",
        "2,8,0.2",
        "--prix-source",
        "x",
        "--graine",
        "-1",
      ],
      ["--pilote", "--inconnue"],
    ]) {
      const { code, instance } = await lancer(
        [...argv, "--resultats", join(dossier(), "r")],
        [bon],
      );
      expect([argv.join(" "), code]).toEqual([argv.join(" "), 2]);
      expect(instance.requetes).toEqual([]);
    }
  });

  test("un dossier de résultats qui n'est pas vide", async () => {
    const plein = dossier();
    writeFileSync(join(plein, "serie.json"), "{}");
    const { code, instance } = await lancer(
      [...PILOTE, "--resultats", plein],
      [bon],
    );
    expect(code).toBe(2);
    expect(instance.requetes).toEqual([]);
    expect(readFileSync(join(plein, "serie.json"), "utf8")).toBe("{}");
  });

  test("sans EVALUATION_INSTANCE, ni fournisseur ni modèle", async () => {
    for (const manque of [
      "EVALUATION_INSTANCE",
      "EVALUATION_FOURNISSEUR",
      "EVALUATION_MODELE",
    ]) {
      const { code, instance } = await lancer(
        [...PILOTE, "--resultats", join(dossier(), "r")],
        [bon],
        {
          environnement: { [manque]: "" },
        },
      );
      expect([manque, code]).toEqual([manque, 2]);
      expect(instance.requetes).toEqual([]);
    }
  });

  test("la base de l'instance : cette machine ou la Postgres de l'instance, rien d'autre", () => {
    expect(baseDeLInstance("postgres://u:p@127.0.0.1:5432/b", "i")).toBe(
      "postgres://u:p@127.0.0.1:5432/b",
    );
    expect(baseDeLInstance("postgres://u:p@[::1]:5432/b", "i")).toBe(
      "postgres://u:p@[::1]:5432/b",
    );
    expect(baseDeLInstance("postgres://u:p@i-pg:5432/b", "i")).toBe(
      "postgres://u:p@i-pg:5432/b",
    );
    expect(() =>
      baseDeLInstance("postgres://u:p@autre-pg:5432/b", "i"),
    ).toThrow();
    expect(() => baseDeLInstance(undefined, "i")).toThrow();
    expect(() => baseDeLInstance("pas une adresse", "i")).toThrow();
  });
});

describe("--verifier", () => {
  test("les cas et les livrables écrits à la main se vérifient sans instance ni modèle", async () => {
    const { code, sortie, instance, adresses } = await lancer(
      ["--verifier"],
      [],
      { environnement: { DATABASE_URL: "" } },
    );
    expect(code).toBe(0);
    expect(sortie.join("\n")).toContain("2 cas lus, 1 paires");
    expect(instance.requetes).toEqual([]);
    expect(adresses).toEqual([]);
  });

  test("--aide", async () => {
    const { code, sortie } = await lancer(["--aide"]);
    expect(code).toBe(0);
    expect(sortie.join("\n")).toContain("Usage");
  });
});
