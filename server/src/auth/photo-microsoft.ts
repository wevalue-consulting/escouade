// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { readBytesAtMost } from "@openbot/shared/file-download";
import { type MicrosoftOptions, microsoft } from "better-auth/social-providers";

/** La photo que Microsoft Graph rend, à la taille que Better Auth demandait. */
const PHOTO = "https://graph.microsoft.com/v1.0/me/photos/48x48/$value";
/** Ce qu'une connexion attend la photo, au plus, corps compris. */
export const DELAI_PHOTO_MS = 3_000;
/** Une photo de 48 pixels pèse quelques kilo-octets : au-delà, ce n'en est pas une. */
const TAILLE_PHOTO = 256 * 1024;

/**
 * Escouade (#2028) : LA PHOTO DE PROFIL NE DÉCIDE JAMAIS DE L'ENTRÉE.
 *
 * Better Auth demande la photo à Microsoft Graph à chaque connexion, avant de rendre l'identité. Une
 * réponse d'erreur y est ignorée, mais une adresse injoignable (une sortie réseau qui n'ouvre que
 * `login.microsoftonline.com`) lève une erreur que rien ne rattrape : la personne lisait une page 500.
 * Rien ne bornait l'attente non plus.
 *
 * L'identité est toujours lue par Better Auth, avec les mêmes réglages (`mapProfileToUser` compris) ;
 * seule la photo est demandée ici, avec un délai, et son échec laisse la personne entrer sans photo.
 */
export function photoMicrosoftFacultative<
  Fournisseurs extends { microsoft?: MicrosoftOptions },
>(fournisseurs: Fournisseurs): Fournisseurs {
  if (!fournisseurs.microsoft) return fournisseurs;
  const sansPhoto = microsoft({
    ...fournisseurs.microsoft,
    disableProfilePhoto: true,
  });
  const getUserInfo: MicrosoftOptions["getUserInfo"] = async (token) => {
    const identite = await sansPhoto.getUserInfo(token);
    if (!identite || !token.accessToken) return identite;
    const image = await photo(token.accessToken);
    return image
      ? { ...identite, user: { ...identite.user, image } }
      : identite;
  };
  return {
    ...fournisseurs,
    microsoft: { ...fournisseurs.microsoft, getUserInfo },
  };
}

async function photo(accessToken: string): Promise<string | undefined> {
  try {
    const response = await fetch(PHOTO, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(DELAI_PHOTO_MS),
    });
    if (!response.ok) {
      // Le plus souvent un 404 : la personne n'a pas de photo.
      await response.body?.cancel();
      return undefined;
    }
    const octets = await readBytesAtMost(response, TAILLE_PHOTO);
    return octets?.byteLength
      ? `data:image/jpeg;base64,${Buffer.from(octets).toString("base64")}`
      : undefined;
  } catch (error) {
    // Rien de la personne ni de son jeton : le nom de l'erreur et son code système.
    const { name, code } = error as { name?: unknown; code?: unknown };
    console.error(
      JSON.stringify({
        type: "microsoft-photo-unavailable",
        note: "Microsoft Graph did not answer, so this person signed in without a profile photo.",
        error: String(name),
        ...(typeof code === "string" ? { code } : {}),
      }),
    );
    return undefined;
  }
}
