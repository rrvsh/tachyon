import { assertValidAgentConfig, makeAgent } from "../agents/agents";
import {
  makeConnection,
  validateConnectionConfig,
} from "../connections/connections";
import {
  analyzeImport,
  createExport,
  importFile,
  replaceImport,
} from "../data/importExport";
import { getMessagesBySession, getOne, putOne, transactPut } from "../data/db";
import type {
  AgentRecord,
  ConnectionRecord,
  MessageRecord,
  SessionRecord,
} from "../data/schema";
import { copyPathToNewSession, editWithSubtree } from "../messages/operations";
import { latestDescendant, latestLeaf, pathToMessage } from "../messages/tree";
import { abortRequest, hasInflight, startRequest } from "../requests/lifecycle";
import {
  applyFontFamily,
  getSettings,
  saveConnectionApiKey,
  saveSettings,
  setCurrentPointer,
} from "../settings/settings";
import { notify, sessionIdFromUrl, startingCampaign } from "./state";

export async function send(text: string): Promise<boolean> {
  try {
    await startRequest({
      sessionId: sessionIdFromUrl(),
      campaign: startingCampaign(),
      parentId: await currentMessageId(),
      text,
      notify,
    });
    return true;
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
}

async function currentMessageId(): Promise<string | null> {
  const sid = sessionIdFromUrl();
  if (!sid) return null;
  const messages = await getMessagesBySession(sid);
  const { getCurrentPointer } = await import("../settings/settings");
  const pointer = getCurrentPointer(sid);
  return pointer && messages.some((m) => m.id === pointer)
    ? pointer
    : (latestLeaf(messages, sid)?.id ?? null);
}

export function abortViewed(): void {
  const sid = sessionIdFromUrl();
  if (sid) abortRequest(sid);
}
export function viewedHasInflight(): boolean {
  const sid = sessionIdFromUrl();
  return !!sid && hasInflight(sid);
}
export function newCampaign(): void {
  const params = new URLSearchParams(location.search);
  params.delete("session");
  params.set("campaign", "1");
  history.pushState(null, "", "?" + params);
  window.dispatchEvent(new CustomEvent("app:changed"));
}
export function newSession(): void {
  history.pushState(
    null,
    "",
    location.pathname +
      (new URLSearchParams(location.search).has("debug") ? "?debug=1" : ""),
  );
  window.dispatchEvent(new CustomEvent("app:changed"));
}
export function openSession(id: string): void {
  const p = new URLSearchParams(location.search);
  p.delete("campaign");
  p.set("session", id);
  history.pushState(null, "", `?${p.toString()}`);
  window.dispatchEvent(new CustomEvent("app:changed"));
}

export async function archiveSession(
  id: string,
  archived: boolean,
): Promise<void> {
  const s = await getOne<SessionRecord>("sessions", id);
  if (s) await putOne("sessions", { ...s, archived, updatedAt: Date.now() });
}
export async function selectBranch(messageId: string): Promise<void> {
  const msg = await getOne<MessageRecord>("messages", messageId);
  if (!msg) return;
  const all = await getMessagesBySession(msg.sessionId);
  const leaf = latestDescendant(all, msg);
  setCurrentPointer(msg.sessionId, leaf.id);
}

export async function editMessage(
  targetId: string,
  content: string,
  resend = false,
): Promise<void> {
  const sid = sessionIdFromUrl();
  if (!sid) return;
  const messages = await getMessagesBySession(sid);
  const current = (await currentMessageId()) ?? targetId;
  const result = editWithSubtree(messages, current, targetId, content, !resend);
  await transactPut({ messages: result.newMessages });
  setCurrentPointer(sid, result.selectedId);
  if (resend) {
    try {
      await startRequest({
        sessionId: sid,
        parentId: result.selectedId,
        text: "",
        notify,
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), "error");
    }
  }
}

export async function deleteMessage(
  targetId: string,
  deleted: boolean,
): Promise<void> {
  const target = await getOne<MessageRecord>("messages", targetId);
  if (!target) return;
  await putOne("messages", {
    ...target,
    deletedAt: deleted ? Date.now() : undefined,
    updatedAt: Date.now(),
  });
}

export async function forkMessage(
  targetId: string,
  editedContent?: string,
  resend = false,
): Promise<void> {
  const sid = sessionIdFromUrl();
  if (!sid) return;
  const messages = await getMessagesBySession(sid);
  const path = pathToMessage(messages, targetId);
  const {
    session,
    messages: copied,
    idMap,
  } = copyPathToNewSession(
    path,
    editedContent ? { id: targetId, content: editedContent } : undefined,
  );
  if ((await getOne<SessionRecord>("sessions", sid))?.campaign)
    session.campaign = true;
  await transactPut({ sessions: [session], messages: copied });
  openSession(session.id);
  setCurrentPointer(
    session.id,
    idMap.get(targetId) ?? copied.at(-1)?.id ?? null,
  );
  if (resend)
    await startRequest({
      sessionId: session.id,
      parentId: idMap.get(targetId) ?? null,
      text: "",
      notify,
    });
}

export async function regenerate(targetId: string): Promise<void> {
  const target = await getOne<MessageRecord>("messages", targetId);
  if (!target || target.role !== "assistant") return;
  try {
    await startRequest({
      sessionId: target.sessionId,
      parentId: target.parentId,
      text: "",
      notify,
    });
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), "error");
  }
}

export async function saveAgent(form: {
  id?: string;
  name: string;
  model: string;
  systemPrompt: string;
  connectionId?: string | null;
  params: string | Record<string, unknown>;
  archived?: boolean;
}): Promise<boolean> {
  try {
    const params =
      typeof form.params === "string"
        ? form.params.trim()
          ? (JSON.parse(form.params) as Record<string, unknown>)
          : {}
        : form.params;
    const existing = form.id
      ? await getOne<AgentRecord>("agents", form.id)
      : undefined;
    const agent = makeAgent({
      ...existing,
      id: form.id ?? existing?.id,
      name: form.name,
      model: form.model,
      systemPrompt: form.systemPrompt,
      connectionId: form.connectionId ?? null,
      params,
      archived: form.archived ?? existing?.archived ?? false,
    });
    assertValidAgentConfig(agent);
    await putOne("agents", agent);
    return true;
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
}

export async function archiveAgent(
  id: string,
  archived: boolean,
): Promise<void> {
  const a = await getOne<AgentRecord>("agents", id);
  if (a) await putOne("agents", { ...a, archived, updatedAt: Date.now() });
}

export async function duplicateAgent(id: string): Promise<void> {
  const a = await getOne<AgentRecord>("agents", id);
  if (!a) return;
  await putOne(
    "agents",
    makeAgent({
      name: `${a.name} copy`,
      model: a.model,
      systemPrompt: a.systemPrompt,
      connectionId: a.connectionId ?? null,
      params: a.params,
      archived: false,
    }),
  );
}
export async function getAgent(id: string): Promise<AgentRecord | undefined> {
  return getOne<AgentRecord>("agents", id);
}

export async function saveConnection(form: {
  id?: string;
  name: string;
  endpointUrl: string;
  apiKey?: string;
}): Promise<boolean> {
  try {
    const existing = form.id
      ? await getOne<ConnectionRecord>("connections", form.id)
      : undefined;
    const connection = makeConnection({
      ...existing,
      id: form.id ?? existing?.id,
      name: form.name,
      endpointUrl: form.endpointUrl,
    });
    const errors = validateConnectionConfig(connection);
    if (errors.length) throw new Error(errors.join("\n"));
    await putOne("connections", connection);
    if (form.apiKey?.trim()) saveConnectionApiKey(connection.id, form.apiKey);
    return true;
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
}

export async function archiveConnection(
  id: string,
  archived: boolean,
): Promise<void> {
  const connection = await getOne<ConnectionRecord>("connections", id);
  if (connection)
    await putOne("connections", {
      ...connection,
      archived,
      updatedAt: Date.now(),
    });
}

export function forgetConnectionApiKey(id: string): void {
  saveConnectionApiKey(id, "");
}

export function updateSettings(
  openRouterApiKey: string,
  selectedAgentId: string | null,
  fontFamily: string,
  openThinkingByDefault: boolean,
  rightSidebarCollapsed = currentSettings().rightSidebarCollapsed,
): void {
  saveSettings({
    ...currentSettings(),
    openRouterApiKey,
    selectedAgentId,
    fontFamily,
    openThinkingByDefault,
    rightSidebarCollapsed,
  });
  applyFontFamily(fontFamily);
}
export function currentSettings() {
  return getSettings();
}

export async function exportJson(): Promise<void> {
  const data = await createExport();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = `tachyon-export-${data.exportedAt}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}
export async function analyzeImportJsonText(text: string) {
  try {
    return await analyzeImport(JSON.parse(text));
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : String(error),
      quarantineReasons: [],
    };
  }
}

export async function importJsonText(
  text: string,
  resolutions: Record<string, "local" | "incoming" | "skip"> = {},
): Promise<void> {
  const result = await importFile(JSON.parse(text), resolutions);
  notify(`Imported ${result.imported}, quarantined ${result.quarantined}.`);
}

export async function replaceJsonText(text: string): Promise<void> {
  const result = await replaceImport(JSON.parse(text));
  notify(`Replaced local data with ${result.imported} imported records.`);
}
