/**
 * Recording a stop OpenBot makes with Intelligence, so the run's summary reads `cancelled` rather
 * than `success`.
 *
 * A browser's Stop reaches Intelligence on the thread's channel and is recorded there. A stop OpenBot
 * makes itself (a person's cancel, a pause, a deadline) goes only to the runner, so Intelligence would
 * count the stopped run as finished. CopilotKit's client records such a stop as `ɵrecordRunStop`, and
 * its Intelligence runner calls the `recordStop` a run was started with when the runner is asked to
 * stop it: the agent is aborted at once, and only the terminal event waits for the record, for at
 * most the runner's own short deadline. A failed record never keeps the run going, and a stop
 * Intelligence relayed to the runner is already recorded, so the runner does not call it then.
 *
 * The runtime OpenBot installs has both halves. A client without `ɵrecordRunStop`, as in
 * `@copilotkit/runtime` 1.83.0, is handed nothing, and a stop works exactly as it did there.
 */

/** A run as Intelligence knows it: its thread, its id, and whose and which agent's it is. */
export type PlatformRun = {
  threadId: string;
  runId: string;
  userId: string;
  agentId: string;
};

/** What a runner calls to record a stop it was asked to make. Aborted at the runner's deadline. */
export type StopRecorder = (signal: AbortSignal) => Promise<void>;

type RecordsRunStop = {
  ɵrecordRunStop?: (
    params: PlatformRun & { signal?: AbortSignal },
  ) => Promise<void>;
};

/**
 * The `recordStop` for one run, or undefined when the client cannot record a stop.
 *
 * Feature-detected rather than typed, so this builds against the release without the method. Looked
 * up again at call time, so the method keeps the client as its receiver. `holdsLock` is read when the
 * stop happens: a turn that has lost its lock is no longer the thread's run, so it sends no stop on a
 * thread another run now holds.
 */
export function stopRecorder(
  client: object,
  run: PlatformRun,
  holdsLock: () => boolean,
): StopRecorder | undefined {
  const platform = client as RecordsRunStop;
  if (typeof platform.ɵrecordRunStop !== "function") return undefined;
  return async (signal) => {
    if (!holdsLock()) return;
    await platform.ɵrecordRunStop?.({ ...run, signal });
  };
}

/**
 * Escouade : où le runner local signale qu'on lui a demandé d'arrêter un run (`signalRunnerStop`).
 * Un symbole partagé du processus, pour que le runner du serveur et les observateurs du toolkit
 * parlent du même champ sans dépendre l'un de l'autre.
 */
const RUNNER_STOP = Symbol.for("escouade.run-stop.runner-stop");

type ObservedAgent = {
  detachActiveRun?: () => Promise<void>;
  [RUNNER_STOP]?: () => void;
};

/**
 * Tell `onStopped` when the runner stops this agent's run for a stop the caller did not make.
 *
 * An Intelligence runner detached the run's agent (`detachActiveRun`) only when it was asked to stop
 * the run: a person's Stop that Intelligence relayed to it, or the runtime's stop route. It did not
 * detach on a lost lock or a broken socket, which only abort the agent. So a detach the caller did not
 * ask for is somebody's Stop.
 *
 * Escouade : le runner local (`PostgresAgentRunner`, sur `InMemoryAgentRunner` du runtime) ne détache
 * pas l'agent quand on lui demande d'arrêter un run, il l'interrompt (`abortRun`). Il appelle donc
 * `signalRunnerStop` juste avant : c'est la même demande d'arrêt, et elle est lue de la même façon.
 *
 * `stoppedHere` says whether the caller is stopping the run itself, in which case it already knows
 * why. The mark is made before the agent is detached or aborted.
 */
export function observeDetachedRun(
  agent: ObservedAgent,
  stoppedHere: () => boolean,
  onStopped: () => void,
): void {
  const somebodysStop = () => {
    if (!stoppedHere()) onStopped();
  };
  const previous = agent[RUNNER_STOP];
  agent[RUNNER_STOP] = () => {
    // Chaque observateur est prévenu, même si un précédent lève.
    try {
      previous?.();
    } finally {
      somebodysStop();
    }
  };
  const detach = agent.detachActiveRun;
  if (typeof detach !== "function") return;
  agent.detachActiveRun = () => {
    somebodysStop();
    return detach.call(agent);
  };
}

/**
 * Escouade : ce que le runner local appelle quand on lui demande d'arrêter le run de cet agent, avant
 * de l'interrompre. Les observateurs posés par `observeDetachedRun` le lisent comme le détachement
 * du runner d'Intelligence. Sans observateur, rien.
 */
export function signalRunnerStop(agent: object): void {
  (agent as ObservedAgent)[RUNNER_STOP]?.();
}

/**
 * Escouade (#622) : l'arrêt du run en cours, tel que les outils qu'un middleware exécute lui-même
 * le lisent entre deux pas (`HeadlessToolsMiddleware`, ses deux derniers arguments).
 */
export type ArretDuRun = {
  /** Vrai dès qu'on a demandé l'arrêt de ce run : le Stop d'une personne, un délai, une pause, un verrou perdu. */
  demande: () => boolean;
  /** Vrai quand c'est une personne qui l'a demandé (son Stop), et non le tour lui-même. */
  parUnePersonne: () => boolean;
};

type AgentArretable = ObservedAgent & { abortRun: () => void };

/**
 * Escouade (#622) : suivre les arrêts des runs d'un agent, pour un middleware posé sur l'agent
 * lui-même, sans lanceur de tour qui les lui dise. Le cas : un collègue IA externe, dont le
 * middleware du serveur exécute les outils accordés (`remoteAgentWithStandingRole`, copilot.ts), et
 * qu'une personne arrête depuis le navigateur.
 *
 * Rend une fonction à appeler au début de chaque run : elle rend l'arrêt de CE run, avec `fini`, à
 * appeler à sa fin.
 *
 * L'ARRÊT D'UN RUN COURT DE LA FIN DU RUN D'AVANT À LA FIN DU SIEN (#665). Un arrêt demandé avant
 * que le run ne commence compte pour lui : une pause tombée pendant que le tour se prépare, ou
 * pendant que le runner le lance, avant que la chaîne de l'agent ne l'atteigne. Le remettre à zéro
 * au début du run l'effaçait, et le run partait. Un arrêt du run d'avant, lui, ne compte pas : il
 * est oublié à la fin de ce run (`fini`). Un arrêt qui tombe entre deux runs compte pour le
 * suivant : dans le doute, rien ne part. Les deux chemins réels donnent de toute façon un agent
 * neuf à chaque run (le clone du navigateur, l'agent du tour).
 *
 * DEUX ENTRÉES, ET LEUR ORDRE DIT QUI A ARRÊTÉ.
 * - `abortRun`, que tout arrêt finit par appeler : l'arrêt est demandé.
 * - Le signal du runner (`signalRunnerStop`, lu par {@link observeDetachedRun}), qui part AVANT
 *   l'`abortRun` du runner : la route d'arrêt du runtime, le Stop d'une personne.
 * Un tour du serveur qui s'arrête lui-même (son délai, une pause, un verrou perdu) appelle
 * `abortRun` avant de demander l'arrêt au runner (`stopTurn`, run-turn.ts) : le signal qui suit
 * trouve l'arrêt déjà demandé, et ce n'est pas celui d'une personne. La même règle que
 * `stoppingHere` dans run-turn.ts.
 */
export function suivreLesArrets(
  agent: AgentArretable,
): () => ArretDuRun & { fini: () => void } {
  const neuf = () => ({ demande: false, parUnePersonne: false });
  let courant = neuf();
  observeDetachedRun(
    agent,
    () => courant.demande,
    () => {
      courant.demande = true;
      courant.parUnePersonne = true;
    },
  );
  const abortRun = agent.abortRun;
  agent.abortRun = function (this: unknown) {
    courant.demande = true;
    return abortRun.call(this);
  };
  return () => {
    const arret = courant;
    return {
      demande: () => arret.demande,
      parUnePersonne: () => arret.parUnePersonne,
      fini: () => {
        if (courant === arret) courant = neuf();
      },
    };
  };
}

/**
 * Escouade (#1995) : la raison du signal d'un appel que le tour coupe parce qu'une autre étape du même
 * pas attend la personne (une validation, une connexion, une question). Le tour s'est interrompu de
 * lui-même : ni un Stop, ni un délai, ni une pause. Du nom d'un arrêt ordinaire (`AbortError`), pour
 * que ce qui le reconnaît à son nom ne le prenne pas pour une panne.
 */
export const UNE_ETAPE_ATTEND_LA_PERSONNE = new DOMException(
  "Another step of the same turn is waiting for the person.",
  "AbortError",
);

/** Vrai quand ce signal est tombé parce qu'une autre étape attend la personne. */
export function coupeParUneAttente(signal: AbortSignal | undefined): boolean {
  return (
    signal?.aborted === true && signal.reason === UNE_ETAPE_ATTEND_LA_PERSONNE
  );
}

/**
 * Le même signal, avec sa vraie raison. L'agent intégré coupe ses outils par un `abort()` sans raison,
 * le même pour un Stop et pour une étape qui attend : `attend` est lu au moment où le signal tombe.
 */
export function avecLaRaisonDeLArret(
  signal: AbortSignal,
  attend: () => boolean,
): AbortSignal {
  const avec = new AbortController();
  const tomber = () =>
    avec.abort(attend() ? UNE_ETAPE_ATTEND_LA_PERSONNE : signal.reason);
  if (signal.aborted) tomber();
  else signal.addEventListener("abort", tomber, { once: true });
  return avec.signal;
}
