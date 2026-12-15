// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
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
import { SQL } from "bun";
import { DEV_ACTOR } from "../../../server/src/auth/dev-actor";
import { echecs, refus } from "../../../server/src/agents/equipe";
import { refusalSentence } from "../../../server/src/agents/provider-refusal";
import { refusPlafond } from "../../../server/src/consommation/budget";
import { subagentThreadId } from "../../../shared/subagent";
import { OUTILS_D_ECRITURE } from "../criteres";
import {
  ADMINISTRATEUR_UNIQUE,
  appelsDesMessages,
  baseSql,
  coutAvecCache,
  coutHaut,
  estRefusDuBudget,
  etatDeConsultation,
  filsDesSousAgents,
  GENRES_DE_REFUS,
  genreDeLaPhrase,
  LectureImpossible,
  livrableDesMessages,
  lireRefusDuJournal,
  usageDesEvenements,
} from "../mesures";

const temporaires: string[] = [];
afterAll(() => {
  for (const d of temporaires) rmSync(d, { recursive: true, force: true });
});

describe("le livrable et les consultations, dans les messages du fil", () => {
  const messages = [
    { role: "user", content: "La demande" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "a1",
          type: "function",
          function: {
            name: "run_subagent",
            arguments: '{"colleague":"ambre","task":"x"}',
          },
        },
        {
          id: "a2",
          type: "function",
          function: { name: "recall_personal_memory", arguments: "{}" },
        },
      ],
    },
    {
      role: "tool",
      toolCallId: "a1",
      content: JSON.stringify({
        answer: "ok",
        threadId: "s1",
        steps: 1,
        colleague: { id: "ambre", name: "Ambre" },
      }),
    },
    { role: "assistant", content: [{ type: "text", text: "Le livrable." }] },
    { role: "assistant", content: "" },
  ];

  test("le livrable est le dernier message du collègue qui porte du texte", () => {
    expect(livrableDesMessages(messages)).toBe("Le livrable.");
    expect(livrableDesMessages([])).toBe("");
  });

  test("les appels à run_subagent, avec leur résultat", () => {
    expect(appelsDesMessages(messages)).toEqual([
      {
        toolCallId: "a1",
        arguments: '{"colleague":"ambre","task":"x"}',
        resultat: messages[2]?.content as string,
      },
    ]);
  });

  test("les fils des sous-agents se dérivent comme le serveur les dérive, et on y descend", async () => {
    const fil = "0190c3a2-1b2c-7d3e-8f40-123456789abc";
    const sousFil = await subagentThreadId(fil, "a1");
    const sousMessages = [
      {
        role: "assistant",
        toolCalls: [
          { id: "b1", function: { name: "run_subagent", arguments: "{}" } },
        ],
      },
      {
        role: "tool",
        toolCallId: "b1",
        content: JSON.stringify({ error: "x", threadId: "t", steps: 0 }),
      },
    ];
    const fils = await filsDesSousAgents(
      { messages: async (id) => (id === sousFil ? sousMessages : null) },
      fil,
      messages,
    );
    expect(fils.map((f) => [f.fil, f.collegue, f.etat, f.profondeur])).toEqual([
      [sousFil, "ambre", "rendue", 1],
      [await subagentThreadId(sousFil, "b1"), null, "autre échec", 2],
    ]);
  });
});

describe("l'état d'une consultation, d'après les textes du serveur", () => {
  const resultat = (textes: { modele: string; personne: string }) =>
    JSON.stringify({
      error: textes.modele,
      threadId: "s",
      steps: 1,
      colleague: { id: "basalte", name: "Basalte" },
      personne: textes.personne,
    });

  test("délai, quota, autre échec, arrêt, refus, rendue", () => {
    expect(
      etatDeConsultation(resultat(echecs.delai("Basalte", false))).etat,
    ).toBe("délai");
    expect(
      etatDeConsultation(resultat(echecs.delai("Basalte", true))).etat,
    ).toBe("délai");
    expect(etatDeConsultation(resultat(echecs.quota("Basalte"))).etat).toBe(
      "quota",
    );
    expect(
      etatDeConsultation(resultat(echecs.autre("Basalte", "panne"))).etat,
    ).toBe("autre échec");
    expect(
      etatDeConsultation(
        JSON.stringify({
          handedBack: { tool: "x", args: {}, reason: "r" },
          next: "n",
          threadId: "s",
          steps: 1,
        }),
      ).etat,
    ).toBe("arrêtée");
    expect(etatDeConsultation(refus.enPause("Basalte").modele).etat).toBe(
      "refusée",
    );
    expect(
      etatDeConsultation(
        JSON.stringify({ answer: "a", threadId: "s", steps: 1 }),
      ).etat,
    ).toBe("rendue");
    expect(etatDeConsultation(null).etat).toBe("sans résultat");
  });
});

describe("les refus du fournisseur", () => {
  test("chaque phrase que la personne lit se relit dans son genre", () => {
    for (const genre of GENRES_DE_REFUS)
      expect([
        genre,
        genreDeLaPhrase(
          refusalSentence(
            { kind: genre, said: "quota exceeded" },
            { provider: "Mistral", signIn: false },
          ),
        ),
      ]).toEqual([genre, genre]);
    expect(genreDeLaPhrase("Une erreur du collègue.")).toBeNull();
  });

  test("le refus du budget journalier se reconnaît", () => {
    expect(estRefusDuBudget(refusPlafond(20_000_000, 20_100_000))).toBe(true);
    expect(estRefusDuBudget("Une autre erreur")).toBe(false);
    expect(estRefusDuBudget(null)).toBe(false);
  });

  test("le journal : genre, collègue et statut, jamais le texte du fournisseur, et une ligne pas finie attend", () => {
    const dossier = mkdtempSync(join(tmpdir(), "lanceur-journal-"));
    temporaires.push(dossier);
    const journal = join(dossier, "serveur.log");
    writeFileSync(journal, "2026-12-05T20:00:00Z démarrage\n");
    const debut = lireRefusDuJournal(journal, 0).octet;
    appendFileSync(
      journal,
      `2026-12-05T20:01:00.1Z ${JSON.stringify({ type: "model-provider-refused", bot: "chef", provider: "Mistral", kind: "rate_limit", status: 429, error: "Rate limit sk-secret" })}\n` +
        `2026-12-05T20:01:01Z {"type":"autre"}\n` +
        `2026-12-05T20:01:02Z {"type":"model-provider-refused","bot":"ambre","kind":"too_long"`,
    );
    const lu = lireRefusDuJournal(journal, debut);
    expect(lu.refus).toEqual([
      { genre: "rate_limit", bot: "chef", statut: 429, source: "journal" },
    ]);
    expect(JSON.stringify(lu.refus)).not.toContain("sk-secret");
    appendFileSync(journal, ',"status":400}\n');
    expect(lireRefusDuJournal(journal, lu.octet).refus).toEqual([
      { genre: "too_long", bot: "ambre", statut: 400, source: "journal" },
    ]);
    expect(lireRefusDuJournal(join(dossier, "absent.log"), 0)).toEqual({
      refus: [],
      octet: 0,
    });
  });
});

describe("le coût", () => {
  const prix = { entree: 2, sortie: 8, cache: 0.2 };
  test("toute l'entrée au prix plein, puis avec la part en cache", () => {
    expect(coutHaut(1_000_000, 100_000, prix)).toBeCloseTo(2.8, 10);
    expect(coutAvecCache(1_000_000, 100_000, 800_000, prix)).toBeCloseTo(
      0.4 + 0.16 + 0.8,
      10,
    );
    // Une part en cache plus grande que l'entrée n'en retire pas plus que l'entrée.
    expect(coutAvecCache(10, 0, 50, prix)).toBeCloseTo(
      coutAvecCache(10, 0, 10, prix),
      12,
    );
  });

  test("la part en cache des autres fils se lit sur leurs fins de run, relayées exclues", () => {
    expect(
      usageDesEvenements([
        [
          { type: "RUN_STARTED" },
          {
            type: "RUN_FINISHED",
            usage: [{ inputTokens: 10, outputTokens: 2, cachedInputTokens: 6 }],
          },
        ],
        [
          {
            type: "RUN_FINISHED",
            subagentRunId: "x",
            usage: [{ inputTokens: 99, cachedInputTokens: 99 }],
          },
        ],
        [
          {
            type: "RUN_ERROR",
            usage: [{ inputTokens: 5, outputTokens: 1, reasoningTokens: 1 }],
          },
        ],
      ]),
    ).toEqual({ entree: 15, sortie: 3, cache: 6, raisonnement: 1 });
    expect(usageDesEvenements([[{ type: "RUN_FINISHED" }]])).toBeNull();
  });
});

describe("ce que le lanceur suppose du serveur", () => {
  test("l'administrateur unique est celui du mode un seul administrateur", () => {
    expect(ADMINISTRATEUR_UNIQUE).toBe(DEV_ACTOR.id);
  });

  test("chaque outil d'écriture est un vrai nom d'outil du produit", () => {
    const racine = join(import.meta.dir, "..", "..", "..");
    const sources: string[] = [];
    const lire = (dossier: string) => {
      for (const entree of readdirSync(dossier, { withFileTypes: true })) {
        const chemin = join(dossier, entree.name);
        if (entree.isDirectory()) {
          if (entree.name !== "node_modules" && entree.name !== "tests")
            lire(chemin);
        } else if (
          /\.tsx?$/.test(entree.name) &&
          statSync(chemin).size < 2_000_000
        )
          sources.push(readFileSync(chemin, "utf8"));
      }
    };
    for (const dossier of ["server/src", "shared", "toolkit/src"])
      if (existsSync(join(racine, dossier))) lire(join(racine, dossier));
    const tout = sources.join("\n");
    const inconnus = [...OUTILS_D_ECRITURE].filter(
      (nom) => !tout.includes(`"${nom}"`),
    );
    expect(inconnus).toEqual([]);
  });
});

/* ------------------------------------------------------------------------------------------------
 * La vraie base : une PostgreSQL migrée, comme celle de l'instance d'évaluation.
 * ---------------------------------------------------------------------------------------------- */

const URL_DE_TEST = process.env.TEST_DATABASE_URL?.trim() ?? "";

describe("la base de l'instance, lue par le client SQL de Bun", () => {
  const suite = crypto.randomUUID().slice(0, 8);
  const personne = `eval-personne-${suite}`;
  const agent = `eval-agent-${suite}`;
  const fil = `eval-fil-${suite}`;
  const sousFil = `eval-sous-fil-${suite}`;
  let sql: SQL;

  beforeAll(async () => {
    if (!URL_DE_TEST)
      throw new Error("TEST_DATABASE_URL : une PostgreSQL de test migrée.");
    sql = new SQL({ url: URL_DE_TEST, max: 2 });
    await sql`INSERT INTO users (id, email, name) VALUES (${personne}, ${`${personne}@exemple.test`}, 'Essai')`;
    await sql`INSERT INTO agents (id, name, type, configuration) VALUES (${agent}, 'Essai', 'built_in', '{}'::jsonb)`;
    const maintenant = new Date();
    await sql`INSERT INTO local_threads (id, owner_id, agent_id, messages, created_at, updated_at)
      VALUES (${fil}, ${personne}, ${agent}, jsonb_build_array(jsonb_build_object('role', 'assistant', 'content', 'Le livrable.')), ${maintenant}, ${maintenant})`;
    await sql`INSERT INTO local_threads (id, owner_id, agent_id, messages, created_at, updated_at)
      VALUES (${sousFil}, ${personne}, ${agent}, '[]'::jsonb, ${maintenant}, ${maintenant})`;
    await sql`INSERT INTO local_thread_runs (thread_id, run_id, agent_id, events, created_at)
      VALUES (${sousFil}, 'run-1', ${agent}, jsonb_build_array(jsonb_build_object('type', 'RUN_FINISHED', 'usage', jsonb_build_array(jsonb_build_object('inputTokens', 5, 'cachedInputTokens', 3)))), ${maintenant})`;
    await sql`INSERT INTO consommation_jetons (user_id, agent_id, thread_id, run_id, mesure, jetons_entree, jetons_sortie)
      VALUES (${personne}, ${agent}, ${fil}, 'run-0', 'mesure', 100, 10),
             (${personne}, 'channel.summary', ${fil}, 'titre', 'mesure', 22, 7),
             (${personne}, 'ambre', ${sousFil}, 'run-1', 'mesure', 50, 5),
             (${personne}, 'ambre', ${sousFil}, 'run-2', 'inconnu', NULL, NULL)`;
  });

  afterAll(async () => {
    if (!sql) return;
    await sql`DELETE FROM consommation_jetons WHERE user_id = ${personne}`;
    await sql`DELETE FROM local_threads WHERE id IN (${fil}, ${sousFil})`;
    await sql`DELETE FROM agents WHERE id = ${agent}`;
    await sql`DELETE FROM users WHERE id = ${personne}`;
    await sql.close();
  });

  test("runs, messages, événements et jetons, une exécution inconnue comptée à part", async () => {
    const base = baseSql(URL_DE_TEST);
    try {
      expect(await base.attendreRun(sousFil, "run-1", 0)).toBe(true);
      expect(await base.attendreRun(sousFil, "run-absent", 0)).toBe(false);
      expect(await base.messages(fil)).toEqual([
        { role: "assistant", content: "Le livrable." },
      ]);
      expect(await base.messages(`${fil}-absent`)).toBeNull();
      expect(usageDesEvenements(await base.evenements(sousFil))?.cache).toBe(3);
      const lignes = await base.jetonsDesFils(
        [fil, sousFil],
        new Date(Date.now() - 60_000),
      );
      expect(
        lignes.sort((a, b) =>
          `${a.agent}${a.mesure}`.localeCompare(`${b.agent}${b.mesure}`),
        ),
      ).toEqual([
        { agent: "ambre", mesure: "inconnu", entree: 0, sortie: 0, lignes: 1 },
        { agent: "ambre", mesure: "mesure", entree: 50, sortie: 5, lignes: 1 },
        { agent, mesure: "mesure", entree: 100, sortie: 10, lignes: 1 },
      ]);
      expect(await base.jetonsDesFils([], new Date())).toEqual([]);
      expect(
        await base.jetonsDeLaFenetre(
          personne,
          new Date(Date.now() - 60_000),
          new Date(Date.now() + 60_000),
        ),
      ).toEqual({ entree: 150, sortie: 15, inconnus: 1, lignes: 3 });
    } finally {
      await base.fermer();
    }
  });

  test("la remise à zéro vide mémoire, suivis, objectifs et tâches programmées de la personne, et compte", async () => {
    await sql`INSERT INTO memory_sources (id, owner_user_id, agent_id, tool_ref, title) VALUES (${`src-${suite}`}, ${personne}, ${agent}, 'outil', 'Source')`;
    await sql`INSERT INTO personal_memories (id, owner_user_id, content, provenance) VALUES (${`mem-${suite}`}, ${personne}, 'Un fait', 'essai')`;
    await sql`INSERT INTO work_items (kind, key, payload) VALUES ('bot.wakeup', ${`wake-${suite}`}, jsonb_build_object('ownerUserId', ${personne}::text, 'agentId', ${agent}::text))`;
    await sql`INSERT INTO responsibilities (id, owner_user_id, agent_id, channel_id, thread_id, title, instruction, success_criteria)
      VALUES (${`obj-${suite}`}, ${personne}, ${agent}, 'canal', ${fil}, 'Objectif', 'Faire', 'Fait')`;
    await sql`INSERT INTO routines (id, owner_user_id, agent_id, channel_id, instruction, cron, next_run_at)
      VALUES (${`tache-${suite}`}, ${personne}, ${agent}, 'canal', 'Faire', '0 9 * * *', ${new Date()})`;
    const base = baseSql(URL_DE_TEST);
    try {
      expect(await base.remettreAZero(personne)).toEqual({
        memoires: 1,
        sources: 1,
        suivis: 1,
        objectifs: 1,
        taches: 1,
      });
      expect(await base.remettreAZero(personne)).toEqual({
        memoires: 0,
        sources: 0,
        suivis: 0,
        objectifs: 0,
        taches: 0,
      });
    } finally {
      await base.fermer();
    }
  });

  test("une erreur de la base ne recopie jamais l'adresse ni son mot de passe", async () => {
    const adresse = new URL(URL_DE_TEST);
    adresse.password = "mdp-faux-secret-42";
    adresse.port = "9";
    const base = baseSql(adresse.toString());
    try {
      const erreur = await base.messages(fil).catch((e: unknown) => e);
      expect(erreur).toBeInstanceOf(LectureImpossible);
      expect(String((erreur as Error).message)).not.toContain(
        "mdp-faux-secret-42",
      );
      expect(String((erreur as Error).message)).not.toContain(adresse.hostname);
    } finally {
      await base.fermer();
    }
  });
});
