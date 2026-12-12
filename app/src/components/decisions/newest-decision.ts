import {
  createContext,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";

/** Le volet étroit recouvre le fil et y répète ses validations. */
export const DecisionsCovered = createContext(false);

type WaitingDecision = {
  id: string;
  approval: boolean;
  denyKey?: string;
  createdAt?: number;
};
let waiting: readonly WaitingDecision[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Une ancienne demande peut apparaître tard dans le fil. L'heure de la
// demande prime sur son arrivée dans React. Entre questions sans date,
// l'ordre d'apparition reste la seule information disponible.
function newest() {
  // Impossible de classer une question sans date par rapport à une
  // validation datée. Un même chiffre peut refuser la première et
  // autoriser la seconde. Dans ce cas il faut viser une carte.
  if (
    waiting.some((card) => card.createdAt !== undefined) &&
    waiting.some((card) => !Number.isFinite(card.createdAt))
  )
    return undefined;
  let latest = waiting.at(-1);
  if (latest?.createdAt === undefined) {
    // Une validation de galerie peut devenir active au-dessus d'une
    // question déjà affichée. Ne se fier à l'ordre de montage qu'entre
    // questions ordinaires, même si aucune carte n'a de touche « deny ».
    if (waiting.length > 1 && waiting.some((card) => card.approval))
      return undefined;
    return latest;
  }
  let time = latest.createdAt;
  for (const card of waiting) {
    if (card.createdAt !== undefined && card.createdAt >= time) {
      latest = card;
      time = card.createdAt;
    }
  }
  // À heure identique, si le même chiffre peut refuser ou autoriser,
  // attendre que la personne cible les détails ou un choix d'une carte.
  const denyKey = latest.denyKey;
  if (
    waiting.some((card) => card.createdAt === time && card.denyKey !== denyKey)
  )
    return undefined;
  return latest;
}

/** The card that owns the global shortcuts, including its refusal key if any. */
export function useNewestDecision(
  id: string,
  active: boolean,
  {
    approval,
    denyKey,
    createdAt,
  }: { approval: boolean; denyKey?: string; createdAt?: string },
) {
  const covered = useContext(DecisionsCovered);
  useLayoutEffect(() => {
    if (!active || covered) return;
    const card = {
      id,
      approval,
      denyKey,
      createdAt: createdAt ? Date.parse(createdAt) : undefined,
    };
    waiting = [...waiting, card];
    emit();
    return () => {
      waiting = waiting.filter((each) => each !== card);
      emit();
    };
  }, [id, active, covered, approval, denyKey, createdAt]);
  return useSyncExternalStore(subscribe, newest, newest);
}
