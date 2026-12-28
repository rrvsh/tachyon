import { it, expect } from "vitest";
import { simulate } from "../../src/campaign/engine";
import { resumeWorld, campaignTurn } from "../../src/campaign/turn";
import { defaultAgent } from "../../src/agents/agents";
import {
  makeMessage,
  copyPathToNewSession,
  editWithSubtree,
} from "../../src/messages/operations";
import { streamChatCompletions } from "../../src/requests/chatCompletions";
import { vi } from "vitest";

const pass = { set: {} };
const actor = {
  id: "porter",
  beliefs: { box: "hall", at: "door" },
  observes: ["box"],
  goals: [{ when: { box: "safe" }, weight: 10 }],
  moves: [
    { when: { at: "door" }, set: { at: "hall" } },
    { when: { at: "hall", box: "hall" }, set: { box: "safe" } },
  ],
};
it("plans multiple steps, advances only on actions and replans after an interruption", () => {
  const initial = simulate(undefined, {
    minutes: 0,
    action: pass,
    actors: [actor],
    discover: { at: "door", box: "hall" },
  }).world;
  const step = simulate(initial, { minutes: 1, action: pass }).world;
  expect(initial.facts.at).toBe("door");
  expect(step.facts.at).toBe("hall");
  expect(simulate(step, { minutes: 1, action: pass }).world.facts.box).toBe(
    "safe",
  );
  const interrupted = simulate(step, {
    minutes: 1,
    events: [{ at: 2, set: { box: "missing" } }],
    action: { when: { box: "hall" }, set: { box: "mine" } },
  });
  expect(interrupted.world.facts.box).toBe("missing");
  expect(interrupted.observations).toContain(
    "Action blocked: prerequisites not met.",
  );
});
it("keeps hidden facts out of beliefs and arbitrates competing writes", () => {
  const compete = (id: string) => ({
    id,
    beliefs: {},
    observes: ["coin"],
    goals: [{ when: { coin: id }, weight: 5 }],
    moves: [{ when: { coin: "table" }, set: { coin: id } }],
  });
  const { world } = simulate(undefined, {
    minutes: 1,
    action: pass,
    discover: { coin: "table", secret: true },
    actors: [compete("a"), compete("b")],
  });
  expect(world.facts.coin).toBe("a");
  expect(world.actors[1].beliefs).toEqual({ coin: "table" });
});
it("keeps oracle answers, rejects malformed rules and executes learned actions", () => {
  const ask = {
    minutes: 0,
    oracle: { key: "rain", percent: 50, no: pass },
    action: pass,
  };
  const { world } = simulate(
    undefined,
    { ...ask, rules: { hide: { set: { hidden: true } } } },
    () => 0,
  );
  expect(
    simulate(world, ask, () => {
      throw Error("reroll");
    }).world.facts.rain,
  ).toBe(true);
  expect(
    simulate(world, { minutes: 1, action: "hide" }).world.facts.hidden,
  ).toBe(true);
  expect(() => simulate(world, { minutes: -1, action: pass })).toThrow();
  expect(() =>
    simulate(world, { minutes: 1, action: { set: { constructor: "bad" } } }),
  ).toThrow();
});
it("resumes only matching visible history, including unchanged session forks", async () => {
  const user = makeMessage({
    sessionId: "session1",
    parentId: null,
    role: "user",
    content: "start",
  });
  const answer = makeMessage({
    sessionId: "session1",
    parentId: user.id,
    role: "assistant",
    content: "Here",
    finalized: true,
  });
  let call = 0;
  answer.checkpoint = await campaignTurn(
    {
      async stream(_, delta) {
        await delta({
          content: call++
            ? "Here"
            : JSON.stringify({ minutes: 2, action: pass }),
        });
      },
    },
    {
      agent: defaultAgent(),
      turns: [{ role: "user", content: "start" }],
      sessionId: "session1",
      signal: new AbortController().signal,
    },
    [user],
    async () => {},
  );
  const path = [user, answer];
  expect(
    (await resumeWorld(copyPathToNewSession(path).messages)).world?.minute,
  ).toBe(2);
  expect((await resumeWorld([answer])).world).toBeUndefined();
  expect(
    (await resumeWorld([{ ...user, content: "different" }, answer])).world,
  ).toBeUndefined();
  expect(
    editWithSubtree(path, answer.id, user.id, "edit").newMessages.every(
      (m) => !m.checkpoint,
    ),
  ).toBe(true);
});
it.each([
  'data: {"choices":[]}\n',
  'data: {"error":"failure"}\n\ndata: [DONE]\n',
  'data: {"choices":[{"finish_reason":"length"}]}\n\ndata: [DONE]\n',
])("rejects incomplete campaign SSE: %s", async (body) => {
  vi.stubGlobal("fetch", async () => new Response(body));
  try {
    await expect(
      streamChatCompletions(
        {
          url: "https://example.org",
          signal: new AbortController().signal,
          errorLabel: "test",
          payload: {},
          requireComplete: true,
        },
        () => {},
      ),
    ).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
