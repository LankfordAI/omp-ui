export const LINUX_VAAPI_FEATURES = [
  "AcceleratedVideoDecodeLinuxGL",
  "AcceleratedVideoDecodeLinuxZeroCopyGL",
] as const;

export interface CommandLineLike {
  getSwitchValue(switchName: string): string;
  appendSwitch(switchName: string, value?: string): void;
}

/**
 * Enable Linux VA-API hardware video decode switches for Chromium before app
 * ready (#1413). No-op off Linux, in headless verification runs, or when
 * `OMP_UI_DISABLE_VAAPI=1` is set. Preserves any existing `enable-features`
 * tokens and keeps Chromium's GPU blocklist active.
 */
export function configureLinuxVideoDecode(
  commandLine: CommandLineLike,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "linux") return false;
  if (env.OMP_UI_HEADLESS === "1") return false;
  if (env.OMP_UI_DISABLE_VAAPI === "1") return false;

  const merged: string[] = [];
  for (const raw of commandLine.getSwitchValue("enable-features").split(",")) {
    const token = raw.trim();
    if (token.length > 0 && !merged.includes(token)) {
      merged.push(token);
    }
  }
  for (const feature of LINUX_VAAPI_FEATURES) {
    if (!merged.includes(feature)) {
      merged.push(feature);
    }
  }

  commandLine.appendSwitch("enable-features", merged.join(","));
  return true;
}
