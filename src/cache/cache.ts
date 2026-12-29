import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { NormalizedUrl, UrlNormalization } from "../security/url-policy";
import type { ConfidenceReport, PageMetadata } from "../types";

export const CACHE_DIR = path.join(
  homedir(),
  ".pi",
  "agent",
  "caches",
  "read-page",
);
export const DEFAULT_TTL_DAYS = 30;
export const USER_ACTION_TTL_DAYS = 1;

export type ReadPageCacheSource = "browser";
export type ReadPageCacheStatus =
  "hit" | "miss" | "refresh" | "refresh-failed-fresh" | "stale-fallback";

export type CacheMeta = {
  version: number;
  input_url: string;
  url: string;
  final_url: string;
  cache_key: string;
  url_sha256: string;
  normalization: UrlNormalization;
  source: ReadPageCacheSource;
  extractor: "defuddle";
  extraction: string;
  parse_mode: string;
  browser_profile?: "persistent" | "temporary";
  user_action: boolean;
  confidence: ConfidenceReport;
  metadata: PageMetadata;
  fetched_at: string;
  expires_at: string;
  ttl_days: number;
  content_sha256: string;
  chars: number;
  lines: number;
};

export type CachedDocument = {
  markdown: string;
  meta: CacheMeta;
  fresh: boolean;
};

export type Pagination = {
  selected: string;
  totalLines: number;
  shownStart: number;
  shownEnd: number;
  nextOffset?: number;
  truncated: boolean;
  shownBytes: number;
  totalBytes: number;
};

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function slugify(input: string, fallback: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80)
    .replace(/-$/g, "");
  return slug || fallback;
}

function cacheKey(url: string): string {
  const parsed = new URL(url);
  const urlHash = sha256(url);
  const host = slugify(parsed.hostname, "unknown-host");
  const pathAndSearch = `${parsed.pathname}${parsed.search}`;
  const slug = slugify(pathAndSearch === "/" ? "root" : pathAndSearch, "root");
  return `${host}--${slug}--${urlHash.slice(0, 12)}`;
}

export function cachePaths(
  url: string,
  root = CACHE_DIR,
): {
  dirPath: string;
  mdPath: string;
  metaPath: string;
  key: string;
  urlSha256: string;
} {
  const key = root === CACHE_DIR ? cacheKey(url) : sha256(url);
  const dirPath = path.join(root, key);
  return {
    dirPath,
    mdPath: path.join(dirPath, "content.md"),
    metaPath: path.join(dirPath, "meta.json"),
    key,
    urlSha256: sha256(url),
  };
}

export function countLines(markdown: string): number {
  return markdown.split(/\r?\n/).length;
}

export function paginate(
  markdown: string,
  offset: number,
  limit: number,
  maxBytes: number = 50 * 1024,
): Pagination {
  const lines = markdown.split(/\r?\n/);
  const totalLines = lines.length;
  const startIndex = Math.max(0, offset - 1);
  if (startIndex >= totalLines) {
    return {
      selected: "",
      totalLines,
      shownStart: totalLines + 1,
      shownEnd: totalLines,
      truncated: false,
      shownBytes: 0,
      totalBytes: 0,
    };
  }
  const endIndex = Math.min(totalLines, startIndex + limit);
  const windowText = lines.slice(startIndex, endIndex).join("\n");
  // Truncate the selected window by bytes here so nextOffset reflects the lines
  // actually emitted. Computing nextOffset from the full line window would
  // permanently skip any tail lines dropped by byte truncation.
  const totalBytes = Buffer.byteLength(windowText);
  let shownBytes = 0;
  let count = 0;
  for (let i = startIndex; i < endIndex; i++) {
    const size = Buffer.byteLength(lines[i]) + (count ? 1 : 0);
    if (shownBytes + size > maxBytes) break;
    shownBytes += size;
    count++;
  }
  const shownLineCount = Math.max(1, count);
  const shownEnd = startIndex + shownLineCount;
  return {
    selected: lines.slice(startIndex, startIndex + count).join("\n"),
    totalLines,
    shownStart: Math.min(offset, totalLines),
    shownEnd,
    nextOffset: shownEnd < totalLines ? shownEnd + 1 : undefined,
    truncated: totalBytes > maxBytes,
    shownBytes,
    totalBytes,
  };
}

export async function loadCached(
  url: string,
  root = CACHE_DIR,
): Promise<CachedDocument | undefined> {
  const paths = cachePaths(url, root);
  try {
    return await loadCachedFromPaths(url, paths);
  } catch (error) {
    if (!isNotFoundError(error)) {
      console.warn("[read-page] Ignoring corrupt cache entry");
    }
    return undefined;
  }
}

export async function loadCachedFromPaths(
  url: string,
  paths: { mdPath: string; metaPath: string },
): Promise<CachedDocument> {
  const [markdown, metaRaw] = await Promise.all([
    readFile(paths.mdPath, "utf8"),
    readFile(paths.metaPath, "utf8"),
  ]);
  const meta = JSON.parse(metaRaw) as CacheMeta;
  if (meta.url !== url) throw new Error("Cache URL mismatch");
  if (meta.content_sha256 !== sha256(markdown))
    throw new Error("Cache checksum mismatch");
  if (!Number.isFinite(Date.parse(meta.expires_at)))
    throw new Error("Invalid cache expires_at");
  const fresh = Date.now() < Date.parse(meta.expires_at);
  return { markdown, meta, fresh };
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function writeFileAtomic(
  filePath: string,
  content: string,
): Promise<void> {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  await rename(tmpPath, filePath);
}

export async function saveCached(
  params: {
    normalized: NormalizedUrl;
    finalUrl: string;
    markdown: string;
    extractor: "defuddle";
    extraction: string;
    parseMode: string;
    userAction: boolean;
    confidence: ConfidenceReport;
    metadata: PageMetadata;
    browserProfile?: "persistent" | "temporary";
  },
  root = CACHE_DIR,
): Promise<CacheMeta> {
  const { dirPath, mdPath, metaPath, key, urlSha256 } = cachePaths(
    params.normalized.url,
    root,
  );
  await mkdir(dirPath, { recursive: true, mode: 0o700 });

  const now = Date.now();
  const ttlDays = params.userAction ? USER_ACTION_TTL_DAYS : DEFAULT_TTL_DAYS;
  const ttlMs = ttlDays * 24 * 60 * 60 * 1000;

  const meta: CacheMeta = {
    version: 1,
    input_url: params.normalized.inputUrl,
    url: params.normalized.url,
    final_url: params.finalUrl,
    cache_key: key,
    url_sha256: urlSha256,
    normalization: params.normalized.normalization,
    source: "browser",
    extractor: params.extractor,
    extraction: params.extraction,
    parse_mode: params.parseMode,
    browser_profile: params.browserProfile,
    user_action: params.userAction,
    confidence: params.confidence,
    metadata: params.metadata,
    fetched_at: new Date(now).toISOString(),
    expires_at: new Date(now + ttlMs).toISOString(),
    ttl_days: ttlDays,
    content_sha256: sha256(params.markdown),
    chars: params.markdown.length,
    lines: countLines(params.markdown),
  };

  await writeFileAtomic(mdPath, params.markdown);
  await writeFileAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}
