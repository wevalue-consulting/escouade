// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Segment } from "prompt-area/helpers";

// #1098. La personne a envoyé son premier message. Pendant la création, le champ
// peut contenir le début du suivant. Seul l'éditeur de la même conversation
// peut le reprendre, jamais le mécanisme d'envoi du premier message.
declare module "@tanstack/react-router" {
  interface HistoryState {
    createdFrom?: string;
  }
}
let next: { path: string; value: Segment[]; release: () => void } | undefined;

export function carryFollowUp(
  path: string,
  value: Segment[],
  release: () => void,
) {
  forgetFollowUp();
  next = { path, value, release };
}

export function followUpFor(path: string | undefined) {
  return path && path === next?.path ? next.value : undefined;
}

export function forgetFollowUp() {
  next?.release();
  next = undefined;
}
