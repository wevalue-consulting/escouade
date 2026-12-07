// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  PERSON_MESSAGE_CODES,
  personError,
  personMessageSamples,
} from "@openbot/shared/person-messages";
import { uploadToChannel } from "@/components/channels/composer/attachments";
import {
  CoworkerRoutingRefusedError,
  routeMessage,
} from "@/lib/channels/route";
import { client } from "@/lib/client";
import { transcribeRecording } from "@/lib/dictation/recording";
import { setLocale } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";
import { ENGLISH } from "./english-fragments";

/**
 * Escouade (#187, spec 11 §2 et §3) : le catalogue des codes d'erreur, et sa lecture par la dictée,
 * les pièces jointes et `client`.
 */

/** Les mots que le glossaire écarte d'un texte français (`docs/souverainete/glossaire-interface.md`). */
const ECARTES = [
  /\bBots?\b/,
  /\badmin\b/i,
  /approbation/i,
  /Réglages/,
  /OpenBot/,
];

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  setLocale("en");
});

function answer(body: unknown, status: number) {
  global.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

describe("le catalogue des codes", () => {
  test("chaque code a ses deux textes, et le français n'a aucun mot écarté", () => {
    const samples = personMessageSamples();
    expect(samples.map((sample) => sample.code)).toEqual([
      ...PERSON_MESSAGE_CODES,
    ]);
    for (const { code, fr, en } of samples) {
      expect(fr.trim(), code).not.toBe("");
      expect(en.trim(), code).not.toBe("");
      expect(fr, code).not.toBe(en);
      for (const word of ECARTES) {
        if (word.test(fr)) throw new Error(`${code} : « ${fr} » dit ${word}`);
      }
      for (const fragment of ENGLISH) {
        if (fr.includes(fragment))
          throw new Error(`${code} : « ${fragment} » en anglais dans ${fr}`);
      }
    }
  });

  test("les codes sont de la forme domaine.raison", () => {
    for (const code of PERSON_MESSAGE_CODES) {
      expect(code).toMatch(/^[a-z]+\.[a-z_]+$/);
    }
  });

  test("une limite s'écrit en Mo en français, et des params inattendus laissent la phrase du serveur", () => {
    setLocale("fr");
    const refusal = personError("attachment.image_too_large", {
      name: "photo.png",
      limitBytes: 8 * 1024 * 1024,
    });
    expect(personMessage(refusal)).toBe(
      "« photo.png » dépasse la limite de 8 Mo pour une image.",
    );
    expect(
      personMessage({ ...refusal, params: { name: "photo.png" } }),
    ).toBeUndefined();
    expect(
      personMessage({ error: "x", code: "nope.unknown", params: {} }),
    ).toBeUndefined();
  });
});

const REFUSALS = [
  {
    body: personError("attachment.svg_refused", { name: "icone.svg" }),
    fr: "« icone.svg » ne peut pas être joint : les fichiers SVG ne sont pas acceptés.",
    en: "'icone.svg' can't be attached. SVG files aren't accepted.",
  },
  {
    body: personError("attachment.type_refused", {
      name: "archive.zip",
      type: "application/zip",
      product: "Escouade",
    }),
    fr: "« archive.zip » n'est pas un type de fichier qu'Escouade sait lire (application/zip).",
    en: "'archive.zip' isn't a file type Escouade can read (application/zip).",
  },
  {
    body: personError("attachment.file_too_large", {
      name: "notes.txt",
      limitBytes: 1024 * 1024,
    }),
    fr: "« notes.txt » dépasse la limite de 1 Mo pour un fichier.",
    en: "'notes.txt' is larger than the 1MB limit for files.",
  },
  {
    body: personError("attachment.pdf_encrypted", { name: "secret.pdf" }),
    fr: "« secret.pdf » : ce PDF est protégé par un mot de passe et ne peut pas être lu. Enregistrez-en une copie sans mot de passe, puis joignez-la.",
    en: '"secret.pdf" is protected by a password and can\'t be read. Save a copy without a password, then attach it.',
  },
];

describe("un refus de pièce jointe", () => {
  for (const { body, fr, en } of REFUSALS) {
    test(`${body.code}, en français puis en anglais`, async () => {
      answer(body, 415);
      setLocale("fr");
      await expect(
        uploadToChannel("chan_1", "group_1")(new File(["x"], "f")),
      ).rejects.toThrow(fr);
      setLocale("en");
      await expect(
        uploadToChannel("chan_1", "group_1")(new File(["x"], "f")),
      ).rejects.toThrow(en);
    });
  }

  test("un PDF refusé : error en anglais (#196), français ou anglais selon l'interface", () => {
    const body = personError("attachment.pdf_too_large", {
      name: "gros.pdf",
      limitBytes: 8 * 1024 * 1024,
    });
    expect(body.error).toStartWith(
      '"gros.pdf" is larger than the 8 MB limit for a PDF.',
    );
    setLocale("fr");
    expect(personMessage(body)).toStartWith(
      "« gros.pdf » dépasse la limite de 8 Mo pour un PDF.",
    );
    setLocale("en");
    expect(personMessage(body)).toStartWith(
      '"gros.pdf" is larger than the 8 MB limit for a PDF.',
    );
  });

  test("un envoi refusé à la porte, avant toute lecture (#196)", async () => {
    answer(
      personError("attachment.upload_too_large", {
        limitBytes: 8 * 1024 * 1024,
      }),
      413,
    );
    setLocale("fr");
    await expect(
      uploadToChannel("chan_1", "group_1")(new File(["x"], "f")),
    ).rejects.toThrow(
      "Ce fichier dépasse la limite de 8 Mo. Joignez un fichier plus petit.",
    );
    setLocale("en");
    await expect(
      uploadToChannel("chan_1", "group_1")(new File(["x"], "f")),
    ).rejects.toThrow("That upload is larger than the 8MB limit.");
  });

  test("sans code, la phrase du serveur reste montrée", async () => {
    answer({ error: "Some older sentence." }, 415);
    setLocale("fr");
    await expect(
      uploadToChannel("chan_1", "group_1")(new File(["x"], "f")),
    ).rejects.toThrow("Some older sentence.");
  });
});

describe("un refus de la dictée", () => {
  const audio = () => new Blob([new Uint8Array(8)], { type: "audio/webm" });

  for (const [code, fr, en] of [
    [
      "dictation.not_configured",
      "La dictée n'est pas encore activée. Demandez à un administrateur de l'activer.",
      "Dictation isn't set up yet. Ask an admin to turn it on.",
    ],
    [
      "dictation.no_speech",
      "Aucune parole n'a été détectée. Enregistrez à nouveau.",
      "No speech was detected. Try recording again.",
    ],
    [
      "dictation.timeout",
      "La transcription a pris trop de temps ou a été annulée. Réessayez.",
      "Transcription timed out or was cancelled. Try again.",
    ],
  ] as const) {
    test(`${code}, en français puis en anglais`, async () => {
      answer(personError(code), 503);
      setLocale("fr");
      await expect(
        transcribeRecording(audio(), new AbortController().signal),
      ).rejects.toThrow(fr);
      setLocale("en");
      await expect(
        transcribeRecording(audio(), new AbortController().signal),
      ).rejects.toThrow(en);
    });
  }
});

test("client lit le code par la même fonction", async () => {
  answer(personError("conversation.not_member"), 403);
  setLocale("fr");
  await expect(client("/api/x")).rejects.toThrow(
    "Vous ne participez pas à cette conversation.",
  );
});

describe("les conversations et le routage (#196)", () => {
  test("un nom porté par plusieurs collègues IA, en français puis en anglais", async () => {
    // La réponse du serveur : le code, la phrase anglaise d'avant et les noms (`routing/routes.ts`).
    answer(
      {
        ...personError("routing.bot_name_ambiguous"),
        names: ["Analyste", "Juriste"],
      },
      409,
    );
    setLocale("fr");
    const french = routeMessage("Analyste et Juriste, aidez-moi");
    await expect(french).rejects.toBeInstanceOf(CoworkerRoutingRefusedError);
    await expect(
      routeMessage("Analyste et Juriste, aidez-moi"),
    ).rejects.toThrow(
      "Plusieurs collègues IA portent ce nom. Analyste, Juriste. Choisissez-en un avec @.",
    );
    setLocale("en");
    await expect(
      routeMessage("Analyste et Juriste, aidez-moi"),
    ).rejects.toThrow(
      "More than one Bot has that name. Analyste, Juriste. Choose one with @.",
    );
  });

  // Interface en anglais, aucune phrase du serveur ne s'affiche en français ; en français, aucune
  // en anglais.
  for (const [body, status, fr, en] of [
    [
      personError("conversation.rename_not_owner"),
      403,
      "Seule la personne qui a ouvert cette conversation peut la renommer.",
      "Only the person who started this conversation can rename it.",
    ],
    [
      personError("conversation.built_in"),
      409,
      "Cette conversation est intégrée : elle ne peut pas être supprimée.",
      "This conversation is built in and can't be deleted.",
    ],
    [
      personError("conversation.title_too_long", { limit: 80 }),
      400,
      "Le nom d'une conversation compte au plus 80 caractères. Raccourcissez-le.",
      "Keep the name to 80 characters or fewer.",
    ],
    [
      personError("group.owner_cannot_leave"),
      400,
      "La personne qui a ouvert ce groupe ne peut pas le quitter tant que d'autres y participent.",
      "The person who started this group cannot leave while others are in it.",
    ],
    [
      personError("conversation.model_unavailable"),
      400,
      "Ce modèle n'est pas disponible. Choisissez-en un autre.",
      "That model isn't available. Pick another one.",
    ],
  ] as const) {
    test(`${body.code}, en français puis en anglais`, async () => {
      answer(body, status);
      setLocale("fr");
      await expect(client("/api/x")).rejects.toThrow(fr);
      setLocale("en");
      await expect(client("/api/x")).rejects.toThrow(en);
    });
  }
});
