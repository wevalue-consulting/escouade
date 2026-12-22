// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1836. Des mots tapés par une personne trouvent la transcription qui les écrit
 * avec un trait d'union, une espace insécable, un retour à la ligne ou au pluriel :
 * une recherche vide ne doit pas la rassurer à tort. Une citation du brouillon,
 * elle, se vérifie toujours telle quelle.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { VTT_MIME } from "@openbot/shared/attachments";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type PieceAComparer,
  RelireTranscription,
} from "@/components/channels/relire-transcription";
import {
  passagesDuFichier,
  rechercherPassages,
} from "@/components/channels/transcription";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/** Les façons d'écrire « compte rendu » que la recherche doit trouver. */
const ECRITURES = [
  "Le compte rendu est réservé à Idriss.",
  "Le compte-rendu est réservé à Idriss.",
  // Le trait d'union insécable, le trait d'union typographique et l'espace insécable.
  "Le compte\u2011rendu est réservé à Idriss.",
  "Le compte\u2010rendu est réservé à Idriss.",
  "Le compte\u00a0rendu est réservé à Idriss.",
  "Les comptes rendus sont réservés à Idriss.",
  "Les Comptes-Rendus sont réservés à Idriss.",
];
const AUTRES = ["Il rend compte à Idriss.", "Le compte est rendu demain."];

const vtt = (paroles: string[]) =>
  `WEBVTT\n\n${paroles
    .map((texte, i) => `00:0${i}:00.000 --> 00:0${i}:30.000\n${texte}`)
    .join("\n\n")}\n`;
const exportMd = (paroles: string[]) =>
  [
    "# Comité",
    ...paroles.map((texte, i) => `**0${i}:00 · Participant 1**  ${texte} `),
  ].join("\n\n");

const numeros = (
  fichier: ReturnType<typeof passagesDuFichier>,
  extrait: string,
  tape?: boolean,
) =>
  rechercherPassages(fichier.passages, extrait, "", tape).trouves.map(
    ({ numero }) => numero,
  );

for (const [format, fichier] of [
  ["un VTT", passagesDuFichier(vtt([...ECRITURES, ...AUTRES]), VTT_MIME)],
  [
    "un export de Transcripts",
    passagesDuFichier(exportMd([...ECRITURES, ...AUTRES]), "text/markdown"),
  ],
] as const) {
  test(`dans ${format}, « compte rendu » et « compte-rendu » tapés trouvent les mêmes passages`, () => {
    expect(fichier.passages).toHaveLength(ECRITURES.length + AUTRES.length);
    const tous = ECRITURES.map((_, i) => i + 1);
    for (const tape of [
      "compte rendu",
      "compte-rendu",
      "« Compte Rendu »",
      "compte\u2011rendu",
      "compte\u00a0rendu",
    ])
      expect([tape, numeros(fichier, tape, true)]).toEqual([tape, tous]);
  });

  test(`dans ${format}, une citation du brouillon reste comparée telle quelle`, () => {
    // L'espace insécable vaut déjà une espace, et la casse ne compte pas (#1627).
    expect(numeros(fichier, "« le compte rendu est réservé »")).toEqual([1, 5]);
    expect(numeros(fichier, "« Le compte-rendu est réservé »")).toEqual([2]);
    expect(numeros(fichier, "« Les compte rendu »")).toEqual([]);
    expect(numeros(fichier, "« Le compte rendu est réservé à Paul. »")).toEqual(
      [],
    );
  });
}

test("un retour à la ligne entre les deux mots, avec ou sans trait d'union, ne cache pas le passage", () => {
  const fichier = passagesDuFichier(
    vtt(["Le compte\nrendu est prêt.", "Le compte-\nrendu est prêt."]),
    VTT_MIME,
  );
  expect(numeros(fichier, "compte rendu", true)).toEqual([1, 2]);
  expect(numeros(fichier, "compte-rendu", true)).toEqual([1, 2]);
});

test("le pluriel ne ramène que lui, et ce qui se trouvait déjà se trouve encore", () => {
  const fichier = passagesDuFichier(
    vtt([
      "Les tableaux prévisionnels sont prêts.",
      "Moi, je préfère attendre.",
      "Nous avons trois mois.",
      "Le courrier part demain.",
      "Le coût (200 €) est tenu.",
      "Rendez-vous lundi - ou mardi.",
    ]),
    VTT_MIME,
  );
  const trouve = (tape: string) => numeros(fichier, tape, true);
  expect(trouve("tableau prévisionnel")).toEqual([1]);
  expect(trouve("mois")).toEqual([3]);
  expect(trouve("cours")).toEqual([]);
  // Une partie de mot, une ponctuation ou un signe des expressions régulières se cherchent tels quels.
  expect(trouve("rendez vou")).toEqual([6]);
  expect(trouve("coût (200 €)")).toEqual([5]);
  expect(trouve("co.t")).toEqual([]);
  // Un trait d'union seul n'est pas une recherche vide, qui montrerait tout.
  expect(trouve("-")).toEqual([6]);
});

test("un trait qui n'unit pas deux mots garde son sens : un signe, ou deux répliques d'un même passage", () => {
  const fichier = passagesDuFichier(
    vtt([
      "Le budget monte de 110 %.",
      "Le budget varie de -10 % au plus.",
      "- Vous avez le compte ?\n- Rendu à Paul.",
      "- Vous avez le compte\n- Rendu à Paul.",
      "Le plan Covid-19 reste ouvert.",
    ]),
    VTT_MIME,
  );
  expect(numeros(fichier, "-10 %", true)).toEqual([2]);
  expect(numeros(fichier, "compte rendu", true)).toEqual([]);
  expect(numeros(fichier, "covid 19", true)).toEqual([5]);
});

test("chaque mot tapé vaut un mot entier du texte, sauf le dernier, qui peut en commencer un", () => {
  for (const [texte, tape, trouve] of [
    ["Les comptes rendus partent lundi.", "le compte rendu", true],
    ["Le procès-verbal est signé.", "procès verb", true],
    ["Elle le fait elle-même.", "le même", false],
    ["Les portes coupe-feu ferment.", "port coupe", false],
    ["Un compte prérendu.", "compte rendu", false],
    ["Il parle au moine.", "au mois", false],
    ["Une hausse de 10 %.", "-10 %", false],
    // Le « s » de « pas » ou de « vous » n'est pas le pluriel d'une fin de mot.
    ["Le comité n'a pas validé l'extrait.", "a validé l'extrait", false],
    ["Le comité a validé l'extrait.", "a validé l'extrait", true],
    ["Il n'a validé que l'annexe.", "il a validé", false],
    ["Venez-vous mardi ?", "ou mardi", false],
    ["Voici (comptes rendus joints) la suite.", "compte rendu", true],
    ["Trois projets d'ordres du jour.", "ordre du jour", true],
    ["Le décompte rendu hier.", "le compte rendu", false],
    // Dans Docs, la recherche suit la frappe : « compte- » trouve déjà « compte-rendu ».
    ["Le compte-rendu est prêt.", "compte-", true],
  ] as const) {
    const fichier = passagesDuFichier(vtt([texte]), VTT_MIME);
    expect([texte, tape, numeros(fichier, tape, true)]).toEqual([
      texte,
      tape,
      trouve ? [1] : [],
    ]);
  }
});

test("un très long texte collé se cherche sans erreur", () => {
  // Le moteur de Bun refuse une expression régulière de 50 000 mots, celui de Chromium, de 2 000.
  const long = "le compte rendu ".repeat(20_000).trim();
  const fichier = passagesDuFichier(
    vtt([long.replaceAll("compte rendu", "compte-rendu"), "Le compte rendu."]),
    VTT_MIME,
  );
  expect(numeros(fichier, long, true)).toEqual([1]);
  expect(numeros(fichier, `${long} approuvé`, true)).toEqual([]);
});

let realFetch: typeof fetch;
let servir: () => Response;
let lectures = 0;
let client: QueryClient;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    lectures++;
    return servir();
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  client?.clear();
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function ouvrir(source: PieceAComparer["source"], reponse: string) {
  client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription source={source} nom="Comité" reponse={reponse} />
    </QueryClientProvider>,
  );
  return { vue, user: userEvent.setup({ document }) };
}
const piece = {
  id: "5f0c3a8e-6b1d-4c57-9a2e-0d4b7e1f9c63",
  type: VTT_MIME,
} as const;

test("dans la fenêtre, la citation du brouillon reste introuvable même relancée ; les mots tapés trouvent le passage", async () => {
  const texte = vtt(["Le compte rendu est réservé à Idriss."]);
  servir = () =>
    new Response(texte, {
      headers: {
        "Content-Type": VTT_MIME,
        "Content-Length": String(new TextEncoder().encode(texte).length),
      },
    });
  const { vue, user } = ouvrir(
    piece,
    "« Le compte-rendu est réservé » (00:00)",
  );
  await user.click(vue.getByRole("button", { name: /^Relire à 00:00/ }));
  const lecteur = within(await vue.findByRole("dialog"));
  await lecteur.findByText("Citation introuvable dans les passages lus.");
  const champ = lecteur.getByLabelText<HTMLInputElement>("Citation ou extrait");
  expect(champ.value).toBe("Le compte-rendu est réservé");
  const bouton = lecteur.getByRole("button", { name: "Rechercher" });
  const avant = lectures;
  await user.click(bouton);
  // Une nouvelle lecture du fichier, et la même réponse.
  await waitFor(() => expect(lectures).toBe(avant + 1));
  await lecteur.findByText("Citation introuvable dans les passages lus.");

  await user.clear(champ);
  await user.type(champ, "compte-rendu");
  await user.click(bouton);
  await lecteur.findByText("Un passage retrouvé");
  // Le texte du fichier, avec sa propre écriture.
  expect(
    lecteur.getByText("Le compte rendu est réservé à Idriss."),
  ).toBeTruthy();
});

test("à la page suivante, les mots tapés trouvent encore les autres écritures", async () => {
  const texte = vtt([
    ...Array.from(
      { length: 9 },
      (_, i) => `Le compte-rendu ${i + 1} est prêt.`,
    ),
    "Bonjour.",
  ]);
  servir = () => new Response(texte, { headers: { "Content-Type": VTT_MIME } });
  const { vue, user } = ouvrir(piece, "Un brouillon sans repère.");
  await user.click(vue.getByRole("button", { name: "Rechercher dans Comité" }));
  const lecteur = within(await vue.findByRole("dialog"));
  await user.type(
    lecteur.getByLabelText("Citation ou extrait"),
    "compte rendu{Enter}",
  );
  await lecteur.findByText(/^9 passages possibles/);
  await user.click(lecteur.getByRole("button", { name: "Suivant" }));
  await lecteur.findByText("2 / 2");
  expect(lecteur.getByText("Le compte-rendu 9 est prêt.")).toBeTruthy();
});

test("dans une transcription lue dans Docs, les mots tapés trouvent aussi « compte-rendu », pas la citation du brouillon", async () => {
  servir = () =>
    Response.json({
      title: "Comité du 14",
      passages: [
        { number: 1, speaker: "Léa", text: "Bonjour.", time: "00:05" },
        {
          number: 2,
          speaker: "Zoé",
          text: "Le compte-rendu est réservé à Idriss.",
          time: "01:27",
        },
      ],
    });
  const { vue, user } = ouvrir(
    {
      type: "docs",
      id: "/api/threads/thread-1/docs-transcripts/source",
      hasTimestamps: true,
    },
    "Diffusion : « Le compte rendu est réservé ».",
  );
  await user.click(vue.getByRole("button", { name: "Rechercher dans Comité" }));
  const lecteur = within(await vue.findByRole("dialog"));
  const champ = await lecteur.findByLabelText(
    "Passage, repère ou mots prononcés",
  );
  await user.type(champ, "compte rendu");
  // Un seul passage retrouvé s'affiche avec son voisin.
  expect(
    lecteur.getByText("Le compte-rendu est réservé à Idriss."),
  ).toBeTruthy();
  expect(lecteur.queryByText(/^Aucun passage correspondant/)).toBeNull();

  await user.click(
    lecteur.getByRole("button", {
      name: "Rechercher « Le compte rendu est réservé » dans la transcription",
    }),
  );
  expect(await lecteur.findByText(/^Aucun passage correspondant/)).toBeTruthy();
});
