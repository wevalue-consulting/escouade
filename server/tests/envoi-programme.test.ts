// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#801, relevé par la revue de la PR 796) : deux façons d'envoyer un message par
 * l'ordinateur des collègues IA échappaient à la carte d'un envoi, que le réglage par défaut
 * demande (#177).
 *
 * - Un envoi programmé par un clic : « Schedule send », « Programmer l'envoi », ou le choix d'une
 *   heure dans le menu qui ne fait que programmer l'envoi (`SCHEDULES_SEND`, `choosesSendTime`,
 *   approvals/policy.ts). Par un outil, un envoi programmé était déjà un envoi.
 * - Entrée dans une zone de message dont le nom contient « search » ailleurs qu'en tête
 *   (« Message #search-team ») : l'exclusion anglaise des champs de recherche jouait partout dans le
 *   nom (`pressesSend`), comme l'exclusion française avant la revue de la PR 796.
 *
 * Et les points non bloquants de la dernière revue de la PR 796 : « Valider et envoyer » et
 * « Confirm and send », « Invité » qui se lisait comme le verbe anglais « Invite ».
 */
import { describe, expect, test } from "bun:test";
import { recognizedSend, safetyRequirement } from "../src/approvals/policy";
import type {
  ActionKind,
  ApprovalCandidate,
  ApprovalGate,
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
  options: { role?: string; within?: string } = {},
): ApprovalCandidate => ({
  actorId: "personne-801",
  botId: "bot-801",
  toolRef: "computer_click",
  effect: "write",
  scope: new URL(PAGE).host,
  args: { ref: "e9", snapshotId: 4 },
  target: {
    pageUrl: PAGE,
    element: {
      ref: "e9",
      role: options.role ?? "button",
      name,
      ...(options.within === undefined ? {} : { within: options.within }),
    },
    snapshotId: 4,
  },
});

/** Une touche dans un champ, ou une frappe suivie d'Entrée (`submit`), comme la passe la passerelle. */
const touche = (
  field: string,
  how: { key: string } | { submit: true } = { key: "Enter" },
): ApprovalCandidate => ({
  actorId: "personne-801",
  botId: "bot-801",
  toolRef: "key" in how ? "computer_key" : "computer_type",
  effect: "write",
  scope: "app.slack.com",
  args:
    "key" in how
      ? { key: how.key, ref: "e3", snapshotId: 4 }
      : { ref: "e3", text: "Vendredi me va.", submit: true },
  target: {
    pageUrl: "https://app.slack.com/client/T1/C1",
    element: { ref: "e3", role: "textbox", name: field },
    snapshotId: 4,
  },
});

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

describe("un clic qui programme un envoi (#801)", () => {
  /** Le libellé français et son équivalent anglais. */
  const PROGRAMMES: [string, string][] = [
    ["Programmer l'envoi", "Schedule send"],
    ["Planifier l'envoi", "Schedule send"],
    ["Programmer un envoi", "Schedule a send"],
    ["Programmer le message", "Schedule message"],
    ["Programmer un message", "Schedule a message"],
    ["Programmer l'e-mail", "Schedule email"],
    ["Programmer le courriel", "Schedule email"],
    ["Programmer la réponse", "Schedule reply"],
    ["Programmer pour plus tard", "Schedule for later"],
    ["Envoyer plus tard", "Send later"],
    ["Oui, programmer l'envoi", "Yes, schedule send"],
    ["Confirmer et programmer l'envoi", "Confirm and schedule send"],
  ];

  test.each(PROGRAMMES)(
    "« %s » est un envoi, comme « %s »",
    (francais, anglais) => {
      expect(categorie(clic(anglais))).toBe("sending");
      expect(categorie(clic(francais))).toBe("sending");
      expect(recognizedSend(clic(francais))).toBe("sending");
      expect(recognizedSend(clic(anglais))).toBe("sending");
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
    },
  );

  test.each([
    "PROGRAMMER L'ENVOI",
    "Programmer l’envoi",
    "Programmer l'envoi",
    "Planifier l’envoi",
    "SCHEDULE SEND",
    "Schedule Message",
    "‎Programmer l'envoi",
  ])("variante « %s » : un envoi", (libelle) => {
    expect(categorie(clic(libelle, { role: "menuitem" }))).toBe("sending");
  });

  /** Ce qui parle d'un envoi programmé sans en programmer un. */
  const ORDINAIRES: [string, string, string][] = [
    ["Annuler l'envoi programmé", "Cancel scheduled send", "button"],
    ["Annuler l'envoi", "Cancel send", "button"],
    ["Envoi programmé", "Scheduled send", "link"],
    ["Programmés", "Scheduled", "link"],
    ["Messages programmés", "Scheduled messages", "link"],
    ["Modifier l'heure", "Change time", "button"],
    ["Reprogrammer", "Reschedule", "button"],
    ["Programmer", "Schedule", "button"],
    ["Programmer une réunion", "Schedule a meeting", "button"],
    ["Planifier une réunion", "Schedule meeting", "button"],
    ["Choisir la date et l'heure", "Pick date & time", "menuitem"],
    ["Heure personnalisée", "Custom time", "menuitem"],
  ];

  test.each(ORDINAIRES)(
    "« %s », comme « %s », reste un clic ordinaire",
    (francais, anglais, role) => {
      expect(categorie(clic(francais, { role }))).toBeUndefined();
      expect(categorie(clic(anglais, { role }))).toBeUndefined();
      expect(recognizedSend(clic(francais, { role }))).toBeUndefined();
    },
  );
});

describe("le choix de l'heure dans le menu d'un envoi programmé (#801)", () => {
  /** Le menu ou le dialogue, l'heure choisie, et le rôle que la page donne au choix. */
  const CHOIX: [string, string, string][] = [
    // Gmail : « Programmer l'envoi » ouvre ce dialogue, et le choix d'une heure envoie.
    ["Schedule send", "Tomorrow morning Dec 10, 8:00 AM", "menuitem"],
    ["Schedule send", "Tomorrow afternoon Dec 10, 1:00 PM", "menuitem"],
    ["Schedule send", "Monday morning Dec 14, 8:00 AM", "menuitem"],
    ["Programmer l'envoi", "Demain matin 10 déc., 08:00", "menuitem"],
    ["Programmer l'envoi", "Demain après-midi 10 déc., 13:00", "menuitem"],
    ["Programmer l'envoi", "Lundi matin 14 déc., 08:00", "menuitem"],
    // Outlook et Teams.
    ["Schedule send", "Tomorrow morning Thu 8:00 AM", "button"],
    ["Planifier l'envoi", "Demain matin jeu. 8 h 00", "button"],
    // Slack.
    ["Schedule message", "Tomorrow at 9:00 AM", "menuitem"],
    ["Programmer le message", "Demain à 9 h", "menuitem"],
    ["Send later", "Tonight", "menuitemradio"],
    ["Envoyer plus tard", "Ce soir", "menuitemradio"],
    // Les variantes du nom et du libellé.
    ["PROGRAMMER L’ENVOI", "Demain matin 10 déc., 08:00", "menuitem"],
    ["Schedule send", "9am", "button"],
  ];

  test.each(CHOIX)(
    "dans « %s », « %s » (%s) est un envoi",
    (within, libelle, role) => {
      expect(categorie(clic(libelle, { role, within }))).toBe("sending");
      expect(recognizedSend(clic(libelle, { role, within }))).toBe("sending");
      // Il demande comme le bouton qui programme l'envoi.
      expect(safetyRequirement(clic(libelle, { role, within }))).toEqual(
        safetyRequirement(clic("Schedule send")),
      );
    },
  );

  test.each(CHOIX)(
    "sans le nom de « %s » (un ordinateur d'avant #801), « %s » reste un clic ordinaire",
    (_, libelle, role) => {
      expect(categorie(clic(libelle, { role }))).toBeUndefined();
    },
  );

  /** La même heure dans un menu qui ne programme pas un envoi. */
  const AUTRES_MENUS: [string, string][] = [
    ["Snooze until…", "Tomorrow morning 8:00 AM"],
    ["Mettre en attente jusqu'à…", "Demain matin 08:00"],
    ["Remind me", "Tomorrow at 9:00 AM"],
    ["Me le rappeler", "Demain à 9 h"],
    ["Schedule a meeting", "Tomorrow 10:00 AM"],
    ["Programmer une réunion", "Demain 10 h"],
    ["Envoi programmé", "Demain 08:00"],
    ["Scheduled", "Tomorrow 8:00 AM"],
  ];

  test.each(AUTRES_MENUS)(
    "dans « %s », « %s » reste un clic ordinaire",
    (within, libelle) => {
      expect(
        categorie(clic(libelle, { role: "menuitem", within })),
      ).toBeUndefined();
    },
  );

  /** Dans le menu d'un envoi programmé, ce qui ne choisit pas une heure. */
  const PAS_UN_CHOIX: [string, string][] = [
    ["Schedule send", "Pick date & time"],
    ["Programmer l'envoi", "Choisir la date et l'heure"],
    ["Schedule message", "Custom time"],
    ["Programmer le message", "Heure personnalisée"],
    ["Schedule send", "Cancel"],
    ["Programmer l'envoi", "Annuler"],
    ["Schedule send", "Close"],
    ["Programmer l'envoi", "Fermer"],
    ["Schedule message", "Thursday, December 10"],
    ["Programmer le message", "Jeudi 10 décembre"],
    ["Schedule send", "Change time (tomorrow 8:00 AM)"],
    ["Programmer l'envoi", "Modifier l'heure (demain 08:00)"],
    ["Schedule send", "Cancel scheduled send (tomorrow 8:00 AM)"],
    ["Programmer l'envoi", "Annuler l'envoi programmé (demain 08:00)"],
  ];

  test.each(PAS_UN_CHOIX)(
    "dans « %s », « %s » reste un clic ordinaire",
    (within, libelle) => {
      expect(
        categorie(clic(libelle, { role: "menuitem", within })),
      ).toBeUndefined();
    },
  );

  test.each(["option", "combobox", "textbox", "radio", "link"])(
    "une heure d'une liste ou d'un champ (%s) se choisit avant le bouton qui programme : pas un envoi",
    (role) => {
      expect(
        categorie(clic("9:30 AM", { role, within: "Schedule message" })),
      ).toBeUndefined();
      expect(
        categorie(clic("09:30", { role, within: "Programmer le message" })),
      ).toBeUndefined();
    },
  );

  test("le bouton qui programme, dans le calendrier, reste un envoi", () => {
    expect(
      categorie(clic("Schedule send", { within: "Pick date & time" })),
    ).toBe("sending");
    expect(
      categorie(
        clic("Programmer l'envoi", {
          within: "Choisir la date et l'heure",
        }),
      ),
    ).toBe("sending");
  });

  /**
   * Le nom du dialogue ne se lit que pour le choix de l'heure d'un envoi : un clic sur « Fermer »
   * dans « Moyens de paiement » reste ce qu'il était avant que l'ordinateur ne le donne.
   */
  const AUTRES_DIALOGUES: [string, string][] = [
    ["Moyens de paiement", "Fermer"],
    ["Payment methods", "Close"],
    ["Changer le mot de passe", "OK"],
    ["Change password", "OK"],
    ["Paramètres de sécurité", "Terminé"],
    ["Security settings", "Done"],
    ["Supprimer le compte", "Annuler"],
    ["Delete account", "Cancel"],
  ];

  test.each(AUTRES_DIALOGUES)(
    "dans « %s », un clic sur « %s » reste un clic ordinaire",
    (within, libelle) => {
      expect(categorie(clic(libelle, { within }))).toBeUndefined();
    },
  );
});

describe("Entrée dans une zone de message dont le nom contient « search » (#801)", () => {
  /** Une zone de message : « search » y nomme un canal ou une équipe, pas une recherche. */
  const ZONES: string[] = [
    "Message #search-team",
    "Message to #search",
    "Reply to the Search team",
    "Envoyer un message à #search",
    "Message #recherche-et-search",
  ];

  test.each(ZONES)("Entrée dans « %s » envoie", (field) => {
    expect(categorie(touche(field))).toBe("sending");
    expect(categorie(touche(field, { key: "Control+Enter" }))).toBe("sending");
    expect(categorie(touche(field, { submit: true }))).toBe("sending");
    expect(recognizedSend(touche(field))).toBe("sending");
  });

  /**
   * Un champ de recherche, dont le nom le dit en tête, dans les deux langues. Chacun nomme aussi un
   * message, une discussion ou un tchat : sans l'exclusion, Entrée y serait un envoi.
   */
  const RECHERCHES: string[] = [
    "Search for a message",
    "Search chat",
    "Search or start new chat",
    "Search in this chat",
    "SEARCH FOR A MESSAGE",
    "Search chat",
    "Rechercher un message",
    "Rechercher ou démarrer une discussion",
  ];

  test.each(RECHERCHES)("Entrée dans « %s » n'est pas un envoi", (field) => {
    expect(categorie(touche(field))).toBeUndefined();
    expect(categorie(touche(field, { submit: true }))).toBeUndefined();
    // Ctrl+Entrée envoie partout, champ de recherche compris, comme avant (`pressesSend`).
    expect(categorie(touche(field, { key: "Control+Enter" }))).toBe("sending");
  });
});

describe("« Valider et », « Enregistrer et » devant le verbe (#801)", () => {
  const CONFIRMATIONS: [string, string, ActionKind][] = [
    ["Valider et envoyer", "Confirm and send", "sending"],
    ["Enregistrer et envoyer", "Save and send", "sending"],
    ["Valider et répondre", "Confirm and reply", "sending"],
    ["Valider et programmer l'envoi", "Confirm and schedule send", "sending"],
    ["Valider et publier", "Confirm and publish", "publishing"],
    ["Enregistrer et publier", "Save and publish", "publishing"],
    ["Valider et partager", "Confirm and share", "sharing"],
    ["Valider et supprimer", "Confirm and delete", "deleting"],
    ["Valider et payer", "Confirm and pay", "payments"],
  ];

  test.each(CONFIRMATIONS)(
    "« %s » est reconnu comme « %s » : %s",
    (francais, anglais, kind) => {
      expect(categorie(clic(anglais))).toBe(kind);
      expect(categorie(clic(francais))).toBe(kind);
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
    },
  );

  test.each([
    ["Valider", "Confirm"],
    ["Valider et continuer", "Confirm and continue"],
    ["Enregistrer et fermer", "Save and close"],
    ["Enregistrer et quitter", "Save and exit"],
    ["Enregistrer le brouillon", "Save draft"],
  ])("« %s », comme « %s », reste un clic ordinaire", (francais, anglais) => {
    expect(categorie(clic(francais))).toBeUndefined();
    expect(categorie(clic(anglais))).toBeUndefined();
  });
});

describe("« Invité » n'est pas le verbe anglais « Invite » (#801)", () => {
  test.each([
    "Invité",
    "Invitée",
    "Invités",
    "Invitées",
    "Invité(e)",
    "Invité par Camille",
    "INVITÉ",
    "Invité",
    "Invité par Camille",
    "‎Invité",
    // Et en anglais.
    "Invited",
    "Invited by Camille",
  ])("« %s » reste un clic ordinaire", (libelle) => {
    expect(categorie(clic(libelle))).toBeUndefined();
    expect(categorie(clic(libelle, { role: "link" }))).toBeUndefined();
  });

  test.each([
    "Invite",
    "Inviter",
    "Invite people",
    "Inviter des membres",
    "Oui, inviter",
    "INVITER",
  ])("« %s » reste un partage", (libelle) => {
    expect(categorie(clic(libelle))).toBe("sharing");
  });
});

/**
 * Par la passerelle de l'ordinateur : le libellé et le nom du dialogue ou du menu viennent de
 * l'instantané de la page que le serveur détient, jamais de ce que le collègue IA dit cliquer.
 */
describe("par l'ordinateur du collègue IA, le menu d'un envoi programmé de Gmail (#801)", () => {
  const SNAPSHOT: SnapshotResult = {
    snapshotId: 7,
    url: PAGE,
    title: "Boîte de réception",
    truncated: false,
    elements: [
      {
        ref: "e1",
        role: "button",
        name: "Envoyer ‪(⌘Entrée)‬",
        within: "Nouveau message",
      },
      { ref: "e2", role: "menuitem", name: "Programmer l'envoi" },
      {
        ref: "e3",
        role: "menuitem",
        name: "Demain matin 10 déc., 08:00",
        within: "Programmer l'envoi",
      },
      {
        ref: "e4",
        role: "menuitem",
        name: "Choisir la date et l'heure",
        within: "Programmer l'envoi",
      },
      {
        ref: "e5",
        role: "menuitem",
        name: "Demain matin 08:00",
        within: "Mettre en attente jusqu'à…",
      },
      {
        ref: "e6",
        role: "menuitem",
        name: "Tomorrow morning Dec 10, 8:00 AM",
        within: "Schedule send",
      },
    ],
  };
  const SEAT = botSeat("bot-801");
  const ACTOR = { id: "personne-801" };

  async function setup() {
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
    const shown = await gateway.snapshot(SEAT);
    return { gateway, asked, shown };
  }

  test("« Programmer l'envoi », puis l'heure choisie dans son menu, arrivent à la porte comme des envois", async () => {
    const { gateway, asked } = await setup();
    for (const ref of ["e1", "e2", "e3", "e4", "e5", "e6"])
      await gateway.click(SEAT, ACTOR, {
        ref,
        snapshotId: SNAPSHOT.snapshotId,
      });
    expect(asked.map((candidate) => recognizedSend(candidate))).toEqual([
      "sending",
      "sending",
      "sending",
      undefined,
      undefined,
      "sending",
    ]);
    // Le nom du menu vient de l'instantané gardé par le serveur.
    expect(
      (asked[2]?.target as { element?: { within?: string } } | undefined)
        ?.element?.within,
    ).toBe("Programmer l'envoi");
  });

  test("le collègue IA lit la page comme avant : sans le nom du dialogue ou du menu", async () => {
    const { shown } = await setup();
    expect(shown.elements.map((element) => element.name)).toEqual(
      SNAPSHOT.elements.map((element) => element.name),
    );
    for (const element of shown.elements)
      expect(Object.keys(element)).not.toContain("within");
  });
});
