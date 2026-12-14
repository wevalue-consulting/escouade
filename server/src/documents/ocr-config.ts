// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le réglage de l'OCR des PDF scannés (#108), coupé par défaut.
 *
 * Quatre variables, réglées comme la dictée par le serveur (`dictation/config.ts`) :
 *
 *   OCR_PROVIDER=mistral
 *   OCR_BASE_URL=https://api.eu.mistral.ai/v1
 *   OCR_MODEL=mistral-ocr-4-1
 *   OCR_API_KEY=<une clé dédiée>
 *
 * AUCUNE POSÉE : AUCUN OCR, et un PDF scanné est refusé comme avant (#40). Une partie seulement, ou
 * une valeur invalide : le serveur refuse de démarrer, en nommant la variable. Un réglage à moitié
 * écrit ne doit ni envoyer des documents là où personne ne l'a décidé, ni laisser croire qu'un OCR
 * tourne.
 *
 * LA CLÉ EST DÉDIÉE, ET OBLIGATOIRE. Jamais celle des modèles (`OPENAI_API_KEY`) par défaut : un OCR
 * envoie le document entier, ce qui se décide à part, et se révoque à part.
 *
 * L'ADRESSE EST EN HTTPS. Le document entier y part : en clair, il serait lisible sur le chemin. Le
 * HTTP n'est admis que vers la boucle locale (un service d'essai sur la même machine).
 */
import { elide } from "@openbot/shared/elision";
import { DEFAULT_PRODUCT_NAME } from "@openbot/shared/product-name";

export type OcrConfig = {
  provider: "mistral";
  /** Sans barre finale ; l'adaptateur ajoute `/ocr`. */
  baseUrl: string;
  model: string;
  apiKey: string;
};

const VARIABLES = [
  "OCR_PROVIDER",
  "OCR_BASE_URL",
  "OCR_MODEL",
  "OCR_API_KEY",
] as const;

function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

export function ocrConfig(
  environment: Record<string, string | undefined>,
): OcrConfig | undefined {
  const [provider, baseUrl, model, apiKey] = VARIABLES.map(
    (name) => environment[name]?.trim() ?? "",
  );
  if (!provider && !baseUrl && !model && !apiKey) return undefined;
  const missing = VARIABLES.filter((name) => !environment[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `L'OCR des PDF scannés demande les quatre variables OCR_* : il manque ${missing.join(", ")}. Posez-les toutes, ou retirez-les toutes pour couper l'OCR.`,
    );
  }
  if (provider !== "mistral") {
    throw new Error(
      `OCR_PROVIDER n'admet que « mistral » : c'est le seul service d'OCR ${elide("que", DEFAULT_PRODUCT_NAME)} sait appeler.`,
    );
  }
  let url: URL;
  try {
    url = new URL(baseUrl as string);
  } catch {
    throw new Error("OCR_BASE_URL doit être une adresse HTTPS.");
  }
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && isLoopback(url.hostname))
    ) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "OCR_BASE_URL doit être une adresse HTTPS, sans identifiants, sans paramètres ni fragment (HTTP seulement vers la boucle locale).",
    );
  }
  return {
    provider,
    baseUrl: url.href.replace(/\/+$/, ""),
    model: model as string,
    apiKey: apiKey as string,
  };
}
