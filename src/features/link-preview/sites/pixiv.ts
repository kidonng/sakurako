import type createMetascraper from "metascraper";

function isPixivHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "pixiv.net" || host.endsWith(".pixiv.net");
}

const PIXIV_ARTWORKS_REGEX = /^(?:\/[a-zA-Z-]+)?\/artworks\/(\d+)(?:\/.*)?$/;

function extractPixivArtworkId(url: URL): string | undefined {
  return url.pathname.match(PIXIV_ARTWORKS_REGEX)?.[1];
}

export const pixivRules = {
  pkgName: "site:pixiv",
  test: ({ url }: createMetascraper.RulesTestOptions) => {
    const urlObj = URL.parse(url);
    return Boolean(
      urlObj && isPixivHost(urlObj) && extractPixivArtworkId(urlObj),
    );
  },
  image: ({ url }: createMetascraper.RulesTestOptions) => {
    const urlObj = URL.parse(url);
    const illustId = urlObj ? extractPixivArtworkId(urlObj) : undefined;
    return illustId ? `https://pixiv.cat/${illustId}.jpg` : undefined;
  },
  fallbackImage: ({ htmlDom }: createMetascraper.RulesTestOptions) => {
    return (
      htmlDom('meta[property="og:image"]').attr("content") ||
      htmlDom('meta[property="twitter:image"]').attr("content") ||
      htmlDom('meta[name="twitter:image"]').attr("content")
    );
  },
} satisfies createMetascraper.Rules;
