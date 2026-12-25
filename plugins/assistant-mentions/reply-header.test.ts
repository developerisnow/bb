import assert from "node:assert/strict";
import test from "node:test";
import {
  extractMentions,
  formatAssistantReply,
  parseAssistantsJson,
  resolveReplyHeader,
  type AssistantSpec,
} from "./parser.ts";

const CUSTOM_HEADER_ASSISTANTS: AssistantSpec[] = [
  {
    id: "reviewer",
    name: "External-Reviewer",
    description: "External review assistant",
    aliases: ["External-Reviewer", "Reviewer Bot", "Reviewer", "Ревьюер", "Ревьюера"],
    replyHeader: "[From: Reviewer]",
  },
  {
    id: "ops",
    name: "Ops-Helper",
    description: "External operations assistant",
    aliases: ["Ops-Helper", "Ops Helper", "Ops", "Опс", "Опса"],
    replyHeader: "[От Опса]",
  },
];

test("parseAssistantsJson accepts optional replyHeader and rejects unbracketed values", () => {
  const custom = parseAssistantsJson(
    JSON.stringify([
      {
        id: "jarvis",
        name: "Jarvis-Assistant",
        description: "Custom",
        aliases: ["@Jarvis", "Jarvis Twin"],
        replyHeader: "[From: Jarvis]",
      },
    ]),
  );
  assert.equal(custom.ok, true);
  if (custom.ok) assert.equal(custom.assistants[0].replyHeader, "[From: Jarvis]");
  assert.equal(
    parseAssistantsJson('[{"id":"rev","name":"A","aliases":["a"],"replyHeader":"no-brackets"}]').ok,
    false,
  );
});

test("custom and localized replyHeader formats cleanly and preserves self-echo suppression", () => {
  assert.equal(resolveReplyHeader("reviewer", CUSTOM_HEADER_ASSISTANTS[0].replyHeader), "[From: Reviewer]");
  assert.equal(resolveReplyHeader("ops", CUSTOM_HEADER_ASSISTANTS[1].replyHeader), "[От Опса]");
  assert.equal(resolveReplyHeader("reviewer"), "[from:reviewer]");

  const formatted = formatAssistantReply(
    "reviewer",
    "Checked @External-Reviewer item, handing off to @Ops",
    CUSTOM_HEADER_ASSISTANTS[0].replyHeader,
  );
  assert.equal(formatted, "[From: Reviewer] Checked @External-Reviewer item, handing off to @Ops");
  assert.equal(
    formatAssistantReply("reviewer", "[From: Reviewer] Already prefixed", CUSTOM_HEADER_ASSISTANTS[0].replyHeader),
    "[From: Reviewer] Already prefixed",
  );
  assert.equal(
    formatAssistantReply("reviewer", "[from:reviewer] Legacy prefix", CUSTOM_HEADER_ASSISTANTS[0].replyHeader),
    "[From: Reviewer] Legacy prefix",
  );

  // Leading custom header suppresses self-echo while still pinging @Ops
  assert.deepEqual(
    extractMentions({ text: formatted }, CUSTOM_HEADER_ASSISTANTS).map((m) => m.assistant.id),
    ["ops"],
  );
  // Localized Cyrillic header [От Опса] suppresses self-echo while still pinging @External-Reviewer
  const localizedReply = formatAssistantReply(
    "ops",
    "Проверил @Ops, передаю @External-Reviewer",
    CUSTOM_HEADER_ASSISTANTS[1].replyHeader,
  );
  assert.deepEqual(
    extractMentions({ text: localizedReply }, CUSTOM_HEADER_ASSISTANTS).map((m) => m.assistant.id),
    ["reviewer"],
  );
  // Backwards-compatible legacy [from:reviewer] STILL suppresses self-echo
  assert.deepEqual(
    extractMentions({ text: "[from:reviewer] Checked @External-Reviewer" }, CUSTOM_HEADER_ASSISTANTS),
    [],
  );
  // Unrelated human / agent prefixes like [From: Alice] or [От Ивана] MUST NOT suppress a real ping
  assert.deepEqual(
    extractMentions({ text: "[From: Alice] @External-Reviewer please check" }, CUSTOM_HEADER_ASSISTANTS).map(
      (m) => m.assistant.id,
    ),
    ["reviewer"],
  );
  assert.deepEqual(
    extractMentions({ text: "[От Ивана] @External-Reviewer проверь, пожалуйста" }, CUSTOM_HEADER_ASSISTANTS).map(
      (m) => m.assistant.id,
    ),
    ["reviewer"],
  );
  assert.deepEqual(
    extractMentions(
      { text: "[От Бориса] [From: Reviewer] @External-Reviewer and @Ops" },
      CUSTOM_HEADER_ASSISTANTS,
    ).map((m) => m.assistant.id),
    ["ops"],
  );
  // Mid-sentence header text must NOT suppress a real ping
  assert.deepEqual(
    extractMentions(
      { text: "Sign replies as [From: Reviewer], and ask @External-Reviewer to verify" },
      CUSTOM_HEADER_ASSISTANTS,
    ).map((m) => m.assistant.id),
    ["reviewer"],
  );
});
