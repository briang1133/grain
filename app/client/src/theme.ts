// Light and dark mode. The choice is saved per user in Lakebase; "system" follows the browser.
export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "system") return systemPrefersDark ? "dark" : "light";
  return preference;
}

/** The toggle switches between light and dark; it moves off "system" on the first click. */
export function nextTheme(current: ResolvedTheme): ThemePreference {
  return current === "dark" ? "light" : "dark";
}

export function applyTheme(theme: ResolvedTheme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme;
  // appkit-ui components follow the `dark` class.
  root.classList.toggle("dark", theme === "dark");
}

const CACHE_KEY = "grain.theme";

/** A per-browser copy of the saved choice, used only to avoid a flash before /api/me answers. */
export function cachedPreference(): ThemePreference | null {
  try {
    const value = localStorage.getItem(CACHE_KEY);
    return value === "light" || value === "dark" || value === "system" ? value : null;
  } catch {
    return null;
  }
}

export function cachePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem(CACHE_KEY, preference);
  } catch {
    // Private windows and blocked storage: the saved preference still loads from the server.
  }
}
