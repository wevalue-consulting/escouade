// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SRT_MIME, VTT_MIME } from "@openbot/shared/attachments";
import {
  DEBUT_EXPORT_TRANSCRIPTS_OCTETS,
  debutEstExportTranscripts,
  EXPORT_TRANSCRIPTS_HEADER,
  TYPES_EXPORT_TRANSCRIPTS,
} from "@openbot/shared/export-transcripts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ChatTranscript,
  TranscriptAttachments,
} from "@/components/channels/chat-transcript";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import {
  RechercheTranscription,
  RelireTranscription,
} from "@/components/channels/relire-transcription";
import {
  citationsDuBrouillon,
  estExportServi,
  lireTranscription,
  passagesDuFichier,
  rechercherPassages,
  repere,
  sourceDeTranscription,
} from "@/components/channels/transcription";
import { attachmentUrl, MAX_FILE_BYTES } from "@/lib/channels/attachments";
import { watchRefusals } from "@/lib/client";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

const srt = readFileSync(
  new URL(
    "../../docs/guide/exemples/reunion/comite-accueil.srt",
    import.meta.url,
  ),
  "utf8",
);
const vtt = `WEBVTT

NOTE Ne pas prendre ce commentaire pour une intervention
00:00.000 --> 00:01.000
Interdit

00:04.010 --> 00:06.010 align:start
<v Léa>Décision reportée.</v>

identifiant
00:00:07.000 --> 00:00:11.350
Décision reportée.

00:00:12.000 --> 00:00:14.000
<img src="https://invalid.example">L'essai continue.`;
const id = "11b84cec-bd3b-41fd-a506-994a95d73db3";
const source = { id, type: SRT_MIME } as const;
const url = attachmentUrl(id);
let realFetch: typeof fetch;
/**
 * La route de la pièce, comme le serveur la sert : #1514, l'en-tête d'un export
 * de Transcripts est posé par la règle partagée que la route applique, sur le
 * même début du fichier.
 */
function reponse(
  texte: string | Uint8Array<ArrayBuffer> = srt,
  type: string = SRT_MIME,
  status = 200,
) {
  const octets =
    typeof texte === "string" ? new TextEncoder().encode(texte) : texte;
  const exportTranscripts =
    TYPES_EXPORT_TRANSCRIPTS.has(type) &&
    debutEstExportTranscripts(
      octets.subarray(0, DEBUT_EXPORT_TRANSCRIPTS_OCTETS),
      octets.length <= DEBUT_EXPORT_TRANSCRIPTS_OCTETS,
    );
  return new Response(texte, {
    status,
    headers: {
      "Content-Type": type,
      "Content-Length": String(octets.length),
      ...(exportTranscripts ? { [EXPORT_TRANSCRIPTS_HEADER]: "1" } : {}),
    },
  });
}
let envoyer: (init?: RequestInit) => Response | Promise<Response>;
let appels: Array<{ url: string; init?: RequestInit }> = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    appels.push({ url: String(input), init });
    return envoyer(init);
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  appels = [];
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

test("l'exemple SRT du guide conserve les débuts, les sauts de ligne et les étiquettes de voix", () => {
  const { passages, incomplet } = passagesDuFichier(
    srt.replaceAll("\n", "\r\n"),
    SRT_MIME,
  );
  expect(incomplet).toBe(false);
  expect(passages).toHaveLength(5);
  expect(passages.map((p) => Boolean(p.paroles[0].voix))).toEqual([
    true,
    false,
    true,
    false,
    true,
  ]);
  const citation = "« La proposition de report à septembre est écartée. »";
  for (const debut of [
    "00:07",
    "00:00:07,100",
    "0:07.100",
    "00:07,10",
    "0:07.10",
  ]) {
    const { trouves, decale } = rechercherPassages(passages, citation, debut);
    expect(trouves).toEqual([passages[1]]);
    expect(trouves[0].paroles[0].texte).toContain("report\nà septembre");
    expect(decale).toBe(false);
  }
  expect(rechercherPassages(passages, citation, "00:07.101").decale).toBe(true);
  expect(rechercherPassages(passages, citation, "00:04").decale).toBe(true);
  expect(rechercherPassages(passages, "", "00:11").trouves).toEqual([
    passages[2],
  ]);
  expect(
    rechercherPassages(passages, "proposition adoptée", "00:07").trouves,
  ).toHaveLength(0);
  for (const valeur of [
    "-1:00",
    "00:60",
    "07:60:03",
    "4",
    "03:00.1",
    "03:00.1234",
    "1:00:5",
    "00:03,012 mauvais",
  ])
    expect(repere(valeur)).toBeUndefined();
});

test("VTT, un commentaire est écarté et le même extrait à deux repères reste ambigu", () => {
  const { passages, incomplet } = passagesDuFichier(vtt, VTT_MIME);
  expect(incomplet).toBe(false);
  expect(passages).toHaveLength(3);
  expect(passages.map((p) => Boolean(p.paroles[0].voix))).toEqual([
    true,
    false,
    false,
  ]);
  expect(rechercherPassages(passages, "Interdit", "").trouves).toHaveLength(0);
  expect(
    rechercherPassages(passages, "Décision reportée.", "00:07").trouves,
  ).toEqual(passages.slice(0, 2));
  expect(
    rechercherPassages(passages, "L\u2019essai continue.", "").trouves,
  ).toEqual([passages[2]]);
});

test("un passage vide ou douteux et la limite de lecture du modèle sont signalés séparément", () => {
  for (const fin of [
    "00:00:25,000 --> 00:00:28,000",
    "00:13 -->",
    "[transcription tronquée]",
    "6",
    "6\n00:00:25,000 --> 00:00:24,000\nFin",
  ]) {
    expect(passagesDuFichier(`${srt}\n\n${fin}`, SRT_MIME).incomplet).toBe(
      true,
    );
  }
  const longue = passagesDuFichier(
    `${vtt + "x".repeat(120_000)}Suite`,
    VTT_MIME,
  );
  expect(longue.limiteModele).toBe(true);
  expect(longue.incomplet).toBe(false);
  expect(rechercherPassages(longue.passages, "Suite", "").trouves).toHaveLength(
    1,
  );
});

test("seuls un identifiant local concordant et un format de sous-titres servi ouvrent la relecture", () => {
  const h = reponse().headers;
  expect(sourceDeTranscription(id, url, h)?.type).toBe(SRT_MIME);
  expect(
    sourceDeTranscription(
      id,
      url,
      reponse(vtt, "text/vtt;charset=utf-8").headers,
    )?.type,
  ).toBe(VTT_MIME);
  for (const autre of [
    `https://invalid.example/${id}`,
    `${url}?fichier`,
    `${url}/../`,
    attachmentUrl(crypto.randomUUID()),
  ])
    expect(sourceDeTranscription(id, autre, h)).toBeUndefined();
  expect(
    sourceDeTranscription("../autre", attachmentUrl("../autre"), h),
  ).toBeUndefined();
  expect(
    sourceDeTranscription(id, url, reponse(srt, "text/html").headers),
  ).toBeUndefined();
});

test("seul un refus de session vérifie le compte qui a ouvert la transcription", async () => {
  let session = 0;
  const controles: number[] = [];
  const arreter = watchRefusals(() => {
    const depart = session;
    return () => controles.push(depart);
  });
  try {
    for (const [status, code] of [
      [403, "attachment.forbidden"],
      [404, "attachment.not_found"],
      [401, "auth.sign_in_required"],
      [403, "auth.no_access"],
    ] as const) {
      envoyer = () => {
        session++;
        return Response.json({ code }, { status });
      };
      const lecture = await lireTranscription(
        source,
        new AbortController().signal,
      );
      expect(lecture.erreur).toBe("indisponible");
    }
    expect(controles).toEqual([2, 3]);
  } finally {
    arreter();
  }
});

test("pas de lecture partielle, mal encodée, hors limite ni d'autre format", async () => {
  const lire = () => lireTranscription(source, new AbortController().signal);
  for (const status of [401, 403, 404, 500, 503]) {
    envoyer = () => reponse(srt, SRT_MIME, status);
    expect((await lire()).erreur).toBe("indisponible");
  }
  envoyer = () => reponse(vtt, VTT_MIME);
  expect((await lire()).erreur).toBe("indisponible");
  envoyer = () => reponse(srt, SRT_MIME, 206);
  expect((await lire()).erreur).toBe("partielle");
  envoyer = () => reponse(srt);
  expect(
    (
      await lireTranscription(
        { ...source, taille: 12 },
        new AbortController().signal,
      )
    ).erreur,
  ).toBe("partielle");
  envoyer = () => reponse("x".repeat(MAX_FILE_BYTES + 1));
  expect((await lire()).erreur).toBe("partielle");
  // #1618. Un fichier qui commence en UTF-8 et ne l'est plus plus loin. Un premier caractère qui
  // n'est pas de l'UTF-8, lui, se lit en Windows-1252, comme au serveur.
  envoyer = () =>
    new Response(Uint8Array.from([0xc3, 0xa9, 0xff]), {
      headers: { "Content-Type": SRT_MIME },
    });
  await expect(lire()).rejects.toThrow();
});

test("la tuile envoyée réutilise le HEAD et perd la commande à la déconnexion", async () => {
  envoyer = () => reponse();
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <TranscriptAttachments
        attachments={[
          {
            id: "tour:1",
            attachmentId: id,
            url,
            filename: "comité.srt",
            modality: "document",
          },
        ]}
      />
    </QueryClientProvider>,
  );
  expect(
    await vue.findByRole("button", {
      name: "Relire la transcription comité.srt",
    }),
  ).toBeTruthy();
  expect(appels.map((a) => [a.url, a.init?.method])).toEqual([[url, "HEAD"]]);
  await act(async () => forgetOfflineOutbox());
  expect(vue.queryByRole("button")).toBeNull();
  client.clear();
});

test("le texte n'est pas envoyé. Un nouveau contrôle d'accès retire la lecture avant une réponse 404", async () => {
  envoyer = () => reponse();
  const vue = render(<RechercheTranscription source={source} />);
  await vue.findByText(/Le comité retient/);
  const citation = vue.getByLabelText("Citation ou extrait");
  const temps = vue.getByLabelText("Début du passage");
  const user = userEvent.setup({ document });
  await user.type(citation, "report à septembre");
  await user.type(temps, "00:04");
  expect(vue.queryByText(/Le comité retient/)).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Rechercher" }));
  await vue.findByText("Le début indiqué ne correspond pas à la citation.");
  expect(vue.getByText("Aucune étiquette de voix repérée")).toBeTruthy();
  expect(vue.getByText(/La proposition de report/)).toBeTruthy();
  expect(vue.queryByText(/Participant 1/)).toBeNull();
  let liberer!: (r: Response) => void;
  envoyer = () =>
    new Promise((resolve) => {
      liberer = resolve;
    });
  fireEvent.click(vue.getByRole("button", { name: "Rechercher" }));
  expect(vue.queryByText(/La proposition de report/)).toBeNull();
  await act(async () => liberer(reponse(srt, SRT_MIME, 404)));
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryByText(/La proposition de report/)).toBeNull();
  expect(appels).toHaveLength(3);
  for (const a of appels) {
    expect(a.url).toBe(url);
    expect(a.init).toMatchObject({
      method: "GET",
      cache: "no-store",
      mode: "same-origin",
      redirect: "error",
      credentials: "same-origin",
    });
    if (!a.init) throw new Error("Options de lecture absentes.");
    expect(a.init.body).toBeUndefined();
  }
});

test("le contexte ne révèle aucun voisin si l'accès a été retiré depuis la recherche", async () => {
  envoyer = () => reponse();
  const vue = render(
    <RechercheTranscription source={source} debutInitial="00:07" />,
  );
  await vue.findByText(/La proposition de report/);
  let repondre!: (r: Response) => void;
  envoyer = () =>
    new Promise((resolve) => {
      repondre = resolve;
    });
  fireEvent.click(vue.getByRole("button", { name: /^Voir le contexte/ }));
  expect(vue.queryByText(/Le comité retient/)).toBeNull();
  await act(async () => repondre(reponse(srt, SRT_MIME, 403)));
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryByRole("listitem")).toBeNull();
  expect(appels.map((a) => [a.url, a.init?.method, a.init?.cache])).toEqual([
    [url, "GET", "no-store"],
    [url, "GET", "no-store"],
  ]);
});

test("un retour au premier plan vérifie les droits, même si une ancienne lecture réussit plus tard", async () => {
  let liberer!: (r: Response) => void;
  envoyer = () =>
    new Promise((resolve) => {
      liberer = resolve;
    });
  const vue = render(<RechercheTranscription source={source} />);
  await waitFor(() => expect(appels).toHaveLength(1));
  envoyer = () => reponse(srt, SRT_MIME, 403);
  fireEvent(window, new Event("focus"));
  await vue.findByText(/Lecture impossible/);
  expect(appels[0].init?.signal?.aborted).toBe(true);
  await act(async () => liberer(reponse()));
  expect(vue.queryByText(/Le comité retient/)).toBeNull();
  envoyer = () => reponse();
  fireEvent(window, new Event("online"));
  await vue.findByText(/Le comité retient/);
});

test("au clavier, copier le seul passage SRT choisi conserve son début et ses lignes sans inventer de voix", async () => {
  envoyer = () => reponse();
  const user = userEvent.setup({ document });
  const ecrire = spyOn(navigator.clipboard, "writeText").mockResolvedValue(
    undefined,
  );
  try {
    const vue = render(<RechercheTranscription source={source} />);
    const bouton = await vue.findByRole("button", {
      name: "Copier le passage 2 à 00:00:07,100",
    });
    expect(ecrire).not.toHaveBeenCalled();
    bouton.focus();
    await user.keyboard("{Enter}");
    const retour = await vue.findByText("Copié");
    expect(retour.closest('[role="status"]')).toBeTruthy();
    expect(retour.closest("li")).toBe(bouton.closest("li"));
    expect(document.activeElement).toBe(bouton);
    expect(ecrire.mock.calls).toEqual([
      ["[00:00:07,100] La proposition de report\nà septembre est écartée."],
    ]);
    expect(appels.map((a) => [a.url, a.init?.method])).toEqual([[url, "GET"]]);
  } finally {
    ecrire.mockRestore();
  }
});

test("VTT, copier les voix visibles en anglais sans les balises ni les passages voisins", async () => {
  const contenu = `WEBVTT

01:20.000 --> 01:24.000
<v Farah>Une proposition.</v>

00:01:27.000 --> 00:01:31.000 align:start
<v Luc><b>Nous refusons</b> la suppression.</v>
<v Zoé>Samedi &amp; dimanche.</v>

01:32.000 --> 01:34.000
<i></i>`;
  envoyer = () => reponse(contenu, VTT_MIME);
  const ecrire = spyOn(navigator.clipboard, "writeText").mockResolvedValue(
    undefined,
  );
  setLocale("en");
  try {
    const vue = render(
      <RechercheTranscription source={{ id, type: VTT_MIME }} />,
    );
    const bouton = await vue.findByRole("button", {
      name: "Copy passage 2 at 00:01:27.000",
    });
    expect(vue.getAllByRole("button", { name: /^Copy passage/ })).toHaveLength(
      2,
    );
    fireEvent.click(bouton);
    await vue.findByText("Copied");
    expect(ecrire.mock.calls).toEqual([
      [
        "[00:01:27.000] Luc : Nous refusons la suppression.\n\nZoé : Samedi & dimanche.",
      ],
    ]);
    expect(appels).toHaveLength(1);
  } finally {
    ecrire.mockRestore();
    setLocale("fr");
  }
});

test("la copie distingue une fin de voix VTT d'un simple retour à la ligne", async () => {
  envoyer = () =>
    reponse(
      `WEBVTT

00:03.000 --> 00:04.000
<v Luc>Oui.
Non.</v>

00:05.000 --> 00:06.000
<v Luc>Oui.</v>Non.`,
      VTT_MIME,
    );
  const ecrire = spyOn(navigator.clipboard, "writeText").mockResolvedValue(
    undefined,
  );
  try {
    const vue = render(
      <RechercheTranscription source={{ id, type: VTT_MIME }} />,
    );
    const boutons = await vue.findAllByRole("button", {
      name: /^Copier le passage/,
    });
    expect(boutons).toHaveLength(2);
    for (const bouton of boutons) fireEvent.click(bouton);
    await vue.findByText("Copié");
    expect(ecrire.mock.calls).toEqual([
      ["[00:03.000] Luc : Oui.\nNon."],
      ["[00:05.000] Luc : Oui.\n\nNon."],
    ]);
  } finally {
    ecrire.mockRestore();
  }
});

test("après un refus de copie, le passage reste lisible et une nouvelle tentative peut réussir", async () => {
  envoyer = () => reponse();
  const ecrire = spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new DOMException("Refus", "NotAllowedError"))
    .mockResolvedValue(undefined);
  try {
    const vue = render(<RechercheTranscription source={source} />);
    const bouton = await vue.findByRole("button", {
      name: "Copier le passage 3 à 00:00:11,040",
    });
    const texte = vue.getByText(/Je préparerai/);
    fireEvent.click(bouton);
    const erreur = await vue.findByText("Échec de la copie");
    expect(erreur.closest('[role="status"]')).toBeTruthy();
    expect(vue.queryByText("Copié")).toBeNull();
    expect(vue.getByText(/Je préparerai/)).toBe(texte);
    fireEvent.click(bouton);
    await vue.findByText("Copié");
    expect(vue.queryByText("Échec de la copie")).toBeNull();
    const extrait =
      "[00:00:11,040] Participant 2 : Je préparerai\nla note pour le 12 juin.";
    expect(ecrire.mock.calls).toEqual([[extrait], [extrait]]);
    expect(appels).toHaveLength(1);
  } finally {
    ecrire.mockRestore();
  }
});

test("deux citations identiques, un refus tardif ne remplace pas le résultat de la dernière copie", async () => {
  envoyer = () => reponse(vtt, VTT_MIME);
  let refuser!: (raison: Error) => void;
  const premiere = new Promise<void>((_, reject) => {
    refuser = reject;
  });
  const ecrire = spyOn(navigator.clipboard, "writeText")
    .mockReturnValueOnce(premiere)
    .mockResolvedValue(undefined);
  try {
    const vue = render(
      <RechercheTranscription source={{ id, type: VTT_MIME }} />,
    );
    const premier = await vue.findByRole("button", {
      name: "Copier le passage 1 à 00:04.010",
    });
    const second = vue.getByRole("button", {
      name: "Copier le passage 2 à 00:00:07.000",
    });
    fireEvent.click(premier);
    expect(vue.queryByText("Copié")).toBeNull();
    fireEvent.click(second);
    await vue.findByText("Copié");
    await act(async () => refuser(new Error("Refus tardif")));
    expect(vue.queryByText("Échec de la copie")).toBeNull();
    expect(vue.getByText("Copié").closest("li")).toBe(second.closest("li"));
    expect(ecrire.mock.calls).toEqual([
      ["[00:04.010] Léa : Décision reportée."],
      ["[00:00:07.000] Décision reportée."],
    ]);
  } finally {
    ecrire.mockRestore();
  }
});

test("VTT, les deux passages identiques restent visibles et les balises ne sont pas interprétées", async () => {
  envoyer = () => reponse(vtt, VTT_MIME);
  const vue = render(
    <RechercheTranscription source={{ id, type: VTT_MIME }} />,
  );
  await vue.findByText(/L'essai continue/);
  expect(vue.container.querySelector("img")).toBeNull();
  const user = userEvent.setup({ document });
  const champ = vue.getByLabelText("Citation ou extrait");
  await user.type(champ, "Décision reportée");
  fireEvent.click(vue.getByRole("button", { name: "Rechercher" }));
  await vue.findByText(/2 passages possibles/);
  expect(vue.getByText(/00:04.010/)).toBeTruthy();
  expect(vue.getByText(/00:00:07.000/)).toBeTruthy();
  await user.clear(champ);
  await user.type(champ, "Décision validée");
  fireEvent.click(vue.getByRole("button", { name: "Rechercher" }));
  await vue.findByText(/Citation introuvable/);
});

test("l'ouverture au clavier recharge la pièce, et fermer puis rouvrir oublie la première réponse", async () => {
  const fichier = reponse();
  envoyer = (init) =>
    init?.method === "HEAD"
      ? new Response(null, { headers: fichier.headers })
      : reponse();
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <TranscriptAttachments
        attachments={[
          {
            id: "tour:1",
            attachmentId: id,
            url,
            filename: "comité.srt",
            modality: "document",
          },
        ]}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  const tuile = await vue.findByRole("button", {
    name: "Relire la transcription comité.srt",
  });
  tuile.focus();
  await user.keyboard("{Enter}");
  await vue.findByText(/Le comité retient/);
  expect(vue.queryByRole("region", { name: "Réponse du collègue" })).toBeNull();
  const champ = vue.getByLabelText("Citation ou extrait");
  await user.type(champ, "site Nord{Enter}");
  await vue.findByText("Un passage retrouvé");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(vue.queryByText(/Le comité retient/)).toBeNull());
  envoyer = () => reponse(srt, SRT_MIME, 404);
  await user.click(tuile);
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryByText(/Le comité retient/)).toBeNull();
  expect(
    (vue.getByLabelText("Citation ou extrait") as HTMLInputElement).value,
  ).toBe("");
  client.clear();
});

test("SRT, le contexte suit la neuvième citation identique au même repère sans modifier la recherche ni la copie", async () => {
  const contenu = Array.from({ length: 10 }, (_, i) =>
    srt.replace("Le budget", `Le budget ${i + 1}`),
  ).join("\n");
  envoyer = () => reponse(contenu);
  const user = userEvent.setup({ document });
  const ecrire = spyOn(navigator.clipboard, "writeText").mockResolvedValue(
    undefined,
  );
  try {
    const vue = render(<RechercheTranscription source={source} />);
    await vue.findByText("50 passages");
    expect(vue.queryByRole("button", { name: /^Voir le contexte/ })).toBeNull();
    const champ = vue.getByLabelText("Citation ou extrait") as HTMLInputElement;
    await user.type(champ, "Je préparerai");
    await user.type(vue.getByLabelText("Début du passage"), "00:04{Enter}");
    await user.click(await vue.findByRole("button", { name: "Suivant" }));
    await vue.findByText("2 / 2");
    vue.getAllByRole("button", { name: /^Copier le passage/ })[0].focus();
    await user.tab();
    expect(document.activeElement).toBe(
      vue.getAllByRole("button", { name: /^Voir le contexte/ })[0],
    );
    await user.keyboard("{Enter}");
    await vue.findByText(/Le budget 9 reste/);
    expect(document.activeElement).toBe(
      vue.getByRole("button", { name: /^Masquer le contexte/, expanded: true }),
    );
    expect(champ.value).toBe("Je préparerai");
    expect(vue.getByText(/10 passages possibles/)).toBeTruthy();
    expect(vue.getByText(/Le début indiqué ne correspond pas/)).toBeTruthy();
    expect(vue.getByText("2 / 2")).toBeTruthy();
    expect(vue.getAllByRole("listitem")).toHaveLength(2);
    expect(vue.getAllByText("Participant 1")).toHaveLength(2);
    expect(vue.getByText(/00:00:04,200 –/)).toBeTruthy();
    expect(vue.getByText(/La proposition de report/)).toBeTruthy();
    expect(vue.getByText(/Envoie la note/)).toBeTruthy();
    const copies = vue.getAllByRole("button", { name: /^Copier le passage/ });
    expect(copies).toHaveLength(2);
    await user.click(copies[0]);
    expect(ecrire.mock.calls).toEqual([
      [
        "[00:00:11,040] Participant 2 : Je préparerai\nla note pour le 12 juin.",
      ],
    ]);
    await user.click(vue.getByRole("button", { name: "Précédent" }));
    await vue.findByText("1 / 2");
    expect(vue.queryByText(/Le budget/)).toBeNull();
  } finally {
    ecrire.mockRestore();
  }
});

test("VTT, aux deux extrémités du fichier le contexte s'ouvre uniquement du côté disponible", async () => {
  envoyer = () => reponse(vtt, VTT_MIME);
  setLocale("en");
  try {
    const vue = render(
      <RechercheTranscription
        source={{ id, type: VTT_MIME }}
        debutInitial="00:04"
      />,
    );
    fireEvent.click(await vue.findByRole("button", { name: /^Show context/ }));
    await vue.findByText("After this passage");
    expect(vue.queryByText("Before this passage")).toBeNull();
    expect(vue.getByText(/L'essai continue/)).toBeTruthy();
    fireEvent.click(vue.getByRole("button", { name: /^Hide context/ }));
    expect(vue.queryByText(/L'essai continue/)).toBeNull();
    const user = userEvent.setup({ document });
    const debut = vue.getByLabelText("Passage start");
    await user.clear(debut);
    await user.type(debut, "00:12{Enter}");
    fireEvent.click(await vue.findByRole("button", { name: /^Show context/ }));
    await vue.findByText("Before this passage");
    expect(vue.queryByText("After this passage")).toBeNull();
    expect(vue.getByText("Léa")).toBeTruthy();
    expect(vue.getAllByText("Décision reportée.")).toHaveLength(2);
  } finally {
    setLocale("fr");
  }
});

test("chaque page relit les droits et n'affiche qu'un nombre borné de passages", async () => {
  envoyer = () => reponse(srt.repeat(3));
  const vue = render(<RechercheTranscription source={source} />);
  await vue.findByText(/15 passages/);
  expect(vue.getAllByRole("listitem")).toHaveLength(8);
  fireEvent.click(vue.getByRole("button", { name: "Suivant" }));
  await vue.findByText("2 / 2");
  expect(vue.getAllByRole("listitem")).toHaveLength(7);
  expect(document.activeElement).toBe(
    vue.getByRole("button", { name: "Rechercher" }),
  );
  envoyer = () => reponse(srt, SRT_MIME, 401);
  fireEvent.click(vue.getByRole("button", { name: "Précédent" }));
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryAllByRole("listitem")).toEqual([]);
  expect(appels).toHaveLength(3);
});

for (const type of [SRT_MIME, VTT_MIME] as const) {
  test(`${type} : la même citation mise en forme à deux repères reste ambiguë`, () => {
    const s =
      type === SRT_MIME
        ? "1\n00:00:03,000 --> 00:00:04,040\nParticipant 1: Le report à <i>septembre</i> est écarté.\n\n2\n00:00:09,000 --> 00:00:11,000\n<i>Le report à septembre est écarté.</i>"
        : "WEBVTT\n\n00:03.000 --> 00:04.040\n<v Léa>Le report à <i>septembre</i> est écarté.</v>\n\n00:09.000 --> 00:11.000\n<i>Le report à septembre est écarté.</i>";
    const { passages, incomplet } = passagesDuFichier(s, type);
    const citation = "Le report à septembre est écarté.";
    expect(incomplet).toBe(false);
    expect(passages).toHaveLength(2);
    expect(rechercherPassages(passages, citation, "00:03")).toEqual({
      trouves: passages,
      decale: false,
    });
    expect(rechercherPassages(passages, citation, "00:07")).toEqual({
      trouves: passages,
      decale: true,
    });
  });
}

test("chaque voix VTT reste séparée et ne se prolonge ni après sa fermeture ni au passage suivant", () => {
  const contenu =
    "<v.equipe Jules>Le <b>site Nord</b></v> reste <c.rouge>fermé</c>.\n<v Ana>Je confirme.</v><v>Sans nom.</v>";
  const { passages } = passagesDuFichier(
    `WEBVTT\n\n00:03.000 --> 00:04.040\n${contenu}\n\n00:09.000 --> 00:11.000\nDécision : à confirmer.`,
    VTT_MIME,
  );
  expect(passages[0].original).toBe(contenu);
  expect(passages[0].paroles.map((p) => [p.voix ?? null, p.texte])).toEqual([
    ["Jules", "Le site Nord"],
    [null, "reste fermé."],
    ["Ana", "Je confirme."],
    [null, "Sans nom."],
  ]);
  expect(passages[1].paroles[0].voix).toBeUndefined();
  expect(rechercherPassages(passages, "Jules", "").trouves).toHaveLength(0);
  expect(
    rechercherPassages(passages, "site Nord reste", "").trouves,
  ).toHaveLength(0);
  expect(
    rechercherPassages(passages, "reste fermé.", "00:03").trouves,
  ).toHaveLength(1);
});

test("les participants SRT ne sont pas joints à leur parole, les ponctuations ordinaires ne nomment personne", () => {
  const { passages } = passagesDuFichier(
    "1\n00:00:03,000 --> 00:00:04,040\nParticipant 1: En attente.\nParticipant 2: Deux <u>jours</u>.\n\n2\n00:00:09,000 --> 00:00:11,000\nBudget : 2 < 3 et 5 > 4.",
    SRT_MIME,
  );
  expect(passages[0].paroles).toEqual([
    { voix: "Participant 1", texte: "En attente." },
    { voix: "Participant 2", texte: "Deux jours." },
  ]);
  expect(passages[1].paroles[0].voix).toBeUndefined();
  expect(rechercherPassages(passages, "2 < 3 et 5 > 4.", "").trouves).toEqual([
    passages[1],
  ]);
  expect(
    rechercherPassages(passages, "En attente. Deux jours.", "").trouves,
  ).toHaveLength(0);
});

test("le texte original se déplie à la demande et les balises étrangères ou encodées ne sont jamais exécutées", async () => {
  const contenu =
    '<v Ana>Il reste <i>quatre</i> places.</v>\n<v &lt;img&gt;>&lt;i&gt; &amp;lt; <img src="https://invalid.example"></v>';
  envoyer = () =>
    reponse(`WEBVTT\n\n00:03.000 --> 00:04.040\n${contenu}`, VTT_MIME);
  const vue = render(
    <RechercheTranscription source={{ id, type: VTT_MIME }} />,
  );
  await vue.findByText("Il reste quatre places.");
  expect(vue.getByText("Ana")).toBeTruthy();
  expect(vue.getByText("<img>")).toBeTruthy();
  expect(
    vue.getByText('<i> &lt; <img src="https://invalid.example">'),
  ).toBeTruthy();
  expect(vue.container.textContent).not.toContain("<v Ana>");
  const original = vue.getByText("Texte original");
  const user = userEvent.setup({ document });
  await user.click(original);
  await waitFor(() => expect(vue.container.textContent).toContain(contenu));
  expect(vue.container.querySelector("img,i,v")).toBeNull();
  expect(appels).toHaveLength(1);
});

for (const ligne of [
  "Participant 2: Non.",
  "- Participant 2 : Non.",
  "— Participant 2 : Non.",
  "Participant\u00a02 : Non.",
  "Participant\u202f2 : Non.",
  "Participant 2\u00a0: Non.",
  "Participant 2\u202f: Non.",
  "<i>Participant 2\u00a0: Non.</i>",
  "–\u00a0<b>Participant\u202f2</b>\u202f:\u00a0Non.",
  "<i>Participant 2: Non.</i>",
  "<i>Participant 2:</i> Non.",
  "<b>Participant 2</b>: Non.",
  '<font color="red"><b>Participant 2</b></font>: <i>Non.</i>',
]) {
  test(`deux voix SRT au même repère, changement explicite avec ${ligne}`, () => {
    const contenu = `Participant 1: Présent.\n${ligne}`;
    const { passages, incomplet } = passagesDuFichier(
      `1\n00:00:03,000 --> 00:00:06,000\n${contenu}`,
      SRT_MIME,
    );
    expect(incomplet).toBe(false);
    expect(passages[0].original).toBe(contenu);
    expect(passages[0].paroles).toEqual([
      { voix: "Participant 1", texte: "Présent." },
      { voix: "Participant 2", texte: "Non." },
    ]);
    expect(rechercherPassages(passages, "Non.", "00:03")).toEqual({
      trouves: passages,
      decale: false,
    });
    expect(
      rechercherPassages(passages, "Présent. Non.", "").trouves,
    ).toHaveLength(0);
  });
}

test("les balises étrangères ou encodées du SRT ne nomment personne et ne prolongent pas la première voix", () => {
  const contenu =
    "Participant 1: Présent.\n&lt;i&gt;Participant 2: Non.&lt;/i&gt;\n<x>Participant 3: 2 < 3 et 5 > 4.</x>";
  const { passages } = passagesDuFichier(
    `1\n00:00:03,000 --> 00:00:06,000\n${contenu}`,
    SRT_MIME,
  );
  expect(passages[0].original).toBe(contenu);
  expect(passages[0].paroles.map((p) => [p.voix ?? null, p.texte])).toEqual([
    ["Participant 1", "Présent."],
    [null, "<i>Participant 2: Non.</i>"],
    [null, "<x>Participant 3: 2 < 3 et 5 > 4.</x>"],
  ]);
  expect(
    rechercherPassages(passages, "2 < 3 et 5 > 4.", "00:03").trouves,
  ).toHaveLength(1);
});

test("SRT, les espaces et tirets du propos restent littéraux même si un autre participant est mentionné", () => {
  const contenu =
    "Participant 1 : Budget\u202f: 5\u00a0€.\n— Le Participant 2 est absent.\n— Participant\u00a03 est attendu.";
  const { passages } = passagesDuFichier(
    `1\n00:00:03,000 --> 00:00:06,000\n${contenu}`,
    SRT_MIME,
  );
  expect(passages[0].original).toBe(contenu);
  expect(passages[0].paroles.map((p) => [p.voix ?? null, p.texte])).toEqual([
    [
      "Participant 1",
      "Budget\u202f: 5\u00a0€.\n— Le Participant 2 est absent.",
    ],
    [null, "— Participant\u00a03 est attendu."],
  ]);
});

test("repères dans le texte, sans dupliquer les boutons ni reprendre les adresses des liens", () => {
  const texte =
    "**[00:58]** puis 00:01:07,100. Encore 00:58. [Lien](https://exemple.fr/00:01) 00:80 01:04.500";
  expect(citationsDuBrouillon(texte)).toEqual([
    { debut: "00:58", position: texte.indexOf("00:58") },
    { debut: "00:01:07,100", position: texte.indexOf("00:01:07,100") },
    { debut: "01:04.500", position: texte.indexOf("01:04.500") },
  ]);
});

test("une fin de plage ne devient un raccourci que si elle est citée séparément", () => {
  const texte =
    "00:04,01-00:06,02 puis *« Seulement le paragraphe sur le décalage »* – 00:01:40.000 à 00:01:48.000. [00:06,02] [Lien](https://exemple.fr/00:12.03) 00:13.1234";
  expect(citationsDuBrouillon(texte)).toEqual([
    { debut: "00:04,01", position: 0 },
    {
      debut: "00:01:40.000",
      position: texte.indexOf("00:01:40.000"),
      citation: "Seulement le paragraphe sur le décalage",
    },
    { debut: "00:06,02", position: texte.lastIndexOf("00:06,02") },
  ]);
});

test("#1311, seule la citation adjacente accompagne le début de la plage VTT", () => {
  const texte = `[Séance](https://exemple.fr/00:01:02)
  *"Aurez-vous les chiffres ?"*
  *"Je ne peux pas m'engager sur une date."*
  *(00:01:02 --> 00:01:08)*

   - *Extrait* : *« Le conseil écarte toute réservation automatique. »*
     **→ 00:01:29 --> 00:01:39**`;
  expect(citationsDuBrouillon(texte)).toEqual([
    {
      debut: "00:01:02",
      citation: "Je ne peux pas m'engager sur une date.",
      position: texte.lastIndexOf("00:01:02"),
    },
    {
      debut: "00:01:29",
      citation: "Le conseil écarte toute réservation automatique.",
      position: texte.indexOf("00:01:29"),
    },
  ]);
});

test("#1311, un paragraphe, un changement de personne ou un commentaire séparent la citation du repère", () => {
  const texte = `*« Aucun délai. »*

  *(00:01:02 --> 00:01:08)*
*« On attend. »* – Nadir (00:00:23)
*« Je vous lis la délibération. »* (contenu non détaillé)
  **→ 00:01:29 --> 00:01:39**
*« Une adresse. »* [Source](https://exemple.fr/00:01:47)`;
  expect(citationsDuBrouillon(texte)).toEqual(
    ["00:01:02", "00:00:23", "00:01:29"].map((debut) => ({
      debut,
      position: texte.indexOf(debut),
    })),
  );
});

test.each([
  ["(00:00:23)", "00:00:23"],
  ["→ 00:23 --> 00:31", "00:23"],
])(
  "#1311, %s seul suit Jeanne, devant Nadir il ouvre sa propre ligne",
  (repere, debut) => {
    const citation = "Clotilde m'a laissé une consigne.";
    const seul = `(00:00:12) Jeanne : « ${citation} »\n${repere}`;
    const suivant = `${seul} Nadir : « Qui reçoit le compte rendu ? »`;
    const premier = { debut: "00:00:12", position: 1 };
    const second = { debut, position: seul.lastIndexOf(debut) };
    expect(citationsDuBrouillon(suivant)).toEqual([premier, second]);
    expect(citationsDuBrouillon(seul)).toEqual([
      premier,
      { ...second, citation },
    ]);
  },
);

test("#1311, deux extraits au même repère entre parenthèses restent distincts", () => {
  const devis = "*« Je demanderai un devis. »* (00:01:39)";
  const texte = `${devis}\n${devis}\n*« Je n'ai pas de délai à annoncer. »* (00:01:39)`;
  expect(citationsDuBrouillon(texte)).toEqual([
    {
      debut: "00:01:39",
      citation: "Je demanderai un devis.",
      position: texte.indexOf("00:01:39"),
    },
    {
      debut: "00:01:39",
      citation: "Je n'ai pas de délai à annoncer.",
      position: texte.lastIndexOf("00:01:39"),
    },
  ]);
});

test("les centièmes de la recherche ne rendent pas valides les repères incomplets du fichier", () => {
  for (const [type, texte] of [
    [SRT_MIME, "1\n00:00:04,01 --> 00:00:06,010\nDébut incomplet."],
    [VTT_MIME, "WEBVTT\n\n00:04.010 --> 00:06.01\nFin incomplète."],
  ] as const) {
    expect(passagesDuFichier(texte, type).passages).toHaveLength(0);
  }
});

const piece = {
  type: "document" as const,
  source: { type: "url" as const, value: url },
  metadata: { attachmentId: id, filename: "Atlas.vtt" },
};

test("#1306, le refus dans le contexte reste comparable à la décision erronée du brouillon", async () => {
  const contenu = `WEBVTT

00:24.000 --> 00:31.000
<v Zoé>Je propose sept heures tous les jours.</v>

00:51.000 --> 00:59.000
<v Maëlle>Nous refusons. Seul le samedi passe à huit heures.</v>`;
  const brouillon = `[Séance](https://exemple.fr/00:24) 00:01 – 00:24

**Décisions**
- Départ à sept heures tous les jours.
« Je propose sept heures tous les jours. » – Zoé, 00:24 – 00:31

<img src="https://exemple.fr/grille.png">`;
  envoyer = () => reponse(contenu, VTT_MIME);
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={{ id, type: VTT_MIME }}
        nom="Littoral.vtt"
        reponse={brouillon}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  vue.getByRole("button", { name: /^Relire à 00:24/ }).focus();
  await user.keyboard("{Enter}");
  const lecteur = within(await vue.findByRole("dialog"));
  const texte = lecteur.getByRole("region", { name: "Réponse du collègue" });
  expect(texte.tabIndex).toBe(0);
  expect(texte.textContent).toContain(brouillon);
  expect(texte.querySelector("a, img")).toBeNull();
  const selection = texte.querySelector("mark");
  expect(selection?.textContent).toBe("00:24");
  expect(selection?.previousSibling?.textContent).toEndWith("Zoé, ");
  await user.click(
    await lecteur.findByRole("button", { name: /^Voir le contexte/ }),
  );
  await lecteur.findByText(/Nous refusons/);
  expect(texte.isConnected).toBe(true);
  expect(texte.textContent).toContain(brouillon);
  expect(appels.map((a) => [a.url, a.init?.method])).toEqual([
    [url, "GET"],
    [url, "GET"],
  ]);
  act(forgetOfflineOutbox);
  expect(vue.queryByRole("dialog")).toBeNull();
  expect(texte.isConnected).toBe(false);
  expect(document.body.textContent).not.toContain("Départ à sept heures");
  client.clear();
});

test("#1311, le repère de fin entre parenthèses ouvre les mots de Jeanne et signale le décalage", async () => {
  const citation = "Clotilde m'a laissé une consigne écrite.";
  const brouillon = `- *Extrait* : *« ${citation} »* (00:00:23)`;
  const contenu = `WEBVTT

00:00:12.000 --> 00:00:23.000
<v Jeanne>${citation}</v>

00:00:23.000 --> 00:00:31.000
<v Nadir>Qui peut recevoir le compte rendu ?</v>`;
  envoyer = () => reponse(contenu, VTT_MIME);
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={{ id, type: VTT_MIME }}
        nom="Jardins.vtt"
        reponse={brouillon}
      />
    </QueryClientProvider>,
  );
  vue.getByRole("button", { name: /^Relire à 00:00:23/ }).focus();
  await userEvent.setup({ document }).keyboard("{Enter}");
  const lecteur = within(await vue.findByRole("dialog"));
  await lecteur.findByText(/Le début indiqué ne correspond pas/);
  expect(lecteur.getByDisplayValue(citation)).toBeTruthy();
  expect(lecteur.getByText("Jeanne")).toBeTruthy();
  expect(lecteur.getByText(/^00:00:12\.000 –/)).toBeTruthy();
  expect(lecteur.queryByText("Nadir")).toBeNull();
  const texte = lecteur.getByRole("region", { name: "Réponse du collègue" });
  expect(texte.textContent).toBe(brouillon);
  expect(texte.querySelector("mark")?.textContent).toBe("00:00:23");
  expect(appels.map((a) => [a.url, a.init?.method])).toEqual([[url, "GET"]]);
  client.clear();
});

test("#1299, deux citations à 00:58.00 ouvrent chacune leurs mots, même si le début indiqué est faux", async () => {
  const contenu = `WEBVTT

00:58.000 --> 01:05.000
Inès. Je préparerai les bulletins pour le tirage le 21 mai 2027.

01:26.000 --> 01:34.000
Basile. Aucune diffusion du compte rendu, même entre nous.

01:37.000 --> 01:42.000
Luc. Pour la régisseuse je m'en tiens au plan.`;
  envoyer = () => reponse(contenu, VTT_MIME);
  const bulletins =
    "*« Je préparerai les bulletins pour le tirage le 21 mai 2027. »* – 00:58.00 – 00:01:15";
  const restriction = "Aucune diffusion du compte rendu, même entre nous.";
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        messages={[
          { id: "piece", role: "user", content: [piece] },
          {
            id: "brouillon",
            role: "assistant",
            content: `${bulletins}\n\n*« ${restriction} »* – 00:58.00 – 00:01:37\n\n${bulletins}`,
          },
        ]}
      />
    </QueryClientProvider>,
  );
  const bouton = await vue.findByRole("button", {
    name: /Relire à 00:58\.00 .*Aucune diffusion/,
  });
  expect(vue.getAllByRole("button", { name: /^Relire à / })).toHaveLength(2);
  const user = userEvent.setup({ document });
  bouton.focus();
  await user.keyboard("{Enter}");
  const lecteur = within(await vue.findByRole("dialog"));
  await lecteur.findByText(/Le début indiqué ne correspond pas/);
  const selection = () =>
    vue
      .getByRole("region", { name: "Réponse du collègue" })
      .querySelector("mark")?.previousSibling?.textContent;
  expect(selection()).toEndWith(`« ${restriction} »* – `);
  expect(lecteur.getByDisplayValue(restriction)).toBeTruthy();
  expect(lecteur.getByDisplayValue("00:58.00")).toBeTruthy();
  expect(lecteur.getByText(/Basile\. Aucune diffusion/)).toBeTruthy();
  expect(lecteur.getByText(/01:26\.000 –/)).toBeTruthy();
  expect(lecteur.queryByText(/Luc\.|Inès\./)).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  await user.click(
    vue.getByRole("button", { name: /Relire à 00:58\.00 .*Je préparerai/ }),
  );
  const second = within(await vue.findByRole("dialog"));
  await second.findByText(/Inès\. Je préparerai/);
  expect(selection()).toEndWith("21 mai 2027. »* – ");
  expect(second.queryByText(/Le début indiqué ne correspond pas/)).toBeNull();
  expect(appels.map((a) => a.init?.method)).toEqual(["HEAD", "GET", "GET"]);
  client.clear();
});

test("depuis la réponse, Entrée affiche directement le passage. Chaque clic relit la bonne pièce", async () => {
  const contenu = `WEBVTT

00:58.000 --> 01:05.000
<v Inès>Nous validons un essai limité aux deux services volontaires.</v>`;
  envoyer = () => reponse(contenu, VTT_MIME);
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        messages={[
          {
            id: "atlas",
            role: "user",
            content: [
              piece,
              { type: "text", text: "Préparer le compte rendu" },
            ],
          },
          {
            id: "brouillon",
            role: "assistant",
            content:
              "Essai limité [00:58]. Autre passage [00:59]. [Site](https://example.org/)",
          },
          { id: "suite", role: "user", content: "Une autre question" },
          { id: "autre", role: "assistant", content: "Rendez-vous à 14:30." },
        ]}
      />
    </QueryClientProvider>,
  );
  const bouton = await vue.findByRole("button", {
    name: "Relire à 00:58 dans Atlas.vtt",
  });
  const libre = vue.getByRole("button", { name: "Rechercher dans Atlas.vtt" });
  expect(vue.getAllByRole("button", { name: /^Relire à / })).toHaveLength(2);
  expect(
    vue.container.querySelector("a[href='https://example.org/']"),
  ).toBeTruthy();
  expect(appels.map((a) => a.init?.method)).toEqual(["HEAD"]);
  const user = userEvent.setup({ document });
  bouton.focus();
  await user.keyboard("{Enter}");
  await vue.findByText("Un passage retrouvé");
  expect(vue.getByText("Inès")).toBeTruthy();
  expect(vue.getByText(/Nous validons/)).toBeTruthy();
  expect(
    (vue.getByLabelText("Début du passage") as HTMLInputElement).value,
  ).toBe("00:58");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  await user.click(
    vue.getByRole("button", { name: "Relire à 00:59 dans Atlas.vtt" }),
  );
  await vue.findByText("Aucun passage à ce repère.");
  expect(vue.queryByText(/Nous validons/)).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  await user.click(libre);
  await vue.findByText(/Nous validons/);
  expect(
    (vue.getByLabelText("Début du passage") as HTMLInputElement).value,
  ).toBe("");
  expect(appels.map((a) => [a.url, a.init?.method])).toEqual([
    [url, "HEAD"],
    [url, "GET"],
    [url, "GET"],
    [url, "GET"],
  ]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  envoyer = () => reponse("", VTT_MIME, 404);
  await user.click(bouton);
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryByText(/Nous validons/)).toBeNull();
  client.clear();
});

test("une seule transcription confirmée sur la demande ouvre des raccourcis en fin de réponse", async () => {
  const client = new QueryClient();
  envoyer = () => reponse(srt, SRT_MIME);
  const fil = (busy: boolean, double: boolean) => (
    <QueryClientProvider client={client}>
      <ChatTranscript
        busy={busy}
        messages={[
          {
            id: "piece",
            role: "user",
            content: double ? [piece, piece] : [piece],
          },
          {
            id: "reponse",
            role: "assistant",
            content: "Report [00:00:07,100].",
          },
        ]}
      />
    </QueryClientProvider>
  );
  const vue = render(fil(true, false));
  await vue.findByRole("button", { name: /^Relire la transcription/ });
  expect(vue.queryByRole("button", { name: /^Relire à / })).toBeNull();
  expect(vue.queryByRole("button", { name: /^Rechercher dans / })).toBeNull();
  vue.rerender(fil(false, false));
  await vue.findByRole("button", { name: /^Relire à 00:00:07,100/ });
  vue.rerender(fil(false, true));
  await waitFor(() =>
    expect(vue.queryByRole("button", { name: /^Relire à / })).toBeNull(),
  );
  expect(vue.queryByRole("button", { name: /^Rechercher dans / })).toBeNull();
  client.clear();
});

test("#2155, la version corrigée garde ses repères et Rechercher ; une réponse sans passage n'en a pas", async () => {
  const user = userEvent.setup({ document });
  const client = new QueryClient();
  envoyer = () => reponse(srt, SRT_MIME);
  const dit = (id: string, content: string) => ({
    id,
    role: "assistant" as const,
    content,
  });
  const demande = (id: string, content: string) => ({
    id,
    role: "user" as const,
    content,
  });
  const vue = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        busy={false}
        messages={[
          { id: "piece", role: "user", content: [piece] },
          dit("premier", "Paul s'en charge [00:00:07,100]."),
          demande("corrige", "Non, c'est Claire qui s'en charge."),
          // Le même passage, écrit sans les heures ni les millisecondes.
          dit("second", "Claire s'en charge [00:07]."),
          demande("rappel", "Inscris le rappel."),
          dit("inscrit", "Le rappel est inscrit à 10:00."),
          demande("cite", "Quelle phrase le dit ?"),
          dit("citation", "« Une autre phrase » (00:00:04)."),
        ]}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      vue.getAllByRole("button", { name: /^Relire à (00:00:07,100|00:07) / }),
    ).toHaveLength(2),
  );
  // Une heure qui n'est pas un passage n'ouvre rien ; une citation, si.
  expect(vue.queryByRole("button", { name: /^Relire à 10:00/ })).toBeNull();
  const chercher = vue.getAllByRole("button", { name: /^Rechercher dans / });
  expect(chercher).toHaveLength(3);
  // La fenêtre montre la version corrigée, pas la première.
  await user.click(chercher[1] as HTMLElement);
  const fenetre = await vue.findByRole("dialog");
  expect(fenetre.textContent).toContain("Claire s'en charge");
  expect(fenetre.textContent).not.toContain("Paul s'en charge");
  client.clear();
});

test("#2155, avec deux transcriptions, la version corrigée rouvre celle dont elle garde les repères", async () => {
  const client = new QueryClient();
  envoyer = () => reponse(srt, SRT_MIME);
  const autre = JSON.parse(
    JSON.stringify(piece)
      .replaceAll(id, "22b84cec-bd3b-41fd-a506-994a95d73db3")
      .replaceAll("Atlas.vtt", "autre.srt"),
  ) as typeof piece;
  const vue = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        busy={false}
        messages={[
          { id: "piece-a", role: "user", content: [piece] },
          { id: "a", role: "assistant", content: "Report [00:00:07,100]." },
          { id: "piece-b", role: "user", content: [autre] },
          { id: "b", role: "assistant", content: "Vote [00:00:11]." },
          { id: "corrige", role: "user", content: "Corrige le premier." },
          { id: "c", role: "assistant", content: "Avancé [00:00:07,100]." },
          { id: "autre-sujet", role: "user", content: "Et ailleurs ?" },
          { id: "d", role: "assistant", content: "« Rien » (00:00:20)." },
        ]}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      vue
        .getAllByRole("button", { name: /^Rechercher dans / })
        .map((bouton) => bouton.getAttribute("aria-label")),
    ).toEqual([
      "Rechercher dans Atlas.vtt",
      "Rechercher dans autre.srt",
      "Rechercher dans Atlas.vtt",
    ]),
  );
  client.clear();
});

test("#2155, une citation seule n'ouvre rien si le fil porte d'autres transcriptions", async () => {
  const client = new QueryClient();
  envoyer = () => reponse(srt, SRT_MIME);
  const copie = (chiffre: string) =>
    JSON.parse(
      JSON.stringify(piece)
        .replaceAll(id, `${chiffre}${id.slice(1)}`)
        .replaceAll("Atlas.vtt", `piece-${chiffre}.srt`),
    ) as typeof piece;
  const vue = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        busy={false}
        messages={[
          { id: "ensemble", role: "user", content: [copie("2"), copie("3")] },
          { id: "a", role: "assistant", content: "Deux réunions lues." },
          { id: "seule", role: "user", content: [piece] },
          { id: "b", role: "assistant", content: "Vote [00:00:11]." },
          { id: "question", role: "user", content: "Et la première ?" },
          { id: "c", role: "assistant", content: "« Rien » (00:00:20)." },
        ]}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      vue.getAllByRole("button", { name: /^Relire la transcription/ }),
    ).toHaveLength(3),
  );
  // Les pièces sont signalées au fil juste après leur tuile.
  await waitFor(() =>
    expect(
      vue.getAllByRole("button", { name: /^Rechercher dans / }),
    ).toHaveLength(1),
  );
  client.clear();
});

test("#1315, rechercher deux citations sans horaire au clavier puis raccourcir la seconde", async () => {
  const client = new QueryClient();
  const brouillon =
    '« Décision reportée. » puis "L\u2019essai continue demain." et « https://exemple.fr »';
  envoyer = () => reponse(vtt, VTT_MIME);
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={{ id, type: VTT_MIME }}
        nom="Atlas.vtt"
        reponse={brouillon}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  const ouvrir = vue.getByRole("button", { name: "Rechercher dans Atlas.vtt" });
  ouvrir.focus();
  expect(vue.queryByRole("button", { name: /Décision reportée/ })).toBeNull();
  await user.keyboard("{Enter}");
  await vue.findByText("3 passages");
  const zone = vue.getByRole("region", { name: "Réponse du collègue" });
  expect(zone.textContent).toBe(brouillon);
  expect(zone.querySelector("a")).toBeNull();
  const boutons = within(zone).getAllByRole("button");
  expect(boutons).toHaveLength(2);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      vue.getByLabelText("Citation ou extrait"),
    ),
  );
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(boutons[1]);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(boutons[0]);
  zone.scrollTop = 42;
  await user.keyboard("{Enter}");
  await vue.findByText(/2 passages possibles/);
  expect(document.activeElement).toBe(boutons[0]);
  expect(zone.scrollTop).toBe(42);
  expect(vue.getByDisplayValue("Décision reportée.")).toBeTruthy();
  await user.tab();
  await user.keyboard(" ");
  await vue.findByText(/Citation introuvable/);
  const champ = vue.getByDisplayValue("L\u2019essai continue demain.");
  await user.clear(champ);
  await user.type(champ, "L\u2019essai continue{Enter}");
  await vue.findByText("Un passage retrouvé");
  expect(vue.getByText(/^00:00:12\.000 –/)).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(ouvrir));
  expect(appels.map((a) => [a.url, a.init?.method])).toEqual(
    Array(4).fill([url, "GET"]),
  );
  client.clear();
});

test("#1315, une citation SRT remplace l'heure ouverte et revérifie l'accès même au second clic", async () => {
  envoyer = () => reponse();
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={source}
        nom="Accueil.srt"
        reponse="Le comité à 00:04. Puis « Je préparerai la note »."
      />
    </QueryClientProvider>,
  );
  fireEvent.click(vue.getByRole("button", { name: /^Relire à 00:04/ }));
  await vue.findByText(/Le comité retient/);
  const citation = vue.getByRole("button", {
    name: "Rechercher « Je préparerai la note » dans la transcription",
  });
  fireEvent.click(citation);
  await vue.findByText("Participant 2");
  expect(
    (vue.getByLabelText("Début du passage") as HTMLInputElement).value,
  ).toBe("");
  expect(vue.queryByText(/Le début indiqué/)).toBeNull();
  envoyer = () => reponse("", SRT_MIME, 404);
  fireEvent.click(citation);
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryByText("Participant 2")).toBeNull();
  expect(appels).toHaveLength(3);
  client.clear();
});

test("sans repère dans la réponse, on peut chercher des mots au clavier sans remonter à la pièce", async () => {
  const client = new QueryClient();
  envoyer = () => reponse(vtt, VTT_MIME);
  const vue = render(
    <QueryClientProvider client={client}>
      <ChatTranscript
        messages={[
          { id: "piece", role: "user", content: [piece] },
          {
            id: "reponse",
            role: "assistant",
            content: "Le comité a décidé de reporter.",
          },
        ]}
      />
    </QueryClientProvider>,
  );
  const libre = await vue.findByRole("button", {
    name: "Rechercher dans Atlas.vtt",
  });
  expect(vue.queryByRole("button", { name: /^Relire à / })).toBeNull();
  expect(appels.map((a) => a.init?.method)).toEqual(["HEAD"]);
  const user = userEvent.setup({ document });
  libre.focus();
  await user.keyboard("{Enter}");
  await vue.findByText("3 passages");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      vue.getByLabelText("Citation ou extrait"),
    ),
  );
  await user.keyboard("continue{Enter}");
  await vue.findByText("Un passage retrouvé");
  const brouillon = vue.getByRole("region", { name: "Réponse du collègue" });
  expect(brouillon.textContent).toContain("Le comité a décidé de reporter.");
  expect(brouillon.querySelector("mark")).toBeNull();
  expect(vue.getByText(/L'essai continue/)).toBeTruthy();
  expect(vue.queryByText("Décision reportée.")).toBeNull();
  expect(appels.map((a) => [a.url, a.init?.method])).toEqual([
    [url, "HEAD"],
    [url, "GET"],
    [url, "GET"],
  ]);
  client.clear();
});

/**
 * #1504. Un export Markdown de Transcripts, au format exact de `buildTranscriptMarkdown` : `# {titre}`,
 * puis `**{repère} · Participant {n}** {texte} `, en `MM:SS` pendant la première heure, en `HH:MM:SS`
 * ensuite.
 */
const exportMd = [
  "# Conseil du 12 mars",
  "**00:05 · Participant 1**  Bonjour à tous. ",
  "**01:27 · Participant 2**  Le vote est reporté à septembre. ",
  "**12:40 · Participant 1**  Nous passons au budget. ",
  "**01:02:03 · Participant 2**  Merci, la séance est levée. ",
].join("\n\n");
const programme =
  "# Programme\n\n**09:00 · Accueil** Café.\n\n**10:00 · Séance** Le vote.";

test("#1504, l'export Markdown donne des passages numérotés, avec repère et intervenant", () => {
  for (const type of ["text/markdown", "text/plain"] as const) {
    const { passages, incomplet } = passagesDuFichier(exportMd, type);
    expect(incomplet).toBe(false);
    expect(
      passages.map((p) => [p.numero, p.debut, p.fin, p.paroles[0]?.voix]),
    ).toEqual([
      [1, "00:05", undefined, "Participant 1"],
      [2, "01:27", undefined, "Participant 2"],
      [3, "12:40", undefined, "Participant 1"],
      [4, "01:02:03", undefined, "Participant 2"],
    ]);
    // 01:27 est une minute et vingt-sept secondes, pas une heure et vingt-sept minutes.
    expect(rechercherPassages(passages, "", "01:27").trouves).toEqual([
      passages[1],
    ]);
    expect(rechercherPassages(passages, "", "00:01:27").trouves).toEqual([
      passages[1],
    ]);
    expect(rechercherPassages(passages, "", "01:02:03").trouves).toEqual([
      passages[3],
    ]);
    // #1627. La casse ne compte pas ; des mots absents restent introuvables.
    expect(
      rechercherPassages(passages, "« le vote est reporté »", "").trouves,
    ).toEqual([passages[1]]);
    expect(
      rechercherPassages(passages, "« Le vote est adopté »", "").trouves,
    ).toEqual([]);
    expect(
      rechercherPassages(passages, "« Le vote est reporté »", "").trouves,
    ).toEqual([passages[1]]);
  }
  expect(passagesDuFichier(programme, "text/markdown").passages).toEqual([]);
});

// #1514. Un export long : ses premiers tours tiennent dans le début que lit le
// serveur, la suite le dépasse.
const exportLong = [
  exportMd,
  ...Array.from(
    { length: 800 },
    (_, i) =>
      `**02:${String(i % 60).padStart(2, "0")}:00 · Participant 1**  Point ${i} de l'ordre du jour, sans décision. `,
  ),
].join("\n\n");
const notesLongues = `# Notes\n\n${"Le vote est reporté. ".repeat(4000)}`;

test("#1504, #1514 : seul un texte servi qui est un export ouvre la relecture sur la tuile, sans être téléchargé", async () => {
  expect(new TextEncoder().encode(exportLong).length).toBeGreaterThan(
    DEBUT_EXPORT_TRANSCRIPTS_OCTETS,
  );
  expect(new TextEncoder().encode(notesLongues).length).toBeGreaterThan(
    DEBUT_EXPORT_TRANSCRIPTS_OCTETS,
  );
  for (const [contenu, type, relire] of [
    [exportMd, "text/markdown", true],
    [exportMd, "text/plain", true],
    [exportLong, "text/markdown", true],
    [programme, "text/markdown", false],
    ["# Notes\n\nLe vote est reporté.", "text/markdown", false],
    [notesLongues, "text/plain", false],
  ] as const) {
    envoyer = () => reponse(contenu, type);
    const client = new QueryClient();
    const vue = render(
      <QueryClientProvider client={client}>
        <TranscriptAttachments
          attachments={[
            {
              id: "tour:1",
              attachmentId: id,
              url,
              filename: "conseil.md",
              modality: "document",
            },
          ]}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(appels.map((a) => a.init?.method)).toEqual(["HEAD"]),
    );
    if (relire)
      expect(
        await vue.findByRole("button", {
          name: "Relire la transcription conseil.md",
        }),
      ).toBeTruthy();
    else {
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(vue.queryByRole("button", { name: /^Relire/ })).toBeNull();
      expect(vue.getByText("conseil.md")).toBeTruthy();
    }
    // Le HEAD suffit : aucun GET ne suit, le texte n'est pas téléchargé.
    expect(appels.map((a) => a.init?.method)).toEqual(["HEAD"]);
    vue.unmount();
    client.clear();
    appels = [];
  }
});

test("#1504, au clavier : une citation exacte, puis 01:02:03, le contexte et la copie dans l'export", async () => {
  envoyer = () => reponse(exportMd, "text/markdown");
  const user = userEvent.setup({ document });
  const ecrire = spyOn(navigator.clipboard, "writeText").mockResolvedValue(
    undefined,
  );
  try {
    const vue = render(
      <RechercheTranscription source={{ id, type: "text/markdown" }} />,
    );
    await vue.findByText("4 passages");
    const ecoule = vue.getByText(
      "Chaque repère indique le temps écoulé depuis le début de l'enregistrement, pas l'heure de la réunion.",
    );
    expect(
      vue.getByLabelText("Début du passage").getAttribute("aria-describedby"),
    ).toBe(ecoule.id);
    await user.click(vue.getByLabelText("Citation ou extrait"));
    await user.keyboard("Le vote est reporté{Enter}");
    await vue.findByText("Un passage retrouvé");
    expect(vue.getByText("[2] 01:27")).toBeTruthy();
    expect(vue.getByText("Participant 2")).toBeTruthy();
    const contexte = vue.getByRole("button", {
      name: "Voir le contexte du passage 2 à 01:27",
    });
    contexte.focus();
    await user.keyboard("{Enter}");
    await vue.findByText("Avant ce passage");
    expect(vue.getByText("[1] 00:05")).toBeTruthy();
    expect(vue.getByText("[3] 12:40")).toBeTruthy();
    await user.click(vue.getByLabelText("Citation ou extrait"));
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    expect(
      (vue.getByLabelText("Citation ou extrait") as HTMLInputElement).value,
    ).toBe("");
    await user.click(vue.getByLabelText("Début du passage"));
    await user.keyboard("01:02:03{Enter}");
    await vue.findByText("[4] 01:02:03");
    expect(vue.getByText("Un passage retrouvé")).toBeTruthy();
    expect(vue.queryByText("[2] 01:27")).toBeNull();
    const copier = vue.getByRole("button", {
      name: "Copier le passage 4 à 01:02:03",
    });
    copier.focus();
    await user.keyboard("{Enter}");
    await vue.findByText("Copié");
    expect(ecrire.mock.calls).toEqual([
      ["[01:02:03] Participant 2 : Merci, la séance est levée."],
    ]);
    expect(appels.every((a) => a.url === url && a.init?.method === "GET")).toBe(
      true,
    );
  } finally {
    ecrire.mockRestore();
  }
});

test("#1514, la pièce rangée d'un sujet est reconnue par un HEAD, sans GET, et seulement sur l'en-tête du serveur", async () => {
  for (const [contenu, type, statut, attendu] of [
    [exportMd, "text/markdown", 200, true],
    [exportLong, "text/markdown", 200, true],
    [programme, "text/markdown", 200, false],
    [notesLongues, "text/markdown", 200, false],
    [exportMd, "text/markdown", 404, false],
    // Le type servi doit être celui de la pièce rangée.
    [exportMd, "text/plain", 200, false],
  ] as const) {
    envoyer = () => reponse(contenu, type, statut);
    expect(
      await estExportServi(
        { id, type: "text/markdown" },
        new AbortController().signal,
      ),
    ).toBe(attendu);
    expect(appels.map((a) => [a.url, a.init?.method])).toEqual([[url, "HEAD"]]);
    appels = [];
  }
});

// #1618. Le même export, passé par Word ou un ancien Bloc-notes : un octet par caractère.
const exportAnsi = Uint8Array.from(
  Array.from(exportMd, (c) => c.charCodeAt(0)),
);

test("#1618, un export enregistré en Windows-1252 : la tuile propose Relire, et la relecture lit ses passages avec leurs accents", async () => {
  expect(exportAnsi).toHaveLength(exportMd.length);
  envoyer = () => reponse(exportAnsi, "text/markdown");
  expect(
    await estExportServi(
      { id, type: "text/markdown" },
      new AbortController().signal,
    ),
  ).toBe(true);
  expect(
    await lireTranscription(
      { id, type: "text/markdown", taille: exportAnsi.length },
      new AbortController().signal,
    ),
  ).toEqual({ texte: exportMd });
  appels = [];

  const client = new QueryClient();
  const user = userEvent.setup({ document });
  const vue = render(
    <QueryClientProvider client={client}>
      <TranscriptAttachments
        attachments={[
          {
            id: "tour:1",
            attachmentId: id,
            url,
            filename: "conseil.md",
            modality: "document",
          },
        ]}
      />
    </QueryClientProvider>,
  );
  await user.click(
    await vue.findByRole("button", {
      name: "Relire la transcription conseil.md",
    }),
  );
  await vue.findByText("4 passages");
  await user.click(vue.getByLabelText("Citation ou extrait"));
  await user.keyboard("Le vote est reporté{Enter}");
  await vue.findByText("Un passage retrouvé");
  expect(vue.getByText("[2] 01:27")).toBeTruthy();
  expect(vue.getByText(/Le vote est reporté à septembre/)).toBeTruthy();
  expect(vue.queryByText(/Lecture impossible/)).toBeNull();
  client.clear();
});

// #1685. La même transcription, enregistrée en UTF-16 avec sa marque d'ordre (Bloc-notes « Unicode »).
function utf16(texte: string, ordre: "le" | "be"): Uint8Array<ArrayBuffer> {
  const le = Buffer.from(texte, "utf16le");
  if (ordre === "be") le.swap16();
  const bom = ordre === "le" ? [0xff, 0xfe] : [0xfe, 0xff];
  return Uint8Array.from([...bom, ...le]);
}

test("#1685, une transcription en UTF-16 avec sa marque d'ordre se relit avec ses accents", async () => {
  for (const ordre of ["le", "be"] as const) {
    const octets = utf16(vtt, ordre);
    envoyer = () => reponse(octets, VTT_MIME);
    expect(
      await lireTranscription(
        { id, type: VTT_MIME, taille: octets.length },
        new AbortController().signal,
      ),
    ).toEqual({ texte: vtt });
  }
  envoyer = () => reponse(utf16(vtt, "le"), VTT_MIME);
  const vue = render(
    <RechercheTranscription source={{ id, type: VTT_MIME }} />,
  );
  const user = userEvent.setup({ document });
  await vue.findByText("3 passages");
  await user.click(vue.getByLabelText("Citation ou extrait"));
  await user.keyboard("Décision reportée{Enter}");
  await vue.findByText(/^2 passages possibles/);
  expect(vue.queryByText(/Lecture impossible/)).toBeNull();
});

test("#1514, les boutons d'un passage sans repère et de deux passages au même repère ont des noms complets et distincts", async () => {
  envoyer = () =>
    reponse(
      [
        "# Conseil du 12 mars",
        "**00:05 · Participant 1**  Le vote est reporté. ",
        "Note ajoutée après la séance : le vote est reporté.",
        "**00:05 · Participant 2**  Le vote est reporté à septembre. ",
      ].join("\n\n"),
      "text/markdown",
    );
  const vue = render(
    <RechercheTranscription source={{ id, type: "text/markdown" }} />,
  );
  const user = userEvent.setup({ document });
  await vue.findByText("3 passages");
  await user.click(vue.getByLabelText("Citation ou extrait"));
  await user.keyboard("vote est reporté{Enter}");
  await vue.findByText(/^3 passages possibles/);
  const noms = (motif: RegExp) =>
    vue
      .getAllByRole("button", { name: motif })
      .map((bouton) => bouton.getAttribute("aria-label"));
  expect(noms(/^Copier le passage/)).toEqual([
    "Copier le passage 1 à 00:05",
    "Copier le passage 2",
    "Copier le passage 3 à 00:05",
  ]);
  expect(noms(/^Voir le contexte/)).toEqual([
    "Voir le contexte du passage 1 à 00:05",
    "Voir le contexte du passage 2",
    "Voir le contexte du passage 3 à 00:05",
  ]);
  fireEvent.click(
    vue.getByRole("button", { name: "Voir le contexte du passage 2" }),
  );
  expect(
    await vue.findByRole("button", {
      name: "Masquer le contexte du passage 2",
    }),
  ).toBeTruthy();
  for (const nom of [
    ...noms(/^Copier le passage/),
    ...noms(/^(Voir|Masquer) le contexte/),
  ])
    expect(nom).not.toMatch(/ à $|à\s*$/);
});

test("#1504, un autre compte reçoit un refus sans texte, et un texte qui n'est pas un export ne s'affiche pas", async () => {
  envoyer = () => reponse(exportMd, "text/markdown", 404);
  const vue = render(
    <RechercheTranscription source={{ id, type: "text/markdown" }} />,
  );
  await vue.findByText(/Lecture impossible/);
  expect(vue.queryByText(/Le vote est reporté/)).toBeNull();
  vue.unmount();
  envoyer = () => reponse(programme, "text/markdown");
  const autre = render(
    <RechercheTranscription source={{ id, type: "text/markdown" }} />,
  );
  await autre.findByText(/Lecture impossible/);
  expect(autre.queryByText(/Le vote/)).toBeNull();
});

/** #1569. Ce qu'un lecteur d'écran lit : les régions vivantes du rendu. */
function regionsVivantes(racine: ParentNode) {
  return [
    ...racine.querySelectorAll('[role="status"], [role="alert"], [aria-live]'),
  ].filter((region) => region.getAttribute("aria-live") !== "off");
}

test("#1569, le résultat de chaque recherche et de chaque page s'écrit dans une seule région polie montée avant lui", async () => {
  let repondre: (reponse: Response) => void = () => {};
  envoyer = () =>
    new Promise<Response>((resolve) => {
      repondre = resolve;
    });
  const user = userEvent.setup({ document });
  const vue = render(<RechercheTranscription source={source} />);
  const region = vue.container.querySelector(
    '[data-slot="resultat-recherche"]',
  ) as HTMLElement;
  // La région existe, vide, avant la première lecture ; l'attente n'est pas annoncée.
  expect(region.getAttribute("aria-live")).toBe("polite");
  expect(region.getAttribute("aria-atomic")).toBe("true");
  expect(region.textContent).toBe("");
  const attente = await vue.findByText("Lecture en cours…");
  expect(regionsVivantes(vue.container)).toEqual([region]);
  expect(region.contains(attente)).toBe(false);
  await waitFor(() => expect(appels).toHaveLength(1));
  repondre(reponse(srt.repeat(3)));
  const nombre = await vue.findByText("15 passages");
  expect(region.contains(nombre)).toBe(true);
  expect(region.textContent).toEndWith("15 passagesPage 1 sur 2.");
  // Les messages de copie gardent leur région, vide : aucune autre ne double le résultat.
  for (const autre of regionsVivantes(vue.container))
    expect(autre === region || autre.textContent === "").toBe(true);

  envoyer = () => reponse(srt.repeat(3));
  await user.click(vue.getByRole("button", { name: "Suivant" }));
  await vue.findByText("2 / 2");
  expect(vue.container.querySelector('[data-slot="resultat-recherche"]')).toBe(
    region,
  );
  expect(region.textContent).toEndWith("15 passagesPage 2 sur 2.");

  const champ = vue.getByLabelText("Citation ou extrait");
  await user.type(champ, "site Nord");
  // Tant que la recherche n'est pas lancée, l'ancien résultat n'est plus dit.
  expect(region.textContent).toBe("");
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(region.textContent).toEndWith(
      "3 passages possibles. Comparez leurs repères et leur contenu.",
    ),
  );

  envoyer = () => reponse(srt, SRT_MIME, 404);
  await user.clear(champ);
  await user.type(champ, "budget{Enter}");
  await waitFor(() =>
    expect(region.textContent).toMatch(/^Lecture impossible/),
  );
  expect(vue.container.querySelector('[data-slot="resultat-recherche"]')).toBe(
    region,
  );
});

test("#1569, dans Docs, le nombre de passages s'annonce après une pause de frappe, même quand un seul correspond", async () => {
  envoyer = () =>
    Response.json({
      title: "Comité du 14",
      passages: [
        { number: 4, speaker: null, text: "Avant la décision", time: null },
        {
          number: 5,
          speaker: "Léa",
          text: "Je rends la grille le 16.",
          time: null,
        },
        { number: 6, speaker: "Zoé", text: "Après la décision", time: null },
      ],
    });
  const user = userEvent.setup({ document });
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={{
          type: "docs",
          id: "/api/threads/thread-1/docs-transcripts/source",
          hasTimestamps: false,
        }}
        nom="Transcription Docs"
        reponse="Confirmer la date [5]."
      />
    </QueryClientProvider>,
  );
  await user.click(
    await vue.findByRole("button", {
      name: "Relire [5] dans Transcription Docs",
    }),
  );
  const fenetre = await vue.findByRole("dialog");
  const region = fenetre.querySelector(
    '[data-slot="annonce-polie"]',
  ) as HTMLElement;
  expect(region.getAttribute("aria-live")).toBe("polite");
  await within(fenetre).findByText("Comité du 14");
  // Le passage [5] ouvert depuis la réponse est dit, comme toute recherche saisie.
  await waitFor(() => expect(region.textContent).toBe("Un passage retrouvé."));
  const champ = within(fenetre).getByLabelText(
    "Passage, repère ou mots prononcés",
  );
  await user.clear(champ);
  await user.type(champ, "décision");
  // Rien n'est dit pendant la frappe ; la pause passée, le nombre l'est.
  expect(region.textContent).toBe("Un passage retrouvé.");
  await waitFor(() =>
    expect(region.textContent).toBe("2 passages correspondent."),
  );
  await user.type(champ, " finale");
  await waitFor(() =>
    expect(region.textContent).toBe(
      "Aucun passage ne correspond dans la partie lue.",
    ),
  );
  expect(fenetre.querySelector('[data-slot="annonce-polie"]')).toBe(region);
  // Le texte visible n'est pas une seconde région vivante.
  expect(regionsVivantes(fenetre).filter((r) => r.textContent !== "")).toEqual([
    region,
  ]);
});
