import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The spec cache: fetched lazily per upstream, reused within the TTL,
 * single-flight under concurrency, refreshed after the TTL with a stale copy
 * served when the refresh fails, and per-upstream status for /healthz. Also
 * describeError, which must never report a blank cause.
 */

const http = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("axios", () => ({
  default: {
    get: http.get,
    isAxiosError: (e: unknown) =>
      !!e && typeof e === "object" && "isAxiosError" in e,
  },
}));

/** A fresh module per test: the cache is module state. */
async function load() {
  vi.resetModules();
  return import("./specRegistry");
}

const SPEC = { openapi: "3.0.0", paths: {} };
const T0 = new Date("2026-12-01T00:00:00Z");

beforeEach(() => {
  http.get.mockReset();
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("getSpec", () => {
  it("refuses an unknown upstream", async () => {
    const r = await load();
    expect(r.isKnownUpstream("agent")).toBe(true);
    expect(r.isKnownUpstream("nope")).toBe(false);
    await expect(r.getSpec("nope")).rejects.toThrow("unknown upstream: nope");
  });

  it("fetches /openapi.json once and reuses it within the TTL", async () => {
    const r = await load();
    http.get.mockResolvedValue({ data: SPEC });

    expect(await r.getSpec("agent")).toBe(SPEC);
    vi.setSystemTime(T0.getTime() + 60_000);
    expect(await r.getSpec("agent")).toBe(SPEC);

    expect(http.get).toHaveBeenCalledTimes(1);
    const [url, config] = http.get.mock.calls[0];
    expect(url).toBe(
      "http://agent-api-chart.default.svc.cluster.local/openapi.json",
    );
    expect(config).toEqual({ timeout: 5000 });
  });

  it("shares one in-flight fetch between concurrent callers", async () => {
    const r = await load();
    let resolve!: (v: unknown) => void;
    http.get.mockReturnValue(new Promise((res) => (resolve = res)));

    const both = Promise.all([r.getSpec("memory"), r.getSpec("memory")]);
    resolve({ data: SPEC });

    expect(await both).toEqual([SPEC, SPEC]);
    expect(http.get).toHaveBeenCalledTimes(1);
  });

  it("refetches after the TTL", async () => {
    const r = await load();
    const next = { ...SPEC, info: { version: "2" } };
    http.get
      .mockResolvedValueOnce({ data: SPEC })
      .mockResolvedValueOnce({ data: next });

    await r.getSpec("admin");
    vi.setSystemTime(T0.getTime() + 5 * 60 * 1000);
    expect(await r.getSpec("admin")).toBe(next);
    expect(http.get).toHaveBeenCalledTimes(2);
  });

  it("serves the stale copy when a refresh fails, and records the error", async () => {
    const r = await load();
    http.get
      .mockResolvedValueOnce({ data: SPEC })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 502 } });

    await r.getSpec("portal");
    vi.setSystemTime(T0.getTime() + 10 * 60 * 1000);
    expect(await r.getSpec("portal")).toBe(SPEC);

    const portal = r.getStatus().find((s) => s.upstream === "portal");
    expect(portal).toEqual({
      upstream: "portal",
      optional: false,
      cached: true,
      fetched_at: T0.toISOString(),
      last_error: "HTTP 502 from upstream",
    });
  });

  it("throws when the first fetch fails, including for an optional upstream", async () => {
    const r = await load();
    const refused = { isAxiosError: true, code: "ECONNREFUSED" };
    http.get.mockRejectedValue(refused);

    await expect(r.getSpec("agent")).rejects.toBe(refused);
    await expect(r.getSpec("distiller")).rejects.toBe(refused);

    const distiller = r.getStatus().find((s) => s.upstream === "distiller");
    expect(distiller).toMatchObject({
      optional: true,
      cached: false,
      fetched_at: null,
      last_error: "ECONNREFUSED",
    });
  });

  it.each([
    ["a string", "<html>"],
    ["null", null],
  ])("refuses a non-object body (%s)", async (_c, data) => {
    const r = await load();
    http.get.mockResolvedValue({ data });
    await expect(r.getSpec("agent")).rejects.toThrow(/non-object body/);
  });

  it("clears the error once a fetch succeeds again", async () => {
    const r = await load();
    http.get
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ data: SPEC });
    await expect(r.getSpec("agent")).rejects.toThrow("boom");
    await r.getSpec("agent");
    expect(r.getStatus()[0].last_error).toBeNull();
  });

  it("reports every upstream as uncached before any fetch", async () => {
    const r = await load();
    expect(r.getStatus().map((s) => s.upstream)).toEqual([
      "agent",
      "memory",
      "admin",
      "portal",
      "distiller",
    ]);
    expect(r.getStatus().every((s) => !s.cached && !s.last_error)).toBe(true);
  });
});

describe("describeError", () => {
  it.each([
    [
      "an HTTP status",
      { isAxiosError: true, response: { status: 404 } },
      "HTTP 404 from upstream",
    ],
    ["an axios code", { isAxiosError: true, code: "ETIMEDOUT" }, "ETIMEDOUT"],
    [
      "an AggregateError, deduplicated",
      Object.assign(new Error(""), {
        errors: [
          { code: "ECONNREFUSED" },
          { message: "x" },
          { code: "ECONNREFUSED" },
          null,
        ],
      }),
      "ECONNREFUSED; x",
    ],
    [
      "an empty AggregateError",
      Object.assign(new Error("agg"), { errors: [{}] }),
      "agg",
    ],
    ["an Error", new Error("bad"), "bad"],
    ["an Error with no message", new TypeError(""), "TypeError"],
    [
      "a plain axios error without detail",
      { isAxiosError: true },
      "[object Object]",
    ],
    ["a string", "weird", "weird"],
  ])("describes %s", async (_c, err, text) => {
    const r = await load();
    expect(r.describeError(err)).toBe(text);
  });
});
