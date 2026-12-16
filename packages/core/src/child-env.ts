/**
 * Reserved for the persistent-agent owner, never an omp session, terminal or
 * helper. Cover future configuration and credential references too, including
 * differently cased Windows environment names. Keep this module browser-safe.
 */
export const AGENT_ENV_NAME = /^OMP_UI_(?:AGENT_|LITE_AGENTS$)/i;

/** Merge into a fresh child environment, never the owner's live environment. */
export function addChildEnv(
  child: NodeJS.ProcessEnv,
  ...layers: (NodeJS.ProcessEnv | undefined)[]
): NodeJS.ProcessEnv {
  for (const layer of layers) {
    if (!layer) continue;
    for (const key of Object.keys(layer)) {
      if (!AGENT_ENV_NAME.test(key)) child[key] = layer[key];
    }
  }
  return child;
}

/** Snapshot per spawn: the owner still sees its original values and rotations. */
export function withoutAgentEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return addChildEnv(Object.create(null) as NodeJS.ProcessEnv, base);
}
