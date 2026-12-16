// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, septième lot) : ce qui n'a lieu qu'une fois une transaction validée.
 *
 * LE CAS. Les sorties du registre (l'export OpenTelemetry, l'enregistrement des actions, la
 * télémétrie du produit) entendaient une ligne à son écriture (`notifyAuditTaps`, `audit.ts`), donc
 * avant la validation quand elle s'écrivait dans la transaction d'un changement (#549). Une
 * transaction défaite ensuite (un refus du registre sur une ligne suivante, une erreur de la base,
 * l'échec de la validation elle-même) laissait dehors une ligne que le registre n'a jamais gardée.
 * C'était la question 7 de la PR 908, et le corps de #909 la reprend.
 *
 * LE MOYEN. {@link suivreLesValidations} enveloppe `transaction` d'une base : chaque transaction
 * ouverte par elle a sa file de rappels, gardée à côté de son objet de transaction. Ce qui s'écrit
 * sur cette transaction y range ce qui doit attendre ({@link apresValidation}) ; la file se vide
 * quand la transaction est validée, et se perd quand elle est défaite. Un point de sauvegarde (une
 * transaction ouverte dans une autre) a sa propre file : défait, il perd la sienne ; validé, il la
 * passe à la transaction qui le contient, vidée à sa validation à elle.
 *
 * Une écriture hors transaction, ou sur une transaction qu'une base non suivie a ouverte, n'attend
 * rien : son rappel se fait tout de suite, comme avant.
 *
 * LA LIMITE (revue de la PR 1702). La file suit l'objet sur lequel on écrit, pas l'état de la
 * connexion : une ligne écrite sur la transaction externe pendant qu'un de ses points de sauvegarde
 * est ouvert est défaite avec ce point de sauvegarde, mais reste dans la file externe, et part à la
 * validation. Aucun code ne le fait : dans un point de sauvegarde, on écrit sur son objet à lui.
 */
import { reasonWithoutStatement } from "./query-failure";

type Rappel = () => void;

/** La file de chaque transaction suivie, par son objet de transaction. */
const files = new WeakMap<object, Rappel[]>();

/**
 * Range `rappel` pour après la validation de la transaction `executeur`. Rend `false` quand
 * `executeur` n'est pas une transaction suivie : rien n'est rangé, l'appelant le fait tout de suite.
 */
export function apresValidation(executeur: object, rappel: Rappel): boolean {
  const file = files.get(executeur);
  if (!file) return false;
  file.push(rappel);
  return true;
}

type Transactionnel = {
  transaction: (
    fn: (transaction: never) => Promise<unknown>,
    config?: never,
  ) => Promise<unknown>;
};

/**
 * Suit les transactions de `database` : chacune a sa file, vidée à sa validation. Rend la même
 * base, dont seule `transaction` change.
 */
export function suivreLesValidations<D extends object>(database: D): D {
  const base = database as unknown as Transactionnel;
  const ouvrir = base.transaction.bind(base);
  base.transaction = async (fn, config) => {
    const file: Rappel[] = [];
    const resultat = await ouvrir(async (transaction: never) => {
      suivre(transaction, file);
      return fn(transaction);
    }, config);
    vider(file);
    return resultat;
  };
  return database;
}

/** La file de `transaction`, et celle de chaque point de sauvegarde qu'elle ouvre. */
function suivre(transaction: object, file: Rappel[]) {
  files.set(transaction, file);
  const tx = transaction as Partial<Transactionnel>;
  const ouvrir = tx.transaction?.bind(tx);
  if (!ouvrir) return;
  tx.transaction = async (fn, config) => {
    const sienne: Rappel[] = [];
    const resultat = await ouvrir(async (imbriquee: never) => {
      suivre(imbriquee, sienne);
      return fn(imbriquee);
    }, config);
    // Validé : ses rappels attendent la validation de la transaction qui le contient.
    file.push(...sienne);
    return resultat;
  };
}

function vider(file: Rappel[]) {
  for (const rappel of file) {
    try {
      rappel();
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "apres-validation-echec",
          error: reasonWithoutStatement(error),
        }),
      );
    }
  }
}
