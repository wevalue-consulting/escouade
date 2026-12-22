// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { Input } from "@/components/ui/input";
import { tryClient } from "@/lib/client";
import { t } from "@/lib/i18n";
import { RegionPolie, useAnnonce } from "./annonce-polie";
import { outboxSession, subscribeSession } from "./composer/offline-outbox";
import {
  type CitationDuBrouillon,
  chercheur,
  citationsDuBrouillon,
  mots,
  repere,
} from "./transcription";

export type SourceDocs = { type: "docs"; id: string; hasTimestamps: boolean };

const indexDocs = z.object({
  sources: z.array(
    z.object({ toolCallId: z.string(), hasTimestamps: z.boolean() }),
  ),
});
const passage = z.object({
  number: z.number().int().positive(),
  speaker: z.string().nullable(),
  time: z.string().nullable(),
  text: z.string().min(1),
});
const transcription = z.object({
  title: z.string(),
  passages: z
    .array(passage)
    .min(1)
    .refine((lignes) =>
      lignes.every((ligne, i) => !i || ligne.number > lignes[i - 1].number),
    ),
});
type Lecture = z.infer<typeof transcription>;

// Ne jamais interpréter les arguments du modèle ou les liens du résultat.
// La liste des appels terminés change une fois par tour, pas à chaque mot.
export function useLecturesDocs(fil: string | undefined, appels: string[]) {
  // Le fil peut être monté sans fournisseur de requêtes. La fenêtre de
  // relecture vérifie aussi la session confirmée avant de montrer le texte.
  const [ouverte] = useState(outboxSession);
  const active =
    useSyncExternalStore(subscribeSession, outboxSession, outboxSession) ===
    ouverte;
  const chemin =
    active && fil && fil !== "." && fil !== ".." && appels.length
      ? `/api/threads/${encodeURIComponent(fil)}/docs-transcripts`
      : undefined;
  const cle = chemin && JSON.stringify([chemin, appels]);
  const [liste, afficher] = useState<{
    cle: string;
    ids: Map<string, boolean>;
  }>();
  useEffect(() => {
    if (!cle || !chemin) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function lire(url: string, requete: string) {
      const rep = await tryClient(url, {
        signal,
        headers: { "Cache-Control": "no-cache" },
      });
      if (rep.status !== 200) return;
      const { sources } = indexDocs.parse(await rep.json());
      const ids = new Map(sources.map((s) => [s.toolCallId, s.hasTimestamps]));
      if (!signal.aborted && ids.size === sources.length)
        afficher({ cle: requete, ids });
    }
    // Une lecture ordinaire de Docs ne suffit pas à proposer une transcription.
    void lire(chemin, cle).catch(() => {
      if (!signal.aborted) afficher(undefined);
    });
    return () => controller.abort();
  }, [cle, chemin]);
  // #1338. Les mêmes objets tant que la liste et les appels ne changent pas :
  // une `Map` neuve à chaque jeton redessinerait chaque réponse du fil.
  const rendu = useRef<{
    cle: string | undefined;
    liste: typeof liste;
    lectures: ReadonlyMap<string, SourceDocs>;
  }>({ cle: undefined, liste: undefined, lectures: new Map() });
  if (rendu.current.cle !== cle || rendu.current.liste !== liste) {
    const lectures = new Map<string, SourceDocs>();
    if (chemin && liste && cle === liste.cle) {
      for (const id of appels) {
        if (!id || id === "." || id === ".." || !liste.ids.has(id)) continue;
        const url = `${chemin}/${encodeURIComponent(id)}`;
        lectures.set(id, {
          type: "docs",
          id: url,
          hasTimestamps: liste.ids.get(id) === true,
        });
      }
    }
    rendu.current = { cle, liste, lectures };
  }
  return rendu.current.lectures;
}

export function reperesDocs(texte: string, hasTimestamps: boolean) {
  // Visio ne fournit pas de repères. Une heure citée peut être celle de la réunion.
  const reperes: CitationDuBrouillon[] = hasTimestamps
    ? citationsDuBrouillon(texte)
    : [];
  const vus = new Set<string>();
  for (const match of texte.matchAll(
    /https?:\/\/\S+|\[[1-9]\d{0,8}\](?!\()/gu,
  )) {
    if (!match[0].startsWith("[") || vus.has(match[0])) continue;
    vus.add(match[0]);
    reperes.push({ debut: match[0], position: match.index });
  }
  return reperes.sort((a, b) => a.position - b.position);
}

function InterventionDocs({ ligne }: { ligne: Lecture["passages"][number] }) {
  return (
    <span className="block space-y-1 [overflow-wrap:anywhere]">
      <span className="block text-sm font-medium">
        [{ligne.number}]{" "}
        {ligne.time && <span className="tabular-nums">{ligne.time} · </span>}
        <bdi>
          {ligne.speaker || t("Intervenant non indiqué", "Speaker not listed")}
        </bdi>
      </span>
      <span dir="auto" className="block whitespace-pre-wrap">
        {ligne.text}
      </span>
    </span>
  );
}

/** #1569. Le temps sans frappe après lequel le nombre de passages est annoncé. */
const PAUSE_ANNONCE_MS = 500;

function PassagesDocs({
  lecture,
  initial,
  champ,
  annoncer,
}: {
  lecture: Lecture;
  initial: string;
  champ: Ref<HTMLInputElement>;
  annoncer: (texte: string) => void;
}) {
  const id = useId();
  const [saisie, modifier] = useState(initial);
  const recherche = mots(saisie);
  const numero = /^\[([1-9]\d*)\]$/.exec(recherche)?.[1];
  const temps = repere(recherche);
  // #1836. La citation du brouillon, tant que la personne ne l'a pas changée, se compare telle quelle.
  const contient = chercheur(recherche, saisie.trim() !== initial.trim());
  const lignes = lecture.passages;
  const avecTemps = lignes.some((p) => p.time);
  const indices = lignes.flatMap((p, index) => {
    const correspond = numero
      ? p.number === Number(numero)
      : temps
        ? p.time &&
          repere(p.time)?.secondes === temps.secondes &&
          !Number(temps.millisecondes || 0)
        : contient(p.text);
    return correspond ? [index] : [];
  });
  const choix = indices.length === 1 ? indices[0] : undefined;
  // #1569. La recherche suit la frappe : le résultat ne s'annonce qu'après une pause, et seulement
  // pour une recherche saisie. Le texte visible, lui, change à chaque frappe, sans région vivante.
  const annonce = !recherche
    ? undefined
    : !indices.length
      ? t(
          "Aucun passage ne correspond dans la partie lue.",
          "No passage matches in the part that was read.",
        )
      : choix !== undefined
        ? t("Un passage retrouvé.", "One matching passage.")
        : t(
            `${indices.length} passages correspondent.`,
            `${indices.length} passages match.`,
          );
  useEffect(() => {
    if (!annonce) return;
    const pause = window.setTimeout(() => annoncer(annonce), PAUSE_ANNONCE_MS);
    return () => window.clearTimeout(pause);
  }, [annonce, annoncer]);
  return (
    <>
      <p dir="auto" className="font-medium [overflow-wrap:anywhere]">
        {lecture.title}
      </p>
      {!avecTemps && (
        <p className="text-sm text-muted-foreground">
          {t(
            "Cette transcription ne donne pas d'heure pour les passages.",
            "This transcript has no passage timestamps.",
          )}
        </p>
      )}
      <label htmlFor={id} className="space-y-1 text-sm">
        {t(
          "Passage, repère ou mots prononcés",
          "Passage, timestamp or spoken words",
        )}
        <Input
          id={id}
          ref={champ}
          value={saisie}
          onChange={(event) => modifier(event.target.value)}
          placeholder={
            avecTemps
              ? t(
                  "Ex. [5], 01:27 ou une citation",
                  "E.g. [5], 01:27 or a quote",
                )
              : t("Ex. [5] ou une citation", "E.g. [5] or a quote")
          }
        />
      </label>
      {!indices.length ? (
        <p>
          {t(
            "Aucun passage correspondant dans la partie lue. Recherchez quelques mots du brouillon.",
            "No matching passage in the part that was read. Try a few words from the draft.",
          )}
        </p>
      ) : choix === undefined ? (
        <>
          <p>
            {t(
              `${indices.length} passages. Choisissez un passage pour voir son contexte.`,
              `${indices.length} passages. Choose one to see its context.`,
            )}
          </p>
          {indices.slice(0, 8).map((i) => (
            <button
              type="button"
              className="rounded-md border p-2 text-start hover:bg-muted"
              key={lignes[i].number}
              onClick={() => modifier(`[${lignes[i].number}]`)}
            >
              <InterventionDocs ligne={lignes[i]} />
            </button>
          ))}
          {indices.length > 8 && (
            <p>
              {t(
                "Les huit premiers passages sont affichés. Précisez votre recherche.",
                "Showing the first eight passages. Narrow your search.",
              )}
            </p>
          )}
        </>
      ) : (
        <div className="space-y-2">
          {lignes.slice(Math.max(0, choix - 1), choix + 2).map(
            (p) =>
              Math.abs(p.number - lignes[choix].number) <= 1 && (
                <div
                  key={p.number}
                  className={
                    p === lignes[choix]
                      ? "rounded-md border border-primary p-3"
                      : "rounded-md bg-muted p-3"
                  }
                >
                  <InterventionDocs ligne={p} />
                </div>
              ),
          )}
        </div>
      )}
    </>
  );
}

// Une ouverture, une lecture avec les droits actuels. Ni cache partagé, ni
// nouvelle requête à chaque frappe, citation ou changement de passage.
export function LecteurDocs({
  source,
  initial,
  champ,
}: {
  source: SourceDocs;
  initial: string;
  champ: Ref<HTMLInputElement>;
}) {
  const [lecture, afficher] = useState<Lecture | "modifie" | "indisponible">();
  // #1569. Montée avec le lecteur, avant toute lecture et toute recherche.
  const [annonce, annoncer] = useAnnonce();
  const chemin = source.id;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function lire() {
      const reponse = await tryClient(chemin, {
        signal,
        headers: { "Cache-Control": "no-cache" },
      });
      const resultat =
        reponse.status === 409
          ? "modifie"
          : reponse.status === 200
            ? transcription.parse(await reponse.json())
            : "indisponible";
      if (!signal.aborted) afficher(resultat);
    }
    void lire().catch(() => {
      if (!signal.aborted) afficher("indisponible");
    });
    return () => controller.abort();
  }, [chemin]);
  return (
    <>
      <RegionPolie annonce={annonce} />
      {contenu()}
    </>
  );
  function contenu() {
    // L'attente reste visible, sans être annoncée.
    if (!lecture)
      return (
        <p>
          {t(
            "Ouverture de la transcription dans Docs…",
            "Opening the transcript in Docs…",
          )}
        </p>
      );
    if (lecture === "modifie")
      return (
        <p role="alert">
          {t(
            "La transcription a changé. Demandez au collègue de la relire avant de valider.",
            "The transcript changed. Ask your colleague to read it again before approving.",
          )}
        </p>
      );
    if (lecture === "indisponible")
      return (
        <p role="alert">
          {t(
            "Transcription indisponible. Vérifiez votre accès à Docs.",
            "Transcript unavailable. Check your Docs access.",
          )}
        </p>
      );
    return (
      <PassagesDocs
        key={initial}
        lecture={lecture}
        initial={initial}
        champ={champ}
        annoncer={annoncer}
      />
    );
  }
}
