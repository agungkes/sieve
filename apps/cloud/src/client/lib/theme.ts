import { useState } from "react";

export type Theme = "light" | "dark" | "system";

// The inline script in src/worker/renderer.tsx reads the same key before the first paint and follows OS changes for "system".
const THEME_KEY = "sieve.theme";

function stored(): Theme {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

/** The saved theme and a setter that saves it and applies shadcn's `.dark` class at once. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState(stored);
  const choose = (next: Theme) => {
    try {
      if (next === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage blocked: the choice still applies to this page.
    }
    const dark = next === "dark" || (next === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
    setTheme(next);
  };
  return [theme, choose];
}
