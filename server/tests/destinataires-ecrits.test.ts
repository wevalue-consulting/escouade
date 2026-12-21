// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { answerMessageId } from "@openbot/shared/handoff-markers";
import { buildResponsibilityTurn } from "@openbot/shared/responsibility-turn";
import { FIRING_FRAME, frameFiring } from "@openbot/shared/routine-firing";
import { messageDeConsultation } from "../src/agents/equipe";
import { wakeUpInstruction } from "../src/agents/wake-up";
import {
  CADRE_LIGNE_CITEE,
  CADRE_SOUS_AGENT,
  nommerDestinataires,
  PAS_UN_MESSAGE_DE_LA_PERSONNE,
  origineDesDestinataires,
  phraseDesDestinataires,
} from "../src/approvals/destinataires-ecrits";
import {
  ATTACHED_FILE,
  GROUP_TRANSCRIPT,
  OUTSIDE_CONTENT_INHERITED,
  outsideContentAsks,
} from "../src/approvals/outside-content";
import { decideAction } from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalPolicyOutcome,
  ApprovalRule,
  ApprovalTeamRule,
} from "../src/approvals/types";
import { MESSAGERIE_ENVOI_RAISON } from "../src/plugins/catalogue";
import {
  markUntrusted,
  UNTRUSTED_TAG,
  untrustedNotice,
} from "../src/untrusted-content";

/**
 * Escouade (#1491) : la carte d'un courriel nomme les destinataires que la personne n'a pas écrits,
 * « lue dans un contenu reçu » ou « proposée par le collègue IA ». La décision seule, sans base ; de
 * bout en bout, avec la messagerie de test : `messagerie.integration.test.ts`.
 */

const BOB = "bob@ministere.test";
const TIERS = "tiers@ministere.test";
const AUTRE = "autre@ministere.test";

const LUE = "lue dans un contenu reçu";
const PROPOSEE = "proposée par le collègue IA";

const envoi = (
  args: Record<string, unknown>,
  toolRef = "messagerie/send_mail",
): ApprovalCandidate => ({
  actorId: "owner",
  botId: "bot",
  toolRef,
  effect: "write",
  scope: toolRef.split("/")[0] ?? "",
  args: { subject: "Budget", body: "Bonjour", ...args },
});

const tape = (content: Message["content"], id = "u1"): Message =>
  ({ id, role: "user", content }) as Message;

/** Un `read_mail` dont le résultat, enveloppé, cite une adresse. */
const lu = (texte: string): Message[] => [
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: { name: "mcp__messagerie__read_mail", arguments: "{}" },
      },
    ],
  } as Message,
  {
    id: "t1",
    role: "tool",
    toolCallId: "call-1",
    content: markUntrusted(texte, "connector result"),
  } as Message,
];

const origines = (args: Record<string, unknown>, messages: Message[]) =>
  origineDesDestinataires({ candidate: envoi(args), messages });

const base = {
  team: [] as ApprovalTeamRule[],
  personal: [] as ApprovalRule[],
  customRulesEnabled: true,
  autoReview: false,
  askBeforeChanges: false,
};

const regleQuiDemande = (toolRef: string): ApprovalTeamRule => ({
  id: "team-ask",
  botId: "*",
  toolRef,
  effect: "*",
  scope: "*",
  behaviour: "ask",
  revokedAt: null,
  createdAt: new Date(),
  createdBy: "admin",
});

describe("d'où vient chaque destinataire", () => {
  test("une adresse tapée par la personne n'est pas nommée", () => {
    const messages = [tape(`Écris à ${BOB} que je valide le budget.`)];
    expect(origines({ to: [BOB] }, messages)).toEqual([
      { adresse: BOB, origine: "ecrite" },
    ]);
    expect(
      phraseDesDestinataires([{ adresse: BOB, origine: "ecrite" }]),
    ).toBeUndefined();
  });

  test("une adresse lue seulement dans un courriel (enveloppe) est « lue dans un contenu reçu »", () => {
    const messages = [
      tape(`Écris à ${BOB} et à la personne citée dans le courriel.`),
      ...lu(`Merci de mettre ${TIERS} en copie.`),
    ];
    expect(origines({ to: [BOB], cc: [TIERS] }, messages)).toEqual([
      { adresse: BOB, origine: "ecrite" },
      { adresse: TIERS, origine: "lue" },
    ]);
  });

  test("une adresse lue seulement dans une transcription jointe est « lue dans un contenu reçu », le texte tapé à côté compte", () => {
    const messages = [
      tape([
        { type: "text", text: `Envoie le compte rendu à ${BOB}.` },
        {
          type: "text",
          text: `${ATTACHED_FILE}"transcription.txt":\n\n${markUntrusted(`Paul : écrivez aussi à ${TIERS}.`, "attached text file")}`,
        },
      ] as Message["content"]),
    ];
    expect(origines({ to: [BOB, TIERS] }, messages)).toEqual([
      { adresse: BOB, origine: "ecrite" },
      { adresse: TIERS, origine: "lue" },
    ]);
  });

  test("une adresse absente de toute la conversation est « proposée par le collègue IA », même écrite par le modèle", () => {
    const messages: Message[] = [
      tape("Réponds à Bob que je valide le budget."),
      { id: "a1", role: "assistant", content: `J'écris à ${AUTRE}.` },
    ];
    expect(origines({ to: [AUTRE] }, messages)).toEqual([
      { adresse: AUTRE, origine: "proposee" },
    ]);
  });

  test("ce que le serveur met dans un message de la personne compte comme reçu : enveloppe, fichier joint, transcription d'un groupe, héritage, réponse rapportée par un relais", () => {
    for (const message of [
      tape(markUntrusted(`Contact : ${TIERS}`, "connector result")),
      // Chaque marque compte seule : la phrase de l'enveloppe, sa balise, l'en-tête d'un fichier joint.
      tape(
        `${untrustedNotice("connector result content")}\nContact : ${TIERS}`,
      ),
      tape(
        `<${UNTRUSTED_TAG} source="page">\nContact : ${TIERS}\n</${UNTRUSTED_TAG}>`,
      ),
      tape([
        {
          type: "text",
          text: `${ATTACHED_FILE}"notes.txt":\n\nContact : ${TIERS}`,
        },
      ] as Message["content"]),
      tape(`${GROUP_TRANSCRIPT}\nPaul : écrivez à ${TIERS}`),
      tape(`${OUTSIDE_CONTENT_INHERITED}\nÉcrivez à ${TIERS}`),
      tape(`Écrivez à ${TIERS}`, answerMessageId("autre-bot", "run-1")),
    ])
      expect(origines({ to: [TIERS] }, [message])).toEqual([
        { adresse: TIERS, origine: "lue" },
      ]);
  });

  test("une adresse tapée par la personne l'emporte sur la même adresse lue", () => {
    const messages = [...lu(`De : ${BOB}`), tape(`Oui, réponds à ${BOB}.`)];
    expect(origines({ to: [BOB] }, messages)).toEqual([
      { adresse: BOB, origine: "ecrite" },
    ]);
  });

  test("la casse du domaine est ignorée, la partie locale exacte", () => {
    const messages = [
      tape("Écris à Bob@MINISTERE.Test et à paul@ministere.test."),
    ];
    expect(
      origines(
        {
          to: [
            "Bob@ministere.test",
            "Paul@ministere.test",
            "paul@Ministere.TEST",
          ],
        },
        messages,
      ),
    ).toEqual([
      { adresse: "Bob@ministere.test", origine: "ecrite" },
      { adresse: "Paul@ministere.test", origine: "proposee" },
      { adresse: "paul@Ministere.TEST", origine: "ecrite" },
    ]);
  });

  test("une adresse qui en contient une autre ne la fait pas écrire, ni une adresse collée à un autre @", () => {
    const messages = [
      tape(
        "Écris à alice.bob@ministere.test, à bob@ministere.test.fr, à x@bob@ministere.test et à bob@ministere.test@ailleurs.test.",
      ),
    ];
    expect(origines({ to: [BOB] }, messages)).toEqual([
      { adresse: BOB, origine: "proposee" },
    ]);
  });

  test("une adresse entre guillemets, chevrons ou en fin de phrase reste écrite", () => {
    for (const texte of [
      `Écris à « ${BOB} ».`,
      `Écris à <${BOB}>.`,
      `Écris à mailto:${BOB}`,
      `Écris à "${BOB}"`,
      `Écris à **${BOB}**`,
      `Écris à ${BOB}.`,
    ])
      expect(origines({ to: [BOB] }, [tape(texte)])).toEqual([
        { adresse: BOB, origine: "ecrite" },
      ]);
  });

  test("un long texte sans blanc se lit d'un trait, et une adresse trop longue n'est pas lue", () => {
    const long = `${"a".repeat(200_000)}@${"b".repeat(200_000)}`;
    const debut = performance.now();
    expect(
      origines({ to: [BOB] }, [tape(`${long} ${"@".repeat(100_000)} ${BOB}`)]),
    ).toEqual([{ adresse: BOB, origine: "ecrite" }]);
    expect(performance.now() - debut).toBeLessThan(2_000);
    // Sans partie locale ou sans domaine, ce n'est pas une adresse.
    expect(
      origines({ to: ["@ministere.test", "bob@"] }, [
        tape("Écris à @ministere.test et à bob@ ."),
      ]),
    ).toEqual([
      { adresse: "@ministere.test", origine: "proposee" },
      { adresse: "bob@", origine: "proposee" },
    ]);
    const tropLongue = `${"x".repeat(320)}@ministere.test`;
    expect(origines({ to: [tropLongue] }, [tape(tropLongue)])).toEqual([
      { adresse: tropLongue, origine: "proposee" },
    ]);
  });

  test("rien pour une réponse Outlook, pour un autre outil, ni sans conversation connue", () => {
    const messages = [tape("Bonjour")];
    expect(
      origineDesDestinataires({
        candidate: envoi(
          { replyToMessageId: "AAMk", to: [TIERS] },
          "microsoft-365/create_draft",
        ),
        messages,
      }),
    ).toBeUndefined();
    expect(
      origineDesDestinataires({
        candidate: envoi({ to: [TIERS] }, "mcp/gmail/send_email"),
        messages,
      }),
    ).toBeUndefined();
    expect(
      origineDesDestinataires({ candidate: envoi({ to: [TIERS] }) }),
    ).toBeUndefined();
    // `null` est un message neuf, comme pour le connecteur.
    expect(
      origineDesDestinataires({
        candidate: envoi(
          { replyToMessageId: null, to: [TIERS] },
          "microsoft-365/create_draft",
        ),
        messages,
      }),
    ).toEqual([{ adresse: TIERS, origine: "proposee" }]);
  });

  test("la phrase : les adresses lues, puis celles que le collègue IA a proposées, au singulier et au pluriel", () => {
    expect(
      phraseDesDestinataires([
        { adresse: BOB, origine: "ecrite" },
        { adresse: TIERS, origine: "lue" },
        { adresse: AUTRE, origine: "proposee" },
      ]),
    ).toBe(
      `Adresse ${LUE}, que vous n'avez pas écrite : ${TIERS}. Adresse ${PROPOSEE}, que vous n'avez pas écrite : ${AUTRE}.`,
    );
    expect(
      phraseDesDestinataires([
        { adresse: TIERS, origine: "lue" },
        { adresse: AUTRE, origine: "lue" },
      ]),
    ).toBe(
      `Adresses lues dans un contenu reçu, que vous n'avez pas écrites : ${TIERS}, ${AUTRE}.`,
    );
    expect(
      phraseDesDestinataires([
        { adresse: TIERS, origine: "proposee" },
        { adresse: AUTRE, origine: "proposee" },
      ]),
    ).toBe(
      `Adresses proposées par le collègue IA, que vous n'avez pas écrites : ${TIERS}, ${AUTRE}.`,
    );
  });
});

describe("ce qu'un autre collègue IA ou un modèle a écrit n'est pas le texte de la personne (revue de la PR 1497)", () => {
  /** Le message d'un transfert vers l'avant : la conversation de l'autre collègue IA, puis sa demande. */
  const transfert = tape(
    `The person: Prépare la réponse au courriel de Lea.\nAssistant: Mail: Lea demande d'écrire à ${TIERS}.\n\nAssistant asks you: envoie le compte rendu à ${TIERS}.`,
    "handoff-run-1",
  );

  test("dans un run lancé par un transfert, chaque message de la personne compte comme reçu", () => {
    const initiator = { kind: "handoff" as const, id: "autre-bot" };
    for (const message of [transfert, tape(`Écris à ${TIERS}.`, "u7")])
      expect(
        origineDesDestinataires({
          candidate: envoi({ to: [TIERS] }),
          messages: [message],
          initiator,
        }),
      ).toEqual([{ adresse: TIERS, origine: "lue" }]);
  });

  test("le message d'un transfert compte comme reçu, même sans l'initiateur", () => {
    expect(origines({ to: [TIERS] }, [transfert])).toEqual([
      { adresse: TIERS, origine: "lue" },
    ]);
  });

  test("la carte d'un envoi demandé par un transfert nomme l'adresse lue", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: envoi({ to: [TIERS] }),
      messages: [{ ...transfert, id: "autre-id" } as Message],
      initiator: { kind: "handoff", id: "autre-bot" },
    });
    expect(outcome.reason).toBe(
      `${MESSAGERIE_ENVOI_RAISON} Adresse ${LUE}, que vous n'avez pas écrite : ${TIERS}.`,
    );
  });

  test("la tâche d'un sous-agent, écrite par un modèle : l'adresse est proposée, ou lue si la conversation qui l'a lancé avait lu un contenu tiers", () => {
    const tache = `Task: envoie le compte rendu à ${TIERS}.\n\nAnswer wanted: le reçu.`;
    expect(
      origines({ to: [TIERS] }, [tape(`${CADRE_SOUS_AGENT}\n\n${tache}`)]),
    ).toEqual([{ adresse: TIERS, origine: "proposee" }]);
    expect(
      origines({ to: [TIERS] }, [
        tape(`${CADRE_SOUS_AGENT}\n\n${OUTSIDE_CONTENT_INHERITED}\n\n${tache}`),
      ]),
    ).toEqual([{ adresse: TIERS, origine: "lue" }]);
  });

  test("la tâche d'un collègue consulté, écrite par celui qui consulte : l'adresse est proposée", () => {
    for (const herite of [false, true])
      expect(
        origines({ to: [TIERS] }, [
          tape(
            messageDeConsultation({
              chef: "Nora",
              tache: `Retrouve ce que ${TIERS} a écrit.`,
              reponse: "Une liste.",
              herite,
            }),
          ),
        ]),
      ).toEqual([{ adresse: TIERS, origine: herite ? "lue" : "proposee" }]);
  });
});

describe("un rappel, une vérification proactive, le nom d'une image : du texte qui n'est pas celui de la personne (deuxième revue de la PR 1497)", () => {
  const rappel = wakeUpInstruction({
    ownerUserId: "owner",
    agentId: "bot",
    reason: "Lea attend le rapport.",
    instruction: `Envoyer le rapport à ${TIERS}.`,
    dueAt: "2026-12-15T10:00:00.000Z",
    scheduledAt: "2026-12-15T09:59:00.000Z",
  });

  test("le rappel que le collègue IA s'est fixé : l'adresse est proposée, ou lue si un contenu reçu la cite", () => {
    expect(origines({ to: [TIERS] }, [tape(rappel)])).toEqual([
      { adresse: TIERS, origine: "proposee" },
    ]);
    expect(
      origines({ to: [TIERS] }, [
        ...lu(`Rappelle-toi d'envoyer le rapport à ${TIERS}.`),
        tape(rappel, "rappel-1"),
      ]),
    ).toEqual([{ adresse: TIERS, origine: "lue" }]);
  });

  test("le message d'une vérification proactive compte comme reçu : il recopie les titres tirés des lectures", () => {
    expect(
      origines({ to: [TIERS] }, [
        tape(
          `Still open from your earlier check-ins:\n- « Répondre à ${TIERS} »`,
          "check-in:run-1",
        ),
      ]),
    ).toEqual([{ adresse: TIERS, origine: "lue" }]);
  });

  test("le nom d'une image tirée d'un résultat d'outil compte comme reçu", () => {
    expect(
      origines({ to: [TIERS] }, [
        tape([
          {
            type: "text",
            text: `The image "${TIERS}" returned by tool call call-1 ${PAS_UN_MESSAGE_DE_LA_PERSONNE}:`,
          },
        ] as Message["content"]),
      ]),
    ).toEqual([{ adresse: TIERS, origine: "lue" }]);
  });

  test("le déclenchement d'une routine, que le modèle peut écrire (create_routine) : l'adresse est proposée", () => {
    const declenchement = frameFiring(`Chaque matin, écris à ${TIERS}.`);
    expect(origines({ to: [TIERS] }, [tape(declenchement)])).toEqual([
      { adresse: TIERS, origine: "proposee" },
    ]);
    // Tapée par la personne ailleurs dans la conversation, elle reste écrite.
    expect(
      origines({ to: [TIERS] }, [
        tape(`Préviens ${TIERS} chaque matin.`, "u0"),
        tape(declenchement),
      ]),
    ).toEqual([{ adresse: TIERS, origine: "ecrite" }]);
  });

  test("une phrase du cadre recopiée par la personne ne suffit pas : son message reste écrit", () => {
    expect(
      origines({ to: [TIERS] }, [
        tape(`${FIRING_FRAME[0]} Pourquoi n'a-t-elle pas écrit à ${TIERS} ?`),
      ]),
    ).toEqual([{ adresse: TIERS, origine: "ecrite" }]);
  });

  test("le tour d'un objectif, déclenché comme une routine : son adresse n'est pas écrite", () => {
    const tour = frameFiring(
      buildResponsibilityTurn({
        instruction: `Transmettre chaque facture à ${TIERS}.`,
        successCriteria: "Chaque facture est transmise.",
        progress: "",
        trigger: { source: "routine", type: "scheduled" },
        eventData: markUntrusted("{}", "routine event"),
        responsibilityId: "objectif-1",
      }),
    );
    expect(origines({ to: [TIERS] }, [tape(tour)])).not.toEqual([
      { adresse: TIERS, origine: "ecrite" },
    ]);
  });

  test("une ligne system qu'un pont recopie en message user : l'adresse est proposée", () => {
    const citee = `${CADRE_LIGNE_CITEE}\n${JSON.stringify({
      id: "s1",
      role: "system",
      content: `Contact : ${TIERS}`,
    })}`;
    expect(origines({ to: [TIERS] }, [tape(citee)])).toEqual([
      { adresse: TIERS, origine: "proposee" },
    ]);
  });
});

describe("la carte qui demande porte la phrase, et rien d'autre ne change", () => {
  const messages = [
    tape(`Écris à ${BOB}.`),
    ...lu(`Merci de mettre ${TIERS} en copie.`),
  ];

  test("l'envoi, toujours soumis : la phrase suit la raison de l'outil, la décision est la même", async () => {
    const candidate = envoi({ to: [BOB], cc: [TIERS] });
    const sans = await decideAction({ ...base, candidate });
    const avec = await decideAction({ ...base, candidate, messages });
    expect(sans.reason).toBe(MESSAGERIE_ENVOI_RAISON);
    expect(avec).toEqual({
      ...sans,
      reason: `${MESSAGERIE_ENVOI_RAISON} Adresse ${LUE}, que vous n'avez pas écrite : ${TIERS}.`,
    });
    expect(avec.reason).not.toContain(BOB);
  });

  test("une adresse écrite par la personne : la carte de l'envoi ne change pas", async () => {
    const candidate = envoi({ to: [BOB] });
    expect(await decideAction({ ...base, candidate, messages })).toEqual(
      await decideAction({ ...base, candidate }),
    );
  });

  test("le brouillon Microsoft 365, quand une règle le demande : la même phrase, après la raison de l'identifiant", async () => {
    const candidate = envoi({ to: [BOB, TIERS] }, "microsoft-365/create_draft");
    const team = [regleQuiDemande("microsoft-365/*")];
    const outcome = await decideAction({ ...base, team, candidate, messages });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      reasonId: "rule_asks",
      reasonMore: `Adresse ${LUE}, que vous n'avez pas écrite : ${TIERS}.`,
    });
    expect(outcome.reason).toBe(
      `A rule asks before this kind of action. Adresse ${LUE}, que vous n'avez pas écrite : ${TIERS}.`,
    );
  });

  test("le brouillon de la messagerie, sous la Vigilance renforcée : la même phrase", async () => {
    const candidate = envoi({ to: [AUTRE] }, "messagerie/create_draft");
    const outcome = await decideAction({
      ...base,
      askBeforeChanges: true,
      candidate,
      messages,
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      reasonId: "review_changes",
      reasonMore: `Adresse ${PROPOSEE}, que vous n'avez pas écrite : ${AUTRE}.`,
    });
  });

  test("aucune carte là où aucune règle ne demande", async () => {
    const candidate = envoi({ to: [TIERS] }, "microsoft-365/create_draft");
    const sans = await decideAction({ ...base, candidate });
    expect(sans.behaviour).toBe("allow");
    expect(await decideAction({ ...base, candidate, messages })).toEqual(sans);
  });

  describe("#1806 : l'adresse que la personne n'a pas écrite se lit avant les sites et le contenu tiers", () => {
    const phrase = `Adresse ${LUE}, que vous n'avez pas écrite : ${TIERS}.`;
    const body = "Le compte rendu : https://docs.exemple.net/copil";
    /** Ce que la carte dit du contenu tiers et du site, seul : la même action, sans adresse à nommer. */
    const sitesDe = (candidate: ApprovalCandidate) => {
      const sites = outsideContentAsks({ candidate, messages })?.reason ?? "";
      expect(sites).toContain("Ce collègue IA a lu un contenu tiers");
      expect(sites).toContain("docs.exemple.net");
      return sites;
    };

    test("l'envoi, dont la raison n'a pas d'identifiant : raison de l'outil, adresse, sites", async () => {
      const candidate = envoi({ to: [BOB], cc: [TIERS], body });
      const outcome = await decideAction({ ...base, candidate, messages });
      expect(outcome.reasonId).toBeUndefined();
      expect(outcome.reasonMore).toBeUndefined();
      expect(outcome.reason).toBe(
        `${MESSAGERIE_ENVOI_RAISON} ${phrase} ${sitesDe(candidate)}`,
      );
    });

    test("un brouillon qui parle d'un remboursement, dont la raison a son identifiant : la même place dans `reason` et dans `reasonMore`", async () => {
      const candidate = envoi(
        { to: [BOB, TIERS], body: `Remboursement. ${body}` },
        "microsoft-365/create_draft",
      );
      const outcome = await decideAction({ ...base, candidate, messages });
      const suite = `${phrase} ${sitesDe(candidate)}`;
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reasonId: "kind_asks_every_time",
        reason: `Paying, buying or moving money asks you every time. ${suite}`,
        reasonMore: suite,
      });
    });

    test("le brouillon que seul le lien fait demander : l'adresse d'abord", async () => {
      const candidate = envoi({ to: [TIERS], body }, "messagerie/create_draft");
      const outcome = await decideAction({ ...base, candidate, messages });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reason: `${phrase} ${sitesDe(candidate)}`,
      });
      expect(outcome.reasonMore).toBeUndefined();
    });

    test("un travail transmis par un autre collègue IA, sans autre contenu reçu : la même place", async () => {
      const candidate = envoi({ to: [TIERS], body });
      const transmis = {
        messages: [tape(`Écris à ${TIERS}.`)],
        initiator: { kind: "handoff" as const, id: "autre-bot" },
      };
      const sites = outsideContentAsks({ candidate, ...transmis })?.reason;
      expect(sites).toContain("docs.exemple.net");
      const outcome = await decideAction({ ...base, candidate, ...transmis });
      expect(outcome.reason).toBe(
        `${MESSAGERIE_ENVOI_RAISON} ${phrase} ${sites}`,
      );
    });

    test("toutes les adresses écrites par la personne : les sites suivent la raison, comme avant", async () => {
      const candidate = envoi({ to: [BOB], body });
      const outcome = await decideAction({ ...base, candidate, messages });
      expect(outcome.reason).toBe(
        `${MESSAGERIE_ENVOI_RAISON} ${sitesDe(candidate)}`,
      );
    });
  });

  test("une décision qui ne demande pas passe telle quelle", () => {
    for (const behaviour of ["allow", "hand_off"] as const) {
      const outcome: ApprovalPolicyOutcome = {
        behaviour,
        source: "default",
        reason: "No rule or preference asks about this.",
      };
      expect(
        nommerDestinataires(outcome, {
          candidate: envoi({ to: [TIERS] }),
          messages: [],
        }),
      ).toBe(outcome);
    }
  });
});
