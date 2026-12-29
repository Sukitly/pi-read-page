import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import type { ManagedPage } from "../src/browser/browser-manager";
import { cachePaths } from "../src/cache/cache";
import {
  type ExtractionRuntime,
  HandoffError,
  readPage,
} from "../src/core/reader";
import { UrlPolicyError } from "../src/security/url-policy";
import { extractWithOptionalUserAction } from "../src/tools/read-page";
import type { ExtractedPage } from "../src/types";

function extractedPage(url: string): ExtractedPage {
  return {
    url,
    title: "Example",
    markdown: "hello",
    contentHtml: "<p>hello</p>",
    fullHtml: "<html><body><p>hello</p></body></html>",
    textLength: 5,
    capturedAt: new Date(0).toISOString(),
    extractor: "defuddle",
    extraction: "auto",
    parseMode: "sync",
    metadata: {
      title: "Example",
      author: "",
      description: "",
      domain: "example.com",
      favicon: "",
      image: "",
      published: "",
      site: "Example",
      language: "en",
      wordCount: 1,
      parseTime: 0,
      metaTags: [],
      variables: {},
    },
    confidence: { level: "high", score: 100, reasons: [] },
    warnings: [],
  };
}

function createPage(url = "https://example.com/") {
  return {
    url: vi.fn(() => url),
    bringToFront: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  } as unknown as Page;
}

function createManagedPage(
  page: Page,
  browserProfile: ManagedPage["browserProfile"] = "persistent",
): ManagedPage {
  return {
    browserProfile,
    close: vi.fn(async () => page.close()),
    page,
  };
}

function createContext() {
  return { hasUI: false } as unknown as ExtensionContext;
}

describe("scoped reads", () => {
  const url = "https://93.184.216.34/";
  async function fixture() {
    const root = await mkdtemp(join(tmpdir(), "reader-cache-"));
    const runtime: ExtractionRuntime<null> = {
      openPage: async () => createManagedPage(createPage(url)),
      closePage: async (m) => m.close(),
      settlePage: async () => {},
      extractMarkdown: async () => extractedPage(url),
      decideUserAction: (p) => ({ required: false, confidence: p.confidence }),
      waitForUserAction: async () => false,
    };
    const read = (scope = "a", refresh = false, signal?: AbortSignal) =>
      readPage(
        { url, refresh },
        null,
        runtime,
        signal,
        undefined,
        join(root, scope),
      );
    return {
      read,
      runtime,
      paths: cachePaths(url, join(root, "a")),
      clean: () => rm(root, { recursive: true, force: true }),
    };
  }
  it("isolates private documents, labels refresh failures and refuses an unsafe cached target", async () => {
    const { read, runtime, paths, clean } = await fixture();
    try {
      expect((await read()).details.cache).toBe("miss");
      runtime.extractMarkdown = async () => ({
        ...extractedPage(url),
        markdown: "separate",
      });
      expect((await read("b")).details.cache).toBe("miss");
      const hit = await read();
      expect(hit.details.cache).toBe("hit");
      expect(hit.content[0].text).not.toContain("separate");
      expect((await read("a", true)).details.cache).toBe("refresh");
      runtime.openPage = async () => {
        throw new Error("private query");
      };
      const fallback = await read("a", true);
      expect(fallback.details.cache).toBe("refresh-failed-fresh");
      expect(fallback.content[0].text).not.toContain("private query");
      const meta = JSON.parse(await readFile(paths.metaPath, "utf8"));
      await writeFile(
        paths.metaPath,
        JSON.stringify({ ...meta, expires_at: new Date(0).toISOString() }),
      );
      expect((await read()).details.cache).toBe("stale-fallback");
      runtime.openPage = async () => {
        throw new UrlPolicyError("denied");
      };
      await expect(read()).rejects.toThrow(UrlPolicyError);
      await writeFile(
        paths.metaPath,
        JSON.stringify({ ...meta, final_url: "http://127.0.0.1/" }),
      );
      await expect(read()).rejects.toThrow(UrlPolicyError);
    } finally {
      await clean();
    }
  });
  it("does not return cached private data after cancellation, timeout or persistent login walls", async () => {
    const { read, runtime, clean, paths } = await fixture();
    try {
      await read();
      runtime.decideUserAction = (p) => ({
        required: true,
        reason: "login_required",
        message: "Sign in",
        confidence: p.confidence,
      });
      const closed = vi.fn(runtime.closePage);
      runtime.closePage = closed;
      await expect(read("a", true)).rejects.toThrow(HandoffError);
      runtime.waitForUserAction = async () => {
        throw new Error("timeout");
      };
      await expect(read("a", true)).rejects.toThrow(HandoffError);
      runtime.waitForUserAction = async () => true;
      await expect(read("a", true)).rejects.toThrow(/still requires/);
      expect(closed).toHaveBeenCalledTimes(3);
      runtime.waitForUserAction = async () => {
        runtime.decideUserAction = (p) => ({
          required: false,
          confidence: p.confidence,
        });
        return true;
      };
      expect((await read("a", true)).details.userAction).toBe(true);
      expect(JSON.parse(await readFile(paths.metaPath, "utf8")).ttl_days).toBe(
        1,
      );
      await expect(read("a", false, AbortSignal.abort())).rejects.toThrow();
    } finally {
      await clean();
    }
  });
});
describe("read-page tool browser lifecycle", () => {
  it("closes its page lease after a successful extraction", async () => {
    const url = "https://example.com/";
    const page = createPage(url);
    const managedPage = createManagedPage(page, "temporary");
    const closePage = vi.fn(async (opened: ManagedPage) => opened.close());

    const result = await extractWithOptionalUserAction(
      url,
      undefined,
      undefined,
      createContext(),
      {
        openPage: vi.fn(async () => managedPage),
        closePage,
        settlePage: vi.fn(async () => undefined),
        extractMarkdown: vi.fn(async () => extractedPage(url)),
        decideUserAction: vi.fn(() => ({
          required: false,
          confidence: { level: "high", score: 100, reasons: [] },
        })),
        waitForUserAction: vi.fn(async () => false),
      },
    );

    expect(page.close).toHaveBeenCalledTimes(1);
    expect(closePage).toHaveBeenCalledWith(managedPage);
    expect(result.browserProfile).toBe("temporary");
  });

  it("keeps the same page open during user handoff, then closes its lease after re-extraction", async () => {
    const url = "https://example.com/login";
    const page = createPage(url);
    const managedPage = createManagedPage(page);
    const closePage = vi.fn(async (opened: ManagedPage) => opened.close());
    const settlePage = vi.fn(async () => undefined);
    const extractMarkdown = vi
      .fn()
      .mockResolvedValueOnce(extractedPage(url))
      .mockResolvedValueOnce(extractedPage(url));
    const decideUserAction = vi
      .fn()
      .mockReturnValueOnce({
        required: true,
        reason: "login_required",
        message: "Login required.",
        confidence: { level: "low", score: 10, reasons: [] },
      })
      .mockReturnValueOnce({
        required: false,
        confidence: { level: "high", score: 100, reasons: [] },
      });
    const waitForUserAction = vi.fn(async () => {
      expect(page.close).not.toHaveBeenCalled();
      expect(closePage).not.toHaveBeenCalled();
      return true;
    });

    await extractWithOptionalUserAction(
      url,
      undefined,
      undefined,
      createContext(),
      {
        openPage: vi.fn(async () => managedPage),
        closePage,
        settlePage,
        extractMarkdown,
        decideUserAction,
        waitForUserAction,
      },
    );

    expect(waitForUserAction).toHaveBeenCalledTimes(1);
    expect(settlePage).toHaveBeenCalledWith(page, undefined);
    expect(extractMarkdown).toHaveBeenCalledTimes(2);
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(closePage).toHaveBeenCalledWith(managedPage);
  });

  it("does not close a page lease when opening the page fails", async () => {
    const closePage = vi.fn(async (opened: ManagedPage) => opened.close());

    await expect(
      extractWithOptionalUserAction(
        "https://example.com/",
        undefined,
        undefined,
        createContext(),
        {
          openPage: vi.fn(async () => {
            throw new Error("open failed");
          }),
          closePage,
          settlePage: vi.fn(async () => undefined),
          extractMarkdown: vi.fn(async () =>
            extractedPage("https://example.com/"),
          ),
          decideUserAction: vi.fn(() => ({
            required: false,
            confidence: { level: "high", score: 100, reasons: [] },
          })),
          waitForUserAction: vi.fn(async () => false),
        },
      ),
    ).rejects.toThrow(/open failed/);

    expect(closePage).not.toHaveBeenCalled();
  });
});
