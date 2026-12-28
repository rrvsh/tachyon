# Campaigns

Choose **campaigns → new campaign** and describe a setting or a character in chat. Use the same agent picker, system prompt, connection, model and parameters as in a normal session. **New chat** returns to ordinary sessions. A campaign is saved on its first send.

A campaign turn makes two streamed Chat Completions requests. Both use the selected agent and can incur charges. The first request needs a model that follows a strict JSON format. The second produces the reply. Models that force a different response format, truncate the plan, or omit the stream completion signal can fail. Retry a failed turn using redo. Use a different model if necessary.

The selected provider receives the private world during planning, including when you change agents. The narrator gets the conversation and public observations, not the planning transcript. The model still decides which observations are public. Checkpoints are not encrypted or secret from someone who has your local data, exports or synced files.

## What the engine does

A campaign starts with no authored scenario. The planner translates the setting and intent into facts, reusable conditional effects, actors, deadlines and an attempted action. TypeScript validates these as data, never executable code. It resolves checks and stable yes/no questions, advances fictional minutes, and tests prerequisites again at completion. Reading a chat or leaving it open does not advance time.

Each actor searches its own beliefs and observable facts, scoring satisfied goals minus time spent. Search is bounded to five steps and 128 candidates per actor. Only the first step runs. Events run first; competing actors choose from the same snapshot, then resolve in registration order. A later actor cannot spend an item already claimed by another. Actors reconsider on the next simulated minute. The engine skips idle intervals. It does not simulate things the model has not represented or enforce the truth of invented lore.

The engine caps each turn at 1,440 minutes and 1,024 actor evaluations, with up to 24 actors, 256 facts, 64 scheduled events and 64 reusable rules. Oversized or invalid turns fail rather than commit a partial simulation.

A successful assistant message carries the resulting world and a digest of its visible conversation path. Unchanged forks can reuse checkpoints. Redo starts before the regenerated reply. Changed or deleted history invalidates incompatible checkpoints; the planner receives the remaining transcript from the last compatible point. Reconstructing that gap is approximate. Interrupted narration can leave partial text, but does not advance the saved world.

## Updating on a phone

Open **settings → check for updates** while online. If an update is ready, finish any running requests and save any edits before confirming the reload. This activates the waiting service worker without deleting your data. Older installs without the button may need all tabs and installed app windows closed, then reopened online, before the new version appears.
