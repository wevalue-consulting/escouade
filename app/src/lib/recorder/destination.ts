// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade : un enregistrement n'a plus de destination. Le Recorder envoyait chaque tâche
 * enregistrée dans l'espace Learning de la personne, chez CopilotKit, retiré avec le mode
 * Intelligence (#9). Depuis #32, l'extension refuse elle-même d'enregistrer
 * (`extension/src/shared/destination.ts`), le serveur refuse d'enregistrer dans le navigateur d'un
 * collègue IA, et la liaison enregistrement-personne a quitté la base.
 *
 * Tant qu'aucune destination n'existe, l'app ne montre aucune entrée qui mène à un enregistrement,
 * pour ne rien promettre que le code ne fait pas :
 * - « Former un collègue IA » dans la barre latérale, et sa page (`/browser`) ;
 * - Paramètres > Navigateurs (`/settings/browsers`), qui sert à connecter le Recorder pour enregistrer ;
 * - « Enregistrer une tâche » sous le navigateur d'un collègue IA.
 *
 * Une adresse gardée en favori renvoie à l'accueil ou aux paramètres. Les tests
 * `recording-hidden.test.ts`, `narrow-sidebar-sheet.test.tsx` et `bot-browser.test.tsx` (dans
 * `app/tests/`) vérifient que ces entrées n'apparaissent plus. Une fonction plutôt qu'une
 * constante, pour qu'un test puisse rallumer l'entrée et éprouver le code qui reste.
 */
export function recordingHasDestination(): boolean {
  return false;
}
