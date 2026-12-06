// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { createHmac } from "node:crypto";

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

/**
 * Escouade (#357) : la lecture d'avant #357, `decryptSecret` et `parseEnvelope` de `main`
 * (33936f8c), recopiés de même. Ce qu'elle ouvre, une image d'avant #357 l'ouvre aussi.
 *
 * Escouade (#363) : depuis que la version 2 s'écrit, elle sert à l'inverse. Ce qu'écrit le serveur,
 * elle le refuse : une image d'avant #357 ne le lit pas, et revenir plus loin que v0.2.11 demande de
 * restaurer une sauvegarde.
 */
export async function legacyOpen(
  encodedKey: string,
  value: string,
): Promise<string> {
  let envelope: { version?: unknown; iv?: unknown; ciphertext?: unknown };
  try {
    envelope = JSON.parse(value);
    if (
      envelope.version !== 1 ||
      typeof envelope.iv !== "string" ||
      typeof envelope.ciphertext !== "string"
    ) {
      throw new Error("invalid envelope");
    }
  } catch {
    throw new Error("Credential envelope is invalid");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(encodedKey, "base64"),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: Buffer.from(envelope.iv as string, "base64") },
    key,
    Buffer.from(envelope.ciphertext as string, "base64"),
  );
  return new TextDecoder().decode(plaintext);
}

/**
 * Escouade (#363) : une valeur scellée en `version: 1`, comme jusqu'à v0.2.11. C'est `seal` de
 * `auth/signed-value.ts` avant #357 (334541ae), recopié de même : la clé dérivée de l'étiquette,
 * puis l'ancienne enveloppe, en base64url. Une telle valeur peut être en route dans une adresse
 * (état d'une liaison GitHub ou d'une connexion OAuth) au moment du déploiement.
 */
export async function legacySeal(
  value: string,
  encryptionKey: string,
  label: string,
): Promise<string> {
  const sealingKey = createHmac("sha256", encryptionKey)
    .update(`seal:${label}`)
    .digest("base64");
  const envelope = await legacyEnvelope(sealingKey, value);
  return Buffer.from(envelope, "utf8").toString("base64url");
}
