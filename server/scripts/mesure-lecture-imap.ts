// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/// <reference path="../tests/support/hoodiecrow-imap.d.ts" />
/**
 * Mesure d'une lecture de message de la messagerie (#404, suite de la PR 401) : le pic de mémoire
 * résidente et le temps de `read_mail` et de `read_attachment`, par le vrai `callTool`, contre la
 * messagerie de test (hoodiecrow) lancée dans un AUTRE processus, pour que ses propres allocations
 * ne comptent pas.
 *
 *   cd server && bun scripts/mesure-lecture-imap.ts
 *
 * La méthode de la PR 401 : un processus neuf par mesure, cinq par cas, la médiane du pic de mémoire
 * résidente (`process.resourceUsage().maxRSS`, après moins avant la lecture). Avant la mesure, le
 * processus lit une fois un petit message, pour charger le code d'imapflow et de mailparser.
 *
 * Trois messages de 9,6 à 9,9 Mo, la forme de la PR 401 : une pièce de 7 Mo, trois de 2,4 Mo, huit
 * de 0,9 Mo, en binaire (encodées en base64). `read_attachment` lit la pièce 1 : elle n'est ni un
 * PDF ni un texte, son refus vient après l'analyse du message, sans lancer la lecture des PDF.
 *
 * LA LATENCE. Sur la boucle locale, un aller-retour ne coûte rien : le temps ne dirait pas ce que
 * coûtent les morceaux de `download`. Le processus de la messagerie ouvre donc aussi, pour chaque
 * latence demandée, un relais TCP qui retarde chaque paquet de la moitié de cette latence, dans
 * chaque sens : un aller-retour en coûte la latence entière, le débit reste celui de la boucle.
 *
 * Réglages par variables :
 *  - `PASSAGES` (5) : processus par cas ;
 *  - `LATENCES` (« 0,10,50 ») : allers-retours simulés, en millisecondes. La mémoire ne se mesure
 *    qu'à la première ; les autres ne mesurent que le temps de `read_mail` ;
 *  - `MORCEAUX` (vide) : tailles de morceau à imposer à `download` d'imapflow, en octets, séparées
 *    par des virgules (« 65536,262144,1048576 ») ; vide, le code tel qu'il est.
 */
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { createInterface } from "node:readline";

const ROLE = process.argv[2] ?? "orchestre";
const DOMAINE = "ministere.test";
const IDENTIFIANT = `alice@${DOMAINE}`;
const MOT_DE_PASSE = "mot-de-passe-factice-de-mesure";

/** Les formes mesurées : le nombre de pièces et la taille de chacune, en octets. */
const FORMES = [
  { nom: "1 × 7 Mo", pieces: 1, taille: 7_000_000 },
  { nom: "3 × 2,4 Mo", pieces: 3, taille: 2_400_000 },
  { nom: "8 × 0,9 Mo", pieces: 8, taille: 900_000 },
] as const;

/** Un contenu binaire qui ne se répète pas d'une ligne à l'autre. */
function binaire(taille: number, graine: number): Buffer {
  const contenu = Buffer.alloc(taille);
  let x = graine * 2654435761 || 1;
  for (let rang = 0; rang < taille; rang++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    contenu[rang] = x & 0xff;
  }
  return contenu;
}

async function serveur() {
  const { default: hoodiecrow } = await import("hoodiecrow-imap");
  const { default: MailComposer } = await import(
    "nodemailer/lib/mail-composer"
  );
  const latences = (process.env.LATENCES ?? "0,10,50")
    .split(",")
    .map(Number)
    .filter((latence) => Number.isFinite(latence) && latence > 0);
  const messages: string[] = [];
  for (const [rang, forme] of FORMES.entries()) {
    const brut = await new MailComposer({
      from: `Bob Martin <bob@${DOMAINE}>`,
      to: IDENTIFIANT,
      subject: `Mesure ${forme.nom}`,
      text: "Les pièces de la mesure, ci-jointes.",
      attachments: Array.from({ length: forme.pieces }, (_, piece) => ({
        filename: `piece-${piece + 1}.bin`,
        content: binaire(forme.taille, rang * 16 + piece + 1),
        contentType: "application/octet-stream",
      })),
    })
      .compile()
      .build();
    messages.push(brut.toString("binary"));
  }
  // Le petit message de la mise en route.
  messages.push(
    `From: bob@${DOMAINE}\r\nTo: ${IDENTIFIANT}\r\nSubject: Mise en route\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBonjour.`,
  );
  const imap = hoodiecrow({
    plugins: [
      "ID",
      "ENABLE",
      "UNSELECT",
      "NAMESPACE",
      "UIDPLUS",
      "LITERALPLUS",
    ],
    users: { [IDENTIFIANT]: { password: MOT_DE_PASSE } },
    storage: {
      INBOX: { messages: messages.map((raw) => ({ raw, flags: [] })) },
    },
  });
  await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
  const port = imap.address().port as number;
  const relais: Record<string, number> = { "0": port };
  for (const latence of latences) {
    const demi = latence / 2;
    // Chaque paquet part `demi` ms après son arrivée, dans l'ordre : les minuteries de même délai
    // se déclenchent dans l'ordre où elles sont posées.
    const retarde = (de: net.Socket, vers: net.Socket) => {
      de.on("data", (paquet) => {
        setTimeout(() => {
          if (!vers.destroyed) vers.write(paquet);
        }, demi);
      });
      de.on("end", () => setTimeout(() => vers.end(), demi));
      de.on("error", () => vers.destroy());
    };
    const serveurRelais = net.createServer((client) => {
      const amont = net.connect(port, "127.0.0.1");
      retarde(client, amont);
      retarde(amont, client);
    });
    await new Promise<void>((resolve) =>
      serveurRelais.listen(0, "127.0.0.1", resolve),
    );
    const adresse = serveurRelais.address() as net.AddressInfo;
    relais[String(latence)] = adresse.port;
  }
  const tailles = messages.map((raw) => raw.length);
  process.stdout.write(`${JSON.stringify({ relais, tailles })}\n`);
  // Jusqu'à ce que l'orchestre ferme l'entrée.
  process.stdin.resume();
  process.stdin.on("end", () => process.exit(0));
}

async function client() {
  const { ImapFlow } = await import("imapflow");
  const { credentialPlace, encryptSecret } = await import("../src/credentials");
  const { callTool } = await import("../src/plugins/messagerie");
  const { installerCoffreMessagerie } = await import(
    "../src/plugins/messagerie-coffre"
  );
  const port = Number(process.env.MESURE_PORT);
  const outil = process.env.MESURE_OUTIL ?? "read_mail";
  const uid = Number(process.env.MESURE_UID ?? 1);
  const morceau = Number(process.env.MESURE_MORCEAU ?? 0);

  // Les demandes de la source, comptées : une par aller-retour de la lecture.
  let demandesDeSource = 0;
  let plusGrandeDemande = 0;
  const fetchOne = ImapFlow.prototype.fetchOne;
  ImapFlow.prototype.fetchOne = function (
    this: InstanceType<typeof ImapFlow>,
    ...args: Parameters<typeof fetchOne>
  ) {
    const source = (args[1] as { source?: unknown } | undefined)?.source;
    if (source) {
      demandesDeSource++;
      const longueur =
        typeof source === "object" && source !== null
          ? Number((source as { maxLength?: number }).maxLength ?? Infinity)
          : Infinity;
      plusGrandeDemande = Math.max(plusGrandeDemande, longueur);
    }
    return fetchOne.apply(this, args);
  } as typeof fetchOne;
  if (morceau > 0) {
    const download = ImapFlow.prototype.download;
    ImapFlow.prototype.download = function (
      this: InstanceType<typeof ImapFlow>,
      range: Parameters<typeof download>[0],
      part: Parameters<typeof download>[1],
      options: Parameters<typeof download>[2],
    ) {
      return download.call(this, range, part, {
        ...options,
        chunkSize: morceau,
      });
    } as typeof download;
  }

  const cle = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const chiffre = await encryptSecret(
    cle,
    JSON.stringify({
      identifiant: IDENTIFIANT,
      motDePasse: MOT_DE_PASSE,
      adresse: IDENTIFIANT,
    }),
    credentialPlace("mesure"),
  );
  installerCoffreMessagerie({
    encryptionKey: cle,
    store: {
      findLiveByKey: async () => ({ id: "mesure" }) as never,
      readSecret: async () => ({ encryptedValue: chiffre, revokedAt: null }),
    },
  });
  const environnement = {
    MESSAGERIE_IMAP_URL: `imap://127.0.0.1:${port}`,
    MESSAGERIE_SMTP_URL: "smtp://127.0.0.1:1",
    MESSAGERIE_DOMAINES: DOMAINE,
    MCP_ALLOWED_HOSTS: "127.0.0.1",
  };
  const appel = (nom: string, args: Record<string, unknown>) =>
    callTool(
      { url: "builtin://messagerie", actorId: "mesure" },
      nom,
      args,
      environnement,
    );

  // La mise en route : le petit message, par le même outil.
  const miseEnRoute = await appel(outil, {
    uid: FORMES.length + 1,
    ...(outil === "read_attachment" ? { attachment: 1 } : {}),
  });
  if (outil === "read_mail" && miseEnRoute.isError)
    throw new Error(`mise en route : ${miseEnRoute.text}`);
  demandesDeSource = 0;
  plusGrandeDemande = 0;
  Bun.gc(true);
  const avant = process.resourceUsage().maxRSS;
  const debut = performance.now();
  const lu = await appel(outil, {
    uid,
    ...(outil === "read_attachment" ? { attachment: 1 } : {}),
  });
  const ms = performance.now() - debut;
  const apres = process.resourceUsage().maxRSS;
  // Le contrôle : la lecture a bien eu lieu, avec la liste des pièces.
  const attendu =
    outil === "read_mail" ? "Attachments (read_attachment" : "piece-1.bin";
  if (!lu.text.includes(attendu))
    throw new Error(`lecture manquée : ${lu.text.slice(0, 300)}`);
  process.stdout.write(
    `${JSON.stringify({
      mo: (apres - avant) / 1024,
      ms,
      demandesDeSource,
      plusGrandeDemande,
    })}\n`,
  );
  process.exit(0);
}

const mediane = (valeurs: number[]) => {
  const triees = [...valeurs].sort((a, b) => a - b);
  return triees[Math.floor(triees.length / 2)] ?? Number.NaN;
};

async function orchestre() {
  const passages = Number(process.env.PASSAGES ?? 5);
  const morceaux = (process.env.MORCEAUX ?? "")
    .split(",")
    .filter(Boolean)
    .map(Number);
  const chemins = morceaux.length > 0 ? morceaux : [0];
  const messagerie = spawn("bun", [import.meta.path, "serveur"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
  });
  const premiere = await new Promise<string>((resolve) => {
    createInterface({ input: messagerie.stdout as NodeJS.ReadableStream }).once(
      "line",
      resolve,
    );
  });
  const { relais, tailles } = JSON.parse(premiere) as {
    relais: Record<string, number>;
    tailles: number[];
  };
  console.log(
    `messages : ${tailles
      .slice(0, FORMES.length)
      .map(
        (taille, rang) =>
          `${FORMES[rang]?.nom} ${(taille / 1e6).toFixed(2)} Mo`,
      )
      .join(", ")}`,
  );
  const mesurer = (env: Record<string, string>) => {
    const sortie = spawnSync("bun", [import.meta.path, "client"], {
      env: { ...process.env, ...env },
      encoding: "utf8",
      timeout: 300_000,
    });
    const ligne = sortie.stdout.trim().split("\n").at(-1) ?? "";
    try {
      return JSON.parse(ligne) as {
        mo: number;
        ms: number;
        demandesDeSource: number;
        plusGrandeDemande: number;
      };
    } catch {
      throw new Error(`mesure manquée : ${sortie.stdout}\n${sortie.stderr}`);
    }
  };
  try {
    for (const morceau of chemins) {
      const chemin =
        morceau > 0 ? `morceaux de ${morceau / 1024} Ko` : "le code";
      // La mémoire et le temps, sans latence, pour chaque forme et les deux outils.
      for (const outil of ["read_mail", "read_attachment"]) {
        for (const [rang, forme] of FORMES.entries()) {
          const mesures = Array.from({ length: passages }, () =>
            mesurer({
              MESURE_PORT: String(relais["0"]),
              MESURE_OUTIL: outil,
              MESURE_UID: String(rang + 1),
              MESURE_MORCEAU: String(morceau),
            }),
          );
          console.log(
            `${chemin} | ${outil} | ${forme.nom} | ${mediane(mesures.map((m) => m.mo)).toFixed(1)} Mo | ${mediane(mesures.map((m) => m.ms)).toFixed(0)} ms | ${mesures[0]?.demandesDeSource} demande(s) de source, ${mesures[0]?.plusGrandeDemande ? `${mesures[0].plusGrandeDemande} octets au plus` : "la source entière"} | Mo : ${mesures.map((m) => m.mo.toFixed(1)).join(" ")}`,
          );
        }
      }
      // Le temps de `read_mail` sous latence, sur la première forme.
      for (const [latence, port] of Object.entries(relais)) {
        if (latence === "0") continue;
        const mesures = Array.from({ length: passages }, () =>
          mesurer({
            MESURE_PORT: String(port),
            MESURE_OUTIL: "read_mail",
            MESURE_UID: "1",
            MESURE_MORCEAU: String(morceau),
          }),
        );
        console.log(
          `${chemin} | read_mail | ${FORMES[0].nom} | aller-retour de ${latence} ms | ${mediane(mesures.map((m) => m.ms)).toFixed(0)} ms | ${mesures[0]?.demandesDeSource} demande(s) de source`,
        );
      }
    }
  } finally {
    messagerie.stdin?.end();
  }
}

if (ROLE === "serveur") await serveur();
else if (ROLE === "client") await client();
else await orchestre();
