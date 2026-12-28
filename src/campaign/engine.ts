import { z } from "zod";

const id = z
  .string()
  .regex(/^[a-z][a-z0-9_.]{0,63}$/)
  .refine((k) => !(k in Object.prototype));
const text = z.string().max(1500);
const values = z
  .record(id, z.union([text, z.boolean(), z.int().min(-1e9).max(1e9)]))
  .refine((v) => Object.keys(v).length <= 256);
type Values = z.infer<typeof values>;
const effect = z.strictObject({
  when: values.default({}),
  set: values,
  public: text.default(""),
});
const actor = z.strictObject({
  id,
  beliefs: values,
  observes: z.array(id).max(32),
  goals: z
    .array(z.strictObject({ when: values, weight: z.int().min(-100).max(100) }))
    .max(8),
  moves: z.array(effect).max(8),
});
const time = z.int().min(0).max(1e9);
const event = effect.extend({ at: time });
const worldSchema = z.strictObject({
  minute: time,
  facts: values,
  actors: z.array(actor).max(24),
  events: z.array(event).max(64),
  rules: z.record(id, effect).refine((r) => Object.keys(r).length <= 64),
});
export const checkpointSchema = z.strictObject({
  version: z.literal(1),
  history: z.string().regex(/^[a-f0-9]{64}$/),
  world: worldSchema,
});
export type Checkpoint = z.infer<typeof checkpointSchema>;
type World = z.infer<typeof worldSchema>;
type Actor = z.infer<typeof actor>;
const check = z.strictObject({
  bonus: z.int().min(-50).max(50),
  dc: z.int().min(1).max(60),
  failure: effect,
});
const oracle = z.strictObject({
  key: id,
  percent: z.int().min(0).max(100),
  no: effect,
});
const proposal = z.strictObject({
  minutes: z.int().min(0).max(1440),
  start: time.optional(),
  discover: values.optional(),
  actors: z.array(actor).max(24).optional(),
  rules: z.record(id, effect).optional(),
  events: z.array(event).max(64).optional(),
  action: z.union([id, effect]),
  check: check.optional(),
  oracle: oracle.optional(),
});

function matches(facts: Values, when: Values) {
  return Object.entries(when).every(
    ([k, v]) => Object.hasOwn(facts, k) && facts[k] === v,
  );
}

// Search perceived states, never global truth. A shorter plan wins ties. Only
// the first move is executed; every actor replans after observing the next tick.
function choose(a: Actor, facts: Values) {
  for (const k of a.observes)
    if (Object.hasOwn(facts, k)) a.beliefs[k] = facts[k];
  const queue: {
    state: Values;
    depth: number;
    first?: z.infer<typeof effect>;
  }[] = [{ state: a.beliefs, depth: 0 }];
  let best = queue[0],
    utility = -Infinity;
  const seen = new Set<string>();
  for (const candidate of queue) {
    const { state, depth, first } = candidate;
    const score = a.goals.reduce(
      (v, g) => v + (matches(state, g.when) ? g.weight : 0),
      -depth,
    );
    if (score > utility) {
      best = candidate;
      utility = score;
    }
    if (depth === 5 || queue.length >= 128) continue;
    for (const move of a.moves) {
      if (!matches(state, move.when)) continue;
      const next = { ...state, ...move.set };
      const signature = JSON.stringify(next);
      if (seen.has(signature)) continue;
      seen.add(signature);
      queue.push({ state: next, depth: depth + 1, first: first ?? move });
      if (queue.length >= 128) break;
    }
  }
  return best.first;
}

export function simulate(
  prior: World | undefined,
  raw: unknown,
  random = Math.random,
) {
  const p = proposal.parse(raw);
  if ((prior && p.start !== undefined) || (p.check && p.oracle))
    throw Error("Invalid turn");
  const w: World = prior
    ? structuredClone(prior)
    : { minute: p.start ?? 0, facts: {}, actors: [], rules: {}, events: [] };
  for (const [k, v] of Object.entries(p.discover ?? {})) {
    if (Object.hasOwn(w.facts, k) && w.facts[k] !== v)
      throw Error("Contradictory fact");
    w.facts[k] = v;
  }
  for (const a of p.actors ?? []) {
    if (w.actors.some((other) => other.id === a.id))
      throw Error("Duplicate actor");
    w.actors.push(a);
  }
  for (const [k, v] of Object.entries(p.rules ?? {})) {
    if (Object.hasOwn(w.rules, k)) throw Error("Duplicate rule");
    w.rules[k] = v;
  }
  for (const e of p.events ?? []) {
    if (e.at <= w.minute) throw Error("Past event");
    w.events.push(e);
  }
  worldSchema.parse(w);
  const action = typeof p.action === "string" ? w.rules[p.action] : p.action;
  if (!action) throw Error("Unknown rule");
  const observations: string[] = [];
  const apply = (e: z.infer<typeof effect>) => {
    if (!matches(w.facts, e.when)) return false;
    Object.assign(w.facts, e.set);
    if (e.public) observations.push(e.public);
    return true;
  };
  const allowed = matches(w.facts, action.when);
  // Idle stretches jump directly to the next scheduled change. Bound busy
  // scenes rather than freezing a phone or silently skipping active actors.
  const end = w.minute + p.minutes;
  let budget = 1024;
  while (w.minute < end) {
    w.minute++;
    for (const e of w.events) if (e.at === w.minute) apply(e);
    w.events = w.events.filter((e) => e.at > w.minute);
    const choices = w.actors.map((a) => choose(a, w.facts));
    const claimed = new Set<string>();
    let changed = false;
    choices.forEach((move, i) => {
      if (!move) return;
      const keys = Object.keys(move.set);
      if (keys.some((k) => claimed.has(k))) return;
      const a = w.actors[i];
      if (apply(move)) {
        Object.assign(a.beliefs, move.set);
        keys.forEach((k) => claimed.add(k));
      } else {
        // A failed attempt invalidates the assumption without disclosing the truth.
        for (const k of Object.keys(move.when))
          if (w.facts[k] !== move.when[k]) delete a.beliefs[k];
      }
      changed = true;
    });
    if (!changed) w.minute = Math.min(end, ...w.events.map((e) => e.at - 1));
    budget -= w.actors.length;
    if (budget < 0) throw Error("Simulation budget exceeded");
  }
  if (!allowed || !matches(w.facts, action.when))
    observations.push("Action blocked: prerequisites not met.");
  else {
    let outcome = action;
    if (p.check) {
      const die = 1 + Math.floor(random() * 20);
      const success = die + p.check.bonus >= p.check.dc;
      observations.push(
        `d20 ${die} + ${p.check.bonus} vs ${p.check.dc}: ${success ? "success" : "failure"}`,
      );
      if (!success) outcome = p.check.failure;
    }
    if (p.oracle) {
      const { key, percent, no } = p.oracle;
      if (!Object.hasOwn(w.facts, key)) w.facts[key] = random() * 100 < percent;
      if (typeof w.facts[key] !== "boolean") throw Error("Not an oracle fact");
      if (!w.facts[key]) outcome = no;
    }
    if (!apply(outcome)) observations.push("Outcome blocked.");
  }
  return { world: worldSchema.parse(w), observations };
}
