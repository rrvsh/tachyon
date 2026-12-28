import { it, expect, vi, afterEach } from "vitest";
import { checkUpdates } from "../../src/ui/update";
import { requestRegistry } from "../../src/requests/lifecycle";

afterEach(() => {
  requestRegistry.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["busy", "cancel", "offline", "current", "error"])(
  "does not activate an update while %s",
  async (state) => {
    document.body.innerHTML =
      "<button>check</button><span data-update-status></span>";
    const postMessage = vi.fn();
    const update = vi.fn(async () => {
      if (state === "error") throw Error("network");
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.stubGlobal("navigator", {
      onLine: state !== "offline",
      serviceWorker: {
        getRegistration: async () => ({
          scope: new URL(import.meta.env.BASE_URL, location.href).href,
          update,
          waiting: state === "current" ? null : { postMessage },
        }),
      },
    });
    if (state === "busy")
      requestRegistry.set("x", {
        sessionId: "x",
        assistantMessageId: "a",
        abortController: new AbortController(),
        startedAt: 0,
      });
    await checkUpdates(document.querySelector("button")!);
    expect(postMessage).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(state === "cancel" ? 1 : 0);
    expect(update).toHaveBeenCalledTimes(state === "offline" ? 0 : 1);
    expect(document.querySelector("button")!.disabled).toBe(false);
  },
);
