// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { GRIST_ADD } from "@openbot/shared/grist-update";
import { cloreAttenteGrist } from "./clore-attente-grist";

if (import.meta.main) await cloreAttenteGrist(GRIST_ADD);
