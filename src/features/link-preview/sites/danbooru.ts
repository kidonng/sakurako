/* oxlint-disable effecttsgo/unstable-api-usage */
import { Effect } from "effect";
import { fetchDanbooruPost } from "../../danbooru/DanbooruClient.ts";
import { resolveDanbooruTitle } from "../../danbooru/DanbooruFormatter.ts";
import type { PageMetadata } from "../LinkPreview.ts";
import type { SiteDisplayRule, SiteScraper } from "../LinkPreviewSites.ts";

function isDonmaiHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "donmai.us" || host.endsWith(".donmai.us");
}

const DANBOORU_POST_REGEX = /^\/posts\/(\d+)/;

export const danbooruPostScraper: SiteScraper = {
  id: "danbooru-post",
  match: (url) => isDonmaiHost(url) && DANBOORU_POST_REGEX.test(url.pathname),
  scrape: (url) =>
    Effect.gen(function* () {
      const postMatch = url.pathname.match(DANBOORU_POST_REGEX);
      if (!postMatch || !postMatch[1]) {
        return undefined;
      }

      const post = yield* fetchDanbooruPost(url, postMatch[1]);

      const title = yield* resolveDanbooruTitle(post);
      const image = post.large_file_url ?? post.file_url;
      const fallbackImage = post.preview_file_url;

      return {
        url: url.href,
        title,
        image,
        fallbackImage,
      };
    }).pipe(
      Effect.catchTag(
        [
          "HttpNoContentError",
          "HttpRateLimitError",
          "HttpTimeoutError",
          "HttpNetworkError",
        ],
        () => Effect.succeed(undefined as PageMetadata | undefined),
      ),
    ),
};

export const danbooruDisplayRule: SiteDisplayRule = {
  id: "danbooru",
  match: isDonmaiHost,
  getPolicy: () => ({
    hideDescription: true,
  }),
};
