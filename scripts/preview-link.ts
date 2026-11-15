/* oxlint-disable effecttsgo/unstable-api-usage */
import { BunRuntime } from "@effect/platform-bun";
import { ConfigProvider, Effect, Layer, Match, Option } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import sharp from "sharp";
import { BotConfig } from "../src/Config.ts";
import { filterPreviewResults } from "../src/features/link-preview/DecisionFilter.ts";
import { FallbackScraper } from "../src/features/link-preview/FallbackScraper.ts";
import {
  extractUrls,
  type FormattedPreview,
  formatPreview,
  isScrapingResult,
  prepareEffectiveScrapingResults,
  prepareOutgoingImage,
  sanitizeUserMessageForDecision,
  scrapeAll,
  type ScrapingResult,
} from "../src/features/link-preview/LinkPreview.ts";

export interface PreviewCliOptions {
  readonly rawInput: string;
  readonly urls: ReadonlyArray<string>;
  readonly skipFilter: boolean;
}

export type ParsePreviewArgsResult =
  | { readonly kind: "ok"; readonly options: PreviewCliOptions }
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string };

export interface ImageDownloadInfo {
  readonly ok: boolean;
  readonly url: string;
  readonly fallbackUrl?: string;
  readonly bytes?: number;
  readonly format?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface PreviewRunResult {
  readonly rawInput: string;
  readonly urls: ReadonlyArray<string>;
  readonly decisionMode: "skipped" | "heuristics-only" | `llm:${string}`;
  readonly firecrawlMode: "api-key" | "keyless";
  readonly scrapedResults: ReadonlyArray<ScrapingResult>;
  readonly effectiveResults: ReadonlyArray<ScrapingResult>;
  readonly filteredResults: ReadonlyArray<ScrapingResult>;
  readonly formatted: FormattedPreview | null;
  readonly imageDownload?: ImageDownloadInfo;
  readonly wouldSend: boolean;
}

export const PreviewConfigFallbackLayer = ConfigProvider.layerAdd(
  ConfigProvider.fromEnvRecord({
    SNOWLUMA_WS_URL: "ws://127.0.0.1:0/",
    SNOWLUMA_ACCESS_TOKEN: "preview-cli-placeholder",
  }),
);

export function formatUsage(): string {
  return [
    "Usage: bun run preview-link [--no-filter] <url_or_message...>",
    "",
    "Options:",
    "  --no-filter   Skip local heuristics and OpenRouter DecisionFilter",
    "  -h, --help    Show this help message",
    "",
    "Examples:",
    "  bun run preview-link https://github.com/Effect-TS/effect",
    '  bun run preview-link "看看这个 https://news.ycombinator.com/item?id=1"',
  ].join("\n");
}

export function parsePreviewArgs(
  args: readonly string[],
): ParsePreviewArgsResult {
  let skipFilter = false;
  const positional: string[] = [];

  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      return { kind: "help" };
    }
    if (arg === "--no-filter") {
      skipFilter = true;
      continue;
    }
    if (arg.startsWith("-")) {
      return { kind: "error", message: `Unknown option: ${arg}` };
    }
    positional.push(arg);
  }

  const rawInput = positional.join(" ").trim();
  if (!rawInput) {
    return { kind: "error", message: "Missing URL or message input." };
  }

  const urls = extractUrls(rawInput);
  if (urls.length === 0) {
    return {
      kind: "error",
      message: "No valid HTTP/HTTPS URL found in input.",
    };
  }

  return {
    kind: "ok",
    options: {
      rawInput,
      urls,
      skipFilter,
    },
  };
}

const inspectResolvedImage = Effect.fnUntraced(function* (
  imageUrl: string,
  fallbackImageUrl?: string,
): Effect.fn.Return<ImageDownloadInfo, never, HttpClient.HttpClient> {
  const resolved = yield* prepareOutgoingImage(imageUrl, {
    fallbackImageUrl,
  });

  if (!resolved) {
    return {
      ok: false,
      url: imageUrl,
      ...(fallbackImageUrl ? { fallbackUrl: fallbackImageUrl } : {}),
    };
  }

  const base64 = resolved.startsWith("base64://")
    ? resolved.slice("base64://".length)
    : resolved;
  const bytes = Buffer.from(base64, "base64");
  const metadata = yield* Effect.tryPromise(() => sharp(bytes).metadata()).pipe(
    Effect.orElseSucceed(() => undefined),
  );

  return {
    ok: true,
    url: imageUrl,
    ...(fallbackImageUrl ? { fallbackUrl: fallbackImageUrl } : {}),
    bytes: bytes.byteLength,
    ...(metadata?.format ? { format: metadata.format } : {}),
    ...(metadata?.width ? { width: metadata.width } : {}),
    ...(metadata?.height ? { height: metadata.height } : {}),
  };
});

export const previewLinks = Effect.fn("PreviewLink.previewLinks")(function* (
  options: PreviewCliOptions,
) {
  const scrapedResults = yield* scrapeAll(options.urls);
  const effectiveResults = prepareEffectiveScrapingResults(
    scrapedResults,
    scrapedResults.length === 1,
  );

  const config = Option.getOrUndefined(yield* Effect.option(BotConfig));
  const openrouterApiKey = config?.openrouterApiKey;
  const openrouterDecisionModel =
    config?.openrouterDecisionModel?.trim() || undefined;
  const firecrawlMode: PreviewRunResult["firecrawlMode"] =
    config?.firecrawlApiKey ? "api-key" : "keyless";

  const decisionMode: PreviewRunResult["decisionMode"] = options.skipFilter
    ? "skipped"
    : openrouterApiKey && openrouterDecisionModel
      ? `llm:${openrouterDecisionModel}`
      : "heuristics-only";

  const cleanUserMessage = sanitizeUserMessageForDecision(options.rawInput);
  const filteredResults = options.skipFilter
    ? effectiveResults
    : yield* filterPreviewResults(
        cleanUserMessage,
        effectiveResults,
        openrouterApiKey,
        openrouterDecisionModel,
      );

  const formatted = formatPreview(filteredResults);
  const imageDownload = formatted?.image
    ? yield* inspectResolvedImage(formatted.image, formatted.fallbackImage)
    : undefined;

  const wouldSend = Boolean(formatted && (formatted.text || imageDownload?.ok));

  return {
    rawInput: options.rawInput,
    urls: options.urls,
    decisionMode,
    firecrawlMode,
    scrapedResults,
    effectiveResults,
    filteredResults,
    formatted,
    ...(imageDownload ? { imageDownload } : {}),
    wouldSend,
  } satisfies PreviewRunResult;
});

function formatResultDetail(
  url: string,
  index: number,
  scraped: ScrapingResult | undefined,
  effective: ScrapingResult | undefined,
  filtered: ScrapingResult | undefined,
): ReadonlyArray<string> {
  const lines: string[] = [`${index + 1}. ${url}`];
  const isSuccess = isScrapingResult("Success");

  if (!filtered) {
    lines.push("   Status: Unknown");
    return lines;
  }

  Match.valueTags(filtered, {
    Failure: ({ error }) => {
      lines.push(`   Status: Failure (${error._tag}: ${error.message})`);
    },
    Filtered: () => {
      const rawTitle =
        scraped && isSuccess(scraped) ? scraped.data.title : undefined;
      lines.push("   Status: Filtered");
      if (rawTitle) {
        lines.push(`   Scraped Title (dropped): ${rawTitle}`);
      }
    },
    Success: ({ data, expanded }) => {
      lines.push(`   Status: Success (expanded: ${expanded ? "yes" : "no"})`);
      if (data.title) {
        lines.push(`   Title: ${data.title}`);
      } else if (
        scraped &&
        isSuccess(scraped) &&
        scraped.data.title &&
        effective &&
        isSuccess(effective) &&
        !effective.data.title
      ) {
        lines.push(
          `   Title: [hidden by site policy; raw: ${scraped.data.title}]`,
        );
      }

      if (data.description) {
        lines.push(`   Description: ${data.description}`);
      } else if (scraped && isSuccess(scraped) && scraped.data.description) {
        const reason =
          effective && isSuccess(effective) && !effective.data.description
            ? "hidden by site policy"
            : "stripped by decision filter";
        lines.push(`   Description: [${reason}]`);
      }

      if (data.image) {
        lines.push(`   Image: ${data.image}`);
      }
      if (data.fallbackImage) {
        lines.push(`   Fallback Image: ${data.fallbackImage}`);
      }
    },
  });

  return lines;
}

function formatImageSummary(info: ImageDownloadInfo): string {
  const parts: string[] = [];
  if (info.format) {
    parts.push(info.format);
  }
  if (info.width && info.height) {
    parts.push(`${info.width}x${info.height}`);
  }
  if (info.bytes !== undefined) {
    parts.push(`${(info.bytes / 1024).toFixed(1)} KB`);
  }
  return parts.length > 0 ? parts.join(", ") : "ok";
}

export function formatPreviewReport(result: PreviewRunResult): string {
  const lines: string[] = [];

  lines.push("=== Target URL(s) ===");
  result.urls.forEach((url, index) => {
    lines.push(`${index + 1}. ${url}`);
  });

  lines.push("");
  lines.push("=== Pipeline ===");
  lines.push(`Decision Filter: ${result.decisionMode}`);
  lines.push(`Firecrawl Fallback: ${result.firecrawlMode}`);

  lines.push("");
  lines.push("=== Scrape & Filter Details ===");
  result.urls.forEach((url, index) => {
    lines.push(
      ...formatResultDetail(
        url,
        index,
        result.scrapedResults[index],
        result.effectiveResults[index],
        result.filteredResults[index],
      ),
    );
  });

  lines.push("");
  lines.push("=== Bot Reply Preview ===");
  if (!result.wouldSend) {
    if (
      result.formatted &&
      !result.formatted.text &&
      result.imageDownload &&
      !result.imageDownload.ok
    ) {
      lines.push(
        "(Silent — image download failed and no text remains to send)",
      );
    } else {
      lines.push("(Silent — no reply would be sent)");
    }
    return lines.join("\n");
  }

  if (result.formatted?.text) {
    lines.push(result.formatted.text);
  }

  if (result.formatted?.image && result.imageDownload) {
    if (result.imageDownload.ok) {
      lines.push(
        `[Image] ${result.imageDownload.url} (${formatImageSummary(result.imageDownload)})`,
      );
    } else {
      lines.push(
        `[Image omitted — download failed, falling back to text-only] ${result.imageDownload.url}`,
      );
    }
  }

  return lines.join("\n");
}

const FallbackScraperLive = FallbackScraper.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
);

const AppLayer = Layer.merge(FetchHttpClient.layer, FallbackScraperLive).pipe(
  Layer.provideMerge(PreviewConfigFallbackLayer),
);

if (import.meta.main) {
  const parsed = parsePreviewArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(formatUsage());
    process.exit(0);
  }
  if (parsed.kind === "error") {
    console.error(`Error: ${parsed.message}\n`);
    console.error(formatUsage());
    process.exit(1);
  }

  const program = previewLinks(parsed.options).pipe(
    Effect.tap((result) =>
      Effect.sync(() => console.log(formatPreviewReport(result))),
    ),
    Effect.provide(AppLayer),
  );
  BunRuntime.runMain(program);
}
