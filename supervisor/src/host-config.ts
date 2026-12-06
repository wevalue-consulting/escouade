// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { EnsureOptions } from "./docker";
import type { ComputerNames } from "./names";

/*
 * Escouade (#380) : ce que le superviseur demande au moteur pour chaque ordinateur, sorti de
 * `docker.ts` sans changement, sauf l'init. Ce module n'importe rien de `dockerode` à l'exécution :
 * la suite de la CI n'installe pas les dépendances du superviseur, et ses tests peuvent ainsi le lire,
 * comme ceux de `names.ts` et de `health.ts`.
 */

/** The port the computer listens on inside its own container. */
export const COMPUTER_PORT = "4100/tcp";

/** APT drops to _apt and dpkg restores package ownership; neither needs host administration. */
export const PACKAGE_CAPABILITIES = [
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "SETUID",
  "SETGID",
];

/**
 * Confinement applied to every computer.
 *
 * A container is a boundary only if it is configured as one. Each of these closes a specific route
 * off the host while permitting the browser, workspace and package installation inside it.
 */
export function hostConfig(names: ComputerNames, options: EnsureOptions) {
  return {
    // The Bot's own storage. This is what turns the path confinement inside the computer from a
    // boundary between a Bot and the host into a boundary between one Bot and another.
    Binds: [
      `${names.profileVolume}:/profiles`,
      `${names.workspaceVolume}:/workspace`,
      // Read-only: a computer asks the agent what it is and has nothing to tell it.
      ...(options.spireSocketVolume
        ? [`${options.spireSocketVolume}:/tmp/spire-agent/public:ro`]
        : []),
    ],
    // On a shared network the computers are reached by name and nothing is published: a remote host
    // should not accumulate an open port per Bot. Off a network, a laptop, where the server runs
    // outside Docker, an ephemeral host port is the only way in, and it is reported back so nothing
    // has to guess and two computers never contend for the same number.
    ...(options.network
      ? {}
      : {
          // Loopback, not the world. An unqualified binding publishes on 0.0.0.0, which would put
          // every Bot's computer within reach of anything that can route to this machine. The token
          // the computer requires is the control; this keeps the surface off the network as well,
          // because both is the right number of locks on a browser holding somebody's logins.
          PortBindings: {
            [COMPUTER_PORT]: [{ HostIp: "127.0.0.1", HostPort: "" }],
          },
        }),
    RestartPolicy: { Name: "unless-stopped" },
    ...(options.network ? { NetworkMode: options.network } : {}),
    ...(options.runtime ? { Runtime: options.runtime } : {}),

    // No path from inside to more privilege than it started with, whatever it manages to run.
    SecurityOpt: ["no-new-privileges:true"],
    // Drop everything, then allow only the ownership and user/group changes APT and dpkg need.
    // Without these even uid 0 cannot install packages. No mount, device or network capabilities.
    CapDrop: ["ALL"],
    CapAdd: PACKAGE_CAPABILITIES,
    // A runaway Bot is a resource problem for itself, not for every other Bot on the host.
    ...(options.memoryBytes ? { Memory: options.memoryBytes } : {}),
    PidsLimit: options.pidsLimit ?? 512,
    /*
     * Escouade (#380) : un init en processus 1, celui du moteur (`docker-init`, c'est-à-dire tini ;
     * Podman prend catatonit). Sans lui, le processus 1 est `bun`, qui ne ramasse pas les orphelins :
     * ce qu'une commande du Bot lance en tâche de fond, puis laisse, finit zombie, et chaque zombie
     * compte dans `PidsLimit`. Mesuré dans l'image de l'ordinateur, sous la limite de 512 : 600
     * orphelins y laissent 502 zombies, et plus rien ne s'y lance (« Cannot fork »). L'init les
     * ramasse, et passe SIGTERM à `bun`, qui ferme ses navigateurs comme avant.
     */
    Init: true,
    // Chromium's sandbox wants shared memory and will crash on the 64MB default.
    ShmSize: 1_073_741_824,
  };
}

/**
 * Escouade (#380) : si un ordinateur tourne sous un init, d'après ce qu'en dit le moteur.
 *
 * Docker ne rend `Init` que posé : `true` pour un conteneur créé avec, `null` pour un conteneur
 * créé sans (mesuré), ce qui est le cas de chaque ordinateur fait avant cette version. Podman le
 * rend de même : son `HostConfig` porte `Init`, omis quand il est faux. `ensure` remplace un
 * ordinateur sans init, comme celui à qui manquent les droits des paquets, parce que changer la
 * création n'atteint pas un conteneur qui existe déjà.
 */
export function runsInit(
  config: { Init?: boolean | null } | undefined,
): boolean {
  return config?.Init === true;
}
