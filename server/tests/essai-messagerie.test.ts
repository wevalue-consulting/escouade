// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import net from "node:net";
import {
  bilanEnTexte,
  ETAPES_ESSAI,
  jouerEssaiMessagerie,
} from "./support/essai-messagerie";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1493 : l'essai rejouable de la messagerie (fonction #1050), joué contre la messagerie de test du
 * dépôt (hoodiecrow et smtp-server, sur le bouclage). Le même scénario se joue sur une vraie boîte
 * d'essai par `scripts/essai-messagerie.ts`, dont ce fichier vérifie aussi les refus.
 *
 * Rien n'est simulé dans le connecteur : le vrai `callTool`, IMAP et SMTP réels sur le bouclage, un
 * coffre en mémoire. La messagerie de test range chaque envoi dans la boîte de réception
 * (`livraison`) : l'essai s'écrit à lui-même et relit la réception.
 */

const ACCES = {
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
};

type Boite = Awaited<ReturnType<typeof demarrerMessagerieDeTest>>;

async function avecBoite<T>(
  options: Parameters<typeof demarrerMessagerieDeTest>[0],
  travail: (boite: Boite) => Promise<T>,
): Promise<T> {
  const boite = await demarrerMessagerieDeTest(options);
  try {
    return await travail(boite);
  } finally {
    await boite.arreter();
  }
}

/** Les chemins des dossiers de la boîte, et les messages d'un dossier, lus sans le code vérifié. */
async function etatDe(boite: Boite) {
  const client = await boite.ouvrir();
  try {
    const chemins = (await client.list()).map((b) => b.path);
    const compte = async (dossier: string) =>
      (await client.mailboxOpen(dossier, { readOnly: true })).exists;
    return {
      chemins,
      inbox: await compte("INBOX"),
      envoyes: chemins.includes("Sent") ? await compte("Sent") : 0,
      brouillons: await compte("Drafts"),
    };
  } finally {
    await client.logout();
  }
}

describe("l'essai rejouable contre la messagerie de test", () => {
  test("toutes les étapes réussies, et la boîte rendue telle qu'elle était", async () => {
    await avecBoite({ envoyes: {}, livraison: true }, async (boite) => {
      const avant = await etatDe(boite);
      const bilan = await jouerEssaiMessagerie({
        environnement: boite.environnement(),
        acces: ACCES,
        envoyer: true,
        attenteReceptionMs: 5_000,
      });
      expect(bilan.etapes.map((e) => e.nom)).toEqual([...ETAPES_ESSAI]);
      for (const etape of bilan.etapes)
        expect({ nom: etape.nom, etat: etape.etat }).toEqual({
          nom: etape.nom,
          etat: "reussie",
        });
      expect(bilan.reussi).toBe(true);
      const detail = (nom: string) =>
        bilan.etapes.find((e) => e.nom === nom)?.detail ?? "";
      // smtp-server annonce PLAIN et LOGIN ; hoodiecrow, sans greffon AUTH, reçoit LOGIN.
      expect(detail("methodes")).toContain("SMTP : PLAIN, LOGIN");
      expect(detail("methodes")).toContain("connexion par LOGIN");
      expect(detail("dossiers")).toBe("\\Drafts déclaré ; \\Sent déclaré");
      expect(detail("recherche")).toBe(
        "par l'objet : 2 message(s) ; par date et participants : 1 message(s), le bon",
      );
      expect(detail("lecture")).toBe("le bon message lu ; \\Seen inchangé");
      expect(detail("envoi")).toContain("copie dans les envoyés : saved");
      expect(detail("envoi")).toContain("reçu dans la boîte de réception");
      expect(detail("port-ferme")).toBe("issue not_sent : rien n'est parti");
      expect(detail("nettoyage")).toBe(
        "retirés : dossier d'essai, brouillon, copie d'envoi, message reçu",
      );
      // Un seul envoi, à la boîte d'essai, et aucun vers le port fermé.
      expect(boite.recus).toHaveLength(1);
      expect(boite.recus[0]?.a).toEqual([IDENTIFIANT]);
      // Rien ne reste : ni dossier d'essai, ni brouillon, ni copie, ni message reçu.
      expect(await etatDe(boite)).toEqual(avant);
    });
  });

  test("une copie gardée par le serveur : retirée au nettoyage, les envoyés rendus tels qu'ils étaient", async () => {
    await avecBoite(
      { envoyes: { copieParLeServeur: true }, livraison: true },
      async (boite) => {
        const avant = await etatDe(boite);
        const bilan = await jouerEssaiMessagerie({
          environnement: boite.environnement(),
          acces: ACCES,
          envoyer: true,
          attenteReceptionMs: 5_000,
        });
        expect(bilan.reussi).toBe(true);
        const detail = (nom: string) =>
          bilan.etapes.find((e) => e.nom === nom)?.detail ?? "";
        expect(detail("envoi")).toContain("copie dans les envoyés : present");
        expect(detail("nettoyage")).toBe(
          "retirés : dossier d'essai, brouillon, copie d'envoi, message reçu",
        );
        expect(await etatDe(boite)).toEqual(avant);
      },
    );
  });

  test("la copie coupée (MESSAGERIE_COPIE_ENVOYES=non) : le bilan dit qu'elle n'est ni vérifiée ni retirée", async () => {
    await avecBoite({ envoyes: {}, livraison: true }, async (boite) => {
      const avant = await etatDe(boite);
      const bilan = await jouerEssaiMessagerie({
        environnement: {
          ...boite.environnement(),
          MESSAGERIE_COPIE_ENVOYES: "non",
        },
        acces: ACCES,
        envoyer: true,
        attenteReceptionMs: 5_000,
      });
      expect(bilan.etapes.find((e) => e.nom === "envoi")?.detail).toContain(
        "copie dans les envoyés : off (MESSAGERIE_COPIE_ENVOYES=non : la copie que garderait le serveur n'est ni vérifiée ni retirée)",
      );
      expect(bilan.etapes.find((e) => e.nom === "nettoyage")?.detail).toBe(
        "retirés : dossier d'essai, brouillon, message reçu",
      );
      expect(await etatDe(boite)).toEqual(avant);
    });
  });

  test("sans envoi demandé : l'étape est sautée et rien ne part vers le serveur SMTP", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const bilan = await jouerEssaiMessagerie({
        environnement: boite.environnement(),
        acces: ACCES,
      });
      expect(bilan.etapes.find((e) => e.nom === "envoi")).toEqual({
        nom: "envoi",
        etat: "sautee",
        detail: "non demandé",
      });
      expect(bilan.reussi).toBe(true);
      expect(boite.recus).toHaveLength(0);
      // La sonde SMTP ne s'authentifie pas : aucun identifiant n'a été présenté en SMTP.
      expect(boite.authentificationsSmtp()).toBe(0);
    });
  });

  test("un serveur qui marque lu à la lecture : le bilan le signale en échec", async () => {
    await avecBoite(
      { envoyes: {}, marqueLuALaLecture: true },
      async (boite) => {
        const bilan = await jouerEssaiMessagerie({
          environnement: boite.environnement(),
          acces: ACCES,
        });
        expect(bilan.etapes.find((e) => e.nom === "lecture")).toEqual({
          nom: "lecture",
          etat: "echouee",
          detail:
            "le bon message lu ; le serveur a marqué le message lu à la lecture (\\Seen posé)",
        });
        expect(bilan.reussi).toBe(false);
        expect(bilanEnTexte(bilan)).toContain(
          "[ÉCHOUÉE] Lecture sans marquer lu",
        );
        // Le dossier d'essai est retiré quand même.
        expect(
          (await etatDe(boite)).chemins.some((c) =>
            c.startsWith("EssaiEscouade-"),
          ),
        ).toBe(false);
      },
    );
  });

  test("une boîte sans dossier \\Sent déclaré : dit, pas deviné", async () => {
    await avecBoite({}, async (boite) => {
      const bilan = await jouerEssaiMessagerie({
        environnement: boite.environnement(),
        acces: ACCES,
      });
      expect(bilan.etapes.find((e) => e.nom === "dossiers")?.etat).toBe(
        "echouee",
      );
      expect(bilan.etapes.find((e) => e.nom === "dossiers")?.detail).toContain(
        "\\Sent non déclaré",
      );
    });
  });

  test("un mot de passe refusé : dit, rien n'est déposé", async () => {
    await avecBoite({ envoyes: {} }, async (boite) => {
      const bilan = await jouerEssaiMessagerie({
        environnement: boite.environnement(),
        acces: { ...ACCES, motDePasse: "autre-mot-de-passe-factice" },
      });
      expect(bilan.reussi).toBe(false);
      expect(bilan.etapes.find((e) => e.nom === "methodes")?.detail).toContain(
        "IMAP : connexion ou authentification refusée",
      );
      expect(bilan.etapes.find((e) => e.nom === "depot")?.etat).toBe("sautee");
      expect(bilanEnTexte(bilan)).not.toContain("autre-mot-de-passe-factice");
    });
  });
});

/** Lance le script comme l'exploitant, l'accès sur l'entrée standard. */
async function lancerScript(options: {
  env: Record<string, string>;
  entree?: string;
  terminal?: boolean;
}) {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const cle of Object.keys(env))
    if (cle.startsWith("MESSAGERIE_") || cle.startsWith("ESSAI_MESSAGERIE_"))
      delete env[cle];
  Object.assign(env, options.env);
  const processus = Bun.spawn(
    [
      process.execPath,
      ...(options.terminal
        ? ["--preload", "./tests/support/entree-terminal.ts"]
        : []),
      "scripts/essai-messagerie.ts",
    ],
    {
      cwd: `${import.meta.dir}/..`,
      env,
      stdin: new TextEncoder().encode(
        options.entree ?? `${IDENTIFIANT}\n${MOT_DE_PASSE}\n`,
      ),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [sortie, erreur, code] = await Promise.all([
    new Response(processus.stdout).text(),
    new Response(processus.stderr).text(),
    processus.exited,
  ]);
  return { sortie, erreur, code, tout: `${sortie}${erreur}` };
}

/** Un serveur TCP qui compte ses connexions : le script ne doit s'y connecter jamais. */
async function sonde() {
  let connexions = 0;
  const serveur = net.createServer((socket) => {
    connexions += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) =>
    serveur.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = serveur.address() as net.AddressInfo;
  return {
    env: {
      MESSAGERIE_IMAP_URL: `imap://127.0.0.1:${port}`,
      MESSAGERIE_SMTP_URL: `smtp://127.0.0.1:${port}`,
      MESSAGERIE_DOMAINES: DOMAINE,
      MCP_ALLOWED_HOSTS: "127.0.0.1",
    },
    connexions: () => connexions,
    fermer: () =>
      new Promise<void>((resolve) => serveur.close(() => resolve())),
  };
}

describe("le script de l'essai (scripts/essai-messagerie.ts)", () => {
  test("une entrée qui est un terminal : refusée avant toute lecture et toute connexion", async () => {
    const s = await sonde();
    try {
      const r = await lancerScript({
        env: { ...s.env, ESSAI_MESSAGERIE_ADRESSE: IDENTIFIANT },
        terminal: true,
      });
      expect(r.code).toBe(2);
      expect(r.erreur).toContain("L'entrée standard est un terminal");
      expect(r.erreur).toContain("read -rs MOT_DE_PASSE");
      expect(r.tout).not.toContain(MOT_DE_PASSE);
      expect(s.connexions()).toBe(0);
    } finally {
      await s.fermer();
    }
  });

  test("sans ses variables : il les nomme et ne se connecte à rien", async () => {
    const s = await sonde();
    try {
      const sansRien = await lancerScript({ env: {} });
      expect(sansRien.code).toBe(2);
      for (const nom of [
        "MESSAGERIE_IMAP_URL",
        "MESSAGERIE_SMTP_URL",
        "MESSAGERIE_DOMAINES",
        "ESSAI_MESSAGERIE_ADRESSE",
      ])
        expect(sansRien.erreur).toContain(nom);
      const sansAdresse = await lancerScript({ env: s.env });
      expect(sansAdresse.code).toBe(2);
      expect(sansAdresse.erreur).toContain("ESSAI_MESSAGERIE_ADRESSE");
      expect(sansAdresse.erreur).not.toContain("MESSAGERIE_IMAP_URL");
      expect(s.connexions()).toBe(0);
    } finally {
      await s.fermer();
    }
  });

  test("une adresse d'envoi autre que celle d'essai, ou hors des domaines : refusée, sans connexion", async () => {
    const s = await sonde();
    try {
      const autre = await lancerScript({
        env: {
          ...s.env,
          ESSAI_MESSAGERIE_ADRESSE: IDENTIFIANT,
          ESSAI_MESSAGERIE_ENVOI: `bob@${DOMAINE}`,
        },
      });
      expect(autre.code).toBe(2);
      expect(autre.erreur).toContain(
        "n'envoie qu'à la boîte d'essai elle-même",
      );
      expect(autre.tout).not.toContain(`bob@${DOMAINE}`);
      const dehors = await lancerScript({
        env: { ...s.env, ESSAI_MESSAGERIE_ADRESSE: "alice@ailleurs.example" },
      });
      expect(dehors.code).toBe(2);
      expect(dehors.erreur).toContain("MESSAGERIE_DOMAINES");
      expect(s.connexions()).toBe(0);
    } finally {
      await s.fermer();
    }
  });

  test("de bout en bout : un bilan réussi, sans accès, adresse, objet ni corps", async () => {
    await avecBoite({ envoyes: {}, livraison: true }, async (boite) => {
      const r = await lancerScript({
        env: {
          ...boite.environnement(),
          ESSAI_MESSAGERIE_ADRESSE: IDENTIFIANT,
          ESSAI_MESSAGERIE_ENVOI: IDENTIFIANT,
          ESSAI_MESSAGERIE_ATTENTE: "5",
        },
      });
      expect(r.erreur).toBe("");
      expect(r.code).toBe(0);
      expect(r.sortie).toContain("[réussie] Envoi à la boîte d'essai");
      expect(r.sortie).toContain("Essai réussi.");
      for (const interdit of [
        MOT_DE_PASSE,
        IDENTIFIANT,
        "partenaire.invalid",
        "Arbitrage du budget",
        "Premier message",
        "Brouillon fictif",
        "Envoi fictif",
        "compte rendu fictif",
        "docs.essai.invalid",
      ])
        expect(r.tout).not.toContain(interdit);
      expect(boite.recus).toHaveLength(1);
    });
  });
});
