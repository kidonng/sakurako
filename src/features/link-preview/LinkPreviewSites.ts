/* oxlint-disable effecttsgo/unstable-api-usage */
import type createMetascraper from "metascraper";
import { Effect, Predicate } from "effect";
import { HttpClient } from "effect/http";
import type { PageMetadata } from "./LinkPreview.ts";
import { danbooruDisplayRule, danbooruPostScraper } from "./sites/danbooru.ts";
import { githubDisplayRules } from "./sites/github.ts";
import { hackerNewsDisplayRule, hackerNewsRules } from "./sites/hacker-news.ts";
import { pixivRules } from "./sites/pixiv.ts";
import type { HttpFetchError } from "../../utils/HttpClient.ts";

// ============================================================================
// Stage 1: Pre-fetch site scrapers
// ============================================================================

export interface SiteScraper {
  readonly id: string;
  readonly match: (url: URL) => boolean;
  readonly scrape: (
    url: URL,
  ) => Effect.Effect<
    PageMetadata | undefined,
    HttpFetchError,
    HttpClient.HttpClient
  >;
}

const siteScrapers: ReadonlyArray<SiteScraper> = [danbooruPostScraper];

export function scrapeWithSiteOverride(
  url: URL,
): Effect.Effect<
  PageMetadata | undefined,
  HttpFetchError,
  HttpClient.HttpClient
> {
  const scraper = siteScrapers.find((entry) => entry.match(url));
  return scraper
    ? scraper.scrape(url)
    : Effect.succeed(undefined as PageMetadata | undefined);
}

// ============================================================================
// Stage 2: Native metascraper HTML extraction rules
// ============================================================================

export const siteMetascraperRules: ReadonlyArray<createMetascraper.Rules> = [
  hackerNewsRules,
  pixivRules,
];

// ============================================================================
// Stage 3: Post-scrape display policies
// ============================================================================

export interface SiteDisplayPolicy {
  readonly hideTitle?: boolean;
  readonly hideDescription?: boolean;
  readonly hideImage?: boolean;
}

interface SiteDisplayContext {
  readonly isSingle: boolean;
  readonly title?: string;
  readonly image?: string;
}

export interface SiteDisplayRule {
  readonly id: string;
  readonly match: (url: URL, context: SiteDisplayContext) => boolean;
  readonly getPolicy: (context: SiteDisplayContext) => SiteDisplayPolicy;
}

const siteDisplayRules: ReadonlyArray<SiteDisplayRule> = [
  ...githubDisplayRules,
  hackerNewsDisplayRule,
  danbooruDisplayRule,
];

export function getSiteDisplayPolicy(
  rawUrl: string | URL,
  context: SiteDisplayContext,
): SiteDisplayPolicy | undefined {
  const url = Predicate.isString(rawUrl) ? URL.parse(rawUrl) : rawUrl;
  if (!url) {
    return undefined;
  }
  return siteDisplayRules
    .find((rule) => rule.match(url, context))
    ?.getPolicy(context);
}
