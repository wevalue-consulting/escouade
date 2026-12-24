// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#596) : ce que partagent les tests de ce que tient une lecture de message
 * (`messagerie-lectures.test.ts`) et la mesure de sa mémoire, que ce fichier fait lui-même quand il
 * est lancé dans un processus à part.
 *
 * POURQUOI UN PROCESSUS À PART. La mémoire hors du tas (`process.memoryUsage().external`) est celle
 * du processus entier. Mesurée dans le processus des tests, elle comptait aussi ce que les autres
 * fichiers de la même part laissaient en route : jusqu'à 9,6 Mo d'écart dans `tests (part 4 sur 4)`
 * (PR 640). Ici, le processus ne fait rien d'autre que ces analyses : la mesure ne dépend plus que
 * d'elles. Elle voit ce que le suivi objet par objet du test ne peut pas voir : une copie d'un morceau
 * ou une chaîne qui en est décodée, gardées à côté, sont d'autres objets (revue de la PR 989).
 *
 * Lancé (`import.meta.main`) avec une lecture en argument ({@link LECTURES}), il fait une analyse de
 * mise en route (le témoin qui ne garde rien), puis UNE analyse de cette lecture, qu'il mesure, et
 * écrit sur sa sortie une ligne JSON : ce qu'elle tient, hors du tas et dans le tas JavaScript
 * ({@link Tenu}), en octets. Une seule mesure par
 * processus : dans un même processus, ce qu'une analyse tenait n'était pas toujours lâché quand la
 * suivante prenait son point de départ (la pièce gardée de 1 Mo, les 20 Mo du témoin qui garde tout,
 * retrouvés ou non d'un essai à l'autre), et l'écart passait à la mesure suivante.
 *
 * Escouade (#1009) : trois choses que ces mesures ne voyaient pas.
 * - {@link OUTILS} : les mêmes lectures par le vrai `callTool`, donc par `messageDe`. Un message
 *   rassemblé AVANT `lireSource` échappait à une mesure qui appelle `lireSource`.
 * - Le tas JavaScript (`heapUsed`), à côté de la mémoire hors du tas : une donnée gardée en tableau de
 *   nombres ne vit que là.
 * - {@link RESTES} : ce qui reste une fois plusieurs lectures finies. Un cache du module, qui
 *   garde la pièce lue d'une lecture à l'autre, ne se voit pas pendant une seule analyse.
 */

import { pipeline, Readable } from "node:stream";
import { ImapFlow } from "imapflow";
import { MailParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import { credentialPlace, encryptSecret } from "../../src/credentials";
import { callTool, lireSource } from "../../src/plugins/messagerie";
import { installerCoffreMessagerie } from "../../src/plugins/messagerie-coffre";

/**
 * La taille de `fin.bin`, la dernière pièce de chaque message de ces mesures. mailparser passe la
 * source à son découpeur par blocs d'au moins 64 Kio (`ChunkedPassthrough` de mailsplit), et tient le
 * dernier bloc incomplet jusqu'à la suite : la limite qui finit la dernière grosse pièce doit être
 * suivie de plus d'un bloc pour être lue avant que la source ne finisse. Encodée en base64, `fin.bin`
 * en fait un peu plus de deux.
 */
export const TAILLE_DE_LA_FIN = 100_000;

/**
 * Un message à `nombre` pièces binaires de `taille` octets chacune, puis `fin.bin`, de
 * {@link TAILLE_DE_LA_FIN} octets.
 */
export async function messageAPiecesDe(
  taille: number,
  nombre = 1,
): Promise<Buffer> {
  const contenu = Buffer.alloc(taille);
  for (let rang = 0; rang < taille; rang += 4093) contenu[rang] = rang % 251;
  return new MailComposer({
    from: "Bob Martin <bob@ministere.test>",
    to: "lectures@ministere.test",
    subject: "Archive",
    text: "L'archive, ci-jointe.",
    attachments: [
      ...Array.from({ length: nombre }, (_, rang) => ({
        filename: `archive-${rang + 1}.bin`,
        content: contenu,
        contentType: "application/zip",
      })),
      {
        filename: "fin.bin",
        content: Buffer.alloc(TAILLE_DE_LA_FIN, 9),
        contentType: "application/zip",
      },
    ],
  })
    .compile()
    .build();
}

/**
 * Une analyse témoin, écrite ici et pas dans le code vérifié (#389) : mailparser avec les mêmes
 * options que `analyser`, la source reçue en flux, chaque pièce lue en flux puis lâchée. Celle qui
 * ne garde rien montre ce que mailparser tient de lui-même. Celle qui garde tout (#596) tient,
 * jusqu'à la fin de l'analyse, chaque morceau de la source, chaque morceau de chaque pièce et chaque
 * pièce rassemblée : ce que ferait un code qui garde tout le corps du message.
 */
export function analyseTemoin(
  source: Readable,
  garderTout: boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const analyseur = new MailParser({
      skipImageLinks: true,
      skipTextLinks: true,
      skipTextToHtml: true,
      checksumAlgo: false,
    });
    const tenus: Buffer[] = [];
    analyseur.on("error", reject);
    let enLecture = false;
    const lire = (): void => {
      enLecture = true;
      const donnee = analyseur.read() as
        | { type: "text" }
        | {
            type: "attachment";
            content: NodeJS.ReadableStream;
            release?: (() => void) | null;
          }
        | null;
      if (donnee === null) {
        enLecture = false;
        return;
      }
      if (donnee.type === "text") {
        lire();
        return;
      }
      const morceaux: Buffer[] = [];
      donnee.content.on("data", (morceau: Buffer) => {
        if (garderTout) morceaux.push(morceau);
      });
      donnee.content.once("end", () => {
        if (garderTout) tenus.push(...morceaux, Buffer.concat(morceaux));
        donnee.release?.();
        lire();
      });
    };
    analyseur.on("readable", () => {
      if (!enLecture) lire();
    });
    analyseur.on("end", () => resolve());
    if (garderTout)
      source.on("data", (morceau: Buffer) => {
        tenus.push(morceau);
      });
    pipeline(source, analyseur, (erreur) => {
      if (erreur) reject(erreur);
    });
  });
}

/** La taille de chaque grosse pièce du message mesuré dans le processus à part. */
export const TAILLE_MESUREE = 1_000_000;
/**
 * Le nombre de grosses pièces du message mesuré dans le processus à part. Six (#1009) : encodé en
 * base64, le message passe sous la limite de 10 Mo, au-delà de laquelle les outils ne le lisent pas.
 */
export const PIECES_MESUREES = 6;
/** Les lectures que le processus à part sait mesurer, chacune par son nom en argument. */
export const LECTURES = [
  "témoin",
  "témoin qui garde tout",
  "liste",
  "pièce lue",
  "read_mail",
  "read_attachment",
] as const;
export type Lecture = (typeof LECTURES)[number];

/** Les lectures qui passent par l'outil que le collègue IA appelle (#1009), et ses arguments. */
const OUTILS: Partial<Record<Lecture, Record<string, unknown>>> = {
  read_mail: { uid: 1 },
  read_attachment: { uid: 1, attachment: 1 },
};

/**
 * Ce qui reste après plusieurs lectures finies, par son nom en argument (#1009) : celles de
 * `read_attachment`, et autant d'analyses témoins, qui ne gardent rien. Le code que bun compile à mesure
 * compte aussi, et il en reste autant des deux côtés : seul l'écart dit ce que le code garde.
 */
export const RESTES = ["reste du témoin", "reste de read_attachment"] as const;
export type Reste = (typeof RESTES)[number];

/** Ce qu'une lecture tient, en octets : hors du tas (`external`) et dans le tas JavaScript. */
export type Tenu = { horsDuTas: number; dansLeTas: number };

/**
 * La mémoire du processus une fois le ramasse-miettes passé. Ce qui vient d'être lâché n'est pas
 * toujours rendu au premier passage, surtout quand la machine est chargée (#1009 : une mesure sur
 * trente dépassait sa borne d'une pièce) : elle est lue plusieurs fois, et le moins est retenu. Ce que
 * le code garde, aucun passage ne le rend.
 */
async function memoire(): Promise<Tenu> {
  const vus: Tenu[] = [];
  for (let passage = 0; passage < 10; passage++) {
    await Bun.sleep(10);
    Bun.gc(true);
    const { external, heapUsed } = process.memoryUsage();
    vus.push({ horsDuTas: external, dansLeTas: heapUsed });
  }
  return {
    horsDuTas: Math.min(...vus.map((vu) => vu.horsDuTas)),
    dansLeTas: Math.min(...vus.map((vu) => vu.dansLeTas)),
  };
}
const ecart = (apres: Tenu, avant: Tenu): Tenu => ({
  horsDuTas: apres.horsDuTas - avant.horsDuTas,
  dansLeTas: apres.dansLeTas - avant.dansLeTas,
});

const PERSONNE = "lectures-memoire";

/**
 * La boîte de cette personne, servie par un client IMAP dont seules les réponses sont fausses : pas de
 * serveur ici, il tiendrait lui-même le message. `callTool`, sa file, `messageDe` et `lireSource` sont
 * les vrais.
 */
async function boiteFactice(message: () => Buffer): Promise<void> {
  const cle = Buffer.alloc(32).toString("base64");
  const scelle = await encryptSecret(
    cle,
    JSON.stringify({
      adresse: "lectures@ministere.test",
      identifiant: "lectures",
      motDePasse: "x",
    }),
    credentialPlace("boite"),
  );
  installerCoffreMessagerie({
    encryptionKey: cle,
    store: {
      findLiveByKey: async () => ({ id: "boite" }) as never,
      readSecret: async () => ({ encryptedValue: scelle, revokedAt: null }),
    },
  });
  Object.assign(ImapFlow.prototype, {
    connect: async () => undefined,
    logout: async () => undefined,
    close: () => undefined,
    mailboxOpen: async () => undefined,
    fetchOne: async () => ({ uid: 1, size: message().length }),
    download: async () => ({ content: enFlux(message()) }),
  });
}

/** Un appel de l'outil, comme le serveur le fait. Un outil qui n'a rien lu fait échouer la mesure. */
async function parLOutil(
  nom: string,
  args: Record<string, unknown>,
): Promise<string> {
  const { text } = await callTool(
    { url: "builtin://messagerie", actorId: PERSONNE },
    nom,
    args,
    {
      MESSAGERIE_IMAP_URL: "imap://127.0.0.1:1143",
      MESSAGERIE_SMTP_URL: "smtp://127.0.0.1:1025",
      MESSAGERIE_DOMAINES: "ministere.test",
      MCP_ALLOWED_HOSTS: "127.0.0.1",
    },
  );
  if (!/(archive-\d+|fin)\.bin/.test(text))
    throw new Error(`${nom} n'a pas lu le message : ${text.slice(0, 300)}`);
  return text;
}

/** La source donnée en flux, par blocs de 64 Kio : des vues du message, qui n'allouent rien. */
function enFlux(brut: Buffer): Readable {
  const blocs: Buffer[] = [];
  for (let debut = 0; debut < brut.length; debut += 64 * 1024)
    blocs.push(brut.subarray(debut, debut + 64 * 1024));
  return Readable.from(blocs, { objectMode: false });
}

/**
 * Escouade (#1009) : ce qui reste une fois lues, l'une après l'autre par l'outil, chacune des
 * {@link PIECES_MESUREES} pièces, et chaque lecture finie ; ou autant d'analyses témoins.
 */
async function mesurerLeReste(reste: Reste): Promise<Tenu> {
  const brut = await messageAPiecesDe(TAILLE_MESUREE, PIECES_MESUREES);
  await boiteFactice(() => brut);
  const lire = async (attachment: number) => {
    if (reste === "reste du témoin") await analyseTemoin(enFlux(brut), false);
    else await parLOutil("read_attachment", { uid: 1, attachment });
  };
  // La mise en route : ce que le module et mailparser ne construisent qu'une fois. `fin.bin`, la plus
  // petite pièce.
  await lire(PIECES_MESUREES + 1);
  const avant = await memoire();
  for (let piece = 1; piece <= PIECES_MESUREES; piece++) await lire(piece);
  return ecart(await memoire(), avant);
}

/**
 * La mesure, dans ce processus seulement : ce que l'analyse du message par `lecture` tient, hors du tas
 * et dedans, à la fin de sa dernière grosse pièce, le ramasse-miettes forcé, au-delà de ce qu'il y avait
 * avant elle. L'analyse est alors encore en cours (`fin.bin` suit) : mailparser garde chaque pièce
 * passée, et ce que le code y a attaché. Une analyse qui ne rend pas toutes ses pièces rend `null`.
 */
async function mesurer(lecture: Lecture): Promise<Tenu | null> {
  const brut = await messageAPiecesDe(TAILLE_MESUREE, PIECES_MESUREES);
  const petit = await messageAPiecesDe(1_000);
  let servi = petit;
  await boiteFactice(() => servi);
  const prototype = MailParser.prototype as {
    read: (...a: unknown[]) => unknown;
  };
  const lireReel = prototype.read;
  let finies = 0;
  let aLaFin: Tenu | null = null;
  // Remplacé à la main : ce processus ne fait que ces analyses, et un espion garderait ce qu'il voit.
  prototype.read = function (this: object, ...args: unknown[]) {
    const donnee = lireReel.apply(this, args) as {
      type?: string;
      release?: (() => void) | null;
    } | null;
    const liberer = donnee?.type === "attachment" ? donnee.release : null;
    if (donnee && liberer)
      donnee.release = () => {
        finies += 1;
        if (finies !== PIECES_MESUREES) {
          liberer();
          return;
        }
        // L'analyse attend qu'on lui rende la pièce : rien n'avance pendant la mesure.
        void memoire().then((lue) => {
          aLaFin = lue;
          liberer();
        });
      };
    return donnee;
  };
  const une = async (lue: Lecture) => {
    finies = 0;
    aLaFin = null;
    // Un tour de la boucle d'événements avant le point de départ : l'analyse d'avant n'est lâchée
    // qu'après sa promesse (la fin du `pipeline`).
    const avant = await memoire();
    const outil = OUTILS[lue];
    if (outil) await parLOutil(lue, outil);
    else if (lue === "témoin" || lue === "témoin qui garde tout")
      await analyseTemoin(enFlux(brut), lue === "témoin qui garde tout");
    else await lireSource(enFlux(brut), lue === "pièce lue" ? 1 : undefined);
    return finies === PIECES_MESUREES + 1 && aLaFin
      ? ecart(aLaFin, avant)
      : null;
  };
  // La mise en route ne garde rien : elle ne laisse rien à lâcher pendant la mesure.
  await une("témoin");
  // Un outil construit aussi sa file, son client et son coffre : sur un petit message (#1009).
  if (OUTILS[lecture]) await parLOutil(lecture, OUTILS[lecture]);
  servi = brut;
  return une(lecture);
}

if (import.meta.main) {
  const lecture = process.argv[2] as Lecture | Reste;
  const estUnReste = (nom: string): nom is Reste =>
    (RESTES as readonly string[]).includes(nom);
  if (!estUnReste(lecture) && !LECTURES.includes(lecture)) {
    console.error(`lecture inconnue : ${process.argv[2]}`);
    process.exit(2);
  }
  const mesure = estUnReste(lecture)
    ? await mesurerLeReste(lecture)
    : await mesurer(lecture);
  // Une mesure qui n'en est pas une fait échouer le processus, pas passer une borne.
  if (!mesure) {
    console.error(
      `« ${lecture} » : l'analyse n'a pas rendu ses ${PIECES_MESUREES + 1} pièces, rien n'est mesuré`,
    );
    process.exit(1);
  }
  console.log(JSON.stringify(mesure));
}
