import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * Upstream registry config: in-cluster defaults, env overrides (an empty value
 * falls back), and the numeric TTL and timeout.
 */

const VARS = [
  "AGENT_API_URL",
  "DISTILLER_API_URL",
  "SPEC_TTL_MS",
  "SPEC_FETCH_TIMEOUT_MS",
];
const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));

async function load(env: Record<string, string>) {
  for (const v of VARS) delete process.env[v];
  Object.assign(process.env, env);
  vi.resetModules();
  return import("./config");
}

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("config", () => {
  it("defaults to the in-cluster API services, distiller optional", async () => {
    const c = await load({});
    expect(c.DOCS_PATH).toBe("/v1/api-docs");
    expect(c.upstreams.map((u) => [u.key, u.optional])).toEqual([
      ["agent", false],
      ["memory", false],
      ["admin", false],
      ["portal", false],
      ["distiller", true],
    ]);
    expect(c.upstreams[0].baseUrl).toBe(
      "http://agent-api-chart.default.svc.cluster.local",
    );
    expect(c.SPEC_TTL_MS).toBe(300_000);
    expect(c.SPEC_FETCH_TIMEOUT_MS).toBe(5000);
  });

  it("takes overrides from the environment, and ignores empty values", async () => {
    const c = await load({
      AGENT_API_URL: "http://agent.local:3000",
      DISTILLER_API_URL: "",
      SPEC_TTL_MS: "1000",
      SPEC_FETCH_TIMEOUT_MS: "250",
    });
    expect(c.upstreams[0].baseUrl).toBe("http://agent.local:3000");
    expect(c.upstreams[4].baseUrl).toBe(
      "http://memory-distiller-chart.default.svc.cluster.local",
    );
    expect(c.SPEC_TTL_MS).toBe(1000);
    expect(c.SPEC_FETCH_TIMEOUT_MS).toBe(250);
  });
});
