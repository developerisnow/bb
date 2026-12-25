// Pure author reply-header helpers for self-echo suppression (zero runtime dependencies).

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const REPLY_HEADER_RE = /^\[[^\]\r\n]{1,80}\]$/;
const AUTHOR_HEADER_RE = /^\[(?:(?:from|reply|by)\s*:\s*|от(?:\s*:\s*|\s+))([^\]]{1,80})\]\s*/iu;

export interface ReplyHeaderSpec {
  id: string;
  name: string;
  aliases: string[];
  replyHeader?: string;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function validateReplyHeader(raw: unknown): { ok: true; value?: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: undefined };
  if (typeof raw !== "string") return { ok: false, error: "replyHeader must be a string" };
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!REPLY_HEADER_RE.test(cleaned)) {
    return { ok: false, error: `replyHeader must match ${REPLY_HEADER_RE.source}` };
  }
  return { ok: true, value: cleaned };
}

export function resolveReplyHeader(assistantId: string, replyHeader?: string): string {
  const id = String(assistantId ?? "").trim().toLowerCase();
  if (!ID_RE.test(id)) throw new Error(`Invalid assistantId: ${assistantId}`);
  const custom = typeof replyHeader === "string" ? replyHeader.trim() : "";
  if (custom) {
    if (!REPLY_HEADER_RE.test(custom)) throw new Error(`Invalid replyHeader: ${replyHeader}`);
    return custom;
  }
  return `[from:${id}]`;
}

export function extractHeaderSuppressedIds(
  source: string,
  assistants: readonly ReplyHeaderSpec[],
): Set<string> {
  const ids = new Set<string>();
  const lookup = new Map<string, string>();
  const headerLookup = new Map<string, string>();
  for (const a of assistants) {
    lookup.set(a.id.toLowerCase(), a.id);
    lookup.set(a.name.toLowerCase(), a.id);
    for (const alias of a.aliases) lookup.set(alias.toLowerCase(), a.id);
    if (a.replyHeader) {
      headerLookup.set(a.replyHeader.trim().replace(/\s+/g, " ").toLowerCase(), a.id);
      const hm = AUTHOR_HEADER_RE.exec(a.replyHeader.trim());
      if (hm) {
        const token = hm[1].trim().replace(/^@+/, "").replace(/\s+/g, " ").toLowerCase();
        if (token) lookup.set(token, a.id);
      }
    }
  }
  const firstLine = source.split("\n").find((line) => line.trim().length > 0) ?? "";
  let rest = firstLine.trimStart();
  while (rest.startsWith("[")) {
    const bracketMatch = /^(\[[^\]\r\n]{1,80}\])\s*/.exec(rest);
    if (!bracketMatch) break;
    const mappedByHeader = headerLookup.get(bracketMatch[1].trim().replace(/\s+/g, " ").toLowerCase());
    if (mappedByHeader) {
      ids.add(mappedByHeader);
      rest = rest.slice(bracketMatch[0].length);
      continue;
    }
    const m = AUTHOR_HEADER_RE.exec(rest);
    if (!m) break;
    const token = m[1].trim().replace(/^@+/, "").replace(/\s+/g, " ").toLowerCase();
    const mapped = lookup.get(token);
    if (mapped) ids.add(mapped);
    rest = rest.slice(m[0].length);
  }
  return ids;
}

export function formatAssistantReply(assistantId: string, text: string, replyHeader?: string): string {
  const id = String(assistantId ?? "").trim().toLowerCase();
  const header = resolveReplyHeader(id, replyHeader);
  const trimmed = String(text ?? "").trim();
  if (!trimmed) throw new Error("Reply text must be non-empty");
  const firstLine = trimmed.split("\n").find((line) => line.trim().length > 0) ?? "";
  const firstTrimmed = firstLine.trimStart();
  if (new RegExp(`^${escapeRegex(header)}(?:\\s|$)`, "iu").test(firstTrimmed)) return trimmed;
  const escapedId = escapeRegex(id);
  const legacySelfRe = new RegExp(`^\\[(?:from|reply|by)\\s*:\\s*${escapedId}\\](?:\\s+|$)`, "i");
  if (legacySelfRe.test(firstTrimmed)) {
    if (header.toLowerCase() === `[from:${id}]`) return trimmed;
    const rest = trimmed.replace(legacySelfRe, "").trimStart();
    return rest ? `${header} ${rest}` : header;
  }
  if (
    header.toLowerCase() === `[from:${id}]` &&
    new RegExp(`^(?:\\[(?:from|reply|by)\\s*:\\s*[^\\]]+\\]\\s*)*\\[(?:from|reply|by)\\s*:\\s*${escapedId}\\]`, "i").test(
      firstTrimmed,
    )
  ) {
    return trimmed;
  }
  return `${header} ${trimmed}`;
}
