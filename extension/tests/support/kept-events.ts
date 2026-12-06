// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { CapturedEvent } from "@openbot/shared/recorder-masking";
import { openOutbox } from "../../src/offscreen/outbox";

// Escouade (#139) : ce qu'un enregistrement garde dans le navigateur. Un enregistrement n'a pas de
// destination (`src/shared/destination.ts`) : ses événements restent dans la base du Recorder
// (`src/offscreen/keeper.ts`), et c'est là que les tests de bout en bout les lisent.

/** Every event a trajectory keeps in the Recorder database `databaseName`, in seq order, as it was stored. */
export async function keptEvents(
  databaseName: string,
  trajectoryId: string,
): Promise<CapturedEvent[]> {
  const outbox = await openOutbox(databaseName);
  const stored = await outbox.oldest(
    trajectoryId,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );
  return stored.map((entry) => entry.event);
}

/** The names of the events a trajectory keeps, in seq order. */
export async function keptNames(
  databaseName: string,
  trajectoryId: string,
): Promise<string[]> {
  return (await keptEvents(databaseName, trajectoryId)).map(
    (event) => event.name,
  );
}
