/* oxlint-disable effecttsgo/unstable-api-usage */
import { describe, expect, it } from "bun:test";
import { ConfigProvider, Effect, Layer, Redacted } from "effect";
import sharp from "sharp";
import { BotConfig } from "../../src/Config.ts";
import { FallbackScraper } from "../../src/features/link-preview/FallbackScraper.ts";
import {
  formatPreviewReport,
  parsePreviewArgs,
  PreviewConfigFallbackLayer,
  previewLinks,
} from "../../scripts/preview-link.ts";
import { makeTestHttpClient } from "../TestHttpClient.ts";

describe("parsePreviewArgs", () => {
  it("parses a single URL argument", () => {
    const parsed = parsePreviewArgs(["https://example.com/article"]);
    expect(parsed).toEqual({
      kind: "ok",
      options: {
        rawInput: "https://example.com/article",
        urls: ["https://example.com/article"],
        skipFilter: false,
      },
    });
  });

  it("parses multiple URLs and message context", () => {
    const parsed = parsePreviewArgs([
      "Check",
      "https://example.com/a",
      "and",
      "https://example.com/b",
    ]);
    expect(parsed).toEqual({
      kind: "ok",
      options: {
        rawInput: "Check https://example.com/a and https://example.com/b",
        urls: ["https://example.com/a", "https://example.com/b"],
        skipFilter: false,
      },
    });
  });

  it("parses --no-filter flag", () => {
    const parsed = parsePreviewArgs(["--no-filter", "https://example.com"]);
    expect(parsed).toEqual({
      kind: "ok",
      options: {
        rawInput: "https://example.com",
        urls: ["https://example.com"],
        skipFilter: true,
      },
    });
  });

  it("returns help for -h and --help", () => {
    expect(parsePreviewArgs(["-h"])).toEqual({ kind: "help" });
    expect(parsePreviewArgs(["--help"])).toEqual({ kind: "help" });
  });

  it("returns error for unknown flags or missing URLs", () => {
    const unknownFlag = parsePreviewArgs(["--bogus", "https://example.com"]);
    expect(unknownFlag.kind).toBe("error");

    const empty = parsePreviewArgs([]);
    expect(empty.kind).toBe("error");

    const noUrls = parsePreviewArgs(["just some text without links"]);
    expect(noUrls.kind).toBe("error");
  });
});

describe("PreviewConfigFallbackLayer", () => {
  it("supplies placeholder SnowLuma vars while preserving real OpenRouter and Firecrawl env vars", async () => {
    const envLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        OPENROUTER_API_KEY: "or-key-123",
        OPENROUTER_DECISION_MODEL: "openai/gpt-test",
        FIRECRAWL_API_KEY: "fc-key-456",
      }),
    );

    const config = await Effect.runPromise(
      BotConfig.pipe(
        Effect.provide(
          PreviewConfigFallbackLayer.pipe(Layer.provideMerge(envLayer)),
        ),
      ),
    );

    expect(config.wsUrl).toBe("ws://127.0.0.1:0/");
    expect(Redacted.value(config.accessToken)).toBe("preview-cli-placeholder");
    expect(Redacted.value(config.openrouterApiKey!)).toBe("or-key-123");
    expect(config.openrouterDecisionModel).toBe("openai/gpt-test");
    expect(Redacted.value(config.firecrawlApiKey!)).toBe("fc-key-456");
  });

  it("does not override real SnowLuma vars when already provided", async () => {
    const envLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        SNOWLUMA_WS_URL: "ws://real.internal:3001/",
        SNOWLUMA_ACCESS_TOKEN: "real-token",
      }),
    );

    const config = await Effect.runPromise(
      BotConfig.pipe(
        Effect.provide(
          PreviewConfigFallbackLayer.pipe(Layer.provideMerge(envLayer)),
        ),
      ),
    );

    expect(config.wsUrl).toBe("ws://real.internal:3001/");
    expect(Redacted.value(config.accessToken)).toBe("real-token");
  });
});

describe("previewLinks", () => {
  it("scrapes, formats, and inspects downloaded image for a single URL", async () => {
    const pngBuffer = await sharp({
      create: {
        width: 120,
        height: 60,
        channels: 3,
        background: { r: 255, g: 128, b: 192 },
      },
    })
      .png()
      .toBuffer();

    const httpLayer = makeTestHttpClient((req) => {
      if (req.url === "https://example.com/post") {
        return new Response(
          `<html><head>
            <title>Example Article</title>
            <meta name="description" content="A concise summary of the article.">
            <meta property="og:image" content="https://example.com/cover.png">
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (req.url === "https://example.com/cover.png") {
        return new Response(new Uint8Array(pngBuffer), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const emptyEnvLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({}),
    );
    const fallbackLayer = FallbackScraper.layer.pipe(Layer.provide(httpLayer));
    const testLayer = Layer.merge(httpLayer, fallbackLayer).pipe(
      Layer.provideMerge(PreviewConfigFallbackLayer),
      Layer.provideMerge(emptyEnvLayer),
    );

    const result = await Effect.runPromise(
      previewLinks({
        rawInput: "https://example.com/post",
        urls: ["https://example.com/post"],
        skipFilter: false,
      }).pipe(Effect.provide(testLayer)),
    );

    expect(result.wouldSend).toBe(true);
    expect(result.formatted?.text).toBe(
      "Example Article\n> A concise summary of the article.",
    );
    expect(result.formatted?.image).toBe("https://example.com/cover.png");
    expect(result.imageDownload?.ok).toBe(true);
    expect(result.imageDownload?.format).toBe("png");
    expect(result.imageDownload?.width).toBe(120);
    expect(result.imageDownload?.height).toBe(60);

    const report = formatPreviewReport(result);
    expect(report).toContain("Example Article");
    expect(report).toContain("> A concise summary of the article.");
    expect(report).toContain("https://example.com/cover.png");
    expect(report).toContain("120x60");
    expect(report).not.toContain("base64://");
  });

  it("runs OpenRouter DecisionFilter without SnowLuma env vars and allows --no-filter bypass", async () => {
    let decisionCalls = 0;
    const httpLayer = makeTestHttpClient((req) => {
      if (req.url.includes("openrouter.ai")) {
        decisionCalls++;
        return new Response(
          JSON.stringify({
            answers: {
              preview_0_title_is_meaningful: { type: "noul", noul: 0.1 },
              preview_0_description_has_substantive_info: {
                type: "noul",
                noul: 0.1,
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        `<html><head>
          <title>Login - Example</title>
          <meta name="description" content="Sign in to continue.">
        </head></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    });

    const envLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        OPENROUTER_API_KEY: "test-openrouter-key",
        OPENROUTER_DECISION_MODEL: "openai/gpt-test",
      }),
    );
    const fallbackLayer = FallbackScraper.layer.pipe(Layer.provide(httpLayer));
    const appLayer = Layer.merge(httpLayer, fallbackLayer).pipe(
      Layer.provideMerge(PreviewConfigFallbackLayer),
      Layer.provideMerge(envLayer),
    );

    const filteredResult = await Effect.runPromise(
      previewLinks({
        rawInput: "https://example.com/login",
        urls: ["https://example.com/login"],
        skipFilter: false,
      }).pipe(Effect.provide(appLayer)),
    );

    expect(decisionCalls).toBe(1);
    expect(filteredResult.wouldSend).toBe(false);
    expect(filteredResult.decisionMode).toBe("llm:openai/gpt-test");
    expect(formatPreviewReport(filteredResult)).toContain("Silent");

    const unfilteredResult = await Effect.runPromise(
      previewLinks({
        rawInput: "https://example.com/login",
        urls: ["https://example.com/login"],
        skipFilter: true,
      }).pipe(Effect.provide(appLayer)),
    );

    expect(decisionCalls).toBe(1);
    expect(unfilteredResult.wouldSend).toBe(true);
    expect(unfilteredResult.decisionMode).toBe("skipped");
    expect(unfilteredResult.formatted?.text).toBe(
      "Login - Example\n> Sign in to continue.",
    );
  });

  it("uses Firecrawl API key in FallbackScraper when SnowLuma env vars are absent", async () => {
    let firecrawlAuth: string | undefined;
    const httpLayer = makeTestHttpClient((req) => {
      if (req.url === "https://blocked.example.com/page") {
        return new Response("Rate limited", { status: 429 });
      }
      if (req.url === "https://api.firecrawl.dev/v2/scrape") {
        firecrawlAuth = req.headers.authorization;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              rawHtml:
                "<html><head><title>Recovered Title</title><meta name='description' content='From fallback'></head></html>",
              metadata: { statusCode: 200 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const envLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        FIRECRAWL_API_KEY: "fc-secret-999",
      }),
    );

    const fallbackLayer = FallbackScraper.layer.pipe(Layer.provide(httpLayer));
    const appLayer = Layer.merge(httpLayer, fallbackLayer).pipe(
      Layer.provideMerge(PreviewConfigFallbackLayer),
      Layer.provideMerge(envLayer),
    );

    const result = await Effect.runPromise(
      previewLinks({
        rawInput: "https://blocked.example.com/page",
        urls: ["https://blocked.example.com/page"],
        skipFilter: false,
      }).pipe(Effect.provide(appLayer)),
    );

    expect(firecrawlAuth).toBe("Bearer fc-secret-999");
    expect(result.wouldSend).toBe(true);
    expect(result.formatted?.text).toBe("Recovered Title\n> From fallback");
  });

  it("marks wouldSend false when image-only preview fails image download", async () => {
    const httpLayer = makeTestHttpClient((req) => {
      if (req.url === "https://github.com/kidonng/sakurako") {
        return new Response(
          `<html><head>
            <title>kidonng/sakurako</title>
            <meta property="og:image" content="https://opengraph.githubassets.com/1/kidonng/sakurako">
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      return new Response("Server Error", { status: 500 });
    });

    const emptyEnvLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({}),
    );
    const fallbackLayer = FallbackScraper.layer.pipe(Layer.provide(httpLayer));
    const testLayer = Layer.merge(httpLayer, fallbackLayer).pipe(
      Layer.provideMerge(PreviewConfigFallbackLayer),
      Layer.provideMerge(emptyEnvLayer),
    );

    const result = await Effect.runPromise(
      previewLinks({
        rawInput: "https://github.com/kidonng/sakurako",
        urls: ["https://github.com/kidonng/sakurako"],
        skipFilter: false,
      }).pipe(Effect.provide(testLayer)),
    );

    expect(result.formatted?.text).toBe("");
    expect(result.imageDownload?.ok).toBe(false);
    expect(result.wouldSend).toBe(false);
    expect(formatPreviewReport(result)).toContain("Silent");
  });

  it("formats multiple URLs including failures in numbered preview report", async () => {
    const httpLayer = makeTestHttpClient((req) => {
      if (req.url === "https://example.com/one") {
        return new Response(
          "<html><head><title>First Link</title><meta name='description' content='First summary'></head></html>",
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const emptyEnvLayer = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({}),
    );
    const fallbackLayer = FallbackScraper.layer.pipe(Layer.provide(httpLayer));
    const testLayer = Layer.merge(httpLayer, fallbackLayer).pipe(
      Layer.provideMerge(PreviewConfigFallbackLayer),
      Layer.provideMerge(emptyEnvLayer),
    );

    const result = await Effect.runPromise(
      previewLinks({
        rawInput: "https://example.com/one https://example.com/missing",
        urls: ["https://example.com/one", "https://example.com/missing"],
        skipFilter: false,
      }).pipe(Effect.provide(testLayer)),
    );

    expect(result.wouldSend).toBe(true);
    const report = formatPreviewReport(result);
    expect(report).toContain("1. First Link");
    expect(report).toContain("> First summary");
    expect(report).toContain("2. [提取失败：HTTP 404]");
    expect(report).toContain("Status: Failure (HttpNotFoundError: HTTP 404)");
  });
});
