import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ASSISTANTS,
  DEFAULT_ASSISTANTS_JSON,
  DEFAULT_MENTION_LABEL,
  buildSnippet,
  buildThreadPermalink,
  extractMentions,
  extractUserDispatchText,
  formatAssistantReply,
  parseAssistantsJson,
  parseThreadRef,
  stripNonMentionRegions,
  type AssistantSpec,
} from "./parser.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

const FIXTURE_ASSISTANTS: AssistantSpec[] = [
  {
    id: "reviewer",
    name: "External-Reviewer",
    description: "External review assistant",
    aliases: ["External-Reviewer", "Reviewer Bot", "Reviewer"],
  },
  {
    id: "ops",
    name: "Ops-Helper",
    description: "External operations assistant",
    aliases: ["Ops-Helper", "Ops Helper", "Ops"],
  },
];

const PRIVATE_IP_RE = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/;
const URL_RE = /https?:\/\/[^\s"'`)<>]+/gi;
const ALLOWED_HOSTS = new Set(["github.com", "bb.example.com", "127.0.0.1:38886", "localhost:38886"]);

test("defaults are generic and empty until configured via plugin settings", () => {
  assert.deepEqual(DEFAULT_ASSISTANTS, []);
  assert.equal(DEFAULT_ASSISTANTS_JSON, "[]");
  assert.equal(DEFAULT_MENTION_LABEL, "External Assistants");
  const ok = parseAssistantsJson(DEFAULT_ASSISTANTS_JSON);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.assistants, []);
});

test("parseAssistantsJson validates configured registries and rejects invalid entries", () => {
  const ok = parseAssistantsJson(JSON.stringify(FIXTURE_ASSISTANTS));
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(
      ok.assistants.map((a) => a.id),
      ["reviewer", "ops"],
    );
  }
  assert.equal(parseAssistantsJson("not-json").ok, false);
  assert.equal(parseAssistantsJson("{}").ok, false);
  assert.equal(parseAssistantsJson('[{"id":"Bad Id","name":"X","aliases":["x"]}]').ok, false);
  assert.equal(
    parseAssistantsJson('[{"id":"rev","name":"A","aliases":["a"]},{"id":"rev","name":"B","aliases":["b"]}]').ok,
    false,
  );
  // Extensible custom assistant strips leading @ on aliases
  const custom = parseAssistantsJson(
    JSON.stringify([{ id: "jarvis", name: "Jarvis-Assistant", description: "Custom", aliases: ["@Jarvis", "Jarvis Twin"] }]),
  );
  assert.equal(custom.ok, true);
  if (custom.ok) assert.deepEqual(custom.assistants[0].aliases, ["Jarvis", "Jarvis Twin"]);
});

test("extractMentions matches full hyphenated, spaced, and short aliases with strict boundaries", () => {
  const m1 = extractMentions({ text: "Ready for review. @External-Reviewer" }, FIXTURE_ASSISTANTS);
  assert.equal(m1.length, 1);
  assert.equal(m1[0].assistant.id, "reviewer");
  assert.equal(m1[0].matchedAlias, "@External-Reviewer");

  const mShort = extractMentions({ text: "Please check @Reviewer Bot" }, FIXTURE_ASSISTANTS);
  assert.equal(mShort.length, 1);
  assert.equal(mShort[0].assistant.id, "reviewer");
  assert.equal(mShort[0].matchedAlias, "@Reviewer Bot");

  // Markdown mention links like [@Reviewer Bot](mention://member/...) also match cleanly
  const mMd = extractMentions({ text: "Done.\n\n[@Reviewer Bot](mention://member/1234)" }, FIXTURE_ASSISTANTS);
  assert.equal(mMd.length, 1);
  assert.equal(mMd[0].assistant.id, "reviewer");

  // Email addresses, partial words, and unrelated hyphenated handles must NOT match
  assert.deepEqual(
    extractMentions(
      { text: "Write to user@reviewer.ai or foo@ops.org or @ReviewerX or @OpsCorp or @Reviewer-other" },
      FIXTURE_ASSISTANTS,
    ),
    [],
  );

  // Multiple assistants in one message
  const m2 = extractMentions({ text: "Need review (@Reviewer) and sync with @Ops-Helper!" }, FIXTURE_ASSISTANTS);
  assert.deepEqual(
    m2.map((x) => x.assistant.id).sort(),
    ["ops", "reviewer"],
  );
});

test("extractMentions ignores fenced code, inline code, and blockquotes", () => {
  const text = [
    "> Quoting previous reply: @External-Reviewer",
    "Inline code examples: `@Reviewer Bot` and `@Ops Helper`.",
    "```md",
    "Inside code block @External-Reviewer must not wake the assistant",
    "```",
    "Real ping: @Ops please check.",
  ].join("\n");
  const matches = extractMentions({ text }, FIXTURE_ASSISTANTS);
  assert.deepEqual(
    matches.map((x) => x.assistant.id),
    ["ops"],
  );
  assert.equal(stripNonMentionRegions("> quote @Reviewer\nok").trim(), "ok");
});

test("extractMentions honors [no-ping], [no-relay], and [from:<assistant>] self-echo suppression", () => {
  assert.deepEqual(
    extractMentions({ text: "Instruction: end with @External-Reviewer [no-ping]" }, FIXTURE_ASSISTANTS),
    [],
  );
  assert.deepEqual(extractMentions({ text: "[no-relay] @Ops Helper test" }, FIXTURE_ASSISTANTS), []);
  // Leading [from:reviewer] suppresses self-ping while still allowing handoff to @Ops
  const reply = extractMentions(
    { text: "[from:reviewer] Checked @External-Reviewer item, handing off to @Ops" },
    FIXTURE_ASSISTANTS,
  );
  assert.deepEqual(
    reply.map((x) => x.assistant.id),
    ["ops"],
  );
  // Prose instructions mentioning [from:reviewer] mid-sentence must NOT suppress a real ping
  const prose = extractMentions(
    { text: "Reply with marker [from:reviewer].\n@External-Reviewer — please inspect." },
    FIXTURE_ASSISTANTS,
  );
  assert.deepEqual(
    prose.map((x) => x.assistant.id),
    ["reviewer"],
  );
});

test("extractMentions detects GetBB plugin mention chips and ignores auto-appended resolved context blocks", () => {
  const realBlocks = [
    {
      type: "text",
      text: "@External-Reviewer  check this thread",
      mentions: [
        {
          start: 0,
          end: 18,
          resource: {
            kind: "plugin",
            pluginId: "assistant-mentions",
            icon: null,
            itemId: "assistant:reviewer",
            label: "External-Reviewer",
          },
        },
      ],
    },
    {
      type: "text",
      text: 'Context for @External-Reviewer (resolved by plugin "assistant-mentions"):\n\nAvoid echo loops: use [no-ping] when citing.',
    },
  ];
  const userText = extractUserDispatchText({ text: realBlocks.map((b) => b.text).join("\n"), blocks: realBlocks });
  assert.equal(userText, "@External-Reviewer  check this thread");
  const matches = extractMentions({ text: userText, blocks: realBlocks }, FIXTURE_ASSISTANTS);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].assistant.id, "reviewer");
  assert.equal(matches[0].via, "block");
});

test("extractMentions detects structured composer mention blocks", () => {
  const matches = extractMentions(
    {
      text: "Please check",
      blocks: [{ type: "mention", providerId: "assistant", itemId: "reviewer" }],
    },
    FIXTURE_ASSISTANTS,
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].assistant.id, "reviewer");
  assert.equal(matches[0].via, "block");
});

test("buildThreadPermalink supports optional #msg=<seq> anchor and buildSnippet clips safely", () => {
  assert.equal(
    buildThreadPermalink("https://bb.example.com/", "proj_1", "thr_2"),
    "https://bb.example.com/projects/proj_1/threads/thr_2",
  );
  assert.equal(
    buildThreadPermalink("https://bb.example.com/", "proj_1", "thr_2", 9070),
    "https://bb.example.com/projects/proj_1/threads/thr_2#msg=9070",
  );
  assert.equal(buildThreadPermalink("", "proj_1", "thr_2", 42), "/projects/proj_1/threads/thr_2#msg=42");
  assert.equal(buildSnippet("hello\n\tworld   test", 12), "hello world…");
});

test("parseThreadRef accepts bare thread ids and GetBB URLs with #msg=, ?msg=, and ?claim=", () => {
  assert.deepEqual(parseThreadRef("thr_abc123"), {
    threadId: "thr_abc123",
    msgSeq: null,
    host: null,
  });
  assert.deepEqual(parseThreadRef("https://bb.example.com/projects/proj_1/threads/thr_abc123#msg=2389"), {
    threadId: "thr_abc123",
    msgSeq: 2389,
    host: "bb.example.com",
  });
  assert.deepEqual(parseThreadRef("https://bb.example.com/projects/proj_1/threads/thr_abc123?claim=clm_1#msg=9070"), {
    threadId: "thr_abc123",
    msgSeq: 9070,
    host: "bb.example.com",
  });
  assert.deepEqual(parseThreadRef("https://bb.example.com/projects/proj_1/threads/thr_abc123?msg=42"), {
    threadId: "thr_abc123",
    msgSeq: 42,
    host: "bb.example.com",
  });
  assert.equal(parseThreadRef("../etc/passwd"), null);
  assert.equal(parseThreadRef("https://bb.example.com/projects/proj_1"), null);
  assert.equal(parseThreadRef("javascript:alert(1)"), null);
});

test("formatAssistantReply enforces [from:<id>] and suppresses self-echo", () => {
  const formatted = formatAssistantReply("reviewer", "Checked @External-Reviewer item, handing off to @Ops");
  assert.equal(formatted, "[from:reviewer] Checked @External-Reviewer item, handing off to @Ops");
  assert.equal(formatAssistantReply("reviewer", "[from:reviewer] Already prefixed"), "[from:reviewer] Already prefixed");
  const matches = extractMentions({ text: formatted }, FIXTURE_ASSISTANTS);
  assert.deepEqual(
    matches.map((m) => m.assistant.id),
    ["ops"],
  );
  assert.throws(() => formatAssistantReply("reviewer", "   "));
});

test("fitness: generic plugin files ship empty defaults with zero private IPs or hardcoded deployment URLs", () => {
  assert.deepEqual(DEFAULT_ASSISTANTS, []);
  for (const rel of [
    "package.json",
    "parser.ts",
    "reply-header.ts",
    "server.ts",
    "skills/assistant-mentions/SKILL.md",
    "README.md",
    "CONTRIBUTING.md",
    "LICENSE",
  ]) {
    const content = readFileSync(join(HERE, rel), "utf8");
    const ip = PRIVATE_IP_RE.exec(content);
    assert.equal(ip, null, `Private IP '${ip?.[0]}' found in ${rel}`);
    for (const m of content.matchAll(URL_RE)) {
      const host = new URL(m[0].replace(/[.,;:]+$/, "")).host.toLowerCase();
      assert.equal(ALLOWED_HOSTS.has(host), true, `Unexpected hardcoded host '${host}' in ${rel}`);
    }
  }
});
