import { getMessagesBySession, getOne, putOne, transactPut } from "../data/db";
import type {
  AgentRecord,
  ConnectionRecord,
  MessageRecord,
  SessionRecord,
} from "../data/schema";
import { makeMessage, makeSession, deriveTitle } from "../messages/operations";
import { pathToMessage } from "../messages/tree";
import {
  getConnectionApiKey,
  getSettings,
  setCurrentPointer,
} from "../settings/settings";
import { debugTransport } from "./debug";
import { openAICompatibleTransport } from "./openaiCompatible";
import { openRouterTransport } from "./openrouter";
import { campaignTurn } from "../campaign/turn";
import { isAbort, type Transport, type TransportDelta } from "./transport";

export interface RuntimeRequest {
  sessionId: string;
  assistantMessageId: string;
  abortController: AbortController;
  startedAt: number;
}
export const requestRegistry = new Map<string, RuntimeRequest>();
export type Notify = (message: string, kind?: "error" | "info") => void;

export function isDebugMode(): boolean {
  return new URLSearchParams(location.search).has("debug");
}
export function hasInflight(sessionId: string): boolean {
  return requestRegistry.has(sessionId);
}

export async function finalizeStaleUnfinalizedMessages(): Promise<void> {
  const { snapshot } = await import("../data/db");
  const snap = await snapshot();
  await Promise.all(
    snap.messages
      .filter(
        (m) =>
          m.role === "assistant" &&
          !m.finalized &&
          !requestRegistry.has(m.sessionId),
      )
      .map((m) =>
        putOne("messages", { ...m, finalized: true, updatedAt: Date.now() }),
      ),
  );
}

export async function startRequest(input: {
  sessionId: string | null;
  parentId: string | null;
  text: string;
  notify: Notify;
  transport?: Transport;
  campaign?: boolean;
}): Promise<string> {
  const reservedSessionId = input.sessionId;
  const reserveController = new AbortController();
  if (reservedSessionId) {
    if (requestRegistry.has(reservedSessionId))
      throw new Error("This session already has an inflight request.");
    requestRegistry.set(reservedSessionId, {
      sessionId: reservedSessionId,
      assistantMessageId: "",
      abortController: reserveController,
      startedAt: Date.now(),
    });
  }

  try {
    const debug = isDebugMode();
    const settings = getSettings();
    const agent = settings.selectedAgentId
      ? await getOne<AgentRecord>("agents", settings.selectedAgentId)
      : undefined;
    if (!agent) throw new Error("Select an agent before starting a request.");
    let connection: ConnectionRecord | undefined;
    if (!debug && agent.connectionId) {
      connection = await getOne<ConnectionRecord>(
        "connections",
        agent.connectionId,
      );
      if (!connection)
        throw new Error(
          "The selected connection no longer exists. Edit the agent to choose another connection.",
        );
    }
    if (!debug && !agent.connectionId && !settings.openRouterApiKey)
      throw new Error("OpenRouter API key is required.");

    let session = input.sessionId
      ? await getOne<SessionRecord>("sessions", input.sessionId)
      : undefined;
    if (reservedSessionId && !session)
      requestRegistry.delete(reservedSessionId);
    const creatingSession = !session;

    const existingMessages = session
      ? await getMessagesBySession(session.id)
      : [];
    const parent = input.parentId
      ? existingMessages.find((m) => m.id === input.parentId)
      : null;
    if (input.parentId && !parent)
      throw new Error("Selected parent message is invalid.");

    const requestMessages: MessageRecord[] = [];
    if (!session) {
      session = makeSession(deriveTitle(input.text));
      if (input.campaign) session.campaign = true;
    }
    const sessionId = session.id;
    if (!reservedSessionId && requestRegistry.has(sessionId))
      throw new Error("This session already has an inflight request.");

    let requestParentId = parent?.id ?? null;
    if (input.text.trim()) {
      const user = makeMessage({
        sessionId,
        role: "user",
        content: input.text.trim(),
        parentId: requestParentId,
        finalized: true,
      });
      requestMessages.push(user);
      requestParentId = user.id;
      if (!session.rootMessageId) session.rootMessageId = user.id;
    }
    const assistant = makeMessage({
      sessionId,
      role: "assistant",
      content: "",
      parentId: requestParentId,
      finalized: false,
      createdAt: Date.now() + 1,
    });
    requestMessages.push(assistant);
    if (!session.rootMessageId) session.rootMessageId = assistant.id;
    session.title =
      session.title === "Untitled" ? deriveTitle(input.text) : session.title;
    session.updatedAt = Date.now();

    const path = parent ? pathToMessage(existingMessages, parent.id) : [];
    const contextRecords = [
      ...path,
      ...requestMessages.filter((m) => m.role === "user"),
    ].filter((m) => !m.deletedAt);
    const turns = contextRecords.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    await transactPut({ sessions: [session], messages: requestMessages });
    setCurrentPointer(sessionId, assistant.id);
    if (creatingSession) {
      const params = new URLSearchParams(location.search);
      params.delete("campaign");
      params.set("session", sessionId);
      history.pushState(null, "", "?" + params);
    }

    const abortController = reservedSessionId
      ? reserveController
      : new AbortController();
    requestRegistry.set(sessionId, {
      sessionId,
      assistantMessageId: assistant.id,
      abortController,
      startedAt: Date.now(),
    });
    const transport =
      input.transport ??
      (debug
        ? debugTransport
        : connection
          ? openAICompatibleTransport(connection)
          : openRouterTransport);
    const apiKey = connection
      ? getConnectionApiKey(connection.id)
      : settings.openRouterApiKey;
    const request = {
      agent,
      turns,
      sessionId,
      apiKey,
      signal: abortController.signal,
    };
    const onDelta = async (delta: TransportDelta) => {
      const current = await getOne<MessageRecord>("messages", assistant.id);
      if (!current || current.finalized) return;
      const updated = {
        ...current,
        content: current.content + (delta.content ?? ""),
        reasoning: delta.reasoning
          ? (current.reasoning ?? "") + delta.reasoning
          : current.reasoning,
        reasoningDetails: delta.reasoningDetails?.length
          ? [...(current.reasoningDetails ?? []), ...delta.reasoningDetails]
          : current.reasoningDetails,
        updatedAt: Date.now(),
      };
      await putOne("messages", updated);
      window.dispatchEvent(
        new CustomEvent("app:stream-updated", {
          detail: {
            messageId: assistant.id,
            content: updated.content,
            reasoning: updated.reasoning,
            reasoningDetails: updated.reasoningDetails,
          },
        }),
      );
    };
    const campaign = session.campaign;
    const run = campaign
      ? campaignTurn(transport, request, contextRecords, (content) =>
          onDelta({ content }),
        )
      : transport.stream(request, onDelta);
    void run
      .then((checkpoint) =>
        finalizeRequest(sessionId, assistant.id, checkpoint || undefined),
      )
      .catch(async (error: unknown) => {
        if (!isAbort(error))
          input.notify(
            campaign
              ? "Campaign turn failed. Retry with a model that supports JSON and streaming."
              : error instanceof Error
                ? error.message
                : String(error),
            "error",
          );
        await finalizeRequest(sessionId, assistant.id);
      });
    window.dispatchEvent(new CustomEvent("app:changed"));
    return sessionId;
  } catch (error) {
    if (reservedSessionId) requestRegistry.delete(reservedSessionId);
    throw error;
  }
}

export async function finalizeRequest(
  sessionId: string,
  assistantId: string,
  checkpoint?: MessageRecord["checkpoint"],
): Promise<void> {
  const entry = requestRegistry.get(sessionId);
  if (!entry || entry.assistantMessageId !== assistantId) return;
  try {
    const msg = await getOne<MessageRecord>("messages", assistantId);
    if (msg && !msg.finalized)
      await transactPut({
        messages: [
          {
            ...msg,
            ...(checkpoint && !entry.abortController.signal.aborted
              ? { checkpoint }
              : {}),
            finalized: true,
            updatedAt: Date.now(),
          },
        ],
      });
  } finally {
    requestRegistry.delete(sessionId);
    window.dispatchEvent(new CustomEvent("app:changed"));
  }
}

export function abortRequest(sessionId: string): void {
  const entry = requestRegistry.get(sessionId);
  if (entry) entry.abortController.abort();
}
