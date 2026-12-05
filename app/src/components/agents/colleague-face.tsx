// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * La tête d'un collègue IA, telle que la dessinent les maquettes (`docs/maquettes/maquettes.html`,
 * fonction `avatar()`) : un visage carré aux angles arrondis, deux yeux, une bouche, un accessoire.
 *
 * Couleur et accessoire viennent de la graine du collègue IA (`avatarSeed`), pour qu'il garde la même
 * tête partout et après un renommage. La tête est animée selon ce qu'il fait :
 *
 * - `idle` : il cligne des yeux de temps en temps ;
 * - `working` : ses yeux balaient l'écran ;
 * - `thinking` : il lève les yeux, trois bulles s'allument tour à tour ;
 * - `waiting` : il attend une validation, yeux grands ouverts ;
 * - `done` : il sourit.
 *
 * Escouade (#86, spec 07) : l'état se voit aussi par une forme, pas seulement par une couleur ni par
 * l'expression. Un marqueur en bas à droite : trois points sur fond bleu (au travail, et réfléchit),
 * un rond orange marqué d'un « ! » qui bat (attend une validation), un rond vert marqué d'une coche
 * (a fini) ; rien au repos. En haut à gauche, la pastille en forme de béret dit le chef d'équipe : le
 * béret n'est plus l'accessoire d'aucune tête. Le texte alternatif dit le nom, le rôle de chef
 * d'équipe et l'état (`colleagueLabel`).
 *
 * Sous `prefers-reduced-motion`, rien ne bouge (styles dans `theme.css`).
 */

import { t } from "@/lib/i18n";

export type ColleagueState =
  | "idle"
  | "working"
  | "thinking"
  | "waiting"
  | "done";

type Accessory =
  | "ant"
  | "glasses"
  | "cap"
  | "bow"
  | "none"
  | "headset"
  | "sprout"
  | "star"
  | "cheeks";

type Look = {
  color: string;
  accessory: Accessory;
  /** L'arrondi du visage : 6 carré, 12 comme les maquettes, 18 presque rond. */
  corner: number;
};

/**
 * Les têtes qu'on peut choisir pour un collègue IA, numérotées `tete-01` à `tete-24`. Les quatre
 * premières sont celles des maquettes (Courrier, Subventions, Veille, Accueil), dans les couleurs
 * des têtes du site escouade-site (violet, vert, bleu, orange) ; les autres en reprennent le dessin,
 * avec d'autres accessoires et quatre autres encres du site (accent, attente, validé, texte secondaire).
 */
export const COLLEAGUE_FACES: readonly Look[] = [
  { color: "#6450fb", accessory: "ant", corner: 12 },
  { color: "#00936a", accessory: "glasses", corner: 12 },
  { color: "#2f6a91", accessory: "cap", corner: 12 },
  { color: "#e2541d", accessory: "bow", corner: 12 },
  { color: "#5a45f5", accessory: "headset", corner: 12 },
  // Le béret est le signe du chef d'équipe (spec 07, #86) : cette tête porte l'étoile à la place.
  { color: "#a33a08", accessory: "star", corner: 12 },
  { color: "#05704f", accessory: "sprout", corner: 12 },
  { color: "#4d5d77", accessory: "star", corner: 12 },
  { color: "#6450fb", accessory: "cheeks", corner: 18 },
  { color: "#00936a", accessory: "ant", corner: 6 },
  { color: "#2f6a91", accessory: "glasses", corner: 18 },
  { color: "#e2541d", accessory: "headset", corner: 6 },
  { color: "#5a45f5", accessory: "bow", corner: 18 },
  { color: "#a33a08", accessory: "cap", corner: 6 },
  // Et celle-ci les joues, absentes elles aussi de sa couleur.
  { color: "#05704f", accessory: "cheeks", corner: 18 },
  { color: "#4d5d77", accessory: "glasses", corner: 6 },
  { color: "#6450fb", accessory: "sprout", corner: 6 },
  { color: "#00936a", accessory: "star", corner: 18 },
  { color: "#2f6a91", accessory: "none", corner: 12 },
  { color: "#e2541d", accessory: "cheeks", corner: 12 },
  { color: "#5a45f5", accessory: "ant", corner: 18 },
  { color: "#a33a08", accessory: "headset", corner: 18 },
  { color: "#05704f", accessory: "cap", corner: 18 },
  { color: "#4d5d77", accessory: "bow", corner: 6 },
];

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

function AccessoryShape({
  accessory,
  color,
}: {
  accessory: Accessory;
  color: string;
}) {
  switch (accessory) {
    case "ant":
      return (
        <>
          <path
            d="M24 7V1.5"
            stroke={color}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <circle cx="24" cy="1.5" r="2.6" fill="#00e99d" />
        </>
      );
    case "glasses":
      return (
        <g fill="none" stroke="#fff" strokeWidth="1.6">
          <rect x="12.5" y="18.5" width="11" height="9" rx="3" />
          <rect x="24.5" y="18.5" width="11" height="9" rx="3" />
          <path d="M23.5 22h1" />
        </g>
      );
    case "cap":
      return (
        <>
          <path d="M7 15q17-15 34 0z" fill="#0e2c3f" />
          <path
            d="M33 13.5h11"
            stroke="#0e2c3f"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </>
      );
    case "bow":
      return (
        <>
          <path d="M18 39l6 3.5-6 3.5zM30 39l-6 3.5 6 3.5z" fill="#0e2c3f" />
          <circle cx="24" cy="42.5" r="1.6" fill="#0e2c3f" />
        </>
      );
    case "headset":
      return (
        <>
          <path
            d="M7 24a17 17 0 0 1 34 0"
            stroke="#0e2c3f"
            strokeWidth="2.6"
            fill="none"
          />
          <rect x="3" y="20" width="6" height="10" rx="2" fill="#0e2c3f" />
          <rect x="39" y="20" width="6" height="10" rx="2" fill="#0e2c3f" />
          <path
            d="M42 30q0 7-9 7"
            stroke="#0e2c3f"
            strokeWidth="1.8"
            fill="none"
          />
          <circle cx="32" cy="37" r="1.8" fill="#00e99d" />
        </>
      );
    case "sprout":
      return (
        <>
          <path
            d="M24 7V2"
            stroke="#18753c"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path d="M24 3q-6-4-9 1q5 2 9-1z" fill="#3fc27a" />
          <path d="M24 3q6-4 9 1q-5 2-9-1z" fill="#18753c" />
        </>
      );
    case "star":
      return (
        <>
          <path
            d="M24 7V3"
            stroke={color}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M24 -3l1.5 3.1 3.4.5-2.5 2.4.6 3.4-3-1.6-3 1.6.6-3.4-2.5-2.4 3.4-.5z"
            fill="#ffca00"
          />
        </>
      );
    case "cheeks":
      return (
        <>
          <circle cx="12.5" cy="30" r="3" fill="#ff9a9e" opacity="0.75" />
          <circle cx="35.5" cy="30" r="3" fill="#ff9a9e" opacity="0.75" />
        </>
      );
    default:
      return null;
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
      />
      <path
        d="M9 2.2V-0.4"
        stroke="#0e2c3f"
        strokeWidth="2"
        strokeLinecap="round"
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
 * taille, avec une marge. L'étoile monte à 3 unités au-dessus du cadre de 48 ; la pastille du béret
 * déborde d'environ une unité à gauche, le marqueur d'état et les bulles de qui réfléchit d'une
 * unité au plus à droite et en bas. Pour réserver la place de ce qui déborde, comme l'étape Nom sous
 * la barre des étapes.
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
  const { color, accessory, corner } = colleagueLook(seed);
  const eyeHeight = state === "waiting" ? 5 : 4.2;
  // Chacun cligne à son rythme : une barre latérale de têtes qui clignent ensemble fait automate.
  const blinkDelay = `${-(hash(seed) % 4200)}ms`;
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
        height={size}
        overflow="visible"
        viewBox="0 0 48 48"
        width={size}
      >
        <rect x="4" y="6" width="40" height="36" rx={corner} fill={color} />
        <AccessoryShape accessory={accessory} color={color} />
        <g className="eyes" style={{ animationDelay: blinkDelay }}>
          <ellipse cx="18" cy="23" rx="3.4" ry={eyeHeight} fill="#fff" />
          <ellipse cx="30" cy="23" rx="3.4" ry={eyeHeight} fill="#fff" />
          <g className="pupils">
            <circle cx="18" cy="24" r="1.9" fill="#0e2c3f" />
            <circle cx="30" cy="24" r="1.9" fill="#0e2c3f" />
          </g>
        </g>
        <path
          d={state === "done" ? "M17 32q7 6 14 0" : "M19 33q5 2.5 10 0"}
          stroke="#fff"
          strokeWidth="2.2"
          fill="none"
          strokeLinecap="round"
        />
        {state === "thinking" ? (
          <g className="think" fill="#8f80ff">
            <circle cx="38" cy="4" r="1.6" />
            <circle cx="42.5" cy="3" r="1.6" />
            <circle cx="47" cy="2" r="1.6" />
          </g>
        ) : null}
        {teamLead ? <BeretBadge /> : null}
        <StateMarker
          scale={size < SMALL_FACE ? SMALL_MARKER_SCALE : 1}
          state={state}
        />
      </svg>
    </span>
  );
}
