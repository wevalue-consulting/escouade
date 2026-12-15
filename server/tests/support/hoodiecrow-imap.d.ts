// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Les seules parties de hoodiecrow-imap (MIT, postalsys) que les tests de la messagerie utilisent :
 * le paquet ne publie pas de types.
 */
declare module "hoodiecrow-imap" {
  import type { AddressInfo } from "node:net";

  type Message = {
    raw: string;
    flags?: string[];
    internaldate?: string;
    /** Escouade (#404) : l'uid du message ; hoodiecrow le donne dans l'ordre sinon. */
    uid?: number;
  };
  type Folder = {
    messages?: Message[];
    "special-use"?: string;
    folders?: Record<string, Folder>;
    separator?: string;
  };

  export type HoodiecrowOptions = {
    plugins?: string[];
    users?: Record<string, { password: string }>;
    storage?: Record<string, Folder>;
    debug?: boolean;
  };

  export type HoodiecrowServer = {
    /** Le compte d'un nom d'utilisateur ; LOGIN et AUTHENTICATE passent par là. */
    getUser(username: string): unknown;
    listen(port: number, host: string, callback: () => void): void;
    close(callback?: () => void): void;
    address(): AddressInfo;
    /**
     * Appelés pour chaque message d'un FETCH, avant sa réponse (`lib/commands/fetch.js`) : faux
     * l'écarte. `attributes` est la commande lue, les éléments demandés compris.
     */
    fetchFilters: ((
      connection: unknown,
      message: { flags: string[] },
      parsed: { attributes?: unknown },
      index: number,
    ) => boolean)[];
  };

  export default function hoodiecrow(
    options?: HoodiecrowOptions,
  ): HoodiecrowServer;
}
