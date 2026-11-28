// Colore d'accento scelto dall'utente. Le sfumature (--accent-50 … --accent-900) sono calcolate in CSS
// con color-mix() a partire da --accent-base (vedi index.css); qui si imposta solo il colore base e
// ciò che il CSS non sa calcolare: il colore del testo sopra l'accento e la variante per testi e link.
// Come il tema: salvato sul server (preferenze utente), con una copia locale per il primo disegno.
import { useSyncExternalStore } from "react";

export const DEFAULT_ACCENT = "#3f3f46";
export const ACCENT_CACHE_KEY = "smm_accent_last";
export const ACCENT_PRESETS = [
  { name: "Grafite", hex: "#3f3f46" },
  { name: "Indaco", hex: "#4f46e5" },
  { name: "Smeraldo", hex: "#059669" },
  { name: "Ambra", hex: "#d97706" },
  { name: "Rosso", hex: "#dc2626" },
  { name: "Rosa", hex: "#db2777" },
  { name: "Viola", hex: "#7c3aed" },
  { name: "Azzurro", hex: "#0284c7" },
];

const HEX_RE = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;
const DARK_TEXT = "#18181b";

export function normalizeHex(value) {
  const m = HEX_RE.exec(String(value || "").trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return `#${h.toLowerCase()}`;
}

const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;

/** Mescola due colori come color-mix(in srgb, a pct%, b). */
export function mixHex(a, b, pct) {
  const ra = toRgb(a), rb = toRgb(b);
  return toHex(ra.map((v, i) => v * pct + rb[i] * (1 - pct)));
}

export function luminance(hex) {
  return toRgb(hex)
    .map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((acc, c, i) => acc + c * [0.2126, 0.7152, 0.0722][i], 0);
}

export function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Tutto ciò che dipende dal colore base: testo sopra l'accento, variante leggibile su bianco, avviso. */
export function accentInfo(value) {
  const base = normalizeHex(value) || DEFAULT_ACCENT;
  const foreground = contrast(base, "#ffffff") >= contrast(base, DARK_TEXT) ? "#ffffff" : DARK_TEXT;
  // Testi e link sul bianco: almeno 4.5:1 (WCAG AA). Se il colore è troppo chiaro lo si scurisce quanto basta.
  let ink = base;
  for (let k = 0.95; contrast(ink, "#ffffff") < 4.5 && k > 0.2; k -= 0.05) ink = mixHex(base, "#000000", k);
  // darkened: testi e link usano "ink"; lowContrast (sotto 3:1, es. giallo chiaro): avviso nella scelta.
  return { base, foreground, ink, darkened: ink !== base, lowContrast: contrast(base, "#ffffff") < 3 };
}

let current = DEFAULT_ACCENT;
const listeners = new Set();

export function applyAccent(value) {
  const info = accentInfo(value);
  const root = document.documentElement;
  root.style.setProperty("--accent-base", info.base);
  root.style.setProperty("--accent-foreground", info.foreground);
  root.style.setProperty("--accent-ink", info.ink);
  if (info.darkened) root.dataset.accentContrast = "low";
  else delete root.dataset.accentContrast;
  try { localStorage.setItem(ACCENT_CACHE_KEY, info.base); } catch {}
  if (current !== info.base) {
    current = info.base;
    listeners.forEach((fn) => fn());
  }
  return info;
}

export function applyCachedAccent() {
  let cached = null;
  try { cached = localStorage.getItem(ACCENT_CACHE_KEY); } catch {}
  applyAccent(cached || DEFAULT_ACCENT);
}

const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const snapshot = () => current;

/** Colore d'accento corrente (esadecimale) per chi non può usare le variabili CSS, es. i grafici SVG. */
export function useAccent() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export const currentAccent = () => current;

/** Colore d'accento per riempimenti SVG (grafici): sul tema scuro una variante schiarita, come i testi. */
export function chartAccent(hex, dark = document.documentElement.classList.contains("dark")) {
  const base = normalizeHex(hex) || DEFAULT_ACCENT;
  return dark ? mixHex(base, "#ffffff", 0.55) : base;
}
