// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le jour où les relevés de `fixtures/model-listings/` ont été capturés (#1024).
 *
 * Ces relevés donnent des dates de retrait : `shutdown_date` chez OpenAI, `retires_at` chez
 * Anthropic. Le catalogue ne propose plus un modèle passé cette date. Lu à l'horloge du jour, un test
 * qui s'appuie sur l'un d'eux tombe le jour venu, sans que rien n'ait changé : `o3` a quitté le
 * catalogue le 11 décembre 2026, et deux tests du choix de modèle ont fait passer la CI au rouge.
 *
 * Un catalogue qui lit ces relevés les lit donc au jour de leur capture :
 * `createModelCatalogue({ ..., now: jourDuReleve })`. Un test qui fait avancer l'horloge du catalogue
 * garde la sienne, pourvu qu'elle ne suive pas celle du jour.
 */
export const RELEVE_DU = Date.parse("2026-11-05T12:00:00.000Z");

export const jourDuReleve = () => RELEVE_DU;
