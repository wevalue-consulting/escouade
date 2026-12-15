// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * La tête d'un collègue IA. Escouade (#539, direction « Regard » choisie par Félix) : une pastille à
 * deux yeux, sans bouche ni accessoire, dont tout le soin passe dans le mouvement.
 *
 * Teinte et silhouette viennent de la graine du collègue IA (`avatarSeed`), pour qu'il garde la même
 * tête partout et après un renommage. Les yeux disent ce qu'il fait :
 *
 * - `idle` : rien ne bouge ;
 * - `thinking` : il lève les yeux et les promène, son corps respire ;
 * - `working` : il regarde son travail et le balaie, son corps bat la mesure ;
 * - `waiting` : yeux grands ouverts, il sautille deux fois puis attend ;
 * - `done` : ses yeux sourient, son corps rebondit une fois.
 *
 * Il cligne des yeux au survol et à chaque changement d'état.
 *
 * Où regardent les yeux est une pose, qui reste sous `prefers-reduced-motion`. Tout ce qui bouge n'y
 * est pas : les styles sont dans `theme.css`. Une animation qui dure le temps d'un tour s'arrête
 * avec lui, et le bouton Arrêter l'interrompt. Partout, quelle que soit la taille, elle s'arrête
 * aussi d'elle-même au bout de 5 s au plus (WCAG 2.2.2) ; la pose et le marqueur gardent l'état
 * visible. Seule la tête de l'en-tête de la conversation ouverte bouge tant que le collègue IA
 * travaille (`data-colleague-live`, posé par `ConversationAvatar`).
 *
 * Escouade (#86, spec 07) : l'état se voit aussi par une forme, pas seulement par une couleur ni par
 * l'expression. Un marqueur en bas à droite :
 *
 * - trois points sur fond bleu : au travail, et réfléchit ;
 * - un rond orange marqué d'un « ! » qui bat : attend une validation ;
 * - un rond vert marqué d'une coche : a fini ;
 * - rien au repos.
 *
 * Le texte alternatif dit le nom et l'état (`colleagueLabel`). La pastille du béret, qui disait le
 * chef d'équipe, est partie avec le marqueur (spec 16). Là où la tête est cachée à côté du nom écrit,
 * « collègue IA » suit ce nom en texte masqué (`ColleagueKind`, #1456).
 *
 * Escouade (#851) : une seule tête porte des accessoires, celle de Dr Éclosion (`savant-fou`), le
 * collègue IA qui fabrique les collègues IA. Une mèche ébouriffée et des lunettes rondes de labo :
 * une exception à « Regard », que Félix accepte pour lui seul. Ses yeux, ses états, ses mouvements,
 * son marqueur et son texte alternatif sont ceux de toutes les têtes.
 */

import { TETE_SAVANT_FOU } from "@openbot/shared/tete-savant-fou";
import { useEffect, useId, useRef } from "react";
import { t } from "@/lib/i18n";

export type ColleagueState =
  | "idle"
  | "working"
  | "thinking"
  | "waiting"
  | "done";

/** Les quatre silhouettes d'une tête : ronde, galet, carré doux, dôme. */
type Shape = "round" | "pebble" | "soft-square" | "dome";

type Look = {
  /**
   * La teinte, de 1 à 8 : les jetons `--colleague-N` et `--colleague-N-accent` de `theme.css`, que
   * le thème DSFR peut redéfinir.
   */
  hue: number;
  shape: Shape;
  /** Escouade (#851) : la mèche et les lunettes de Dr Éclosion. Aucune autre tête ne les porte. */
  savant?: true;
};

const SHAPES: readonly Shape[] = ["round", "pebble", "soft-square", "dome"];

/**
 * Le décalage de silhouette de chaque teinte. Sur une même ligne de huit têtes, deux teintes
 * voisines n'ont jamais la même silhouette : les deux violets (1 et 5), les deux verts (2 et 7),
 * l'orange et la brique (4 et 6), le bleu et l'ardoise (3 et 8).
 */
const SHAPE_OFFSET = [0, 1, 2, 3, 2, 0, 3, 1] as const;

/**
 * Les têtes qu'on peut choisir pour un collègue IA, numérotées `tete-01` à `tete-24`. Chacune garde
 * la teinte qu'elle avait avant « Regard » : les encres des têtes du site escouade-site (violet,
 * vert, bleu, orange), puis l'accent, l'attente, le validé et le texte secondaire. Les trois têtes
 * d'une même teinte ont trois silhouettes différentes : les 24 couples sont distincts.
 */
export const COLLEAGUE_FACES: readonly Look[] = Array.from(
  { length: 24 },
  (_, index) => ({
    hue: (index % 8) + 1,
    shape: SHAPES[(Math.floor(index / 8) + SHAPE_OFFSET[index % 8]) % 4],
  }),
);

/** La graine d'une tête choisie : `tete-07` pour la septième. */
export function faceSeed(index: number): string {
  return `tete-${String(index + 1).padStart(2, "0")}`;
}

/** FNV-1a sur 32 bits : stable, sans dépendance, assez bien réparti pour une graine courte. */
function hash(seed: string | null | undefined): number {
  // Une graine absente (collègue IA pas encore chargé) donne une tête par défaut, pas une erreur.
  seed = seed ?? "";
  let value = 0x811c9dc5;
  for (let index = 0; index < seed.length; index++) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

/**
 * Escouade (#851) : la tête de Dr Éclosion, sous sa graine `savant-fou`. L'ardoise et la silhouette
 * ronde : un couple qu'aucune des 24 têtes n'a, et une mèche grise de vieux savant. Elle n'est pas
 * dans `COLLEAGUE_FACES` : le sélecteur de têtes ne la propose pas, et aucune graine ne la tire au
 * hasard.
 */
export const SAVANT_FOU: Look = { hue: 8, shape: "round", savant: true };

/**
 * La tête d'une graine : celle de Dr Éclosion (`savant-fou`), celle qui a été choisie (`tete-NN`),
 * sinon une des 24 tirée de la graine, pour qu'un collègue IA sans choix garde la même tête partout
 * et après un renommage.
 */
export function colleagueLook(seed: string | null | undefined): Look {
  if (seed === TETE_SAVANT_FOU) return SAVANT_FOU;
  const chosen = /^tete-(\d{2})$/.exec(seed ?? "");
  if (chosen) {
    const look = COLLEAGUE_FACES[Number(chosen[1]) - 1];
    if (look) return look;
  }
  return COLLEAGUE_FACES[hash(seed) % COLLEAGUE_FACES.length];
}

/**
 * Le corps, dans le carré de 48. Il ne sort pas de 3 à 45 : le marqueur garde sa place.
 */
function Body({ shape, fill }: { shape: Shape; fill: string }) {
  switch (shape) {
    case "round":
      return <circle className="cf-body" cx="24" cy="24" r="20" fill={fill} />;
    case "soft-square":
      return (
        <rect
          className="cf-body"
          x="4"
          y="4"
          width="40"
          height="40"
          rx="13"
          fill={fill}
        />
      );
    case "pebble":
      return (
        <path
          className="cf-body"
          d="M25 6C37.5 5.6 45.2 13.4 44.8 25 44.4 36.4 35.6 43.4 23.4 43 11.6 42.6 3 35.4 3.2 24 3.4 12.6 12.4 6.4 25 6Z"
          fill={fill}
        />
      );
    case "dome":
      return (
        <path
          className="cf-body"
          d="M24 4C36 4 44 13.5 44 26v8c0 5.5-4 9.5-10 9.5H14c-6 0-10-4-10-9.5v-8C4 13.5 12 4 24 4Z"
          fill={fill}
        />
      );
  }
}

/**
 * Escouade (#851) : la mèche ébouriffée de Dr Éclosion, dessinée derrière le corps rond, du même
 * dégradé que lui : elle déborde du haut et des côtés de la tête, plus à gauche qu'à droite, avec
 * deux épis. Elle est dans le corps (`.cf-figure`) : elle respire, bat la mesure, sautille et
 * rebondit avec lui. Au repos, elle dépasse le haut du carré de moins d'une unité.
 */
function SavantHair({ fill }: { fill: string }) {
  return (
    <path
      className="cf-hair"
      data-accessory="hair"
      d="M9 17C5.2 16.4 3.8 13 5.8 10.6 4.8 7.4 7.4 4.8 10.4 5.6 11 2.4 14.8 1 17.4 2.8 18.6.2 22.6-.4 24.6 1.8 26.4-.2 30.4.4 31.2 3 34.4 2 37.8 4 37.6 7.2 40.6 7.8 42.4 11 40.8 13.4 43.2 14.8 42.4 17.4 39.4 17.6ZM7.6 10.4C4.6 9.8 2.6 8.2 1.8 6 4 7 6 7.2 8.4 7ZM31.6 3.6C32 1 34-.4 36.4-.6 34.8.8 34.4 2.4 34.8 4.2Z"
      fill={fill}
    />
  );
}

/**
 * Escouade (#851) : les lunettes rondes de labo de Dr Éclosion, deux verres autour des yeux et leurs
 * branches, d'une encre tirée de la teinte. Elles suivent son regard comme une tête qui tourne
 * (`.cf-glasses`, `theme.css`) ; elles ne clignent pas, et restent quand ses yeux sourient.
 */
function SavantGlasses({ hue }: { hue: number }) {
  return (
    <g
      className="cf-glasses"
      data-accessory="glasses"
      fill="none"
      strokeLinecap="round"
      strokeWidth="1.4"
      style={{
        stroke: `color-mix(in oklab, var(--colleague-${hue}) 25%, black)`,
      }}
    >
      <circle cx="18.3" cy="22.4" r="5.5" />
      <circle cx="29.7" cy="22.4" r="5.5" />
      <path d="M12.9 21.6 8.2 20M35.1 21.6 39.8 20" />
    </g>
  );
}

/**
 * Le dégradé de la teinte, éclairé en haut à gauche par son accent. Sur la boîte de chaque forme,
 * sauf pour Dr Éclosion : la boîte de son corps rond (4 à 44), écrite en coordonnées, pour que sa
 * mèche continue le dégradé du corps sans couture.
 */
function gradientFrame(savant: boolean | undefined) {
  return savant
    ? {
        gradientUnits: "userSpaceOnUse",
        x1: "10",
        y1: "4",
        x2: "28.8",
        y2: "42",
      }
    : { x1: "0.15", y1: "0", x2: "0.62", y2: "0.95" };
}

/**
 * Un clin d'œil quand l'état change. Il passe par l'API Web Animations plutôt que par une classe
 * qu'on retire puis remet, ce qui forcerait une mise en page. Sous « mouvement réduit », pas de clin.
 */
function blink(eyes: SVGGElement | null) {
  if (!eyes || typeof window.matchMedia !== "function") return;
  if (!window.matchMedia("(prefers-reduced-motion: no-preference)").matches)
    return;
  for (const eye of eyes.querySelectorAll<SVGElement>(".cf-eye")) {
    eye.animate?.(
      [
        { transform: "scaleY(1)" },
        { transform: "scaleY(0.1)" },
        { transform: "scaleY(1)" },
      ],
      { duration: 240, easing: "ease-in-out" },
    );
  }
}

/** Ce qu'un avatar montre en plus de la tête : l'état. */
type Marks = { state?: ColleagueState };

/**
 * Escouade (#86) : ce que dit l'état dans le texte alternatif, ou rien au repos.
 *
 * « Réfléchit » se dit « au travail » : un seul marqueur pour les deux (spec 07, question 1), et
 * l'animation garde la nuance pour qui la voit.
 */
export function colleagueStateWords(state: ColleagueState): string | null {
  switch (state) {
    case "working":
    case "thinking":
      return t("au travail", "working");
    case "waiting":
      return t("attend votre validation", "waiting for your approval");
    case "done":
      return t("a fini", "done");
    default:
      return null;
  }
}

/**
 * Le texte alternatif d'un avatar : le nom et l'état (« Subventions, au travail » ; « Courrier,
 * attend votre validation »). Au repos, le texte est le nom seul.
 */
export function colleagueLabel(
  name: string,
  { state = "idle" }: Marks = {},
): string {
  return [name, colleagueStateWords(state)]
    .filter((part): part is string => Boolean(part))
    .join(", ");
}

/**
 * L'état sans le nom, en début de phrase (« Au travail… »), ou `null`
 * quand il n'y a rien à dire : pour un avatar caché aux lecteurs d'écran parce que la ligne à côté
 * le nomme déjà, comme dans la barre latérale.
 *
 * « Au travail… » garde les points de suspension du badge que la barre latérale disait avant les
 * marqueurs (`t("Au travail…", "Working…")`) : le même texte, lu au même endroit.
 */
export function colleagueStatus({ state = "idle" }: Marks): string | null {
  const said = colleagueLabel("", { state });
  if (!said) return null;
  const sentence = said.charAt(0).toLocaleUpperCase() + said.slice(1);
  return state === "working" || state === "thinking"
    ? `${sentence}…`
    : sentence;
}

/**
 * Escouade (#1456) : ce que la tête dit à qui la voit, qu'il s'agit d'un collègue IA, dit en mots à
 * un lecteur d'écran. Là où la tête est cachée parce que le nom est écrit à côté (la ligne de la
 * barre de gauche, l'en-tête de la conversation, la ligne de qui répond), ce texte masqué suit le
 * nom : « Jordan, collègue IA ». Le nom reste en tête de ce qui est lu, tel qu'il est affiché, et un
 * collègue IA au prénom humain ne s'entend plus comme une personne d'un groupe.
 *
 * C'est l'équivalent en mots d'un signe visible, la tête (WCAG 1.1.1), et pas une information
 * réservée aux lecteurs d'écran : seul un collègue IA a une tête, une personne n'en a jamais.
 * Jamais sur la ligne d'une personne, ni sur le nom d'un groupe.
 */
export function ColleagueKind() {
  return (
    <span className="sr-only" data-slot="colleague-kind">
      {t(", collègue IA", ", Bot")}
    </span>
  );
}

/**
 * Sous cette taille en pixels, le marqueur grossit d'un tiers : à 20 pixels, la plus petite tête de
 * la conversation, les trois points et le « ! » d'un marqueur à l'échelle de la tête ne feraient
 * qu'un pixel (spec 07, risques : essai à 20 pixels).
 */
const SMALL_FACE = 28;
const SMALL_MARKER_SCALE = 1.35;

/**
 * Escouade (#184) : jusqu'où une tête d'au moins 28 pixels dessine hors de sa boîte, en part de sa
 * taille, avec une marge. Le marqueur d'état déborde d'une unité au plus à droite et en bas ; le
 * corps « Regard » (#539) reste entre 3 et 45, et quand il sautille, il ne dépasse le haut du carré
 * que d'une unité. Pour réserver la
 * place de ce qui déborde, comme l'étape Nom sous la barre des étapes.
 *
 * La mèche de Dr Éclosion (#851) va plus haut : moins d'une unité au repos, et jusqu'à sept quand il
 * sautille. Aucune démonstration ne montre sa tête : l'étape Nom dessine celle de l'Assistant général.
 */
export const FACE_REACH = 4 / 48;

/**
 * Escouade (#86) : le marqueur d'état, une forme par état visible (spec 07, §2), centré en bas à
 * droite de la tête. Les pastilles orange et verte étaient en haut à droite.
 * `scale` le grossit autour de son centre, traits compris.
 */
function StateMarker({
  state,
  scale = 1,
}: {
  state: ColleagueState;
  scale?: number;
}) {
  const shape = markerShape(state);
  if (!shape || scale === 1) return shape;
  return (
    <g transform={`translate(41 41) scale(${scale}) translate(-41 -41)`}>
      {shape}
    </g>
  );
}

function markerShape(state: ColleagueState) {
  switch (state) {
    case "working":
    case "thinking":
      return (
        <g className="marker-working" data-marker="working">
          <circle
            cx="41"
            cy="41"
            r="7"
            fill="#2f6a91"
            stroke="#fff"
            strokeWidth="1.5"
          />
          <circle className="dot" cx="37.8" cy="41" r="1.3" fill="#fff" />
          <circle className="dot" cx="41" cy="41" r="1.3" fill="#fff" />
          <circle className="dot" cx="44.2" cy="41" r="1.3" fill="#fff" />
        </g>
      );
    case "waiting":
      return (
        <g className="badge" data-marker="waiting">
          <circle
            cx="41"
            cy="41"
            r="7"
            fill="#fb5f24"
            stroke="#fff"
            strokeWidth="1.5"
          />
          <path
            d="M41 37.4v4.2M41 44.4v.1"
            stroke="#fff"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
      );
    case "done":
      return (
        <g data-marker="done">
          <circle
            cx="41"
            cy="41"
            r="7"
            fill="#00936a"
            stroke="#fff"
            strokeWidth="1.5"
          />
          <path
            d="M38 41.2l2 2 3.8-4"
            stroke="#fff"
            strokeWidth="1.8"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    default:
      return null;
  }
}

/**
 * Le marqueur d'état seul, pour l'avatar d'une conversation de groupe : chaque tête y est découpée en
 * rond, ce qui couperait un marqueur dessiné dans son coin. Rien au repos.
 */
export function ColleagueStateMarker({
  state,
  size,
}: {
  state: ColleagueState;
  size: number;
}) {
  if (state === "idle") return null;
  return (
    <svg
      aria-hidden="true"
      className={`colleague-marker ${state}`}
      data-colleague-state={state}
      height={size}
      overflow="visible"
      viewBox="33 33 16 16"
      width={size}
    >
      <StateMarker state={state} />
    </svg>
  );
}
export function ColleagueFace({
  seed,
  name,
  size = 32,
  state = "idle",
}: {
  seed: string;
  name: string;
  size?: number;
  state?: ColleagueState;
}) {
  const { hue, shape, savant } = colleagueLook(seed);
  // L'identifiant du dégradé, propre à chaque tête : plusieurs têtes partagent la page.
  const gradient = `cf-${useId().replace(/[^\w-]/g, "")}`;
  const eyes = useRef<SVGGElement>(null);
  const shown = useRef(state);
  useEffect(() => {
    if (shown.current === state) return;
    shown.current = state;
    blink(eyes.current);
  }, [state]);
  return (
    <span
      role="img"
      aria-label={colleagueLabel(name, { state })}
      data-colleague-state={state}
      className="inline-flex shrink-0"
      style={{ height: size, width: size }}
    >
      <svg
        aria-hidden="true"
        className={`colleague-face ${state}`}
        data-look={`${hue}-${shape}`}
        height={size}
        overflow="visible"
        viewBox="0 0 48 48"
        width={size}
      >
        <defs>
          {/* La teinte, éclairée en haut à gauche par son accent. */}
          <linearGradient id={gradient} {...gradientFrame(savant)}>
            <stop
              offset="0"
              style={{
                stopColor: `color-mix(in oklab, var(--colleague-${hue}-accent) 48%, var(--colleague-${hue}))`,
              }}
            />
            <stop
              offset="0.6"
              style={{ stopColor: `var(--colleague-${hue})` }}
            />
          </linearGradient>
        </defs>
        <g className="cf-figure">
          {savant ? <SavantHair fill={`url(#${gradient})`} /> : null}
          <Body shape={shape} fill={`url(#${gradient})`} />
          <g className="cf-eyes" ref={eyes}>
            <rect
              className="cf-eye"
              x="15"
              y="17.2"
              width="6.6"
              height="10.4"
              rx="3.3"
              fill="#fff"
            />
            <rect
              className="cf-eye"
              x="26.4"
              y="17.2"
              width="6.6"
              height="10.4"
              rx="3.3"
              fill="#fff"
            />
          </g>
          {/* Les yeux qui sourient, quand il a fini. */}
          <g
            className="cf-smile"
            fill="none"
            stroke="#fff"
            strokeWidth="2.6"
            strokeLinecap="round"
          >
            <path d="M14.9 25.2q3.4-5 6.8 0" />
            <path d="M26.3 25.2q3.4-5 6.8 0" />
          </g>
          {savant ? <SavantGlasses hue={hue} /> : null}
        </g>
        <StateMarker
          scale={size < SMALL_FACE ? SMALL_MARKER_SCALE : 1}
          state={state}
        />
      </svg>
    </span>
  );
}
