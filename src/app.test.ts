import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * The app over a real socket: health (always 200, with per-upstream state),
 * metrics, each upstream spec re-served same-origin (404 unknown, 503 when it
 * cannot be fetched), the multi-spec Swagger UI on its external path with the
 * validator badge off, the bare-path redirect, and the 404 handler.
 */

const http = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("axios", () => ({
  default: {
    get: http.get,
    isAxiosError: (e: unknown) =>
      !!e && typeof e === "object" && "isAxiosError" in e,
  },
}));

const { default: app } = await import("./app");

let server: Server;
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});
beforeEach(() => {
  http.get.mockReset();
});

const hit = (path: string) => fetch(base + path, { redirect: "manual" });

describe("app", () => {
  it("is healthy whatever the upstreams' state, and reports them", async () => {
    const res = await hit("/healthz");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("OK");
    expect(body.upstreams).toHaveLength(5);
  });

  it("serves Prometheus metrics", async () => {
    const res = await hit("/metrics");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
  });

  it("re-serves a known upstream's spec", async () => {
    http.get.mockResolvedValue({ data: { openapi: "3.0.0" } });
    const res = await hit("/v1/api-docs/specs/admin.json");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ openapi: "3.0.0" });
  });

  it("answers 404 for an unknown upstream", async () => {
    const res = await hit("/v1/api-docs/specs/nope.json");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "unknown service",
      service: "nope",
    });
  });

  it("answers 503 with the cause when a spec cannot be fetched", async () => {
    http.get.mockRejectedValue({ isAxiosError: true, code: "ECONNREFUSED" });
    const res = await hit("/v1/api-docs/specs/portal.json");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "spec unavailable",
      service: "portal",
      detail: "ECONNREFUSED",
    });
  });

  it("serves Swagger UI on the external path, one entry per upstream, validator off", async () => {
    const page = await hit("/v1/api-docs/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("bouc.io API documentation");
    expect(page.headers.get("content-security-policy")).toContain(
      "script-src 'self' 'unsafe-inline'",
    );

    const init = await (await hit("/v1/api-docs/swagger-ui-init.js")).text();
    expect(init).toContain('"url": "/v1/api-docs/specs/agent.json"');
    expect(init).toContain('"name": "memory-distiller"');
    expect(init).toContain('"validatorUrl": null');
  });

  it("redirects the bare path to the docs", async () => {
    const res = await hit("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/v1/api-docs");
  });

  it("answers 404 elsewhere", async () => {
    const res = await hit("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found", path: "/nope" });
  });
});
