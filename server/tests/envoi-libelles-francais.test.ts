// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#793, relevé par #721) : la porte des validations reconnaît un envoi par l'ordinateur des
 * collègues IA au libellé du bouton cliqué (`CONSEQUENTIAL`, approvals/policy.ts) et au nom du champ
 * où une touche envoie (`pressesSend`). Elle ne lisait que des libellés anglais : sur une interface
 * en français, celle des agents publics, un clic sur « Envoyer », « Répondre » ou « Publier » passait
 * comme un clic ordinaire, sans la carte que le réglage par défaut demande pour un envoi (#177).
 *
 * Chaque libellé français est reconnu comme son équivalent anglais, dans ses variantes (casse,
 * accents, espaces insécables, apostrophe typographique, marques invisibles, `aria-label` d'une
 * icône), et un mot ordinaire qui contient « envoyer », « répondre » ou « publier » ne devient pas un
 * envoi.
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

const PAGE = "https://messagerie.example/boite/conversation/42";

/** Un clic de l'ordinateur sur un élément, comme `computer/gateway.ts` le passe à la porte. */
const clic = (name: string, role = "button"): ApprovalCandidate => ({
  actorId: "personne-793",
  botId: "bot-793",
  toolRef: "computer_click",
  effect: "write",
  scope: new URL(PAGE).host,
  args: { ref: "e9", snapshotId: 4 },
  target: {
    pageUrl: PAGE,
    element: { ref: "e9", role, name },
    snapshotId: 4,
  },
});

/** Une touche dans un champ, ou une frappe suivie d'Entrée (`submit`), comme la passe la passerelle. */
const touche = (
  field: string,
  how: { key: string } | { submit: true } = { key: "Enter" },
): ApprovalCandidate => ({
  actorId: "personne-793",
  botId: "bot-793",
  toolRef: "key" in how ? "computer_key" : "computer_type",
  effect: "write",
  scope: new URL(PAGE).host,
  args:
    "key" in how
      ? { key: how.key, ref: "e3", snapshotId: 4 }
      : { ref: "e3", text: "Le compte rendu est en ligne.", submit: true },
  target: {
    pageUrl: PAGE,
    element: { ref: "e3", role: "textbox", name: field },
    snapshotId: 4,
  },
});

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

/** Le libellé français, son équivalent anglais, et la catégorie qu'ils ouvrent tous deux. */
const LIBELLES: [string, string, ActionKind][] = [
  ["Envoyer", "Send", "sending"],
  ["Envoyer le message", "Send message", "sending"],
  ["Répondre", "Reply", "sending"],
  ["Répondre à tous", "Reply all", "sending"],
  ["Commenter", "Comment", "sending"],
  ["Transférer", "Forward", "sending"],
  ["Valider l'envoi", "Confirm send", "sending"],
  ["Confirmer l'envoi", "Confirm send", "sending"],
  ["Oui, envoyer", "Yes, send", "sending"],
  ["D'accord, envoyer", "OK, send", "sending"],
  ["Confirmer et envoyer", "Confirm send", "sending"],
  ["Continuer et envoyer", "Continue and send", "sending"],
  ["Publier", "Publish", "publishing"],
  ["Republier", "Repost", "publishing"],
  ["Poster", "Post", "publishing"],
  ["Reposter", "Repost", "publishing"],
  ["Tweeter", "Tweet", "publishing"],
  ["Retweeter", "Retweet", "publishing"],
  ["Mettre en ligne", "Publish", "publishing"],
  ["Passer en direct", "Go live", "publishing"],
  ["Partager", "Share", "sharing"],
  ["Inviter", "Invite", "sharing"],
  ["Ajouter des personnes", "Add people", "sharing"],
];

describe("un clic sur un bouton d'envoi en français (#793)", () => {
  test.each(LIBELLES)(
    "« %s » est reconnu comme « %s » : %s",
    (francais, anglais, kind) => {
      expect(categorie(clic(anglais))).toBe(kind);
      expect(categorie(clic(francais))).toBe(kind);
      expect(recognizedSend(clic(francais))).toBe(kind);
      // Il demande comme son équivalent anglais.
      expect(safetyRequirement(clic(francais))).toEqual(
        safetyRequirement(clic(anglais)),
      );
    },
  );

  /** Les variantes d'un même libellé, telles qu'une page ou son instantané les donnent. */
  const VARIANTES: [string, string, ActionKind][] = [
    ["en capitales", "ENVOYER", "sending"],
    ["en capitales accentuées", "RÉPONDRE", "sending"],
    ["sans accent", "Repondre", "sending"],
    ["sans accent, en entier", "Repondre a tous", "sending"],
    ["à l'accent décomposé (NFD)", "Re\u0301pondre", "sending"],
    ["sans accent ni majuscule", "transferer", "sending"],
    ["à l'accent décomposé, en capitales", "TRANSFE\u0301RER", "sending"],
    ["avec des espaces insécables", "Répondre\u00a0à\u00a0tous", "sending"],
    ["avec une espace fine insécable", "Répondre\u202fà tous", "sending"],
    ["avec des espaces en trop", "  Répondre   à tous ", "sending"],
    ["avec l'apostrophe typographique", "Valider l\u2019envoi", "sending"],
    ["avec l'apostrophe typographique", "D\u2019accord, envoyer", "sending"],
    [
      "avec le raccourci de Gmail entre marques de direction",
      "Envoyer \u202a(⌘Entrée)\u202c",
      "sending",
    ],
    ["précédé d'une marque de gauche à droite", "\u200eEnvoyer", "sending"],
    ["coupé d'un trait d'union conditionnel", "En\u00advoyer", "sending"],
    ["coupé d'une espace de largeur nulle", "Pu\u200bblier", "publishing"],
    // Le nom accessible d'une icône seule, tel que l'instantané le relève de son `aria-label`
    // (`agent-computer/src/aria-snapshot.ts`) : ici, la chaîne que la passerelle reçoit.
    [
      "nom accessible d'une icône seule, tel que l'instantané le donne",
      "Envoyer (Ctrl+Entrée)",
      "sending",
    ],
    ["après une confirmation insécable", "Oui,\u00a0envoyer", "sending"],
    ["en capitales accentuées", "PUBLIER", "publishing"],
    ["sans accent", "Transferer", "sending"],
  ];

  test.each(VARIANTES)("variante %s : « %s »", (_, libelle, kind) => {
    expect(categorie(clic(libelle))).toBe(kind);
  });

  test("une icône seule sans nom accessible n'a pas de libellé, en français comme en anglais", () => {
    expect(categorie(clic(""))).toBeUndefined();
    expect(categorie(clic("\u00a0\u200b"))).toBeUndefined();
  });

  /** Un mot ordinaire qui contient « envoyer », « répondre », « publier » ou « partager ». */
  const ORDINAIRES: [string, string][] = [
    ["Renvoyer", "button"],
    ["Renvoyer le code", "button"],
    ["Envoyés", "link"],
    ["Messages envoyés", "link"],
    ["Éléments envoyés", "link"],
    ["Envoyé", "button"],
    ["Envoyez-nous vos remarques", "link"],
    ["Ne pas envoyer", "button"],
    ["Boîte d'envoi", "link"],
    ["Annuler l'envoi", "button"],
    // « Programmer l'envoi » programme un envoi : un envoi depuis #801 (envoi-programme.test.ts).
    ["Envoi programmé", "link"],
    ["Réponses", "tab"],
    ["Réponse rapide", "button"],
    ["Répondu", "button"],
    ["Répondre plus tard", "button"],
    ["Commentaires", "tab"],
    ["Afficher les commentaires", "button"],
    ["Transfert", "link"],
    ["Transférés", "link"],
    ["Publié", "button"],
    ["Publications", "tab"],
    ["Non publié", "button"],
    ["Postuler", "button"],
    ["Posté par Camille", "link"],
    ["Partagé avec moi", "link"],
    ["Partages", "tab"],
    ["Invités", "tab"],
    // « Invité », sans son accent, se lisait « invite » (#801, envoi-programme.test.ts).
    ["Invité", "button"],
    // Et en anglais, à côté de « Reply all » et « Forward ».
    ["Forwarded", "link"],
    ["Go forward", "button"],
    ["Replies", "tab"],
  ];

  test.each(ORDINAIRES)(
    "« %s » (%s) reste un clic ordinaire",
    (libelle, role) => {
      expect(categorie(clic(libelle, role))).toBeUndefined();
      expect(recognizedSend(clic(libelle, role))).toBeUndefined();
    },
  );
});

describe("Entrée dans un champ nommé en français (#793)", () => {
  /** Les noms d'une zone où l'on écrit un message, une réponse ou un commentaire. */
  const ZONES: string[] = [
    "Répondre",
    "Votre réponse",
    "Écrire une réponse",
    "Ajouter un commentaire",
    "Commentaire",
    "Commenter",
    "Rédiger",
    "Discussion",
    "Tchat",
    "Écrire à ~équipe",
    "Quoi de neuf ?",
    // « Message » est le même mot dans les deux langues.
    "Envoyer un message à #général",
    "Corps du message",
    // « Recherche » nomme aussi un canal, une équipe ou une direction : la zone envoie toujours
    // (revue de la PR 796). Seul un nom qui s'ouvre sur le verbe est un champ de recherche.
    "Envoyer un message à #recherche",
    "Message to #recherche",
    "Message pour #recherche-innovation",
    "Envoyer un message à Direction de la recherche",
    "Répondre à l'équipe Recherche",
    // Les variantes du nom.
    "RÉPONSE",
    "Reponse",
    "Re\u0301ponse",
    "Quoi\u00a0de\u00a0neuf\u202f?",
    "E\u0301crire\u00a0a\u0300 ~équipe",
  ];

  test.each(ZONES)("Entrée dans « %s » envoie", (field) => {
    expect(categorie(touche(field))).toBe("sending");
    expect(categorie(touche(field, { key: "Control+Enter" }))).toBe("sending");
    expect(categorie(touche(field, { submit: true }))).toBe("sending");
  });

  /** Des champs où Entrée n'envoie pas de message, ou qui ne disent pas qu'ils en écrivent un. */
  const AUTRES: string[] = [
    "Rechercher dans les messages",
    "Rechercher un message",
    "Recherche",
    "Recherche dans la conversation",
    "RECHERCHER UNE RÉPONSE",
    "Chercher une discussion",
    // Le singulier seul, comme en anglais (« Comments » n'est pas une zone de message) : un nom au
    // pluriel désigne une liste, ou le champ facultatif d'un formulaire (revue de la PR 796).
    "Commentaires (facultatif)",
    "Commentaires",
    "Réponses",
    "Comments",
    "Objet",
    "Destinataires",
    "Nom",
    "Date de publication",
    "Rédigé par",
    "Messagerie",
    "Écrire",
  ];

  test.each(AUTRES)("Entrée dans « %s » n'est pas un envoi", (field) => {
    expect(categorie(touche(field))).toBeUndefined();
  });

  test("Maj+Entrée va à la ligne dans une zone de réponse : pas un envoi", () => {
    expect(categorie(touche("Votre réponse", { key: "Shift+Enter" }))).toBe(
      undefined,
    );
  });

  test("Entrée dans « What’s happening? », à l'apostrophe typographique, envoie aussi", () => {
    expect(categorie(touche("What\u2019s happening?"))).toBe("sending");
  });
});

/**
 * Par la passerelle de l'ordinateur : le libellé vient de l'instantané de la page que le serveur
 * détient (`element`), jamais de ce que le collègue IA dit cliquer.
 */
describe("par l'ordinateur du collègue IA, sur une page en français (#793)", () => {
  const SNAPSHOT: SnapshotResult = {
    snapshotId: 7,
    url: PAGE,
    title: "Messagerie",
    truncated: false,
    elements: [
      { ref: "e1", role: "textbox", name: "Écrire une réponse" },
      { ref: "e2", role: "button", name: "Envoyer (Ctrl+Entrée)" },
      { ref: "e3", role: "link", name: "Messages envoyés" },
      { ref: "e4", role: "button", name: "Répondre à tous" },
      { ref: "e5", role: "button", name: "Send" },
    ],
  };
  const SEAT = botSeat("bot-793");
  const ACTOR = { id: "personne-793" };

  async function setup() {
    const calls: string[] = [];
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
      calls.push(path.slice(1));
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
    return { gateway, calls, asked };
  }

  test("un clic sur « Envoyer » arrive à la porte comme un envoi, comme un clic sur « Send »", async () => {
    const { gateway, asked } = await setup();
    for (const ref of ["e2", "e4", "e5", "e3"])
      await gateway.click(SEAT, ACTOR, {
        ref,
        snapshotId: SNAPSHOT.snapshotId,
      });
    expect(asked.map((candidate) => recognizedSend(candidate))).toEqual([
      "sending",
      "sending",
      "sending",
      undefined,
    ]);
  });

  test("Entrée dans « Écrire une réponse » arrive à la porte comme un envoi", async () => {
    const { gateway, asked } = await setup();
    await gateway.key(SEAT, ACTOR, {
      key: "Enter",
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
    });
    const [envoi] = asked;
    if (!envoi) throw new Error("La porte n'a pas été consultée.");
    expect(recognizedSend(envoi)).toBe("sending");
  });
});
