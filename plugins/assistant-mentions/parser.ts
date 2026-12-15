// Pure mention parser and assistant registry validation (zero runtime dependencies).

export interface AssistantSpec {
  id: string;
  name: string;
  description: string;
  aliases: string[];
}

export interface MentionMatch {
  assistant: AssistantSpec;
  matchedAlias: string;
  via: "block" | "text";
}

export const DEFAULT_ASSISTANTS: AssistantSpec[] = [];

export const DEFAULT_ASSISTANTS_JSON = "[]";

export const DEFAULT_MENTION_LABEL = "External Assistants";

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const LEFT_BLOCK_RE = /[\p{L}\p{N}_@.-]/u;
const RIGHT_BLOCK_RE = /[\p{L}\p{N}_-]/u;

export function parseAssistantsJson(
  raw: string,
): { ok: true; assistants: AssistantSpec[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!Array.isArray(parsed) || parsed.length > 50) {
    return { ok: false, error: "assistants must be a JSON array with 0..50 items" };
  }
  const seen = new Set<string>();
  const out: AssistantSpec[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `assistants[${i}] must be an object` };
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim().toLowerCase() : "";
    if (!ID_RE.test(id)) {
      return { ok: false, error: `assistants[${i}].id must match ${ID_RE.source}` };
    }
    if (seen.has(id)) {
      return { ok: false, error: `duplicate assistant id '${id}'` };
    }
    seen.add(id);
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name || name.length > 80) {
      return { ok: false, error: `assistants[${i}].name must be 1..80 chars` };
    }
    const description = typeof rec.description === "string" ? rec.description.trim().slice(0, 160) : "";
    if (!Array.isArray(rec.aliases) || rec.aliases.length === 0 || rec.aliases.length > 20) {
      return { ok: false, error: `assistants[${i}].aliases must be a non-empty array (1..20 items)` };
    }
    const aliases: string[] = [];
    const seenAlias = new Set<string>();
    for (const rawAlias of rec.aliases) {
      if (typeof rawAlias !== "string") {
        return { ok: false, error: `assistants[${i}].aliases entries must be strings` };
      }
      const cleaned = rawAlias.trim().replace(/^@+/, "").replace(/\s+/g, " ");
      if (!cleaned || cleaned.length > 64) {
        return { ok: false, error: `assistants[${i}].aliases entries must be 1..64 non-empty chars` };
      }
      const key = cleaned.toLowerCase();
      if (!seenAlias.has(key)) {
        seenAlias.add(key);
        aliases.push(cleaned);
      }
    }
    out.push({ id, name, description, aliases });
  }
  return { ok: true, assistants: out };
}

export function stripNonMentionRegions(text: string): string {
  // 1. Fenced code blocks (```...``` or ~~~...~~~)
  let cleaned = String(text ?? "").replace(/(^|\n)[ \t]*(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, "$1");
  // 2. Markdown blockquote lines
  cleaned = cleaned
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
  // 3. Inline code spans (`...`)
  cleaned = cleaned.replace(/`[^`\n]+`/g, " ");
  return cleaned;
}

export function extractSuppressedRecipients(
  text: string,
  assistants: readonly AssistantSpec[],
): { all: boolean; ids: Set<string> } {
  const source = stripNonMentionRegions(text);
  if (/\[(?:no-ping|no-relay)\]/i.test(source)) {
    return { all: true, ids: new Set() };
  }
  const ids = new Set<string>();
  const lookup = new Map<string, string>();
  for (const a of assistants) {
    lookup.set(a.id.toLowerCase(), a.id);
    lookup.set(a.name.toLowerCase(), a.id);
    for (const alias of a.aliases) lookup.set(alias.toLowerCase(), a.id);
  }
  // Author self-echo header only counts at the start of the first non-empty line
  // (so prose instructions mentioning `[from:reviewer]` mid-sentence never suppress a real ping).
  const firstLine = source.split("\n").find((line) => line.trim().length > 0) ?? "";
  let rest = firstLine.trimStart();
  while (rest.startsWith("[")) {
    const m = /^\[(?:from|reply|by)\s*:\s*([^\]]{1,80})\]\s*/i.exec(rest);
    if (!m) break;
    const token = m[1].trim().replace(/^@+/, "").replace(/\s+/g, " ").toLowerCase();
    const mapped = lookup.get(token);
    if (mapped) ids.add(mapped);
    rest = rest.slice(m[0].length);
  }
  return { all: false, ids };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractBlockAssistantIds(
  blocks: readonly unknown[] | undefined,
  byId: ReadonlyMap<string, AssistantSpec>,
): AssistantSpec[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const found: AssistantSpec[] = [];
  const seen = new Set<string>();
  const addId = (rawId: string): void => {
    const key = rawId.trim().toLowerCase();
    const a = byId.get(key);
    if (a && !seen.has(a.id)) {
      seen.add(a.id);
      found.push(a);
    }
  };
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const rec = node as Record<string, unknown>;
    const provider = rec.providerId ?? rec.mentionProviderId ?? rec.provider;
    const itemId = rec.itemId ?? rec.mentionItemId;
    if (typeof itemId === "string") {
      if (provider === "assistant") {
        addId(itemId.replace(/^assistant:/i, ""));
      } else if (rec.kind === "plugin" && /^assistant:/i.test(itemId)) {
        addId(itemId.slice("assistant:".length));
      }
    }
    for (const v of Object.values(rec)) {
      if (v && typeof v === "object") visit(v);
    }
  };
  visit(blocks);
  return found;
}

export function extractUserDispatchText(input: { text?: string; blocks?: readonly unknown[] } | undefined): string {
  const blocks = input?.blocks;
  if (Array.isArray(blocks) && blocks.length > 0) {
    const parts: string[] = [];
    for (const b of blocks) {
      if (!b || typeof b !== "object") continue;
      const rec = b as Record<string, unknown>;
      if (rec.type !== "text" || typeof rec.text !== "string") continue;
      // Skip GetBB's auto-appended mention resolution context blocks so they neither pollute snippets
      // nor inject suppression tokens into user-authored prompts.
      if (/^Context for @[^\n]+\(resolved by plugin "[^"]+"\):/.test(rec.text)) continue;
      parts.push(rec.text);
    }
    if (parts.length > 0) return parts.join("\n").trim();
  }
  return String(input?.text ?? "");
}

export function extractMentions(
  input: { text: string; blocks?: readonly unknown[] },
  assistants: readonly AssistantSpec[],
): MentionMatch[] {
  const text = String(input.text ?? "");
  const suppressed = extractSuppressedRecipients(text, assistants);
  if (suppressed.all) return [];

  const byId = new Map<string, AssistantSpec>(assistants.map((a) => [a.id.toLowerCase(), a]));
  const matches: MentionMatch[] = [];
  const seen = new Set<string>();

  for (const a of extractBlockAssistantIds(input.blocks, byId)) {
    if (suppressed.ids.has(a.id) || seen.has(a.id)) continue;
    seen.add(a.id);
    matches.push({ assistant: a, matchedAlias: `@${a.aliases[0] ?? a.name}`, via: "block" });
  }

  const cleaned = stripNonMentionRegions(text);
  const candidates: Array<{ alias: string; assistant: AssistantSpec; re: RegExp }> = [];
  for (const a of assistants) {
    for (const alias of a.aliases) {
      const pattern = escapeRegex(alias).replace(/\\ /g, "\\s+");
      candidates.push({ alias, assistant: a, re: new RegExp(`@${pattern}`, "giu") });
    }
  }
  candidates.sort((x, y) => y.alias.length - x.alias.length);

  for (const { alias, assistant, re } of candidates) {
    if (suppressed.ids.has(assistant.id) || seen.has(assistant.id)) continue;
    for (const m of cleaned.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const prev = start > 0 ? cleaned[start - 1] : "";
      const next = end < cleaned.length ? cleaned[end] : "";
      if (prev && LEFT_BLOCK_RE.test(prev)) continue;
      if (next && RIGHT_BLOCK_RE.test(next)) continue;
      seen.add(assistant.id);
      matches.push({ assistant, matchedAlias: `@${alias}`, via: "text" });
      break;
    }
  }

  return matches;
}

export function buildSnippet(text: string, maxLen = 220): string {
  const oneLine = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const points = Array.from(oneLine);
  return points.length > maxLen ? `${points.slice(0, maxLen - 1).join("").trimEnd()}…` : oneLine;
}

export function buildThreadPermalink(
  publicUrl: string,
  projectId: string,
  threadId: string,
  messageSeq?: number | null,
): string {
  const base = String(publicUrl ?? "").trim().replace(/\/+$/, "");
  const path = `/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}`;
  const hash =
    typeof messageSeq === "number" && Number.isSafeInteger(messageSeq) && messageSeq > 0
      ? `#msg=${messageSeq}`
      : "";
  return base ? `${base}${path}${hash}` : `${path}${hash}`;
}

const BARE_THREAD_RE = /^(thr_[a-z0-9]+)$/i;
const THREAD_PATH_RE = /^\/projects\/[^/]+\/threads\/(thr_[a-z0-9]+)\/?$/i;

export interface ParsedThreadRef {
  threadId: string;
  msgSeq: number | null;
  host: string | null;
}

export function parseThreadRef(raw: string): ParsedThreadRef | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const bare = BARE_THREAD_RE.exec(s);
  if (bare) return { threadId: bare[1], msgSeq: null, host: null };
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const pathMatch = THREAD_PATH_RE.exec(url.pathname);
  if (!pathMatch) return null;
  let msgSeq: number | null = null;
  const queryMsg = url.searchParams.get("msg");
  const hashMsg = /^#?msg=(\d+)$/i.exec(url.hash || "");
  const rawMsg = hashMsg?.[1] ?? (queryMsg && /^\d+$/.test(queryMsg) ? queryMsg : null);
  if (rawMsg) {
    const parsed = Number(rawMsg);
    if (Number.isSafeInteger(parsed) && parsed > 0) msgSeq = parsed;
  }
  return { threadId: pathMatch[1], msgSeq, host: url.host };
}

export function formatAssistantReply(assistantId: string, text: string): string {
  const id = String(assistantId ?? "").trim().toLowerCase();
  if (!ID_RE.test(id)) throw new Error(`Invalid assistantId: ${assistantId}`);
  const trimmed = String(text ?? "").trim();
  if (!trimmed) throw new Error("Reply text must be non-empty");
  const firstLine = trimmed.split("\n").find((line) => line.trim().length > 0) ?? "";
  const escaped = escapeRegex(id);
  if (new RegExp(`^(?:\\[(?:from|reply|by)\\s*:\\s*[^\\]]+\\]\\s*)*\\[(?:from|reply|by)\\s*:\\s*${escaped}\\]`, "i").test(firstLine.trimStart())) {
    return trimmed;
  }
  return `[from:${id}] ${trimmed}`;
}
