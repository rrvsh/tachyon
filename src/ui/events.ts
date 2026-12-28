import {
  abortViewed,
  analyzeImportJsonText,
  archiveAgent,
  archiveConnection,
  archiveSession,
  currentSettings,
  deleteMessage,
  duplicateAgent,
  editMessage,
  exportJson,
  forkMessage,
  forgetConnectionApiKey,
  importJsonText,
  newCampaign,
  newSession,
  openSession,
  regenerate,
  replaceJsonText,
  saveAgent,
  saveConnection,
  selectBranch,
  send,
  updateSettings,
  viewedHasInflight,
} from "../app/actions";
import { clearNotice, loadState, notify, sessionIdFromUrl } from "../app/state";
import { normalizeMessageForDisplay } from "../messages/display";
import { siblings } from "../messages/tree";
import { applyFontFamily } from "../settings/settings";
import {
  fetchRemoteFile,
  overwriteGithubRemote,
  runGithubFullSync,
} from "../sync/github";
import {
  getGithubSyncState,
  saveGithubSyncState,
  updateGithubSyncConfig,
} from "../sync/state";
import {
  draftId,
  clearComposerDraft,
  composerDraftKey,
  writeComposerDraft,
} from "./drafts";

import { reviews } from "./importReview";
import { checkUpdates } from "./update";
async function setImportReview(
  app: HTMLElement,
  text: string,
  source: "manual" | "sync",
): Promise<void> {
  const review = await analyzeImportJsonText(text);
  const { file: _file, ...reviewSummary } = review;
  void _file;
  reviews.set(app, { text, review: reviewSummary });
  app.dataset.importReviewSource = source;
  delete app.dataset.importResolutions;
}

async function refreshSyncImportReview(app: HTMLElement): Promise<void> {
  const syncState = getGithubSyncState();
  if (syncState.status !== "conflict") return;
  const remote = await fetchRemoteFile(syncState.config);
  if (!remote) {
    notify("Remote sync file is missing. Run sync again.", "error");
    return;
  }
  saveGithubSyncState({
    ...getGithubSyncState(),
    remoteSha: remote.sha,
    pendingImportText: null,
    pendingImportReview: null,
    conflictSummary: null,
  });
  await setImportReview(app, remote.text, "sync");
}

function clearImportReview(app: HTMLElement): void {
  reviews.delete(app);
  delete app.dataset.importReviewSource;
  delete app.dataset.importResolutions;
  delete app.dataset.importActionStatus;
}

export function bindEvents(app: HTMLElement): void {
  let composerDraftTimer: number | undefined;
  app.addEventListener(
    "wheel",
    (event) => {
      if (event.deltaY < 0) {
        app.dataset.autoscroll = "false";
        app.dataset.lastUserScrollAt = String(Date.now());
      }
    },
    { capture: true, passive: true },
  );
  app.addEventListener("click", async (event) => {
    const target = event.target as HTMLElement;
    const dismiss = target.getAttribute("data-dismiss-notice");
    if (dismiss) {
      const [kind, index] = dismiss.split(":");
      if ((kind === "error" || kind === "info") && index) {
        target.classList.add("dismissing");
        window.setTimeout(() => clearNotice(Number(index), kind), 180);
      }
      return;
    }
    const rightTab = target.getAttribute("data-right-tab");
    if (rightTab) {
      app.dataset.rightSidebarTab = rightTab;
      if (rightTab === "data") await refreshSyncImportReview(app);
      return refresh();
    }
    if (target.matches("[data-add-param]")) return addExtraParamRow(app);
    const open = target.getAttribute("data-open-session");
    if (target.matches("[data-check-updates]"))
      return checkUpdates(target as HTMLButtonElement);
    if (open || target.matches("[data-new-campaign]")) {
      if (window.matchMedia("(max-width: 800px)").matches)
        app.dataset.rightSidebarCollapsed = "true";
      if (open) return openSession(open);
      return newCampaign();
    }
    if (target.matches('[data-action="new-session"]')) {
      app.dataset.rightSidebarTab = "sessions";
      return newSession();
    }
    if (target.matches('[data-action="export"]')) return void exportJson();
    const archive = target.getAttribute("data-archive-session");
    if (archive) return void archiveSession(archive, true).then(refresh);
    const unarchive = target.getAttribute("data-unarchive-session");
    if (unarchive) return void archiveSession(unarchive, false).then(refresh);
    const agentArchive = target.getAttribute("data-agent-archive");
    if (agentArchive)
      return void archiveAgent(
        agentArchive,
        target.getAttribute("aria-label") !== "Restore agent",
      ).then(refresh);
    const agentDuplicate = target.getAttribute("data-agent-duplicate");
    if (agentDuplicate)
      return void duplicateAgent(agentDuplicate).then(refresh);
    const agentEdit = target.getAttribute("data-agent-edit");
    if (agentEdit) {
      const state = await loadState();
      app.dataset.agentFormMode = "edit";
      app.dataset.agentFormId = agentEdit;
      app.dataset.agentFormConnectionId =
        state.agents.find((agent) => agent.id === agentEdit)?.connectionId ??
        "";
      return refresh();
    }
    if (target.matches("[data-agent-create]")) {
      app.dataset.agentFormMode = "create";
      delete app.dataset.agentFormId;
      app.dataset.agentFormConnectionId = "";
      return refresh();
    }
    if (target.matches("[data-agent-form-cancel]")) {
      delete app.dataset.agentFormMode;
      delete app.dataset.agentFormId;
      delete app.dataset.agentFormConnectionId;
      return refresh();
    }
    const connectionEdit = target.getAttribute("data-connection-edit");
    if (connectionEdit) {
      app.dataset.connectionFormMode = "edit";
      app.dataset.connectionFormId = connectionEdit;
      return refresh();
    }
    if (target.matches("[data-connection-create]")) {
      app.dataset.connectionFormMode = "create";
      delete app.dataset.connectionFormId;
      return refresh();
    }
    if (target.matches("[data-connection-form-cancel]")) {
      delete app.dataset.connectionFormMode;
      delete app.dataset.connectionFormId;
      return refresh();
    }
    const connectionArchive = target.getAttribute("data-connection-archive");
    if (connectionArchive)
      return void archiveConnection(
        connectionArchive,
        target.getAttribute("aria-label") !== "Restore connection",
      ).then(refresh);
    const forgetKey = target.getAttribute("data-connection-forget-key");
    if (forgetKey) {
      forgetConnectionApiKey(forgetKey);
      return refresh();
    }
    if (target.matches("[data-sync-now]")) {
      app.dataset.importActionStatus = "syncing";
      refresh();
      const state = await runGithubFullSync();
      if (state.status === "not configured")
        notify("Configure GitHub repository and token first.", "error");
      if (state.status === "conflict") await refreshSyncImportReview(app);
      else if (app.dataset.importReviewSource === "sync")
        clearImportReview(app);
      delete app.dataset.importActionStatus;
      return refresh();
    }
    if (target.matches("[data-refresh-import-review]")) {
      await refreshSyncImportReview(app);
      return refresh();
    }
    const importResolutionButton = target.closest<HTMLElement>(
      "[data-import-conflict][data-import-resolution]",
    );
    const conflictKey = importResolutionButton?.getAttribute(
      "data-import-conflict",
    );
    const resolution = importResolutionButton?.getAttribute(
      "data-import-resolution",
    );
    if (conflictKey && resolution) {
      let resolutions: Record<string, string> = {};
      try {
        resolutions = app.dataset.importResolutions
          ? (JSON.parse(app.dataset.importResolutions) as Record<
              string,
              string
            >)
          : {};
      } catch {
        resolutions = {};
      }
      resolutions[conflictKey] = resolution;
      app.dataset.importResolutions = JSON.stringify(resolutions);
      return refresh();
    }
    if (target.matches("[data-sync-reset-remote]")) {
      app.dataset.importActionStatus = "resetting-remote";
      refresh();
      const current = getGithubSyncState();
      if (!current.config.repository.trim() || !current.config.token.trim()) {
        notify("Configure GitHub repository and token first.", "error");
        delete app.dataset.importActionStatus;
        return refresh();
      }
      const state = await overwriteGithubRemote();
      if (state.status === "error")
        notify(state.error ?? "Sync failed.", "error");
      else notify("Remote reset to local data.");
      clearImportReview(app);
      return refresh();
    }
    if (target.matches("[data-sync-overwrite]")) {
      app.dataset.importActionStatus = "merging";
      refresh();
      await overwriteGithubRemote();
      clearImportReview(app);
      return refresh();
    }
    if (target.matches("[data-import-merge]")) {
      const syncReview = app.dataset.importReviewSource === "sync";
      const syncState = getGithubSyncState();
      let text = reviews.get(app)?.text ?? syncState.pendingImportText;
      if (syncReview) {
        const remote = await fetchRemoteFile(syncState.config);
        if (!remote) {
          notify(
            "Remote sync file changed or disappeared. Run sync again.",
            "error",
          );
          return refresh();
        }
        text = remote.text;
        saveGithubSyncState({
          ...getGithubSyncState(),
          remoteSha: remote.sha,
          pendingImportText: remote.text,
          pendingImportReview: null,
          conflictSummary: null,
        });
      }
      const resolutions = app.dataset.importResolutions
        ? (JSON.parse(app.dataset.importResolutions) as Record<
            string,
            "local" | "incoming" | "skip"
          >)
        : {};
      if (text) {
        const currentReview = await analyzeImportJsonText(text);
        const storedReview = reviews.get(app)?.review;
        if (
          JSON.stringify(currentReview.summary) !==
            JSON.stringify(storedReview?.summary) ||
          JSON.stringify(currentReview.records) !==
            JSON.stringify(storedReview?.records)
        ) {
          await setImportReview(app, text, syncReview ? "sync" : "manual");
          notify(
            "Import changed since review. Choose decisions against the updated diff.",
            "error",
          );
          return refresh();
        }
        app.dataset.importActionStatus = "merging";
        refresh();
        await importJsonText(text, resolutions);
      }
      if (syncReview) {
        const state = await overwriteGithubRemote();
        if (state.status === "error")
          notify(state.error ?? "Sync failed.", "error");
      }
      app.dataset.importActionStatus = "merged";
      refresh();
      window.setTimeout(() => {
        clearImportReview(app);
        refresh();
      }, 700);
      return;
    }
    if (target.matches("[data-import-replace]")) {
      const syncReview = app.dataset.importReviewSource === "sync";
      const syncState = getGithubSyncState();
      let text = reviews.get(app)?.text ?? syncState.pendingImportText;
      if (syncReview) {
        const remote = await fetchRemoteFile(syncState.config);
        if (!remote) {
          notify(
            "Remote sync file changed or disappeared. Run sync again.",
            "error",
          );
          return refresh();
        }
        text = remote.text;
        saveGithubSyncState({
          ...getGithubSyncState(),
          remoteSha: remote.sha,
          pendingImportText: remote.text,
          pendingImportReview: null,
          conflictSummary: null,
        });
      }
      if (text) {
        const currentReview = await analyzeImportJsonText(text);
        const storedReview = reviews.get(app)?.review;
        if (
          JSON.stringify(currentReview.summary) !==
            JSON.stringify(storedReview?.summary) ||
          JSON.stringify(currentReview.records) !==
            JSON.stringify(storedReview?.records)
        ) {
          await setImportReview(app, text, syncReview ? "sync" : "manual");
          notify(
            "Import changed since review. Check the updated replace impact first.",
            "error",
          );
          return refresh();
        }
        app.dataset.importActionStatus = "replacing";
        refresh();
        await replaceJsonText(text);
      }
      clearImportReview(app);
      if (syncReview)
        saveGithubSyncState({
          ...getGithubSyncState(),
          status: "synced",
          dirtySince: null,
          conflictSummary: null,
          pendingImportText: null,
          pendingImportReview: null,
          lastSync: Date.now(),
        });
      return refresh();
    }
    if (target.matches("[data-copy-conversation]"))
      return void copyConversationText(target);
    if (target.matches("[data-back-to-top]")) {
      const conversation = app.querySelector<HTMLElement>(".conversation");
      app.dataset.autoscroll = "false";
      app.dataset.lastUserScrollAt = String(Date.now());
      if (conversation) conversation.scrollTop = 0;
      return;
    }
    const copy = target.getAttribute("data-copy");
    if (copy) return void copyMessageText(copy, target);
    const edit = target.getAttribute("data-edit");
    if (edit) {
      const state = await loadState();
      const message = state.messages.find((m) => m.id === edit);
      const content = target
        .closest<HTMLElement>(".message-card")
        ?.querySelector<HTMLElement>("[data-message-content]");
      app.dataset.editingMessageId = edit;
      app.dataset.editingDraft = message?.content ?? "";
      app.dataset.editingHeight = String(
        Math.max(48, Math.ceil(content?.getBoundingClientRect().height ?? 128)),
      );
      return refresh();
    }
    const cancelEdit = target.hasAttribute("data-cancel-edit");
    if (cancelEdit) {
      clearEditing(app);
      return refresh();
    }
    const saveEdit = target.getAttribute("data-save-edit");
    const saveResend = target.getAttribute("data-save-resend");
    if (saveEdit || saveResend) {
      const id = saveEdit || saveResend!;
      const textarea = app.querySelector<HTMLTextAreaElement>(
        `[data-edit-textarea="${CSS.escape(id)}"]`,
      );
      await editMessage(
        id,
        textarea?.value ?? app.dataset.editingDraft ?? "",
        !!saveResend,
      );
      clearEditing(app);
      return refresh();
    }
    const fork = target.getAttribute("data-fork");
    if (fork) return void forkMessage(fork).then(refresh);
    const del = target.getAttribute("data-delete");
    if (del) return void deleteMessage(del, true).then(refresh);
    const restore = target.getAttribute("data-restore");
    if (restore) return void deleteMessage(restore, false).then(refresh);
    const regen = target.getAttribute("data-regenerate");
    if (regen) return void regenerate(regen).then(refresh);
    const prev = target.getAttribute("data-branch-prev");
    const next = target.getAttribute("data-branch-next");
    if (prev || next) {
      const state = await loadState();
      const current = state.messages.find((m) => m.id === (prev || next));
      if (!current) return;
      const sibs = siblings(state.messages, current);
      const idx = sibs.findIndex((s) => s.id === current.id);
      const selected = sibs[idx + (prev ? -1 : 1)];
      if (!selected) return;
      preserveVariantScroll(app, target, selected.id, event);
      await selectBranch(selected.id);
      return refresh();
    }
  });
  app.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if (form.matches("[data-compose]")) {
      const sessionId = draftId(sessionIdFromUrl());
      if (viewedHasInflight()) abortViewed();
      else {
        const sent = await send(
          new FormData(form).get("message")?.toString() ?? "",
        );
        if (sent) {
          window.clearTimeout(composerDraftTimer);
          clearComposerDraft(sessionId);
          delete app.dataset.composerDraftKey;
          delete app.dataset.composerDraft;
          (form.querySelector("textarea") as HTMLTextAreaElement).value = "";
        }
      }
      refresh();
    }
    if (form.matches("[data-agent-form]")) {
      const fd = new FormData(form);
      const saved = await saveAgent({
        id: String(fd.get("id") || "") || undefined,
        name: String(fd.get("name") ?? ""),
        model: String(fd.get("model") ?? ""),
        systemPrompt: String(fd.get("systemPrompt") ?? ""),
        connectionId: String(fd.get("connectionId") || "") || null,
        params: collectParams(form),
      });
      if (saved) {
        delete app.dataset.agentFormMode;
        delete app.dataset.agentFormId;
        delete app.dataset.agentFormConnectionId;
      }
      refresh();
    }
    if (form.matches("[data-connection-form]")) {
      const fd = new FormData(form);
      const saved = await saveConnection({
        id: String(fd.get("id") || "") || undefined,
        name: String(fd.get("name") ?? ""),
        endpointUrl: String(fd.get("endpointUrl") ?? ""),
        apiKey: String(fd.get("apiKey") ?? ""),
      });
      if (saved) {
        delete app.dataset.connectionFormMode;
        delete app.dataset.connectionFormId;
      }
      refresh();
    }
  });
  app.addEventListener("keydown", async (event) => {
    const target = event.target as HTMLElement;
    if (!(event.ctrlKey || event.metaKey) || event.key !== "Enter") return;
    if (target.matches("[data-edit-textarea]")) {
      event.preventDefault();
      const id = (target as HTMLTextAreaElement).dataset.editTextarea;
      if (!id) return;
      const selector = event.shiftKey ? "data-save-resend" : "data-save-edit";
      app
        .querySelector<HTMLElement>(`[${selector}="${CSS.escape(id)}"]`)
        ?.click();
      return;
    }
    if (target.matches(".composer textarea")) {
      event.preventDefault();
      target.closest<HTMLFormElement>("form")?.requestSubmit();
    }
  });
  app.addEventListener("input", (event) => {
    const target = event.target as HTMLElement;
    if (target.matches("[data-edit-textarea]")) {
      app.dataset.editingDraft = (target as HTMLTextAreaElement).value;
    }
    if (target.matches(".composer textarea")) {
      const sessionId = draftId(sessionIdFromUrl());
      const draft = (target as HTMLTextAreaElement).value;
      app.dataset.composerDraftKey = composerDraftKey(sessionId);
      app.dataset.composerDraft = draft;
      // Blank chat and campaign drafts can switch before a shared debounce fires.
      if (!sessionIdFromUrl()) {
        writeComposerDraft(sessionId, draft);
        return;
      }
      window.clearTimeout(composerDraftTimer);
      composerDraftTimer = window.setTimeout(
        () => writeComposerDraft(sessionId, draft),
        100,
      );
    }
    previewFontChange(target);
  });
  app.addEventListener("change", async (event) => {
    const target = event.target as HTMLElement;
    if (target.matches("[data-agent-connection]")) {
      app.dataset.agentFormConnectionId = (target as HTMLSelectElement).value;
      refresh();
      return;
    }
    if (target.matches("[data-composer-agent]")) {
      const settings = currentSettings();
      updateSettings(
        settings.openRouterApiKey,
        (target as HTMLSelectElement).value || null,
        settings.fontFamily,
        settings.openThinkingByDefault,
        settings.rightSidebarCollapsed,
      );
      refresh();
      return;
    }
    if (target.matches("[data-open-thinking-default]")) {
      const settings = currentSettings();
      updateSettings(
        settings.openRouterApiKey,
        settings.selectedAgentId,
        settings.fontFamily,
        (target as HTMLSelectElement).value === "open",
        settings.rightSidebarCollapsed,
      );
      refresh();
      return;
    }
    if (target.matches('[data-action="import"]')) {
      const input = target as HTMLInputElement;
      if (input.files?.[0]) {
        const text = await input.files[0].text();
        await setImportReview(app, text, "manual");
        app.dataset.rightSidebarTab = "data";
        refresh();
      }
    }
    previewFontChange(target);
  });
  app.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const rightSidebarToggle = target.closest<HTMLElement>(
      "[data-toggle-right-sidebar]",
    );
    if (rightSidebarToggle) {
      const settings = currentSettings();
      const collapsed = !(app.dataset.rightSidebarCollapsed !== "false");
      updateSettings(
        settings.openRouterApiKey,
        settings.selectedAgentId,
        settings.fontFamily,
        settings.openThinkingByDefault,
        collapsed,
      );
      animateRightSidebarToggle(app, rightSidebarToggle, collapsed);
      return;
    }
    if (target.matches("[data-save-settings]")) {
      const root = target.closest("dialog") ?? app;
      const api = (
        root.querySelector("[data-setting-api-key]") as HTMLInputElement
      ).value;
      const font = (
        root.querySelector("[data-setting-font]") as HTMLSelectElement
      ).value;
      const settings = currentSettings();
      const syncRepository =
        (root.querySelector("[data-sync-repository]") as HTMLInputElement)
          ?.value ?? "";
      const syncToken =
        (root.querySelector("[data-sync-token]") as HTMLInputElement)?.value ??
        "";
      const autosync =
        ((root.querySelector("[data-sync-autosync]") as HTMLSelectElement)
          ?.value as "off" | "30s") ?? "off";
      if (autosync === "30s" && (!syncRepository.trim() || !syncToken.trim())) {
        notify(
          "GitHub repository and token are required for autosync.",
          "error",
        );
        return;
      }
      updateSettings(
        api,
        settings.selectedAgentId,
        font,
        settings.openThinkingByDefault,
        settings.rightSidebarCollapsed,
      );
      updateGithubSyncConfig({
        repository: syncRepository,
        branch:
          (root.querySelector("[data-sync-branch]") as HTMLInputElement)
            ?.value ?? "",
        path:
          (root.querySelector("[data-sync-path]") as HTMLInputElement)?.value ??
          "",
        autosync,
        token: syncToken,
      });
      if (root instanceof HTMLDialogElement)
        root.dataset.settingsSaved = "true";
      flashSaved(target);
    }
  });
}

function animateRightSidebarToggle(
  app: HTMLElement,
  button: HTMLElement,
  collapsed: boolean,
): void {
  const shell = app.querySelector<HTMLElement>(".app-shell");
  const sidebar = app.querySelector<HTMLElement>(".right-sidebar");
  const backdrop = app.querySelector<HTMLElement>(".mobile-sidebar-backdrop");
  const icon = app.querySelector<HTMLElement>(
    "[data-right-sidebar-toggle-icon]",
  );
  const label = collapsed ? "expand right sidebar" : "collapse right sidebar";

  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  icon?.classList.toggle("collapsed", collapsed);
  sidebar?.setAttribute("aria-hidden", String(collapsed));
  if (!collapsed) {
    sidebar?.removeAttribute("inert");
    backdrop?.removeAttribute("hidden");
  }
  shell?.classList.toggle("right-sidebar-collapsed", collapsed);
  sidebar?.classList.toggle("collapsed", collapsed);
  app.dataset.rightSidebarCollapsed = String(collapsed);

  window.setTimeout(() => {
    if (collapsed) {
      sidebar?.setAttribute("inert", "");
      backdrop?.setAttribute("hidden", "");
    }
  }, 180);
}

function preserveVariantScroll(
  app: HTMLElement,
  target: HTMLElement,
  nextMessageId: string,
  event: MouseEvent,
): void {
  const row = target.closest<HTMLElement>("[data-message-id]");
  if (!row) return;
  const rect = row.getBoundingClientRect();
  app.dataset.preserveScrollMessageId = nextMessageId;
  app.dataset.preserveScrollViewportY = String(event.clientY);
  app.dataset.preserveScrollOffsetY = String(event.clientY - rect.top);
}

function clearEditing(app: HTMLElement): void {
  delete app.dataset.editingMessageId;
  delete app.dataset.editingDraft;
  delete app.dataset.editingHeight;
}

async function copyMessageText(id: string, target: HTMLElement): Promise<void> {
  const state = await loadState();
  const message = state.messages.find((m) => m.id === id);
  if (!message) return;
  await writeClipboard(normalizeMessageForDisplay(message).visibleContent);
  flashCopied(target);
}

async function copyConversationText(target: HTMLElement): Promise<void> {
  const state = await loadState();
  const messages = state.visible.filter((m) => !m.deletedAt);
  const body = messages
    .map((message) => {
      const content = normalizeMessageForDisplay(message).visibleContent.trim();
      return `${message.role}:\n${content}`;
    })
    .join("\n\n");
  const metadata = [
    `session: ${state.session?.id ?? "new session"}`,
    `copied: ${new Date().toISOString()}`,
  ].join("\n");
  await writeClipboard(`${metadata}\n\n${body}`.trimEnd());
  flashCopied(target);
}

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
}

function flashCopied(target: HTMLElement): void {
  flashButtonText(target, "copied!");
}

function flashSaved(target: HTMLElement): void {
  flashButtonText(target, "saved!");
}

function flashButtonText(target: HTMLElement, text: string): void {
  const previous = target.textContent ?? "";
  const previousLabel = target.getAttribute("aria-label");
  target.textContent = text;
  target.setAttribute("aria-label", text);
  window.setTimeout(() => {
    target.textContent = previous;
    if (previousLabel) target.setAttribute("aria-label", previousLabel);
  }, 900);
}

function previewFontChange(target: HTMLElement): void {
  if (!target.matches("[data-setting-font]")) return;
  const dialog = target.closest<HTMLDialogElement>("#settings-dialog");
  if (dialog) dialog.dataset.settingsSaved = "false";
  applyFontFamily((target as HTMLSelectElement).value);
}

function resetSettingsDialog(dialog: HTMLDialogElement): void {
  const settings = currentSettings();
  const api = dialog.querySelector(
    "[data-setting-api-key]",
  ) as HTMLInputElement;
  const font = dialog.querySelector("[data-setting-font]") as HTMLSelectElement;
  api.value = settings.openRouterApiKey;
  font.value = settings.fontFamily;
  applyFontFamily(settings.fontFamily);
}

function openDialog(id: string): void {
  const dialog = document.getElementById(id) as HTMLDialogElement | null;
  if (!dialog || dialog.open) return;
  if (id === "settings-dialog") dialog.dataset.settingsSaved = "true";
  dialog.showModal();
}

function addExtraParamRow(
  root: ParentNode,
  key = "",
  value = "",
): HTMLDivElement | null {
  const list = root.querySelector("[data-extra-param-list]");
  if (!list) return null;
  const row = document.createElement("div");
  row.className = "extra-param-row";
  row.innerHTML = `<input name="extraParamKey" placeholder="key"><input name="extraParamValue" placeholder="value or JSON"><button class="icon-button" type="button" aria-label="Remove field" title="Remove field">×</button>`;
  const [keyInput, valueInput] = row.querySelectorAll("input");
  keyInput.value = key;
  valueInput.value = value;
  row.querySelector("button")?.addEventListener("click", () => row.remove());
  list.append(row);
  return row;
}

function populateAgentForm(target: HTMLElement): void {
  const row = target.closest<HTMLElement>("[data-agent-id]");
  const form = document.querySelector(
    "[data-agent-form]",
  ) as HTMLFormElement | null;
  if (!row || !form) return;
  const params = JSON.parse(row.dataset.agentParams || "{}") as Record<
    string,
    unknown
  >;
  form.reset();
  (form.elements.namedItem("id") as HTMLInputElement).value =
    row.dataset.agentId ?? "";
  (form.elements.namedItem("name") as HTMLInputElement).value =
    row.dataset.agentName ?? "";
  (form.elements.namedItem("model") as HTMLInputElement).value =
    row.dataset.agentModel ?? "";
  (form.elements.namedItem("systemPrompt") as HTMLTextAreaElement).value =
    row.dataset.agentSystemPrompt ?? "";
  const connection = form.elements.namedItem(
    "connectionId",
  ) as HTMLSelectElement;
  if (connection) connection.value = row.dataset.agentConnectionId ?? "";
  const commonKeys = new Set<string>();
  form
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-param-path]")
    .forEach((input) => {
      const key = input.dataset.paramPath!;
      commonKeys.add(key.split(".")[0]);
      input.value = stringifyParam(readPath(params, key));
    });
  const list = form.querySelector("[data-extra-param-list]");
  if (list) list.textContent = "";
  for (const [key, value] of Object.entries(params)) {
    if (!commonKeys.has(key))
      addExtraParamRow(form, key, stringifyParam(value));
  }
}

function collectParams(form: HTMLFormElement): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  form
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-param-path]")
    .forEach((input) => {
      if (!input.value.trim()) return;
      writePath(
        params,
        input.dataset.paramPath!,
        parseParam(input.value, input.type),
      );
    });
  const keys = Array.from(
    form.querySelectorAll<HTMLInputElement>('input[name="extraParamKey"]'),
  );
  const values = Array.from(
    form.querySelectorAll<HTMLInputElement>('input[name="extraParamValue"]'),
  );
  keys.forEach((keyInput, index) => {
    const key = keyInput.value.trim();
    const value = values[index]?.value.trim();
    if (key && value) params[key] = parseParam(value, "text");
  });
  return params;
}

function readPath(source: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((current, part) => {
    if (typeof current !== "object" || current === null) return undefined;
    return (current as Record<string, unknown>)[part];
  }, source);
}

function writePath(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const parts = path.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts.at(-1)!] = value;
}

function parseParam(value: string, type: string): unknown {
  const trimmed = value.trim();
  if (type === "number") return Number(trimmed);
  if (["true", "false"].includes(trimmed)) return trimmed === "true";
  if (trimmed === "null") return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("["))
    return JSON.parse(trimmed) as unknown;
  return trimmed;
}

function stringifyParam(value: unknown): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function refresh(): void {
  window.dispatchEvent(new CustomEvent("app:changed"));
}
