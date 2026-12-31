import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RESPONSES_COMPAT_MIN_OMP,
  compareVersions,
  readInstalledOmpVersion,
  readModelCatalog,
  readModelCompatFile,
  resolveOmpBinary,
  writeModelCompatFile,
} from "@omp-ui/core";

const ompPath = resolveOmpBinary();
const ompVersion = ompPath ? await readInstalledOmpVersion(ompPath) : null;
const supported =
  ompPath !== null &&
  ompVersion !== null &&
  compareVersions(ompVersion, RESPONSES_COMPAT_MIN_OMP) >= 0;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(!supported)("model-compat live projection (#2006)", () => {
  it("projects written true/false/null overrides through real omp models --kind chat --json", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-model-compat-live-"));
    dirs.push(base);
    const home = path.join(base, "home");
    const agentDir = path.join(home, ".omp", "agent");
    fs.mkdirSync(agentDir, { recursive: true });

    const modelsFile = path.join(agentDir, "models.yml");
    fs.writeFileSync(
      modelsFile,
      [
        "providers:",
        "  compat-proxy:",
        "    baseUrl: http://127.0.0.1:9/v1",
        "    api: openai-responses",
        "    apiKey: dummy-not-a-secret",
        "    models:",
        "      - id: team/model.v2",
        "        name: Compat Model",
        "        contextWindow: 128000",
        "        maxTokens: 4096",
        "",
      ].join("\n"),
    );

    const env = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
    };

    const initial = await readModelCompatFile(agentDir, "compat-proxy", "team/model.v2");
    expect(initial.value).toBeNull();

    const falseState = await writeModelCompatFile(
      agentDir,
      "compat-proxy",
      "team/model.v2",
      false,
      initial.revision,
    );
    const catFalse = await readModelCatalog({ ompPath, env });
    expect(catFalse.discovered).toBe(true);
    const rowFalse = catFalse.models.find(
      (m) => m.provider === "compat-proxy" && m.id === "team/model.v2",
    );
    expect(rowFalse?.compat?.supportsObfuscationOptOut).toBe(false);

    const trueState = await writeModelCompatFile(
      agentDir,
      "compat-proxy",
      "team/model.v2",
      true,
      falseState.revision,
    );
    const catTrue = await readModelCatalog({ ompPath, env });
    const rowTrue = catTrue.models.find(
      (m) => m.provider === "compat-proxy" && m.id === "team/model.v2",
    );
    expect(rowTrue?.compat?.supportsObfuscationOptOut).toBe(true);

    const cleared = await writeModelCompatFile(
      agentDir,
      "compat-proxy",
      "team/model.v2",
      null,
      trueState.revision,
    );
    expect(cleared.value).toBeNull();
  }, 60_000);
});
