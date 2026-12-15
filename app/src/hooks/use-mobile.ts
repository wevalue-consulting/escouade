import * as React from "react";

const MOBILE_BREAKPOINT = 768;

/**
 * Escouade (#1449) : la fenêtre est étroite en ce moment, la même règle que `useIsMobile`, lue sans
 * attendre son effet. Une barre qui vient de monter, l'accueil où mène le raccourci de la recherche
 * depuis les réglages, se croit d'abord large : son crochet part de `undefined`.
 */
export function isNarrowNow(): boolean {
  return typeof window !== "undefined" && window.innerWidth < MOBILE_BREAKPOINT;
}

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(
    undefined,
  );

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    };
    mql.addEventListener("change", onChange);
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return !!isMobile;
}
