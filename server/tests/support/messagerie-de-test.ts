// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import hoodiecrow from "hoodiecrow-imap";
import { ImapFlow } from "imapflow";
import { SMTPServer } from "smtp-server";

/**
 * Une messagerie de test, dans le processus des tests, sur `127.0.0.1` (#5) :
 * - IMAP par hoodiecrow-imap (MIT, postalsys, l'équipe d'imapflow), un serveur IMAP scriptable fait
 *   pour tester des clients, qui suit les RFC strictement et ne garde rien sur disque ;
 * - SMTP par smtp-server (MIT-0, nodemailer), qui exige l'authentification et garde chaque envoi
 *   reçu : l'enveloppe (expéditeur, destinataires) et le message brut.
 *
 * Ni conteneur ni réseau : rien qui sorte de la machine, et la garde réseau des tests
 * (`scripts/test-network-guard.ts`) admet le bouclage. Les identifiants sont factices.
 *
 * hoodiecrow ne tient qu'une boîte, partagée par toutes les connexions : que chaque personne n'ouvre
 * que la sienne se prouve au coffre (une personne sans accès est refusée avant tout appel), pas ici.
 */

export const DOMAINE = "ministere.test";
export const IDENTIFIANT = `alice@${DOMAINE}`;
export const MOT_DE_PASSE = "mot-de-passe-factice-de-test";

export type EnvoiRecu = {
  utilisateur: string;
  de: string;
  a: string[];
  brut: string;
};

function message(lignes: Record<string, string>, corps: string): string {
  return `${Object.entries(lignes)
    .map(([nom, valeur]) => `${nom}: ${valeur}`)
    .join("\r\n")}\r\n\r\n${corps}`;
}

/** La boîte de départ : un message de Bob dans la boîte de réception, un dossier Archives, les brouillons. */
export const MESSAGE_BUDGET = {
  sujet: "Budget 2027 du bureau",
  corps:
    "Bonjour Alice, voici la ventilation du budget 2027 : 12 400 euros pour la formation.",
  messageId: "<budget-2027@ministere.test>",
};

/** Un message marqué `\Draft` hors du dossier des brouillons, comme en laissent certains clients. */
export const MESSAGE_EBAUCHE = {
  sujet: "Ébauche de note au cabinet",
  corps: "Première version, à reprendre.",
};

export async function demarrerMessagerieDeTest(): Promise<{
  imapPort: number;
  smtpPort: number;
  recus: EnvoiRecu[];
  connexionsSmtp: () => number;
  /**
   * Combien de fois un identifiant a été présenté au serveur, en IMAP (LOGIN ou AUTHENTICATE) et en
   * SMTP (AUTH). Hors de `MCP_ALLOWED_HOSTS`, sans chiffrement, ces compteurs ne bougent pas : le
   * mot de passe n'est jamais parti en clair.
   */
  authentificationsImap: () => number;
  authentificationsSmtp: () => number;
  environnement: () => Record<string, string>;
  /** Un client IMAP du test, pour vérifier la boîte sans passer par le code vérifié. */
  ouvrir: () => Promise<ImapFlow>;
  arreter: () => Promise<void>;
}> {
  const imap = hoodiecrow({
    plugins: [
      "ID",
      "ENABLE",
      "UNSELECT",
      "NAMESPACE",
      "UIDPLUS",
      "MOVE",
      "SPECIAL-USE",
      "LITERALPLUS",
    ],
    users: { [IDENTIFIANT]: { password: MOT_DE_PASSE } },
    storage: {
      INBOX: {
        messages: [
          {
            raw: message(
              {
                From: `Bob Martin <bob@${DOMAINE}>`,
                To: IDENTIFIANT,
                Subject: MESSAGE_BUDGET.sujet,
                "Message-ID": MESSAGE_BUDGET.messageId,
                Date: "Mon, 30 Nov 2026 10:00:00 +0100",
                "Content-Type": "text/plain; charset=utf-8",
              },
              MESSAGE_BUDGET.corps,
            ),
            flags: [],
          },
        ],
      },
      "": {
        separator: "/",
        folders: {
          Drafts: { "special-use": "\\Drafts" },
          Archives: {},
          // Une boîte d'envoi (Courier-IMAP envoie ce qu'on y dépose) et la corbeille : `move_mail`
          // n'y dépose rien.
          Outbox: {},
          Corbeille: { "special-use": "\\Trash" },
          Projets: {
            messages: [
              {
                raw: message(
                  {
                    From: IDENTIFIANT,
                    To: `bob@${DOMAINE}`,
                    // Encodé (RFC 2047) : un en-tête porte de l'ASCII.
                    Subject: `=?UTF-8?B?${Buffer.from(MESSAGE_EBAUCHE.sujet).toString("base64")}?=`,
                    Date: "Tue, 1 Dec 2026 09:00:00 +0100",
                    "Content-Type": "text/plain; charset=utf-8",
                  },
                  MESSAGE_EBAUCHE.corps,
                ),
                flags: ["\\Draft", "\\Seen"],
              },
            ],
          },
        },
      },
    },
  });
  // Chaque LOGIN et chaque AUTHENTICATE de hoodiecrow passent par `getUser`.
  let authentificationsImap = 0;
  const getUser = imap.getUser.bind(imap);
  imap.getUser = (nom: string) => {
    authentificationsImap += 1;
    return getUser(nom);
  };
  await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));

  const recus: EnvoiRecu[] = [];
  let connexions = 0;
  let authentificationsSmtp = 0;
  const smtp = new SMTPServer({
    logger: false,
    // En clair sur le bouclage, comme le permet MCP_ALLOWED_HOSTS ; l'authentification reste exigée.
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authOptional: false,
    onConnect(_session, callback) {
      connexions += 1;
      callback();
    },
    onAuth(auth, _session, callback) {
      authentificationsSmtp += 1;
      if (auth.username === IDENTIFIANT && auth.password === MOT_DE_PASSE)
        callback(null, { user: auth.username });
      else callback(new Error("Invalid username or password"));
    },
    onData(stream, session, callback) {
      const morceaux: Buffer[] = [];
      stream.on("data", (morceau: Buffer) => morceaux.push(morceau));
      stream.on("end", () => {
        const from = session.envelope.mailFrom;
        recus.push({
          utilisateur: String(session.user ?? ""),
          de: from ? from.address : "",
          a: session.envelope.rcptTo.map(
            (destinataire) => destinataire.address,
          ),
          brut: Buffer.concat(morceaux).toString("utf8"),
        });
        callback();
      });
    },
  });
  await new Promise<void>((resolve) =>
    smtp.listen(0, "127.0.0.1", () => resolve()),
  );
  const imapPort = imap.address().port;
  const adresseSmtp = smtp.server.address();
  const smtpPort =
    adresseSmtp && typeof adresseSmtp === "object" ? adresseSmtp.port : 0;

  return {
    imapPort,
    smtpPort,
    recus,
    connexionsSmtp: () => connexions,
    authentificationsImap: () => authentificationsImap,
    authentificationsSmtp: () => authentificationsSmtp,
    environnement: () => ({
      MESSAGERIE_IMAP_URL: `imap://127.0.0.1:${imapPort}`,
      MESSAGERIE_SMTP_URL: `smtp://127.0.0.1:${smtpPort}`,
      MESSAGERIE_DOMAINES: DOMAINE,
      // Le clair n'est admis que pour un hôte nommé ici, comme le http.
      MCP_ALLOWED_HOSTS: "127.0.0.1",
    }),
    ouvrir: async () => {
      const client = new ImapFlow({
        host: "127.0.0.1",
        port: imapPort,
        secure: false,
        doSTARTTLS: false,
        auth: { user: IDENTIFIANT, pass: MOT_DE_PASSE },
        logger: false,
      });
      client.on("error", () => undefined);
      await client.connect();
      return client;
    },
    arreter: async () => {
      await new Promise<void>((resolve) => smtp.close(() => resolve()));
      await new Promise<void>((resolve) => imap.close(() => resolve()));
    },
  };
}
