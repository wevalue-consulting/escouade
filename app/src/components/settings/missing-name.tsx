// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

/**
 * Escouade (#1686, #1689) : un formulaire du nom envoyé sans nom, dit sous le champ. Partagé par
 * l'étape du nom de l'accueil (`onboarding/name-step.tsx`) et la fenêtre **Votre nom** des
 * Paramètres (`ProfileNameForm`).
 *
 * LE BOUTON D'ENVOI RESTE ACTIF, comme celui de la page de connexion (#943). Grisé, il ne disait pas
 * pourquoi, un lecteur d'écran pouvait le sauter, et Entrée dans le champ ne faisait rien (Modern Web
 * Guidance, `required-field-feedback` et `forms`). Un envoi sans nom (vide ou fait d'espaces)
 * n'appelle pas le serveur : la phrase s'affiche sous le champ, liée par `aria-describedby` tant
 * qu'elle y est, le champ passe `aria-invalid`, et le focus y revient, ce qui la fait lire. Déjà dans
 * le champ (Entrée), le focus ne relit rien : la phrase passe par une région polie, un instant après,
 * vidée puis remplie pour qu'un deuxième essai se fasse entendre. Elle part à la frappe qui donne un
 * nom. Le formulaire porte `noValidate` (`formProps`) : la phrase est celle de l'interface, pas la
 * bulle du navigateur.
 */
export function useMissingName(sentence: string) {
  const fieldRef = useRef<HTMLInputElement>(null);
  const sentenceId = useId();
  const [missing, setMissing] = useState(false);
  const [announced, setAnnounced] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const clear = () => {
    setMissing(false);
    clearTimeout(timer.current);
    setAnnounced("");
  };

  return {
    formProps: { noValidate: true },
    fieldProps: {
      ref: fieldRef,
      // `false` écrit, et non absent : Firefox et Safari disent invalide un champ requis vide dès
      // l'ouverture (Modern Web Guidance, `accessible-error-announcement`).
      "aria-invalid": missing,
      "aria-describedby": missing ? sentenceId : undefined,
    },
    /**
     * L'envoi du formulaire : `save` reçoit le nom coupé de ses espaces, ou la phrase se dit sans
     * rien envoyer. Rien pendant un enregistrement en cours (`busy`).
     */
    submit(
      event: FormEvent,
      name: string,
      save: (name: string) => void,
      busy = false,
    ) {
      event.preventDefault();
      if (busy) return;
      if (name.trim()) {
        save(name.trim());
        return;
      }
      setMissing(true);
      clearTimeout(timer.current);
      setAnnounced("");
      const field = fieldRef.current;
      if (field && field.ownerDocument.activeElement !== field) {
        field.focus();
        return;
      }
      timer.current = setTimeout(() => setAnnounced(sentence), 500);
    },
    /** À chaque frappe : un nom écrit retire la phrase. */
    changed(value: string) {
      if (missing && value.trim()) clear();
    },
    /** La phrase sous le champ, tant qu'elle vaut, puis la région polie, toujours là. */
    notice: (
      <>
        {missing ? (
          <p className="text-left text-sm text-destructive" id={sentenceId}>
            {sentence}
          </p>
        ) : null}
        <p aria-live="polite" className="sr-only">
          {announced}
        </p>
      </>
    ) as ReactNode,
  };
}
