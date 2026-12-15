// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { randomBytes } from "node:crypto";
import net from "node:net";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { mailOf, withMail } from "../../src/approvals/mail";
import { credentialPlace, encryptSecret } from "../../src/credentials";
import {
  messagerieFor,
  messagerieSetupCause,
} from "../../src/plugins/catalogue";
import type { McpCallResult } from "../../src/plugins/mcp";
import { callTool } from "../../src/plugins/messagerie";
import {
  type AccesMessagerie,
  accesRefuse,
  installerCoffreMessagerie,
} from "../../src/plugins/messagerie-coffre";
import type {
  ConfigurationMessagerie,
  ServeurMessagerie,
} from "../../src/plugins/messagerie-config";

/**
 * L'essai rejouable de la messagerie sur une boîte de test (#1493, fonction #1050).
 *
 * Le même scénario se joue contre la messagerie de test du dépôt (`tests/essai-messagerie.test.ts`)
 * et contre une vraie boîte d'essai, par `scripts/essai-messagerie.ts`, qui lit l'accès sur son
 * entrée standard. Il passe par le vrai `callTool` de la messagerie, sans modèle et sans carte de
 * validation : c'est le connecteur qui est essayé, pas la conversation. Un client IMAP à part, celui
 * de l'essai, dépose les messages fictifs, vérifie ce que le connecteur a fait et nettoie.
 *
 * Les étapes, dans l'ordre :
 *  1. `methodes` : les méthodes d'authentification que les serveurs IMAP et SMTP annoncent. Le SMTP
 *     est sondé sans s'authentifier : aucun mot de passe n'y part à cette étape ;
 *  2. `dossiers` : `list_folders`, et les dossiers que le serveur déclare `\Drafts` et `\Sent` ;
 *  3. `depot` : un dossier d'essai neuf, et deux messages fictifs de même objet, non lus, déposés par
 *     APPEND, d'expéditeurs et de jours différents ;
 *  4. `recherche` : `search_mail` sur l'objet les trouve tous deux, et par date et participants n'en
 *     rend qu'un, le bon ;
 *  5. `lecture` : `read_mail` le lit, et son drapeau `\Seen` n'a pas changé ;
 *  6. `brouillon` : `create_draft` vers l'adresse d'essai, avec un lien fictif, relu dans les
 *     brouillons ;
 *  7. `envoi`, sur demande seulement : `send_mail` vers l'adresse d'essai elle-même, jamais une autre,
 *     sa copie dans les envoyés, et sa réception relue dans la boîte de réception ;
 *  8. `port-ferme` : `send_mail` vers un port fermé de la machine qui joue l'essai, qui doit dire
 *     « non envoyé ». Rien ne part vers le service de messagerie à cette étape ;
 *  9. `nettoyage` : le dossier d'essai retiré, et le brouillon, la copie d'envoi (déposée par le
 *     connecteur ou gardée par le serveur) et le message reçu, retrouvés par leur Message-ID, propre à
 *     ce passage. Avec `MESSAGERIE_COPIE_ENVOYES=non`, le connecteur ne nomme aucun dossier des
 *     envoyés : la copie que le serveur garderait n'est ni vérifiée ni retirée, et le bilan le dit.
 *
 * LE BILAN ne dit ni l'accès, ni une adresse, ni un objet, ni un corps : des noms d'étapes, des
 * méthodes, des drapeaux, des uid, des comptes et des issues. Le texte d'une erreur du connecteur y
 * figure, borné : ces phrases sont écrites par Escouade et ne recopient rien du serveur.
 */

export const ETAPES_ESSAI = [
  "methodes",
  "dossiers",
  "depot",
  "recherche",
  "lecture",
  "brouillon",
  "envoi",
  "port-ferme",
  "nettoyage",
] as const;
export type NomEtape = (typeof ETAPES_ESSAI)[number];

export type EtapeEssai = {
  nom: NomEtape;
  etat: "reussie" | "echouee" | "sautee";
  detail: string;
};

export type BilanEssai = { etapes: EtapeEssai[]; reussi: boolean };

const LIBELLES: Record<NomEtape, string> = {
  methodes: "Méthodes d'authentification",
  dossiers: "Dossiers \\Drafts et \\Sent",
  depot: "Dépôt de deux messages fictifs",
  recherche: "Recherche par date et participants",
  lecture: "Lecture sans marquer lu",
  brouillon: "Brouillon avec lien",
  envoi: "Envoi à la boîte d'essai",
  "port-ferme": "Port fermé : non envoyé",
  nettoyage: "Nettoyage",
};

/** Les objets et les corps fictifs d'un passage : le test vérifie que le bilan n'en dit rien. */
export function textesFictifs(passage: string) {
  return {
    objet: `Arbitrage du budget fictif ${passage}`,
    corpsA: `Premier message fictif de l'essai ${passage}, de Léa.`,
    corpsB: `Second message fictif de l'essai ${passage}, de Paul.`,
    objetBrouillon: `Brouillon fictif ${passage}`,
    lien: `https://docs.essai.invalid/compte-rendu/${passage}`,
    objetEnvoi: `Envoi fictif ${passage}`,
    corpsEnvoi: `Message fictif de l'essai ${passage}, à soi-même.`,
  };
}

/** Les expéditeurs fictifs des deux messages déposés : un domaine réservé (RFC 6761), qui ne reçoit rien. */
const LEA = "lea@partenaire.invalid";
const PAUL = "paul@partenaire.invalid";
const JOUR_A = "2026-11-03";
const JOUR_B = "2026-11-04";

/** La personne que l'essai fait parler au connecteur ; son accès est dans un coffre en mémoire. */
const PERSONNE = "essai-messagerie";

/** Une ligne d'erreur du connecteur, bornée, pour le bilan. */
function erreurDe(resultat: McpCallResult): string {
  return resultat.text.split("\n")[0]?.slice(0, 240) ?? "";
}

/** Un identifiant du registre que le connecteur rend, s'il est un texte. */
function identifiant(resultat: McpCallResult, cle: string): string | undefined {
  const valeur = resultat.identifiers?.[cle];
  return typeof valeur === "string" ? valeur : undefined;
}

function uidsDe(texte: string): number[] {
  return [...texte.matchAll(/^- uid (\d+) /gm)].map((m) => Number(m[1]));
}

const attendre = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Le coffre de la messagerie, en mémoire, le temps de l'essai, avec une clé tirée au hasard. */
async function coffreEnMemoire(acces: AccesMessagerie): Promise<void> {
  const cle = randomBytes(32).toString("base64");
  const chiffre = await encryptSecret(
    cle,
    JSON.stringify(acces),
    credentialPlace("essai"),
  );
  installerCoffreMessagerie({
    encryptionKey: cle,
    store: {
      findLiveByKey: async ({ keyId }) =>
        keyId === PERSONNE ? ({ id: "essai" } as never) : null,
      readSecret: async () => ({ encryptedValue: chiffre, revokedAt: null }),
    },
  });
}

/** Un client IMAP réglé comme celui du connecteur (`avecBoite` de `messagerie.ts`). */
function clientImap(serveur: ServeurMessagerie, acces: AccesMessagerie) {
  const client = new ImapFlow({
    host: serveur.host,
    port: serveur.port,
    secure: serveur.chiffrement === "tls",
    ...(serveur.chiffrement === "starttls" ? { doSTARTTLS: true } : {}),
    auth: { user: acces.identifiant, pass: acces.motDePasse },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
  client.on("error", () => undefined);
  return client;
}

/**
 * Les méthodes SASL que le serveur SMTP annonce, après STARTTLS s'il le faut, comme l'envoi. La
 * sonde passe par une méthode à elle, qui ne présente rien au serveur : aucun identifiant n'y part.
 */
async function methodesSmtp(serveur: ServeurMessagerie): Promise<string[]> {
  const connexion = new SMTPConnection({
    host: serveur.host,
    port: serveur.port,
    secure: serveur.chiffrement === "tls",
    requireTLS: serveur.chiffrement === "starttls",
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    logger: false,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    customAuth: {
      "ESCOUADE-SONDE": (contexte) => {
        methodes = [...contexte.authMethods];
        contexte.resolve();
      },
    },
  });
  let methodes: string[] = [];
  connexion.on("error", () => undefined);
  try {
    await new Promise<void>((resolve, reject) =>
      connexion.connect((erreur) => (erreur ? reject(erreur) : resolve())),
    );
    await new Promise<void>((resolve, reject) =>
      connexion.login({ method: "ESCOUADE-SONDE" }, (erreur) =>
        erreur ? reject(erreur) : resolve(),
      ),
    );
    return methodes.map((m) => m.toUpperCase());
  } finally {
    connexion.quit();
    connexion.close();
  }
}

/** Un port de la machine où plus rien n'écoute. */
async function portFerme(): Promise<number> {
  const serveur = net.createServer();
  await new Promise<void>((resolve) =>
    serveur.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = serveur.address() as net.AddressInfo;
  await new Promise<void>((resolve) => serveur.close(() => resolve()));
  return port;
}

/** Les uid d'un dossier qui portent ce Message-ID. */
async function uidsParMessageId(
  client: ImapFlow,
  dossier: string,
  messageId: string,
): Promise<number[]> {
  await client.mailboxOpen(dossier, { readOnly: true });
  const trouves = await client.search(
    { header: { "message-id": messageId } },
    { uid: true },
  );
  return trouves || [];
}

async function drapeaux(
  client: ImapFlow,
  dossier: string,
  uid: number,
): Promise<string[]> {
  await client.mailboxOpen(dossier, { readOnly: true });
  const lu = await client.fetchOne(String(uid), { flags: true }, { uid: true });
  return lu ? [...(lu.flags ?? [])] : [];
}

function messageFictif(options: {
  de: string;
  a: string;
  date: string;
  objet: string;
  messageId: string;
  corps: string;
}): Buffer {
  const objet = `=?UTF-8?B?${Buffer.from(options.objet).toString("base64")}?=`;
  return Buffer.from(
    [
      `From: ${options.de}`,
      `To: ${options.a}`,
      `Subject: ${objet}`,
      `Message-ID: ${options.messageId}`,
      `Date: ${options.date}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      options.corps,
      "",
    ].join("\r\n"),
    "utf8",
  );
}

/**
 * Joue l'essai. `acces.adresse` est l'adresse de la boîte d'essai : l'expéditeur, et le seul
 * destinataire de tout ce que l'essai écrit ou envoie. `envoyer` joue l'étape d'envoi, que rien ne
 * joue sans elle. `attenteReceptionMs` borne l'attente de la réception (60 secondes par défaut).
 */
export async function jouerEssaiMessagerie(options: {
  environnement: Record<string, string | undefined>;
  acces: AccesMessagerie;
  envoyer?: boolean;
  attenteReceptionMs?: number;
}): Promise<BilanEssai> {
  const { environnement, acces } = options;
  const refus = accesRefuse(acces);
  if (refus) throw new Error(refus);
  const configuration: ConfigurationMessagerie | null =
    messagerieFor(environnement);
  if (!configuration)
    throw new Error(
      messagerieSetupCause(environnement) ??
        "La messagerie n'est pas configurée.",
    );
  const adresse = acces.adresse;
  const passage = `${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
  const textes = textesFictifs(passage);
  const idA = `<essai${passage}a@partenaire.invalid>`;
  const idB = `<essai${passage}b@partenaire.invalid>`;
  const etapes: EtapeEssai[] = [];
  const noter = (nom: NomEtape, etat: EtapeEssai["etat"], detail: string) =>
    etapes.push({ nom, etat, detail });
  /** Ce que l'essai a écrit hors de son dossier, à retirer : dossier et Message-ID. */
  const aRetirer: { dossier: string; messageId: string; quoi: string }[] = [];

  const appel = async (
    outil: string,
    args: Record<string, unknown>,
    env: Record<string, string | undefined> = environnement,
  ): Promise<McpCallResult> => {
    try {
      return await callTool(
        { url: "builtin://messagerie", actorId: PERSONNE },
        outil,
        args,
        env,
      );
    } catch (erreur) {
      const resultat: McpCallResult = {
        text: `Refusé : ${erreur instanceof Error ? erreur.message : String(erreur)}`,
        isError: true,
        truncated: false,
      };
      // Le reçu d'un envoi refusé avant le serveur SMTP voyage avec l'erreur.
      return withMail(resultat, mailOf(erreur));
    }
  };

  await coffreEnMemoire(acces);
  const client = clientImap(configuration.imap, acces);
  let connecte = false;
  let dossierEssai: string | null = null;
  try {
    // 1. Les méthodes d'authentification.
    const morceaux: string[] = [];
    let methodesOk = true;
    try {
      await client.connect();
      connecte = true;
      // Les capacités `AUTH=` lues avant l'authentification, et celle qui a servi (vrai) ; la
      // commande LOGIN, sans SASL, s'y inscrit sous `LOGIN`.
      const auth = (
        client as unknown as { authCapabilities?: Map<string, boolean> }
      ).authCapabilities;
      const annoncees = [...(auth?.keys() ?? [])]
        .filter((cle) => cle.startsWith("AUTH="))
        .map((cle) => cle.slice(5));
      const servie = [...(auth?.entries() ?? [])].find(([, vrai]) => vrai)?.[0];
      morceaux.push(
        `IMAP : ${annoncees.length ? annoncees.join(", ") : "aucune méthode AUTH= annoncée"}, connexion par ${servie ? servie.replace(/^AUTH=/, "AUTHENTICATE ") : "LOGIN"}`,
      );
    } catch (erreur) {
      methodesOk = false;
      const code = (erreur as { code?: unknown })?.code;
      morceaux.push(
        `IMAP : connexion ou authentification refusée${typeof code === "string" ? ` (${code})` : ""}`,
      );
    }
    try {
      const smtp = await methodesSmtp(configuration.smtp);
      if (!smtp.some((m) => m === "PLAIN" || m === "LOGIN")) methodesOk = false;
      morceaux.push(
        `SMTP : ${smtp.length ? smtp.join(", ") : "aucune méthode annoncée"}${smtp.some((m) => m === "PLAIN" || m === "LOGIN") ? "" : " (Escouade présente PLAIN ou LOGIN)"}`,
      );
    } catch (erreur) {
      methodesOk = false;
      const code = (erreur as { code?: unknown })?.code;
      morceaux.push(
        `SMTP : injoignable${typeof code === "string" ? ` (${code})` : ""}`,
      );
    }
    noter("methodes", methodesOk ? "reussie" : "echouee", morceaux.join(" ; "));

    // 2. Les dossiers, par le connecteur.
    const liste = await appel("list_folders", {});
    if (liste.isError) {
      noter("dossiers", "echouee", erreurDe(liste));
    } else {
      const brouillons = /^- .+ \(Drafts\)/m.test(liste.text);
      const envoyes = /^- .+ \(Sent\)/m.test(liste.text);
      noter(
        "dossiers",
        brouillons && envoyes ? "reussie" : "echouee",
        `\\Drafts ${brouillons ? "déclaré" : "non déclaré"} ; \\Sent ${envoyes ? "déclaré" : "non déclaré (Escouade cherche alors un dossier nommé Sent ou Envoyés)"}`,
      );
    }

    if (!connecte) {
      for (const nom of ["depot", "recherche", "lecture", "brouillon"] as const)
        noter(nom, "sautee", "la connexion IMAP de l'essai n'a pas abouti");
    } else {
      // 3. Le dépôt.
      let uidA: number | null = null;
      let uidB: number | null = null;
      try {
        const prefixe = client.namespace?.prefix ?? "";
        const chemin = `${prefixe}EssaiEscouade-${passage}`;
        await client.mailboxCreate(chemin);
        dossierEssai = chemin;
        await client.append(
          chemin,
          messageFictif({
            de: `Léa Fictive <${LEA}>`,
            a: adresse,
            date: "Tue, 3 Nov 2026 10:00:00 +0100",
            objet: textes.objet,
            messageId: idA,
            corps: textes.corpsA,
          }),
          [],
        );
        await client.append(
          chemin,
          messageFictif({
            de: `Paul Fictif <${PAUL}>`,
            a: adresse,
            date: "Wed, 4 Nov 2026 10:00:00 +0100",
            objet: textes.objet,
            messageId: idB,
            corps: textes.corpsB,
          }),
          [],
        );
        [uidA = null] = await uidsParMessageId(client, chemin, idA);
        [uidB = null] = await uidsParMessageId(client, chemin, idB);
        noter(
          "depot",
          uidA && uidB ? "reussie" : "echouee",
          uidA && uidB
            ? `dossier d'essai créé, deux messages de même objet déposés non lus (uid ${uidA} et ${uidB})`
            : "les messages déposés ne se retrouvent pas par leur Message-ID",
        );
      } catch (erreur) {
        const code = (erreur as { code?: unknown })?.code;
        noter(
          "depot",
          "echouee",
          `création du dossier d'essai ou dépôt refusés${typeof code === "string" ? ` (${code})` : ""}`,
        );
      }

      // 4. La recherche.
      if (dossierEssai && uidA && uidB) {
        const tous = await appel("search_mail", {
          folder: dossierEssai,
          query: passage,
        });
        const un = await appel("search_mail", {
          folder: dossierEssai,
          sender: LEA,
          to: adresse,
          since: JOUR_A,
          before: JOUR_B,
        });
        if (tous.isError || un.isError) {
          noter("recherche", "echouee", erreurDe(tous.isError ? tous : un));
        } else {
          const lesDeux = uidsDe(tous.text).sort((a, b) => a - b);
          const seul = uidsDe(un.text);
          const ok =
            lesDeux.length === 2 &&
            lesDeux.includes(uidA) &&
            lesDeux.includes(uidB) &&
            seul.length === 1 &&
            seul[0] === uidA;
          noter(
            "recherche",
            ok ? "reussie" : "echouee",
            `par l'objet : ${lesDeux.length} message(s) ; par date et participants : ${seul.length} message(s)${seul.length === 1 ? (seul[0] === uidA ? ", le bon" : ", pas le bon") : ""}`,
          );
        }

        // 5. La lecture, sans changer `\Seen`.
        const avant = await drapeaux(client, dossierEssai, uidA);
        const lu = await appel("read_mail", {
          folder: dossierEssai,
          uid: uidA,
        });
        const apres = await drapeaux(client, dossierEssai, uidA);
        if (lu.isError) {
          noter("lecture", "echouee", erreurDe(lu));
        } else {
          const bon =
            lu.text.includes(`essai${passage}a`) &&
            !lu.text.includes(`essai${passage}b`);
          const marque = !avant.includes("\\Seen") && apres.includes("\\Seen");
          noter(
            "lecture",
            bon && !marque && !avant.includes("\\Seen") ? "reussie" : "echouee",
            [
              bon ? "le bon message lu" : "ce n'est pas le message demandé",
              marque
                ? "le serveur a marqué le message lu à la lecture (\\Seen posé)"
                : avant.includes("\\Seen")
                  ? "le message était déjà marqué lu avant la lecture"
                  : "\\Seen inchangé",
            ].join(" ; "),
          );
        }
      } else {
        noter("recherche", "sautee", "le dépôt n'a pas abouti");
        noter("lecture", "sautee", "le dépôt n'a pas abouti");
      }

      // 6. Le brouillon, avec un lien fictif.
      const brouillon = await appel("create_draft", {
        to: [adresse],
        subject: textes.objetBrouillon,
        body: `Bonjour, le compte rendu fictif est ici : ${textes.lien}`,
      });
      const dossierBrouillon = identifiant(brouillon, "folder");
      const idBrouillon = identifiant(brouillon, "messageId");
      if (brouillon.isError || !dossierBrouillon || !idBrouillon) {
        noter("brouillon", "echouee", erreurDe(brouillon));
      } else {
        aRetirer.push({
          dossier: dossierBrouillon,
          messageId: idBrouillon,
          quoi: "brouillon",
        });
        const [uid] = await uidsParMessageId(
          client,
          dossierBrouillon,
          idBrouillon,
        );
        let lien = false;
        let marque = false;
        if (uid) {
          const lu = await client.fetchOne(
            String(uid),
            { source: true, flags: true },
            { uid: true },
          );
          // `fetchOne` rend faux pour un message absent.
          const message = lu || null;
          marque = [...(message?.flags ?? [])].includes("\\Draft");
          const source = message?.source;
          const texte = source ? ((await simpleParser(source)).text ?? "") : "";
          lien = texte.includes(textes.lien);
        }
        noter(
          "brouillon",
          uid && lien && marque ? "reussie" : "echouee",
          !uid
            ? "le brouillon ne se retrouve pas dans le dossier des brouillons"
            : `relu dans les brouillons (uid ${uid}) ; lien ${lien ? "présent" : "absent"} ; \\Draft ${marque ? "posé" : "absent"}`,
        );
      }
    }

    // 7. L'envoi, sur demande, à l'adresse d'essai seule.
    if (!options.envoyer) {
      noter("envoi", "sautee", "non demandé");
    } else {
      const envoi = await appel("send_mail", {
        to: [adresse],
        subject: textes.objetEnvoi,
        body: textes.corpsEnvoi,
      });
      const recu = mailOf(envoi);
      const messageId = identifiant(envoi, "messageId");
      if (envoi.isError || recu?.outcome !== "accepted" || !messageId) {
        noter(
          "envoi",
          "echouee",
          `issue ${recu?.outcome ?? "inconnue"} : ${erreurDe(envoi)}`,
        );
      } else {
        const copie = identifiant(envoi, "sentCopy") ?? "inconnue";
        const dossierCopie = identifiant(envoi, "sentFolder");
        // La copie déposée par le connecteur (`saved`) ou gardée par le serveur (`present`) : les
        // deux nomment leur dossier. Coupée (`off`), aucun dossier n'est nommé : celle que le serveur
        // garderait n'est ni vérifiée ni retirée, et le bilan le dit.
        if (dossierCopie && (copie === "saved" || copie === "present"))
          aRetirer.push({
            dossier: dossierCopie,
            messageId,
            quoi: "copie d'envoi",
          });
        const limite = Date.now() + (options.attenteReceptionMs ?? 60_000);
        const debut = Date.now();
        let recuDans: number | null = null;
        if (connecte) {
          for (;;) {
            if ((await uidsParMessageId(client, "INBOX", messageId)).length) {
              recuDans = Date.now() - debut;
              break;
            }
            if (Date.now() >= limite) break;
            await attendre(2_000);
          }
        }
        // Même arrivé après coup, le message reçu est cherché au nettoyage.
        aRetirer.push({ dossier: "INBOX", messageId, quoi: "message reçu" });
        const copieOk =
          copie === "saved" || copie === "present" || copie === "off";
        noter(
          "envoi",
          copieOk && recuDans !== null ? "reussie" : "echouee",
          [
            "accepté par le serveur SMTP (une acceptation, pas une remise)",
            copie === "off"
              ? "copie dans les envoyés : off (MESSAGERIE_COPIE_ENVOYES=non : la copie que garderait le serveur n'est ni vérifiée ni retirée)"
              : `copie dans les envoyés : ${copie}`,
            recuDans !== null
              ? `reçu dans la boîte de réception en ${Math.ceil(recuDans / 1000)} s`
              : "pas reçu dans la boîte de réception dans le délai",
          ].join(" ; "),
        );
      }
    }

    // 8. Un port fermé : non envoyé, sans rien demander au service de messagerie.
    const port = await portFerme();
    const ferme = await appel(
      "send_mail",
      {
        to: [adresse],
        subject: textes.objetEnvoi,
        body: textes.corpsEnvoi,
      },
      {
        ...environnement,
        MESSAGERIE_SMTP_URL: `smtp://127.0.0.1:${port}`,
        MCP_ALLOWED_HOSTS: [environnement.MCP_ALLOWED_HOSTS, "127.0.0.1"]
          .filter(Boolean)
          .join(","),
      },
    );
    const issue = mailOf(ferme)?.outcome;
    noter(
      "port-ferme",
      issue === "not_sent" ? "reussie" : "echouee",
      `issue ${issue ?? "inconnue"}${issue === "not_sent" ? " : rien n'est parti" : ""}`,
    );
  } finally {
    // 9. Le nettoyage, quoi qu'il soit arrivé.
    const retires: string[] = [];
    let nettoye = connecte;
    if (connecte) {
      for (const { dossier, messageId, quoi } of aRetirer) {
        try {
          const uids = await uidsParMessageId(client, dossier, messageId);
          if (!uids.length) continue;
          await client.mailboxOpen(dossier);
          await client.messageDelete(uids.join(","), { uid: true });
          retires.push(quoi);
        } catch {
          nettoye = false;
        }
      }
      if (dossierEssai) {
        try {
          await client.mailboxDelete(dossierEssai);
          const reste = (await client.list()).some(
            (boite) => boite.path === dossierEssai,
          );
          if (reste) nettoye = false;
          else retires.unshift("dossier d'essai");
        } catch {
          nettoye = false;
        }
      }
      await client.logout().catch(() => client.close());
    } else client.close();
    installerCoffreMessagerie(null);
    noter(
      "nettoyage",
      nettoye ? "reussie" : "echouee",
      connecte
        ? `${retires.length ? `retirés : ${retires.join(", ")}` : "rien à retirer"}${nettoye ? "" : " ; un retrait a échoué, à faire à la main"}`
        : "la connexion IMAP de l'essai n'a pas abouti : rien n'a été déposé",
    );
  }
  etapes.sort(
    (a, b) => ETAPES_ESSAI.indexOf(a.nom) - ETAPES_ESSAI.indexOf(b.nom),
  );
  return {
    etapes,
    reussi: etapes.every((etape) => etape.etat !== "echouee"),
  };
}

/** Le bilan, une ligne par étape, tel que le script l'imprime. */
export function bilanEnTexte(bilan: BilanEssai): string {
  const etats = { reussie: "réussie", echouee: "ÉCHOUÉE", sautee: "sautée" };
  return [
    ...bilan.etapes.map(
      (etape) =>
        `[${etats[etape.etat]}] ${LIBELLES[etape.nom]} : ${etape.detail}`,
    ),
    bilan.reussi
      ? "Essai réussi."
      : "Essai en échec : voir les étapes marquées ÉCHOUÉE.",
  ].join("\n");
}
