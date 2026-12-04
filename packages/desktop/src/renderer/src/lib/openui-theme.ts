import { CHART_PALETTE_KEYS, type Theme as OpenUiTheme } from "@openuidev/react-ui";
import { mixHex, type Theme } from "./themes";

const WHITE = "#ffffff";
const NEAR_BLACK = "#0a0b0d";

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return null;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (rgb === null) return 0;
  const toLinear = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function pickAccessibleOnColor(backgroundHex: string): string {
  const whiteRatio = contrastRatio(WHITE, backgroundHex);
  const blackRatio = contrastRatio(NEAR_BLACK, backgroundHex);
  return whiteRatio >= blackRatio ? WHITE : NEAR_BLACK;
}

export interface BuiltOpenUiTheme {
  mode: "light" | "dark";
  tokens: OpenUiTheme;
}

/**
 * Projects an `omp-ui` semantic `Theme` into `@openuidev/react-ui`'s
 * `ThemeProvider` mode + token map so OpenUI cards, controls, and charts match
 * every curated, custom, and imported VS Code theme.
 */
export function buildOpenUiTheme(theme: Theme): BuiltOpenUiTheme {
  const t = theme.tokens;
  const mode: "light" | "dark" = theme.dark ? "dark" : "light";

  const surface = t["--color-surface"];
  const raised = t["--color-raised"];
  const overlay = t["--color-overlay"];
  const sunken = t["--color-sunken"];
  const voidBg = t["--color-void"];
  const hover = t["--color-hover"];
  const line = t["--color-line"];
  const lineSoft = t["--color-line-soft"];
  const lineStrong = t["--color-line-strong"];
  const ink = t["--color-ink"];
  const inkMid = t["--color-ink-mid"];
  const inkDim = t["--color-ink-dim"];
  const iris = t["--color-iris"];
  const irisDim = t["--color-iris-dim"];
  const irisWash = t["--color-iris-wash"];
  const signal = t["--color-signal"];
  const signalDim = t["--color-signal-dim"];
  const signalWash = t["--color-signal-wash"];
  const copper = t["--color-copper"];
  const copperDim = t["--color-copper-dim"];
  const copperWash = t["--color-copper-wash"];
  const rose = t["--color-rose"];
  const roseDim = t["--color-rose-dim"];
  const roseWash = t["--color-rose-wash"];
  const thinkCool = t["--color-think-cool"];
  const thinkWarm = t["--color-think-warm"];

  const accentText = pickAccessibleOnColor(iris);
  const destructiveText = pickAccessibleOnColor(rose);

  const chartPalette = [iris, signal, copper, thinkCool, rose, thinkWarm];
  const chartPalettes: Partial<Record<(typeof CHART_PALETTE_KEYS)[number], string[]>> = {};
  for (const key of CHART_PALETTE_KEYS) {
    chartPalettes[key] = chartPalette;
  }

  const tokens: OpenUiTheme = {
    // Surfaces
    background: surface,
    foreground: raised,
    popoverBackground: overlay,
    sunkLight: mixHex(sunken, surface, 0.5),
    sunk: sunken,
    sunkDeep: mixHex(sunken, voidBg, 0.5),
    elevatedLight: raised,
    elevated: overlay,
    elevatedStrong: hover,
    elevatedIntense: mixHex(hover, ink, 0.12),
    overlay: voidBg,
    highlightSubtle: mixHex(surface, hover, 0.5),
    highlight: hover,
    highlightStrong: mixHex(hover, ink, 0.1),
    highlightIntense: mixHex(hover, ink, 0.2),
    invertedBackground: ink,

    // Semantic washes
    infoBackground: irisWash,
    successBackground: signalWash,
    alertBackground: copperWash,
    dangerBackground: roseWash,
    purpleBackground: irisWash,
    pinkBackground: roseWash,

    // Text
    textNeutralPrimary: ink,
    textNeutralSecondary: inkMid,
    textNeutralTertiary: inkDim,
    textNeutralLink: iris,
    textBrand: iris,
    textWhite: WHITE,
    textBlack: NEAR_BLACK,
    textAccentPrimary: accentText,
    textAccentSecondary: mixHex(accentText, iris, 0.22),
    textAccentTertiary: mixHex(accentText, iris, 0.4),
    textSuccessPrimary: signal,
    textSuccessInverted: pickAccessibleOnColor(signal),
    textAlertPrimary: copper,
    textAlertInverted: pickAccessibleOnColor(copper),
    textDangerPrimary: rose,
    textDangerSecondary: roseDim,
    textDangerTertiary: mixHex(rose, surface, 0.35),
    textDangerInvertedPrimary: destructiveText,
    textDangerInvertedSecondary: mixHex(destructiveText, rose, 0.2),
    textDangerInvertedTertiary: mixHex(destructiveText, rose, 0.38),
    textInfoPrimary: iris,
    textInfoInverted: accentText,
    textPinkPrimary: rose,
    textPinkInverted: destructiveText,
    textPurplePrimary: thinkCool,
    textPurpleInverted: pickAccessibleOnColor(thinkCool),

    // Interactive accents
    interactiveAccentDefault: iris,
    interactiveAccentHover: mixHex(iris, ink, 0.14),
    interactiveAccentPressed: irisDim,
    interactiveAccentDisabled: mixHex(iris, surface, 0.55),
    interactiveDestructiveDefault: roseWash,
    interactiveDestructiveHover: mixHex(roseWash, rose, 0.18),
    interactiveDestructivePressed: mixHex(roseWash, rose, 0.3),
    interactiveDestructiveDisabled: mixHex(roseWash, surface, 0.5),
    interactiveDestructiveAccentDefault: rose,
    interactiveDestructiveAccentHover: mixHex(rose, ink, 0.14),
    interactiveDestructiveAccentPressed: roseDim,
    interactiveDestructiveAccentDisabled: mixHex(rose, surface, 0.55),

    // Borders
    borderDefault: line,
    borderInteractive: lineStrong,
    borderInteractiveEmphasis: mixHex(lineStrong, ink, 0.25),
    borderInteractiveSelected: iris,
    borderAccent: irisDim,
    borderAccentEmphasis: iris,
    borderAccentSelected: iris,
    borderInfo: irisDim,
    borderInfoEmphasis: iris,
    borderAlert: copperDim,
    borderAlertEmphasis: copper,
    borderSuccess: signalDim,
    borderSuccessEmphasis: signal,
    borderDanger: roseDim,
    borderDangerEmphasis: rose,

    // Chat response fallback tokens
    chatUserResponseBg: irisWash,
    chatUserResponseText: ink,

    // Typography
    fontBody: "var(--font-sans)",
    fontHeading: "var(--font-sans)",
    fontLabel: "var(--font-sans)",
    fontNumbers: "var(--font-sans)",
    fontCode: "var(--font-mono)",

    // Chart palettes
    ...chartPalettes,
  };

  return { mode, tokens };
}
