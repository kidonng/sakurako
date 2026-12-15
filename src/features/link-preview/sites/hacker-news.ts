import type createMetascraper from "metascraper";
import type { SiteDisplayRule } from "../LinkPreviewSites.ts";

export const hackerNewsRules = {
  pkgName: "site:hacker-news",
  test: ({ url }: createMetascraper.RulesTestOptions) => {
    const urlObj = URL.parse(url);
    return Boolean(
      urlObj &&
      urlObj.hostname.toLowerCase() === "news.ycombinator.com" &&
      urlObj.pathname === "/item" &&
      urlObj.searchParams.has("id"),
    );
  },
  description: ({ htmlDom, url }: createMetascraper.RulesTestOptions) => {
    const titleline = htmlDom(".titleline");
    if (titleline.length === 0) {
      return undefined;
    }

    const titleAnchor = titleline.find("a").first();
    const href = titleAnchor.attr("href");
    if (!href) {
      return undefined;
    }

    const targetUrl = URL.parse(href, url);
    if (!targetUrl) {
      return undefined;
    }

    const targetHost = targetUrl.hostname.toLowerCase();
    const isHnHost =
      targetHost === "news.ycombinator.com" || targetHost === "ycombinator.com";

    if (isHnHost && targetUrl.pathname === "/item") {
      return undefined;
    }

    if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
      return undefined;
    }

    return targetUrl.href;
  },
} satisfies createMetascraper.Rules;

export const hackerNewsDisplayRule: SiteDisplayRule = {
  id: "hacker-news",
  match: (url) => url.hostname.toLowerCase() === "news.ycombinator.com",
  getPolicy: () => ({
    hideImage: true,
  }),
};
