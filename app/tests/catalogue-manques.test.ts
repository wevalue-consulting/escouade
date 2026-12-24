// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #2015 : avant d'installer une fiche, l'administrateur lit ce que le collègue IA ne pourra pas faire,
 * quelle application manque et qui peut y remédier. Jamais un nom d'outil.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  aSesMots,
  manquesDuMembre,
} from "@/components/admin/catalogue/plan-words";
import type { MembreDuPlan } from "@/lib/catalogue/queries";
import { locale, setLocale } from "@/lib/i18n";

const langue = locale();
beforeEach(() => setLocale("fr"));
afterEach(() => setLocale(langue));

const membre = (champs: Partial<MembreDuPlan>): MembreDuPlan => ({
  key: "veille",
  name: "Veille",
  title: "Veille réglementaire",
  roleDescription: "Repère les textes publiés.",
  avatarSeed: "tete-03",
  applications: [],
  peutSolliciter: [],
  competences: [],
  regles: [],
  proches: [],
  ...champs,
});

const application = (
  type: string,
  title: string,
  branchee: boolean,
  manquants: string[],
) => ({ type, title, branchee, accordes: [], manquants });

test("une application absente : ce qu'il ne pourra pas faire, et qui peut y remédier", () => {
  expect(
    manquesDuMembre(
      membre({
        applications: [
          application("searxng", "SearXNG", false, ["searxng/web_search"]),
        ],
      }),
    ),
  ).toEqual([
    "Veille ne pourra pas chercher sur le web : l'application SearXNG n'est pas branchée. Un administrateur peut l'ajouter dans Administration → Applications. Si elle n'y est pas proposée, l'exploitant doit d'abord la configurer.",
  ]);
});

test("une application branchée sans l'outil : chaque capacité une seule fois", () => {
  expect(
    manquesDuMembre(
      membre({
        applications: [
          application("grist", "Grist", true, [
            "grist/list_documents",
            "grist/read_records",
            "grist/add_records",
          ]),
        ],
      }),
    ),
  ).toEqual([
    "Veille ne pourra pas lire les tableaux Grist et ajouter des lignes dans Grist : l'application Grist est branchée, mais n'annonce pas ce qu'il faut. Un administrateur peut actualiser ses outils dans Administration → Applications.",
  ]);
});

test("un outil sans mots ne montre pas son nom technique", () => {
  const [ligne] = manquesDuMembre(
    membre({
      applications: [
        application("messagerie", "Messagerie", false, [
          "messagerie/create_draft",
        ]),
      ],
    }),
  );
  expect(ligne).toStartWith(
    "Veille ne pourra pas utiliser Messagerie comme prévu : ",
  );
  expect(ligne).not.toContain("create_draft");
});

test("un rôle proche : il y en aura deux", () => {
  expect(
    manquesDuMembre(membre({ proches: [{ id: "v", name: "Veille" }] })),
  ).toEqual([
    "Ce déploiement a déjà un collègue IA au rôle proche : Veille. L'installation en ajoute un second, sans changer le premier.",
  ]);
});

test("chaque outil que demande une fiche livrée a ses mots", () => {
  const dossier = join(import.meta.dir, "..", "..", "catalogue");
  const refs = readdirSync(dossier)
    .filter((nom) => nom.endsWith(".yaml"))
    .flatMap((nom) =>
      outilsDe(Bun.YAML.parse(readFileSync(join(dossier, nom), "utf8"))),
    );
  expect(refs).toContain("searxng/web_search");
  expect(refs).toContain("grist/update_records");
  expect(refs.filter((ref) => !aSesMots(ref))).toEqual([]);
});

/** Les outils de chaque entrée `applications` d'une fiche, où qu'elle soit, en `application/outil`. */
function outilsDe(noeud: unknown): string[] {
  if (Array.isArray(noeud)) return noeud.flatMap(outilsDe);
  if (typeof noeud !== "object" || noeud === null) return [];
  return Object.entries(noeud).flatMap(([cle, valeur]) =>
    cle === "applications" && Array.isArray(valeur)
      ? valeur.flatMap((app: { type?: string; tools?: string[] }) =>
          (app.tools ?? []).map((outil) =>
            outil.includes("/") ? outil : `${app.type}/${outil}`,
          ),
        )
      : outilsDe(valeur),
  );
}
