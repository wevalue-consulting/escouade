// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #2061 : `BETTER_AUTH_URL` mal écrite. Le fournisseur d'identité renvoie la personne à cette adresse,
 * qui n'est pas celle d'Escouade : une page d'erreur du navigateur, et rien qui nomme le réglage. Le
 * serveur ne connaît pas son adresse publique au démarrage. Il voit en revanche sous laquelle arrive
 * une demande de connexion.
 *
 * - **Le journal seulement.** La demande suit son cours : le serveur peut se tromper (plus bas).
 * - **Le nom d'hôte seulement**, sans port ni protocole : l'essai local sert l'application et le
 *   serveur sur deux ports de la même machine.
 * - **Une seule adresse reconnue suffit** : l'application et le serveur peuvent avoir chacun la leur.
 *   Reste un mandataire qui réécrit `Host` sans dire l'adresse d'origine : la phrase dit quand
 *   l'ignorer.
 * - **Ces en-têtes viennent de l'appelant.** Seul un nom d'hôte relu par `URL` est écrit, une fois
 *   chacun, et {@link ADRESSES_DITES} au plus : une demande forgée n'injecte rien et ne remplit rien.
 */
const ADRESSES_DITES = 5;

function hote(adresse: string | null | undefined): string | undefined {
  const premiere = adresse?.split(",")[0]?.trim();
  // « null » : l'origine qu'un navigateur cache, pas une adresse.
  if (!premiere || premiere === "null") return undefined;
  try {
    const nom = new URL(
      /^https?:\/\//i.test(premiere) ? premiere : `http://${premiere}`,
    ).hostname;
    return nom && nom.length <= 253 ? nom : undefined;
  } catch {
    return undefined;
  }
}

export function surveillerAdressePublique(
  adresseConfiguree: string | undefined,
  dire: (phrase: string) => void = (phrase) =>
    console.warn(
      JSON.stringify({ type: "public-address-mismatch", message: phrase }),
    ),
): (request: Request) => void {
  const attendue = hote(adresseConfiguree);
  const dites = new Set<string>();
  return (request) => {
    if (!attendue || dites.size >= ADRESSES_DITES) return;
    if (!new URL(request.url).pathname.startsWith("/api/auth/sign-in/")) return;
    // `Origin` d'abord : c'est l'adresse que la personne a ouverte.
    const vues = [
      hote(request.headers.get("origin")),
      hote(request.headers.get("x-forwarded-host")),
      hote(request.headers.get("host")),
    ].filter((nom) => nom !== undefined);
    const [ouverte] = vues;
    if (!ouverte || vues.includes(attendue) || dites.has(ouverte)) return;
    dites.add(ouverte);
    dire(
      `BETTER_AUTH_URL nomme « ${attendue} », mais une connexion vient d'être demandée depuis « ${ouverte} ». Après s'être identifiée, la personne sera renvoyée vers « ${attendue} » : si Escouade n'y répond pas, elle ne pourra pas se connecter. Écrivez dans BETTER_AUTH_URL l'adresse publique du serveur, déclarez la même adresse de retour chez le fournisseur d'identité, puis redémarrez Escouade. Si « ${attendue} » mène bien à ce serveur, ne changez rien.`,
    );
  };
}
