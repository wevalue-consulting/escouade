// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#198) : un seul serveur par base, tenu par un verrou d'instance dans Postgres.
 *
 * Le serveur ne sait tenir qu'un réplica : le verrou d'une conversation et le store des
 * conversations sont dans le processus (`runtime/local-thread-platform.ts`). Deux serveurs sur la
 * même base feraient tourner deux tours sur la même conversation, et un message écrit par l'un
 * n'apparaîtrait chez l'autre qu'à son redémarrage. Deux `docker run` ou un `--scale` ne se voient
 * pas : seule la base les voit. Le serveur prend donc au démarrage un verrou consultatif de session,
 * sur une connexion à lui qu'il garde ouverte tant qu'il tourne, et refuse de démarrer si un autre
 * le tient. #13 (plusieurs réplicas) remplacera ce verrou.
 *
 * `src/index.ts` le prend pour sa session. La confirmation du mode Grist (#1137) et la
 * clôture d’une ancienne attente (#1167) le prennent pour une transaction seulement, serveur arrêté.
 * Les autres scripts (`scripts/migrate.ts`, `fire-routines.ts`,
 * `cull-staged-attachments.ts`) et le planificateur (`worker/`) tournent à côté du serveur et ne le
 * prennent pas.
 *
 * Refusé, le serveur sort avec `CODE_SORTIE_SERVEUR_DEJA_LANCE` ; dans l'image, ce code arrête le
 * conteneur (voir plus bas).
 *
 * Si la connexion du verrou tombe (Postgres redémarre, la connexion est coupée), le verrou tombe
 * avec elle, côté base. Le serveur ne cherche pas à le reprendre sans s'arrêter : il sort en erreur
 * (`surPerte`, code 1). Dans l'image, s6 le relance environ une seconde plus tard, dans le même
 * conteneur : il reprend le verrou, ou sort refusé si un autre serveur l'a pris entre-temps, ce qui
 * arrête le conteneur. Reprendre le verrou sans s'arrêter laisserait une fenêtre où un second
 * serveur démarré au retour de Postgres tournerait à côté du premier.
 */
import { DEFAULT_PRODUCT_NAME } from "@openbot/shared/product-name";
import postgres from "postgres";

/**
 * La clé du verrou, en deux entiers.
 *
 * La forme à deux clés (`pg_try_advisory_lock(int4, int4)`) range le verrou dans un autre espace
 * que la forme à une clé (`bigint`, `objsubid = 1` dans `pg_locks`) : celle de tous les autres
 * verrous consultatifs du serveur, nombres fixes (`audit-retention.ts`, `admin/controls.ts`) ou
 * empreintes de texte (`hashtext`, `hashtextextended`). Aucun d'eux ne peut donc tomber sur celui-ci.
 */
export const VERROU_INSTANCE = { cle1: 4_192_198, cle2: 1 } as const;

/**
 * Le code de sortie du serveur refusé, également utilisé si le contrôle Grist bloque le démarrage.
 *
 * Dans l'image, le serveur est le service s6 `api` : s6 relance tout service qui sort. Sur ce code,
 * le script `finish` du service (`docker/s6/s6-rc.d/api/finish`) arrête le conteneur au lieu de
 * relancer le serveur, avec ce même code : un second serveur refusé s'arrête, il ne boucle pas.
 * 78, `EX_CONFIG` de `sysexits.h` : le déploiement est à corriger, pas le serveur à relancer.
 */
export const CODE_SORTIE_SERVEUR_DEJA_LANCE = 78;

/** Le refus d'un second serveur, tel que l'exploitant le lit. */
export const MESSAGE_SERVEUR_DEJA_LANCE = `Un autre serveur ${DEFAULT_PRODUCT_NAME} tourne déjà sur cette base. ${DEFAULT_PRODUCT_NAME} ne prend en charge qu'un seul serveur par base (#13) : arrêtez l'autre, puis relancez celui-ci.`;

/**
 * Le délai de détection d'une connexion morte, côté Postgres, posé sur la connexion du verrou :
 * 30 s sans trafic, puis trois sondes à 10 s d'intervalle. Un serveur dont la machine ou le réseau
 * tombe sans fermer sa connexion perd ainsi son verrou au bout d'une minute environ. Un processus
 * arrêté, même brutalement (`kill -9`), ferme sa connexion tout de suite : le verrou tombe aussitôt.
 */
export const KEEPALIVE = { idle: 30, interval: 10, count: 3 } as const;

export type VerrouInstance = {
  /** L'identifiant de la session Postgres qui tient le verrou. */
  pid: number;
  /** Rend le verrou en fermant sa connexion. Ne déclenche pas `surPerte`. */
  relacher: () => Promise<void>;
};

export type OptionsVerrou = {
  /**
   * Appelée une fois, quand le verrou n'est plus tenu : connexion fermée, vérification en erreur ou
   * sans réponse, ou session qui n'a plus le verrou.
   */
  surPerte: (raison: string) => void;
  /** Toutes les combien le serveur vérifie qu'il tient encore le verrou. 10 s par défaut. */
  intervalleMs?: number;
  /** Au-delà, une vérification sans réponse vaut perte. 15 s par défaut. */
  delaiReponseMs?: number;
};

/**
 * Prend le verrou d'instance, ou rend `null` si un autre serveur le tient.
 *
 * Lève si la base est injoignable : le serveur ne démarre pas plus qu'avant sans base.
 */
export async function prendreVerrouInstance(
  databaseUrl: string,
  options: OptionsVerrou,
): Promise<VerrouInstance | null> {
  const intervalleMs = options.intervalleMs ?? 10_000;
  const delaiReponseMs = options.delaiReponseMs ?? 15_000;
  let tenu = false;
  let fini = false;
  let minuterie: ReturnType<typeof setInterval> | undefined;

  const perdre = (raison: string) => {
    if (!tenu || fini) return;
    fini = true;
    if (minuterie) clearInterval(minuterie);
    void connexion.end({ timeout: 1 }).catch(() => undefined);
    options.surPerte(raison);
  };

  /*
   * Une connexion à part, jamais partagée : un verrou de session appartient à sa connexion, et un
   * pool le prendrait sur l'une pour le perdre au recyclage. `max_lifetime: null` et
   * `idle_timeout: 0` : postgres.js recycle sinon une connexion au bout de 30 à 60 minutes, verrou
   * compris.
   */
  const connexion = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 0,
    max_lifetime: null,
    onnotice: () => undefined,
    connection: {
      application_name: "escouade-verrou-instance",
      tcp_keepalives_idle: KEEPALIVE.idle,
      tcp_keepalives_interval: KEEPALIVE.interval,
      tcp_keepalives_count: KEEPALIVE.count,
    },
    onclose: () => perdre("la connexion du verrou s'est fermée"),
  });

  let pris: { held: boolean; pid: number } | undefined;
  try {
    [pris] = await connexion<{ held: boolean; pid: number }[]>`
      select
        pg_try_advisory_lock(${VERROU_INSTANCE.cle1}::int4, ${VERROU_INSTANCE.cle2}::int4) as held,
        pg_backend_pid() as pid
    `;
  } catch (error) {
    await connexion.end({ timeout: 1 }).catch(() => undefined);
    throw new Error(
      `Le verrou d'instance n'a pas pu être pris : la base ne répond pas (${String(error)}).`,
      { cause: error },
    );
  }
  if (!pris?.held) {
    await connexion.end({ timeout: 1 }).catch(() => undefined);
    return null;
  }
  tenu = true;
  const pid = pris.pid;

  /*
   * La vérification lit le verrou dans `pg_locks` pour la session courante : postgres.js rouvre en
   * silence une connexion tombée à la requête suivante, et cette nouvelle session ne tient rien.
   */
  const verifier = async () => {
    let attente: ReturnType<typeof setTimeout> | undefined;
    try {
      const reponse = connexion<{ held: boolean }[]>`
        select exists (
          select 1 from pg_locks
          where locktype = 'advisory'
            and classid::bigint = ${VERROU_INSTANCE.cle1}
            and objid::bigint = ${VERROU_INSTANCE.cle2}
            and objsubid = 2
            and pid = ${pid}
            and pid = pg_backend_pid()
            and granted
        ) as held
      `;
      const sansReponse = new Promise<"sans-reponse">((resolve) => {
        attente = setTimeout(() => resolve("sans-reponse"), delaiReponseMs);
      });
      const lu = await Promise.race([reponse, sansReponse]);
      if (lu === "sans-reponse") {
        perdre("la base ne répond plus sur la connexion du verrou");
        return;
      }
      if (!lu[0]?.held) perdre("la session ne tient plus le verrou");
    } catch (error) {
      perdre(`la vérification du verrou a échoué : ${String(error)}`);
    } finally {
      if (attente) clearTimeout(attente);
    }
  };
  minuterie = setInterval(() => void verifier(), intervalleMs);
  minuterie.unref?.();

  return {
    pid,
    relacher: async () => {
      if (fini) return;
      fini = true;
      if (minuterie) clearInterval(minuterie);
      await connexion.end({ timeout: 5 }).catch(() => undefined);
    },
  };
}
