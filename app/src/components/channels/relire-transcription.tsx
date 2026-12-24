// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { estExportTranscripts } from "@openbot/shared/export-transcripts";
import { IconFile } from "@tabler/icons-react";
import {
  createContext,
  Fragment,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useSessionView } from "@/lib/auth/session-watch";
import { t } from "@/lib/i18n";
import {
  blocsDuBrouillon,
  type Plage,
  placeDansLeCadre,
  signesCaches,
  texteVisible,
} from "./brouillon-lisible";
import {
  type CitationDuBrouillon,
  citationsDuBrouillon,
  lireTranscription,
  type Passage,
  passagesDuFichier,
  rechercherPassages,
  repere,
  type Source,
  typeExport,
  verifierTranscription,
} from "./transcription";

import {
  LecteurDocs,
  reperesDocs,
  type SourceDocs,
} from "./transcription-docs";

type Recherche = {
  citation: string;
  debut: string;
  page: number;
  tape: boolean;
};
const parPage = 8;

type SourceAComparer = Source | { id: string; type?: never; taille?: never };
type SourceALire =
  | Source
  | ((signal: AbortSignal) => Promise<Source | undefined>);

async function relire(
  piece: SourceALire,
  recherche: Recherche,
  signal: AbortSignal,
  numero?: number,
) {
  const source = typeof piece === "function" ? await piece(signal) : piece;
  if (!source || signal.aborted) return { erreur: "indisponible" } as const;
  const contenu = await lireTranscription(source, signal);
  if (contenu.erreur) return contenu;
  // #1504. Un texte servi n'est relu que s'il est un export de Transcripts.
  if (typeExport(source.type) && !estExportTranscripts(contenu.texte))
    return { erreur: "indisponible" } as const;
  const { passages, incomplet, limiteModele } = passagesDuFichier(
    contenu.texte,
    source.type,
  );
  const { trouves, decale } = rechercherPassages(
    passages,
    recherche.citation,
    recherche.debut,
    recherche.tape,
  );
  // Les numéros commencent à 1 et suivent le fichier, même à repère égal.
  const contexte =
    numero !== undefined
      ? {
          avant: passages.slice(Math.max(0, numero - 3), numero - 1),
          apres: passages.slice(numero, numero + 2),
        }
      : undefined;
  return {
    contexte,
    plusieurs: passages.length > 1,
    incomplet,
    limiteModele,
    decale,
    nombre: trouves.length,
    page: trouves.slice(
      recherche.page * parPage,
      (recherche.page + 1) * parPage,
    ),
  };
}

function TexteOriginal({ texte }: { texte: string }) {
  const [ouvert, changer] = useState(false);
  return (
    <details onToggle={(event) => changer(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 text-xs text-link underline underline-offset-4">
        {t("Texte original", "Original text")}
      </summary>
      {ouvert && (
        <p
          className="whitespace-pre-wrap rounded-md bg-muted p-2 text-sm [overflow-wrap:anywhere]"
          dir="auto"
        >
          {texte}
        </p>
      )}
    </details>
  );
}

function Paroles({ passage }: { passage: Passage }) {
  const { paroles, original } = passage;
  // Éviter de créer des milliers de contrôles ou de nœuds pour un seul
  // passage. Le texte original reste consultable en entier.
  if (paroles.length > 64)
    return (
      <>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
          {paroles
            .map(({ voix, texte }) =>
              [
                voix ??
                  t(
                    "Aucune étiquette de voix repérée",
                    "No speaker label detected",
                  ),
                texte,
              ].join("\n"),
            )
            .join("\n\n")}
        </p>
        {original && <TexteOriginal texte={original} />}
      </>
    );
  if (!paroles.length)
    return (
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
        {original}
      </p>
    );
  return (
    <>
      {paroles.map((parole, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: liste immuable au sein d'un passage
        <div key={i} className="space-y-0.5 [overflow-wrap:anywhere]">
          {parole.voix ? (
            <p className="text-sm font-medium" dir="auto">
              {parole.voix}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t(
                "Aucune étiquette de voix repérée",
                "No speaker label detected",
              )}
            </p>
          )}
          <p className="whitespace-pre-wrap" dir="auto">
            {parole.texte}
          </p>
        </div>
      ))}
      {original && <TexteOriginal texte={original} />}
    </>
  );
}

/**
 * #1514. Ce qui distingue les boutons d'un passage pour un lecteur d'écran : son
 * numéro, puis son repère s'il en a un. Deux passages au même repère gardent des
 * noms distincts, et un passage sans repère ne finit pas sur « à ».
 */
function nomDuPassage({ numero, debut }: Passage, a: "à" | "at") {
  return debut ? `${numero} ${a} ${debut}` : String(numero);
}

function Intervention({ passage }: { passage: Passage }) {
  return (
    <>
      <p className="text-xs font-medium tabular-nums [overflow-wrap:anywhere]">
        {passage.fin === undefined
          ? // #1504. Un export de Transcripts numérote ses interventions et ne donne que leur début.
            `[${passage.numero}]${passage.debut ? ` ${passage.debut}` : ""}`
          : `${passage.debut} – ${passage.fin}`}
      </p>
      <Paroles passage={passage} />
    </>
  );
}

function Voisins({ titre, passages }: { titre: string; passages: Passage[] }) {
  if (!passages.length) return null;
  return (
    <div className="space-y-2 rounded-md bg-muted p-3">
      <p className="text-sm font-medium">{titre}</p>
      {passages.map((passage) => (
        <div key={passage.numero} className="space-y-1">
          <Intervention passage={passage} />
        </div>
      ))}
    </div>
  );
}

function Resultats({
  source,
  recherche,
  changerPage,
  region,
}: {
  source: SourceALire;
  recherche: Recherche;
  changerPage: (page: number) => void;
  /** #1569. La région polie de la recherche, montée avant ce résultat. */
  region: HTMLElement | null;
}) {
  const [lecture, afficher] = useState<Awaited<
    ReturnType<typeof relire>
  > | null>(null);
  const [ouvert, ouvrir] = useState<number>();
  const tentative = useRef(0);
  const [copie, signaler] = useState<{
    numero: number;
    succes: boolean;
  } | null>(null);
  async function copier({ numero, debut, paroles }: Passage) {
    const demande = ++tentative.current;
    signaler(null);
    // Un retour simple peut déjà faire partie des mots d'une même voix.
    const texte = paroles
      .map(({ voix, texte }) => (voix ? `${voix} : ${texte}` : texte))
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(
        debut ? `[${debut}] ${texte}` : texte,
      );
      if (demande === tentative.current) signaler({ numero, succes: true });
    } catch {
      if (demande === tentative.current) signaler({ numero, succes: false });
    }
  }

  // À chaque ouverture, revérifier l'accès sans démonter le bouton actif.
  const lire = !lecture || ouvert !== undefined;
  useEffect(() => {
    if (!lire) return;
    const controle = new AbortController();
    const { signal } = controle;
    const delai = window.setTimeout(() => {
      controle.abort();
      afficher({ erreur: "indisponible" });
    }, 15_000);
    void relire(source, recherche, signal, ouvert)
      .then((reponse) => {
        if (!signal.aborted) afficher(reponse);
      })
      .catch(() => {
        if (!signal.aborted) afficher({ erreur: "indisponible" });
      })
      .finally(() => window.clearTimeout(delai));
    return () => {
      controle.abort();
      window.clearTimeout(delai);
    };
  }, [source, recherche, lire, ouvert]);

  // #1569. L'attente reste visible, sans être annoncée (Modern Web Guidance : pas de région
  // vivante pour un état d'attente). Le résultat, lui, s'écrit dans la région polie déjà montée.
  if (!lecture) return <p>{t("Lecture en cours…", "Reading…")}</p>;
  if (!region) return null;
  if ("erreur" in lecture)
    return createPortal(
      <p>
        {lecture.erreur === "partielle"
          ? t(
              "Copie incomplète. Relancez la recherche ou vérifiez le fichier d'origine.",
              "Incomplete copy. Try the search again or check the original file.",
            )
          : t(
              "Lecture impossible. Vérifiez votre connexion et votre accès à la pièce, puis relancez la recherche.",
              "Cannot read the file. Check your connection and access, then try the search again.",
            )}
      </p>,
      region,
    );
  const { nombre, page, incomplet, limiteModele, decale, contexte } = lecture;
  const filtre = Boolean(recherche.citation || recherche.debut);
  const pages = Math.ceil(nombre / parPage);
  return (
    <>
      {createPortal(
        <>
          {incomplet && (
            <p className="font-medium">
              {t(
                "La transcription semble incomplète. Vérifiez le fichier d'origine.",
                "The transcript appears incomplete. Check the original file.",
              )}
            </p>
          )}
          {limiteModele && (
            <p>
              {t(
                "La copie jointe dépasse 120 000 caractères. Le collègue a pu ne lire que le début.",
                "The attached copy exceeds 120,000 characters. The agent may only have read the beginning.",
              )}
            </p>
          )}
          <p className="font-medium">
            {nombre === 0
              ? recherche.citation
                ? t(
                    "Citation introuvable dans les passages lus.",
                    "Quote not found in the passages read.",
                  )
                : t(
                    "Aucun passage à ce repère.",
                    "No passage at this timestamp.",
                  )
              : nombre === 1
                ? t("Un passage retrouvé", "One matching passage")
                : filtre
                  ? t(
                      `${nombre} passages possibles. Comparez leurs repères et leur contenu.`,
                      `${nombre} possible passages. Compare the times and text.`,
                    )
                  : t(`${nombre} passages`, `${nombre} passages`)}
          </p>
          {decale && (
            <p>
              {t(
                "Le début indiqué ne correspond pas à la citation.",
                "The start time does not match the quote.",
              )}
            </p>
          )}
          {pages > 1 && (
            // Au changement de page, le focus revient sur Rechercher : la page atteinte se dit ici.
            <p className="sr-only">
              {t(
                `Page ${recherche.page + 1} sur ${pages}.`,
                `Page ${recherche.page + 1} of ${pages}.`,
              )}
            </p>
          )}
        </>,
        region,
      )}
      {page.length > 0 && (
        <ol className="divide-y rounded-lg border px-3">
          {page.map((p) => (
            <li key={p.numero} className="space-y-1 py-3">
              <Intervention passage={p} />
              {p.paroles.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2 text-xs">
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="px-0"
                    aria-label={t(
                      `Copier le passage ${nomDuPassage(p, "à")}`,
                      `Copy passage ${nomDuPassage(p, "at")}`,
                    )}
                    onClick={() => copier(p)}
                  >
                    {t("Copier le passage", "Copy passage")}
                  </Button>
                  <span role="status">
                    {copie?.numero === p.numero &&
                      (copie.succes
                        ? t("Copié", "Copied")
                        : t("Échec de la copie", "Copy failed"))}
                  </span>
                  {filtre && lecture.plusieurs && (
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="px-0"
                      aria-expanded={ouvert === p.numero}
                      aria-label={
                        ouvert === p.numero
                          ? t(
                              `Masquer le contexte du passage ${nomDuPassage(p, "à")}`,
                              `Hide context of passage ${nomDuPassage(p, "at")}`,
                            )
                          : t(
                              `Voir le contexte du passage ${nomDuPassage(p, "à")}`,
                              `Show context of passage ${nomDuPassage(p, "at")}`,
                            )
                      }
                      onClick={() => {
                        afficher({ ...lecture, contexte: undefined });
                        ouvrir(ouvert === p.numero ? undefined : p.numero);
                      }}
                    >
                      {ouvert === p.numero
                        ? t("Masquer le contexte", "Hide context")
                        : t("Voir le contexte", "Show context")}
                    </Button>
                  )}
                </div>
              )}
              {ouvert === p.numero &&
                (contexte ? (
                  <>
                    <Voisins
                      titre={t("Avant ce passage", "Before this passage")}
                      passages={contexte.avant}
                    />
                    <Voisins
                      titre={t("Après ce passage", "After this passage")}
                      passages={contexte.apres}
                    />
                  </>
                ) : (
                  <p role="status">{t("Lecture en cours…", "Reading…")}</p>
                ))}
            </li>
          ))}
        </ol>
      )}
      {nombre > parPage && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!recherche.page}
            onClick={() => changerPage(recherche.page - 1)}
          >
            {t("Précédent", "Previous")}
          </Button>
          <span>
            {recherche.page + 1} / {pages}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={(recherche.page + 1) * parPage >= nombre}
            onClick={() => changerPage(recherche.page + 1)}
          >
            {t("Suivant", "Next")}
          </Button>
        </div>
      )}
    </>
  );
}

// Un montage par ouverture. Ni le fichier ni la recherche ne passent
// par le cache des requêtes, le fil ou le modèle.
export function RechercheTranscription({
  source,
  debutInitial = "",
  citationInitiale = "",
  champ,
}: {
  source: SourceAComparer;
  champ?: Ref<HTMLInputElement>;
  debutInitial?: string;
  citationInitiale?: string;
}) {
  const id = useId();
  // Hors page, la tuile n'a pas vérifié ce document. Garder ses en-têtes
  // pour cette ouverture uniquement. Chaque recherche relit le texte.
  const pieceId = source.id;
  const verifiee = useRef<Source | undefined>(undefined);
  const obtenir = useCallback(
    async (signal: AbortSignal) => {
      if (verifiee.current?.id === pieceId) return verifiee.current;
      const piece = await verifierTranscription(pieceId, signal);
      if (!signal.aborted) verifiee.current = piece;
      return piece;
    },
    [pieceId],
  );
  const bouton = useRef<HTMLButtonElement>(null);
  const [region, poserRegion] = useState<HTMLDivElement | null>(null);
  const [citation, saisir] = useState(citationInitiale);
  const [debut, placer] = useState(debutInitial);
  const [recherche, chercher] = useState<Recherche>({
    citation,
    debut,
    page: 0,
    tape: false,
  });
  const [lecture, relancer] = useState(0);
  const [visible, montrer] = useState(() => !document.hidden);
  function actualiser() {
    relancer((n) => n + 1);
  }
  useEffect(() => {
    const masquer = () => montrer(false);
    const reprendre = () => {
      montrer(!document.hidden);
      relancer((n) => n + 1);
    };
    document.addEventListener("visibilitychange", reprendre);
    window.addEventListener("pagehide", masquer);
    window.addEventListener("pageshow", reprendre);
    window.addEventListener("focus", reprendre);
    window.addEventListener("online", reprendre);
    return () => {
      document.removeEventListener("visibilitychange", reprendre);
      window.removeEventListener("pagehide", masquer);
      window.removeEventListener("pageshow", reprendre);
      window.removeEventListener("focus", reprendre);
      window.removeEventListener("online", reprendre);
    };
  }, []);

  const incorrect = !!debut.trim() && !repere(debut);
  // #1504. Le repère d'un export de Transcripts est un temps écoulé.
  const exportMd = Boolean(source.type && typeExport(source.type));
  return (
    <>
      <form
        className="space-y-3"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (incorrect) return;
          chercher({
            citation: citation.trim(),
            debut: debut.trim(),
            page: 0,
            // #1836. Relancer la citation du brouillon sans la changer la vérifie encore.
            tape: citation.trim() !== citationInitiale.trim(),
          });
          actualiser();
        }}
      >
        <label className="block space-y-1" htmlFor={id}>
          {t("Citation ou extrait", "Quote or excerpt")}
          <Input
            ref={champ}
            id={id}
            spellCheck={false}
            value={citation}
            onChange={(e) => saisir(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 space-y-1" htmlFor={`${id}-temps`}>
            {t("Début du passage", "Passage start")}
            <Input
              id={`${id}-temps`}
              placeholder={t("Ex. 00:07", "E.g. 00:07")}
              spellCheck={false}
              aria-invalid={incorrect}
              aria-describedby={
                [
                  exportMd ? `${id}-ecoule` : "",
                  incorrect ? `${id}-format` : "",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              value={debut}
              onChange={(e) => placer(e.target.value)}
            />
          </label>
          <Button ref={bouton} type="submit">
            {t("Rechercher", "Search")}
          </Button>
        </div>
        {exportMd && (
          <p id={`${id}-ecoule`} className="text-sm text-muted-foreground">
            {t(
              "Chaque repère indique le temps écoulé depuis le début de l'enregistrement, pas l'heure de la réunion.",
              "Each timestamp is the time elapsed since the recording started, not the time of day.",
            )}
          </p>
        )}
        {incorrect && (
          <p id={`${id}-format`}>
            {t(
              "Saisissez un repère comme 00:07 ou 00:00:07,100.",
              "Enter a timestamp such as 00:07 or 00:00:07,100.",
            )}
          </p>
        )}
      </form>
      {/*
       * #1569. Une seule région polie pour toute la recherche, montée avec elle et jamais remontée :
       * `Resultats` y écrit le résultat de chaque lecture. Une région qui naît avec son texte n'est
       * souvent pas lue. Vide, elle ne garde pas l'écart de la colonne (`empty:-mb-4`), sans sortir
       * de l'arbre d'accessibilité comme le ferait `display: none`.
       */}
      <div
        ref={poserRegion}
        aria-atomic="true"
        aria-live="polite"
        className="space-y-1 empty:-mb-4"
        data-slot="resultat-recherche"
      />
      {visible &&
        recherche.citation === citation.trim() &&
        recherche.debut === debut.trim() && (
          <Resultats
            key={`${source.id}:${source.type}:${source.taille}:${lecture}`}
            source={source.type ? source : obtenir}
            recherche={recherche}
            region={region}
            changerPage={(page) => {
              bouton.current?.focus();
              chercher({ ...recherche, page });
              actualiser();
            }}
          />
        )}
    </>
  );
}

export type TranscriptionJointe = { source: Source; nom: string };
export type PieceAComparer = {
  source: SourceAComparer | SourceDocs;
  nom: string;
};
export const TranscriptionsDuFil = createContext<
  ReadonlyMap<string, readonly PieceAComparer[]> | undefined
>(undefined);

type Lignes = readonly { label: string; value: string }[];

function LignesDeLaCarte({ lignes }: { lignes: Lignes }) {
  return (
    <dl className="space-y-1">
      {lignes.map(({ label, value }) => (
        <div key={label} className="flex flex-wrap gap-x-2">
          <dt className="font-medium">{label}</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// #1306. Ne rendre ni les liens ni le HTML de la réponse : des nœuds de texte seulement.
// #1906. Ses signes Markdown sont retirés (`brouillon-lisible.ts`), ses tableaux se lisent en tableaux.
// Le repère signale un endroit du brouillon, pas une validation du propos.
function ReponseDuCollegue({
  texte,
  choix,
  rechercher,
}: {
  texte: string;
  choix?: CitationDuBrouillon;
  rechercher: (citation: string) => void;
}) {
  const titre = useId();
  const zone = useRef<HTMLElement>(null);
  const marque = useRef<HTMLElement>(null);
  const blocs = useMemo(() => blocsDuBrouillon(texte), [texte]);
  useLayoutEffect(() => {
    const cible = marque.current?.getBoundingClientRect();
    const cadre = zone.current;
    if (!cible || !cadre) return;
    // Garder le début et sa rubrique quand le repère est déjà visible.
    // Sinon, défiler par lignes entières dans la réponse uniquement.
    // Mesuré depuis le cadre : dans un tableau, `offsetTop` partirait de la cellule.
    const { haut, hauteur, gauche, largeur } = placeDansLeCadre(cible, cadre);
    // Un tableau plus large que le cadre : son repère est d'habitude dans la dernière colonne.
    if (gauche + largeur > cadre.clientWidth)
      cadre.scrollLeft = Math.min(gauche, gauche + largeur - cadre.clientWidth);
    if (haut + hauteur <= cadre.clientHeight) return;
    const ligne = Number.parseFloat(getComputedStyle(cadre).lineHeight);
    const milieu = haut - (cadre.clientHeight - hauteur) / 2;
    cadre.scrollTop = ligne > 0 ? Math.floor(milieu / ligne) * ligne : milieu;
  }, []);
  function citations(plage: Plage, caches: ReadonlySet<number>) {
    const contenu = [];
    let suite = plage.debut;
    const phrase = texte.slice(plage.debut, plage.fin);
    for (const { 0: mots, index } of phrase.matchAll(
      /«[^«»\r\n]+»|"[^"\r\n]+"/gu,
    )) {
      const debut = plage.debut + index;
      const fin = debut + mots.length;
      const vus = texteVisible(texte, { debut, fin }, caches);
      const citation = vus.slice(1, -1).trim();
      if (!citation || /https?:\/\//i.test(citation)) continue;
      contenu.push(
        texteVisible(texte, { debut: suite, fin: debut }, caches),
        <button
          key={debut}
          type="button"
          className="max-w-full cursor-pointer select-text whitespace-pre-wrap text-start text-link underline underline-offset-2 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          aria-label={t(
            `Rechercher « ${citation} » dans la transcription`,
            `Search for “${citation}” in the transcript`,
          )}
          onClick={(event) => {
            // Laisser sélectionner quelques mots pour une recherche libre.
            if (event.detail && window.getSelection()?.isCollapsed === false)
              return;
            rechercher(citation);
          }}
        >
          {vus}
        </button>,
      );
      suite = fin;
    }
    return (
      <span>
        {contenu}
        {texteVisible(texte, { debut: suite, fin: plage.fin }, caches)}
      </span>
    );
  }
  /** Le repère choisi, s'il est dans ce morceau. */
  const marqueDans = ({ debut, fin }: Plage) =>
    choix &&
    choix.position >= debut &&
    choix.position + choix.debut.length <= fin &&
    texte.startsWith(choix.debut, choix.position)
      ? { debut: choix.position, fin: choix.position + choix.debut.length }
      : undefined;
  function morceau(plage: Plage, brut?: boolean) {
    const caches = brut ? new Set<number>() : signesCaches(texte, plage);
    const repere = marqueDans(plage);
    if (!repere) return citations(plage, caches);
    return (
      <>
        {citations({ debut: plage.debut, fin: repere.debut }, caches)}
        <mark
          ref={marque}
          className="rounded-sm bg-primary text-primary-foreground"
        >
          {texteVisible(texte, repere, caches)}
        </mark>
        {citations({ debut: repere.fin, fin: plage.fin }, caches)}
      </>
    );
  }
  return (
    <div className="shrink-0 rounded-md bg-muted px-3 py-2">
      <p className="mb-1 font-medium text-xs" id={titre}>
        {t("Réponse du collègue", "Colleague's reply")}
      </p>
      <section
        ref={zone}
        aria-labelledby={titre}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: la réponse peut défiler au clavier.
        tabIndex={0}
        dir="auto"
        className="relative max-h-[max(5rem,15svh)] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ring"
      >
        {blocs.map((bloc, rang) => {
          // La fin de ligne d'origine sépare deux blocs, sauf autour d'un tableau, qui se sépare seul.
          const saut =
            rang < blocs.length - 1 &&
            bloc.genre === "ligne" &&
            blocs[rang + 1]?.genre === "ligne"
              ? "\n"
              : null;
          if (bloc.genre === "tableau") {
            const [entetes = [], ...lignes] = bloc.lignes;
            return (
              // `break-word`, pas `anywhere` : une colonne ne se serre jamais au milieu d'un mot. Un
              // tableau trop large défile dans le cadre.
              <table
                className="my-1 w-full border-collapse text-start [overflow-wrap:break-word]"
                key={bloc.debut}
              >
                <thead>
                  <tr>
                    {entetes.map((cellule) => (
                      <th
                        className="border-b py-1 pe-3 text-start align-top font-medium"
                        key={cellule.debut}
                        scope="col"
                      >
                        {morceau(cellule)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lignes.map((ligne, numero) => (
                    <tr key={ligne[0]?.debut ?? numero}>
                      {ligne.map((cellule) => (
                        <td className="py-1 pe-3 align-top" key={cellule.debut}>
                          {morceau(cellule)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          }
          const contenu = morceau(bloc, bloc.brut);
          return (
            <Fragment key={bloc.debut}>
              {bloc.tete}
              {bloc.titre ? (
                <strong className="font-medium">{contenu}</strong>
              ) : (
                contenu
              )}
              {saut}
            </Fragment>
          );
        })}
      </section>
    </div>
  );
}

export function RelireTranscription({
  source,
  nom,
  reponse,
  choixSource,
  diffusion,
}: PieceAComparer & {
  diffusion?:
    | { adresses: Lignes; envoi?: Lignes }
    | { document: Lignes }
    | { evenement: Lignes; titreEvenement: string };
  reponse?: string;
  choixSource?: boolean;
}) {
  const [ouverte, ouvrir] = useState(false);
  const [choix, placer] = useState<CitationDuBrouillon>();
  const [extrait, selectionner] = useState<{
    citation: string;
    tour: number;
  }>();
  const { debut, citation } = choix ?? {};
  const titre = useRef<HTMLHeadingElement>(null);
  const champ = useRef<HTMLInputElement>(null);
  if (!useSessionView()) return null;
  const reperes =
    reponse === undefined
      ? undefined
      : choixSource
        ? []
        : source.type === "docs"
          ? reperesDocs(reponse, source.hasTimestamps)
          : citationsDuBrouillon(reponse);
  const occurrences = new Map<string, number>();
  for (const { debut } of reperes ?? [])
    occurrences.set(debut, (occurrences.get(debut) ?? 0) + 1);
  const docs = diffusion && "document" in diffusion;
  const agenda = diffusion && "evenement" in diffusion;
  const envoi = diffusion && "envoi" in diffusion && diffusion.envoi;
  const avecReponse = !diffusion && reponse !== undefined;
  return (
    <Dialog
      open={ouverte}
      onOpenChange={(etat) => {
        ouvrir(etat);
        if (!etat) selectionner(undefined);
      }}
    >
      {diffusion ? (
        <DialogTrigger
          aria-label={t(`Comparer avec ${nom}`, `Compare with ${nom}`)}
          render={
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-auto max-w-full py-1.5 whitespace-normal"
            />
          }
        >
          <IconFile aria-hidden="true" />
          <span className="min-w-0 text-left [overflow-wrap:anywhere]">
            {nom}
          </span>
        </DialogTrigger>
      ) : reperes ? (
        <div className="flex flex-wrap items-center gap-1 py-1 text-sm text-muted-foreground">
          <span className="w-full sm:w-auto">
            {choixSource
              ? null
              : t("Relire dans la transcription", "Read in transcript")}
          </span>
          {reperes.map((repere) => {
            const { debut, citation } = repere;
            const extrait = occurrences.get(debut) === 1 ? undefined : citation;
            const libelle = debut.startsWith("[")
              ? t(`Relire ${debut} dans ${nom}`, `Read ${debut} in ${nom}`)
              : t(
                  `Relire à ${debut} dans ${nom}`,
                  `Read at ${debut} in ${nom}`,
                );
            return (
              <DialogTrigger
                key={`${debut}|${citation ?? ""}`}
                aria-label={extrait ? `${libelle} · ${extrait}` : libelle}
                onClick={() => placer(repere)}
                render={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="max-w-full tabular-nums"
                  />
                }
              >
                {debut}
                {extrait && (
                  <span className="max-w-40 truncate" title={extrait}>
                    {extrait}
                  </span>
                )}
              </DialogTrigger>
            );
          })}
          <DialogTrigger
            aria-label={t(`Rechercher dans ${nom}`, `Search in ${nom}`)}
            onClick={() => placer(undefined)}
            render={<Button type="button" size="sm" variant="outline" />}
          >
            {choixSource ? nom : t("Rechercher", "Search")}
          </DialogTrigger>
        </div>
      ) : (
        <DialogTrigger
          className="flex h-32 w-44 cursor-pointer flex-col justify-between rounded-xl border border-border bg-muted/40 p-3 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          render={
            <button
              aria-label={t(
                `Relire la transcription ${nom}`,
                `Read transcript ${nom}`,
              )}
              type="button"
            />
          }
        >
          <IconFile className="size-6 text-muted-foreground" />
          <span className="w-full truncate text-sm font-medium" title={nom}>
            {nom}
          </span>
          <span className="text-sm text-link underline underline-offset-4">
            {t("Relire", "Read transcript")}
          </span>
        </DialogTrigger>
      )}
      <DialogContent
        // À fort zoom, laisser défiler toute la fenêtre plutôt que
        // réduire à zéro la transcription sous la réponse.
        className={
          avecReponse
            ? "max-w-xl [@media(max-height:30rem)]:overflow-y-auto"
            : "max-w-xl"
        }
        initialFocus={
          debut || docs || agenda || source.type === "docs"
            ? titre
            : diffusion || reperes
              ? champ
              : undefined
        }
      >
        <DialogHeader>
          <DialogTitle
            ref={titre}
            tabIndex={-1}
            className="line-clamp-2 [overflow-wrap:anywhere]"
            title={nom}
          >
            {nom}
          </DialogTitle>
          {diffusion ? (
            <DialogDescription>
              {agenda
                ? t(
                    "Vérifiez la date, l'heure, le fuseau et les invités. Distinguez le rappel de la date de remise.",
                    "Check the date, time, time zone and guests. Distinguish the reminder from the deadline.",
                  )
                : docs
                  ? t(
                      "Faites défiler le document pour le comparer à la transcription. En cas d'erreur, refusez la création puis demandez une correction dans le fil.",
                      "Scroll through the document to compare it with the transcript. If anything is wrong, decline the request and ask for a correction in the chat.",
                    )
                  : envoi
                    ? t(
                        "Vérifiez les décisions et les destinataires. En cas d'erreur, refusez l'envoi puis demandez la correction dans le fil.",
                        "Check the decisions and recipients. If anything is wrong, decline the send request and ask for a correction in the chat.",
                      )
                    : t(
                        "Comparez les adresses du brouillon avec les consignes de diffusion.",
                        "Check the draft addresses against the distribution instructions.",
                      )}
            </DialogDescription>
          ) : reperes ? (
            <DialogDescription className="[@media(max-height:30rem)]:sr-only">
              {source.type === "docs"
                ? t(
                    "Comparez la réponse aux mots prononcés. Recherchez un passage ou quelques mots pour vérifier le contexte.",
                    "Compare the reply with what was said. Search for a passage or a few words to check the context.",
                  )
                : t(
                    "Comparez la réponse à la transcription. Sélectionnez une citation soulignée pour rechercher ses mots.",
                    "Compare the reply with the transcript. Select an underlined quote to search for its words.",
                  )}
            </DialogDescription>
          ) : (
            <DialogDescription>
              {t(
                "Recherchez des mots ou un repère de début. Vérifiez qui parle, le sens et les destinataires dans la source.",
                "Search for words or a start time. Check the speaker, meaning and recipients against the source.",
              )}
            </DialogDescription>
          )}
        </DialogHeader>
        {ouverte && avecReponse && (
          <ReponseDuCollegue
            texte={reponse}
            choix={choix}
            rechercher={(citation) =>
              selectionner((avant) => ({
                citation,
                tour: (avant?.tour ?? 0) + 1,
              }))
            }
          />
        )}
        {diffusion && (
          <section
            aria-label={
              agenda
                ? diffusion.titreEvenement
                : docs
                  ? t(
                      "Document à créer dans Docs",
                      "Document to create in Docs",
                    )
                  : envoi
                    ? t("Adresses de l'envoi", "Email addresses")
                    : t("Adresses du brouillon", "Draft addresses")
            }
            // biome-ignore lint/a11y/noNoninteractiveTabindex: les détails de la carte peuvent défiler au clavier.
            tabIndex={0}
            className="max-h-[18svh] shrink-0 overflow-y-auto rounded-md bg-muted px-3 py-2 text-xs focus-visible:outline-2 focus-visible:outline-ring"
          >
            <LignesDeLaCarte
              lignes={
                agenda
                  ? diffusion.evenement
                  : docs
                    ? diffusion.document
                    : diffusion.adresses
              }
            />
          </section>
        )}
        <DialogBody
          key={source.type === "docs" ? undefined : extrait?.tour}
          className={
            avecReponse ? "[@media(max-height:30rem)]:flex-none" : undefined
          }
        >
          {envoi && (
            <details className="shrink-0">
              <summary className="cursor-pointer py-1 text-link underline underline-offset-4">
                {t("Relire le courriel", "Review email")}
              </summary>
              <section
                aria-label={t("Courriel à envoyer", "Email to send")}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: le texte du message peut défiler au clavier.
                tabIndex={0}
                className="max-h-[16svh] overflow-y-auto rounded-md bg-muted px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <LignesDeLaCarte lignes={envoi} />
              </section>
            </details>
          )}
          {ouverte &&
            (source.type === "docs" ? (
              <LecteurDocs
                source={source}
                initial={extrait?.citation ?? debut ?? ""}
                champ={champ}
              />
            ) : (
              <RechercheTranscription
                source={source}
                debutInitial={extrait ? "" : debut}
                citationInitiale={extrait?.citation ?? citation}
                champ={champ}
              />
            ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
