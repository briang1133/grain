import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import {
  applyTheme,
  cachedPreference,
  cachePreference,
  nextTheme,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from "./theme.ts";

const prefersDark = () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;

export function useTheme(saved: ThemePreference | undefined) {
  const [preference, setPreference] = useState<ThemePreference>(cachedPreference() ?? "system");
  const [systemDark, setSystemDark] = useState(prefersDark);
  const [error, setError] = useState<string | null>(null);

  // The server's saved choice wins over the per-browser cache once it arrives.
  useEffect(() => {
    if (saved) {
      setPreference(saved);
      cachePreference(saved);
    }
  }, [saved]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return undefined;
    const onChange = () => setSystemDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const resolved: ResolvedTheme = resolveTheme(preference, systemDark);
  useEffect(() => applyTheme(resolved), [resolved]);

  const toggle = useCallback(() => {
    const next = nextTheme(resolved);
    setPreference(next);
    cachePreference(next);
    setError(null);
    api.saveTheme(next).catch((err: Error) => setError(err.message));
  }, [resolved]);

  return { resolved, toggle, error };
}
