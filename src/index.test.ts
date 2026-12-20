import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The entrypoint listens on PORT and closes the server on SIGTERM/SIGINT,
 * exiting 0 once it has closed, or 1 if it has not closed within the timeout.
 */

const boot = vi.hoisted(() => ({
  listen: vi.fn(),
  close: vi.fn(),
  closeIdle: vi.fn(),
}));

vi.mock("./lib/tracing", () => ({}));
vi.mock("./app", () => ({ default: { listen: boot.listen } }));

let signals: Record<string, () => void>;
let exit: ReturnType<typeof vi.spyOn>;
const savedPort = process.env.PORT;

beforeEach(() => {
  vi.resetModules();
  boot.close.mockReset().mockImplementation((cb: () => void) => cb());
  boot.closeIdle.mockReset();
  boot.listen.mockReset().mockImplementation((_port, cb: () => void) => {
    cb();
    return { close: boot.close, closeIdleConnections: boot.closeIdle };
  });
  signals = {};
  vi.spyOn(process, "on").mockImplementation(((
    event: string,
    fn: () => void,
  ) => {
    signals[event] = fn;
    return process;
  }) as typeof process.on);
  exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (savedPort === undefined) delete process.env.PORT;
  else process.env.PORT = savedPort;
});

describe("index", () => {
  it("listens on PORT", async () => {
    process.env.PORT = "4321";
    await import("./index");
    expect(boot.listen).toHaveBeenCalledWith("4321", expect.any(Function));
  });

  it.each(["SIGTERM", "SIGINT"])(
    "closes the server and exits 0 on %s",
    async (signal) => {
      await import("./index");
      expect(exit).not.toHaveBeenCalled();
      signals[signal]();
      expect(boot.close).toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(0);
    },
  );

  it("closes idle keep-alive connections so close() is not held open", async () => {
    await import("./index");
    signals.SIGTERM();
    expect(boot.closeIdle).toHaveBeenCalled();
  });

  it("handles only the first signal", async () => {
    await import("./index");
    signals.SIGTERM();
    signals.SIGINT();
    expect(boot.close).toHaveBeenCalledTimes(1);
  });

  it("exits 1 when the server has not closed within the timeout", async () => {
    vi.useFakeTimers();
    boot.close.mockImplementation(() => undefined); // never closes
    await import("./index");
    signals.SIGTERM();
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
