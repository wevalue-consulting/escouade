// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import type net from "node:net";
import nodemailer from "nodemailer";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import { mailOf } from "../src/approvals/mail";
import { callTool } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1673 : un courriel que le serveur d'envoi refuse se lit « non envoyé », pas « peut-être envoyé ».
 *
 * Le serveur refuse l'expéditeur à MAIL FROM (553 d'un Postfix qui vérifie que l'adresse appartient
 * au compte connecté, 451 d'un refus différé), ou le message à la fin de DATA (554 contenu refusé,
 * 452 ressources insuffisantes). SMTP le garantit : rien n'est parti. Le reçu le disait
 * « incertain », et envoyait la personne chercher dans les boîtes des destinataires un compte rendu
 * qui n'était jamais parti.
 *
 * Ce qui est réel : IMAP (hoodiecrow) et, pour chaque refus, un serveur SMTP (smtp-server) sur le
 * bouclage, qui répond le code voulu. Ce qui est simulé : le coffre, et une seule erreur de
 * nodemailer, celle d'un refus sans code de réponse, qu'aucun serveur ne produit.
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

afterAll(async () => {
  acces.mockRestore();
  await boite.arreter();
});

type Rappel = (erreur?: Error | null) => void;
const refus = (code: number) =>
  Object.assign(new Error("Diagnostic privé du serveur de test"), {
    responseCode: code,
  });

/**
 * Un serveur SMTP du test, qui refuse comme on le lui dit, et compte les messages qu'il a pris en
 * charge : aucun, quand il refuse.
 */
async function serveurQuiRefuse(
  comment: (code: number) => Partial<SMTPServerOptions>,
  code: number,
): Promise<{ port: number; pris: () => number; arreter: () => Promise<void> }> {
  let pris = 0;
  const serveur = new SMTPServer({
    logger: false,
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authOptional: false,
    onAuth(auth, _session, callback) {
      if (auth.username === IDENTIFIANT && auth.password === MOT_DE_PASSE)
        callback(null, { user: auth.username });
      else callback(new Error("Invalid username or password"));
    },
    onData(stream, _session, callback: Rappel) {
      stream.resume();
      stream.on("end", () => {
        pris += 1;
        callback();
      });
    },
    ...comment(code),
  });
  await new Promise<void>((resolve) =>
    serveur.listen(0, "127.0.0.1", () => resolve()),
  );
  const ecoute = (serveur as unknown as { server: net.Server }).server;
  return {
    port: (ecoute.address() as net.AddressInfo).port,
    pris: () => pris,
    arreter: () => new Promise<void>((resolve) => serveur.close(resolve)),
  };
}

const ExpediteurRefuse = (code: number): Partial<SMTPServerOptions> => ({
  onMailFrom(_adresse, _session, callback: Rappel) {
    callback(refus(code));
  },
});

const MessageRefuse = (code: number): Partial<SMTPServerOptions> => ({
  onData(stream, _session, callback: Rappel) {
    stream.resume();
    stream.on("end", () => callback(refus(code)));
  },
});

const envoyerVers = (port: number) =>
  callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    "send_mail",
    ENVOI,
    {
      ...boite.environnement(),
      MESSAGERIE_SMTP_URL: `smtp://127.0.0.1:${port}`,
    },
  );

describe("un refus du serveur d'envoi : rien n'est parti", () => {
  for (const [nom, comment, code, quoi, suite] of [
    [
      "l'expéditeur refusé à MAIL FROM",
      ExpediteurRefuse,
      553,
      "l'adresse d'expédition de cette personne",
      "L'exploitant vérifie que le serveur d'envoi autorise cette adresse pour ce compte.",
    ],
    [
      "l'expéditeur différé à MAIL FROM",
      ExpediteurRefuse,
      451,
      "l'adresse d'expédition de cette personne",
      "Le refus est temporaire",
    ],
    [
      "le message refusé à la fin de DATA",
      MessageRefuse,
      554,
      "le courriel",
      "qui vérifie le contenu ou écrit depuis sa messagerie",
    ],
    [
      "le message différé à la fin de DATA",
      MessageRefuse,
      452,
      "le courriel",
      "Le refus est temporaire",
    ],
  ] as const) {
    test(`${nom} (${code}) : « non envoyé », le code, jamais « peut-être »`, async () => {
      const serveur = await serveurQuiRefuse(comment, code);
      try {
        const resultat = await envoyerVers(serveur.port);
        expect(serveur.pris()).toBe(0);
        expect(resultat.isError).toBe(true);
        expect(mailOf(resultat)?.outcome).toBe("not_sent");
        expect(resultat.text).toContain(
          `Le serveur de messagerie a refusé ${quoi} (réponse ${code}) : il n'a pas pris le courriel en charge, et rien n'est parti.`,
        );
        expect(resultat.text).toContain(suite);
        expect(resultat.text).not.toContain("peut-être");
        // Le texte du serveur n'est jamais recopié : il n'en dit que le code.
        expect(resultat.text).not.toContain("Diagnostic privé");
        expect(resultat.identifiers).toEqual({
          smtpOutcome: "not_sent",
          smtpReply: String(code),
        });
      } finally {
        await serveur.arreter();
      }
    });
  }

  test("le même serveur qui accepte : le courriel part, et le reçu le dit", async () => {
    const serveur = await serveurQuiRefuse(() => ({}), 0);
    try {
      const resultat = await envoyerVers(serveur.port);
      expect(serveur.pris()).toBe(1);
      expect(mailOf(resultat)?.outcome).toBe("accepted");
    } finally {
      await serveur.arreter();
    }
  });

  test("un refus sans code de réponse reste incertain", async () => {
    const transport = spyOn(nodemailer, "createTransport").mockReturnValue({
      sendMail: async () => {
        throw Object.assign(new Error("Message failed"), {
          code: "EMESSAGE",
          command: "DATA",
        });
      },
      close() {},
    } as never);
    try {
      const resultat = await envoyerVers(1);
      expect(mailOf(resultat)?.outcome).toBe("uncertain");
      expect(resultat.text).toContain("L'envoi a peut-être eu lieu");
    } finally {
      transport.mockRestore();
    }
  });
});
