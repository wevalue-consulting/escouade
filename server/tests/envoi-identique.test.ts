// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";
import {
  avecEnvoiIdentique,
  COURRIEL_DEJA_PARTI,
  COURRIEL_PEUT_ETRE_PARTI,
  envoiFait,
} from "../src/approvals/envoi-identique";
import {
  type MailReceipt,
  notSentMail,
  smtpReceipt,
  uncertainMail,
} from "../src/approvals/mail";
import {
  type ApprovalPolicyOutcome,
  type ApprovalRecord,
  type ApprovalStore,
  approvalAction,
} from "../src/approvals/types";

/*
 * #1492 (case 3 de #1050) : la carte d'un envoi de la messagerie en attente, dont un même courriel
 * autorisé une fois dans la même conversation est parti, ou peut-être parti, le dit et porte
 * `readReasonFirst`. Demandes fabriquées, comme dans `mail-receipt.test.ts` : chaque issue d'un envoi
 * se lit sans serveur. La messagerie de test le prouve de bout en bout dans
 * `messagerie.integration.test.ts`.
 */

const OWNER = "alice";
const BOB = "bob@ministere.test";
const PAUL = "paul@ministere.test";
const ENVOI = {
  to: [BOB],
  cc: [PAUL],
  subject: "Compte rendu du comité",
  body: "Bonjour, voici le compte rendu. Alice",
};
const THREAD = "sujet-1";
const RAISON =
  "Le courriel part chez ses destinataires dès qu'il est envoyé, depuis votre adresse : chaque envoi vous est soumis, et seulement vers les domaines de l'organisation.";
const POLICY: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "safety",
  closed: true,
  reason: RAISON,
};

let numero = 0;
function demande(
  champs: Partial<Omit<ApprovalRecord, "action">> & {
    thread?: string;
    args?: Record<string, unknown>;
    toolRef?: string;
    policy?: ApprovalPolicyOutcome;
  } = {},
): ApprovalRecord {
  numero += 1;
  const { thread = THREAD, args = ENVOI, toolRef, policy, ...record } = champs;
  const action = approvalAction({
    actorId: OWNER,
    botId: "bot",
    toolRef: toolRef ?? "messagerie/send_mail",
    effect: "write",
    scope: "messagerie",
    args,
    continuation: {
      runId: `run-${numero}`,
      threadId: thread,
      toolCallId: `appel-${numero}`,
      toolName: "mcp__messagerie__send_mail",
      args,
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  });
  return {
    id: `demande-${numero}`,
    ownerUserId: OWNER,
    status: "pending",
    decision: null,
    result: null,
    createdAt: new Date(),
    decidedAt: null,
    consumedAt: null,
    completedAt: null,
    ...record,
    action: { ...action, policy: policy ?? POLICY },
  };
}

/** Un « Autoriser une fois » pris par l'envoi, avec le reçu que le transport a posé. */
function envoye(
  mail: MailReceipt | undefined,
  champs: Parameters<typeof demande>[0] = {},
  error?: string,
): ApprovalRecord {
  return demande({
    status: "completed",
    decision: "allow_once",
    decidedAt: new Date(),
    consumedAt: new Date(),
    completedAt: new Date(),
    result: {
      content: "réponse",
      ...(error ? { error } : {}),
      ...(mail ? { mail } : {}),
    },
    ...champs,
  });
}

const accepte = smtpReceipt([BOB, PAUL], [BOB, PAUL], []);
const partiel = smtpReceipt([BOB, PAUL], [BOB], [PAUL]);
const refuse = smtpReceipt([BOB, PAUL], [], [BOB, PAUL]);

const sansMagasin: Pick<ApprovalStore, "servedLike"> = {};

async function carte(
  attente: ApprovalRecord,
  autres: readonly ApprovalRecord[],
  store: Pick<ApprovalStore, "servedLike"> = sansMagasin,
) {
  return avecEnvoiIdentique(store, OWNER, attente, [attente, ...autres]);
}

describe("ce qu'a fait l'accord d'un envoi (#1492)", () => {
  test("le piège est armé : les reçus fabriqués sont ceux que le transport rend", () => {
    expect(accepte.outcome).toBe("accepted");
    expect(partiel.outcome).toBe("partial");
    expect(refuse.outcome).toBe("rejected");
  });

  test("parti : accepté, ou accepté en partie", () => {
    expect(envoiFait(envoye(accepte))).toBe("parti");
    expect(envoiFait(envoye(partiel))).toBe("parti");
  });

  test("peut-être parti : retour incertain, réponse perdue, accord pris sans résultat, résultat sans reçu", () => {
    expect(envoiFait(envoye(uncertainMail(), {}, "coupé"))).toBe("peut-etre");
    expect(envoiFait(envoye(undefined, {}, OUTCOME_UNKNOWN))).toBe("peut-etre");
    // Même un reçu « non envoyé » ne vaut rien sous une réponse perdue (`reviewedMail`).
    expect(envoiFait(envoye(notSentMail(), {}, OUTCOME_UNKNOWN))).toBe(
      "peut-etre",
    );
    expect(
      envoiFait(envoye(undefined, { status: "consumed", result: null })),
    ).toBe("peut-etre");
    // La carte de cet envoi dit « Envoi incertain » : la suivante ne dit pas moins.
    expect(envoiFait(envoye(undefined))).toBe("peut-etre");
    expect(envoiFait(envoye(undefined, {}, "Erreur après l'envoi"))).toBe(
      "peut-etre",
    );
  });

  test("rien n'est parti : non envoyé, refusé par le serveur, refusé par la personne, accord jamais pris", () => {
    expect(envoiFait(envoye(notSentMail(), {}, "accès refusé"))).toBe(
      undefined,
    );
    expect(envoiFait(envoye(refuse, {}, "toutes refusées"))).toBe(undefined);
    expect(
      envoiFait(
        demande({
          status: "completed",
          decision: "deny",
          decidedAt: new Date(),
          result: { content: "refus", error: "refus" },
        }),
      ),
    ).toBe(undefined);
    // Autorisée, pas encore reprise : l'accord n'a rien fait partir.
    expect(
      envoiFait(
        demande({
          status: "approved",
          decision: "allow_once",
          decidedAt: new Date(),
        }),
      ),
    ).toBe(undefined);
    // Refusée à la reprise, avant l'envoi (`mailRefusedBeforeUse`) : jamais prise.
    expect(
      envoiFait(
        envoye(notSentMail(), { consumedAt: null }, "domaine retiré avant"),
      ),
    ).toBe(undefined);
    expect(
      envoiFait(envoye(undefined, { consumedAt: null }, "Non exécutée")),
    ).toBe(undefined);
    expect(envoiFait(demande())).toBe(undefined);
  });
});

describe("la carte d'un envoi identique, à la lecture (#1492)", () => {
  test("déjà parti : la phrase, après la raison, et `readReasonFirst`", async () => {
    for (const mail of [accepte, partiel]) {
      const attente = demande();
      const lue = await carte(attente, [envoye(mail)]);
      expect(lue.action.policy).toEqual({
        ...POLICY,
        reason: `${RAISON} ${COURRIEL_DEJA_PARTI}`,
        readReasonFirst: true,
      });
      // Rien n'est écrit : la demande lue garde ce qu'elle était.
      expect(attente.action.policy).toEqual(POLICY);
    }
  });

  test("peut-être parti : incertain, réponse perdue, accord pris sans résultat", async () => {
    for (const autre of [
      envoye(uncertainMail(), {}, "coupé"),
      envoye(undefined, {}, OUTCOME_UNKNOWN),
      envoye(undefined, { status: "consumed", result: null }),
    ]) {
      const lue = await carte(demande(), [autre]);
      expect(lue.action.policy).toMatchObject({
        reason: `${RAISON} ${COURRIEL_PEUT_ETRE_PARTI}`,
        readReasonFirst: true,
      });
    }
  });

  test("« parti » l'emporte sur « peut-être », quel que soit l'ordre", async () => {
    const incertain = envoye(uncertainMail(), {}, "coupé");
    const accepteIci = envoye(accepte);
    for (const autres of [
      [incertain, accepteIci],
      [accepteIci, incertain],
    ])
      expect((await carte(demande(), autres)).action.policy?.reason).toBe(
        `${RAISON} ${COURRIEL_DEJA_PARTI}`,
      );
  });

  test("aucun avertissement : non envoyé, refusé par le serveur, refusé par la personne, accord pas encore pris", async () => {
    for (const autre of [
      envoye(notSentMail(), {}, "accès refusé"),
      envoye(refuse, {}, "toutes refusées"),
      demande({
        status: "completed",
        decision: "deny",
        result: { content: "refus", error: "refus" },
      }),
      demande({ status: "approved", decision: "allow_once" }),
      envoye(notSentMail(), { consumedAt: null }, "refus avant l'envoi"),
    ]) {
      const attente = demande();
      expect(await carte(attente, [autre])).toBe(attente);
    }
  });

  test("aucun avertissement : autre conversation, autre texte, autre destinataire, autre outil", async () => {
    for (const autre of [
      envoye(accepte, { thread: "autre-sujet" }),
      envoye(accepte, { args: { ...ENVOI, body: `${ENVOI.body}.` } }),
      envoye(accepte, { args: { ...ENVOI, to: [PAUL], cc: [BOB] } }),
    ]) {
      const attente = demande();
      expect(await carte(attente, [autre])).toBe(attente);
    }
    // Un brouillon du même texte n'envoie rien.
    const brouillon = envoye(accepte, { toolRef: "messagerie/create_draft" });
    const attente = demande();
    expect(await carte(attente, [brouillon])).toBe(attente);
  });

  test("seule une carte en attente avertit, et jamais par elle-même", async () => {
    const parti = envoye(accepte);
    expect(await carte(parti, [envoye(accepte)])).toBe(parti);
    for (const status of [
      "approved",
      "consumed",
      "completed",
      "denied",
    ] as const) {
      const lue = demande({ status });
      expect(await carte(lue, [envoye(accepte)])).toBe(lue);
    }
    // Une demande dont l'accord a servi n'avertit pas sa propre carte, même relue en attente.
    const meme = envoye(accepte);
    const relue = { ...meme, status: "pending" as const };
    expect(await avecEnvoiIdentique(sansMagasin, OWNER, relue, [meme])).toBe(
      relue,
    );
  });

  test("le partage privé et les autres outils ne sont pas lus ici, même par le magasin", async () => {
    const lus: unknown[] = [];
    const magasin = {
      servedLike: async (...input: unknown[]) => {
        lus.push(input);
        return [];
      },
    };
    const partage = demande({ toolRef: "openbot/private_share" });
    const autre = envoye(accepte, { toolRef: "openbot/private_share" });
    expect(await carte(partage, [autre], magasin)).toBe(partage);
    // Une empreinte égale ne suffit pas : l'outil de la carte et celui de l'envoi comptent aussi.
    const envoi = envoye(accepte);
    const memeEmpreinte = {
      ...partage,
      action: { ...partage.action, actionDigest: envoi.action.actionDigest },
    };
    expect(await carte(memeEmpreinte, [envoi], magasin)).toBe(memeEmpreinte);
    expect(lus).toEqual([]);
    const attente = demande();
    const brouillonForge = {
      ...envoi,
      action: { ...envoi.action, toolRef: "messagerie/create_draft" },
    };
    expect(await carte(attente, [brouillonForge])).toBe(attente);
  });

  test("seul un « Autoriser une fois » compte, comme dans l'index du magasin", async () => {
    // Un envoi n'accepte pas d'autre réponse que « Autoriser une fois » ou « Refuser » ; une demande
    // qui en porterait une autre n'avertit pas, comme `servedLike` ne la rendrait pas.
    for (const decision of ["allow_conversation", "allow_always"] as const) {
      const attente = demande();
      expect(await carte(attente, [envoye(accepte, { decision })])).toBe(
        attente,
      );
    }
  });

  test("une raison qui a son identifiant reçoit aussi la phrase dans `reasonMore`", async () => {
    const avecId = demande({
      policy: { ...POLICY, reasonId: "review_changes", reasonMore: "Avant." },
    });
    expect(
      (await carte(avecId, [envoye(accepte)])).action.policy,
    ).toMatchObject({
      reason: `${RAISON} ${COURRIEL_DEJA_PARTI}`,
      reasonMore: `Avant. ${COURRIEL_DEJA_PARTI}`,
      readReasonFirst: true,
    });
    const sansSuite = demande({
      policy: { ...POLICY, reasonId: "review_changes" },
    });
    expect(
      (await carte(sansSuite, [envoye(accepte)])).action.policy?.reasonMore,
    ).toBe(COURRIEL_DEJA_PARTI);
  });

  test("une carte enregistrée sans raison reçoit la phrase seule, fermée, et `readReasonFirst`", async () => {
    const fabriquee = demande();
    const { policy: _sansRaison, ...action } = fabriquee.action;
    const sansRaison = { ...fabriquee, action };
    expect(sansRaison.action).not.toHaveProperty("policy");
    for (const [autre, phrase] of [
      [envoye(accepte), COURRIEL_DEJA_PARTI],
      [envoye(uncertainMail(), {}, "coupé"), COURRIEL_PEUT_ETRE_PARTI],
    ] as const)
      expect((await carte(sansRaison, [autre])).action.policy).toEqual({
        behaviour: "ask",
        source: "safety",
        closed: true,
        reason: phrase,
        readReasonFirst: true,
      });
  });

  test("au-delà des 100 dernières demandes : le magasin retrouve l'envoi par son index", async () => {
    const attente = demande();
    const lus: unknown[] = [];
    const retrouve = (records: ApprovalRecord[]) => ({
      servedLike: async (owner: string, key: unknown) => {
        lus.push({ owner, key });
        return records;
      },
    });
    // Rien parmi les demandes lues : le magasin, pour ce courriel, cette conversation, hors de la carte.
    const lue = await avecEnvoiIdentique(
      retrouve([envoye(accepte)]),
      OWNER,
      attente,
      [attente],
    );
    expect(lue.action.policy?.reason).toBe(`${RAISON} ${COURRIEL_DEJA_PARTI}`);
    expect(lus).toEqual([
      {
        owner: OWNER,
        key: {
          toolRef: "messagerie/send_mail",
          actionDigest: attente.action.actionDigest,
          threadId: THREAD,
          exceptId: attente.id,
        },
      },
    ]);
    // « Peut-être » parmi les demandes lues, « parti » au-delà : « parti ».
    const incertain = envoye(uncertainMail(), {}, "coupé");
    expect(
      (
        await avecEnvoiIdentique(retrouve([envoye(accepte)]), OWNER, attente, [
          attente,
          incertain,
        ])
      ).action.policy?.reason,
    ).toBe(`${RAISON} ${COURRIEL_DEJA_PARTI}`);
    // Et l'inverse garde « peut-être ».
    expect(
      (
        await avecEnvoiIdentique(retrouve([]), OWNER, attente, [
          attente,
          incertain,
        ])
      ).action.policy?.reason,
    ).toBe(`${RAISON} ${COURRIEL_PEUT_ETRE_PARTI}`);
    // Ce que le magasin rend passe par le même filtre : autre conversation, non envoyé.
    for (const autre of [
      envoye(accepte, { thread: "autre-sujet" }),
      envoye(notSentMail(), {}, "accès refusé"),
    ])
      expect(
        await avecEnvoiIdentique(retrouve([autre]), OWNER, attente, [attente]),
      ).toBe(attente);
    // « Parti » parmi les demandes lues : le magasin n'est pas lu.
    lus.length = 0;
    await avecEnvoiIdentique(retrouve([]), OWNER, attente, [
      attente,
      envoye(accepte),
    ]);
    expect(lus).toEqual([]);
  });

  test("les phrases : déjà parti, peut-être déjà envoyé et vérifier auprès d'un destinataire", () => {
    expect(COURRIEL_DEJA_PARTI).toContain("déjà parti");
    expect(COURRIEL_DEJA_PARTI).toContain("une seconde fois");
    expect(COURRIEL_PEUT_ETRE_PARTI).toContain("peut-être déjà été envoyé");
    expect(COURRIEL_PEUT_ETRE_PARTI).toContain(
      "Vérifiez auprès d'un destinataire avant de l'autoriser",
    );
  });
});
