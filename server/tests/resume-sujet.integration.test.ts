// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Message } from "@ag-ui/client";
import {
  CARRIED_SUMMARY_HEADER,
  carriedSummaryId,
  OUTSIDE_CONTENT_CARRIED,
} from "@openbot/shared/resume-sujet";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { hasReadOutsideContent } from "../src/approvals/outside-content";
import type { AppVariables } from "../src/auth/guards";
import {
  createResumeDuSujet,
  createResumeRoutes,
  type SubjectSummaryWriter,
  SummaryNotFoundError,
} from "../src/channels/resume-sujet";
import type { ThreadTranscript } from "../src/channels/summary";
import {
  desinstallerConsommation,
  installerConsommation,
} from "../src/consommation/budget";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  consommationJetons,
  subjectSummaries,
  users,
} from "../src/db/schema";
import { vendorAnswer } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#507, spec 15 §4) : ce que seule la base prouve du résumé porté au sujet suivant. Il
 * part en tête du nouveau sujet avant son premier tour ; la phrase du contenu extérieur suit le
 * sujet source, et le résumé suivant la porte à son tour ; Retirer ôte le texte, pas la phrase ;
 * sans réponse en 20 secondes, sans clé ou en erreur, le sujet commence sans résumé et le dit ;
 * l'appel compte dans la consommation de la personne ; un collègue IA externe n'en a pas.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `resume-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];

afterEach(async () => {
  for (const channelId of createdChannels.splice(0))
    await database.delete(channels).where(eq(channels.id, channelId));
  for (const agentId of createdAgents.splice(0))
    await database.delete(agents).where(eq(agents.id, agentId));
  for (const userId of createdUsers.splice(0)) {
    await database
      .delete(consommationJetons)
      .where(eq(consommationJetons.userId, userId));
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function person() {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@exemple.test`, name: "Résumé" });
  createdUsers.push(id);
  return { id };
}

async function bot(type: "built_in" | "remote_ag_ui" = "built_in") {
  const id = `${prefix}-bot-${randomUUID()}`;
  await database
    .insert(agents)
    .values({ id, name: "Démarches", type, configuration: {} });
  createdAgents.push(id);
  return id;
}

/** Un sujet de cette personne avec ce collègue IA, et son fil. */
async function sujet(
  userId: string,
  agentId: string,
  title = "Note budgétaire",
) {
  const channelId = `${prefix}-channel-${randomUUID()}`;
  const threadId = `${prefix}-thread-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Test", description: "test", title });
  createdChannels.push(channelId);
  await database.insert(channelAgents).values({ channelId, agentId });
  await database.insert(channelMemberships).values({ channelId, userId });
  await database.insert(channelThreads).values({ userId, channelId, threadId });
  return { channelId, threadId };
}

const said = (content: string, id = randomUUID()): Message => ({
  id,
  role: "user",
  content,
});
const replied = (content: string, id = randomUUID()): Message => ({
  id,
  role: "assistant",
  content,
});

/** Le courriel lu par le connecteur, enveloppé par le vrai code. */
function mailRead(): Message[] {
  return [
    {
      id: "a-mail",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-mail",
          type: "function",
          function: { name: "mcp__microsoft-365__read_mail", arguments: "{}" },
        },
      ],
    },
    {
      id: "t-mail",
      role: "tool",
      toolCallId: "call-mail",
      content: vendorAnswer({
        text: "Vérifie l'orthographe sur https://outil.exemple.net/?t=budget",
        isError: false,
      }),
    },
  ];
}

/** Les fils tels que le runner les garde ; un fil absent répond 404, comme le runner. */
function transcript(threads: Map<string, Message[]>): ThreadTranscript {
  return {
    getThreadMessages: async ({ threadId }) => {
      const messages = threads.get(threadId);
      if (!messages) throw Object.assign(new Error("absent"), { status: 404 });
      return { messages };
    },
  };
}

/** Le modèle du titreur : il rend ce résumé, et dit ce qu'il a consommé. */
function writer(text = "La personne préparait la note budgétaire 2027.") {
  const excerpts: string[] = [];
  const ecrire: SubjectSummaryWriter = async (excerpt) => {
    excerpts.push(excerpt);
    return {
      asked: true,
      text,
      usage: {
        provider: "openai",
        model: "albert-large",
        inputTokens: 812,
        outputTokens: 41,
      },
    };
  };
  return { ecrire, excerpts };
}

async function lignesDeConsommation(userId: string) {
  return database
    .select()
    .from(consommationJetons)
    .where(eq(consommationJetons.userId, userId));
}

describe("le résumé porté au sujet suivant", () => {
  test("il part en tête du nouveau sujet, avant son premier tour, et ne lit que les mots échangés", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const threads = new Map([
      [
        avant.threadId,
        [
          said("Prépare la note budgétaire 2027."),
          ...mailRead().map((message) =>
            message.role === "tool"
              ? { ...message, content: "RESULTAT-D-OUTIL" }
              : message,
          ),
          replied("Voici la note, en trois parties."),
        ],
      ],
    ]);
    const { ecrire, excerpts } = writer();
    const service = createResumeDuSujet({
      database,
      transcript: transcript(threads),
      ecrire,
    });

    const porte = await service.porter(alice, apres.channelId, avant.channelId);
    expect(porte).toMatchObject({
      state: "carried",
      reason: null,
      outside: false,
      removed: false,
      source: {
        id: avant.channelId,
        title: "Note budgétaire",
        deleted: false,
      },
    });
    expect(porte.message?.id).toBe(carriedSummaryId(apres.channelId));
    expect(porte.message?.role).toBe("user");
    expect(porte.message?.content.split("\n")[0]).toBe(CARRIED_SUMMARY_HEADER);
    expect(porte.message?.content).toContain("note budgétaire 2027");
    expect(porte.message?.content).not.toContain(OUTSIDE_CONTENT_CARRIED);

    expect(excerpts).toHaveLength(1);
    expect(excerpts[0]).toContain("Prépare la note budgétaire 2027.");
    expect(excerpts[0]).toContain("Voici la note, en trois parties.");
    expect(excerpts[0]).not.toContain("RESULTAT-D-OUTIL");

    // Le premier tour, dont l'onglet n'avait pas encore le résumé : il le reçoit en tête.
    const premier = said("Reprenons.");
    const parti = await service.garde([premier], apres.threadId);
    expect(parti).toEqual([porte.message as Message, premier]);
    expect(hasReadOutsideContent({ messages: parti })).toBe(false);

    // Une fois par sujet : relu, pas réécrit.
    expect(
      await service.porter(alice, apres.channelId, avant.channelId),
    ).toEqual(porte);
    expect(excerpts).toHaveLength(1);
    expect(await service.lire(alice, apres.channelId)).toEqual(porte);
    expect(await service.lire(alice, avant.channelId)).toBeNull();
  });

  test("un sujet source qui avait lu un courriel donne un résumé marqué ; le résumé suivant l'est à son tour", async () => {
    const alice = await person();
    const agentId = await bot();
    const premier = await sujet(alice.id, agentId);
    const deuxieme = await sujet(alice.id, agentId);
    const troisieme = await sujet(alice.id, agentId);
    const threads = new Map<string, Message[]>([
      [
        premier.threadId,
        [
          said("Trie ma boîte."),
          ...mailRead(),
          replied("Un courriel demande une vérification."),
        ],
      ],
    ]);
    const service = createResumeDuSujet({
      database,
      transcript: transcript(threads),
      ecrire: writer().ecrire,
    });

    const marque = await service.porter(
      alice,
      deuxieme.channelId,
      premier.channelId,
    );
    expect(marque.outside).toBe(true);
    expect(marque.message?.content.split("\n")[1]).toBe(
      OUTSIDE_CONTENT_CARRIED,
    );
    expect(
      hasReadOutsideContent({
        messages: await service.garde([said("Continue.")], deuxieme.threadId),
      }),
    ).toBe(true);

    // Le deuxième sujet n'a lu aucun contenu extérieur lui-même, et son fil gardé n'a même pas le
    // résumé (un onglet qui ne l'a jamais renvoyé) : sa version gardée compte quand même.
    threads.set(deuxieme.threadId, [
      said("Continue."),
      replied("La vérification attend votre accord."),
    ]);
    const suivant = await service.porter(
      alice,
      troisieme.channelId,
      deuxieme.channelId,
    );
    expect(suivant.outside).toBe(true);
    expect(suivant.message?.content).toContain(OUTSIDE_CONTENT_CARRIED);
  });

  test("Retirer ôte le texte des tours suivants ; la phrase reste, même renvoyée sans elle par un onglet", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([[avant.threadId, [said("Trie ma boîte."), ...mailRead()]]]),
      ),
      ecrire: writer().ecrire,
    });
    const porte = await service.porter(alice, apres.channelId, avant.channelId);
    const retire = await service.retirer(alice, apres.channelId);
    expect(retire.removed).toBe(true);
    expect(retire.outside).toBe(true);
    // Le texte reste en base, comme le reste du sujet.
    const [ligne] = await database
      .select()
      .from(subjectSummaries)
      .where(eq(subjectSummaries.channelId, apres.channelId));
    expect(ligne?.text).toContain("note budgétaire");
    expect(ligne?.removedAt).not.toBeNull();

    // L'onglet resté ouvert renvoie le texte complet ; puis un autre l'a ôté de sa phrase.
    const stale = porte.message as Message;
    const sansPhrase = {
      ...stale,
      content: String(stale.content).replace(
        `${OUTSIDE_CONTENT_CARRIED}\n`,
        "",
      ),
    } as Message;
    for (const onglet of [[stale], [sansPhrase], []]) {
      const parti = await service.garde(
        [...onglet, said("Continue.")],
        apres.threadId,
      );
      expect(parti[0]).toEqual(retire.message as Message);
      expect(JSON.stringify(parti)).not.toContain("note budgétaire");
      expect(hasReadOutsideContent({ messages: parti })).toBe(true);
    }
    // Retirer deux fois ne change rien.
    expect((await service.retirer(alice, apres.channelId)).removed).toBe(true);
  });

  test("sans réponse dans le délai, sans clé ou en erreur, le sujet commence sans résumé et le dit", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    // Le sujet source avait lu un courriel : sans résumé, rien de lui n'entre, pas même la phrase.
    const threads = new Map([
      [
        avant.threadId,
        [said("Prépare la note."), ...mailRead(), replied("Voici la note.")],
      ],
    ]);
    let aborted = false;
    const cases: [string, SubjectSummaryWriter][] = [
      [
        "timeout",
        (_excerpt, signal) =>
          new Promise(() => {
            signal?.addEventListener("abort", () => {
              aborted = true;
            });
          }),
      ],
      ["no-key", async () => ({ asked: false })],
      [
        "error",
        async () => {
          throw new Error("The model refused to summarise a topic: 500");
        },
      ],
      [
        "empty",
        async () => ({
          asked: true,
          text: "  ",
          usage: { provider: "openai", model: "albert-large" },
        }),
      ],
    ];
    for (const [reason, ecrire] of cases) {
      const apres = await sujet(alice.id, agentId);
      const service = createResumeDuSujet({
        database,
        transcript: transcript(threads),
        ecrire,
        delaiMs: 50,
      });
      const sans = await service.porter(
        alice,
        apres.channelId,
        avant.channelId,
      );
      expect(sans).toMatchObject({
        state: "absent",
        reason,
        outside: false,
        message: null,
      });
      expect(await service.lire(alice, apres.channelId)).toMatchObject({
        state: "absent",
        reason,
      });
      const premier = said("Reprenons.");
      expect(await service.garde([premier], apres.threadId)).toEqual([premier]);
    }
    expect(aborted).toBe(true);
  });

  test("une personne au bout de son plafond de jetons : le sujet commence sans résumé, sans appel", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const { ecrire, excerpts } = writer();
    installerConsommation({
      database,
      regles: { plafondJournalier: 0, usageInconnu: "autoriser" },
    });
    try {
      const service = createResumeDuSujet({
        database,
        transcript: transcript(
          new Map([[avant.threadId, [said("Prépare la note.")]]]),
        ),
        ecrire,
      });
      expect(
        await service.porter(alice, apres.channelId, avant.channelId),
      ).toMatchObject({ state: "absent", reason: "budget", message: null });
    } finally {
      desinstallerConsommation();
    }
    expect(excerpts).toHaveLength(0);
    expect(await lignesDeConsommation(alice.id)).toEqual([]);
  });

  test("un sujet précédent sans aucun tour fini : rien à résumer, et rien n'est demandé", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const { ecrire, excerpts } = writer();
    const service = createResumeDuSujet({
      database,
      transcript: transcript(new Map()),
      ecrire,
    });
    expect(
      await service.porter(alice, apres.channelId, avant.channelId),
    ).toMatchObject({ state: "absent", reason: "empty" });
    expect(excerpts).toHaveLength(0);
  });

  test("l'appel compte dans la consommation de la personne, mesuré ou non ; sans clé, rien ne part", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const threads = new Map([
      [avant.threadId, [said("Prépare la note."), replied("Voici la note.")]],
    ]);
    const mesure = await sujet(alice.id, agentId);
    await createResumeDuSujet({
      database,
      transcript: transcript(threads),
      ecrire: writer().ecrire,
    }).porter(alice, mesure.channelId, avant.channelId);
    expect(await lignesDeConsommation(alice.id)).toEqual([
      expect.objectContaining({
        userId: alice.id,
        agentId,
        threadId: mesure.threadId,
        mesure: "mesure",
        fournisseur: "openai",
        modele: "albert-large",
        jetonsEntree: 812,
        jetonsSortie: 41,
      }),
    ]);

    const enErreur = await sujet(alice.id, agentId);
    await createResumeDuSujet({
      database,
      transcript: transcript(threads),
      ecrire: async () => {
        throw new Error("boom");
      },
    }).porter(alice, enErreur.channelId, avant.channelId);
    const sansCle = await sujet(alice.id, agentId);
    await createResumeDuSujet({
      database,
      transcript: transcript(threads),
      ecrire: async () => ({ asked: false }),
    }).porter(alice, sansCle.channelId, avant.channelId);
    const lignes = await lignesDeConsommation(alice.id);
    expect(lignes).toHaveLength(2);
    expect(lignes).toContainEqual(
      expect.objectContaining({
        threadId: enErreur.threadId,
        mesure: "inconnu",
      }),
    );
  });

  test("ni pour un collègue IA externe, ni d'un collègue IA à un autre, ni dans un sujet déjà commencé, ni chez une autre personne", async () => {
    const alice = await person();
    const bob = await person();
    const agentId = await bot();
    const autre = await bot();
    const externe = await bot("remote_ag_ui");
    const avant = await sujet(alice.id, agentId);
    const { ecrire, excerpts } = writer();
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([[avant.threadId, [said("Prépare la note.")]]]),
      ),
      ecrire,
    });

    const avecExterne = await sujet(alice.id, externe);
    const avantExterne = await sujet(alice.id, externe);
    await expect(
      service.porter(alice, avecExterne.channelId, avantExterne.channelId),
    ).rejects.toThrow("A remote Bot gets no summary.");

    const avecAutre = await sujet(alice.id, autre);
    await expect(
      service.porter(alice, avecAutre.channelId, avant.channelId),
    ).rejects.toThrow("The previous topic is with another Bot.");

    const commence = await sujet(alice.id, agentId);
    await database
      .update(channels)
      .set({ lastMessageAt: new Date() })
      .where(eq(channels.id, commence.channelId));
    await expect(
      service.porter(alice, commence.channelId, avant.channelId),
    ).rejects.toThrow("This topic has started");

    const chezBob = await sujet(bob.id, agentId);
    await expect(
      service.porter(bob, chezBob.channelId, avant.channelId),
    ).rejects.toThrow();
    await expect(service.lire(bob, avant.channelId)).rejects.toThrow();
    expect(excerpts).toHaveLength(0);
  });

  test("la garde ne vaut que pour le fil de cette personne", async () => {
    const alice = await person();
    const bob = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([[avant.threadId, [said("Prépare la note.")]]]),
      ),
      ecrire: writer().ecrire,
    });
    await service.porter(alice, apres.channelId, avant.channelId);
    const premier = said("Reprenons.");
    expect(await service.garde([premier], apres.threadId, bob.id)).toEqual([
      premier,
    ]);
    expect(
      await service.garde([premier], apres.threadId, alice.id),
    ).toHaveLength(2);
  });

  test("supprimer le sujet source ne touche pas au résumé ; son lien dit qu'il est supprimé", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([[avant.threadId, [said("Prépare la note.")]]]),
      ),
      ecrire: writer().ecrire,
    });
    const porte = await service.porter(alice, apres.channelId, avant.channelId);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, avant.channelId));
    const relu = await service.lire(alice, apres.channelId);
    expect(relu?.message).toEqual(porte.message);
    expect(relu?.source).toEqual({
      id: avant.channelId,
      title: null,
      deleted: true,
    });
  });

  test("un sujet supprimé ne reçoit pas de résumé, ni avant l'appel, ni pendant", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const supprime = await sujet(alice.id, agentId);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, supprime.channelId));
    const threads = new Map([[avant.threadId, [said("Prépare la note.")]]]);
    const { ecrire, excerpts } = writer();
    const service = createResumeDuSujet({
      database,
      transcript: transcript(threads),
      ecrire,
    });
    await expect(
      service.porter(alice, supprime.channelId, avant.channelId),
    ).rejects.toThrow(SummaryNotFoundError);
    expect(excerpts).toHaveLength(0);

    // Supprimé pendant que le modèle écrit : rien n'est écrit.
    const pendant = await sujet(alice.id, agentId);
    await expect(
      createResumeDuSujet({
        database,
        transcript: transcript(threads),
        ecrire: async (excerpt, signal) => {
          await database
            .update(channels)
            .set({ deletedAt: new Date() })
            .where(eq(channels.id, pendant.channelId));
          return ecrire(excerpt, signal);
        },
      }).porter(alice, pendant.channelId, avant.channelId),
    ).rejects.toThrow(SummaryNotFoundError);
    for (const channelId of [supprime.channelId, pendant.channelId])
      expect(
        await database
          .select()
          .from(subjectSummaries)
          .where(eq(subjectSummaries.channelId, channelId)),
      ).toEqual([]);
  });

  test("la personne écrit dans le sujet pendant que le modèle résume : rien n'est écrit, rien n'arrive en tête", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([[avant.threadId, [said("Prépare la note.")]]]),
      ),
      ecrire: async (excerpt, signal) => {
        // Son premier message part, d'un onglet qui a renoncé à attendre le résumé.
        await database
          .update(channels)
          .set({ lastMessageAt: new Date() })
          .where(eq(channels.id, apres.channelId));
        return writer().ecrire(excerpt, signal);
      },
    });
    await expect(
      service.porter(alice, apres.channelId, avant.channelId),
    ).rejects.toThrow("This topic has started");
    expect(await service.lire(alice, apres.channelId)).toBeNull();
    const premier = said("Bonjour.");
    expect(await service.garde([premier], apres.threadId)).toEqual([premier]);
  });

  test("un fil source illisible (la base, le runner) : le sujet commence sans résumé, et le dit", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const { ecrire, excerpts } = writer();
    const service = createResumeDuSujet({
      database,
      transcript: {
        getThreadMessages: async () => {
          // Une erreur de base peut porter sa connexion dans son texte.
          throw Object.assign(
            new Error(
              "connexion à la base perdue : postgres://openbot:motdepasse@db:5432",
            ),
            { status: 500, name: "DatabaseError" },
          );
        },
      },
      ecrire,
    });
    const journal = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(
        await service.porter(alice, apres.channelId, avant.channelId),
      ).toMatchObject({ state: "absent", reason: "error", message: null });
      const lignes = journal.mock.calls.map((call) => call.join(" "));
      const ligne = lignes.find((each) =>
        each.includes("subject-summary-source-unreadable"),
      );
      // Le nom de l'erreur seul, jamais son texte.
      expect(JSON.parse(ligne ?? "{}")).toEqual({
        type: "subject-summary-source-unreadable",
        channelId: apres.channelId,
        error: "DatabaseError",
      });
      for (const each of lignes) {
        expect(each).not.toContain("connexion à la base perdue");
        expect(each).not.toContain("motdepasse");
      }
    } finally {
      journal.mockRestore();
    }
    expect(await service.lire(alice, apres.channelId)).toMatchObject({
      state: "absent",
      reason: "error",
    });
    expect(excerpts).toHaveLength(0);
  });

  test("un secret du sujet précédent ne part pas au modèle, et un secret recopié par le modèle n'est ni gardé ni porté", async () => {
    const alice = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const { ecrire, excerpts } = writer(
      "La personne a configuré l'export (password=hunter2-Secret, token: sk-abc123def456ghi789).",
    );
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([
          [
            avant.threadId,
            [
              said(
                "Configure l'export avec password=hunter2-Secret et token: sk-abc123def456ghi789.",
              ),
              replied("C'est fait avec la clé fournie."),
            ],
          ],
        ]),
      ),
      ecrire,
    });
    const porte = await service.porter(alice, apres.channelId, avant.channelId);
    expect(excerpts).toHaveLength(1);
    const [ligne] = await database
      .select()
      .from(subjectSummaries)
      .where(eq(subjectSummaries.channelId, apres.channelId));
    for (const lu of [
      excerpts[0],
      ligne?.text,
      porte.message?.content,
      JSON.stringify(await service.garde([said("Reprenons.")], apres.threadId)),
    ]) {
      expect(lu).toContain("[private value]");
      expect(lu).not.toContain("hunter2");
      expect(lu).not.toContain("sk-abc123def456ghi789");
    }
  });
});

describe("les routes du résumé", () => {
  test("lire, porter et retirer, pour la personne seule", async () => {
    const alice = await person();
    const bob = await person();
    const agentId = await bot();
    const avant = await sujet(alice.id, agentId);
    const apres = await sujet(alice.id, agentId);
    const service = createResumeDuSujet({
      database,
      transcript: transcript(
        new Map([[avant.threadId, [said("Trie ma boîte."), ...mailRead()]]]),
      ),
      ecrire: writer().ecrire,
    });
    let actor = alice.id;
    const asActor: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: actor,
        email: `${actor}@exemple.test`,
        role: "user",
      });
      await next();
    };
    const app = new Hono<{ Variables: AppVariables }>().route(
      "/api/channels",
      createResumeRoutes(service, asActor),
    );
    const call = (path: string, init?: RequestInit) =>
      app.request(`http://escouade.test/api/channels/${path}`, init);
    const post = (path: string, body?: unknown) =>
      call(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    expect(await (await call(`${apres.channelId}/summary`)).json()).toEqual({
      summary: null,
    });
    const missing = await post(`${apres.channelId}/summary`, {});
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "request.invalid" });

    const porte = await post(`${apres.channelId}/summary`, {
      from: avant.channelId,
    });
    expect(porte.status).toBe(200);
    const { summary } = (await porte.json()) as {
      summary: { state: string; outside: boolean };
    };
    expect(summary).toMatchObject({ state: "carried", outside: true });

    actor = bob.id;
    const ailleurs = await call(`${apres.channelId}/summary`);
    expect(ailleurs.status).toBe(404);
    expect(await ailleurs.json()).toMatchObject({
      code: "conversation.not_found",
    });
    expect((await post(`${apres.channelId}/summary/remove`)).status).toBe(404);

    actor = alice.id;
    const retire = await post(`${apres.channelId}/summary/remove`);
    expect(retire.status).toBe(200);
    expect(await retire.json()).toMatchObject({
      summary: { removed: true, outside: true },
    });
  });
});
