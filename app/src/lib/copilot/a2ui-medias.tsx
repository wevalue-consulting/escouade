// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type GenerativeUIComponentName,
  type GenerativeUIComponentProps,
  standardUI,
} from "@copilotkit/react-core/v2/generative-ui";
import { t } from "@/lib/i18n";

/**
 * Escouade (#433) : les composants d'une interface générée (A2UI) qui chargeraient une adresse donnée
 * par le modèle s'affichent en texte, comme une image du Markdown (#387, `markdownRehypePlugins`).
 *
 * POURQUOI. Ceux du SDK de CopilotKit (1.85.0) posent l'adresse que le modèle leur donne dans la page,
 * et le navigateur de la personne la demande dès l'affichage, sans que personne ait cliqué, avec ce
 * qu'elle porte (un morceau de la conversation dans la requête, par exemple). Le modèle écrit cette
 * adresse, éventuellement sous l'influence d'un texte tiers (un courriel, un document, une page). Lu
 * dans le code du SDK :
 * - `Image`, `ImageGrid` et `CarouselMediaItem` : une `<img>`, et la vue plein écran (`Lightbox`) au
 *   clic ;
 * - `Video` : une `<video>` avec son affiche (`posterUrl`) et ses sous-titres (`<track>`) ; pour une
 *   adresse YouTube, une vignette de `i.ytimg.com`, puis au clic une `<iframe>` de
 *   `youtube-nocookie.com` ;
 * - `AudioPlayer` : un `<audio>` ;
 * - `HtmlView` : une `<iframe sandbox="">` dont le HTML vient du modèle. Le bac à sable arrête les
 *   scripts, pas les images, les feuilles de style ni le rafraîchissement d'une `<meta>` ;
 * - `EntityCard` : une `<img>` pour son `image`.
 *
 * LA MÊME RÈGLE QUE LE MARKDOWN. Rien ne se charge, l'origine de l'application comprise : « Image non
 * affichée », son texte de remplacement et son adresse, en clair et sans lien. Une carte
 * (`EntityCard`) garde tout le reste, sans son image : son titre, qui en était le texte de
 * remplacement, reste affiché. Le modèle voit toujours ces composants, avec leurs descriptions : ce
 * qu'il écrit déjà continue de s'afficher, en texte.
 *
 * L'interface générée reste fermée par défaut (`OPENBOT_GENERATIVE_UI`). `app/tests/a2ui-medias.test.tsx`
 * vérifie qu'aucun composant du catalogue ne pose d'élément qui charge, et qu'un composant nouveau dont
 * une propriété porte une adresse ne passe pas sans être relu.
 *
 * CE QUI RESTE, HORS DE CE FICHIER. La couleur de fond d'un conteneur (`background`, `hoverBackground`)
 * est une chaîne libre que le SDK pose telle quelle dans le style : écrite `url(…)` par le modèle, elle
 * fait charger une image par le CSS. Seule la politique de sécurité du contenu en rapport seul
 * (`shared/csp.ts`) la relève. Voir le guide du RSSI.
 */

type Props<Name extends GenerativeUIComponentName<typeof standardUI>> =
  GenerativeUIComponentProps<typeof standardUI, Name>;

/** Le texte qui remplace un média : ce qu'il est, ce qu'il montre, et son adresse en clair. */
function MediaEnTexte({
  media,
  libelle,
  adresse,
}: {
  media: "image" | "video" | "son" | "html";
  libelle: string;
  adresse?: string | undefined;
}) {
  return (
    <span
      data-escouade-media={media}
      className="text-muted-foreground italic break-all"
    >
      {adresse ? `${libelle} (${adresse})` : libelle}
    </span>
  );
}

function libelleImage(texte: string | undefined): string {
  const alt = texte?.trim();
  return alt
    ? t(`Image non affichée : ${alt}`, `Image not shown: ${alt}`)
    : t("Image non affichée", "Image not shown");
}

/** `Image` : une image, en texte. */
export function A2UIImage(props: Props<"Image">) {
  return (
    <MediaEnTexte
      media="image"
      libelle={libelleImage(props.description)}
      adresse={props.url}
    />
  );
}

/** Une image de `ImageGrid`, telle que le SDK la déclare (`gridImage`). */
type ImageDeGrille = {
  url: string;
  description?: string | undefined;
  caption?: string | undefined;
};

/** `ImageGrid` : chaque image de la grille, en texte, l'une sous l'autre. */
export function A2UIImageGrid(props: Props<"ImageGrid">) {
  const images: ImageDeGrille[] = props.images ?? [];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {images.map((image, index) => (
        <MediaEnTexte
          // L'ordre de la grille est celui du modèle, et deux images peuvent avoir la même adresse.
          // biome-ignore lint/suspicious/noArrayIndexKey: aucune autre clé n'est stable ici.
          key={index}
          media="image"
          libelle={libelleImage(image.description ?? image.caption)}
          adresse={image.url}
        />
      ))}
    </div>
  );
}

const LARGEUR_DIAPOSITIVE = { sm: 160, md: 240, lg: 320 } as const;

/** `CarouselMediaItem` : la diapositive garde sa place et ses enfants, son image devient du texte. */
export function A2UICarouselMediaItem(props: Props<"CarouselMediaItem">) {
  const taille: keyof typeof LARGEUR_DIAPOSITIVE =
    props.size === "sm" || props.size === "lg" ? props.size : "md";
  return (
    <div
      data-a2ui-carousel-media=""
      style={{
        display: "flex",
        flexDirection: "column",
        flex: "0 0 auto",
        gap: 8,
        scrollSnapAlign: "start",
        width: LARGEUR_DIAPOSITIVE[taille],
      }}
    >
      <MediaEnTexte
        media="image"
        libelle={libelleImage(props.description)}
        adresse={props.url}
      />
      {props.children}
    </div>
  );
}

/** `Video` : une vidéo, en texte, YouTube compris. Ni affiche, ni sous-titres, ni vignette. */
export function A2UIVideo(props: Props<"Video">) {
  const titre = props.title?.trim();
  return (
    <MediaEnTexte
      media="video"
      libelle={
        titre
          ? t(`Vidéo non affichée : ${titre}`, `Video not shown: ${titre}`)
          : t("Vidéo non affichée", "Video not shown")
      }
      adresse={props.url}
    />
  );
}

/** `AudioPlayer` : un son, en texte. */
export function A2UIAudioPlayer(props: Props<"AudioPlayer">) {
  const description = props.description?.trim();
  return (
    <MediaEnTexte
      media="son"
      libelle={
        description
          ? t(
              `Son non affiché : ${description}`,
              `Audio not shown: ${description}`,
            )
          : t("Son non affiché", "Audio not shown")
      }
      adresse={props.url}
    />
  );
}

/** `HtmlView` : le HTML du modèle n'est pas dessiné. Son titre seul, sans le HTML. */
export function A2UIHtmlView(props: Props<"HtmlView">) {
  const titre = props.title?.trim();
  return (
    <MediaEnTexte
      media="html"
      libelle={
        titre
          ? t(
              `Contenu HTML non affiché : ${titre}`,
              `HTML content not shown: ${titre}`,
            )
          : t("Contenu HTML non affiché", "HTML content not shown")
      }
    />
  );
}

const carte = standardUI.components.get("EntityCard");
if (!carte) throw new Error("Le catalogue standard n'a pas d'EntityCard");
const StandardEntityCard = carte.component;

/** `EntityCard` : la carte du SDK, sans son image. */
export function A2UIEntityCard(props: Props<"EntityCard">) {
  return <StandardEntityCard {...props} image={undefined} />;
}

/**
 * Les surcharges de ces composants, pour `createGenerativeUI({ overrides })` (`a2ui.ts`). Leur liste
 * est aussi celle que relit `app/tests/a2ui-medias.test.tsx`.
 */
export const MEDIAS_EN_TEXTE = {
  Image: { component: A2UIImage },
  ImageGrid: { component: A2UIImageGrid },
  CarouselMediaItem: { component: A2UICarouselMediaItem },
  Video: { component: A2UIVideo },
  AudioPlayer: { component: A2UIAudioPlayer },
  HtmlView: { component: A2UIHtmlView },
  EntityCard: { component: A2UIEntityCard },
} as const;
