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
 * - `waiting` : il attend une validation, yeux grands ouverts, pastille orange qui bat ;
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

type Accessory =
  | "ant"
  | "glasses"
  | "cap"
  | "bow"
  | "none"
  | "headset"
  | "beret"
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
  { color: "#a33a08", accessory: "beret", corner: 12 },
  { color: "#05704f", accessory: "sprout", corner: 12 },
  { color: "#4d5d77", accessory: "star", corner: 12 },
  { color: "#6450fb", accessory: "cheeks", corner: 18 },
  { color: "#00936a", accessory: "ant", corner: 6 },
  { color: "#2f6a91", accessory: "glasses", corner: 18 },
  { color: "#e2541d", accessory: "headset", corner: 6 },
  { color: "#5a45f5", accessory: "bow", corner: 18 },
  { color: "#a33a08", accessory: "cap", corner: 6 },
  { color: "#05704f", accessory: "beret", corner: 18 },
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
    case "beret":
      return (
        <>
          <ellipse cx="22" cy="8" rx="15" ry="4.8" fill="#0e2c3f" />
          <path
            d="M22 3.4V1"
            stroke="#0e2c3f"
            strokeWidth="2"
            strokeLinecap="round"
          />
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
  const { color, accessory, corner } = colleagueLook(seed);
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
        {state === "waiting" ? (
          <g className="badge">
            <circle
              cx="41"
              cy="8"
              r="6"
              fill="#fb5f24"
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
              fill="#00936a"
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
