// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import net from "node:net";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { mailOf } from "../src/approvals/mail";
import { callTool } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import { transientAnswer } from "../src/plugins/transient";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1404 : un serveur injoignable dit « rien n'est parti », pas « peut-être envoyé ».
 *
 * Un port fermé, un hôte qui ne répond pas, un service qui ne parle ni IMAP ni SMTP (Messages de la
 * Suite territoriale n'a pas d'IMAP) : la connexion n'aboutit pas, rien n'est lu, écrit ni envoyé.
 * Le reçu le disait « incertain », et invitait la personne à vérifier un envoi qui n'avait jamais
 * existé. Une coupure après le début de l'échange, elle, reste incertaine.
 *
 * Ce qui est réel : IMAP (hoodiecrow), SMTP (smtp-server) et un port fermé, sur le bouclage. Ce qui
 * est simulé : le coffre, et les erreurs de nodemailer qu'un délai de 15 secondes rendrait trop
 * lentes à produire (l'attente du salut du serveur).
 */

const BOB = `bob@${DOMAINE}`;
const ENVOI = {
  to: [BOB],
  subject: "Compte rendu du comité de mardi",
  body: "Bonjour Bob, voici le compte rendu du comité. Alice",
};

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});

const boite = await demarrerMessagerieDeTest();
let portFerme = 0;

beforeAll(async () => {
  // Un port qu'on vient de libérer : plus rien n'y écoute.
  const serveur = net.createServer();
  await new Promise<void>((resolve) =>
    serveur.listen(0, "127.0.0.1", () => resolve()),
  );
  portFerme = (serveur.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => serveur.close(() => resolve()));
});

afterAll(async () => {
  acces.mockRestore();
  await boite.arreter();
});

const appel = (
  outil: string,
  args: Record<string, unknown>,
  environnement: Record<string, string> = {},
) =>
  callTool({ url: "builtin://messagerie", actorId: "alice" }, outil, args, {
    ...boite.environnement(),
    ...environnement,
  });

const SANS_SMTP = () => ({
  MESSAGERIE_SMTP_URL: `smtp://127.0.0.1:${portFerme}`,
});
const SANS_IMAP = () => ({
  MESSAGERIE_IMAP_URL: `imap://127.0.0.1:${portFerme}`,
});

describe("SMTP injoignable : rien n'est parti", () => {
  test("un port fermé : « non envoyé », le code système, jamais « peut-être »", async () => {
    const avant = boite.recus.length;
    const resultat = await appel("send_mail", ENVOI, SANS_SMTP());
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toContain(
      "La messagerie n'a pas pu être jointe (ECONNREFUSED)",
    );
    expect(resultat.text).toContain("rien n'a été lu, écrit ni envoyé");
    expect(resultat.text).not.toContain("peut-être");
    expect(resultat.identifiers).toEqual({ smtpOutcome: "not_sent" });
    expect(mailOf(resultat)).toEqual({
      outcome: "not_sent",
      accepted: [],
      rejected: [],
    });
    expect(boite.recus).toHaveLength(avant);
  });

  /** Un transport dont l'envoi échoue sur cette erreur, telle que nodemailer la forme. */
  const echouantSur = (erreur: Record<string, unknown>) =>
    spyOn(nodemailer, "createTransport").mockReturnValue({
      sendMail: () =>
        Promise.reject(Object.assign(new Error("simulée"), erreur)),
      close: () => undefined,
    } as never);

  test("un serveur qui ne salue pas à temps : non envoyé", async () => {
    const transport = echouantSur({
      code: "ETIMEDOUT",
      command: "CONN",
      timeoutType: "GREETING_TIMEOUT",
    });
    try {
      const resultat = await appel("send_mail", ENVOI);
      expect(resultat.text).toContain(
        "La messagerie n'a pas pu être jointe (ETIMEDOUT)",
      );
      expect(mailOf(resultat)?.outcome).toBe("not_sent");
    } finally {
      transport.mockRestore();
    }
  });

  test("un nom à plusieurs adresses, toutes fermées : l'AggregateError dit aussi « non envoyé »", async () => {
    const refus = (adresse: string) =>
      Object.assign(new Error(`connect ECONNREFUSED ${adresse}`), {
        code: "ECONNREFUSED",
        syscall: "connect",
      });
    const toutes = echouantSur({
      code: "ESOCKET",
      command: "CONN",
      originalCode: "ECONNREFUSED",
      errors: [refus("127.0.0.1:25"), refus("[::1]:25")],
    });
    try {
      const resultat = await appel("send_mail", ENVOI);
      expect(resultat.text).toContain(
        "La messagerie n'a pas pu être jointe (ECONNREFUSED)",
      );
      expect(mailOf(resultat)?.outcome).toBe("not_sent");
    } finally {
      toutes.mockRestore();
    }
    // Une seule sous-erreur qui n'est pas un échec de connexion suffit à laisser l'envoi incertain.
    const melee = echouantSur({
      code: "ESOCKET",
      command: "CONN",
      errors: [refus("127.0.0.1:25"), { code: "ECONNRESET", syscall: "read" }],
    });
    try {
      const resultat = await appel("send_mail", ENVOI);
      expect(resultat.text).toContain("L'envoi a peut-être eu lieu");
      expect(mailOf(resultat)?.outcome).toBe("uncertain");
    } finally {
      melee.mockRestore();
    }
  });

  test("un service qui salue autrement qu'en SMTP (un serveur IMAP) : rien n'est parti", async () => {
    let recu = "";
    const imap = net.createServer((socket) => {
      socket.on("data", (morceau) => {
        recu += morceau.toString("utf8");
      });
      socket.write("* OK [CAPABILITY IMAP4rev1] ready\r\n");
    });
    await new Promise<void>((resolve) =>
      imap.listen(0, "127.0.0.1", () => resolve()),
    );
    try {
      const port = (imap.address() as net.AddressInfo).port;
      const resultat = await appel("send_mail", ENVOI, {
        MESSAGERIE_SMTP_URL: `smtp://127.0.0.1:${port}`,
      });
      expect(resultat.text).toContain("La messagerie n'a pas pu être jointe");
      expect(resultat.text).not.toContain("peut-être");
      expect(mailOf(resultat)?.outcome).toBe("not_sent");
      // Ni identifiant, ni enveloppe, ni texte : nodemailer s'est arrêté au salut.
      expect(recu).not.toContain("AUTH");
      expect(recu).not.toContain("MAIL FROM");
    } finally {
      await new Promise<void>((resolve) => imap.close(() => resolve()));
    }
  });

  test("une coupure ou un silence en plein envoi reste incertain, même sous la commande CONN", async () => {
    for (const erreur of [
      // Le serveur ferme la connexion après DATA : nodemailer pose CONN aussi.
      { code: "ECONNECTION", command: "CONN" },
      // Le serveur se tait en plein échange.
      { code: "ETIMEDOUT", command: "CONN", timeoutType: "SOCKET_TIMEOUT" },
      { code: "ESOCKET", command: "CONN", syscall: "read" },
      // Une réponse inattendue plus tard dans l'échange, sous le même code que le salut de travers.
      { code: "EPROTOCOL", command: "CONN", message: "Unexpected Response" },
    ]) {
      const transport = echouantSur(erreur);
      try {
        const resultat = await appel("send_mail", ENVOI);
        expect(resultat.text).toContain("L'envoi a peut-être eu lieu");
        expect(resultat.text).not.toContain("n'a pas pu être jointe");
        expect(mailOf(resultat)?.outcome).toBe("uncertain");
      } finally {
        transport.mockRestore();
      }
    }
  });
});

describe("IMAP injoignable : rien n'est lu ni écrit", () => {
  for (const [outil, args] of [
    ["create_draft", ENVOI],
    ["move_mail", { folder: "INBOX", uid: 1, destination: "Archives" }],
    ["search_mail", { query: "Budget" }],
  ] as const) {
    test(`${outil} : la connexion n'a pas abouti, et la phrase le dit`, async () => {
      const resultat = await appel(outil, args, SANS_IMAP());
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toContain(
        "La messagerie n'a pas pu être jointe (ECONNREFUSED)",
      );
      expect(resultat.text).toContain("rien n'a été lu, écrit ni envoyé");
      expect(resultat.text).not.toContain("peut-être");
      // #1974 : rien n'a commencé, donc le magasin peut relancer une lecture.
      expect(transientAnswer(resultat)).toBe(true);
    });
  }

  test("tout échec de connect() d'imapflow, même sans code système (salut attendu en vain)", async () => {
    const connexion = spyOn(ImapFlow.prototype, "connect").mockRejectedValue(
      Object.assign(new Error("Failed to receive greeting from server"), {
        code: "GreetingTimeout",
      }),
    );
    try {
      const resultat = await appel("create_draft", ENVOI);
      expect(connexion).toHaveBeenCalledTimes(1);
      expect(resultat.text).toContain("La messagerie n'a pas pu être jointe");
      expect(resultat.text).not.toContain("peut-être");
    } finally {
      connexion.mockRestore();
    }
  });

  // Revue de la PR 1985 : un serveur qui ne salue pas faisait attendre trois fois son délai.
  test.each(["GREETING_TIMEOUT", "GreetingTimeout", "ETIMEDOUT", undefined])(
    "#1974 : un délai dépassé (%s) n'est pas marqué passager",
    async (code) => {
      const connexion = spyOn(ImapFlow.prototype, "connect").mockRejectedValue(
        Object.assign(new Error("trop long"), code ? { code } : {}),
      );
      try {
        const resultat = await appel("list_folders", {});
        expect(resultat.text).toContain("n'a pas pu être jointe");
        expect(transientAnswer(resultat)).toBe(false);
      } finally {
        connexion.mockRestore();
      }
    },
  );

  // Revue de la PR 1985 : un vrai serveur qui raccroche n'a pas de code système.
  test.each([
    ["dès la connexion", "", true],
    ["juste après son salut", "* OK prêt\r\n", true],
    ["en disant pourquoi", "* BYE Too many connections\r\n", false],
  ])(
    "#1974 : le serveur ferme %s : passager, sauf s'il a dit pourquoi",
    async (_quand, salut, passager) => {
      const serveur = net.createServer((prise) => {
        prise.on("error", () => undefined);
        // Lue, sinon la prise ne se ferme jamais et `serveur.close()` attend.
        prise.resume();
        prise.end(salut);
      });
      await new Promise<void>((resolve) =>
        serveur.listen(0, "127.0.0.1", () => resolve()),
      );
      const { port } = serveur.address() as net.AddressInfo;
      try {
        const resultat = await appel(
          "list_folders",
          {},
          { MESSAGERIE_IMAP_URL: `imap://127.0.0.1:${port}` },
        );
        expect(resultat.text).toContain("n'a pas pu être jointe");
        expect(transientAnswer(resultat)).toBe(passager);
      } finally {
        await new Promise<void>((resolve) => serveur.close(() => resolve()));
      }
    },
  );

  test("un échec après la connexion, pendant l'écriture, reste « peut-être eu lieu »", async () => {
    const ajout = spyOn(ImapFlow.prototype, "append").mockRejectedValue(
      Object.assign(new Error("coupure"), { code: "ECONNRESET" }),
    );
    try {
      const resultat = await appel("create_draft", ENVOI);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toContain("L'écriture a peut-être eu lieu");
      expect(resultat.text).not.toContain("n'a pas pu être jointe");
    } finally {
      ajout.mockRestore();
    }
  });

  test("un accès refusé reste dit comme tel, avant la connexion qui n'aboutit pas", async () => {
    acces.mockResolvedValueOnce({
      identifiant: IDENTIFIANT,
      motDePasse: "pas-le-bon-mot-de-passe",
      adresse: IDENTIFIANT,
    });
    const resultat = await appel("search_mail", { query: "Budget" });
    expect(resultat.text).toContain("La messagerie a refusé l'accès");
    expect(resultat.text).not.toContain("n'a pas pu être jointe");
  });
});
