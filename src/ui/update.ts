import { requestRegistry } from "../requests/lifecycle";

function waitFor(worker: ServiceWorker, state: ServiceWorkerState) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(false), 20000);
    function finish(ok: boolean) {
      clearTimeout(timer);
      worker.removeEventListener("statechange", changed);
      if (ok) resolve();
      else reject(Error("Update unavailable"));
    }
    function changed() {
      if (worker.state === state) finish(true);
      else if (worker.state === "redundant") finish(false);
    }
    worker.addEventListener("statechange", changed);
    changed();
  });
}

export async function checkUpdates(button: HTMLButtonElement) {
  const status = button.parentElement!.querySelector<HTMLElement>(
    "[data-update-status]",
  )!;
  button.disabled = true;
  status.textContent = "Checking…";
  try {
    if (!navigator.onLine) {
      status.textContent = "Reconnect to check for updates.";
      return;
    }
    const base = new URL(import.meta.env.BASE_URL, location.href);
    const registration = await navigator.serviceWorker?.getRegistration(
      base.href,
    );
    if (!registration || registration.scope !== base.href) {
      status.textContent = "Updates unavailable. Reopen the app online.";
      return;
    }
    // Ask the browser to revalidate this deployment, not clear origin-wide caches.
    await registration.update();
    if (registration.installing)
      await waitFor(registration.installing, "installed");
    const next = registration.waiting;
    if (!next) {
      status.textContent = "Tachyon is up to date.";
      return;
    }
    status.textContent =
      "Update ready. Finish active chats and save any edits first.";
    if (
      !button.isConnected ||
      requestRegistry.size ||
      !window.confirm(
        "Update Tachyon and reload? Unsaved edits will be lost. Saved chats stay on this device.",
      )
    )
      return;
    next.postMessage({ type: "SKIP_WAITING" });
    await waitFor(next, "activated");
    if (requestRegistry.size || !button.isConnected) {
      status.textContent = "Update installed. Reload when ready.";
      return;
    }
    location.reload();
  } catch {
    status.textContent =
      "Could not check or install the update. Try again online.";
  } finally {
    button.disabled = false;
  }
}
