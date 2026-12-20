// .env first: lib/tracing and lib/config read process.env when they load, so the
// variables must be in place before either is imported (local development only; the
// cluster sets real env vars).
import "dotenv/config";
// Initialize OpenTelemetry before express is imported, so auto-instrumentation can
// patch http/express. No-op unless OTEL is configured (see lib/tracing.ts).
import "./lib/tracing";
import app from "./app";
import { DOCS_PATH, SPEC_TTL_MS, upstreams } from "./lib/config";
import { logger } from "./lib/logger";

const port = process.env.PORT || 3000;

// Must stay below the pod's terminationGracePeriodSeconds minus its preStop sleep
// (chart defaults 30s and 5s), or the kubelet SIGKILLs before this fires.
const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10_000;

const server = app.listen(port, () => {
  logger.info(
    {
      component: "startup",
      port,
      docs_path: DOCS_PATH,
      spec_ttl_ms: SPEC_TTL_MS,
      upstreams: upstreams.map((u) => u.key),
    },
    `apidocs-api-server listening on port ${port}${DOCS_PATH}`,
  );
});

let shuttingDown = false;

/**
 * Stop accepting connections, let in-flight requests finish, then exit 0. If they do
 * not finish within SHUTDOWN_TIMEOUT_MS, exit 1 rather than wait for the SIGKILL.
 * The process is PID 1 in its container (the Dockerfile runs node directly), which is
 * what lets SIGTERM reach this handler at all.
 */
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ component: "shutdown", signal }, "shutting down");

  const timer = setTimeout(() => {
    logger.error(
      { component: "shutdown", timeout_ms: SHUTDOWN_TIMEOUT_MS },
      "forced shutdown after timeout",
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();

  server.close(() => {
    logger.info({ component: "shutdown" }, "http server closed");
    process.exit(0);
  });
  // Keep-alive sockets with no request in flight would otherwise hold close() open.
  server.closeIdleConnections();
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
