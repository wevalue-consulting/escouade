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
 * - `waiting` : il attend une validation, yeux grands ouverts, pastille rouge qui bat ;
 * - `done` : il sourit, pastille verte.
 *
 * Sous `prefers-reduced-motion`, rien ne bouge (styles dans `theme.css`).
 */

export type ColleagueState =
  | "idle"
  | "working"
  | "thinking"
  | "waiting"
  | "done";

/** Les couleurs des maquettes, puis des teintes voisines de la même famille. */
const COLORS = [
  "#000091",
  "#1f8d49",
  "#6a6af4",
  "#a94645",
  "#0063cb",
  "#7d4e5b",
  "#00726b",
  "#716043",
] as const;

const ACCESSORIES = ["ant", "glasses", "cap", "bow", "none"] as const;
type Accessory = (typeof ACCESSORIES)[number];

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

export function colleagueLook(seed: string | null | undefined): {
  color: string;
  accessory: Accessory;
} {
  const value = hash(seed);
  return {
    color: COLORS[value % COLORS.length],
    accessory:
      ACCESSORIES[Math.floor(value / COLORS.length) % ACCESSORIES.length],
  };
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
          <circle cx="24" cy="1.5" r="2.6" fill="#e1000f" />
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
          <path d="M7 15q17-15 34 0z" fill="#000091" />
          <path
            d="M33 13.5h11"
            stroke="#000091"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </>
      );
    case "bow":
      return (
        <>
          <path d="M18 39l6 3.5-6 3.5zM30 39l-6 3.5 6 3.5z" fill="#141428" />
          <circle cx="24" cy="42.5" r="1.6" fill="#141428" />
        </>
      );
    default:
      return null;
  }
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
  const { color, accessory } = colleagueLook(seed);
  const eyeHeight = state === "waiting" ? 5 : 4.2;
  // Chacun cligne à son rythme : une barre latérale de têtes qui clignent ensemble fait automate.
  const blinkDelay = `${-(hash(seed) % 4200)}ms`;
  return (
    <span
      role="img"
      aria-label={name}
      data-colleague-state={state}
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
        <rect x="4" y="6" width="40" height="36" rx="12" fill={color} />
        <AccessoryShape accessory={accessory} color={color} />
        <g className="eyes" style={{ animationDelay: blinkDelay }}>
          <ellipse cx="18" cy="23" rx="3.4" ry={eyeHeight} fill="#fff" />
          <ellipse cx="30" cy="23" rx="3.4" ry={eyeHeight} fill="#fff" />
          <g className="pupils">
            <circle cx="18" cy="24" r="1.9" fill="#141428" />
            <circle cx="30" cy="24" r="1.9" fill="#141428" />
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
          <g className="think" fill="#8a8aa0">
            <circle cx="38" cy="4" r="1.6" />
            <circle cx="42.5" cy="3" r="1.6" />
            <circle cx="47" cy="2" r="1.6" />
          </g>
        ) : null}
        {state === "waiting" ? (
          <g className="badge">
            <circle
              cx="41"
              cy="8"
              r="6"
              fill="#e1000f"
              stroke="#fff"
              strokeWidth="1.5"
            />
            <path
              d="M41 5v3.6M41 10.6v.1"
              stroke="#fff"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </g>
        ) : null}
        {state === "done" ? (
          <g>
            <circle
              cx="41"
              cy="8"
              r="6"
              fill="#18753c"
              stroke="#fff"
              strokeWidth="1.5"
            />
            <path
              d="M38.4 8.2l1.8 1.8 3.4-3.6"
              stroke="#fff"
              strokeWidth="1.6"
              fill="none"
              strokeLinecap="round"
            />
          </g>
        ) : null}
      </svg>
    </span>
  );
}
