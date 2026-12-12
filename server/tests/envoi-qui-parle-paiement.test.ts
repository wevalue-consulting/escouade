// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#808, revue de la PR 807) : un envoi, un partage ou une publication dont le texte parle
 * d'argent ou de compte garde les protections d'un envoi.
 *
 * Les mots d'un paiement ou d'un réglage de sécurité se lisent partout dans l'action, arguments
 * compris, et passent devant l'envoi (`safetyRequirement` dans approvals/policy.ts). Un courriel qui
 * parle de remboursement avait donc la carte d'un paiement, et il n'était plus un envoi reconnu
 * (`recognizedSend`) : sa carte pouvait masquer un secret, que « Autoriser une fois » envoyait en
 * clair (#232, #482), ne pas montrer son 21e destinataire (#485), et coupait son texte à 2 000
 * caractères. Il garde maintenant la carte du paiement, qui demande, et il reste un envoi reconnu :
 * refusé avant elle s'il cache un secret ou si elle ne le montrait pas en entier, montré en entier
 * sinon. En anglais comme en français.
 *
 * Par application connectée, le refus et la carte entière sont aussi vérifiés de bout en bout dans
 * `tasks-connected-apps.integration.test.ts`. Par l'ordinateur, un message qui cache un secret était
 * déjà refusé avant #808, quelle que soit la page (#721) : son test reste ici comme garde, pas comme
 * preuve.
 *
 * Deuxième revue de la PR 807 : une telle action suit aussi le réglage de l'administrateur le plus
 * strict de ses deux catégories, et une autorisation durable seulement si elle les atteint toutes les
 * deux (fin du fichier).
 */
import { describe, expect, test } from "bun:test";
import {
  CUT_ON_CARD,
  SECRET_HIDDEN_ON_CARD,
} from "../src/approvals/always-ask";
import {
  decideAction,
  recognizedSend,
  safetyRequirement,
} from "../src/approvals/policy";
import {
  type ActionKind,
  type ActionKindPolicy,
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalConversationGrant,
  type ApprovalGate,
  ApprovalRefusedError,
  type ApprovalRule,
  approvalPreview,
  hidesSecret,
  WHOLE_TEXT_LIMITS,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotResult } from "../src/computer/schema";

/** L'appel d'un outil d'application, comme `plugins/plugin-store/calls.ts` le passe à la porte. */
const outil = (
  toolRef: string,
  args: Record<string, unknown>,
  effect: ApprovalCandidate["effect"] = "write",
): ApprovalCandidate => {
  const [serverId = "", toolName = ""] = toolRef.split("/");
  return {
    actorId: "personne-808",
    botId: "bot-808",
    toolRef,
    effect,
    scope: serverId,
    args,
    target: { serverId, toolName, effect },
  };
};

const courriel = (corps: Record<string, unknown>) =>
  outil("composio/GMAIL_SEND_EMAIL", {
    recipient_email: "sam@example.org",
    ...corps,
  });

/**
 * L'action en français, la même en anglais, la catégorie de sa carte (le paiement ou le réglage de
 * sécurité, qui passe devant) et celle de l'envoi qu'elle reste.
 */
const ENVOIS: [
  string,
  ApprovalCandidate,
  ApprovalCandidate,
  "payments" | "security_settings",
  "sending" | "sharing" | "publishing",
][] = [
  [
    "un courriel sur un remboursement",
    courriel({ body: "Le remboursement de vos frais est en cours." }),
    courriel({ body: "Your refund is on its way." }),
    "payments",
    "sending",
  ],
  [
    "un courriel de remerciement pour un paiement",
    courriel({ body: "Merci pour votre paiement." }),
    courriel({ body: "Thank you for your payment." }),
    "payments",
    "sending",
  ],
  [
    "un courriel du service facturation",
    courriel({ subject: "Service facturation", body: "Bonjour." }),
    courriel({ subject: "Billing department", body: "Hello." }),
    "payments",
    "sending",
  ],
  [
    "un courriel sur une demande d'achat",
    courriel({ body: "Votre demande d'achat est validée." }),
    courriel({ body: "Your purchase request is approved." }),
    "payments",
    "sending",
  ],
  [
    "un courriel qui annonce un rapport rendu public",
    courriel({ body: "Nous allons rendre public le rapport." }),
    courriel({ body: "We will make public the report." }),
    "security_settings",
    "sending",
  ],
  [
    "un courriel qui demande de fermer un compte",
    courriel({ body: "Merci de fermer le compte de M. Martin." }),
    courriel({ body: "Please close the account of Mr Martin." }),
    "security_settings",
    "sending",
  ],
  [
    "le message Slack de la revue",
    outil("slack/send_message", {
      text: "Le paiement est validé. Accès : Bearer zz808porteur",
    }),
    outil("slack/send_message", {
      text: "The payment went through. Access: Bearer zz808porteur",
    }),
    "payments",
    "sending",
  ],
  [
    "une invitation dont la description parle de paiement",
    outil("composio/GOOGLECALENDAR_CREATE_EVENT", {
      summary: "Point",
      description: "Calendrier des paiements",
      attendees: ["sam@example.org"],
    }),
    outil("composio/GOOGLECALENDAR_CREATE_EVENT", {
      summary: "Sync",
      description: "Payment schedule",
      attendees: ["sam@example.org"],
    }),
    "payments",
    "sending",
  ],
  [
    "un partage dont le message parle de virement",
    outil("composio/GOOGLEDRIVE_ADD_FILE_SHARING_PREFERENCE", {
      file_id: "f-808",
      email_message: "Voici le justificatif du virement.",
    }),
    outil("composio/GOOGLEDRIVE_ADD_FILE_SHARING_PREFERENCE", {
      file_id: "f-808",
      email_message: "Here is the bank transfer receipt.",
    }),
    "payments",
    "sharing",
  ],
  [
    "une publication sur le remboursement des frais",
    outil("composio/LINKEDIN_CREATE_LINKED_IN_POST", {
      commentary: "Le remboursement des frais de transport évolue.",
    }),
    outil("composio/LINKEDIN_CREATE_LINKED_IN_POST", {
      commentary: "Our refund policy for travel costs is changing.",
    }),
    "payments",
    "publishing",
  ],
];

describe("un envoi qui parle d'argent ou de compte reste un envoi reconnu (#808)", () => {
  test.each(ENVOIS)(
    "%s : la carte du paiement, et les protections d'un envoi",
    (_, francais, anglais, carte, envoi) => {
      for (const action of [francais, anglais]) {
        // La carte reste celle du paiement ou du réglage de sécurité : elle demande.
        expect(safetyRequirement(action)).toMatchObject({
          id: carte,
          behaviour: "ask",
        });
        // Et l'action reste un envoi reconnu : refusée avant la carte si elle cache un secret ou si
        // la carte ne la montrait pas en entier, montrée en entier sinon.
        expect(recognizedSend(action)).toBe(envoi);
      }
    },
  );

  test("le message Slack de la revue cache un secret : il est de ceux que l'on refuse avant la carte", () => {
    const [, francais, anglais] =
      ENVOIS.find(([nom]) => nom === "le message Slack de la revue") ?? [];
    for (const action of [francais, anglais]) {
      if (!action) throw new Error("Le message de la revue manque.");
      expect(recognizedSend(action)).toBe("sending");
      expect(hidesSecret(action.args)).toBe(true);
    }
  });

  test("un texte long qui parle de remboursement se montre en entier sur la carte", () => {
    const long = `Compte rendu. ${"Le remboursement des frais passe à 30 jours. ".repeat(60)}Fin 808.`;
    expect(long.length).toBeGreaterThan(2000);
    const action = courriel({ body: long });
    expect(safetyRequirement(action)?.id).toBe("payments");
    expect(recognizedSend(action)).toBe("sending");
    expect(approvalPreview(action.args, 0, WHOLE_TEXT_LIMITS)).toEqual(
      action.args,
    );
  });
});

describe("ce qui n'est pas un envoi le reste, même quand il parle d'argent (#808)", () => {
  test("un paiement seul n'est pas un envoi", () => {
    for (const action of [
      outil("stripe/pay_invoice", { invoice: "in_808" }),
      outil("outils-metier/payer_facture", { facture: "f-808" }),
      outil("outils-metier/effectuer_virement", { montant: 10 }),
    ]) {
      expect(safetyRequirement(action)?.id).toBe("payments");
      expect(recognizedSend(action)).toBeUndefined();
    }
  });

  test("une suppression qui parle de paiement n'est pas un envoi non plus", () => {
    for (const action of [
      outil("stripe/delete_payment_method", { id: "pm_808" }),
      outil("composio/GMAIL_DELETE_MESSAGE", {
        message_id: "m-808",
        note: "relance de paiement",
      }),
    ]) {
      expect(safetyRequirement(action)?.id).toBe("payments");
      expect(recognizedSend(action)).toBeUndefined();
    }
  });

  test("un brouillon qui parle de paiement n'envoie rien", () => {
    for (const body of [
      "Merci pour votre paiement.",
      "Thanks for your payment.",
    ]) {
      const brouillon = outil("composio/GMAIL_CREATE_EMAIL_DRAFT", {
        recipient_email: "sam@example.org",
        body,
      });
      expect(safetyRequirement(brouillon)?.id).toBe("payments");
      expect(recognizedSend(brouillon)).toBeUndefined();
    }
  });

  test("la mémoire du collègue IA reste la sienne, même quand elle parle de paiement", () => {
    const memoire = outil("memory/share_note", {
      note: "Le paiement du loyer est le 5.",
    });
    expect(safetyRequirement(memoire)?.id).toBe("payments");
    expect(recognizedSend(memoire)).toBeUndefined();
    expect(
      safetyRequirement(outil("memory/share_note", { note: "Réunion lundi." })),
    ).toBeUndefined();
  });

  test("une lecture n'est rien, même quand elle parle de paiement", () => {
    const lecture = outil(
      "composio/GMAIL_FETCH_EMAILS",
      { query: "paiement" },
      "read",
    );
    expect(safetyRequirement(lecture)).toBeUndefined();
    expect(recognizedSend(lecture)).toBeUndefined();
  });

  test("un identifiant reste un identifiant, envoyé ou non", () => {
    expect(
      recognizedSend(
        outil("crm/update_contact", {
          note: "Nouveau mot de passe du portail.",
        }),
      ),
    ).toBe("credentials");
    expect(
      recognizedSend(
        outil("slack/send_message", {
          text: "Le mot de passe du wifi change.",
        }),
      ),
    ).toBe("credentials");
  });
});

/*
 * Par l'ordinateur des collègues IA : une frappe suivie d'Entrée dans une zone de message, sur une
 * page dont le chemin dit « facturation » ou « billing ». Le chemin en fait un paiement, Entrée dans
 * la zone de message un envoi (`pressesSend`).
 */
const SEAT = botSeat("bot-808");
const ACTOR = { id: "personne-808" };

async function ordinateur(url: string) {
  const snapshot: SnapshotResult = {
    snapshotId: 8,
    url,
    title: "Messagerie",
    truncated: false,
    elements: [{ ref: "e1", role: "textbox", name: "Message" }],
  };
  const calls: string[] = [];
  const rows: AuditEventInput[] = [];
  const asked: ApprovalCandidate[] = [];
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const fetchImpl = (async (address: string) => {
    const path = new URL(address).pathname;
    if (path === "/snapshot") return Response.json(snapshot);
    calls.push(path.slice(1));
    return Response.json({ action: path.slice(1), url, elapsedMs: 1 });
  }) as unknown as typeof fetch;
  // Une porte qui laisse passer sans carte : le refus doit venir avant elle, quelle que soit sa réponse.
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    return undefined;
  };
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate,
  });
  await gateway.snapshot(SEAT);
  /** Taper dans la zone de message et appuyer sur Entrée, sous l'appel du modèle. */
  const envoyer = (text: string, call: Record<string, unknown> = {}) => {
    const args = { ref: "e1", text, submit: true, snapshotId: 8 };
    const continuation: ApprovalContinuation = {
      runId: "run-808",
      threadId: "thread-808",
      toolCallId: "call-808",
      toolName: "computer_type",
      args: { ...args, ...call },
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    };
    return withApprovalContext(continuation, () =>
      gateway.type(SEAT, ACTOR, args),
    );
  };
  return { envoyer, calls, rows, asked };
}

const PAGES = [
  "https://banque.example/facturation/messagerie",
  "https://bank.example/billing/messages",
];

const mentions = Array.from({ length: 21 }, (_, i) => `@zz808personne${i + 1}`);

describe("un message envoyé par l'ordinateur sur une page de facturation (#808)", () => {
  test.each(PAGES)(
    "sur %s, un message que sa carte ne montrerait pas en entier est refusé avant elle",
    async (page) => {
      const { envoyer, calls, rows, asked } = await ordinateur(page);
      const refused = await envoyer("Le compte rendu est en ligne.", {
        mentions,
      }).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(CUT_ON_CARD);
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows[0]?.payload).toMatchObject({ refusal: "cut_on_card" });
      expect(JSON.stringify(rows)).not.toContain("zz808");
    },
  );

  test.each(PAGES)(
    "sur %s, un message qui cache un secret est refusé avant la carte, comme partout par l'ordinateur (#721, vrai avant #808)",
    async (page) => {
      const { envoyer, calls, rows, asked } = await ordinateur(page);
      const refused = await envoyer("Accès : Bearer zz808porteur").catch(
        (error: unknown) => error,
      );

      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      expect(JSON.stringify(rows)).not.toContain("zz808");
    },
  );

  test.each(PAGES)(
    "sur %s, un message long va à la porte comme un paiement, et sa carte le montre en entier",
    async (page) => {
      const { envoyer, calls, asked } = await ordinateur(page);
      const text = `Compte rendu. ${"Les effectifs passent de 40 à 32. ".repeat(80)}Fin 808.`;
      expect(text.length).toBeGreaterThan(2000);
      await envoyer(text);

      expect(asked).toHaveLength(1);
      const [candidate] = asked;
      if (!candidate) throw new Error("La porte n'a pas été consultée.");
      expect(safetyRequirement(candidate)?.id).toBe("payments");
      expect(recognizedSend(candidate)).toBe("sending");
      expect(approvalPreview(candidate.args, 0, WHOLE_TEXT_LIMITS)).toEqual(
        candidate.args,
      );
      expect(calls).toEqual(["type"]);
    },
  );
});

/*
 * Deuxième revue de la PR 807 : une action de deux catégories (un paiement, un identifiant ou un
 * réglage de sécurité qui est aussi un envoi ou une suppression) suit le réglage de l'administrateur
 * le plus strict des deux, et une autorisation durable, « Toujours ici » ou « Pour cette
 * conversation », seulement si elle atteint les deux. La décision seule (`decideAction`), comme la
 * porte la demande.
 */
const frappeEnvoyee = (pageUrl: string, text: string): ApprovalCandidate => ({
  actorId: "personne-808",
  botId: "bot-808",
  toolRef: "computer_type",
  effect: "write",
  scope: new URL(pageUrl).host,
  args: { ref: "e1", text, submit: true },
  target: { pageUrl, element: { role: "textbox", name: "Message" } },
});

const suppression = (note: string) =>
  outil("composio/GOOGLEDRIVE_DELETE_FILE", { file_id: "f-808", note });

/** L'action en français, la même en anglais, la catégorie de sa carte et la seconde. */
const DEUX_CATEGORIES: [
  string,
  ApprovalCandidate,
  ApprovalCandidate,
  ActionKind,
  ActionKind,
][] = [
  [
    "un courriel sur un remboursement",
    courriel({ body: "Le remboursement de vos frais est en cours." }),
    courriel({ body: "Your refund is on its way." }),
    "payments",
    "sending",
  ],
  [
    "un courriel sur une demande d'achat",
    courriel({ body: "Votre demande d'achat est validée." }),
    courriel({ body: "Your purchase request is approved." }),
    "payments",
    "sending",
  ],
  [
    "un courriel qui donne le mot de passe du wifi",
    courriel({ body: "Le mot de passe du wifi change." }),
    courriel({ body: "The wifi password changes." }),
    "credentials",
    "sending",
  ],
  [
    "un message tapé puis envoyé sur une page de facturation",
    frappeEnvoyee("https://banque.example/facturation/messagerie", "Bonjour"),
    frappeEnvoyee("https://bank.example/billing/messages", "Hello"),
    "payments",
    "sending",
  ],
  [
    "un fichier supprimé dont la note parle de paiement",
    suppression("relance de paiement"),
    suppression("payment reminder"),
    "payments",
    "deleting",
  ],
];

/** « Toujours ici », tel que la carte de cette catégorie l'enregistre. */
const toujoursIci = (
  action: ApprovalCandidate,
  kind: ActionKind,
): ApprovalRule => ({
  id: `toujours-${kind}`,
  ownerUserId: action.actorId,
  botId: action.botId,
  toolRef: action.toolRef,
  effect: action.effect,
  scope: action.scope,
  behaviour: "allow",
  account: null,
  kind,
  revokedAt: null,
  createdAt: new Date(),
});

/** « Pour cette conversation », tel que la carte de cette catégorie l'enregistre. */
const pourLaConversation = (
  action: ApprovalCandidate,
  kind: ActionKind,
): ApprovalConversationGrant => ({
  id: `conversation-${kind}`,
  ownerUserId: action.actorId,
  threadId: "thread-808",
  approvalId: `carte-${kind}`,
  botId: action.botId,
  toolRef: action.toolRef,
  effect: action.effect,
  scope: action.scope,
  account: null,
  kind,
  createdAt: new Date(),
});

const decide = (
  action: ApprovalCandidate,
  actionKinds: Partial<Record<ActionKind, ActionKindPolicy>> | undefined,
  answers: {
    personal?: ApprovalRule[];
    conversation?: ApprovalConversationGrant[];
  } = {},
) =>
  decideAction({
    candidate: action,
    team: [],
    personal: answers.personal ?? [],
    conversation: answers.conversation ?? [],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
    ...(actionKinds ? { actionKinds } : {}),
  });

describe("une action de deux catégories suit le plus strict des deux réglages (#808)", () => {
  test.each(DEUX_CATEGORIES)(
    "%s : sa carte est de la première catégorie",
    (_nom, francais, anglais, premiere) => {
      expect(safetyRequirement(francais)?.id).toBe(premiere);
      expect(safetyRequirement(anglais)?.id).toBe(premiere);
    },
  );

  test.each(DEUX_CATEGORIES)(
    "%s, sans réglage : la carte de la première catégorie demande, fermée",
    async (_nom, francais, anglais, premiere) => {
      for (const action of [francais, anglais])
        expect(await decide(action, undefined)).toMatchObject({
          behaviour: "ask",
          kind: premiere,
          closed: true,
        });
    },
  );

  test.each(DEUX_CATEGORIES)(
    "%s, la seconde catégorie réglée « Les membres le font eux-mêmes » : l'action leur revient",
    async (_nom, francais, anglais, _premiere, seconde) => {
      for (const action of [francais, anglais])
        expect(await decide(action, { [seconde]: "hand_off" })).toMatchObject({
          behaviour: "hand_off",
          kind: seconde,
        });
    },
  );

  test.each(DEUX_CATEGORIES)(
    "%s, la première rouverte et « Toujours ici » posé sur sa carte, la seconde par défaut : la carte demande, fermée",
    async (_nom, francais, anglais, premiere, seconde) => {
      for (const action of [francais, anglais])
        expect(
          await decide(
            action,
            { [premiere]: "open" },
            { personal: [toujoursIci(action, premiere)] },
          ),
        ).toMatchObject({ behaviour: "ask", kind: seconde, closed: true });
    },
  );

  test.each(DEUX_CATEGORIES)(
    "%s, la première rouverte et « Pour cette conversation » donné sur sa carte, la seconde par défaut : la carte demande, fermée",
    async (_nom, francais, anglais, premiere, seconde) => {
      for (const action of [francais, anglais])
        expect(
          await decide(
            action,
            { [premiere]: "open" },
            { conversation: [pourLaConversation(action, premiere)] },
          ),
        ).toMatchObject({ behaviour: "ask", kind: seconde, closed: true });
    },
  );

  test.each(DEUX_CATEGORIES)(
    "%s, les deux rouvertes : une autorisation pour une seule ne suffit pas, et la carte reste fermée",
    async (_nom, francais, anglais, premiere, seconde) => {
      const ouvertes = { [premiere]: "open", [seconde]: "open" } as const;
      for (const action of [francais, anglais])
        for (const kind of [premiere, seconde]) {
          expect(
            await decide(action, ouvertes, {
              personal: [toujoursIci(action, kind)],
            }),
          ).toMatchObject({ behaviour: "ask", kind: premiere, closed: true });
          expect(
            await decide(action, ouvertes, {
              conversation: [pourLaConversation(action, kind)],
            }),
          ).toMatchObject({ behaviour: "ask", kind: premiere, closed: true });
        }
    },
  );

  test.each(DEUX_CATEGORIES)(
    "%s, les deux rouvertes et une autorisation pour chacune : l'action passe",
    async (_nom, francais, anglais, premiere, seconde) => {
      const ouvertes = { [premiere]: "open", [seconde]: "open" } as const;
      for (const action of [francais, anglais])
        expect(
          await decide(action, ouvertes, {
            personal: [toujoursIci(action, premiere)],
            conversation: [pourLaConversation(action, seconde)],
          }),
        ).toMatchObject({ behaviour: "allow" });
    },
  );

  test("une action d'une seule catégorie, rouverte, garde toutes les réponses de sa carte", async () => {
    for (const action of [
      courriel({ body: "Bonjour, voici le compte rendu." }),
      courriel({ body: "Hello, here are the minutes." }),
    ]) {
      const outcome = await decide(action, { sending: "open" });
      expect(outcome).toMatchObject({ behaviour: "ask", kind: "sending" });
      expect(outcome.closed).toBeUndefined();
      expect(
        await decide(
          action,
          { sending: "open" },
          { personal: [toujoursIci(action, "sending")] },
        ),
      ).toMatchObject({ behaviour: "allow" });
    }
  });
});
