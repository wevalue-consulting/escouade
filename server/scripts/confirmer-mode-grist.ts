// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  CONTROLE_IMPOSSIBLE,
  controlerModeGrist,
} from "../src/approvals/bascule-grist";
import { createDatabase } from "../src/db/client";

async function confirmer() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || (mode !== "instance" && mode !== "services"))
    return "Indiquez le mode d’origine, instance ou services (docs/grist.md).";
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^postgres(ql)?:$/.test(new URL(url).protocol))
    return CONTROLE_IMPOSSIBLE;
  const client = createDatabase(url, { max: 1 }).$client;
  try {
    return await controlerModeGrist(client, mode, "confirmation");
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (import.meta.main) {
  const refus = await confirmer().catch(() => CONTROLE_IMPOSSIBLE);
  if (refus) {
    console.error(refus);
    process.exitCode = 2;
  } else console.log("Mode d’origine Grist enregistré. Aucune reprise lancée.");
}
