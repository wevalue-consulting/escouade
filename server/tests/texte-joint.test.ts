// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1403) : un fichier texte JOINT, une transcription de réunion surtout, se relit à partir
 * d'une ligne, par l'outil `read_attached_text` qu'un tour reçoit quand ses messages nomment une
 * pièce jointe.
 *
 * Tout passe par ce qui tourne en production, sauf le modèle : la vraie route d'envoi
 * (`createChannelAttachmentRoutes`), le vrai chargeur du tour (`loadActorAttachment`, donc
 * `loadAttachmentForTurn` et son contrôle d'accès), `buildAgents` et l'outil tel que le collègue IA le
 * reçoit. `BuiltInAgent.run` est remplacé : ce que le modèle aurait reçu (les messages, les outils)
 * est relevé, et l'outil est appelé comme le modèle l'appellerait. La base de test est requise
 * (`TEST_DATABASE_URL`). Le patron est celui de `classeur-joint.test.ts` (#1316).
 *
 * Les transcriptions sont fictives : un comité de deux heures, un passage toutes les six secondes,
 * soit 1 200 passages et plus de 120 000 caractères, au format SubRip et au format WebVTT.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAgentInput } from "@ag-ui/client";
import { BuiltInAgent } from "@copilotkit/runtime/v2";
import { MAX_EXTRACTED_CHARACTERS } from "@openbot/shared/attachments";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { EMPTY } from "rxjs";
import type { AppVariables } from "../src/auth/guards";
import {
  createChannelAttachmentRoutes,
  loadActorAttachment,
} from "../src/channels/attachments";
import { NOTE_EXPORT_TRANSCRIPTS } from "../src/channels/export-transcripts";
import {
  NOTE_REPERES_SRT,
  NOTE_REPERES_VTT,
} from "../src/channels/reperes-transcription";
import {
  ATTACHED_TEXT_READ_CHARACTERS,
  attachedLines,
  attachedTextCut,
  READ_ATTACHED_TEXT,
} from "../src/channels/texte-joint";
import { buildAgents, type LoadAttachment } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  channelThreads,
  users,
} from "../src/db/schema";
import { proactiveInitiator } from "../src/proactive/initiator";
import { isMarkedUntrusted } from "../src/untrusted-content";
import { CLASSEUR_579 } from "./fixtures/classeur-579";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { sansLeJour } from "./support/sans-le-jour";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `texte-joint-${randomUUID()}`;
const createdChannelIds: string[] = [];
const createdUserIds: string[] = [];

afterAll(async () => {
  for (const id of createdChannelIds.splice(0)) {
    await database.delete(attachments).where(eq(attachments.channelId, id));
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, id));
  }
  await database.$client.close();
});

async function person(): Promise<string> {
  const userId = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@example.test` });
  createdUserIds.push(userId);
  return userId;
}

/** Un sujet de cette personne, avec son fil, comme `makeChannel` les écrit. */
async function subject(
  userId: string,
): Promise<{ channelId: string; threadId: string }> {
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database.insert(channels).values({
    id: channelId,
    name: "Comité",
    description: "Comité des mobilités.",
  });
  createdChannelIds.push(channelId);
  await database.insert(channelMemberships).values({ channelId, userId });
  const threadId = `${prefix}-thread-${randomUUID()}`;
  await database.insert(channelThreads).values({ channelId, userId, threadId });
  return { channelId, threadId };
}

function signedInAs(
  userId: string,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role: "user",
    });
    await next();
  };
}

/** Joint par la vraie route d'envoi : l'identifiant de la pièce. */
async function joindre(
  userId: string,
  channelId: string,
  bytes: Uint8Array | string,
  name: string,
  type?: string,
): Promise<string> {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/",
    createChannelAttachmentRoutes(database, signedInAs(userId)),
  );
  const body = new FormData();
  body.set(
    "file",
    new File(
      [typeof bytes === "string" ? bytes : new Uint8Array(bytes)],
      name,
      type === undefined ? undefined : { type },
    ),
  );
  body.set("uploadGroup", randomUUID());
  const response = await routes.request(
    `http://test/${channelId}/attachments`,
    { method: "POST", body },
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** Un message de la personne qui porte une pièce jointe, comme le composeur l'envoie. */
const portant = (
  messageId: string,
  attachmentId: string,
  filename: string,
) => ({
  id: messageId,
  role: "user" as const,
  content: [
    {
      type: "document",
      source: { type: "url", value: `/api/attachments/${attachmentId}` },
      metadata: { attachmentId, filename },
    },
    { type: "text", text: "Voici la transcription du comité." },
  ],
});

/** Une pièce jointe plus ancienne, puis une question sans pièce : la pièce est dans l'historique. */
const plusTot = (attachmentId: string, filename: string) => [
  portant("m1", attachmentId, filename),
  { id: "m2", role: "assistant" as const, content: "Je l'ai." },
  { id: "m3", role: "user" as const, content: "Lis la suite." },
];

const assistant = {
  id: "general-assistant",
  name: "General Assistant",
  type: "built_in" as const,
  systemPrompt: "Be helpful.",
};
const model = { provider: "openai" as const, defaultModel: "gpt-5.6-terra" };

type OutilVu = {
  name: string;
  execute: (args: unknown, execution?: unknown) => Promise<string>;
};
type TourVu = {
  messages: RunAgentInput["messages"];
  outils: OutilVu[];
  /** L'outil qui relit un fichier texte joint, tel que le modèle l'appellerait. */
  relire: (args: Record<string, unknown>) => Promise<string>;
};

/**
 * Un tour d'un collègue IA intégré, pour cette personne, dans ce fil, avec ces messages : ce que le
 * modèle aurait reçu.
 */
async function tour(
  load: LoadAttachment,
  threadId: string,
  messages: unknown[],
  initiator?: AuditInitiator,
): Promise<TourVu> {
  const agents = await buildAgents(
    [assistant],
    model,
    "openai-secret",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    initiator,
    load,
  );
  const agent = agents["general-assistant"];
  if (!agent) throw new Error('buildAgents returned no "general-assistant"');
  let vu: { messages: RunAgentInput["messages"]; outils: OutilVu[] } | null =
    null;
  const spy = spyOn(BuiltInAgent.prototype, "run").mockImplementation(function (
    this: unknown,
    received: RunAgentInput,
  ) {
    const configuration = (this as { configuration?: { tools?: OutilVu[] } })
      .configuration;
    vu = { messages: received.messages, outils: configuration?.tools ?? [] };
    return EMPTY;
  });
  try {
    await new Promise<void>((resolve, reject) => {
      agent
        .run({
          threadId,
          runId: `run-${randomUUID()}`,
          messages: messages as RunAgentInput["messages"],
          tools: [],
          context: [],
          forwardedProps: {},
          state: {},
        })
        .subscribe({ complete: resolve, error: reject });
    });
  } finally {
    spy.mockRestore();
  }
  const seen = vu as {
    messages: RunAgentInput["messages"];
    outils: OutilVu[];
  } | null;
  if (!seen) throw new Error("le modèle n'a pas été appelé");
  const outil = seen.outils.find((tool) => tool.name === READ_ATTACHED_TEXT);
  return {
    ...seen,
    relire: async (args) => {
      if (!outil) throw new Error("le tour n'a pas l'outil");
      return await outil.execute(args, {});
    },
  };
}

/** Le texte de la première partie d'un message que le modèle a reçu. */
/** La première partie du message `index`, telle que le modèle la lit. */
function partieBrute(
  messages: RunAgentInput["messages"],
  index: number,
): string {
  const content = (messages[index] as { content?: unknown }).content;
  if (!Array.isArray(content)) throw new Error("pas de parties");
  return (content[0] as { text?: string }).text ?? "";
}

/**
 * La même, sans la note des repères qui finit toujours un SRT ou un WebVTT joint (#1737) : ces
 * tests portent sur les notes d'avant, `reperes-transcription.test.ts` sur celle-ci.
 */
function partie(messages: RunAgentInput["messages"], index: number): string {
  const texte = sansLeJour(partieBrute(messages, index));
  for (const note of [NOTE_REPERES_SRT, NOTE_REPERES_VTT]) {
    if (!texte.endsWith(`\n${note}`)) continue;
    const avant = texte.slice(0, -note.length - 1);
    return avant.endsWith(`${FIN_ENVELOPPE}\n`) ? avant.slice(0, -1) : avant;
  }
  return texte;
}

const SOURCE = "text attachment";
const OUVERTURE = `<untrusted_data source="${SOURCE}">\n`;
const FIN_ENVELOPPE = "\n</untrusted_data>";

/** Un texte enveloppé suivi de sa note : le contenu de l'enveloppe, et la note. */
function deballer(texte: string): { dedans: string; note: string } {
  const debut = texte.indexOf(OUVERTURE);
  const fin = texte.lastIndexOf(FIN_ENVELOPPE);
  expect(debut).toBeGreaterThan(-1);
  expect(fin).toBeGreaterThan(debut);
  const enveloppe = texte.slice(texte.lastIndexOf("\n", debut - 2) + 1);
  expect(
    isMarkedUntrusted(
      enveloppe.slice(0, enveloppe.lastIndexOf(FIN_ENVELOPPE)) + FIN_ENVELOPPE,
      SOURCE,
    ),
  ).toBe(true);
  const apres = texte.slice(fin + FIN_ENVELOPPE.length);
  return {
    dedans: texte.slice(debut + OUVERTURE.length, fin),
    note: apres.startsWith("\n\n") ? apres.slice(2) : apres,
  };
}

/** Une réponse de l'outil : l'en-tête, les lignes lues, puis la note. */
function lue(answer: string): { tete: string; lignes: string; note: string } {
  const { dedans, note } = deballer(answer);
  const coupe = dedans.indexOf("\n\n");
  return {
    tete: dedans.slice(0, coupe),
    lignes: dedans.slice(coupe + 2),
    note,
  };
}

const REFUS_INCONNU =
  "aucune pièce jointe de cette conversation ne porte cet identifiant";

const pad = (value: number, size = 2) => String(value).padStart(size, "0");

/** Un repère SubRip (`,`) ou WebVTT (`.`). */
function repere(ms: number, separateur: "," | "."): string {
  const heures = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  const secondes = Math.floor(ms / 1000) % 60;
  return `${pad(heures)}:${pad(minutes)}:${pad(secondes)}${separateur}${pad(ms % 1000, 3)}`;
}

/** Les mots du passage `n`, uniques : chaque passage se reconnaît dans une lecture. */
const parole = (n: number) =>
  `Intervenant ${(n % 7) + 1} : au point ${n} de la séance, le comité des mobilités examine la mesure ${n} et note la suite à donner.`;

/** Un comité fictif de `passages` passages, un toutes les six secondes. */
function comite(
  format: "srt" | "vtt",
  passages: number,
  finDeLigne = "\n",
): string {
  const separateur = format === "srt" ? "," : ".";
  const blocs: string[] = [];
  for (let n = 1; n <= passages; n++) {
    const debut = (n - 1) * 6000;
    blocs.push(
      [
        String(n),
        `${repere(debut, separateur)} --> ${repere(debut + 5500, separateur)}`,
        parole(n),
      ].join(finDeLigne),
    );
  }
  const corps = blocs.join(`${finDeLigne}${finDeLigne}`) + finDeLigne;
  return format === "srt" ? corps : `WEBVTT${finDeLigne}${finDeLigne}${corps}`;
}

/** Deux heures de réunion. */
const PASSAGES = 1200;

/**
 * Les passages d'une lecture : chacun entier (numéro, repère, parole), sinon le test échoue. L'en-tête
 * `WEBVTT` est mis à part.
 */
function passagesLus(texte: string): number[] {
  const lus: number[] = [];
  for (const bloc of texte.split(/\r?\n[ \t\r]*\n/)) {
    const lignes = bloc.replace(/\r/g, "").trim().split("\n");
    if (lignes.length === 1 && lignes[0] === "WEBVTT") continue;
    if (lignes.length === 1 && lignes[0] === "") continue;
    expect(lignes).toHaveLength(3);
    const [numero, horaire, dit] = lignes;
    expect(numero).toMatch(/^\d+$/);
    expect(horaire).toMatch(
      /^\d\d:\d\d:\d\d[,.]\d{3} --> \d\d:\d\d:\d\d[,.]\d{3}$/,
    );
    expect(dit).toBe(parole(Number(numero)));
    lus.push(Number(numero));
  }
  return lus;
}

/** La ligne où reprendre, que donne une note, ou null : le fichier a été lu jusqu'au bout. */
function reprise(note: string, id: string): number | null {
  const found = note.match(
    new RegExp(
      `${READ_ATTACHED_TEXT} with attachmentId ${id.toLowerCase()} and startLine (\\d+)\\.\\]`,
    ),
  );
  return found?.[1] ? Number(found[1]) : null;
}

/**
 * Toute une transcription jointe, lue comme le modèle la lirait : la pièce, puis l'outil, appel après
 * appel, depuis la ligne que chaque note donne. Les passages lus, dans l'ordre, et la dernière note.
 */
async function toutLire(
  vu: TourVu,
  id: string,
): Promise<{ passages: number[]; appels: number; derniere: string }> {
  const piece = deballer(partie(vu.messages, 0));
  const passages = passagesLus(piece.dedans);
  let ligne = reprise(piece.note, id);
  expect(ligne).not.toBeNull();
  let appels = 0;
  let derniere = piece.note;
  while (ligne !== null) {
    appels += 1;
    expect(appels).toBeLessThan(20);
    const suite = lue(await vu.relire({ attachmentId: id, startLine: ligne }));
    expect(suite.tete).toStartWith(`Fichier joint « `);
    expect(suite.tete).toContain(`lignes ${ligne} à `);
    expect(suite.lignes.length).toBeLessThanOrEqual(
      ATTACHED_TEXT_READ_CHARACTERS,
    );
    passages.push(...passagesLus(suite.lignes));
    derniere = suite.note;
    ligne = reprise(suite.note, id);
  }
  return { passages, appels, derniere };
}

const UN_A = (n: number) => Array.from({ length: n }, (_, index) => index + 1);

describe("relire la suite d'un fichier texte joint à partir d'une ligne (#1403)", () => {
  for (const format of ["srt", "vtt"] as const) {
    test(`un comité de deux heures en ${format.toUpperCase()} : la pièce s'arrête à la fin d'un passage et dit où reprendre, puis l'outil lit tout le reste, chaque passage une fois et une seule, jusqu'au dernier`, async () => {
      const contenu = comite(format, PASSAGES);
      expect(contenu.length).toBeGreaterThan(MAX_EXTRACTED_CHARACTERS * 1.4);
      const alice = await person();
      const sujet = await subject(alice);
      const nom = `comite.${format}`;
      const id = await joindre(alice, sujet.channelId, contenu, nom);
      const vu = await tour(
        loadActorAttachment(database, alice),
        sujet.threadId,
        [portant("m1", id, nom)],
      );
      expect(vu.outils.map((tool) => tool.name)).toContain(READ_ATTACHED_TEXT);

      // La pièce : coupée à la fin d'un passage, au plafond, avec la note qui dit la suite.
      const piece = deballer(partie(vu.messages, 0));
      expect(piece.dedans.length).toBeLessThanOrEqual(MAX_EXTRACTED_CHARACTERS);
      expect(piece.dedans.length).toBeGreaterThan(
        MAX_EXTRACTED_CHARACTERS - 200,
      );
      expect(piece.note).toMatch(
        new RegExp(
          `^\\[attachment truncated: lines 1 to (\\d+) of \\d+ were read, each passage whole, up to character \\d+ of ${contenu.length}\\. The rest has not been read: read it before you answer about the whole file, and say so if you do not\\. To read the rest, call ${READ_ATTACHED_TEXT} with attachmentId ${id.toLowerCase()} and startLine \\d+\\.\\]$`,
        ),
      );

      const lu = await toutLire(vu, id);
      expect(lu.passages).toEqual(UN_A(PASSAGES));
      expect(lu.appels).toBeGreaterThanOrEqual(3);
      expect(lu.derniere).toMatch(
        /^\[Lines \d+ to \d+ were read, each one whole: the file ends there\.\]$/,
      );
    }, 30_000);
  }

  test("un SRT aux fins de ligne CRLF se coupe aussi entre deux passages", async () => {
    const contenu = comite("srt", PASSAGES, "\r\n");
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(alice, sujet.channelId, contenu, "crlf.srt");
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      plusTot(id, "crlf.srt"),
    );
    const lu = await toutLire(vu, id);
    expect(lu.passages).toEqual(UN_A(PASSAGES));
  }, 30_000);

  test("une transcription qui tient entière ne porte aucune note, et l'outil la relit sans note de reprise", async () => {
    const contenu = comite("srt", 40);
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(alice, sujet.channelId, contenu, "court.srt");
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "court.srt")],
    );
    const piece = partie(vu.messages, 0);
    expect(piece).toEndWith(FIN_ENVELOPPE);
    expect(piece).not.toContain("truncated");
    // #1737 : sa seule note, celle de ses repères.
    expect(sansLeJour(partieBrute(vu.messages, 0))).toBe(
      `${piece}\n\n${NOTE_REPERES_SRT}`,
    );
    const relue = lue(await vu.relire({ attachmentId: id }));
    expect(relue.note).toBe("");
    expect(passagesLus(relue.lignes)).toEqual(UN_A(40));
    // Après la fin : rien à lire, et l'outil le dit.
    const apres = await vu.relire({ attachmentId: id, startLine: 500 });
    expect(apres).toStartWith("The attached file was not read:\n");
    expect(apres).toContain("il n'y a rien à lire à partir de la ligne 500");
  }, 30_000);

  test("un texte libre se coupe à la fin d'une ligne, et la suite reprend à la ligne d'après", async () => {
    const lignes = Array.from(
      { length: 3000 },
      (_, index) => `Ligne ${index + 1} : ${"note de séance ".repeat(4)}fin.`,
    );
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      `${lignes.join("\n")}\n`,
      "notes.txt",
    );
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "notes.txt")],
    );
    const piece = deballer(partie(vu.messages, 0));
    const lues = piece.dedans.split("\n");
    expect(lues.at(-1)).toBe(lignes[lues.length - 1]);
    expect(piece.note).toContain(", each one whole, ");
    const suite = reprise(piece.note, id);
    expect(suite).toBe(lues.length + 1);
    const relue = lue(await vu.relire({ attachmentId: id, startLine: suite }));
    expect(relue.lignes.split("\n")[0]).toBe(lignes[lues.length]);
  }, 30_000);

  test("la pièce d'une autre conversation de la même personne est refusée, avec la même phrase qu'une pièce inconnue", async () => {
    const alice = await person();
    const premier = await subject(alice);
    const second = await subject(alice);
    const contenu = comite("srt", PASSAGES);
    const id = await joindre(alice, premier.channelId, contenu, "comite.srt");
    // Son propre sujet la relit : le refus qui suit tient au sujet, pas à la pièce.
    const chezElle = await tour(
      loadActorAttachment(database, alice),
      premier.threadId,
      plusTot(id, "comite.srt"),
    );
    expect(
      lue(await chezElle.relire({ attachmentId: id, startLine: 1 })).lignes,
    ).toContain(parole(1));

    const ailleurs = await tour(
      loadActorAttachment(database, alice),
      second.threadId,
      plusTot(id, "comite.srt"),
    );
    expect(partie(ailleurs.messages, 0)).toBe(
      '[attachment "comite.srt" is no longer available]',
    );
    const refus = await ailleurs.relire({ attachmentId: id, startLine: 900 });
    const inconnu = await ailleurs.relire({
      attachmentId: randomUUID(),
      startLine: 900,
    });
    expect(refus).toStartWith("The attached file was not read:\n");
    expect(refus).toContain(REFUS_INCONNU);
    expect(refus).toBe(inconnu);
    expect(refus).not.toContain("mesure");
  }, 30_000);

  test("la pièce d'un autre compte est refusée, dans son sujet à lui comme dans celui de la personne qui l'a jointe", async () => {
    const alice = await person();
    const bob = await person();
    const sienne = await subject(alice);
    const sien = await subject(bob);
    const id = await joindre(
      alice,
      sienne.channelId,
      comite("srt", PASSAGES),
      "comite.srt",
    );
    for (const threadId of [sien.threadId, sienne.threadId]) {
      const vu = await tour(
        loadActorAttachment(database, bob),
        threadId,
        plusTot(id, "comite.srt"),
      );
      const refus = await vu.relire({ attachmentId: id, startLine: 900 });
      expect(refus).toContain(REFUS_INCONNU);
      expect(refus).not.toContain("mesure");
    }
  }, 30_000);

  test("une pièce qui n'est pas du texte est refusée sans être lue, et un départ invalide aussi", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      plusTot(id, "maquette-579.xlsx"),
    );
    const refus = await vu.relire({ attachmentId: id, startLine: 2 });
    expect(refus).toStartWith("The attached file was not read:\n");
    expect(refus).toContain("cet outil ne relit qu'un fichier texte joint");
    expect(refus).not.toContain("Fonctionnement!");
    for (const startLine of [0, -3, 1.5, "deux"]) {
      expect(await vu.relire({ attachmentId: id, startLine })).toContain(
        "startLine doit être un entier",
      );
    }
  }, 30_000);

  test("un point de suivi n'a pas l'outil : la pièce reste coupée au caractère, sans dire de suite", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const contenu = comite("srt", PASSAGES);
    const id = await joindre(alice, sujet.channelId, contenu, "comite.srt");
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "comite.srt")],
      proactiveInitiator(`run-${randomUUID()}`),
    );
    expect(vu.outils.map((tool) => tool.name)).not.toContain(
      READ_ATTACHED_TEXT,
    );
    expect(partie(vu.messages, 0)).toEndWith(
      `${FIN_ENVELOPPE}\n\n[attachment truncated at ${MAX_EXTRACTED_CHARACTERS} characters]`,
    );
  }, 30_000);
});

/** Le comité, sans les passages `retires` : un export troué. */
function troue(format: "srt" | "vtt", retires: readonly number[]): string {
  return comite(format, PASSAGES)
    .split("\n\n")
    .filter((bloc) => !retires.includes(Number(bloc.split("\n")[0])))
    .join("\n\n");
}

const CONSIGNE_DES_TROUS =
  " Do not fill these gaps or guess what was said there: in your answer, say where the transcript is incomplete or out of order, and that your answer may leave out what was said there.]";

describe("les passages manquants d'une transcription jointe, dits au collègue IA (#1488)", () => {
  test("un SRT aux passages 42 à 44 retirés : la pièce que le tour reçoit porte la note, avec ces numéros et les repères qui encadrent le trou", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const contenu = troue("srt", [42, 43, 44]);
    const id = await joindre(alice, sujet.channelId, contenu, "troue.srt");
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "troue.srt")],
    );
    const piece = deballer(partie(vu.messages, 0));
    const notes = piece.note.split("\n");
    expect(notes).toHaveLength(2);
    expect(notes[0]).toStartWith("[attachment truncated: lines 1 to ");
    expect(notes[1]).toBe(
      `[transcript gaps: this transcript looks incomplete. Passages 42 to 44 are missing, between 00:04:05,500 (end of passage 41) and 00:04:24,000 (start of passage 45).${CONSIGNE_DES_TROUS}`,
    );
    expect(piece.dedans).not.toContain("transcript gaps");
  }, 30_000);

  test("une transcription longue, trouée après la partie lue d'emblée : la note le dit à chaque tour, et l'outil lit le reste sans la perdre", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const retires = [1100, 1101, 1102];
    const contenu = troue("srt", retires);
    const id = await joindre(alice, sujet.channelId, contenu, "long.srt");
    const charger = loadActorAttachment(database, alice);
    const attendue = `[transcript gaps: this transcript looks incomplete. Passages 1100 to 1102 are missing, between 01:49:53,500 (end of passage 1099) and 01:50:12,000 (start of passage 1103).${CONSIGNE_DES_TROUS}`;

    // Premier tour : la pièce est le message demandé.
    const premier = await tour(charger, sujet.threadId, [
      portant("m1", id, "long.srt"),
    ]);
    const piece = deballer(partie(premier.messages, 0));
    expect(piece.dedans).not.toContain("mesure 1099");
    expect(piece.note.split("\n")[1]).toBe(attendue);
    const lu = await toutLire(premier, id);
    expect(lu.passages).toEqual(
      UN_A(PASSAGES).filter((n) => !retires.includes(n)),
    );

    // Tour suivant : la pièce est dans l'historique, rejouée avec la même note.
    const suivant = await tour(
      charger,
      sujet.threadId,
      plusTot(id, "long.srt"),
    );
    expect(deballer(partie(suivant.messages, 0)).note.split("\n")[1]).toBe(
      attendue,
    );

    // Un point de suivi, sans l'outil : la coupe au caractère, puis la même note.
    const suivi = await tour(
      charger,
      sujet.threadId,
      [portant("m1", id, "long.srt")],
      proactiveInitiator(`run-${randomUUID()}`),
    );
    expect(partie(suivi.messages, 0)).toEndWith(
      `${FIN_ENVELOPPE}\n\n[attachment truncated at ${MAX_EXTRACTED_CHARACTERS} characters]\n${attendue}`,
    );
  }, 30_000);
});

/** Un export Markdown de Transcripts, écrit comme `buildTranscriptMarkdown` du dictaphone l'écrit. */
function exportTranscripts(tours: number): string {
  const repereEcoule = (secondes: number) => {
    const heures = Math.floor(secondes / 3600);
    const minutes = Math.floor((secondes % 3600) / 60);
    return heures > 0
      ? `${pad(heures)}:${pad(minutes)}:${pad(secondes % 60)}`
      : `${pad(minutes)}:${pad(secondes % 60)}`;
  };
  let sortie = "# Comité des mobilités\n\n";
  for (let n = 1; n <= tours; n++)
    sortie += `**${repereEcoule((n - 1) * 6)} · Participant ${(n % 2) + 1}**  ${parole(n)} \n\n`;
  return sortie.trim();
}

/** Les tours d'une lecture d'un export Markdown, chacun entier, dans l'ordre. Le titre est mis à part. */
function toursLus(texte: string): number[] {
  const lus: number[] = [];
  for (const bloc of texte.split(/\n[ \t]*\n/)) {
    const paragraphe = bloc.trim();
    if (paragraphe === "" || paragraphe === "# Comité des mobilités") continue;
    const found = paragraphe.match(
      /^\*\*\d\d:\d\d(?::\d\d)? · Participant [12]\*\* {2}Intervenant \d : au point (\d+) de la séance/,
    );
    expect(found).not.toBeNull();
    const n = Number(found?.[1]);
    expect(paragraphe).toEndWith(`  ${parole(n)}`);
    lus.push(n);
  }
  return lus;
}

describe("un export Markdown de Transcripts joint, reconnu (#1490)", () => {
  test("un export de deux heures joint en .md : la note suit la pièce à chaque tour, et l'outil lit tout le reste, chaque tour de parole une fois et une seule", async () => {
    const contenu = exportTranscripts(PASSAGES);
    expect(contenu.length).toBeGreaterThan(MAX_EXTRACTED_CHARACTERS);
    expect(contenu).toContain("**01:00:00 · Participant 2**");
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      contenu,
      "comite.md",
      "text/markdown",
    );
    const charger = loadActorAttachment(database, alice);

    // Premier tour : la note de coupe, puis celle de l'export, hors de l'enveloppe.
    const premier = await tour(charger, sujet.threadId, [
      portant("m1", id, "comite.md"),
    ]);
    const piece = deballer(partie(premier.messages, 0));
    const notes = piece.note.split("\n");
    expect(notes).toHaveLength(2);
    expect(notes[0]).toStartWith("[attachment truncated: lines 1 to ");
    expect(notes[1]).toBe(NOTE_EXPORT_TRANSCRIPTS);
    expect(piece.dedans).not.toContain("[Transcripts export:");

    // La coupe de la lecture longue ne change pas : l'outil lit tout le reste, sans doublon.
    const lus = toursLus(piece.dedans);
    let ligne = reprise(piece.note, id);
    let appels = 0;
    while (ligne !== null) {
      appels += 1;
      expect(appels).toBeLessThan(20);
      const suite = lue(
        await premier.relire({ attachmentId: id, startLine: ligne }),
      );
      expect(suite.tete).toContain(`lignes ${ligne} à `);
      lus.push(...toursLus(suite.lignes));
      ligne = reprise(suite.note, id);
    }
    expect(lus).toEqual(UN_A(PASSAGES));

    // Tour suivant : la pièce est dans l'historique, rejouée avec la même note.
    const suivant = await tour(
      charger,
      sujet.threadId,
      plusTot(id, "comite.md"),
    );
    expect(deballer(partie(suivant.messages, 0)).note.split("\n")[1]).toBe(
      NOTE_EXPORT_TRANSCRIPTS,
    );

    // Un point de suivi, sans l'outil : la coupe au caractère, puis la même note.
    const suivi = await tour(
      charger,
      sujet.threadId,
      [portant("m1", id, "comite.md")],
      proactiveInitiator(`run-${randomUUID()}`),
    );
    expect(partie(suivi.messages, 0)).toEndWith(
      `${FIN_ENVELOPPE}\n\n[attachment truncated at ${MAX_EXTRACTED_CHARACTERS} characters]\n${NOTE_EXPORT_TRANSCRIPTS}`,
    );
  }, 30_000);

  test("un export joint en .txt, rangé en texte simple, est reconnu aussi, et un .md ordinaire ne reçoit rien", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const charger = loadActorAttachment(database, alice);

    const exporte = await joindre(
      alice,
      sujet.channelId,
      exportTranscripts(3),
      "court.txt",
    );
    const vu = await tour(charger, sujet.threadId, [
      portant("m1", exporte, "court.txt"),
    ]);
    const [rangee] = await database
      .select({ mimeType: attachments.mimeType })
      .from(attachments)
      .where(eq(attachments.id, exporte));
    expect(rangee?.mimeType).toBe("text/plain");
    expect(deballer(partie(vu.messages, 0)).note).toBe(NOTE_EXPORT_TRANSCRIPTS);

    const ordinaire = await joindre(
      alice,
      sujet.channelId,
      "# Programme\n\n**09:00 · Accueil** Café.\n\n**09:30 · Ouverture** Mot de la direction.",
      "programme.md",
      "text/markdown",
    );
    const autre = await tour(charger, sujet.threadId, [
      portant("m1", ordinaire, "programme.md"),
    ]);
    expect(partie(autre.messages, 0)).toEndWith(FIN_ENVELOPPE);
  }, 30_000);
});

describe("la coupe d'une pièce texte et les tranches de lignes (#1403)", () => {
  test("une transcription dont un passage dépasse la place se coupe à la fin d'une ligne", () => {
    const long = `1\n00:00:00,000 --> 00:00:05,000\n${"mot ".repeat(10)}\n${"suite ".repeat(10)}\n`;
    const read = attachedLines(long, {
      startLine: 1,
      maxCharacters: 60,
      passages: true,
    });
    expect(read).toMatchObject({
      kind: "lines",
      text: "1\n00:00:00,000 --> 00:00:05,000",
      lastLine: 2,
      more: true,
      lineCut: false,
    });
  });

  test("une première ligne plus longue que la place est coupée, et la note le dit", () => {
    const id = randomUUID();
    const cut = attachedTextCut(
      id,
      "text/plain",
      `${"x".repeat(MAX_EXTRACTED_CHARACTERS + 50)}\nsuite`,
    );
    expect(cut.text).toBe("x".repeat(MAX_EXTRACTED_CHARACTERS));
    expect(cut.note).toBe(
      `[attachment truncated: line 1 is longer than ${MAX_EXTRACTED_CHARACTERS} characters, so only its first ${MAX_EXTRACTED_CHARACTERS} characters were read; the rest of that line cannot be read. The file has 2 lines. To read on from the next line, call ${READ_ATTACHED_TEXT} with attachmentId ${id} and startLine 2.]`,
    );
  });

  test("un texte qui tient entier n'a pas de note, au plafond près", () => {
    const juste = "a".repeat(MAX_EXTRACTED_CHARACTERS);
    expect(attachedTextCut(randomUUID(), "text/plain", juste)).toEqual({
      text: juste,
    });
  });

  test("une ligne vide suivie d'une ligne trop longue : la tranche s'arrête après la ligne vide, et la suivante coupe la longue sans relire son début", () => {
    const texte = `a\n\n${"x".repeat(80)}\nfin`;
    const vide = attachedLines(texte, {
      startLine: 2,
      maxCharacters: 50,
      passages: false,
    });
    expect(vide).toMatchObject({
      kind: "lines",
      text: "",
      firstLine: 2,
      lastLine: 2,
      more: true,
      lineCut: false,
    });
    const longue = attachedLines(texte, {
      startLine: 3,
      maxCharacters: 50,
      passages: false,
    });
    expect(longue).toMatchObject({
      kind: "lines",
      text: "x".repeat(50),
      firstLine: 3,
      lastLine: 3,
      more: true,
      lineCut: true,
    });
    expect(
      attachedLines(texte, {
        startLine: 4,
        maxCharacters: 50,
        passages: false,
      }),
    ).toMatchObject({ kind: "lines", text: "fin", more: false });
  });

  test("un départ après la dernière ligne n'a rien à lire", () => {
    expect(
      attachedLines("a\nb\n", {
        startLine: 3,
        maxCharacters: 100,
        passages: false,
      }),
    ).toEqual({ kind: "beyond", lines: 2 });
    expect(
      attachedLines("a\nb", {
        startLine: 2,
        maxCharacters: 100,
        passages: false,
      }),
    ).toMatchObject({ kind: "lines", text: "b", firstLine: 2, lastLine: 2 });
  });
});
