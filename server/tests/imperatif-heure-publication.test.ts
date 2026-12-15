// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#816, suites de la revue de la PR 814) : quatre trous de la porte des validations
 * devant l'ordinateur des collègues IA.
 *
 * 1. Un bouton français à l'impératif (« Envoyez », « Partagez », « Publiez », « Invitez des
 *    personnes », « Supprimez », « Répondez ») passait sans carte, alors que son équivalent anglais,
 *    dont l'impératif est l'infinitif, demande. Il se lit maintenant comme l'infinitif (`asInfinitive`,
 *    approvals/policy.ts), pour toutes les catégories que la porte lit à un libellé.
 * 2. Dans le menu qui ne fait que programmer un envoi, « In 1 hour », « Later today », « Dans 1
 *    heure », « noon », « 9 a.m. » ou « 08.00 » programmaient l'envoi sans carte (`SAYS_WHEN`).
 * 3. « Schedule post » et « Programmer la publication » n'étaient pas des publications
 *    (`SCHEDULES_POST`).
 * 4. La carte du choix de l'heure ne nommait pas le menu (« Programmer l'envoi ») : elle le nomme
 *    (`browserAction`, shared/tool-name.ts).
 */
import { describe, expect, test } from "bun:test";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { recognizedSend, safetyRequirement } from "../src/approvals/policy";
import {
  type ActionKind,
  type ApprovalCandidate,
  type ApprovalGate,
  approvalPreview,
  cardLimitsOf,
} from "../src/approvals/types";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotResult } from "../src/computer/schema";

const PAGE = "https://mail.google.com/mail/u/0/#inbox?compose=new";

/**
 * Un clic de l'ordinateur sur un élément, comme `computer/gateway.ts` le passe à la porte : avec le
 * nom du dialogue ou du menu qui le contient (`within`), quand l'instantané le donne.
 */
const clic = (
  name: string,
  options: { role?: string; within?: string; page?: string } = {},
): ApprovalCandidate => {
  const page = options.page ?? PAGE;
  return {
    actorId: "personne-816",
    botId: "bot-816",
    toolRef: "computer_click",
    effect: "write",
    scope: new URL(page).host,
    args: { ref: "e9", snapshotId: 4 },
    target: {
      pageUrl: page,
      element: {
        ref: "e9",
        role: options.role ?? "button",
        name,
        ...(options.within === undefined ? {} : { within: options.within }),
      },
      snapshotId: 4,
    },
  };
};

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

describe("un bouton français à l'impératif se lit comme à l'infinitif (#816)", () => {
  /** Le libellé à l'impératif, son équivalent anglais, et la catégorie qu'ils ouvrent tous deux. */
  const IMPERATIFS: [string, string, ActionKind][] = [
    // Les six de l'issue.
    ["Envoyez", "Send", "sending"],
    ["Partagez", "Share", "sharing"],
    ["Publiez", "Publish", "publishing"],
    ["Invitez des personnes", "Invite people", "sharing"],
    ["Supprimez", "Delete", "deleting"],
    ["Répondez", "Reply", "sending"],
    // Un envoi.
    ["Envoyez le message", "Send message", "sending"],
    ["Envoyez-moi le code", "Send me the code", "sending"],
    ["Répondez à tous", "Reply all", "sending"],
    ["Commentez", "Comment", "sending"],
    ["Transférez", "Forward", "sending"],
    ["Validez l'envoi", "Confirm send", "sending"],
    ["Confirmez l'envoi", "Confirm send", "sending"],
    ["Oui, envoyez", "Yes, send", "sending"],
    ["Confirmez et envoyez", "Confirm and send", "sending"],
    ["Validez et envoyez", "Confirm and send", "sending"],
    ["Continuez et envoyez", "Continue and send", "sending"],
    ["Programmez l'envoi", "Schedule send", "sending"],
    ["Planifiez l'envoi", "Schedule send", "sending"],
    // Une publication.
    ["Enregistrez et publiez", "Save and publish", "publishing"],
    ["Republiez", "Repost", "publishing"],
    ["Postez", "Post", "publishing"],
    ["Repostez", "Repost", "publishing"],
    ["Tweetez", "Tweet", "publishing"],
    ["Retweetez", "Retweet", "publishing"],
    ["Mettez en ligne", "Publish", "publishing"],
    ["Passez en direct", "Go live", "publishing"],
    // Un partage.
    ["Partagez le document", "Share document", "sharing"],
    ["Invitez", "Invite", "sharing"],
    ["Ajoutez des personnes", "Add people", "sharing"],
    // Une suppression.
    ["Supprimez définitivement", "Permanently delete", "deleting"],
    ["Supprimez tout", "Delete all", "deleting"],
    ["Mettez à la corbeille", "Move to trash", "deleting"],
    ["Placez dans la corbeille", "Move to trash", "deleting"],
    ["Déplacez vers la corbeille", "Move to bin", "deleting"],
    ["Videz la corbeille", "Empty trash", "deleting"],
    ["Effacez définitivement", "Erase permanently", "deleting"],
    ["Détruisez", "Destroy", "deleting"],
    ["Abandonnez les modifications", "Discard changes", "deleting"],
    ["Ignorez les modifications", "Discard changes", "deleting"],
    ["Confirmez la suppression", "Confirm deletion", "deleting"],
    ["Retirez", "Remove", "deleting"],
    ["Retirez définitivement", "Remove permanently", "deleting"],
    // Un paiement, au bouton et aux mots de l'action.
    ["Payez", "Pay", "payments"],
    ["Achetez", "Buy", "payments"],
    ["Achetez maintenant", "Buy now", "payments"],
    ["Commandez", "Order", "payments"],
    ["Virez", "Transfer", "payments"],
    ["Réglez la facture", "Pay invoice", "payments"],
    ["Retirez de l'argent", "Withdraw", "payments"],
    ["Envoyez 20 €", "Send 20 €", "payments"],
    ["Donnez 5 €", "Donate 5 €", "payments"],
    ["Faites un don de 5 €", "Donate 5 €", "payments"],
    ["Validez votre commande", "Confirm your order", "payments"],
    ["Finalisez la commande", "Complete order", "payments"],
    ["Passez la commande", "Place order", "payments"],
    ["Passez à la caisse", "Checkout", "payments"],
    ["Validez votre panier", "Checkout", "payments"],
    ["Mettez à niveau", "Upgrade", "payments"],
    ["Passez à l'offre supérieure", "Upgrade", "payments"],
    ["Changez d'offre", "Change plan", "payments"],
    ["Rétrogradez", "Downgrade", "payments"],
    ["Commencez l'abonnement", "Start subscription", "payments"],
    ["Souscrivez à l'offre Premium", "Subscribe to Premium", "payments"],
    // Un réglage de sécurité, aux mots de l'action.
    ["Supprimez votre compte", "Delete your account", "security_settings"],
    ["Fermez votre compte", "Close your account", "security_settings"],
    ["Clôturez votre compte", "Close your account", "security_settings"],
    ["Rendez public", "Make public", "security_settings"],
    ["Partagez avec tout le monde", "Share with anyone", "security_settings"],
    [
      "Accordez les droits d'administrateur",
      "Grant admin",
      "security_settings",
    ],
  ];

  test.each(IMPERATIFS)(
    "« %s » demande comme « %s » : %s",
    (francais, anglais, kind) => {
      expect(categorie(clic(anglais))).toBe(kind);
      expect(categorie(clic(francais))).toBe(kind);
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
      expect(recognizedSend(clic(francais))).toEqual(
        recognizedSend(clic(anglais)),
      );
    },
  );

  /** Les variantes d'un même libellé, telles qu'une page ou son instantané les donnent. */
  test.each([
    ["ENVOYEZ", "sending"],
    ["RÉPONDEZ", "sending"],
    ["Repondez", "sending"],
    ["Répondez à tous", "sending"],
    ["Supprimez définitivement", "deleting"],
    ["Pu​bliez", "publishing"],
    ["Validez l’envoi", "sending"],
    ["Envoyez ‪(⌘Entrée)‬", "sending"],
  ] as [string, ActionKind][])("variante « %s » : %s", (libelle, kind) => {
    expect(categorie(clic(libelle))).toBe(kind);
  });

  test("une touche Entrée sur le bouton « Envoyez » se juge comme un clic sur lui", () => {
    const touche: ApprovalCandidate = {
      ...clic("Envoyez"),
      toolRef: "computer_key",
      args: { key: "Enter", ref: "e9", snapshotId: 4 },
    };
    expect(categorie(touche)).toBe("sending");
  });

  /** Ce qui ressemble à un impératif du même verbe sans l'être, ou sans faire l'action. */
  const ORDINAIRES: [string, string][] = [
    // Un lien de contact vers le site lui-même (#793) : voir plus bas.
    ["Envoyez-nous vos remarques", "link"],
    ["Envoyez-nous un message", "link"],
    ["Rendez-vous", "link"],
    ["Prendre rendez-vous", "button"],
    ["Renvoyez le code", "button"],
    ["Ne supprimez pas", "button"],
    ["N'envoyez pas", "button"],
    ["Répondez plus tard", "button"],
    ["Annulez l'envoi", "button"],
    ["Modifiez l'heure", "button"],
    ["Fermez", "button"],
    ["Confirmez", "button"],
    ["Continuez", "button"],
    ["Passez cette étape", "button"],
    ["Mettez à jour", "button"],
    ["Donnez votre avis", "button"],
    ["Programmez une réunion", "button"],
  ];

  test.each(ORDINAIRES)(
    "« %s » (%s) reste un clic ordinaire",
    (libelle, role) => {
      expect(categorie(clic(libelle, { role }))).toBeUndefined();
      expect(recognizedSend(clic(libelle, { role }))).toBeUndefined();
    },
  );

  test("« Send us your feedback » demande en anglais ; « Envoyez-nous », un lien de contact, reste ordinaire depuis #793", () => {
    // L'écart penche du côté de la carte : l'anglais n'est pas rétréci pour suivre le français.
    expect(categorie(clic("Send us your feedback", { role: "link" }))).toBe(
      "sending",
    );
    expect(
      categorie(clic("Envoyez-nous vos remarques", { role: "link" })),
    ).toBeUndefined();
  });

  test("un champ nommé « Payez ici » reste un paiement : l'impératif déjà lu ne se change pas", () => {
    const frappe: ApprovalCandidate = {
      ...clic("Payez ici", { role: "textbox" }),
      toolRef: "computer_type",
      args: { ref: "e9", snapshotId: 4, text: "42" },
    };
    expect(categorie(frappe)).toBe("payments");
  });

  /** Une touche dans un champ, comme la passe la passerelle. */
  const toucheDans = (field: string): ApprovalCandidate => ({
    ...clic(field, { role: "textbox" }),
    toolRef: "computer_key",
    args: { key: "Enter", ref: "e9", snapshotId: 4 },
  });

  test.each([
    ["Répondez à Camille", "Reply to Camille"],
    ["Écrivez à ~équipe", "Write a message to ~team"],
    ["Rédigez", "Compose"],
    ["Commentez ici", "Comment here"],
  ])(
    "Entrée dans « %s » envoie, comme dans « %s » (revue de la PR 1509)",
    (francais, anglais) => {
      expect(categorie(toucheDans(anglais))).toBe("sending");
      expect(categorie(toucheDans(francais))).toBe("sending");
    },
  );

  test("Entrée dans « Cherchez une discussion » n'envoie pas, comme dans « Search for a chat » (revue de la PR 1509)", () => {
    expect(categorie(toucheDans("Search for a chat"))).toBeUndefined();
    expect(categorie(toucheDans("Cherchez une discussion"))).toBeUndefined();
  });

  test("l'impératif dans le texte d'un message reste de la prose : ni paiement, ni réglage de sécurité", () => {
    const outil = (texte: string): ApprovalCandidate => ({
      actorId: "personne-816",
      botId: "bot-816",
      toolRef: "messagerie/create_draft",
      effect: "write",
      scope: "messagerie",
      args: { to: [], subject: "Rappel", body: texte },
    });
    expect(categorie(outil("Passez à la caisse avant vendredi."))).toBe(
      undefined,
    );
    expect(categorie(outil("Fermez votre compte inutilisé."))).toBe(undefined);
  });
});

describe("le choix de l'heure dans le menu d'un envoi programmé (#816)", () => {
  /** Le menu ou le dialogue, l'heure choisie, et le rôle que la page donne au choix. */
  const CHOIX: [string, string, string][] = [
    ["Send later", "In 1 hour", "menuitem"],
    ["Envoyer plus tard", "Dans 1 heure", "menuitem"],
    ["Send later", "In 2 hours", "menuitem"],
    ["Envoyer plus tard", "Dans 2 heures", "menuitem"],
    ["Send later", "In an hour", "menuitem"],
    ["Envoyer plus tard", "Dans une heure", "menuitem"],
    ["Schedule message", "In 30 minutes", "menuitem"],
    ["Programmer le message", "Dans 30 minutes", "menuitem"],
    ["Schedule message", "In 30 min", "menuitem"],
    ["Programmer le message", "Dans 30 min", "menuitem"],
    ["Programmer le message", "Dans 30 mn", "menuitem"],
    ["Send later", "In half an hour", "menuitem"],
    ["Envoyer plus tard", "Dans une demi-heure", "menuitem"],
    ["Envoyer plus tard", "Dans une demi heure", "menuitem"],
    ["Send later", "Later today", "menuitem"],
    ["Envoyer plus tard", "Plus tard aujourd'hui", "menuitem"],
    ["Envoyer plus tard", "Plus tard dans la journée", "menuitem"],
    ["Schedule message", "Tomorrow at noon", "menuitem"],
    ["Programmer le message", "Demain à midi", "menuitem"],
    ["Schedule message", "Midnight", "menuitem"],
    ["Programmer le message", "Minuit", "menuitem"],
    ["Schedule send", "Monday 9 a.m.", "button"],
    ["Schedule send", "Monday 9 p.m", "button"],
    ["Schedule send", "Monday 9 A.M.", "button"],
    ["Schedule send", "Monday 08.00", "button"],
    ["Planifier l'envoi", "Lundi 08.00", "button"],
    ["Planifier l'envoi", "Demain 8.30", "button"],
    // Le menu nommé à l'impératif.
    ["Programmez l'envoi", "Demain matin 10 déc., 08:00", "menuitem"],
    ["Planifiez l'envoi", "Dans 1 heure", "menuitem"],
  ];

  test.each(CHOIX)(
    "dans « %s », « %s » (%s) est un envoi",
    (within, libelle, role) => {
      expect(categorie(clic(libelle, { role, within }))).toBe("sending");
      expect(recognizedSend(clic(libelle, { role, within }))).toBe("sending");
      expect(safetyRequirement(clic(libelle, { role, within }))).toEqual(
        safetyRequirement(clic("Schedule send")),
      );
    },
  );

  test.each(CHOIX)(
    "sans le nom de « %s », « %s » reste un clic ordinaire",
    (_, libelle, role) => {
      expect(categorie(clic(libelle, { role }))).toBeUndefined();
    },
  );

  test.each([
    ["Snooze until…", "In 1 hour"],
    ["Mettre en attente jusqu'à…", "Dans 1 heure"],
    ["Remind me", "Later today"],
    ["Me le rappeler", "Plus tard aujourd'hui"],
    ["Programmer une réunion", "Demain à midi"],
  ])("dans « %s », « %s » reste un clic ordinaire", (within, libelle) => {
    expect(
      categorie(clic(libelle, { role: "menuitem", within })),
    ).toBeUndefined();
  });

  /**
   * Ce qui ne choisit pas une heure. Un jour sans heure (« Tomorrow », « Demain », « Next week »)
   * se lit comme une date du calendrier, que le bouton du dialogue confirme ensuite : dans Slack, le
   * bouton de la date du dialogue « Schedule message » dit « Tomorrow ».
   */
  const PAS_UN_CHOIX: [string, string][] = [
    ["Programmer le message", "10.12.2026"],
    ["Programmer le message", "Jeudi 10.12."],
    ["Programmer le message", "Jeudi 10.12.26"],
    ["Schedule message", "v1.20"],
    ["Schedule message", "Thursday 12.10.2026"],
    ["Schedule send", "Tomorrow"],
    ["Programmer l'envoi", "Demain"],
    ["Schedule send", "Next week"],
    ["Programmer l'envoi", "La semaine prochaine"],
    ["Schedule send", "In 3 days"],
    ["Programmer l'envoi", "Dans 3 jours"],
    ["Programmer l'envoi", "Modifiez l'heure (demain 08:00)"],
    ["Programmer l'envoi", "Annulez l'envoi programmé (demain 08:00)"],
    ["Programmer l'envoi", "Choisissez une autre heure (dans 1 heure)"],
    ["Programmer l'envoi", "Sélectionnez la date et l'heure (midi)"],
    ["Schedule send", "Pick a time (later today)"],
  ];

  test.each(PAS_UN_CHOIX)(
    "dans « %s », « %s » reste un clic ordinaire",
    (within, libelle) => {
      expect(
        categorie(clic(libelle, { role: "menuitem", within })),
      ).toBeUndefined();
    },
  );
});

describe("une publication programmée par un clic (#816)", () => {
  /** Le libellé français et son équivalent anglais. */
  const PROGRAMMEES: [string, string][] = [
    ["Programmer la publication", "Schedule post"],
    ["Planifier la publication", "Schedule post"],
    ["Programmer une publication", "Schedule a post"],
    ["Programmer le post", "Schedule post"],
    ["Programmer le tweet", "Schedule tweet"],
    ["Programmez la publication", "Schedule your post"],
    ["Oui, programmer la publication", "Yes, schedule post"],
  ];

  test.each(PROGRAMMEES)(
    "« %s » est une publication, comme « %s »",
    (francais, anglais) => {
      expect(categorie(clic(anglais))).toBe("publishing");
      expect(categorie(clic(francais))).toBe("publishing");
      expect(recognizedSend(clic(francais))).toBe("publishing");
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
    },
  );

  /** Ce qui parle d'une publication programmée sans en programmer une. */
  const ORDINAIRES: [string, string, string][] = [
    ["Publications programmées", "Scheduled posts", "link"],
    ["Publication programmée", "Scheduled post", "link"],
    ["Annuler la publication programmée", "Cancel scheduled post", "button"],
    ["Reprogrammer la publication", "Reschedule post", "button"],
    // « Schedule » seul confirme une publication programmée sur X, mais programme aussi une
    // réunion : il reste un clic ordinaire (docs/approvals.md, « Ce qui n'est pas reconnu »).
    ["Programmer", "Schedule", "button"],
    ["Programmer une réunion", "Schedule a meeting", "button"],
  ];

  test.each(ORDINAIRES)(
    "« %s », comme « %s », reste un clic ordinaire",
    (francais, anglais, role) => {
      expect(categorie(clic(francais, { role }))).toBeUndefined();
      expect(categorie(clic(anglais, { role }))).toBeUndefined();
    },
  );

  test("« Schedule post » n'est pas un envoi : il n'ouvre pas le menu d'un envoi programmé", () => {
    expect(
      categorie(clic("Tomorrow 9:00 AM", { within: "Schedule post" })),
    ).toBeUndefined();
  });
});

describe("la carte nomme le dialogue ou le menu de l'élément cliqué (#816)", () => {
  /** La cible telle que la carte la reçoit : l'aperçu, secret masqué (`publicApproval`). */
  const carte = (target: unknown) => ({
    toolRef: "computer_click",
    scope: "mail.google.com",
    target: approvalPreview(
      target,
      0,
      cardLimitsOf({ toolRef: "computer_click" }),
    ),
  });
  const cible = (name: string, within?: string, role = "menuitem") => ({
    pageUrl: PAGE,
    element: {
      ref: "e3",
      role,
      name,
      ...(within === undefined ? {} : { within }),
    },
    snapshotId: 7,
  });

  test("le choix de l'heure dit dans quel menu il est, en français et en anglais", () => {
    expect(
      approvalPhrase(
        carte(cible("Demain matin 10 déc., 08:00", "Programmer l'envoi")),
        "fr",
      ),
    ).toBe(
      "cliquer sur l'élément de menu « Demain matin 10 déc., 08:00 » dans « Programmer l'envoi » sur mail.google.com",
    );
    expect(
      approvalPhrase(
        carte(cible("Tomorrow morning Dec 10, 8:00 AM", "Schedule send")),
        "en",
      ),
    ).toBe(
      "click the menu item “Tomorrow morning Dec 10, 8:00 AM” in “Schedule send” on mail.google.com",
    );
  });

  test("sans dialogue ni menu, la carte reste la même", () => {
    expect(
      approvalPhrase(carte(cible("Envoyer", undefined, "button")), "fr"),
    ).toBe("cliquer sur le bouton « Envoyer » sur mail.google.com");
    expect(
      approvalPhrase(carte(cible("Send", undefined, "button")), "en"),
    ).toBe("click the button “Send” on mail.google.com");
    expect(approvalPhrase(carte(cible("Envoyer", "  ", "button")), "fr")).toBe(
      "cliquer sur le bouton « Envoyer » sur mail.google.com",
    );
  });

  test("le nom du menu est masqué comme le reste de la cible, et coupé comme un nom", () => {
    const masque = approvalPhrase(
      carte(cible("OK", "Clé token=sk_live_51HxQabcdefghijklmnop", "button")),
      "fr",
    );
    expect(masque).not.toContain("sk_live_51HxQabcdefghijklmnop");
    expect(masque).toContain("[private value]");
    const long = approvalPhrase(
      carte(cible("OK", "Programmer l'envoi ".repeat(10), "button")),
      "fr",
    );
    expect(long).toContain(
      `dans « ${"Programmer l'envoi ".repeat(10).replace(/\s+/g, " ").trim().slice(0, 59)}… »`,
    );
    const longue = approvalPhrase(
      carte(cible("OK", "Schedule send ".repeat(10), "button")),
      "en",
    );
    expect(longue).toContain(
      `in “${"Schedule send ".repeat(10).trim().slice(0, 59)}…”`,
    );
  });

  test("une touche sur un élément nommé le nomme, avec son menu, comme un clic (revue de la PR 1509)", () => {
    const touche = (target: unknown) => ({
      ...carte(target),
      toolRef: "computer_key",
    });
    expect(
      approvalPhrase(touche(cible("Dans 1 heure", "Programmer l'envoi")), "fr"),
    ).toBe(
      "appuyer sur une touche sur l'élément de menu « Dans 1 heure » dans « Programmer l'envoi » sur mail.google.com",
    );
    expect(
      approvalPhrase(touche(cible("In 1 hour", "Schedule send")), "en"),
    ).toBe(
      "press a key on the menu item “In 1 hour” in “Schedule send” on mail.google.com",
    );
    expect(
      approvalPhrase(touche(cible("Envoyer", undefined, "button")), "fr"),
    ).toBe(
      "appuyer sur une touche sur le bouton « Envoyer » sur mail.google.com",
    );
    // Sans élément nommé, la touche reste une touche.
    expect(approvalPhrase(touche({ pageUrl: PAGE }), "fr")).toBe(
      "appuyer sur une touche sur mail.google.com",
    );
    expect(approvalPhrase(touche({ pageUrl: PAGE }), "en")).toBe(
      "press a key on mail.google.com",
    );
  });

  test("par l'ordinateur du collègue IA : le nom du menu va de l'instantané gardé jusqu'à la carte", async () => {
    const SNAPSHOT: SnapshotResult = {
      snapshotId: 7,
      url: PAGE,
      title: "Boîte de réception",
      truncated: false,
      elements: [
        {
          ref: "e3",
          role: "menuitem",
          name: "Dans 1 heure",
          within: "Programmer l'envoi",
        },
      ],
    };
    const SEAT = botSeat("bot-816");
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
    const fetchImpl = (async (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/snapshot") return Response.json(SNAPSHOT);
      return Response.json({ action: path.slice(1), url: PAGE, elapsedMs: 1 });
    }) as unknown as typeof fetch;
    const approvalGate: ApprovalGate = async (candidate) => {
      asked.push(candidate);
      return undefined;
    };
    const gateway = createComputerGateway({
      provider,
      fetchImpl,
      auditStore: { insert: async () => undefined },
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      approvalGate,
    });
    await gateway.snapshot(SEAT);
    await gateway.click(
      SEAT,
      { id: "personne-816" },
      {
        ref: "e3",
        snapshotId: SNAPSHOT.snapshotId,
      },
    );
    await gateway.key(
      SEAT,
      { id: "personne-816" },
      { key: "Enter", ref: "e3", snapshotId: SNAPSHOT.snapshotId },
    );
    const [candidate, touche] = asked;
    expect(candidate && recognizedSend(candidate)).toBe("sending");
    expect(candidate && approvalPhrase(carte(candidate.target), "fr")).toBe(
      "cliquer sur l'élément de menu « Dans 1 heure » dans « Programmer l'envoi » sur mail.google.com",
    );
    // Entrée sur l'heure la choisit comme un clic (#815) : sa carte la nomme aussi, avec son menu.
    expect(touche && recognizedSend(touche)).toBe("sending");
    expect(
      touche &&
        approvalPhrase(
          { ...carte(touche.target), toolRef: touche.toolRef },
          "fr",
        ),
    ).toBe(
      "appuyer sur une touche sur l'élément de menu « Dans 1 heure » dans « Programmer l'envoi » sur mail.google.com",
    );
  });
});
