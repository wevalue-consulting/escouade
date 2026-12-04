import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  applyTheme,
  DARK_QUERY,
  isDarkTheme,
  LEGACY_THEME_STORAGE_KEY,
  migrateLegacyTheme,
  parseStoredTheme,
  storeTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "@/lib/theme";

type ThemeContextValue = {
  /** Le choix de la personne : le système, clair ou sombre. */
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
  /** Ce que le système demande en ce moment, pour l'écrire à côté de « Système ». */
  systemDark: boolean;
  /** Le thème dessiné. */
  dark: boolean;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

// localStorage lève une erreur dans certains modes privés : le thème suit alors le système.
function readStoredTheme(): ThemePreference {
  try {
    return parseStoredTheme(
      window.localStorage.getItem(THEME_STORAGE_KEY),
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY),
    );
  } catch {
    return "system";
  }
}

function darkQuery() {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(DARK_QUERY)
    : null;
}

function subscribeSystemDark(onChange: () => void) {
  const query = darkQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

const systemDarkNow = () => darkQuery()?.matches ?? false;

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState(readStoredTheme);
  // Le système peut changer à tout moment, selon l'heure par exemple : on l'écoute.
  const systemDark = useSyncExternalStore(
    subscribeSystemDark,
    systemDarkNow,
    () => false,
  );

  useEffect(() => {
    try {
      migrateLegacyTheme(window.localStorage);
    } catch {}
  }, []);

  // Un autre onglet a changé le choix.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) {
        setPreferenceState(readStoredTheme());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    applyTheme(preference, systemDark, {
      toggleRootClass: (name, force) =>
        document.documentElement.classList.toggle(name, force),
      setColorSchemeMeta: (content) => {
        let meta = document.querySelector<HTMLMetaElement>(
          'meta[name="color-scheme"]',
        );
        if (!meta) {
          meta = document.createElement("meta");
          meta.name = "color-scheme";
          document.head.append(meta);
        }
        meta.content = content;
      },
    });
  }, [preference, systemDark]);

  const setPreference = useCallback((next: ThemePreference) => {
    try {
      storeTheme(next, window.localStorage);
    } catch {}
    setPreferenceState(next);
  }, []);

  const dark = isDarkTheme(preference, systemDark);

  return (
    <ThemeContext.Provider
      value={{ preference, setPreference, systemDark, dark }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const value = useContext(ThemeContext);

  if (!value) {
    throw new Error("useTheme must be used within ThemeProvider");
  }

  return value;
}
