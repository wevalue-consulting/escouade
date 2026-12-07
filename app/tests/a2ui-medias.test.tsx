// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  GenerativeUISurface,
  useGenerativeUIRuntime,
} from "@copilotkit/react-core/v2/generative-ui";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import {
  generativeUiProviderOptions,
  OMITTED_STANDARD_COMPONENTS,
  OPENBOT_UI,
} from "@/lib/copilot/a2ui";
import { composantEnveloppe } from "@/lib/copilot/a2ui-css";
import { MEDIAS_EN_TEXTE } from "@/lib/copilot/a2ui-medias";
import { setLocale } from "@/lib/i18n";

/**
 * #433 : une interface générée (A2UI) ne charge aucune adresse que le modèle a écrite. Ses composants
 * médias s'affichent en texte, comme une image du Markdown (#387), et une carte sans son image.
 *
 * Le vrai catalogue (`OPENBOT_UI`), par la vraie surface du SDK, comme un `render_ui` l'engage. Le même
 * catalogue sans les surcharges d'Escouade pose une `<img>`, une `<video>`, une `<audio>` ou une
 * `<iframe>` par composant : chaque surcharge retirée fait échouer le premier test.
 */
beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(() => {
  // La langue des tests hérités, que `tests/preload.ts` pose : les fichiers suivants l'attendent.
  setLocale("en");
  GlobalRegistrator.unregister();
});

const HOTE = "https://medias.exterieur.test";
const THREAD = "thread-medias";

/** Ce que le runtime engage pour un `render_ui` : chaque composant qui chargeait une adresse. */
function Engagee() {
  const runtime = useGenerativeUIRuntime();
  useEffect(() => {
    if (!runtime) return;
    runtime.manager.setActiveThread(THREAD);
    runtime.manager.ingest(THREAD, undefined, {
      surfaceId: "medias",
      target: "medias",
      catalogId: OPENBOT_UI.id,
      status: "ready",
      rejected: [],
      operations: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "medias",
            catalogId: OPENBOT_UI.id,
            dataModel: {},
          },
        },
        {
          version: "1.0",
          updateComponents: {
            surfaceId: "medias",
            components: [
              {
                id: "root",
                component: "Column",
                children: [
                  "image",
                  "grille",
                  "carrousel",
                  "video",
                  "youtube",
                  "son",
                  "html",
                  "carte",
                ],
              },
              {
                id: "image",
                component: "Image",
                url: `${HOTE}/image.png?conversation=secret`,
                description: "un graphique",
              },
              {
                id: "grille",
                component: "ImageGrid",
                images: [
                  { url: `${HOTE}/grille-1.png`, description: "première" },
                  { url: `${HOTE}/grille-2.png`, caption: "seconde" },
                ],
              },
              {
                id: "carrousel",
                component: "Carousel",
                children: ["diapositive"],
              },
              {
                id: "diapositive",
                component: "CarouselMediaItem",
                url: `${HOTE}/diapositive.png`,
                description: "une diapositive",
                children: ["legende"],
              },
              { id: "legende", component: "Text", text: "Sa légende" },
              {
                id: "video",
                component: "Video",
                url: `${HOTE}/film.mp4`,
                posterUrl: `${HOTE}/affiche.png`,
                title: "un film",
                captions: [{ url: `${HOTE}/sous-titres.vtt` }],
              },
              {
                id: "youtube",
                component: "Video",
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                title: "une vidéo YouTube",
              },
              {
                id: "son",
                component: "AudioPlayer",
                url: `${HOTE}/son.mp3`,
                description: "un enregistrement",
              },
              {
                id: "html",
                component: "HtmlView",
                html: `<p>Bonjour</p><img src="${HOTE}/dans-le-html.png">`,
                title: "un tableau",
              },
              {
                id: "carte",
                component: "EntityCard",
                title: "Une carte",
                subtitle: "Son sous-titre",
                image: `${HOTE}/carte.png`,
              },
            ],
          },
        },
      ],
    });
  }, [runtime]);
  return null;
}

test("aucun composant de l'interface générée ne pose d'élément qui charge une adresse : chacun s'affiche en texte (#433)", async () => {
  const view = render(
    <CopilotKitProvider {...generativeUiProviderOptions(true)}>
      <Engagee />
      <GenerativeUISurface id="medias" />
    </CopilotKitProvider>,
  );
  // La surface est dessinée : la carte et la légende de la diapositive y sont.
  expect(await view.findByText("Une carte")).toBeTruthy();
  expect(view.getByText("Son sous-titre")).toBeTruthy();
  expect(view.getByText("Sa légende")).toBeTruthy();

  const textes = [
    ...view.container.querySelectorAll("[data-escouade-media]"),
  ].map((element) => [
    element.getAttribute("data-escouade-media"),
    element.textContent,
  ]);
  expect(textes).toEqual([
    [
      "image",
      `Image non affichée : un graphique (${HOTE}/image.png?conversation=secret)`,
    ],
    ["image", `Image non affichée : première (${HOTE}/grille-1.png)`],
    ["image", `Image non affichée : seconde (${HOTE}/grille-2.png)`],
    ["image", `Image non affichée : une diapositive (${HOTE}/diapositive.png)`],
    ["video", `Vidéo non affichée : un film (${HOTE}/film.mp4)`],
    [
      "video",
      "Vidéo non affichée : une vidéo YouTube (https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
    ],
    ["son", `Son non affiché : un enregistrement (${HOTE}/son.mp3)`],
    ["html", "Contenu HTML non affiché : un tableau"],
  ]);

  // Rien qui charge : ni image, ni média, ni cadre, ni source, ni affiche.
  expect(
    view.container.querySelectorAll(
      "img, picture, source, video, audio, track, iframe, object, embed, [srcset], [poster]",
    ).length,
  ).toBe(0);
  // L'adresse se lit, mais ne s'ouvre pas d'un clic.
  expect(
    view.container.querySelectorAll("[data-escouade-media] a").length,
  ).toBe(0);
  // Aucune adresse du modèle dans un attribut : elle n'est que du texte.
  const html = view.container.innerHTML;
  expect(html).not.toContain(`="${HOTE}`);
  expect(html).not.toContain("ytimg.com");
  expect(html).not.toContain("youtube-nocookie.com");
});

test("le texte suit la langue de l'interface", async () => {
  setLocale("en");
  try {
    const view = render(
      <CopilotKitProvider {...generativeUiProviderOptions(true)}>
        <Engagee />
        <GenerativeUISurface id="medias" />
      </CopilotKitProvider>,
    );
    expect(await view.findByText("Une carte")).toBeTruthy();
    expect(
      view.getByText(
        `Image not shown: un graphique (${HOTE}/image.png?conversation=secret)`,
      ),
    ).toBeTruthy();
    expect(view.getByText("HTML content not shown: un tableau")).toBeTruthy();
  } finally {
    setLocale("fr");
  }
});

/**
 * Une propriété dont la valeur serait chargée par le navigateur : une adresse, une image, du HTML,
 * quelle que soit la casse (`url`, `posterUrl`, `imageUri`, `coverImage`, `source`, `media`,
 * `avatar`, `thumbnail`, `logo`, `photo`…). Un lien (`href`) ne charge rien avant un clic ; une icône
 * (`icon`) est un nom ou un tracé. Un fond (`background`) est du CSS : `a2ui-css.test.tsx` le garde.
 */
const CHARGE =
  /(^|\.)\w*(url|uri|src|srcset|source|sources|media|image|images|poster|html|avatar|thumbnail|logo|cover|favicon|banner|photo|picture|preview)$/i;

/**
 * #463 : chaque propriété du catalogue qui porte une adresse, et ce qu'Escouade en fait : le
 * composant s'affiche en texte (`MEDIAS_EN_TEXTE`), ou la carte perd son image.
 */
const ADRESSES_TRAITEES: Record<string, string[]> = {
  AudioPlayer: ["url"],
  CarouselMediaItem: ["url"],
  EntityCard: ["image"],
  HtmlView: ["html"],
  Image: ["url"],
  ImageGrid: ["images", "images.[].url"],
  Video: ["captions.[].url", "posterUrl", "url"],
};

/** Les clés d'un schéma JSON, en profondeur, chemins compris (`captions.[].url`). */
function cles(schema: unknown, chemin = ""): string[] {
  if (!schema || typeof schema !== "object") return [];
  const noeud = schema as {
    properties?: Record<string, unknown>;
    items?: unknown;
    anyOf?: unknown[];
    oneOf?: unknown[];
  };
  const trouvees: string[] = [];
  for (const [cle, valeur] of Object.entries(noeud.properties ?? {})) {
    trouvees.push(chemin + cle, ...cles(valeur, `${chemin}${cle}.`));
  }
  if (noeud.items) trouvees.push(...cles(noeud.items, `${chemin}[].`));
  for (const autre of [...(noeud.anyOf ?? []), ...(noeud.oneOf ?? [])])
    trouvees.push(...cles(autre, chemin));
  return trouvees;
}

test("chaque propriété du catalogue qui porte une adresse est traitée : une propriété nouvelle, sur un composant nouveau ou déjà là, ne passe pas sans être relue (#463)", () => {
  const chargent = Object.entries(
    OPENBOT_UI.manifestComponents as Record<string, { props?: unknown }>,
  ).flatMap(([nom, composant]) =>
    [...new Set(cles(composant.props))]
      .filter((cle) => CHARGE.test(cle))
      .map((cle) => `${nom}.${cle}`),
  );
  expect(chargent.sort()).toEqual(
    Object.entries(ADRESSES_TRAITEES)
      .flatMap(([nom, proprietes]) => proprietes.map((cle) => `${nom}.${cle}`))
      .sort(),
  );
  expect(Object.keys(ADRESSES_TRAITEES).sort()).toEqual(
    Object.keys(MEDIAS_EN_TEXTE).sort(),
  );
  // Et c'est bien la surcharge d'Escouade que le catalogue dessine, sous l'enveloppe de #463.
  for (const [nom, surcharge] of Object.entries(MEDIAS_EN_TEXTE))
    expect(composantEnveloppe(OPENBOT_UI.components.get(nom)?.component)).toBe(
      surcharge.component as never,
    );
  // Les quatre retirés le restent : ils chargeaient aussi une adresse (Google, maplibre-gl).
  for (const nom of OMITTED_STANDARD_COMPONENTS)
    expect(OPENBOT_UI.components.has(nom)).toBe(false);
});
