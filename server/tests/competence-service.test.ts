// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#775) : la compétence d'une personne n'est donnée qu'aux tours de ses services, sur une
 * instance à services (`server/src/plugins/competence-service.ts`). La règle seule, puis le tri des
 * compétences d'un tour avec un annuaire simulé. L'essai à deux comptes, sur la vraie base, est le
 * bloc « #775 » de `cloisonnement-deux-services.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  competencesRetenuesAuTour,
  servicePartageCouvert,
  servicesCouverts,
} from "../src/plugins/competence-service";
import {
  type SourceGroupReader,
  withSourceThread,
} from "../src/plugins/group-source";

const FINANCES = "Finances";
const RH = "Ressources humaines";

describe("la règle : le tour est de chacun des services de l'autrice", () => {
  test("une autrice d'un service : le tour de ce service, seul ou avec un autre", () => {
    expect(servicesCouverts([RH], [RH])).toBe(true);
    expect(servicesCouverts([RH], [FINANCES, RH])).toBe(true);
    expect(servicesCouverts([RH], [FINANCES])).toBe(false);
    expect(servicesCouverts([RH], [])).toBe(false);
  });

  test("une autrice de deux services : le tour doit être des deux", () => {
    expect(servicesCouverts([RH, FINANCES], [FINANCES])).toBe(false);
    expect(servicesCouverts([RH, FINANCES], [RH])).toBe(false);
    expect(servicesCouverts([RH, FINANCES], [FINANCES, RH])).toBe(true);
  });

  test("une autrice d'aucun service ne donne sa compétence à personne d'autre", () => {
    expect(servicesCouverts([], [FINANCES, RH])).toBe(false);
    expect(servicesCouverts([], [])).toBe(false);
  });
});

/** Les services de chaque personne, comme `annuaire.servicesOf` les relit. */
const SERVICES: Record<string, string[]> = {
  a: [FINANCES],
  b: [RH],
  c: [RH],
  deux: [FINANCES, RH],
  aucun: [],
};

function annuaire(
  options: {
    declared?: string[];
    groupe?: SourceGroupReader;
    servicesOf?: (personne: string) => Promise<string[]>;
  } = {},
) {
  const lus: string[] = [];
  return {
    lus,
    annuaire: {
      declaredSourceServices: options.declared ?? [FINANCES, RH],
      sourceServicesOf: async (personne: string) => {
        lus.push(personne);
        return options.servicesOf
          ? options.servicesOf(personne)
          : (SERVICES[personne] ?? []);
      },
      ...(options.groupe ? { sourceGroupOfThread: options.groupe } : {}),
    },
  };
}

const deB = { slug: "entretiens", ownerUserId: "b" };
const deDeux = { slug: "budget-rh", ownerUserId: "deux" };
const deAucun = { slug: "notes", ownerUserId: "aucun" };
const commune = { slug: "accueil", ownerUserId: null };

describe("les compétences que le tour d'une personne ne reçoit pas", () => {
  test("A, des finances, ne reçoit pas la compétence de B ; C, des RH, la reçoit", async () => {
    const { annuaire: lu } = annuaire();
    expect([...(await competencesRetenuesAuTour(lu, "a", [deB]))]).toEqual([
      "entretiens",
    ]);
    expect([...(await competencesRetenuesAuTour(lu, "c", [deB]))]).toEqual([]);
  });

  test("l'autrice reçoit toujours la sienne, même sans service ; une compétence de l'instance va à tous", async () => {
    const { annuaire: lu } = annuaire();
    expect([
      ...(await competencesRetenuesAuTour(lu, "aucun", [deAucun, commune])),
    ]).toEqual([]);
    expect([...(await competencesRetenuesAuTour(lu, "a", [commune]))]).toEqual(
      [],
    );
    // Celle d'une autrice d'aucun service ne va qu'à elle.
    expect([
      ...(await competencesRetenuesAuTour(lu, "deux", [deAucun])),
    ]).toEqual(["notes"]);
  });

  test("la compétence d'une autrice de deux services ne va qu'aux personnes des deux", async () => {
    const { annuaire: lu } = annuaire();
    expect([...(await competencesRetenuesAuTour(lu, "a", [deDeux]))]).toEqual([
      "budget-rh",
    ]);
    expect([...(await competencesRetenuesAuTour(lu, "c", [deDeux]))]).toEqual([
      "budget-rh",
    ]);
    expect([...(await competencesRetenuesAuTour(lu, "deux", [deB]))]).toEqual(
      [],
    );
  });

  test("dans un groupe, le service du groupe compte, pas tous ceux de la personne", async () => {
    const groupe: SourceGroupReader = async (fil) =>
      fil === "groupe-finances"
        ? { service: FINANCES, readOnly: false }
        : fil === "groupe-rh"
          ? { service: RH, readOnly: false }
          : null;
    const { annuaire: lu } = annuaire({ groupe });
    // Une personne des deux services, dans le groupe des finances : pas la compétence de B.
    expect([
      ...(await withSourceThread("groupe-finances", () =>
        competencesRetenuesAuTour(lu, "deux", [deB]),
      )),
    ]).toEqual(["entretiens"]);
    // Dans celui des RH, si.
    expect([
      ...(await withSourceThread("groupe-rh", () =>
        competencesRetenuesAuTour(lu, "deux", [deB]),
      )),
    ]).toEqual([]);
    // Hors d'un groupe, ses deux services comptent.
    expect([...(await competencesRetenuesAuTour(lu, "deux", [deB]))]).toEqual(
      [],
    );
  });

  test("une lecture qui casse retient la compétence : le groupe en lecture seule, ou les services de l'autrice", async () => {
    const lectureSeule: SourceGroupReader = async () => ({
      service: null,
      readOnly: true,
    });
    const { annuaire: enLectureSeule } = annuaire({ groupe: lectureSeule });
    expect([
      ...(await withSourceThread("groupe", () =>
        competencesRetenuesAuTour(enLectureSeule, "c", [deB, commune]),
      )),
    ]).toEqual(["entretiens"]);

    const { annuaire: illisible } = annuaire({
      servicesOf: async (personne) => {
        if (personne === "b") throw new Error("base indisponible");
        return SERVICES[personne] ?? [];
      },
    });
    expect([
      ...(await competencesRetenuesAuTour(illisible, "c", [deB])),
    ]).toEqual(["entretiens"]);
  });

  test("les services de chaque autrice ne sont lus qu'une fois par tour", async () => {
    const { annuaire: lu, lus } = annuaire();
    await competencesRetenuesAuTour(lu, "a", [
      deB,
      { slug: "autre", ownerUserId: "b" },
    ]);
    expect(lus.sort()).toEqual(["a", "b"]);
  });

  test("sans services déclarés, rien n'est retenu ni lu", async () => {
    const { annuaire: sans, lus } = annuaire({ declared: [] });
    expect([
      ...(await competencesRetenuesAuTour(sans, "a", [deB, deDeux, deAucun])),
    ]).toEqual([]);
    expect(lus).toEqual([]);
  });
});

/** Escouade (#630) : des compétences partagées, sans propriétaire, à un service ou communes. */
const desFinances = {
  slug: "budget",
  ownerUserId: null,
  serviceName: FINANCES,
};
const desRH = { slug: "recrutement", ownerUserId: null, serviceName: RH };
const communeNulle = { slug: "accueil", ownerUserId: null, serviceName: null };

describe("#630 : une compétence partagée à un service", () => {
  test("la règle seule : rendue à qui est du service, à personne d'autre", () => {
    expect(servicePartageCouvert(FINANCES, [FINANCES])).toBe(true);
    expect(servicePartageCouvert(FINANCES, [RH, FINANCES])).toBe(true);
    expect(servicePartageCouvert(FINANCES, [RH])).toBe(false);
    expect(servicePartageCouvert(FINANCES, [])).toBe(false);
  });

  test("A, des finances, reçoit celle des finances ; B, des RH, ne la reçoit pas ; une commune va à tous", async () => {
    const { annuaire: lu } = annuaire();
    expect([
      ...(await competencesRetenuesAuTour(lu, "a", [
        desFinances,
        desRH,
        communeNulle,
      ])),
    ]).toEqual(["recrutement"]);
    expect([
      ...(await competencesRetenuesAuTour(lu, "b", [
        desFinances,
        desRH,
        communeNulle,
      ])),
    ]).toEqual(["budget"]);
    // Une personne des deux services reçoit les deux ; une personne d'aucun service, aucune.
    expect([
      ...(await competencesRetenuesAuTour(lu, "deux", [desFinances, desRH])),
    ]).toEqual([]);
    expect([
      ...(await competencesRetenuesAuTour(lu, "aucun", [
        desFinances,
        desRH,
        communeNulle,
      ])),
    ]).toEqual(["budget", "recrutement"]);
  });

  test("dans un groupe, le service du groupe compte, pas tous ceux de la personne", async () => {
    const groupe: SourceGroupReader = async (fil) =>
      fil === "groupe-rh" ? { service: RH, readOnly: false } : null;
    const { annuaire: lu } = annuaire({ groupe });
    expect([
      ...(await withSourceThread("groupe-rh", () =>
        competencesRetenuesAuTour(lu, "deux", [desFinances, desRH]),
      )),
    ]).toEqual(["budget"]);
  });

  test("un service retiré de la déclaration n'est plus celui d'aucun tour", async () => {
    const { annuaire: lu } = annuaire({ declared: [RH] });
    expect([
      ...(await competencesRetenuesAuTour(lu, "a", [desFinances])),
    ]).toEqual(["budget"]);
  });

  test("une lecture du tour qui casse retient la compétence", async () => {
    const { annuaire: illisible } = annuaire({
      servicesOf: async () => {
        throw new Error("base indisponible");
      },
    });
    expect([
      ...(await competencesRetenuesAuTour(illisible, "a", [
        desFinances,
        communeNulle,
      ])),
    ]).toEqual(["budget"]);
  });

  test("sans services déclarés, une compétence d'un service va à tous, sans lecture", async () => {
    const { annuaire: sans, lus } = annuaire({ declared: [] });
    expect([
      ...(await competencesRetenuesAuTour(sans, "b", [desFinances])),
    ]).toEqual([]);
    expect(lus).toEqual([]);
  });

  test("seule une compétence commune ne demande aucune lecture des services", async () => {
    const { annuaire: lu, lus } = annuaire();
    await competencesRetenuesAuTour(lu, "a", [communeNulle]);
    expect(lus).toEqual([]);
  });
});
