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
import { unlinkOutcome } from "@/lib/identity/mutations";
import { linksFromResponse } from "@/lib/identity/queries";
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

/** Les codes des comptes reliés (`server/src/identity/routes.ts`), antérieurs au catalogue. */
const ANTERIEURS: ReadonlySet<string> = new Set([
  "identity_unavailable",
  "identity_provider_unavailable",
  "identity_invalid_request",
  "identity_link_not_found",
]);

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
      if (ANTERIEURS.has(code)) continue;
      expect(code).toMatch(/^[a-z]+\.[a-z_]+$/);
    }
  });

  test("les codes antérieurs au catalogue gardent leur nom", () => {
    // Escouade (#196) : l'application les lit pour décider (`IDENTITY_UNAVAILABLE`,
    // `IDENTITY_LINK_NOT_FOUND`) ; un code ne change pas. Aucun autre n'échappe à la forme.
    const codes: readonly string[] = PERSON_MESSAGE_CODES;
    for (const code of ANTERIEURS) expect(codes).toContain(code);
    expect(codes.filter((code) => !code.includes(".")).sort()).toEqual(
      [...ANTERIEURS].sort(),
    );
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

/**
 * Escouade (#196, troisième part) : la connexion, les comptes reliés et les validations, avec leurs
 * assistants. Interface en français, la phrase du catalogue ; en anglais, celle d'avant, mot pour mot.
 */
describe("la connexion, les comptes reliés et les validations (#196)", () => {
  for (const [body, status, fr, en] of [
    [
      personError("auth.sign_in_required"),
      401,
      "Connectez-vous pour continuer.",
      "Authentication required.",
    ],
    [
      personError("auth.admin_only"),
      403,
      "Seul un administrateur peut faire cela.",
      "Only an admin can do this.",
    ],
    [
      personError("approval.already_decided"),
      400,
      "Cette demande a déjà reçu une réponse.",
      "This request was already decided.",
    ],
    [
      personError("approval.questions_unavailable"),
      400,
      "Les questions ne sont pas disponibles dans ce déploiement.",
      "Questions are unavailable in this deployment.",
    ],
    [
      personError("rules.needs_model", { product: "Escouade" }),
      503,
      "Escouade a besoin d'une clé de modèle pour écrire des règles à partir d'une description. Ajoutez-en une sur la page Identifiants, ou ajoutez la règle à la main.",
      "Escouade needs a model key to write rules from a description. Add one on the Credentials page, or add the rule by hand.",
    ],
    [
      personError("guidance.too_long", { limit: 2000 }),
      400,
      // Les milliers séparés par une espace fine insécable, comme les écrit `Intl` en français.
      "Les consignes comptent au plus 2\u202f000 caractères. Raccourcissez-les.",
      "Keep the guidance under 2,000 characters.",
    ],
    [
      personError("approval.question_bot_unavailable"),
      400,
      "Ce collègue IA ne vous est plus accessible : votre réponse ne peut plus lui parvenir. Écartez sa question.",
      "That Bot is no longer available to you.",
    ],
    [
      personError("approval.answer_too_long", { limit: 6000 }),
      400,
      "Une réponse compte au plus 6\u202f000 caractères. Raccourcissez-la.",
      "Keep your answer to 6,000 characters or fewer.",
    ],
    [
      personError("identity_provider_unavailable"),
      404,
      "Ce type de compte ne peut pas être connecté ici.",
      "That account type cannot be linked here.",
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

  test("des règles refusées à l'enregistrement : le relevé du contrôle reste, en anglais", async () => {
    const detail = 'Tool or app: No tool is named "mcp/gmail/*".';
    answer(personError("rules.check_failed", { detail }), 400);
    setLocale("fr");
    await expect(client("/api/x")).rejects.toThrow(
      `Ces règles ne peuvent pas être enregistrées. Le détail, en anglais : ${detail}`,
    );
    setLocale("en");
    await expect(client("/api/x")).rejects.toThrow(detail);
  });

  test("les comptes reliés lisent le code, hors de client", async () => {
    const refused = (body: unknown, status: number) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    setLocale("fr");
    await expect(
      linksFromResponse(refused(personError("auth.sign_in_required"), 401)),
    ).rejects.toThrow("Connectez-vous pour continuer.");
    await expect(
      unlinkOutcome(refused(personError("identity_provider_unavailable"), 404)),
    ).rejects.toThrow("Ce type de compte ne peut pas être connecté ici.");
    // Le code qui décide ne change pas : pas de magasin, la section se cache ; déjà retiré, c'est fait.
    expect(
      await linksFromResponse(
        refused(personError("identity_unavailable"), 503),
      ),
    ).toEqual([]);
    expect(
      await unlinkOutcome(refused(personError("identity_link_not_found"), 404)),
    ).toBeUndefined();
    setLocale("en");
    await expect(
      linksFromResponse(refused(personError("auth.sign_in_required"), 401)),
    ).rejects.toThrow("Authentication required.");
  });
});

/*
 * #760 : « que » devant le nom du produit suit la règle commune (#557) : élidé devant une voyelle,
 * gardé devant un h et une consonne.
 */
test("une réponse illisible de l'organisation élide « que » devant le nom du produit", () => {
  setLocale("fr");
  for (const [product, attendu] of [
    ["Escouade", "une réponse qu'Escouade ne sait pas lire."],
    ["Hublot", "une réponse que Hublot ne sait pas lire."],
    ["Brigade", "une réponse que Brigade ne sait pas lire."],
  ] as const) {
    expect(
      personMessage(personError("auth.organization_unreadable", { product })),
    ).toBe(`Votre organisation a donné ${attendu} Réessayez.`);
  }
});
