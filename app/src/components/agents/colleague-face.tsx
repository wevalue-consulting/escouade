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
 * En haut à gauche, la pastille en forme de béret dit le chef d'équipe. Le texte alternatif dit le
 * nom, le rôle de chef d'équipe et l'état (`colleagueLabel`).
 */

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
 * La tête d'une graine : celle qui a été choisie (`tete-NN`), sinon une des 24 tirée de la graine,
 * pour qu'un collègue IA sans choix garde la même tête partout et après un renommage.
 */
export function colleagueLook(seed: string | null | undefined): Look {
  const chosen = /^tete-(\d{2})$/.exec(seed ?? "");
  if (chosen) {
    const look = COLLEAGUE_FACES[Number(chosen[1]) - 1];
    if (look) return look;
  }
  return COLLEAGUE_FACES[hash(seed) % COLLEAGUE_FACES.length];
}

/**
 * Le corps, dans le carré de 48. Il ne sort pas de 3 à 45 : le marqueur et le béret gardent leur
 * place.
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

/** Ce qu'un avatar montre en plus de la tête : le rôle de chef d'équipe et l'état. */
type Marks = { teamLead?: boolean; state?: ColleagueState };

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
 * Le texte alternatif d'un avatar : le nom, le rôle de chef d'équipe s'il l'est, et l'état
 * (« Subventions, au travail » ; « Courrier, chef d'équipe, attend votre validation »).
 *
 * Le rôle n'est pas répété quand le nom le dit déjà : le chef d'équipe du paquet par défaut
 * s'appelle « Chef d'équipe ». Au repos, le texte est le nom seul.
 */
export function colleagueLabel(
  name: string,
  { teamLead = false, state = "idle" }: Marks = {},
): string {
  const role = t("chef d'équipe", "team lead");
  const saysRole = name.toLocaleLowerCase().includes(role.toLocaleLowerCase());
  return [name, teamLead && !saysRole ? role : null, colleagueStateWords(state)]
    .filter((part): part is string => Boolean(part))
    .join(", ");
}

/**
 * Le rôle et l'état sans le nom, en début de phrase (« Chef d'équipe, au travail… »), ou `null`
 * quand il n'y a rien à dire : pour un avatar caché aux lecteurs d'écran parce que la ligne à côté
 * le nomme déjà, comme dans la barre latérale.
 *
 * « Au travail… » garde les points de suspension du badge que la barre latérale disait avant les
 * marqueurs (`t("Au travail…", "Working…")`) : le même texte, lu au même endroit.
 */
export function colleagueStatus({
  teamLead = false,
  state = "idle",
}: Marks): string | null {
  const said = colleagueLabel("", { teamLead, state });
  if (!said) return null;
  const sentence = said.charAt(0).toLocaleUpperCase() + said.slice(1);
  return state === "working" || state === "thinking"
    ? `${sentence}…`
    : sentence;
}

/**
 * Escouade (#86) : la pastille du chef d'équipe, en haut à gauche de la tête. C'est le dessin du
 * béret qui était l'accessoire de deux têtes, cerclé de blanc pour se détacher de toutes les
 * couleurs, et penché comme se porte un béret.
 */
function BeretBadge() {
  // Escouade (#539) : la tête « Regard » est ronde, le béret déborde sur le fond. En sombre, un béret
  // bleu nuit cerclé de blanc s'y lisait comme une auréole : il prend la couleur du texte, cerclée
  // de celle du fond (`theme.css`). Les attributs restent pour une page sans ces styles.
  return (
    <g className="beret" data-mark="team-lead" transform="rotate(-14 9 7)">
      <ellipse
        cx="9"
        cy="7"
        rx="9.5"
        ry="4.8"
        fill="#0e2c3f"
        stroke="#fff"
        strokeWidth="1.5"
        style={{
          fill: "var(--colleague-beret, #0e2c3f)",
          stroke: "var(--colleague-beret-edge, #fff)",
        }}
      />
      <path
        d="M9 2.2V-0.4"
        stroke="#0e2c3f"
        strokeWidth="2"
        strokeLinecap="round"
        style={{ stroke: "var(--colleague-beret, #0e2c3f)" }}
      />
    </g>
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
 * taille, avec une marge. La pastille du béret déborde d'environ une unité à gauche et en haut, le
 * marqueur d'état d'une unité au plus à droite et en bas ; le corps « Regard » (#539) reste entre 3
 * et 45, et quand il sautille, il ne dépasse le haut du carré que d'une unité. Pour réserver la
 * place de ce qui déborde, comme l'étape Nom sous la barre des étapes.
 */
export const FACE_REACH = 4 / 48;

/**
 * Escouade (#86) : le marqueur d'état, une forme par état visible (spec 07, §2), centré en bas à
 * droite de la tête. Les pastilles orange et verte étaient en haut à droite ; le haut est au béret.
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
  teamLead = false,
}: {
  seed: string;
  name: string;
  size?: number;
  state?: ColleagueState;
  /** Escouade (#86) : un chef d'équipe (spec 01) porte la pastille du béret. */
  teamLead?: boolean;
}) {
  const { hue, shape } = colleagueLook(seed);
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
      aria-label={colleagueLabel(name, { teamLead, state })}
      data-colleague-state={state}
      data-team-lead={teamLead ? "true" : undefined}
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
          <linearGradient id={gradient} x1="0.15" y1="0" x2="0.62" y2="0.95">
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
        </g>
        {teamLead ? <BeretBadge /> : null}
        <StateMarker
          scale={size < SMALL_FACE ? SMALL_MARKER_SCALE : 1}
          state={state}
        />
      </svg>
    </span>
  );
}
