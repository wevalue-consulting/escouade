// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#357) : une enveloppe telle que les installations en service en gardent, écrite avant
 * que chaque valeur soit liée à sa place.
 *
 * C'est l'ancien `encryptSecret` de `credentials.ts`, recopié tel qu'il était sur `main` avant
 * #357 (334541ae) : AES-256-GCM, sans données associées, `version: 1`. Recopié plutôt qu'importé,
 * pour que les tests de lecture des anciennes valeurs ne dépendent pas du code qu'ils vérifient :
 * si `credentials.ts` cessait de savoir lire ce format, ils échoueraient.
 */
export async function legacyEnvelope(
  encodedKey: string,
  plaintext: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(encodedKey, "base64"),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return JSON.stringify({
    version: 1,
    iv: Buffer.from(iv).toString("base64"),
    ciphertext: Buffer.from(ciphertext).toString("base64"),
  });
}
