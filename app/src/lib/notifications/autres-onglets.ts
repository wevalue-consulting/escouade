// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { inSight } from "./show";

/**
 * Escouade (#2150) : ce que les onglets d'un même navigateur se disent, pour qu'une personne ne soit
 * prévenue qu'une fois, et jamais de ce qu'elle a sous les yeux.
 *
 * Un onglet au fond demande lui aussi ce qui attend, à son rythme : jusqu'à une minute après un autre,
 * parce que le navigateur espace ses minuteries. L'étiquette d'un avis (`tag`) remplace un avis encore
 * affiché, mais un avis déjà fermé reviendrait.
 *
 * Par le stockage du navigateur : il n'y a rien à garder, et sans lui chaque onglet décide seul, comme
 * avant. Rien de ce qui attend n'y est écrit, seulement l'étiquette, un nombre et une heure.
 */
const EN_VUE = "escouade-onglet-en-vue";
const AVIS = "escouade-avis:";
/** Un onglet en vue le redit toutes les 10 s : au-delà, il a été fermé sans le dire. */
const EN_VUE_VAUT_MS = 25_000;
const REDIRE_MS = 10_000;
/** Plus que l'écart entre deux onglets au fond, dont les minuteries vont au plus lent à la minute. */
const AVIS_VAUT_MS = 150_000;

const cetOnglet = Math.random().toString(36).slice(2);

function lire(cle: string): { onglet: string; a: number; n: number } | null {
  try {
    const lu: unknown = JSON.parse(localStorage.getItem(cle) ?? "null");
    if (!lu || typeof lu !== "object") return null;
    const { onglet, a, n } = lu as Record<string, unknown>;
    return typeof onglet === "string" &&
      typeof a === "number" &&
      typeof n === "number"
      ? { onglet, a, n }
      : null;
  } catch {
    return null;
  }
}

function ecrire(cle: string, n: number) {
  try {
    localStorage.setItem(
      cle,
      JSON.stringify({ onglet: cetOnglet, a: Date.now(), n }),
    );
  } catch {
    // Stockage refusé ou plein : cet onglet décide seul.
  }
}

function effacer(cle: string) {
  try {
    localStorage.removeItem(cle);
  } catch {
    // Même chose.
  }
}

const recent = (a: number, duree: number) => {
  const age = Date.now() - a;
  return age >= 0 && age < duree;
};

/** Dit aux autres onglets, tant que la page vit, si la personne a celui-ci sous les yeux. */
export function direSiEnVue(): () => void {
  const dire = () => {
    if (inSight()) ecrire(EN_VUE, 0);
    else if (lire(EN_VUE)?.onglet === cetOnglet) effacer(EN_VUE);
  };
  dire();
  const minuterie = setInterval(dire, REDIRE_MS);
  window.addEventListener("focus", dire);
  window.addEventListener("blur", dire);
  document.addEventListener("visibilitychange", dire);
  return () => {
    clearInterval(minuterie);
    window.removeEventListener("focus", dire);
    window.removeEventListener("blur", dire);
    document.removeEventListener("visibilitychange", dire);
    if (lire(EN_VUE)?.onglet === cetOnglet) effacer(EN_VUE);
  };
}

/** La personne a-t-elle Escouade sous les yeux, dans cet onglet ou dans un autre ? */
export function enVueQuelquePart(): boolean {
  if (inSight()) return true;
  const vu = lire(EN_VUE);
  return vu !== null && vu.onglet !== cetOnglet && recent(vu.a, EN_VUE_VAUT_MS);
}

/**
 * Prend l'avis pour cet onglet, ou rend `false` si un autre vient de le montrer. `nombre` est ce qui
 * attend : une demande de plus est un avis de plus.
 */
export function prendreLAvis(tag: string, nombre: number): boolean {
  const pris = lire(AVIS + tag);
  if (
    pris &&
    pris.onglet !== cetOnglet &&
    pris.n >= nombre &&
    recent(pris.a, AVIS_VAUT_MS)
  )
    return false;
  ecrire(AVIS + tag, nombre);
  return true;
}

/** Ce qui attendait est réglé : la demande suivante sera un avis neuf, pour tous les onglets. */
export function oublierLAvis(tag: string) {
  effacer(AVIS + tag);
}
