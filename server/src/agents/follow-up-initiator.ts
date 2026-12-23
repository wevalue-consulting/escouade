// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AuditInitiator } from "@openbot/toolkit/initiator";

/**
 * L'initiateur du tour d'un rappel (`wake-up.ts`), dans un module à lui pour que la veille d'une aide
 * (`computer/help-queue.ts`) le reconnaisse sans dépendre des rappels.
 */
export const FOLLOW_UP_INITIATOR_PREFIX = "follow-up:";

export const followUpInitiator = (key: string): AuditInitiator => ({
  kind: "routine",
  id: `${FOLLOW_UP_INITIATOR_PREFIX}${key}`,
});
