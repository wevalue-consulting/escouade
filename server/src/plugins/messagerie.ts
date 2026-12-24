// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { pipeline, type Readable } from "node:stream";
import { domainToUnicode } from "node:url";
import { APPROVAL_CARD_ENTRIES } from "@openbot/shared/approval-card-limits";
import { MAX_FILE_BYTES } from "@openbot/shared/attachments";
import {
  brouillonEnregistre,
  courrielAbsent,
  courrielDeplace,
  NOM_NETTOYE,
} from "@openbot/shared/messagerie-ecriture";
import { productName } from "@openbot/shared/product-name";
import {
  ImapFlow,
  type MessageEnvelopeObject,
  type SearchObject,
} from "imapflow";
import {
  type AddressObject,
  type AttachmentCommon,
  type AttachmentStream,
  type EmailAddress,
  type HeaderLines,
  type Headers,
  MailParser,
  type MessageText,
} from "mailparser";
import nodemailer from "nodemailer";
import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";
import {
  notSentMail,
  smtpReceipt,
  uncertainMail,
  withMail,
} from "../approvals/mail";
import { APPROVAL_PREVIEW_CHARS, hidesSecret } from "../approvals/types";
import { normalizeDomain } from "../auth/email-domain";
import { hasPdfSignature } from "../channels/attachment-mime";
import { cutAtCodeUnits } from "../channels/text";
import {
  ADRESSE_ILLISIBLE,
  adresseLue,
  cleanText,
  extractPdfText,
  pdfCutNote,
  pdfFileRefusal,
  surUneLigne,
} from "../documents/pdf-text";
import { messagerieAnnulee } from "./arret-des-appels";
import { retirerLeCache } from "./messagerie-html-cache";
import { messagerieFor, messagerieSetupCause } from "./catalogue";
import { asResult, isTextual } from "./google-drive-rest";
import {
  brouillonSansEchappement,
  citationMarkdown,
  markdownLine,
  markdownText,
} from "./markdown-link";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import {
  type AccesMessagerie,
  accesMessagerieDe,
  estAdresseNue,
} from "./messagerie-coffre";
import {
  type ConfigurationMessagerie,
  messagerieFermeePourLeModele,
  type ServeurMessagerie,
} from "./messagerie-config";
import {
  creerBorneDeConnexions,
  creerFileDeLectures,
  LIMITES_CONNEXIONS,
  LIMITES_LECTURES,
  type Occupee,
} from "./messagerie-lectures";
import { PluginRefusedError } from "./plugin-store/model";

/**
 * La messagerie de l'organisation par IMAP et SMTP : le serveur d'outils de l'application, hébergé
 * dans le processus du serveur (#5).
 *
 * Même contrat que `grist.ts` et `microsoft-graph.ts` (`listTools`, `callTool`,
 * `refusalBeforeApproval`), choisi par l'entrée `messagerie` du catalogue. Les adresses des
 * serveurs et les domaines de l'organisation sont relus dans la configuration à chaque appel
 * (`messagerie-config.ts`) ; l'accès de la personne est lu dans le coffre (`messagerie-coffre.ts`),
 * pour la personne que la session désigne (`connection.actorId`), jamais pour une autre.
 *
 * LES RÈGLES PAR DÉFAUT, et où elles vivent :
 * - aucun envoi sans validation : `send_mail` est dans `alwaysAsk` de l'entrée, une carte fermée à
 *   chaque envoi (« Autoriser une fois » ou « Refuser »), qu'aucune règle ne lève
 *   (`approvals/always-ask.ts`) ;
 * - ni envoi ni transfert hors des domaines de l'organisation : un destinataire hors de
 *   `MESSAGERIE_DOMAINES` est refusé avant la carte ({@link refusalBeforeApproval}) et de nouveau au
 *   moment d'envoyer, avec la configuration de cet instant. Aucun outil ne transfère ;
 * - les pièces jointes ne partent jamais : `send_mail` et `create_draft` n'en prennent aucune, un
 *   argument inconnu est refusé, et nodemailer ne lit ni fichier ni adresse (`disableFileAccess`,
 *   `disableUrlAccess`). Une pièce jointe reçue est nommée et numérotée par `read_mail` ;
 *   `read_attachment` en lit le texte SUR PLACE (#295), PDF et texte seulement, voir
 *   {@link lirePiece}. Rien n'en part vers un service externe, l'OCR compris, même quand
 *   l'exploitant l'a ouvert pour les PDF joints à une conversation.
 *
 * CE QUE CE MODULE NE FAIT PAS, ET C'EST VOULU : aucun transfert, aucune suppression, aucune copie
 * cachée, aucun expéditeur ni en-tête choisi par le modèle (l'expéditeur est l'adresse du coffre),
 * aucun appel à un modèle pour résumer (`summarize_mail` rend un condensé que le collègue IA résume
 * lui-même), aucune autre adresse que celles de la configuration.
 *
 * LA MÉMOIRE (#299). `read_mail`, `read_attachment` et `summarize_mail` lisent chaque message en
 * entier, jusqu'à 10 Mo. Depuis #404, sa source arrive en flux, par morceaux de 1 Mo, et passe à
 * l'analyse à mesure, sans être jamais rassemblée en un bloc (voir {@link messageDe}). Ils passent
 * par la file des lectures (`messagerie-lectures.ts`) :
 * quatre lectures à la fois pour l'instance, une à la fois par personne, et au-delà d'une attente
 * bornée « réessayez ». Une demande qui attend n'a encore ouvert aucune connexion. `read_mail` et
 * `summarize_mail` ne gardent des pièces jointes que leur liste : leur contenu passe en flux, compté,
 * jamais rassemblé en mémoire (#317, voir {@link analyser}). `read_attachment` ne garde que le
 * contenu de la pièce qu'il lit, jamais celui des autres pièces du message (#350).
 *
 * LES CONNEXIONS (#317). Les autres outils IMAP (`list_folders`, `search_mail`, `move_mail`,
 * `create_draft`, et la copie d'un envoi accepté dans les envoyés, #1402) ouvrent deux connexions à
 * la fois au plus par personne, à part de la file des
 * lectures. L'attente d'une place est bornée (60 secondes), et un appel annulé (Stop) sort de la file
 * tout de suite. Une lecture de message déjà commencée s'arrête aussi : sa connexion est fermée. Une
 * écriture déjà commencée va à son terme : arrêtée en route, on ne saurait plus si elle a eu lieu.
 *
 * L'AUDIT ne garde que les identifiants (`identifiers`) : le dossier, l'uid et le Message-ID, le nom
 * et le numéro d'une pièce jointe lue, les destinataires d'un envoi ou d'un brouillon. Ceux qu'un
 * tiers a pu écrire (le Message-ID, le nom d'une pièce, un nom de dossier) y sont écrits nettoyés,
 * sur une ligne, comme le modèle les lit (#298, #310) : l'administrateur lit le registre, et
 * l'exporte. Jamais un sujet, un corps, le contenu d'une pièce jointe, un texte de recherche ni un
 * accès. Les phrases
 * d'échec, que le registre garde aussi, sont écrites ici et ne recopient rien du serveur ni d'une
 * pièce jointe, sauf son nom.
 *
 * Les descriptions et les résultats sont écrits pour le modèle, en anglais comme ceux des autres
 * connecteurs ; les refus, en français, après le marqueur `Refused.` que pose le magasin.
 */

/** Le délai d'établissement d'une connexion IMAP ou SMTP. */
const DELAI_CONNEXION_MS = 15_000;
/** Le délai d'une connexion sans réponse. */
const DELAI_MS = 30_000;

/** Combien de messages une recherche rend au plus, et par défaut. */
const MAX_RECHERCHE = 25;
const RECHERCHE_DEFAUT = 10;
/** Combien de messages un condensé rassemble au plus, et par défaut. */
const MAX_CONDENSE = 10;
const CONDENSE_DEFAUT = 5;
/** Le début de chaque texte qu'un condensé garde. */
const EXTRAIT = 600;
/** Le plus gros message lu : au-delà, ses en-têtes seulement. */
const MAX_OCTETS_MESSAGE = 10 * 1024 * 1024;
/**
 * Destinataires d'un envoi ou d'un brouillon, tous champs confondus : ce que la carte montre, à la
 * même source qu'elle (#485).
 */
export const MAX_DESTINATAIRES = APPROVAL_CARD_ENTRIES;
const MAX_SUJET = 300;
/** Le corps d'un envoi : ce que la carte de validation montre en entier. */
export const MAX_CORPS_ENVOI = APPROVAL_PREVIEW_CHARS;
export const MAX_CORPS_BROUILLON = 20_000;

/**
 * Escouade (#1621) : le refus d'un envoi dont le texte dépasse {@link MAX_CORPS_ENVOI}, écrit pour le
 * collègue IA. Un compte rendu de réunion dépasse souvent cette borne. Le refus ne disait que
 * « body dépasse 2000 caractères. » : le collègue IA devinait la suite, et pouvait raccourcir le
 * compte rendu de lui-même, ce que la personne aurait validé sans savoir qu'il n'était plus celui
 * qu'elle avait relu. Il dit maintenant que rien n'est parti, de ne rien couper sans elle, et les deux
 * chemins qui tiennent : le lien du compte rendu déposé dans Docs, dont la carte dit qui peut l'ouvrir
 * (#1151), et le brouillon que la personne relit et envoie elle-même. La borne ne change pas : la
 * carte montre l'envoi en entier.
 */
export function corpsTropLong(longueur: number): string {
  return `Envoi refusé : le texte fait ${longueur} caractères, et un envoi en porte ${MAX_CORPS_ENVOI} au plus, pour que la carte de validation le montre en entier. Rien n'a été envoyé ni soumis à la personne. Ne raccourcir, ne résumer ni ne découper le texte sans son accord. Pour un texte plus long, comme un compte rendu : un court message avec le lien du document déposé dans Docs (la carte dira qui peut l'ouvrir), ou un brouillon avec create_draft (${MAX_CORPS_BROUILLON} caractères au plus), que la personne relit et envoie depuis sa messagerie. Lui demander lequel elle préfère.`;
}
const MAX_REQUETE = 200;
const MAX_DOSSIER = 200;
/** Combien d'identifiants une ligne d'audit garde par liste. */
const MAX_IDENTIFIANTS = 50;
/** Le plus grand numéro de pièce jointe admis en argument : une borne, pas une promesse. */
const MAX_RANG_PIECE = 1_000;
/** Le nom d'une pièce jointe, tel qu'il est montré et écrit au registre : une ligne, bornée. */
const MAX_NOM_PIECE = 200;
/**
 * Le texte d'une pièce jointe lue (#295) : ce qui tient dans un résultat d'outil
 * ({@link MAX_RESULT_CHARS}), avec la place de la ligne d'en-tête et de la note de coupe. La même
 * borne que le `read_file` de Microsoft 365.
 */
const CARACTERES_PIECE = MAX_RESULT_CHARS - 1_000;
/** Une pièce jointe texte : au-delà, elle n'est pas lue. La limite d'un fichier texte joint. */
const MAX_OCTETS_PIECE_TEXTE = MAX_FILE_BYTES;

const LIMITE_HELP = `How many messages, newest first (1 to ${MAX_RECHERCHE}, default ${RECHERCHE_DEFAUT}).`;

/** #2169 : répondre dans le fil d'un courriel reçu. */
const CHAMPS_DE_REPONSE = {
  replyToUid: {
    type: "integer",
    description:
      "Only for a reply: the uid of the message it answers, as search_mail and read_mail give it. The reply then joins that message's thread. The recipients and the subject (Re: …) are still to be given.",
  },
  replyToFolder: {
    type: "string",
    description:
      "Only for a reply: the folder of the message it answers. Default INBOX.",
  },
} as const;

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "list_folders",
    description:
      "List the folders of the person's mailbox on the organisation's mail server, with the role of each (Inbox, Drafts, Sent, Archive, Trash, Junk) when the server gives one. Reads only.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_mail",
    description:
      "Search one mailbox folder, combining all supplied filters. Give at least one of query, sender, to, cc, since, before or unread. Dates use the calendar day in the Date header, ignoring time and zone. Returns uid, UTC timestamp, sender and subject, highest uid first. Use folder and uid together in read_mail. Search again after a move or folder reset. Addresses in headers are not proof of identity. Narrow a partial search. Reads only, without marking messages as read.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Text in the subject, sender or body.",
        },
        sender: {
          type: "string",
          description:
            "Sole From address, e.g. name@example.org. Use bare addresses, preserving case before @.",
        },
        to: {
          type: "string",
          description: "One bare email address in To.",
        },
        cc: {
          type: "string",
          description: "One bare email address in Cc.",
        },
        since: {
          type: "string",
          description: "First day sent, inclusive (YYYY-MM-DD).",
        },
        before: {
          type: "string",
          description: "First day excluded (YYYY-MM-DD), later than since.",
        },
        unread: {
          type: "boolean",
          description:
            "true: only the messages not yet read. Combine with since for the unread messages of a period.",
        },
        folder: {
          type: "string",
          description:
            "The folder to search, from list_folders. Default INBOX.",
        },
        limit: { type: "integer", description: LIMITE_HELP },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_mail",
    description:
      "Read one message of the person's mailbox by its folder and uid: sender, recipients, date, subject, Message-ID, In-Reply-To and References for a reply (with the message it answers, when that one is in the same folder), its text, and its attachments, numbered, by name, type and size. read_attachment reads the text of one of them. Reads only: the message is not marked as read.",
    inputSchema: {
      type: "object",
      properties: {
        folder: {
          type: "string",
          description: "The message's folder. Default INBOX.",
        },
        uid: {
          type: "integer",
          description: "The message's uid, from search_mail or summarize_mail.",
        },
      },
      required: ["uid"],
    },
  },
  {
    name: "read_attachment",
    description:
      "Read the text of one attachment of a message, by the message's folder and uid and the attachment's number as read_mail lists it. Only PDF and text attachments are read, on this deployment's own server: an attachment is never sent anywhere, so a scanned PDF (images only) stays unread. Reads only: the message is not marked as read.",
    inputSchema: {
      type: "object",
      properties: {
        folder: {
          type: "string",
          description: "The message's folder. Default INBOX.",
        },
        uid: {
          type: "integer",
          description: "The message's uid, from search_mail or summarize_mail.",
        },
        attachment: {
          type: "integer",
          description:
            "The attachment's number, as read_mail lists it: 1 for the first.",
        },
      },
      required: ["uid", "attachment"],
    },
  },
  {
    name: "summarize_mail",
    description:
      "Gather the newest messages of one folder in one call — uid, date, sender, subject and the start of each text — so that you can summarise them for the person. Reads only: nothing is marked as read.",
    inputSchema: {
      type: "object",
      properties: {
        folder: {
          type: "string",
          description: "The folder, from list_folders. Default INBOX.",
        },
        unreadOnly: {
          type: "boolean",
          description: "Only the messages not yet read. Default false.",
        },
        limit: {
          type: "integer",
          description: `How many messages (1 to ${MAX_CONDENSE}, default ${CONDENSE_DEFAUT}).`,
        },
      },
    },
  },
  {
    name: "create_draft",
    description:
      "Save a draft in the person's Drafts folder, from the person's own address, only to addresses of the organisation's own domains. It is NOT sent: the person reviews and sends it from their own mail client. No attachment.",
    inputSchema: {
      type: "object",
      properties: {
        ...CHAMPS_DE_REPONSE,
        to: {
          type: "array",
          items: { type: "string" },
          description:
            "Recipients' bare email addresses (name@domain), in the organisation's domains.",
        },
        cc: {
          type: "array",
          items: { type: "string" },
          description:
            "Copy recipients' bare email addresses, in the organisation's domains.",
        },
        subject: { type: "string", description: "The subject, one line." },
        body: { type: "string", description: "The text of the message." },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "move_mail",
    description:
      "File one message: move it from one folder of the person's mailbox to another existing folder (see list_folders). Never to the trash or to an outbox, and never a draft.",
    inputSchema: {
      type: "object",
      properties: {
        folder: {
          type: "string",
          description: "The folder the message is in. Default INBOX.",
        },
        uid: { type: "integer", description: "The message's uid." },
        destination: {
          type: "string",
          description: "The folder to move it to, from list_folders.",
        },
      },
      required: ["uid", "destination"],
    },
  },
  {
    name: "send_mail",
    description: `Send a message from the person's own address, only to addresses of the organisation's own domains. The person approves each send on a card before it leaves. At most ${MAX_DESTINATAIRES} recipients and ${MAX_CORPS_ENVOI} characters of text. A longer text, such as meeting minutes, is never shortened or split without the person's consent. Ask the person which she prefers before either: a short message with the link to the document filed in Docs, or a draft saved with create_draft (up to ${MAX_CORPS_BROUILLON} characters) for her to send. No attachment, no blind copy, no forwarding: anybody outside the organisation is written to by the person themselves, from their own mail client.`,
    inputSchema: {
      type: "object",
      properties: {
        ...CHAMPS_DE_REPONSE,
        to: {
          type: "array",
          items: { type: "string" },
          description:
            "Recipients' bare email addresses (name@domain), in the organisation's domains.",
        },
        cc: {
          type: "array",
          items: { type: "string" },
          description:
            "Copy recipients' bare email addresses, in the organisation's domains.",
        },
        subject: { type: "string", description: "The subject, one line." },
        body: { type: "string", description: "The text of the message." },
      },
      required: ["to", "subject", "body"],
    },
  },
]);

type Connection = {
  mailSender?: string;
  url: string;
  token?: string;
  actorId?: string;
  /** Le signal d'abandon de l'appel (Stop) : voir `VendorTransport.callTool` (#317). */
  signal?: AbortSignal;
};
type Environment = Record<string, string | undefined>;

/** La liste est ce fichier : nul besoin d'un accès pour la connaître. */
export const listNeedsCredential = false;

/** Ce fichier est la liste : chaque démarrage remet la copie enregistrée à jour. */
export const listIsThisCode = true;

export async function listTools(_connection?: Connection): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

/**
 * Un arrêt de l'appel. `refus` : ce déploiement refuse (le magasin met `Refused.` devant, et la carte
 * n'est jamais montrée) ; sinon la messagerie a échoué, et le modèle le lit comme une erreur.
 */
class Arret extends Error {
  constructor(
    message: string,
    readonly refus: boolean,
  ) {
    super(message);
    this.name = "MessagerieArret";
  }
}

const refuser = (message: string): never => {
  throw new Arret(message, true);
};
const echouer = (message: string): never => {
  throw new Arret(message, false);
};

const RIEN = "Rien n'a été lu ni envoyé.";

function configurationOuRefus(
  environment: Environment,
): ConfigurationMessagerie {
  const configuration = messagerieFor(environment);
  if (configuration) return configuration;
  return refuser(
    messagerieFermeePourLeModele(
      messagerieSetupCause(environment) ?? "sa configuration manque.",
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Les arguments, vérifiés avant tout appel. Aucun ne change d'adresse, d'expéditeur ni de personne.
// ---------------------------------------------------------------------------------------------

// biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on refuse.
const CONTROLE = /[\u0000-\u001f\u007f]/;

function dossierDe(args: Record<string, unknown>, nom = "folder"): string {
  const valeur = args[nom];
  if (valeur === undefined || valeur === null || valeur === "") {
    if (nom === "folder") return "INBOX";
    return refuser(`${nom} est requis : un dossier donné par list_folders.`);
  }
  // Un nom que le nettoyage changerait n'est pas un nom que `list_folders` donne (#310) : refusé,
  // il ne revient ni au modèle, dans un résultat ou une erreur, ni au registre. La règle est celle
  // de la mention que `list_folders` met sur un dossier qui ne s'ouvre pas (#335).
  if (typeof valeur !== "string" || !dossierOuvrable(valeur))
    return refuser(
      `${nom} doit être le nom d'un dossier, tel que list_folders le donne.`,
    );
  return valeur;
}

function uidDe(args: Record<string, unknown>, nom = "uid"): number {
  const valeur = args[nom];
  const nombre =
    typeof valeur === "string" && /^\d{1,10}$/.test(valeur)
      ? Number(valeur)
      : valeur;
  if (
    typeof nombre !== "number" ||
    !Number.isInteger(nombre) ||
    nombre < 1 ||
    nombre > 4_294_967_295
  )
    return refuser(`${nom} doit être l'uid d'un message, un entier positif.`);
  return nombre;
}

/** Le numéro d'une pièce jointe, tel que `read_mail` le donne : 1 pour la première. */
function rangDe(args: Record<string, unknown>): number {
  const valeur = args.attachment;
  const nombre =
    typeof valeur === "string" && /^\d{1,4}$/.test(valeur)
      ? Number(valeur)
      : valeur;
  if (
    typeof nombre !== "number" ||
    !Number.isInteger(nombre) ||
    nombre < 1 ||
    nombre > MAX_RANG_PIECE
  )
    return refuser(
      `attachment doit être le numéro d'une pièce jointe, tel que read_mail le donne : un entier de 1 à ${MAX_RANG_PIECE}.`,
    );
  return nombre;
}

function entierDe(
  args: Record<string, unknown>,
  nom: string,
  max: number,
  defaut: number,
): number {
  const valeur = args[nom];
  if (valeur === undefined || valeur === null) return defaut;
  if (
    typeof valeur !== "number" ||
    !Number.isInteger(valeur) ||
    valeur < 1 ||
    valeur > max
  )
    return refuser(`${nom} doit être un entier de 1 à ${max}.`);
  return valeur;
}

function texteDe(
  args: Record<string, unknown>,
  nom: string,
  max: number,
  uneLigne: boolean,
): string {
  const valeur = args[nom];
  if (typeof valeur !== "string" || valeur.trim() === "")
    return refuser(`${nom} est requis.`);
  if (valeur.length > max) return refuser(`${nom} dépasse ${max} caractères.`);
  if (uneLigne && CONTROLE.test(valeur))
    return refuser(`${nom} doit tenir sur une ligne.`);
  return valeur;
}

/**
 * Une adresse nue, et son domaine en minuscules et en punycode ; null pour tout le reste : un nom
 * affiché (`"x@org" <y@ailleurs>`), un groupe (`liste: a@b;`), des chevrons, deux adresses, un
 * commentaire. Ce que nodemailer lirait comme destinataire doit être exactement ce qui est vérifié.
 */
export function adresseNue(
  valeur: unknown,
): { adresse: string; domaine: string } | null {
  if (typeof valeur !== "string") return null;
  const ecrite = valeur.trim();
  if (!estAdresseNue(ecrite)) return null;
  const lues = addressparser(ecrite);
  if (lues.length !== 1) return null;
  const [lue] = lues;
  if (!lue || !("address" in lue) || lue.name) return null;
  if (typeof lue.address !== "string") return null;
  if (lue.address.toLowerCase() !== ecrite.toLowerCase()) return null;
  const domaine = normalizeDomain(ecrite.slice(ecrite.lastIndexOf("@") + 1));
  if (!domaine) return null;
  return { adresse: ecrite, domaine };
}

function adressesDe(
  args: Record<string, unknown>,
  nom: "to" | "cc",
  requis: boolean,
): { adresse: string; domaine: string }[] {
  const valeur = args[nom];
  if (valeur === undefined || valeur === null) {
    if (requis) return refuser(`${nom} est requis : au moins une adresse.`);
    return [];
  }
  if (!Array.isArray(valeur))
    return refuser(`${nom} doit être une liste d'adresses.`);
  if (requis && valeur.length === 0)
    return refuser(`${nom} est requis : au moins une adresse.`);
  return valeur.map((element) => {
    const lue = adresseNue(element);
    if (!lue)
      return refuser(
        `${nom} ne doit porter que des adresses nues, comme agent@ministere.example : ni nom affiché, ni chevrons, ni groupe.`,
      );
    return lue;
  });
}

/** Un argument qu'aucun outil d'écriture ne prend est refusé, pour qu'aucun ne se glisse. */
function seulement(
  args: Record<string, unknown>,
  outil: string,
  permises: readonly string[],
): void {
  for (const cle of Object.keys(args)) {
    if (permises.includes(cle)) continue;
    if (/attach|pi[eè]ce|file|fichier/i.test(cle))
      refuser(
        `${outil} ne prend aucune pièce jointe : une pièce jointe ne part jamais de ce déploiement. Rien n'a été envoyé.`,
      );
    refuser(
      `${outil} ne prend pas « ${cle.slice(0, 40)} » : seulement ${permises.filter((nom) => nom !== "replyToMessage").join(", ")}.`,
    );
  }
}

/** Le corps d'un envoi ou d'un brouillon ; un envoi trop long dit quoi faire (#1621). */
function corpsEcrit(
  args: Record<string, unknown>,
  outil: "create_draft" | "send_mail",
): string {
  const valeur = args.body;
  if (
    outil === "send_mail" &&
    typeof valeur === "string" &&
    valeur.length > MAX_CORPS_ENVOI
  )
    return refuser(corpsTropLong(valeur.length));
  return texteDe(
    args,
    "body",
    outil === "send_mail" ? MAX_CORPS_ENVOI : MAX_CORPS_BROUILLON,
    false,
  );
}

type Redaction = {
  to: string[];
  cc: string[];
  subject: string;
  body: string;
};

function redactionDe(
  args: Record<string, unknown>,
  outil: "create_draft" | "send_mail",
): Redaction & { domaines: string[]; destinataires: string[] } {
  // #2169 : `replyToMessage` est écrit par la lecture avant la carte, jamais par le modèle.
  seulement(args, outil, [
    "to",
    "cc",
    "subject",
    "body",
    "replyToFolder",
    "replyToUid",
    "replyToMessage",
  ]);
  reponseDemandee(args);
  const to = adressesDe(args, "to", true);
  const cc = adressesDe(args, "cc", false);
  const tous = [...to, ...cc];
  if (tous.length > MAX_DESTINATAIRES)
    refuser(
      `${MAX_DESTINATAIRES} destinataires au plus, copies comprises : la carte de validation les montre tous.`,
    );
  return {
    to: to.map((lue) => lue.adresse),
    cc: cc.map((lue) => lue.adresse),
    subject: texteDe(args, "subject", MAX_SUJET, true),
    body: corpsEcrit(args, outil),
    domaines: tous.map((lue) => lue.domaine),
    destinataires: tous.map((lue) => lue.adresse),
  };
}

/**
 * Les destinataires hors des domaines de l'organisation, ou une liste vide. Exact : un sous-domaine
 * n'est admis que s'il est écrit dans `MESSAGERIE_DOMAINES`.
 */
export function horsOrganisation(
  destinataires: readonly { adresse: string; domaine: string }[],
  domaines: readonly string[],
): string[] {
  return destinataires
    .filter((lue) => !domaines.includes(lue.domaine))
    .map((lue) => lue.adresse);
}

/**
 * Une rédaction prête, envoi ou brouillon : arguments vérifiés, tous les destinataires dans
 * l'organisation.
 *
 * LE BROUILLON AUSSI. Un brouillon ne part pas de lui-même, mais une messagerie peut envoyer ce
 * qu'on dépose dans un dossier (Courier-IMAP et son `OUTBOX`) : un brouillon vers l'extérieur serait
 * alors un envoi hors de l'organisation, sans carte. `move_mail` refuse ces dossiers et ne déplace
 * pas un brouillon ; cette règle-ci ferme le même chemin par l'autre bout.
 */
function redactionDansLOrganisation(
  args: Record<string, unknown>,
  configuration: ConfigurationMessagerie,
  outil: "create_draft" | "send_mail",
): Redaction & { destinataires: string[] } {
  const redaction = redactionDe(args, outil);
  const dehors = horsOrganisation(
    redaction.destinataires.map((adresse, rang) => ({
      adresse,
      domaine: redaction.domaines[rang] ?? "",
    })),
    configuration.domaines,
  );
  if (dehors.length > 0) {
    const qui = `${dehors.slice(0, 5).join(", ")} ${dehors.length > 1 ? "ne sont pas" : "n'est pas"} dans les domaines de l'organisation (${configuration.domaines.join(", ")})`;
    refuser(
      outil === "send_mail"
        ? `Envoi refusé : ${qui}. Rien n'a été envoyé ni soumis à la personne. Hors de l'organisation, la personne écrit elle-même depuis sa messagerie.`
        : `Brouillon refusé : ${qui}. Rien n'a été écrit. Hors de l'organisation, la personne écrit elle-même depuis sa messagerie.`,
    );
  }
  return redaction;
}

/** Un envoi prêt : arguments vérifiés, tous les destinataires dans l'organisation. */
function envoiDe(
  args: Record<string, unknown>,
  configuration: ConfigurationMessagerie,
): Redaction & { destinataires: string[] } {
  return redactionDansLOrganisation(args, configuration, "send_mail");
}

/**
 * La raison de refuser cet appel avant la carte de validation, ou null. Un envoi qui partirait hors
 * de l'organisation, ou qui porterait une pièce jointe, n'est jamais soumis à la personne : elle ne
 * valide jamais ce qui serait refusé ensuite. Un brouillon mal formé ou adressé hors de
 * l'organisation non plus.
 */
/**
 * Escouade (#367, point 6) : le sujet et le corps d'un brouillon, sans les barres obliques que le
 * modèle a recopiées d'un champ échappé, AVANT la carte de validation (`brouillonSansEchappement`,
 * `markdown-link.ts`). Les arguments rendus remplacent ceux du modèle pour la carte, la règle et
 * l'écriture (`calls.ts`) : la personne valide le brouillon tel qu'il s'écrira, barres retirées.
 * Aucune connexion.
 *
 * Escouade (#412, point 4) : `send_mail` aussi. La règle est la même pour ce que les connecteurs
 * d'Escouade font partir chez un tiers en texte brut (brouillon, envoi, invitation, titre Docs, nom
 * de fichier dans Fichiers ; voir `sansEchappementMarkdown`, qui dit aussi pourquoi les applications
 * connectées en restent hors). L'envoi gardait ses barres obliques (choix de la PR 384), alors
 * qu'une invitation les perd depuis la PR 403 : Bob recevait `Re: \[EXT\] Budget R\&D`. Il part
 * toujours tel que la carte le montre ; la carte montre désormais le texte sans elles.
 */
export async function readBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown> } | null> {
  if (toolName !== "create_draft" && toolName !== "send_mail") return null;
  const ecrit = brouillonSansEchappement(args);
  return ecrit ? { args: ecrit } : null;
}

export async function refusalBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
): Promise<string | null> {
  if (toolName !== "send_mail" && toolName !== "create_draft") return null;
  try {
    const configuration = configurationOuRefus(environment);
    redactionDansLOrganisation(args, configuration, toolName);
    return null;
  } catch (error) {
    if (error instanceof Arret) return error.message;
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// IMAP et SMTP.
// ---------------------------------------------------------------------------------------------

/**
 * Une connexion à la boîte de la personne, le temps de `travail`. `arret`, pour une lecture : l'appel
 * annulé, la connexion est fermée tout de suite, ce qui fait échouer l'échange en cours ; la lecture
 * s'arrête et rend sa place (#317). Jamais pour une écriture.
 */
async function avecBoite<T>(
  serveur: ServeurMessagerie,
  acces: AccesMessagerie,
  travail: (client: ImapFlow) => Promise<T>,
  arret?: AbortSignal,
): Promise<T> {
  const client = new ImapFlow({
    host: serveur.host,
    port: serveur.port,
    secure: serveur.chiffrement === "tls",
    ...(serveur.chiffrement === "starttls" ? { doSTARTTLS: true } : {}),
    auth: { user: acces.identifiant, pass: acces.motDePasse },
    clientInfo: { name: productName() },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: DELAI_CONNEXION_MS,
    greetingTimeout: DELAI_CONNEXION_MS,
    socketTimeout: DELAI_MS,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
  // Un événement `error` sans écouteur ferait tomber le processus : l'appel en cours échoue déjà.
  client.on("error", () => undefined);
  const fermer = () => client.close();
  arret?.addEventListener("abort", fermer, { once: true });
  try {
    arret?.throwIfAborted();
    try {
      await client.connect();
    } catch (error) {
      // #1404. La connexion ou l'authentification n'a pas abouti : `travail` n'a pas commencé, rien
      // n'est lu ni écrit. Un échec plus tard peut, lui, suivre une écriture.
      throw marqueeAvantTravail(error);
    }
    try {
      return await travail(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  } finally {
    arret?.removeEventListener("abort", fermer);
  }
}

export type Dossier = {
  path: string;
  role: string | null;
  /** Les attributs que le serveur donne au dossier (`\Trash`, `\Noselect`…), tels quels. */
  attributs?: readonly string[];
  /** Le séparateur de la hiérarchie, `/` ou `.` le plus souvent. */
  separateur?: string;
};

async function dossiers(client: ImapFlow): Promise<Dossier[]> {
  const liste = await client.list();
  return liste.map((boite) => ({
    path: boite.path,
    role: boite.specialUse ? boite.specialUse.replace(/^\\/, "") : null,
    attributs: [...(boite.flags ?? [])].map(String),
    separateur: boite.delimiter || "/",
  }));
}

/** Les rôles qu'un serveur déclare par un attribut (SPECIAL-USE, RFC 6154 ; XLIST). */
const ROLES_DECLARES = [
  "All",
  "Archive",
  "Drafts",
  "Flagged",
  "Junk",
  "Sent",
  "Trash",
] as const;

/**
 * Le rôle que `list_folders` montre (#335) : celui que le serveur déclare par un attribut, la règle
 * de {@link dossierBrouillons}, ou Inbox pour INBOX, que le protocole nomme ainsi (RFC 3501, 5.1).
 * Jamais celui qu'imapflow devine par le nom quand le serveur ne déclare rien : un dossier `drafts`
 * paraissait celui des brouillons, alors que `create_draft` n'y écrit pas. Le rôle deviné reste dans
 * `role`, pour les refus de `move_mail` ({@link destinationRefusee}, {@link estDossierBrouillons}),
 * où refuser un dossier de plus est le côté sûr.
 */
function roleDeclare(dossier: Dossier): string | null {
  if (dossier.path.toUpperCase() === "INBOX") return "Inbox";
  return (
    ROLES_DECLARES.find((role) => porteAttribut(dossier, `\\${role}`)) ?? null
  );
}

/** Un nom de dossier comparable : sans accent, sans casse, sans espace, apostrophe ni tiret. */
function nomComparable(segment: string): string {
  return segment
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s'’‘`´_\-.]/g, "");
}

/** Chaque niveau du chemin, par le séparateur du serveur et par `/` et `.`, au cas où. */
function segmentsDe(dossier: Dossier): string[] {
  const parSeparateur = dossier.separateur
    ? dossier.path.split(dossier.separateur)
    : [dossier.path];
  return parSeparateur.flatMap((segment) => segment.split(/[./]/));
}

/**
 * Les noms d'une boîte d'envoi. Courier-IMAP envoie tout message déposé dans le dossier nommé par
 * son option `OUTBOX` (souvent `INBOX.Outbox`) ; d'autres messageries ou passerelles font de même.
 * Y déposer un message serait l'envoyer sans la carte et sans la règle des domaines.
 */
const BOITES_D_ENVOI = new Set([
  "outbox",
  "boitedenvoi",
  "boitedenvois",
  "boitedesenvois",
  "aenvoyer",
  "messagesaenvoyer",
  "messagesenattente",
  "unsentmessages",
  "courriersortant",
]);

/** Les noms de la corbeille : y déplacer un message revient à le supprimer. */
const CORBEILLES = new Set([
  "trash",
  "corbeille",
  "deleteditems",
  "deletedmessages",
  "elementssupprimes",
  "messagessupprimes",
]);

function porteAttribut(dossier: Dossier, attribut: string): boolean {
  return (dossier.attributs ?? []).some(
    (lu) => lu.toLowerCase() === attribut.toLowerCase(),
  );
}

/**
 * Pourquoi `move_mail` ne dépose rien dans ce dossier, ou null s'il le peut : ni une boîte d'envoi
 * (par son nom, à n'importe quel niveau, ou un attribut `\Outbox`), ni la corbeille (`\Trash` ou son
 * nom). Le nom est comparé sans casse ni accent.
 */
export function destinationRefusee(dossier: Dossier): string | null {
  const noms = segmentsDe(dossier).map(nomComparable);
  if (
    porteAttribut(dossier, "\\Outbox") ||
    noms.some((nom) => BOITES_D_ENVOI.has(nom))
  )
    return `« ${dossier.path} » est une boîte d'envoi : une messagerie peut envoyer ce qu'on y dépose, sans la validation de la personne. Rien n'a été déplacé.`;
  if (
    dossier.role === "Trash" ||
    porteAttribut(dossier, "\\Trash") ||
    noms.some((nom) => CORBEILLES.has(nom))
  )
    return `« ${dossier.path} » est la corbeille : y déplacer un message revient à le supprimer, et le collègue IA ne supprime rien. Rien n'a été déplacé.`;
  return null;
}

/**
 * Un dossier qui pourrait être celui des brouillons, par son rôle, son attribut ou son nom rapproché
 * (sans casse, sans accent, sans espace) : la règle LARGE, celle de `move_mail`, qui refuse d'en
 * déplacer un message. Y refuser un dossier de plus est le côté sûr. Le dossier où `create_draft`
 * ÉCRIT se choisit, lui, par la règle stricte de {@link dossierBrouillons}.
 */
function estDossierBrouillons(dossier: Dossier): boolean {
  if (dossier.role === "Drafts" || porteAttribut(dossier, "\\Drafts"))
    return true;
  const dernier = segmentsDe(dossier).at(-1) ?? "";
  return /^(drafts|brouillons)$/.test(nomComparable(dernier));
}

async function ouvrir(
  client: ImapFlow,
  dossier: string,
  lectureSeule: boolean,
): Promise<void> {
  try {
    await client.mailboxOpen(dossier, { readOnly: lectureSeule });
  } catch (error) {
    if (estAuthentification(error)) throw error;
    echouer(
      `Le dossier « ${dossier} » ne s'ouvre pas dans cette boîte : list_folders donne les dossiers. ${RIEN}`,
    );
  }
}

function capped(liste: readonly string[]): string[] {
  return liste.slice(0, MAX_IDENTIFIANTS);
}

/*
 * CE QUE L'EXPÉDITEUR A ÉCRIT ET QUE LE MODÈLE LIT (#298) : le sujet, le corps, les noms et les
 * adresses de l'expéditeur et des destinataires passent par `cleanText`, la règle des PDF et des
 * pièces jointes (#111), avant l'enveloppe des contenus extérieurs (`vendorAnswer`), qui ne les
 * retire pas. Les demi-paires UTF-16 isolées deviennent U+FFFD, PUIS les caractères de format
 * invisibles partent, dont les étiquettes (U+E0000 à U+E007F) qui écrivent une consigne qu'aucun
 * écran ne montre. Dans cet ordre : un nom ou un sujet encodé en UTF-16 (RFC 2047) peut porter
 * U+DB40, U+FEFF, U+DC41, qu'un retrait fait d'abord recollerait en une étiquette.
 *
 * imapflow (l'enveloppe IMAP de `search_mail`) et mailparser (`read_mail`, `summarize_mail`)
 * décodent l'un et l'autre ces caractères tels quels : les deux chemins sont nettoyés, chacun à sa
 * source. Le vide qui reste se dit comme une absence (« (no subject) », l'adresse sans nom).
 *
 * UNE LIGNE PAR CHAMP (#310). `cleanText` garde les fins de ligne, dont le corps a besoin. Mais un
 * sujet, un nom, une adresse ou un Message-ID encodés (RFC 2047) peuvent porter `Budget\r\nFrom:
 * chef@…`, que les deux décodeurs rendent tels quels : une fausse ligne d'en-tête dans ce que le
 * modèle lit. Dans ces champs et dans les noms de dossiers, chaque fin de ligne devient une espace
 * (`surUneLigne`, à côté de `cleanText` depuis #335 : la même règle pour Microsoft 365, Fichiers,
 * les pièces jointes aux conversations et SearXNG). Le nom d'une pièce jointe y ajoute sa règle
 * ({@link nomDePiece}).
 *
 * LE MARKDOWN DE CES CHAMPS (#346). Le résultat d'un outil s'affiche par un rendu Markdown. Le
 * sujet, le Message-ID et le nom d'une pièce jointe ont leur Markdown échappé (`markdownText`) : ils
 * n'écrivent ni lien, ni image, ni balise, ni entité. Un nom est cité entre guillemets
 * (`citationMarkdown`, qui garde la citation de #335). Le corps reste du texte cité, non échappé.
 * L'échappement se fait au moment d'écrire la ligne, jamais avant : le registre garde le texte
 * nettoyé, sans barre oblique. Les noms de dossiers ne sont pas échappés : le modèle les redonne en
 * argument, tels qu'il les a lus, et `dossierDe` les compare au nom exact.
 *
 * L'ADRESSE (#358) n'arrive au modèle que valide et inchangée par le nettoyage (`adresseLue`), entre
 * `<…>` ; sinon {@link ADRESSE_ILLISIBLE}. imapflow recolle l'adresse de l'enveloppe à partir de ce
 * que le serveur IMAP donne (`mailbox@host`), sans rien vérifier, et mailparser rend une partie
 * locale entre guillemets telle quelle, chevrons et phrase compris : mesuré sur la messagerie de
 * test (voir le guide du RSSI). La règle tient donc quel que soit le serveur.
 */

/**
 * Une adresse écrite par l'expéditeur, telle que le modèle la lit (#358) : `<adresse>` si elle est
 * valide, {@link ADRESSE_ILLISIBLE} sinon, rien si elle est absente.
 */
function adresseMontree(brute: string | undefined): string {
  if (!brute?.trim()) return "";
  const adresse = adresseLue(brute);
  return adresse ? `<${adresse}>` : ADRESSE_ILLISIBLE;
}

/**
 * Le nom d'un dossier, tel que le modèle le lit et que le registre l'écrit (#310). Il peut venir
 * d'un tiers : un dossier partagé, une règle posée par un autre. La règle des champs d'une ligne
 * (`surUneLigne`), puis la borne de {@link MAX_DOSSIER}, coupée entre deux caractères (#335) : comme
 * le Message-ID, un nom ne remplit plus le résultat. Le collègue IA n'ouvre pas un dossier dont le nom
 * change ici : {@link dossierOuvrable}.
 */
function nomDeDossier(chemin: string): string {
  return cutAtCodeUnits(surUneLigne(chemin), MAX_DOSSIER);
}

/**
 * Un dossier que le collègue IA peut ouvrir (#310, #335) : son nom tient en {@link MAX_DOSSIER}
 * caractères, ne porte aucun caractère de contrôle (la tabulation et DEL compris) et se montre tel
 * quel. Une seule règle pour les deux bouts : {@link dossierDe} refuse l'argument qui ne la suit pas,
 * et {@link mentionDuNom} le dit sur la ligne de chaque dossier qui ne la suit pas. Avant #335, un
 * nom à tabulation ou trop long ne s'ouvrait pas, sans mention.
 */
function dossierOuvrable(chemin: string): boolean {
  return (
    chemin.length <= MAX_DOSSIER &&
    !CONTROLE.test(chemin) &&
    nomDeDossier(chemin) === chemin
  );
}

/** La phrase d'un dossier qui ne s'ouvre pas, écrite dans `shared/` (#1542) : le fil la relit. */
export { NOM_NETTOYE };

/** La mention {@link NOM_NETTOYE}, entre crochets, pour un dossier qui ne s'ouvre pas ; rien sinon. */
function mentionDuNom(chemin: string): string {
  return dossierOuvrable(chemin) ? "" : ` [${NOM_NETTOYE}]`;
}

/** Le plus long Message-ID gardé, en octets : la limite d'une ligne d'en-tête (RFC 5322, 2.1.1). */
const MAX_OCTETS_MESSAGE_ID = 998;

/** Le début d'un texte bien formé qui tient en `max` octets d'UTF-8, coupé entre deux points de code. */
function borneEnOctets(texte: string, max: number): string {
  if (Buffer.byteLength(texte, "utf8") <= max) return texte;
  let octets = 0;
  let fin = 0;
  for (const point of texte) {
    octets += Buffer.byteLength(point, "utf8");
    if (octets > max) break;
    fin += point.length;
  }
  return texte.slice(0, fin);
}

/**
 * Le Message-ID, tel que le modèle le lit et que le registre l'écrit (#310). L'expéditeur l'écrit
 * comme il veut, et mailparser en décode les mots encodés (RFC 2047) : il peut porter une consigne
 * en étiquettes, des fins de ligne, un long texte. Nettoyé comme un champ d'une ligne et borné à
 * {@link MAX_OCTETS_MESSAGE_ID} octets, mais pas refusé : mal formé, il reste un identifiant utile.
 * Absent, ou vidé par le nettoyage : null.
 */
function messageIdDe(brut: string | undefined): string | null {
  const propre = borneEnOctets(
    surUneLigne(brut ?? "").trim(),
    MAX_OCTETS_MESSAGE_ID,
  ).trim();
  return propre || null;
}

/**
 * Des adresses lues par mailparser, écrites comme il les écrit (`"Nom" <adresse>`, un groupe
 * `"Nom": …;`), mais depuis leurs valeurs nettoyées : un nom que le nettoyage vide laisse l'adresse
 * seule, et non `"" <adresse>` (#310). L'adresse, seule ou après un nom, entre `<…>` si elle est
 * valide, dite illisible sinon ({@link adresseMontree}, #358).
 */
function adressesEnTexte(liste: readonly EmailAddress[]): string {
  return liste
    .map((entree) => {
      const nom = surUneLigne(entree.name ?? "").trim();
      const cite = nom ? citationMarkdown(nom) : "";
      if (entree.group)
        return `${cite ? `${cite}: ` : ""}${adressesEnTexte(entree.group)};`;
      const adresse = adresseMontree(entree.address);
      if (!adresse) return cite;
      return cite ? `${cite} ${adresse}` : adresse;
    })
    .filter((texte) => texte !== "")
    .join(", ");
}

function adressesLues(
  valeur: AddressObject | AddressObject[] | undefined,
): string {
  if (!valeur) return "";
  return (Array.isArray(valeur) ? valeur : [valeur])
    .map((objet) => adressesEnTexte(objet.value))
    .join(", ");
}

const CHAMPS_IMAP = { sender: "from", to: "to", cc: "cc" } as const;

function jourDe(valeur: unknown, nom: string): string {
  if (
    typeof valeur !== "string" ||
    !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(valeur) ||
    !Number.isFinite(Date.parse(valeur)) ||
    new Date(valeur).toISOString().slice(0, 10) !== valeur
  )
    return refuser(`${nom} doit être une date valide au format AAAA-MM-JJ.`);
  return valeur;
}

function criteresDe(args: Record<string, unknown>): SearchObject {
  // Un filtre inconnu ou illisible ne doit jamais élargir la recherche.
  const permis = [
    "query",
    "folder",
    "limit",
    ...Object.keys(CHAMPS_IMAP),
    "since",
    "before",
    "unread",
  ];
  if (Object.keys(args).some((cle) => !permis.includes(cle)))
    return refuser(`search_mail accepte seulement ${permis.join(", ")}.`);
  const criteres: SearchObject = {};
  if (args.query !== undefined) {
    const query = texteDe(args, "query", MAX_REQUETE, true);
    criteres.or = [{ subject: query }, { from: query }, { body: query }];
  }
  for (const [champ, cle] of Object.entries(CHAMPS_IMAP)) {
    const valeur = args[champ];
    if (valeur === undefined) continue;
    const adresse =
      typeof valeur === "string" && estAdresseNue(valeur)
        ? adresseComparable(valeur)
        : null;
    if (!adresse)
      return refuser(
        `${champ} attend une adresse nue, comme agent@ministere.example.`,
      );
    criteres[cle] = adresse;
  }
  if (args.since !== undefined)
    criteres.sentSince = jourDe(args.since, "since");
  if (args.before !== undefined)
    criteres.sentBefore = jourDe(args.before, "before");
  if (
    criteres.sentSince &&
    criteres.sentBefore &&
    criteres.sentSince >= criteres.sentBefore
  )
    return refuser("before doit être après since (jour exclu).");
  /*
   * Escouade (#1610) : les non lus, que demandent la proposition « Trier mes courriels de la
   * semaine » et la méthode `trier-messagerie` du paquet par défaut. `false` ne filtre rien et ne
   * compte pas comme un critère. Tout autre chose qu'un booléen est refusé : lu comme absent, il
   * élargirait la recherche aux courriels lus.
   */
  if (args.unread !== undefined) {
    if (typeof args.unread !== "boolean")
      return refuser("unread doit valoir true ou false.");
    if (args.unread) criteres.seen = false;
  }
  if (!Object.keys(criteres).length)
    return refuser(
      "search_mail attend au moins un critère parmi query, sender, to, cc, since, before et unread.",
    );
  return criteres;
}

/** Le domaine ignore la casse. On ne rabat ni la partie locale ni les alias. */
function adresseComparable(brute: string | undefined): string | null {
  if (!brute || brute !== brute.trim()) return null;
  const adresse = adresseLue(brute);
  if (!adresse) return null;
  const debut = adresse.indexOf("@") + 1;
  return adresse.slice(0, debut) + adresse.slice(debut).toLowerCase();
}

/**
 * SEARCH compare le texte avant que l'on puisse vérifier l'enveloppe. Un domaine peut y être
 * écrit en punycode ou en UTF-8. Les trois champs peuvent même mêler les deux écritures.
 * Une seule recherche, au plus huit combinaisons, avec les mêmes critères de texte et de date.
 */
function criteresImap(criteres: SearchObject): SearchObject {
  let variantes = [criteres];
  for (const cle of Object.values(CHAMPS_IMAP)) {
    const adresse = criteres[cle];
    if (!adresse) continue;
    const debut = adresse.indexOf("@") + 1;
    const domaine = adresse.slice(debut);
    if (!domaine.includes("xn--")) continue;
    const unicode = domainToUnicode(domaine);
    if (!unicode || unicode === domaine) continue;
    const autre = adresse.slice(0, debut) + unicode;
    variantes = variantes.flatMap((variante) => [
      variante,
      { ...variante, [cle]: autre },
    ]);
  }
  return variantes.length === 1 ? criteres : { or: variantes };
}

/**
 * IMAP cherche une sous-chaîne, y compris dans le nom affiché. Seule compte ici l'adresse
 * complète du champ demandé. On écarte les expéditeurs multiples quand on filtre par expéditeur.
 */
function participantsConformes(
  enveloppe: MessageEnvelopeObject,
  criteres: SearchObject,
): boolean {
  if (criteres.from && enveloppe.from?.length !== 1) return false;
  return Object.values(CHAMPS_IMAP).every((cle) => {
    const demandee = criteres[cle];
    return (
      !demandee ||
      enveloppe[cle]?.some(
        ({ address }) => adresseComparable(address) === demandee,
      )
    );
  });
}

function ligneEnveloppe(uid: number, enveloppe: MessageEnvelopeObject): string {
  const de = enveloppe.from?.[0];
  const nom = surUneLigne(de?.name ?? "").trim();
  // L'adresse de l'enveloppe, qu'imapflow recolle sans la vérifier (#358) : `<adresse>` ou illisible.
  const adresse = adresseMontree(de?.address);
  // Le nom entre guillemets, comme `read_mail` l'écrit (#335) : sans eux, un nom qui imite une
  // adresse se lisait comme l'expéditeur.
  const qui = adresse
    ? nom
      ? `${citationMarkdown(nom)} ${adresse}`
      : adresse
    : "(unknown sender)";
  const date = enveloppe.date ? new Date(enveloppe.date) : null;
  const quand =
    date && !Number.isNaN(date.getTime()) ? date.toISOString() : "(no date)";
  const sujet = surUneLigne(enveloppe.subject ?? "").trim();
  return `- uid ${uid} — ${quand} — from ${qui} — ${sujet ? markdownText(sujet) : "(no subject)"}`;
}

async function enveloppes(
  client: ImapFlow,
  uids: readonly number[],
  criteres: SearchObject,
) {
  const lues = new Map<number, string>();
  const manquantes = new Set(uids);
  if (uids.length) {
    for await (const message of client.fetch(
      uids.join(","),
      { uid: true, envelope: true },
      { uid: true },
    )) {
      if (!message.envelope || !manquantes.delete(message.uid)) continue;
      if (participantsConformes(message.envelope, criteres))
        lues.set(message.uid, ligneEnveloppe(message.uid, message.envelope));
    }
  }
  const lignes = uids.flatMap((uid) => {
    const ligne = lues.get(uid);
    return ligne ? [{ uid, ligne }] : [];
  });
  return { lignes, incomplet: manquantes.size > 0 };
}

async function listFolders(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
): Promise<McpCallResult> {
  const liste = await avecBoite(configuration.imap, acces, dossiers);
  const lignes = liste.map((dossier) => {
    const role = roleDeclare(dossier);
    return `- ${nomDeDossier(dossier.path)}${role ? ` (${role})` : ""}${mentionDuNom(dossier.path)}`;
  });
  return asResult(`Folders of the person's mailbox:\n${lignes.join("\n")}`);
}

async function searchMail(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const criteres = criteresDe(args);
  const dossier = dossierDe(args);
  const limite = entierDe(args, "limit", MAX_RECHERCHE, RECHERCHE_DEFAUT);
  const { lignes, partiel } = await avecBoite(
    configuration.imap,
    acces,
    async (client) => {
      await ouvrir(client, dossier, true);
      const trouves = await client.search(criteresImap(criteres), {
        uid: true,
        strict: true,
      });
      if (!trouves)
        return echouer("Le serveur de messagerie a refusé la recherche.");
      // Vérifier les adresses avant d'appliquer la limite demandée, sans lire plus de
      // MAX_RECHERCHE enveloppes même si le serveur renvoie des milliers de candidats.
      const maximum =
        criteres.from || criteres.to || criteres.cc ? MAX_RECHERCHE : limite;
      const candidats = trouves.sort((a, b) => b - a).slice(0, maximum);
      const { lignes, incomplet } = await enveloppes(
        client,
        candidats,
        criteres,
      );
      return {
        lignes: lignes.slice(0, limite),
        partiel:
          incomplet || trouves.length > maximum || lignes.length > limite,
      };
    },
  );
  const identifiers = {
    folder: dossier,
    uids: capped(lignes.map(({ uid }) => String(uid))),
  };
  const entete = partiel
    ? `Partial search in ${dossier}. Some messages were not checked or shown. Narrow the date range or other filters.`
    : lignes.length
      ? `Messages in ${dossier} matching the search, newest first:`
      : `No message in ${dossier} matches the search.`;
  const resultat = asResult(
    [entete, ...lignes.map(({ ligne }) => ligne)].join("\n"),
  );
  return { ...resultat, truncated: partiel || resultat.truncated, identifiers };
}

/**
 * Une pièce jointe d'un message lu, telle que la liste la nomme : son nom et son type nettoyés, sa
 * taille. Sans son contenu (#317).
 */
type PieceListee = {
  nom: string;
  type: string;
  /** Le jeu de caractères que la pièce annonce (`charset`), s'il y en a un. */
  charset: string | null;
  /** La taille du contenu décodé, comptée à son passage. */
  octets: number;
};

/**
 * Une pièce jointe gardée entière. Seul `read_attachment` en garde une : celle qu'il lit, aucune
 * autre (#350).
 */
type Piece = PieceListee & { contenu: Buffer };

type Lu = {
  entetes: string[];
  texte: string;
  messageId: string | null;
  /** Le Message-ID auquel le message répond (`In-Reply-To`), nettoyé et borné ; `null` sans lui (#1714). */
  inReplyTo: string | null;
  /** Vrai quand le message n'a de corps qu'en HTML, et que ce HTML ne s'est pas converti (#1588). */
  htmlIlisible: boolean;
  /** Vrai quand un texte que le HTML cache à la personne a été retiré avant la conversion (#1597). */
  cacheRetire: boolean;
  /** Dans l'ordre du message : le numéro que `read_mail` donne est le rang ici, plus un. */
  pieces: PieceListee[];
  /** La pièce demandée, avec son contenu ; `null` si aucune ne l'est, ou si ce numéro manque. */
  gardee: Piece | null;
};

/**
 * Le nom d'une pièce jointe, tel qu'il peut être montré au modèle et écrit au registre. C'est
 * l'expéditeur qui l'a choisi. La règle des champs d'une ligne ({@link surUneLigne}, donc
 * `cleanText` : les demi-paires deviennent U+FFFD avant le retrait des caractères de format, qui ne
 * peut pas les recoller en une étiquette), et une de plus, pour un nom de fichier (#310) : le
 * caractère de contrôle qu'elle laisse (la tabulation ; DEL et C1 deviennent U+FFFD depuis #335,
 * comme dans un sujet) et toute suite d'espaces deviennent une espace, et le nom est borné. Une
 * seule règle, celle de `cleanText`, pour que les deux ne divergent pas.
 */
export function nomDePiece(nom: string | undefined): string {
  const propre = surUneLigne(nom ?? "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .slice(0, MAX_NOM_PIECE)
    .toWellFormed()
    .trim();
  return propre || "(no name)";
}

/** Le type annoncé d'une pièce jointe, réduit à ce qu'un type MIME peut porter. */
function typeDePiece(type: string): string {
  const propre = type
    .toLowerCase()
    .replace(/[^a-z0-9.+/-]/g, "")
    .slice(0, 100);
  return propre || "application/octet-stream";
}

function charsetDe(piece: Pick<AttachmentCommon, "headers">): string | null {
  const entete = piece.headers.get("content-type");
  if (!entete || typeof entete !== "object" || !("params" in entete))
    return null;
  const charset = (entete.params as Record<string, unknown> | undefined)
    ?.charset;
  return typeof charset === "string" && charset.trim() !== ""
    ? charset.trim().slice(0, 40)
    : null;
}

/**
 * La valeur du premier en-tête `nom` d'un message, lue comme mailparser la lit avant d'en tirer
 * sa date (`processHeaders`, 3.15.2) : la ligne brute dépliée et coupée aux deux-points par la règle
 * de libmime (`decodeHeader`, 5.6.5), puis ses octets décodés en UTF-8. La ligne que mailsplit
 * donne est une chaîne binaire, un caractère par octet : sans ce décodage, une espace insécable
 * (U+00A0, U+202F) écrite en UTF-8 devenait deux caractères, et une date juste se perdait (revue de
 * la PR 1716). `null` s'il n'y a pas d'en-tête `nom`. mailparser garde, lui aussi, le premier `Date`
 * quand il y en a plusieurs.
 */
function valeurBrute(lignes: HeaderLines, nom: string): string | null {
  const ligne = lignes.find((entree) => entree.key === nom)?.line;
  if (ligne === undefined) return null;
  const depliee = ligne.replace(/(?:\r?\n|\r)[ \t]*/g, " ").trim();
  const valeur = (depliee.match(/^\s*([^:]+):(.*)$/)?.[2] ?? "").trim();
  return Buffer.from(valeur, "binary").toString();
}

/**
 * La date d'un message, telle que le modèle la lit (#1713) : ISO, en UTC, ou « (no date) », comme
 * `search_mail` l'écrit pour l'enveloppe IMAP.
 *
 * mailparser (3.15.2, `case 'date'`) remplace un en-tête `Date` qu'il ne sait pas lire par l'heure
 * de l'analyse (`new Date()`) : `Date: lundi 14 décembre 2026 10:00` se lisait daté de l'instant
 * de la lecture, que le modèle disait « reçu aujourd'hui ». La date qu'il rend n'est donc gardée que
 * si la valeur brute de l'en-tête donne la même : sinon c'est l'heure de l'analyse, et le message n'a
 * pas de date lisible.
 */
function dateLue(date: unknown, brute: string | null): string {
  if (!(date instanceof Date) || brute === null) return "(no date)";
  const relue = new Date(brute).getTime();
  return Number.isNaN(relue) || relue !== date.getTime()
    ? "(no date)"
    : date.toISOString();
}

/** Un texte caché retiré d'une partie HTML (#1597), selon que la partie est sous une alternative. */
type CacheRetire = { horsAlternative: boolean; dansAlternative: boolean };

/**
 * Ce que l'analyse d'un message rend : ses en-têtes, son texte, ses pièces jointes dans l'ordre, et
 * la pièce demandée avec son contenu.
 */
type Analyse = {
  entetes: Headers;
  /** La valeur brute du premier en-tête `Date`, dépliée, telle que l'expéditeur l'a écrite (#1713). */
  dateBrute: string | null;
  texte: string | undefined;
  /** Le corps HTML du message, tel que mailparser le rend, s'il en a un (#1588). */
  html: string | undefined;
  /** Vrai quand mailparser a tenté de convertir un HTML en texte et n'a pas pu (#1588). */
  htmlIlisible: boolean;
  /** Le texte caché retiré du HTML avant la conversion (#1597). */
  cache: CacheRetire;
  pieces: PieceListee[];
  gardee: Piece | null;
};

/**
 * Un message analysé par mailparser, en flux (#317).
 *
 * `simpleParser` rassemblait en mémoire le contenu décodé de chaque pièce jointe, même pour
 * `read_mail` et `summarize_mail`, qui n'en gardent que la liste : jusqu'à 10 Mo de plus par message
 * lu, la source étant déjà là. Ici, le contenu de chaque pièce passe en flux : il est compté à
 * son passage (la taille que la liste annonce reste celle du fichier, comme avant), et seule la
 * pièce `garder` (son rang, à partir de zéro) est rassemblée, pour `read_attachment`. Les autres
 * pièces du même message ne sont jamais gardées, pas même le temps de l'analyse (#350). Les trois
 * outils passent par cette seule analyse, avec les mêmes options : la liste de `read_mail` et le
 * numéro que `read_attachment` reçoit ne peuvent pas diverger.
 *
 * POURQUOI PAS LA TAILLE QUE DÉCLARE LE SERVEUR IMAP (#350). `BODYSTRUCTURE` donne la taille de
 * chaque partie, sans la lire. Elle ne remplace pas ce comptage :
 * - c'est la taille de la partie encodée pour le transport (RFC 3501, § 7.4.2, « body size »), pas
 *   celle du fichier : en base64, un tiers de plus et les fins de ligne. Mesuré sur le message de
 *   test à huit pièces : 1 382 octets déclarés pour un PDF de 1 011 ;
 * - ses parties ne sont pas les pièces de la liste : elle compte aussi le texte du message, et
 *   c'est mailparser qui décide de ce qui est une pièce jointe. Lire les tailles d'un côté et les
 *   numéros de l'autre ferait diverger ce que cette analyse unique garantit ;
 * - et rien ne serait épargné : le texte du message ne s'obtient qu'en analysant sa source, et
 *   mailparser décode le contenu de chaque partie qui passe, qu'on le lise ou non (il la vide après
 *   `release`). Le comptage ne coûte que l'addition des longueurs, et ne garde rien en mémoire.
 *
 * POURQUOI `read_attachment` NE DEMANDE PAS À IMAP LA SEULE PIÈCE LUE (`BODY[n]`, #389). Le gain de
 * mémoire est réel, mesuré : pic de mémoire résidente (`maxRSS`), médiane de cinq processus neufs,
 * la messagerie de test dans un autre processus, messages de 9,6 à 9,9 Mo.
 * - Avant #404, la source entière puis cette analyse : 74 Mo pour lire une pièce de 7 Mo, 67 Mo
 *   pour l'une de trois pièces de 2,4 Mo, 64 Mo pour l'une de huit pièces de 0,9 Mo. Recevoir la
 *   source en prend 18 ; c'est l'analyse qui pèse, 46 à 49 Mo.
 * - La seule partie, reçue par `download` d'imapflow (morceaux de 64 Ko décodés en flux) : 48, 21
 *   et 7 Mo. De 27 à 56 Mo de moins par lecture.
 * Il est écarté, pour deux raisons :
 * - LA PARTIE LUE DOIT ÊTRE LA PIÈCE QUE `read_mail` A NUMÉROTÉE, et `BODYSTRUCTURE` ne le dit pas.
 *   Essayé sur la messagerie de test, sept formes de message : deux divergent. Un message joint
 *   en pièce jointe (`message/rfc822`, disposition `attachment`) est une seule pièce pour
 *   mailparser, plusieurs feuilles pour `BODYSTRUCTURE` (son texte, ses propres pièces). Un texte
 *   qui porte un nom sans disposition n'est pas une pièce pour mailparser, et en serait une pour qui
 *   lit les noms. Il faudrait refaire les choix de mailparser sur ce que déclare le serveur IMAP de
 *   l'organisation, quel qu'il soit, dont l'analyse MIME n'est pas celle de mailparser, et sur une
 *   forme que l'expéditeur choisit. Un écart ferait lire à `read_attachment` une autre pièce que
 *   celle que `read_mail` a annoncée sous ce numéro, en la nommant : ce que l'analyse unique de
 *   #317 exclut.
 * - LA BORNE DE L'INSTANCE N'EN BOUGE PAS. Les quatre places de la file des lectures
 *   (`messagerie-lectures.ts`) servent aussi `read_mail` et `summarize_mail`, qui analysent le
 *   message entier pour en rendre le texte : quatre lectures de messages de 10 Mo coûtent toujours,
 *   au pire, quatre analyses entières.
 *
 * LE MESSAGE REÇU EN FLUX (#404), lui, est fait : la source arrive par `download` d'imapflow, sans
 * partie (`BODY.PEEK[]<début.taille>`, rien n'est marqué lu), et passe à l'analyse à mesure. Ce sont
 * les mêmes octets que la source entière, et la même analyse : la liste et les numéros ne changent
 * pas, sur les formes où `BODYSTRUCTURE` diverge comme sur les autres (`messagerie-lectures.test.ts`).
 * Mesuré par `scripts/mesure-lecture-imap.ts`, la méthode ci-dessus, par le vrai `callTool`, pour
 * les formes 1 × 7 Mo, 3 × 2,4 Mo et 8 × 0,9 Mo :
 * - la source entière (avant) : `read_mail` 69, 64 et 62 Mo, `read_attachment` 77, 67 et 66 Mo ;
 *   une demande de la source ; 0,2 s par lecture pour un aller-retour de 10 ms avec le serveur,
 *   0,75 s pour 50 ms ;
 * - en flux par morceaux de 64 Ko, la taille d'imapflow : 46, 48 et 49 Mo, et 57, 51 et 48 Mo, soit
 *   13 à 23 Mo de moins ; mais 147 à 151 demandes, 2,1 s pour 10 ms et 8,7 s pour 50 ms ;
 * - par morceaux de 256 Ko : 52, 53 et 48 Mo, et 61, 57 et 52 Mo ; 38 demandes, 0,65 et 2,7 s ;
 * - par morceaux de 1 Mo, LE CHOIX ({@link MORCEAU_IMAP}) : 54, 55 et 56 Mo, et 62, 58 et 56 Mo,
 *   soit 6 à 15 Mo de moins par lecture, 24 à 60 Mo pour les quatre places de la file ; 10
 *   demandes, 0,3 et 1,2 s. D'un passage à l'autre, une médiane bouge de 2 à 3 Mo.
 * Les 64 Ko d'imapflow sont écartés pour le temps : à 50 ms du serveur, les sept lectures qui
 * peuvent attendre dans la voie d'une personne dépasseraient la minute d'attente de la file
 * (7 × 8,7 s), et `summarize_mail` mettrait 87 s à lire dix messages de 10 Mo. Avec 1 Mo, un
 * message de moins de 1 Mo, l'immense majorité, part en une demande, comme avant : il ne coûte aucun
 * aller-retour de plus. Sans latence, le temps ne change pas (55 à 63 ms). La connexion reste
 * ouverte le temps de l'analyse, quelques dizaines de millisecondes pour 10 Mo.
 *
 * Ce que `simpleParser` faisait en plus, et qui ne sert pas ici : recopier en base64 dans le HTML les
 * images qu'il cite (`updateImageLinks`), alors que seul le texte est lu ; et l'empreinte MD5 de
 * chaque pièce (`checksumAlgo: false`), que personne ne lit. Comme lui, une erreur de l'analyse est
 * rendue une seule fois.
 */
function analyser(
  source: Buffer | Readable,
  garder: number | null,
): Promise<Analyse> {
  return new Promise((resolve, reject) => {
    let reglee = false;
    const echoue = (erreur: unknown) => {
      if (reglee) return;
      reglee = true;
      reject(erreur);
    };
    const analyseur = new MailParser({
      skipImageLinks: true,
      skipTextLinks: true,
      skipTextToHtml: true,
      checksumAlgo: false,
    });
    const cache = sansCacheAvantConversion(analyseur);
    let entetes: Headers = new Map();
    let dateBrute: string | null = null;
    let texte: string | undefined;
    let html: string | undefined;
    let htmlIlisible = false;
    const pieces: PieceListee[] = [];
    let gardee: Piece | null = null;
    analyseur.on("error", echoue);
    analyseur.on("headers", (lus: Headers) => {
      entetes = lus;
    });
    analyseur.on("headerLines", (lignes: HeaderLines) => {
      dateBrute = valeurBrute(lignes, "date");
    });
    let enLecture = false;
    // Une pièce à la fois, comme `simpleParser` : l'analyse ne reprend qu'une fois la pièce finie.
    const lire = (): void => {
      enLecture = true;
      const donnee = analyseur.read() as AttachmentStream | MessageText | null;
      if (donnee === null) {
        enLecture = false;
        return;
      }
      if (donnee.type === "text") {
        texte = donnee.text;
        html = typeof donnee.html === "string" ? donnee.html : undefined;
        htmlIlisible = donnee.textConversionError !== undefined;
        lire();
        return;
      }
      // Les pièces passent une à une : son rang est le nombre de celles déjà finies.
      const celleCi = pieces.length === garder;
      let morceaux: Buffer[] = [];
      let octets = 0;
      donnee.content.on("data", (morceau: Buffer) => {
        octets += morceau.length;
        if (celleCi) morceaux.push(morceau);
      });
      donnee.content.once("error", echoue);
      donnee.content.once("end", () => {
        const listee: PieceListee = {
          nom: nomDePiece(donnee.filename),
          type: typeDePiece(donnee.contentType),
          charset: charsetDe(donnee),
          octets,
        };
        pieces.push(listee);
        if (celleCi) {
          gardee = { ...listee, contenu: Buffer.concat(morceaux, octets) };
          // L'analyseur garde chaque pièce passée, et avec elle cet écouteur, jusqu'à sa fin : les
          // morceaux, déjà rassemblés, n'y restent pas une seconde fois.
          morceaux = [];
        }
        donnee.release?.();
        lire();
      });
    };
    analyseur.on("readable", () => {
      if (!enLecture) lire();
    });
    analyseur.on("end", () => {
      if (reglee) return;
      reglee = true;
      resolve({
        entetes,
        dateBrute,
        texte,
        html,
        htmlIlisible,
        cache,
        pieces,
        gardee,
      });
    });
    if (Buffer.isBuffer(source)) {
      analyseur.end(source);
      return;
    }
    // Escouade (#404) : le message reçu en flux. Une erreur d'un côté arrête l'autre : la réception
    // coupée (Stop, qui ferme la connexion, ou un message disparu en route) fait échouer l'analyse,
    // et une analyse en échec arrête la réception. Jamais une analyse qui attend pour toujours une
    // source arrêtée, et qui garderait sa place dans la file des lectures.
    pipeline(source, analyseur, (erreur) => {
      if (erreur) echoue(erreur);
    });
  });
}

/**
 * Le texte que le HTML d'un message cache à la personne, retiré avant que mailparser le convertisse
 * (#1597, {@link retirerLeCache}).
 *
 * mailparser convertit lui-même, à la fin de l'analyse (`getTextContent`, mailparser 3.15.2, version
 * épinglée), chaque partie `text/html` dont il tire le texte : un message d'une seule partie HTML,
 * un HTML voisin d'un texte hors d'une `multipart/alternative`, un message joint. Le HTML de chaque
 * partie est nettoyé juste avant, dans l'arbre des parties, là où il le lit : le choix des parties
 * converties, les gardes (profondeur, erreur rendue au lieu d'être levée) et la conversion restent
 * les siens. Le HTML qu'il rend (`html`) est donc nettoyé aussi, et {@link corpsDe} le reconvertit
 * tel quel.
 *
 * Ce qui est retiré se compte à part sous une `multipart/alternative` : mailparser y lit la partie
 * texte et ne convertit pas le HTML, que seul {@link corpsDe} convertit, quand le texte manque. La
 * note au modèle ne parle ainsi que d'un texte qu'il aurait lu.
 *
 * `getTextContent` et l'arbre des parties sont internes à mailparser : à revoir à chaque montée de
 * sa version. S'ils ne sont plus ce qu'on attend, l'analyse échoue, plutôt que de laisser passer le
 * texte caché sans rien dire (revue de la PR 1604) : `getTextContent` ou l'arbre absents, une partie
 * sans `contentType` ni liste `children`, une partie `text/html` sans `isAttachment` booléen, ou, si
 * elle n'est pas une pièce jointe, sans `textContent` en chaîne. Une pièce jointe HTML n'a pas de
 * `textContent` : mailparser la rend en flux, sans la convertir. `messagerie-html-cache.test.ts` le
 * vérifie, par `callTool` et sur des arbres faits à la main.
 */
export function sansCacheAvantConversion(analyseur: MailParser): CacheRetire {
  const interne = analyseur as unknown as {
    getTextContent?: unknown;
    tree?: unknown;
  };
  const convertir = interne.getTextContent;
  if (typeof convertir !== "function")
    throw new Error("mailparser n'a plus de getTextContent (#1597)");
  const etat: CacheRetire = { horsAlternative: false, dansAlternative: false };
  interne.getTextContent = () => {
    if (typeof interne.tree !== "object" || interne.tree === null)
      throw new Error("mailparser n'a plus d'arbre des parties (#1597)");
    // Chaque partie, avec ce que mailparser en dit : est-elle sous une `multipart/alternative` ?
    const aVoir: [unknown, boolean][] = [[interne.tree, false]];
    for (let suivant = aVoir.pop(); suivant; suivant = aVoir.pop()) {
      const [noeud, sousAlternative] = suivant;
      if (
        typeof noeud !== "object" ||
        noeud === null ||
        !("contentType" in noeud) ||
        !("children" in noeud) ||
        !Array.isArray(noeud.children)
      )
        throw new Error("mailparser rend une partie d'une autre forme (#1597)");
      const partie = noeud as {
        contentType: unknown;
        textContent?: unknown;
        isAttachment?: unknown;
        children: unknown[];
      };
      if (
        partie.contentType === "text/html" &&
        typeof partie.isAttachment !== "boolean"
      )
        throw new Error(
          "mailparser rend une partie HTML sans isAttachment (#1597)",
        );
      // Une pièce jointe HTML passe en flux, sans `textContent` : mailparser ne la convertit pas.
      if (partie.contentType === "text/html" && !partie.isAttachment) {
        if (typeof partie.textContent !== "string")
          throw new Error(
            "mailparser rend une partie HTML sans textContent (#1597)",
          );
        const net = retirerLeCache(partie.textContent);
        partie.textContent = net.html;
        if (net.retire && sousAlternative) etat.dansAlternative = true;
        else if (net.retire) etat.horsAlternative = true;
      }
      const alternative =
        sousAlternative || partie.contentType === "multipart/alternative";
      for (const enfant of partie.children) aVoir.push([enfant, alternative]);
    }
    return convertir.call(analyseur);
  };
  return etat;
}

/**
 * Le texte du corps d'un message (#1588). mailparser ne tire le texte d'un HTML que si le HTML est
 * tout le message, ou s'il voisine avec un texte (`getTextContent`, mailparser 3.15.2). Un message en
 * plusieurs parties dont le corps n'existe qu'en HTML ne rend aucun texte, seulement son HTML : un
 * corps HTML à côté d'une pièce jointe (`multipart/mixed`), d'une image en ligne, comme le logo
 * d'une signature (`multipart/related`), ou une `multipart/alternative` sans partie texte. Le modèle
 * lisait « (no text) », et `summarize_mail` présentait le courriel comme vide.
 *
 * Ce HTML repasse alors par {@link analyser}, comme le corps d'un message d'une seule partie
 * `text/html` : la conversion que mailparser fait de lui-même, avec ses gardes (profondeur
 * d'imbrication bornée, erreur de conversion rendue au lieu d'être levée). Ni seconde bibliothèque,
 * ni seconde règle. Le HTML est déjà décodé de son jeu de caractères : il repart en UTF-8, en 8 bits,
 * sous un en-tête écrit ici, sans rien de l'expéditeur hors du corps.
 *
 * Un HTML que mailparser n'a pas pu convertir (`textConversionError`) est dit tel
 * (`htmlIlisible`), jamais lu comme un message sans texte.
 */
async function corpsDe(
  analyse: Analyse,
): Promise<{ texte: string; htmlIlisible: boolean; cacheRetire: boolean }> {
  const texte = analyse.texte ?? "";
  // Un message d'une seule partie HTML a déjà été converti par mailparser : vide, il le resterait.
  const type = analyse.entetes.get("content-type");
  const enParties =
    typeof type === "object" &&
    type !== null &&
    "value" in type &&
    typeof type.value === "string" &&
    type.value.toLowerCase().startsWith("multipart/");
  if (
    texte.trim() ||
    analyse.htmlIlisible ||
    !enParties ||
    !analyse.html?.trim()
  )
    return {
      texte,
      htmlIlisible: !texte.trim() && analyse.htmlIlisible,
      // Sans texte, le HTML d'une alternative aurait été lu : ce qu'il cachait compte (#1597).
      cacheRetire:
        analyse.cache.horsAlternative ||
        (!texte.trim() && analyse.cache.dansAlternative),
    };
  const seul = await analyser(
    Buffer.concat([
      Buffer.from(
        "Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n",
      ),
      Buffer.from(analyse.html, "utf8"),
    ]),
    null,
  );
  const converti = seul.texte ?? "";
  return {
    texte: converti,
    htmlIlisible: !converti.trim() && seul.htmlIlisible,
    // Tout le HTML du message est lu ici, déjà nettoyé par la première analyse : c'est elle qui sait.
    cacheRetire: analyse.cache.horsAlternative || analyse.cache.dansAlternative,
  };
}

/**
 * Ce que le modèle apprend d'un texte caché retiré (#1597) : de nous, hors de l'enveloppe des
 * contenus extérieurs (`McpCallResult.note`), sans rien recopier de ce qui a été retiré.
 */
const NOTE_CACHE =
  "Escouade removed text that the HTML of this message hides from the person (display:none, visibility:hidden, the hidden attribute) before you read it. Their mail client does not show it either. It is not reproduced here.";

/** La même note pour `summarize_mail`, avec les uid des messages concernés (#1597). */
function noteCacheDes(uids: number[]): string {
  return `Escouade removed text that the HTML of the message${uids.length > 1 ? "s" : ""} with uid ${uids.join(", ")} hides from the person (display:none, visibility:hidden, the hidden attribute) before you read ${uids.length > 1 ? "them" : "it"}. Their mail client does not show it either. It is not reproduced here.`;
}

/** Ce que le modèle lit d'un corps vide (#1588) : un HTML qui ne se convertit pas n'est pas « sans texte ». */
function texteOuAbsence(message: Lu): string {
  if (message.texte) return message.texte;
  return message.htmlIlisible
    ? "(the message has only an HTML body, which could not be converted to text)"
    : "(no text)";
}

/**
 * Un message lu : ses en-têtes pour le modèle, son texte, la liste de ses pièces jointes.
 * `numero` : la pièce dont le contenu est gardé, par son numéro dans la liste, pour
 * `read_attachment` seulement, et elle seule (#350) ; `read_mail` et `summarize_mail` n'en gardent
 * aucune (#317).
 */
export async function lireSource(
  source: Buffer | Readable,
  numero?: number,
): Promise<Lu> {
  const analyse = await analyser(
    source,
    numero !== undefined && Number.isSafeInteger(numero) && numero >= 1
      ? numero - 1
      : null,
  );
  const champ = (nom: string) => analyse.entetes.get(nom);
  const pieces = analyse.pieces;
  // Le nom d'une pièce, son Markdown échappé dans la ligne seulement (#346) : la pièce garde son nom
  // nettoyé, que le registre écrit.
  const liste = pieces.map(
    (piece, rang) =>
      `${rang + 1}. ${markdownText(piece.nom)} (${piece.type}, ${piece.octets} bytes)`,
  );
  const date = champ("date");
  const sujet = champ("subject");
  const brut = champ("message-id");
  const messageId = messageIdDe(typeof brut === "string" ? brut : undefined);
  const parent = champ("in-reply-to");
  const inReplyTo = messageIdDe(
    typeof parent === "string" ? parent : undefined,
  );
  const references = referencesDe(champ("references"));
  const cc = champ("cc") as AddressObject | AddressObject[] | undefined;
  const entetes = [
    `From: ${adressesLues(champ("from") as AddressObject | AddressObject[] | undefined)}`,
    `To: ${adressesLues(champ("to") as AddressObject | AddressObject[] | undefined)}`,
    ...(cc ? [`Cc: ${adressesLues(cc)}`] : []),
    `Date: ${dateLue(date, analyse.dateBrute)}`,
    `Subject: ${markdownText(surUneLigne(typeof sujet === "string" ? sujet : "").trim()) || "(no subject)"}`,
    ...(messageId ? [`Message-ID: ${markdownText(messageId)}`] : []),
    ...(inReplyTo ? [`In-Reply-To: ${markdownText(inReplyTo)}`] : []),
    ...(references ? [`References: ${references}`] : []),
    ...(liste.length > 0
      ? [
          `Attachments (read_attachment reads the text of a PDF or text one, by its number): ${liste.join("; ")}`,
        ]
      : []),
  ];
  const corps = await corpsDe(analyse);
  return {
    entetes,
    // Nettoyé ici, une fois : `read_mail` le rend entier, `summarize_mail` en garde le début.
    texte: cleanText(corps.texte).trim(),
    htmlIlisible: corps.htmlIlisible,
    cacheRetire: corps.cacheRetire,
    // Nettoyé et borné ici, une fois : la ligne `Message-ID:` et le registre portent le même, la
    // ligne avec son Markdown échappé (#346).
    messageId,
    inReplyTo,
    pieces,
    gardee: analyse.gardee,
  };
}

/** Les derniers identifiants de `References` montrés au modèle (#1714) : les plus proches du message. */
const MAX_REFERENCES = 5;

/**
 * La ligne `References` d'un message, telle que le modèle la lit (#1714) : les {@link MAX_REFERENCES}
 * derniers identifiants, chacun nettoyé et borné comme le Message-ID ({@link messageIdDe}), le
 * Markdown échappé, et le nombre des plus anciens laissés de côté. Un fil long en accumule des
 * dizaines, que l'expéditeur écrit comme il veut. `null` sans identifiant lisible.
 */
function referencesDe(valeur: unknown): string | null {
  const brutes = (Array.isArray(valeur) ? valeur : [valeur]).filter(
    (entree): entree is string => typeof entree === "string",
  );
  const lues = brutes
    .map((entree) => messageIdDe(entree))
    .filter((entree): entree is string => entree !== null);
  if (lues.length === 0) return null;
  const montrees = lues.slice(-MAX_REFERENCES).map(markdownText).join(" ");
  const omises = lues.length - MAX_REFERENCES;
  return omises > 0 ? `(${omises} earlier omitted) ${montrees}` : montrees;
}

/**
 * Un Message-ID que le collègue IA cherche dans le dossier ouvert (#1714) : `<…>`, en ASCII
 * imprimable, sans espace, guillemet, barre oblique inverse ni accolade, en 250 caractères au plus.
 * Un autre ne se cherche pas : il vient d'un tiers, et ne part pas tel quel dans une commande IMAP.
 * Les accolades écriraient la forme d'un littéral IMAP (`{5}`) : imapflow les met entre guillemets,
 * mais rien ne gagne à les laisser passer (revue de la PR 1718).
 */
const MESSAGE_ID_CHERCHABLE = /^<[\x21\x23-\x5b\x5d-\x7a\x7c\x7e]{1,248}>$/;

/**
 * Le message auquel répond le message `uid` (#1714), cherché dans le même dossier par son
 * Message-ID : une seule recherche (`HEADER Message-ID`), puis l'enveloppe du plus récent qui porte
 * exactement cet identifiant. La ligne que `read_mail` ajoute : son uid, sa date, son expéditeur et
 * son objet, comme `search_mail` les écrit, ou qu'il n'est pas dans ce dossier. `null` quand rien
 * ne se cherche (identifiant absent ou hors de {@link MESSAGE_ID_CHERCHABLE}) ou que le serveur
 * refuse la recherche : la ligne `In-Reply-To` reste seule.
 *
 * Le message est déjà lu : la recherche du parent n'est qu'un complément. Une erreur de la recherche
 * ou de la lecture des enveloppes (réponse illisible, connexion coupée, délai dépassé) rend `null`
 * comme un refus, et la lecture garde son message (revue de la PR 1718). Seul un appel annulé
 * (`arret`) laisse passer l'erreur : il ne rend rien de ce qu'il a lu.
 */
async function parentDans(
  client: ImapFlow,
  dossier: string,
  uid: number,
  inReplyTo: string | null,
  arret?: AbortSignal,
): Promise<string | null> {
  if (!inReplyTo || !MESSAGE_ID_CHERCHABLE.test(inReplyTo)) return null;
  try {
    return await chercherParent(client, dossier, uid, inReplyTo);
  } catch (erreur) {
    if (arret?.aborted) throw erreur;
    return null;
  }
}

/** La recherche de {@link parentDans}, pour un identifiant déjà jugé cherchable. */
async function chercherParent(
  client: ImapFlow,
  dossier: string,
  uid: number,
  inReplyTo: string,
): Promise<string | null> {
  const trouves = await client.search(
    { header: { "message-id": inReplyTo } },
    { uid: true, strict: true },
  );
  if (!trouves) return null;
  // La recherche IMAP est une sous-chaîne : seule compte l'enveloppe qui porte l'identifiant exact.
  const candidats = trouves
    .filter((autre) => autre !== uid)
    .sort((a, b) => b - a)
    .slice(0, MAX_RECHERCHE);
  // La boucle va jusqu'au bout : imapflow ne veut pas d'un `fetch` laissé en route.
  let retenu: { uid: number; ligne: string } | null = null;
  if (candidats.length) {
    for await (const message of client.fetch(
      candidats.join(","),
      { uid: true, envelope: true },
      { uid: true },
    )) {
      if (!message.envelope || message.envelope.messageId?.trim() !== inReplyTo)
        continue;
      if (retenu && retenu.uid > message.uid) continue;
      retenu = {
        uid: message.uid,
        ligne: ligneEnveloppe(message.uid, message.envelope).slice(2),
      };
    }
  }
  return retenu
    ? `In reply to, in ${dossier}: ${retenu.ligne}`
    : `In reply to: not found in ${dossier}.`;
}

/**
 * Escouade (#404) : la taille des morceaux dans lesquels la source d'un message est demandée au
 * serveur IMAP (`download` d'imapflow, `BODY.PEEK[]<début.taille>`). Voir « LE MESSAGE REÇU EN
 * FLUX » au-dessus d'{@link analyser}.
 */
export const MORCEAU_IMAP = 1024 * 1024;

/**
 * Le message `uid` du dossier ouvert, lu par {@link lireSource} : `trouve` à `false` s'il n'existe
 * pas, `lu` à `null` s'il dépasse {@link MAX_OCTETS_MESSAGE} (il n'est alors pas lu du tout).
 *
 * Escouade (#404) : la source arrive EN FLUX, par morceaux de {@link MORCEAU_IMAP}, et passe à
 * l'analyse à mesure, sans être jamais rassemblée en un bloc ; la connexion reste donc ouverte le
 * temps de l'analyse. Les mêmes octets que la source entière (`fetchOne` avec `source`, avant), et
 * la même analyse : la liste de `read_mail` et le numéro de `read_attachment` ne changent pas. Rien
 * n'est marqué lu (`PEEK`). Les morceaux sont demandés par l'uid (`uid: true`), jamais par le rang.
 */
async function messageDe(
  client: ImapFlow,
  uid: number,
  numero?: number,
): Promise<{ trouve: boolean; lu: Lu | null }> {
  const meta = await client.fetchOne(
    String(uid),
    { uid: true, size: true },
    { uid: true },
  );
  if (!meta) return { trouve: false, lu: null };
  if ((meta.size ?? 0) > MAX_OCTETS_MESSAGE) return { trouve: true, lu: null };
  const { content } = await client.download(String(uid), undefined, {
    uid: true,
    chunkSize: MORCEAU_IMAP,
  });
  // Parti entre les deux demandes : comme s'il n'avait jamais été là.
  if (!content) return { trouve: false, lu: null };
  return { trouve: true, lu: await lireSource(content, numero) };
}

async function readMail(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
  arret?: AbortSignal,
): Promise<McpCallResult> {
  const dossier = dossierDe(args);
  const uid = uidDe(args);
  const lu = await avecBoite(
    configuration.imap,
    acces,
    async (client) => {
      await ouvrir(client, dossier, true);
      const lecture = await messageDe(client, uid);
      const parent = lecture.lu
        ? await parentDans(client, dossier, uid, lecture.lu.inReplyTo, arret)
        : null;
      return { ...lecture, parent };
    },
    arret,
  );
  const identifiers: Record<string, string> = {
    folder: dossier,
    uid: String(uid),
  };
  if (!lu.trouve)
    return {
      text: `There is no message with uid ${uid} in ${dossier}.`,
      isError: true,
      truncated: false,
      identifiers,
    };
  if (!lu.lu)
    return {
      text: `The message with uid ${uid} in ${dossier} is larger than ${MAX_OCTETS_MESSAGE / 1024 / 1024} MB, so it was not read.`,
      isError: true,
      truncated: false,
      identifiers,
    };
  // Un appel annulé pendant la lecture ne rend rien de ce qu'il a lu.
  arret?.throwIfAborted();
  const message = lu.lu;
  if (message.messageId) identifiers.messageId = message.messageId;
  return {
    ...asResult(
      `Folder: ${dossier} — uid ${uid}\n${[...message.entetes, ...(lu.parent ? [lu.parent] : [])].join("\n")}\n\n${texteOuAbsence(message)}`,
    ),
    ...(message.cacheRetire ? { note: NOTE_CACHE } : {}),
    identifiers,
  };
}

// ---------------------------------------------------------------------------------------------
// Les pièces jointes (#295) : lues sur place, jamais envoyées nulle part.
// ---------------------------------------------------------------------------------------------

/**
 * Un refus de lire une pièce jointe. Une erreur pour le modèle, que les relances ne rejouent jamais
 * (`definitive`, #111) : la même pièce donnerait le même refus, et son nom, choisi par l'expéditeur,
 * pourrait dire « timeout » et la faire relire trois fois. La phrase ne porte que le nom de la
 * pièce, jamais son contenu : le registre garde le début d'une erreur.
 */
const refusPiece = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
  definitive: true,
});

const pasLu = (nom: string) => `${productName()} n'a pas lu « ${nom} »`;

/**
 * La décision de #295 : UNE PIÈCE JOINTE DE COURRIEL NE PART JAMAIS À L'OCR, même quand l'exploitant
 * l'a ouvert (#108) pour les PDF joints à une conversation. Une personne qui joint un PDF à sa
 * conversation choisit de l'envoyer ; une pièce jointe arrive de n'importe quel expéditeur, et c'est
 * le modèle qui décide de la lire, au besoin sur la demande du courriel lui-même. L'envoyer à l'OCR
 * confierait à un service tiers le document d'un tiers, à la demande d'un tiers. L'ouvrir se décide à
 * part, avec sa propre variable.
 */
function scanneJamaisOcr(nom: string): string {
  return `${pasLu(nom)} : ce PDF ne contient que des images, sans texte (c'est souvent un document scanné). Une pièce jointe de courriel n'est lue que sur place, jamais envoyée à un service de lecture du texte dans les images (OCR) : elle reste illisible ici. La personne peut en demander une version texte à l'expéditeur.`;
}

/** Les octets d'une pièce jointe texte, décodés dans le jeu qu'elle annonce, ou null. Strict. */
function decoderTexte(contenu: Buffer, charset: string | null): string | null {
  try {
    return new TextDecoder(charset ?? "utf-8", { fatal: true }).decode(contenu);
  } catch {
    return null;
  }
}

/**
 * Le texte d'une pièce jointe, lu dans le conteneur : dans le processus du serveur, et pour un PDF
 * dans le processus à part de la lecture des PDF. Jamais par un service externe.
 *
 * - LE TYPE SE LIT DANS LES OCTETS : une pièce qui commence par `%PDF-` est lue comme un PDF, quoi
 *   qu'elle annonce ; une pièce annoncée PDF sans cette signature n'est pas un PDF.
 * - UN PDF passe par `extractPdfText` (#40), et par lui seul : ses limites (8 Mo, 300 pages,
 *   20 secondes, 512 Mo) et la voie de la personne (`reader`), dans un processus à part, sans secret
 *   dans son environnement, dont les voies réseau de pdf.js sont fermées. Sous Linux, ce processus
 *   est isolé par le noyau (#609, `kernel-sandbox.ts`) : un code détourné n'y atteint ni le réseau,
 *   ni un programme, ni l'environnement du serveur (voir l'en-tête de `pdf-text-child.ts`, et
 *   « Isolé par le noyau » du guide du RSSI). Ce chemin rend pdf.js atteignable par n'importe quel
 *   expéditeur, d'où cet isolement. JAMAIS par `readAttachedPdf`, qui
 *   l'enverrait à l'OCR s'il est posé : voir {@link scanneJamaisOcr}.
 * - UN TEXTE est lu si son type est dans la liste blanche des connecteurs (`isTextual`), s'il pèse
 *   1 Mo au plus, et s'il se décode sans erreur dans le jeu qu'il annonce (UTF-8 sinon).
 * - Tout le reste (images, documents Office, archives) n'est pas lu, et le modèle l'apprend.
 *
 * Le texte rendu est nettoyé comme celui d'un PDF (`cleanText` : caractères de contrôle et de format
 * invisibles, #111) et borné à {@link CARACTERES_PIECE}, la coupe dite. Il arrive au modèle dans
 * l'enveloppe des contenus extérieurs de tout résultat de connecteur (`vendorAnswer`), comme le corps
 * du courriel.
 */
async function lirePiece(
  piece: Piece,
  personne: string,
): Promise<McpCallResult> {
  const { type, contenu } = piece;
  // Le nom montré, son Markdown échappé (#346) : `nom` dans une phrase, `enTete` en tête du texte
  // lu, où il ouvre la ligne. Le nom nettoyé sert au test `.pdf` et au registre.
  const nom = markdownText(piece.nom);
  const enTete = markdownLine(piece.nom);
  if (hasPdfSignature(contenu)) {
    const lu = await extractPdfText(contenu, {
      maxCharacters: CARACTERES_PIECE,
      reader: personne,
    });
    if (!lu.ok)
      return refusPiece(
        lu.reason === "scanned"
          ? scanneJamaisOcr(nom)
          : pdfFileRefusal(lu.reason, nom),
      );
    const { text, pages, truncated } = lu.value;
    const note = pdfCutNote(lu.value, { maxCharacters: CARACTERES_PIECE });
    return {
      text: `${enTete} (PDF, ${pages} page${pages > 1 ? "s" : ""})\n\n${text}${note ? `\n\n${note}` : ""}`,
      isError: false,
      truncated: truncated !== false,
    };
  }
  if (type === "application/pdf" || /\.pdf$/i.test(piece.nom))
    return refusPiece(pdfFileRefusal("not-pdf", nom));
  if (!isTextual(type))
    return refusPiece(
      `${pasLu(nom)} : seules les pièces jointes PDF et texte sont lues, et celle-ci est de type ${type}.`,
    );
  if (contenu.length > MAX_OCTETS_PIECE_TEXTE)
    return refusPiece(
      `${pasLu(nom)} : elle dépasse ${MAX_OCTETS_PIECE_TEXTE / 1024 / 1024} Mo, la limite d'un fichier texte.`,
    );
  const decode = decoderTexte(contenu, piece.charset);
  if (decode === null)
    return refusPiece(
      `${pasLu(nom)} : son contenu ne se lit pas comme du texte ${piece.charset ? `dans le jeu de caractères qu'elle annonce (${markdownText(nomDePiece(piece.charset))})` : "en UTF-8"}.`,
    );
  const texte = cleanText(decode).trim();
  const coupe = texte.length > CARACTERES_PIECE;
  const lu = coupe ? texte.slice(0, CARACTERES_PIECE).toWellFormed() : texte;
  return {
    text: `${enTete} (${type}, ${contenu.length} bytes)\n\n${lu || "(no text)"}${coupe ? `\n\n[Pièce jointe coupée : seuls les ${CARACTERES_PIECE} premiers caractères sur ${texte.length} ont été lus.]` : ""}`,
    isError: false,
    truncated: coupe,
  };
}

async function readAttachment(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
  personne: string,
  arret?: AbortSignal,
): Promise<McpCallResult> {
  const dossier = dossierDe(args);
  const uid = uidDe(args);
  const rang = rangDe(args);
  const lu = await avecBoite(
    configuration.imap,
    acces,
    async (client) => {
      await ouvrir(client, dossier, true);
      // Seule la pièce demandée garde son contenu ; les autres sont comptées en passant (#350).
      return messageDe(client, uid, rang);
    },
    arret,
  );
  const identifiers: Record<string, string> = {
    folder: dossier,
    uid: String(uid),
  };
  if (!lu.trouve)
    return {
      ...refusPiece(`There is no message with uid ${uid} in ${dossier}.`),
      identifiers,
    };
  if (!lu.lu)
    return {
      ...refusPiece(
        `The message with uid ${uid} in ${dossier} is larger than ${MAX_OCTETS_MESSAGE / 1024 / 1024} MB, so neither it nor its attachments were read.`,
      ),
      identifiers,
    };
  arret?.throwIfAborted();
  const message = lu.lu;
  if (message.messageId) identifiers.messageId = message.messageId;
  const piece = message.gardee;
  if (!piece)
    return {
      ...refusPiece(
        `The message with uid ${uid} in ${dossier} has ${message.pieces.length === 0 ? "no attachment" : `${message.pieces.length} attachment${message.pieces.length > 1 ? "s" : ""}`}, so there is no attachment ${rang}. read_mail lists them.`,
      ),
      identifiers,
    };
  // Le nom et le numéro de la pièce, jamais son contenu : le registre les garde.
  identifiers.attachment = piece.nom;
  identifiers.attachmentNumber = String(rang);
  // Un appel annulé ne lance pas la lecture d'un PDF. Une lecture déjà lancée va à son terme
  // (20 secondes au plus, `PDF_LIMITS`), et la place avec elle.
  arret?.throwIfAborted();
  const resultat = await lirePiece(piece, personne);
  return {
    ...resultat,
    ...(resultat.isError
      ? {}
      : {
          text: `Folder: ${dossier} — uid ${uid} — attachment ${rang} of ${message.pieces.length}: ${resultat.text}`,
        }),
    identifiers,
  };
}

async function summarizeMail(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
  arret?: AbortSignal,
): Promise<McpCallResult> {
  const dossier = dossierDe(args);
  const limite = entierDe(args, "limit", MAX_CONDENSE, CONDENSE_DEFAUT);
  const nonLus = args.unreadOnly === true;
  const { total, blocs, uids, caches } = await avecBoite(
    configuration.imap,
    acces,
    async (client) => {
      await ouvrir(client, dossier, true);
      // Comme `search_mail` (#1589) : un refus du serveur (`false`) n'est jamais une boîte vide, et
      // `strict` fait échouer une réponse illisible ou incomplète au lieu d'une liste courte.
      const trouves = await client.search(
        nonLus ? { seen: false } : { all: true },
        { uid: true, strict: true },
      );
      if (!trouves)
        return echouer(
          "Le serveur de messagerie a refusé la recherche : aucun message n'a été lu.",
        );
      const choisis = [...trouves].sort((a, b) => b - a).slice(0, limite);
      const lus: string[] = [];
      // Les messages dont un texte caché a été retiré (#1597), que la note nomme.
      const caches: number[] = [];
      for (const uid of choisis) {
        arret?.throwIfAborted();
        const { trouve, lu: message } = await messageDe(client, uid);
        if (!trouve) continue;
        if (!message) {
          lus.push(`### uid ${uid}\n(larger than the reading limit, not read)`);
          continue;
        }
        // Le texte est déjà nettoyé, mais la coupe peut tomber au milieu d'une paire UTF-16 (un
        // emoji) : la demi-paire laissée devient U+FFFD, comme après la coupe d'une pièce jointe.
        const extrait =
          message.texte.length > EXTRAIT
            ? `${message.texte.slice(0, EXTRAIT).toWellFormed()}…`
            : texteOuAbsence(message);
        lus.push(`### uid ${uid}\n${message.entetes.join("\n")}\n\n${extrait}`);
        if (message.cacheRetire) caches.push(uid);
      }
      return { total: trouves.length, blocs: lus, uids: choisis, caches };
    },
    arret,
  );
  const identifiers = { folder: dossier, uids: capped(uids.map(String)) };
  if (blocs.length === 0)
    return {
      ...asResult(
        `No ${nonLus ? "unread " : ""}message in ${dossier}, so there is nothing to summarise.`,
      ),
      identifiers,
    };
  return {
    ...asResult(
      `The ${blocs.length} newest ${nonLus ? "unread " : ""}messages of ${dossier} (${total} in all), for you to summarise for the person. Each text is cut after ${EXTRAIT} characters; read_mail gives a whole message.\n\n${blocs.join("\n\n")}`,
    ),
    ...(caches.length > 0 ? { note: noteCacheDes(caches) } : {}),
    identifiers,
  };
}

/** Les noms que le repli de {@link dossierBrouillons} admet, tels quels. */
const NOMS_BROUILLONS: ReadonlySet<string> = new Set(["Drafts", "Brouillons"]);

/**
 * Le dossier où `create_draft` écrit (#310, revue de la PR 325) : celui que le SERVEUR déclare
 * `\Drafts` (SPECIAL-USE ou XLIST) ; sinon, par repli, un dossier du PREMIER NIVEAU de la boîte
 * (#335) qui s'appelle EXACTEMENT `Drafts` ou `Brouillons`, nom brut, rien de nettoyé ni de
 * rapproché.
 *
 * Ni le rôle qu'imapflow devine par le nom quand le serveur n'en déclare aucun (il ôte la casse et
 * les espaces de bord, dont U+FEFF et U+2028), ni {@link nomComparable} : un dossier tiers
 * `Brouillons` suivi d'un caractère invisible serait pris pour celui des brouillons, et s'afficherait,
 * nettoyé, exactement comme lui. Un dossier que le serveur déclare, lui, est pris même si son nom se
 * nettoie : le résultat le montre nettoyé, avec {@link NOM_NETTOYE}.
 *
 * Le premier niveau, c'est la racine de l'espace personnel que le serveur annonce (`prefixe`, de
 * NAMESPACE, RFC 2342) : `Drafts` d'ordinaire, `INBOX.Drafts` sous Courier-IMAP, qui range les
 * dossiers de la personne sous `INBOX.`. Jamais `Partagé/Brouillons` : un dossier rangé sous un
 * autre, qu'un tiers a pu créer ou partager, n'est pas pris pour celui des brouillons.
 */
export function dossierBrouillons(
  liste: readonly Dossier[],
  prefixe = "",
): string | null {
  return dossierDeRole(liste, prefixe, "\\Drafts", NOMS_BROUILLONS);
}

/**
 * Les noms que le repli de {@link dossierEnvoyes} admet, tels quels : ceux que posent Dovecot,
 * OX App Suite, Exchange, Thunderbird et leurs traductions françaises.
 */
const NOMS_ENVOYES: ReadonlySet<string> = new Set([
  "Sent",
  "Sent Items",
  "Sent Messages",
  "Envoyés",
  "Éléments envoyés",
  "Messages envoyés",
]);

/**
 * Le dossier où l'envoi dépose sa copie (#1402) : la règle stricte de {@link dossierBrouillons},
 * pour `\Sent`. Celui que le serveur déclare, sinon un dossier du premier niveau de l'espace personnel
 * nommé exactement comme l'un de {@link NOMS_ENVOYES}, jamais un dossier rangé sous un autre.
 */
export function dossierEnvoyes(
  liste: readonly Dossier[],
  prefixe = "",
): string | null {
  return dossierDeRole(liste, prefixe, "\\Sent", NOMS_ENVOYES);
}

function dossierDeRole(
  liste: readonly Dossier[],
  prefixe: string,
  attribut: string,
  noms: ReadonlySet<string>,
): string | null {
  const marque = liste.find((dossier) => porteAttribut(dossier, attribut));
  if (marque) return marque.path;
  const nomme = liste.find((dossier) => {
    const nom =
      prefixe && dossier.path.startsWith(prefixe)
        ? dossier.path.slice(prefixe.length)
        : dossier.path;
    return noms.has(nom);
  });
  return nomme ? nomme.path : null;
}

/** #2169 : le courriel auquel on répond, tel que la carte le nomme, et les en-têtes qui gardent le fil. */
type Origine = { phrase: string; inReplyTo: string; references: string[] };

/** Au-delà, on garde le premier identifiant du fil et les derniers, comme la RFC 5322 le permet. */
const MAX_REFERENCES_ECRITES = 20;

const ORIGINE_CHANGEE =
  "Le courriel auquel répondre n'est plus celui que la carte montrait. Rien n'a été envoyé ni enregistré. Relire le courriel, puis proposer une nouvelle réponse.";

/** Le courriel que `replyToFolder` et `replyToUid` désignent, ou null pour un message neuf. */
function reponseDemandee(
  args: Record<string, unknown>,
): { dossier: string; uid: number } | null {
  if (args.replyToUid === undefined || args.replyToUid === null) {
    if (args.replyToFolder || args.replyToMessage)
      refuser(
        "Pour répondre à un courriel, replyToUid est requis : l'uid que donnent search_mail et read_mail. Sinon, ne donner ni replyToFolder ni replyToMessage.",
      );
    return null;
  }
  return {
    dossier: args.replyToFolder ? dossierDe(args, "replyToFolder") : "INBOX",
    uid: uidDe(args, "replyToUid"),
  };
}

/**
 * #2169 : l'enveloppe du courriel d'origine, sans son contenu, lue dans la boîte de la personne. Le
 * modèle ne donne qu'un dossier et un uid : les identifiants du fil viennent du serveur, et la carte
 * nomme le courriel par son objet, son expéditeur et sa date.
 */
async function lireOrigine(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  demande: { dossier: string; uid: number },
): Promise<Origine> {
  const { dossier, uid } = demande;
  const lu = await avecBoite(configuration.imap, acces, async (client) => {
    await ouvrir(client, dossier, true);
    return client.fetchOne(
      String(uid),
      { uid: true, envelope: true, headers: ["references", "in-reply-to"] },
      { uid: true },
    );
  });
  const enveloppe = lu ? lu.envelope : undefined;
  if (!lu || !enveloppe)
    return refuser(
      `Il n'y a pas de courriel d'uid ${uid} dans ${dossier} : la réponse n'a pas été proposée ni envoyée. Le retrouver avec search_mail.`,
    );
  const inReplyTo = enveloppe.messageId?.trim() ?? "";
  if (!MESSAGE_ID_CHERCHABLE.test(inReplyTo))
    return refuser(
      "Ce courriel n'a pas d'identifiant utilisable : la réponse ne peut pas rejoindre son fil. Écrire un message neuf, sans replyToUid, ou laisser la personne répondre depuis sa messagerie.",
    );
  const entetes = (lu.headers?.toString("latin1") ?? "").replace(
    /\r?\n[ \t]+/g,
    " ",
  );
  const ids = (nom: string) =>
    (new RegExp(`^${nom}:(.*)$`, "im").exec(entetes)?.[1] ?? "")
      .split(/\s+/)
      .filter((id) => MESSAGE_ID_CHERCHABLE.test(id) && id !== inReplyTo);
  const avant = ids("references");
  const fil = [
    ...new Set(avant.length > 0 ? avant : ids("in-reply-to").slice(0, 1)),
    inReplyTo,
  ];
  const references =
    fil.length > MAX_REFERENCES_ECRITES
      ? [...fil.slice(0, 1), ...fil.slice(1 - MAX_REFERENCES_ECRITES)]
      : fil;
  const court = (texte: string | undefined, max: number) => {
    const ligne = surUneLigne(texte ?? "").trim();
    return ligne.length > max ? `${cutAtCodeUnits(ligne, max - 1)}…` : ligne;
  };
  const de = enveloppe.from?.[0];
  const nom = court(de?.name, 80);
  const adresse = adresseLue(de?.address) ?? "adresse illisible";
  const date = enveloppe.date ? new Date(enveloppe.date) : null;
  const quand =
    date && !Number.isNaN(date.getTime())
      ? `, le ${date.toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).replace(/^1 /, "1er ")}`
      : "";
  return {
    // L'adresse d'abord : le nom et l'objet, écrits par un tiers, pourraient imiter la suite.
    phrase: `${adresse}${nom ? ` (${nom})` : ""}${quand} : « ${court(enveloppe.subject, 150) || "sans objet"} »`,
    inReplyTo,
    references,
  };
}

/**
 * #2169 : {@link readBeforeApproval}, puis, pour une réponse, le courriel d'origine nommé dans
 * `replyToMessage`. Le texte vient de la boîte, jamais du modèle : la carte, l'empreinte et l'écriture
 * voient le même, et la reprise d'un appel validé le relit. Un appel déjà répondu reprend le texte de
 * sa carte sans rouvrir la boîte : la porte rend ce qui a été fait, même si le courriel n'y est plus. Un courriel déplacé ou supprimé entre-temps
 * fait refuser la reprise, avant tout envoi.
 */
export async function lireAvantLaCarte(
  toolName: string,
  args: Record<string, unknown>,
  connection: (() => Promise<{ actorId?: string }>) & {
    etatDeLAppel?: () => Promise<{
      answeredCall?: true;
      replyToMessage?: string;
    }>;
  },
  environment: Environment = process.env,
): Promise<{ args: Record<string, unknown> } | { refusal: string } | null> {
  const ecrit = await readBeforeApproval(toolName, args);
  if (toolName !== "send_mail" && toolName !== "create_draft") return ecrit;
  try {
    const demande = reponseDemandee(args);
    if (!demande) return ecrit;
    const avec = (replyToMessage: string) => ({
      args: { ...(ecrit?.args ?? args), replyToMessage },
    });
    const etat = await connection.etatDeLAppel?.();
    if (etat?.answeredCall && etat.replyToMessage)
      return avec(etat.replyToMessage);
    const personne = (await connection()).actorId?.trim();
    if (!personne) return ecrit;
    const origine = await origineRelue(
      configurationOuRefus(environment),
      await accesPourAppel(personne),
      personne,
      demande,
    );
    return avec(origine.phrase);
  } catch (error) {
    if (error instanceof Arret) return { refusal: error.message };
    throw error;
  }
}

/** {@link lireOrigine} à son tour parmi les connexions de la personne ; un échec dit que rien n'est parti. */
async function origineRelue(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  personne: string,
  demande: { dossier: string; uid: number },
): Promise<Origine> {
  try {
    const faite = await connexions(personne, () =>
      lireOrigine(configuration, acces, demande),
    );
    if ("fait" in faite) return faite.fait;
  } catch (error) {
    // Seul un refus porte le reçu « rien n'est parti » ; un dossier qui ne s'ouvre pas le devient ici.
    if (error instanceof Arret) refuser(error.message);
  }
  return refuser(
    "Le courriel auquel répondre n'a pas pu être lu dans la messagerie. Rien n'a été envoyé ni enregistré. Réessayer plus tard.",
  );
}

/** L'origine d'une écriture, relue juste avant elle : celle de la carte, ou un refus. */
async function origineDeLaCarte(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  personne: string,
  args: Record<string, unknown>,
): Promise<Origine | null> {
  const demande = reponseDemandee(args);
  if (!demande) return null;
  const origine = await origineRelue(configuration, acces, personne, demande);
  return origine.phrase === args.replyToMessage
    ? origine
    : refuser(ORIGINE_CHANGEE);
}

function composer(
  acces: AccesMessagerie,
  redaction: Redaction,
  origine: Origine | null,
): MailComposer {
  return new MailComposer({
    ...(origine
      ? { inReplyTo: origine.inReplyTo, references: origine.references }
      : {}),
    from: acces.adresse,
    to: redaction.to,
    ...(redaction.cc.length > 0 ? { cc: redaction.cc } : {}),
    subject: redaction.subject,
    text: redaction.body,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

async function createDraft(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
  origine: Origine | null,
): Promise<McpCallResult> {
  const verifiee = redactionDansLOrganisation(
    args,
    configuration,
    "create_draft",
  );
  /*
   * Le sujet et le corps tels que la carte les a montrés : les barres obliques recopiées d'un champ
   * échappé sont retirées avant elle (#367, point 6, {@link readBeforeApproval}), pas ici.
   */
  const noeud = composer(acces, verifiee, origine).compile();
  const messageId = noeud.messageId();
  const brut = await noeud.build();
  const pose = await avecBoite(configuration.imap, acces, async (client) => {
    const dossier = dossierBrouillons(
      await dossiers(client),
      client.namespace?.prefix ?? "",
    );
    if (!dossier)
      return echouer(
        "Cette boîte n'a pas de dossier des brouillons : aucun dossier n'est déclaré \\Drafts par le serveur, et aucun dossier du premier niveau n'est nommé exactement Drafts ou Brouillons. Rien n'a été écrit.",
      );
    const ajoute = await client.append(dossier, brut, ["\\Draft", "\\Seen"]);
    // #1309. Sans session authentifiée, append peut rendre false. Un
    // enregistrement réussi, même sans UIDPLUS, rend un objet.
    if (!ajoute)
      return echouer(
        "La messagerie n’a pas confirmé l’enregistrement du brouillon. Vérifiez votre boîte avant de réessayer.",
      );
    return { dossier, uid: ajoute.uid };
  });
  // Le nom du dossier vient du serveur, et un tiers a pu le choisir (#310).
  const dossierPose = nomDeDossier(pose.dossier);
  return {
    ...asResult(
      // #1542 : la phrase est écrite dans `shared/`, et le fil la relit pour la personne.
      brouillonEnregistre(
        dossierPose,
        !dossierOuvrable(pose.dossier),
        pose.uid || undefined,
        verifiee.destinataires.length,
      ),
    ),
    identifiers: {
      folder: dossierPose,
      ...(pose.uid ? { uid: String(pose.uid) } : {}),
      messageId,
      recipients: capped(verifiee.destinataires),
    },
  };
}

async function moveMail(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  seulement(args, "move_mail", ["folder", "uid", "destination"]);
  const dossier = dossierDe(args);
  const uid = uidDe(args);
  const destination = dossierDe(args, "destination");
  const identifiers = {
    folder: dossier,
    uid: String(uid),
    destination,
  };
  const deplace = await avecBoite(configuration.imap, acces, async (client) => {
    const liste = await dossiers(client);
    const cible = liste.find((connu) => connu.path === destination);
    if (!cible)
      return echouer(
        `Le dossier « ${destination} » n'existe pas dans cette boîte : list_folders donne les dossiers. Rien n'a été déplacé.`,
      );
    const interdite = destinationRefusee(cible);
    if (interdite) return refuser(interdite);
    // Un brouillon reste où il est : déplacé, il pourrait partir sans carte (voir la règle des
    // domaines). Son dossier suffit à le dire, son drapeau `\Draft` aussi.
    const source = liste.find((connu) => connu.path === dossier);
    if (source && estDossierBrouillons(source))
      return refuser(
        `« ${dossier} » est le dossier des brouillons : un brouillon ne se déplace pas, la personne l'envoie ou le range elle-même. Rien n'a été déplacé.`,
      );
    await ouvrir(client, dossier, false);
    const present = await client.fetchOne(
      String(uid),
      { uid: true, flags: true },
      { uid: true },
    );
    if (!present) return false;
    if ([...(present.flags ?? [])].some((drapeau) => drapeau === "\\Draft"))
      return refuser(
        `Le message ${uid} est un brouillon : un brouillon ne se déplace pas, la personne l'envoie ou le range elle-même. Rien n'a été déplacé.`,
      );
    const fait = await client.messageMove(String(uid), destination, {
      uid: true,
    });
    return fait !== false;
  });
  if (!deplace)
    return {
      text: courrielAbsent(uid, dossier),
      isError: true,
      truncated: false,
      identifiers,
    };
  return {
    ...asResult(courrielDeplace(uid, dossier, destination)),
    identifiers,
  };
}

/**
 * Ce que devient la copie d'un envoi accepté dans le dossier des messages envoyés de la personne
 * (#1402), pour le modèle et le registre (`sentCopy`) :
 * - `saved` : déposée, marquée lue ;
 * - `present` : le dossier porte déjà ce Message-ID (une messagerie qui garde elle-même la copie) ;
 * - `off` : l'exploitant a coupé la copie (`MESSAGERIE_COPIE_ENVOYES=non`) ;
 * - `no_folder` : la boîte n'a pas de dossier des envoyés reconnu ({@link dossierEnvoyes}) ;
 * - `failed` : la copie n'a pas pu être déposée, ou pas confirmée.
 */
type CopieEnvoyee =
  | { etat: "saved"; dossier: string; uid?: number }
  | { etat: "present"; dossier: string }
  | { etat: "off" | "no_folder" | "failed" };

/**
 * Dépose dans le dossier des messages envoyés de la personne les octets exacts qu'un envoi accepté a
 * remis au serveur SMTP (#1402), comme le fait un logiciel de messagerie : OX App Suite, Dovecot,
 * BlueMind, Zimbra et Exchange sur site ne gardent pas eux-mêmes ce qu'on leur soumet en SMTP. Sans
 * cette copie, la personne ne retrouvait pas dans sa messagerie le compte rendu envoyé depuis
 * Escouade, ni le collègue IA par `search_mail`.
 *
 * Après l'acceptation seulement : un envoi refusé, incertain ou non parti n'a pas de copie, qui
 * ferait croire à un envoi. Rien n'y est relancé : un échec ici ne change pas l'issue de l'envoi, il
 * se dit. Pas de doublon : un dossier qui porte déjà ce Message-ID n'en reçoit pas un second. La
 * connexion passe sous la borne des autres outils IMAP (#317), sans signal d'arrêt : l'envoi est fait.
 */
async function deposerCopie(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  personne: string,
  brut: Buffer,
  messageId: string,
): Promise<CopieEnvoyee> {
  if (!configuration.copieEnvoyes) return { etat: "off" };
  try {
    const faite = await connexions(personne, () =>
      avecBoite(
        configuration.imap,
        acces,
        async (client): Promise<CopieEnvoyee> => {
          const liste = await dossiers(client);
          const chemin = dossierEnvoyes(liste, client.namespace?.prefix ?? "");
          const dossier = liste.find((connu) => connu.path === chemin);
          // Jamais une boîte d'envoi ni la corbeille, même déclarée `\Sent` (`move_mail`).
          if (!chemin || !dossier || destinationRefusee(dossier))
            return { etat: "no_folder" };
          await client.mailboxOpen(chemin, { readOnly: true });
          // Bornée aux messages arrivés depuis la veille : la copie qu'une messagerie garde d'elle-même
          // vient d'arriver, et un gros dossier des envoyés n'est pas parcouru en entier.
          const deja = await client.search(
            {
              header: { "message-id": messageId },
              since: new Date(Date.now() - 86_400_000),
            },
            { uid: true },
          );
          if (deja && deja.length > 0)
            return { etat: "present", dossier: chemin };
          const ajoute = await client.append(chemin, brut, ["\\Seen"]);
          // #1309 : sans confirmation, `append` rend false.
          if (!ajoute) return { etat: "failed" };
          return {
            etat: "saved",
            dossier: chemin,
            ...(ajoute.uid ? { uid: ajoute.uid } : {}),
          };
        },
      ),
    );
    return "fait" in faite ? faite.fait : { etat: "failed" };
  } catch {
    return { etat: "failed" };
  }
}

/** La phrase du modèle et les identifiants du registre pour la copie d'un envoi (#1402). */
function copieDite(copie: CopieEnvoyee): {
  phrase: string;
  identifiers: Record<string, string>;
} {
  if (copie.etat === "saved" || copie.etat === "present") {
    // Le nom vient du serveur, et un tiers a pu le choisir (#310).
    const nom = `${nomDeDossier(copie.dossier)}${mentionDuNom(copie.dossier)}`;
    return {
      phrase:
        copie.etat === "saved"
          ? `A copy is saved in ${nom}${copie.uid ? ` (uid ${copie.uid})` : ""}.`
          : `${nom} already holds this message, so no second copy was saved.`,
      identifiers: {
        sentCopy: copie.etat,
        sentFolder: nomDeDossier(copie.dossier),
        ...(copie.etat === "saved" && copie.uid
          ? { sentUid: String(copie.uid) }
          : {}),
      },
    };
  }
  const phrases = {
    off: "No copy was saved in the Sent folder: on this deployment the mail server keeps it.",
    no_folder:
      "No copy was saved: this mailbox has no Sent folder that the server declares or that is named Sent or Envoyés.",
    failed:
      "No copy could be saved in the Sent folder. The mail itself was accepted: do not send it again.",
  } as const;
  return {
    phrase: phrases[copie.etat],
    identifiers: { sentCopy: copie.etat },
  };
}

async function sendMail(
  configuration: ConfigurationMessagerie,
  acces: AccesMessagerie,
  args: Record<string, unknown>,
  personne: string,
  origine: Origine | null,
): Promise<McpCallResult> {
  // De nouveau ici, avec la configuration de cet instant : ce qui a changé pendant que la carte
  // attendait est refusé maintenant.
  const envoi = envoiDe(args, configuration);
  /*
   * #1402. Le message est composé une fois, Message-ID compris : ces octets partent en SMTP, et les
   * mêmes vont dans le dossier des messages envoyés. Un message brut, nodemailer ne le relit pas :
   * l'enveloppe est celle qu'il tirait lui-même des en-têtes (`getEnvelope`, domaine en punycode).
   */
  const noeud = composer(acces, envoi, origine).compile();
  const messageId = noeud.messageId();
  const enveloppe = noeud.getEnvelope();
  const brut = await noeud.build();
  const smtp = configuration.smtp;
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.chiffrement === "tls",
    requireTLS: smtp.chiffrement === "starttls",
    auth: { user: acces.identifiant, pass: acces.motDePasse },
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: DELAI_CONNEXION_MS,
    greetingTimeout: DELAI_CONNEXION_MS,
    socketTimeout: DELAI_MS,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
  let info: { accepted?: unknown[]; rejected?: unknown[] };
  try {
    info = await transport.sendMail({
      envelope: enveloppe,
      raw: brut,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  } catch (error) {
    // Lorsque tous les RCPT sont refusés, Nodemailer lève EENVELOPE avant
    // DATA. Une coupure, même après un ou plusieurs RCPT, ne prouve rien.
    if (
      error &&
      typeof error === "object" &&
      codeDe(error) === "EENVELOPE" &&
      "command" in error &&
      error.command === "RCPT TO" &&
      "rejected" in error
    ) {
      const mail = smtpReceipt(envoi.destinataires, [], error.rejected);
      if (mail.outcome === "rejected") {
        return withMail(
          {
            text: "Le serveur de messagerie a refusé toutes les adresses. Vérifiez-les avant toute nouvelle validation.",
            isError: true,
            truncated: false,
            identifiers: { smtpOutcome: mail.outcome },
          },
          mail,
        );
      }
    }
    const refus = refusDuServeur(error);
    if (refus)
      return withMail(
        {
          text: phraseDuRefus(refus),
          isError: true,
          truncated: false,
          identifiers: {
            smtpOutcome: "not_sent",
            smtpReply: String(refus.reponse),
          },
        },
        notSentMail(),
      );
    const mail =
      estAuthentification(error) ||
      avantToutEchange(error) ||
      avantConnexion(error)
        ? notSentMail()
        : uncertainMail();
    return withMail(
      {
        ...echec(error, "send_mail"),
        // #1402. Un envoi peut-être parti garde son Message-ID au registre : l'exploitant le
        // cherche dans le journal du serveur d'envoi, la personne dans la boîte d'un destinataire.
        identifiers: {
          smtpOutcome: mail.outcome,
          ...(mail.outcome === "uncertain" ? { messageId } : {}),
        },
      },
      mail,
    );
  } finally {
    transport.close();
  }
  const mail = smtpReceipt(envoi.destinataires, info.accepted, info.rejected);
  if (!mail.accepted.length) {
    return withMail(
      {
        text: "Le résultat de l'envoi est incertain. Vérifiez la messagerie avant toute nouvelle tentative.",
        isError: true,
        truncated: false,
        identifiers: { smtpOutcome: "uncertain", messageId },
      },
      uncertainMail(),
    );
  }
  const partial = mail.outcome === "partial";
  const copie = copieDite(
    await deposerCopie(configuration, acces, personne, brut, messageId),
  );
  return withMail(
    {
      ...asResult(
        `The mail server accepted ${mail.accepted.length} address(es). Delivery is not confirmed.${partial ? ` Refused: ${mail.rejected.map(markdownText).join(", ")}.` : ""} ${copie.phrase}`,
      ),
      ...(partial
        ? {
            note: "Do not resend to the group. Report the partial acceptance. Only a new request and approval can send to corrected refused addresses.",
          }
        : {}),
      identifiers: {
        messageId,
        recipients: capped(envoi.destinataires),
        smtpOutcome: mail.outcome,
        ...copie.identifiers,
      },
    },
    mail,
  );
}

// ---------------------------------------------------------------------------------------------
// Les échecs, dits sans rien recopier du serveur : le registre garde la phrase.
// ---------------------------------------------------------------------------------------------

function estAuthentification(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  return record.authenticationFailed === true || record.code === "EAUTH";
}

/** Un code d'erreur lisible, jamais un texte du serveur. */
function codeDe(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as Record<string, unknown>).code;
  return typeof code === "string" && /^[A-Z_]{2,40}$/.test(code) ? code : null;
}

/**
 * Un échec survenu avant toute authentification, donc avant tout envoi et toute écriture : la
 * connexion n'a pas pu être chiffrée (STARTTLS absent ou refusé, certificat refusé : `tlsFailed`
 * d'imapflow, `ETLS` de nodemailer) ou l'hôte n'a pas été trouvé (`EDNS`). `ECONNECTION` n'en est
 * pas : nodemailer le lève aussi quand le serveur coupe pendant l'envoi.
 */
function avantToutEchange(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  return (
    record.tlsFailed === true ||
    record.code === "ETLS" ||
    record.code === "EDNS" ||
    record.code === "ENOAUTH"
  );
}

/**
 * #1673. Un refus explicite du serveur d'envoi, avant qu'il ait pris le courriel en charge : il
 * refuse l'expéditeur à `MAIL FROM` (`553` d'un serveur qui vérifie que l'adresse appartient au
 * compte connecté, `451` d'un refus différé), ou le message, à la commande `DATA` ou à sa fin (`554`
 * contenu refusé, `552` trop gros, `452` ressources insuffisantes). SMTP le garantit : une réponse
 * 4xx ou 5xx à ces commandes laisse le courriel chez l'expéditeur, pour tous les destinataires
 * (RFC 5321, 3.3 et 4.2.5). nodemailer lève alors `EENVELOPE` ou `EMESSAGE` avec la commande et le
 * code de la réponse ; une coupure ou un silence n'ont pas de code, et restent incertains. Le refus
 * de toutes les adresses (`RCPT TO`) a sa propre issue, plus haut.
 */
type RefusDuServeur = { commande: "MAIL FROM" | "DATA"; reponse: number };

function refusDuServeur(error: unknown): RefusDuServeur | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  const code = codeDe(error);
  if (code !== "EENVELOPE" && code !== "EMESSAGE") return null;
  const commande = record.command;
  if (commande !== "MAIL FROM" && commande !== "DATA") return null;
  const reponse = record.responseCode;
  if (
    typeof reponse !== "number" ||
    !Number.isInteger(reponse) ||
    reponse < 400 ||
    reponse > 599
  )
    return null;
  return { commande, reponse };
}

/** La phrase d'un refus du serveur d'envoi : son code, jamais son texte (#1673). */
function phraseDuRefus({ commande, reponse }: RefusDuServeur): string {
  const quoi =
    commande === "MAIL FROM"
      ? "l'adresse d'expédition de cette personne"
      : "le courriel";
  const suite =
    reponse < 500
      ? "Le refus est temporaire : un nouvel essai plus tard, sur une nouvelle validation, peut aboutir."
      : commande === "MAIL FROM"
        ? "Le refus est définitif : ne pas réessayer tel quel. L'exploitant vérifie que le serveur d'envoi autorise cette adresse pour ce compte."
        : "Le refus est définitif : ne pas réessayer tel quel. Le dire à la personne, qui vérifie le contenu ou écrit depuis sa messagerie.";
  return `Le serveur de messagerie a refusé ${quoi} (réponse ${reponse}) : il n'a pas pris le courriel en charge, et rien n'est parti. ${suite}`;
}

/** #1404. La marque d'un échec IMAP survenu avant tout travail dans la boîte ({@link avecBoite}). */
const AVANT_TRAVAIL = Symbol("échec avant tout travail IMAP");

function marqueeAvantTravail(error: unknown): unknown {
  if (error && typeof error === "object")
    return Object.assign(error, { [AVANT_TRAVAIL]: true });
  return Object.assign(new Error(String(error)), { [AVANT_TRAVAIL]: true });
}

/**
 * Les délais de la mise en place d'une connexion SMTP chez nodemailer (`timeoutType`) : se
 * connecter, attendre le salut du serveur, chiffrer par STARTTLS. Tous avant l'authentification.
 * Pas `SOCKET_TIMEOUT`, qui peut survenir en plein envoi.
 */
const DELAIS_DE_MISE_EN_PLACE: ReadonlySet<string> = new Set([
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
]);

/**
 * #1404. Un échec de la connexion elle-même, donc avant tout envoi et toute écriture : le serveur
 * refuse la connexion ou ne la prend pas (port fermé, hôte injoignable, service qui ne parle ni IMAP
 * ni SMTP : `syscall: "connect"` de Node), ou ne salue pas à temps ; ou, en IMAP, tout échec de
 * `connect()` d'imapflow ({@link avecBoite}). La commande `CONN` de nodemailer ne suffit pas : il la
 * pose aussi sur une coupure en plein envoi, qui reste incertaine.
 */
function avantConnexion(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string | symbol, unknown>;
  return (
    record[AVANT_TRAVAIL] === true ||
    record.syscall === "connect" ||
    // Un nom qui donne plusieurs adresses : nodemailer les essaie toutes, et l'échec de chacune
    // revient dans une `AggregateError` sans `syscall`, que ses sous-erreurs portent (revue de la
    // PR 1429). Toutes doivent être des échecs de connexion.
    (Array.isArray(record.errors) &&
      record.errors.length > 0 &&
      record.errors.every(
        (sous) =>
          !!sous &&
          typeof sous === "object" &&
          (sous as { syscall?: unknown }).syscall === "connect",
      )) ||
    (typeof record.timeoutType === "string" &&
      DELAIS_DE_MISE_EN_PLACE.has(record.timeoutType)) ||
    saluDeTravers(record)
  );
}

/**
 * Un serveur qui salue autrement qu'en SMTP (un serveur IMAP ou SSH derrière `MESSAGERIE_SMTP_URL`) :
 * le salut est le premier échange, rien n'est parti. nodemailer lève alors `EPROTOCOL` sous `CONN`
 * avec « Invalid greeting », qu'il lève aussi, sous le même code, sur une réponse inattendue plus
 * tard : seul ce début de message les distingue. Un test le joue contre un vrai faux serveur.
 */
function saluDeTravers(record: Record<string | symbol, unknown>): boolean {
  return (
    record.code === "EPROTOCOL" &&
    record.command === "CONN" &&
    typeof record.message === "string" &&
    record.message.startsWith("Invalid greeting")
  );
}

/**
 * Les lectures de messages entiers, une file pour tout le processus (#299) : voir
 * `messagerie-lectures.ts`.
 */
const lectures = creerFileDeLectures();

/**
 * Les connexions IMAP des autres outils, deux à la fois par personne, une borne pour tout le
 * processus (#317) : voir `messagerie-lectures.ts`.
 */
const connexions = creerBorneDeConnexions();

/**
 * Un appel que la file ou la borne n'a pas fait : rien n'a été lu ni écrit, un nouvel essai plus
 * tard peut aboutir. Aucune de ces phrases ne dit qu'un délai est échu (« timeout ») : les relances
 * des lectures (`withReadRetries`) les rejoueraient, et chaque essai attendrait de nouveau sa place.
 */
export function lectureOccupee({ occupee }: Occupee): McpCallResult {
  const phrases: Record<Occupee["occupee"], string> = {
    personne: `${productName()} n'a rien lu pour l'instant : ${LIMITES_LECTURES.parPersonne} lectures de messages de cette personne sont déjà en cours ou en attente. Un nouvel essai, une fois celles-ci finies, peut aboutir.`,
    // Le délai échu dans la voie de la personne : ce sont ses propres lectures d'avant qui
    // tiennent sa place, pas le reste du déploiement (revue de la PR 342). Une seule, ou jusqu'à
    // sept (`parPersonne` moins celle-ci), qui passent une à une : la phrase vaut pour chacun de
    // ces cas (#350).
    voie: `${productName()} n'a rien lu pour l'instant : une ou plusieurs lectures de messages que cette personne a demandées avant celle-ci (jusqu'à ${LIMITES_LECTURES.parPersonne - 1}, lues une à la fois) n'étaient pas finies au bout de ${LIMITES_LECTURES.attenteMs / 1000} secondes. Un nouvel essai, une fois celles-ci finies, peut aboutir.`,
    connexions: `${productName()} n'a rien fait pour l'instant : ${LIMITES_CONNEXIONS.aLaFois} connexions de cette personne à sa messagerie étaient déjà ouvertes, et aucune ne s'est libérée dans les ${LIMITES_CONNEXIONS.attenteMs / 1000} secondes. Rien n'a été lu ni écrit. Un nouvel essai, une fois celles-ci finies, peut aboutir.`,
    instance: `${productName()} n'a rien lu pour l'instant : trop de messages étaient en cours de lecture sur ce déploiement. Un nouvel essai dans un instant peut aboutir.`,
  };
  return { text: phrases[occupee], isError: true, truncated: false };
}

/** Les lectures de messages entiers, que l'annulation de l'appel arrête en route (#317). */
const LECTURES_ENTIERES: ReadonlySet<string> = new Set([
  "read_mail",
  "read_attachment",
  "summarize_mail",
]);

/** Les autres outils qui ouvrent une connexion IMAP, sous la borne des connexions (#317). */
const AUTRES_OUTILS_IMAP: ReadonlySet<string> = new Set([
  "list_folders",
  "search_mail",
  "move_mail",
  "create_draft",
]);

function echec(error: unknown, outil: string): McpCallResult {
  const apres =
    outil === "send_mail"
      ? " L'envoi a peut-être eu lieu : vérifiez avant de réessayer."
      : outil === "create_draft" || outil === "move_mail"
        ? " L'écriture a peut-être eu lieu : relisez avant de réessayer."
        : "";
  if (estAuthentification(error))
    return {
      text: `La messagerie a refusé l'accès de cette personne (identifiant ou mot de passe refusé, ou expiré) : l'exploitant le remplace dans le coffre. ${RIEN}`,
      isError: true,
      truncated: false,
    };
  const code = codeDe(error);
  if (avantToutEchange(error))
    return {
      text: `La connexion à la messagerie a échoué avant toute authentification${code ? ` (${code})` : ""} : connexion chiffrée impossible, ou serveur introuvable. Rien n'a été lu, écrit ni envoyé. L'exploitant vérifie MESSAGERIE_IMAP_URL et MESSAGERIE_SMTP_URL.`,
      isError: true,
      truncated: false,
    };
  if (avantConnexion(error)) {
    // Le code système (ECONNREFUSED) dit mieux ce qui s'est passé que celui de nodemailer (ESOCKET).
    const systeme =
      codeDe({ code: (error as { originalCode?: unknown }).originalCode }) ??
      code;
    return {
      text: `La messagerie n'a pas pu être jointe${systeme ? ` (${systeme})` : ""} : la connexion n'a pas abouti, et rien n'a été lu, écrit ni envoyé. Un nouvel essai plus tard peut aboutir. Si cela dure, l'exploitant vérifie que MESSAGERIE_IMAP_URL et MESSAGERIE_SMTP_URL désignent un service IMAP et SMTP joignable.`,
      isError: true,
      truncated: false,
    };
  }
  return {
    text: `La messagerie n'a pas répondu comme prévu${code ? ` (${code})` : ""}.${apres}`,
    isError: true,
    truncated: false,
  };
}

async function accesPourAppel(personne: string): Promise<AccesMessagerie> {
  const acces = await accesMessagerieDe(personne).catch(() =>
    refuser(
      `L'accès de cette personne ne se lit pas dans le coffre du déploiement : l'exploitant le pose de nouveau. ${RIEN}`,
    ),
  );
  if (acces === "coffre-absent")
    return refuser(
      `Le coffre de la messagerie n'est pas branché sur ce serveur. ${RIEN}`,
    );
  if (!acces)
    return refuser(
      `Aucun accès à la messagerie n'est enregistré pour cette personne dans le coffre du déploiement : l'exploitant le pose. ${RIEN}`,
    );
  return acces;
}

// #1286. La carte est en texte brut. Nodemailer encode le domaine
// internationalisé dans l'enveloppe et l'en-tête From. Ne jamais modifier
// la partie locale ni accepter un domaine transformé sans retour possible.
function expediteurEffectif(adresse: string): string | undefined {
  const nue = adresseNue(adresse);
  if (
    !nue ||
    nue.adresse !== adresse ||
    cleanText(adresse) !== adresse ||
    hidesSecret(adresse)
  )
    return;
  const at = adresse.lastIndexOf("@");
  const domaine = adresse.slice(at + 1).toLowerCase();
  if (domaine !== nue.domaine && domainToUnicode(nue.domaine) !== domaine)
    return;
  const { from } = new MailComposer({ from: adresse }).compile().getEnvelope();
  if (from === adresse.slice(0, at + 1) + nue.domaine && !hidesSecret(from))
    return from;
}

// #1286. Une seule donnée sort du coffre pour la carte privée. L'accès
// lui-même reste dans le transport et sera relu pour l'écriture.
export async function expediteurPourCarte(personne: string): Promise<string> {
  try {
    const { adresse } = await accesPourAppel(personne);
    const from = expediteurEffectif(adresse);
    if (from) return from;
  } catch (error) {
    if (error instanceof Arret)
      throw new PluginRefusedError(error.message, null);
  }
  throw new PluginRefusedError(
    "L'adresse d'expédition n'est pas vérifiable. Rien n'a été enregistré ni envoyé.",
    null,
  );
}

export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
): Promise<McpCallResult> {
  // Seul le connecteur sait si le refus précède la remise au transport.
  let avantSmtp = toolName === "send_mail";
  try {
    const configuration = configurationOuRefus(environment);
    if (!TOOLS.some((tool) => tool.name === toolName))
      return {
        text: `The mailbox has no tool called ${toolName}.`,
        isError: true,
        truncated: false,
      };
    // La personne de la session, et elle seule : aucun argument ne nomme une boîte.
    const personne = connection.actorId?.trim();
    if (!personne)
      refuser(
        `La messagerie s'ouvre au nom de la personne qui parle au collègue IA, et cet appel n'est attribué à personne. ${RIEN}`,
      );
    // Un appel annulé pendant qu'il attendait son tour dans le tour du collègue IA ne part pas (#317).
    const signal = connection.signal;
    if (signal?.aborted) return messagerieAnnulee();
    // Les arguments d'une écriture d'abord : un appel refusé ne lit pas le coffre.
    if (toolName === "send_mail" || toolName === "create_draft")
      redactionDansLOrganisation(args, configuration, toolName);
    const acces = await accesPourAppel(personne as string);
    // Même objet que celui utilisé pour le From, avant toute ouverture réseau.
    if (
      connection.mailSender !== undefined &&
      connection.mailSender !== expediteurEffectif(acces.adresse)
    )
      return refuser(
        "L'adresse d'expédition a changé. Rien n'a été enregistré ni envoyé. Demandez une nouvelle proposition.",
      );
    // #2169 : une réponse, relue avant tout envoi. Un échec ici est un refus : rien n'est parti.
    const origine =
      toolName === "send_mail" || toolName === "create_draft"
        ? await origineDeLaCarte(configuration, acces, personne as string, args)
        : null;
    // Arrêté pendant cette relecture : rien ne part.
    if (signal?.aborted)
      return withMail(
        messagerieAnnulee(),
        toolName === "send_mail" ? notSentMail() : undefined,
      );
    try {
      // Un message lu en entier prend sa place dans la file des lectures (#299) avant d'ouvrir la
      // boîte, et la garde jusqu'à la fin de l'appel ; annulé, il la rend (#317).
      if (LECTURES_ENTIERES.has(toolName)) {
        const lue = await lectures(
          personne as string,
          () => {
            if (toolName === "read_mail")
              return readMail(configuration, acces, args, signal);
            // La lecture d'un PDF passe par la voie de cette personne, et d'elle seule (`PDF_LIMITS`).
            if (toolName === "read_attachment")
              return readAttachment(
                configuration,
                acces,
                args,
                personne as string,
                signal,
              );
            return summarizeMail(configuration, acces, args, signal);
          },
          signal,
        );
        if ("lu" in lue) return lue.lu;
        return "annulee" in lue ? messagerieAnnulee() : lectureOccupee(lue);
      }
      // Les autres outils IMAP : deux connexions à la fois par personne, à part des lectures (#317).
      if (AUTRES_OUTILS_IMAP.has(toolName)) {
        const faite = await connexions(
          personne as string,
          () => {
            if (toolName === "list_folders")
              return listFolders(configuration, acces);
            if (toolName === "search_mail")
              return searchMail(configuration, acces, args);
            if (toolName === "create_draft")
              return createDraft(configuration, acces, args, origine);
            return moveMail(configuration, acces, args);
          },
          signal,
        );
        if ("fait" in faite) return faite.fait;
        return "annulee" in faite ? messagerieAnnulee() : lectureOccupee(faite);
      }
      avantSmtp = false;
      return await sendMail(
        configuration,
        acces,
        args,
        personne as string,
        origine,
      );
    } catch (error) {
      if (error instanceof Arret) throw error;
      // Une lecture arrêtée parce que l'appel est annulé : sa connexion fermée la fait échouer.
      if (signal?.aborted && LECTURES_ENTIERES.has(toolName))
        return messagerieAnnulee();
      return echec(error, toolName);
    }
  } catch (error) {
    if (error instanceof Arret) {
      if (error.refus)
        throw withMail(
          new PluginRefusedError(error.message, null),
          avantSmtp ? notSentMail() : undefined,
        );
      return { text: error.message, isError: true, truncated: false };
    }
    throw error;
  }
}
