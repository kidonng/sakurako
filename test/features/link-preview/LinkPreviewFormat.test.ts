import { describe, expect, it } from "bun:test";
import {
  BlockedHostError,
  formatPreview,
  type ScrapingResult,
} from "../../../src/features/link-preview/LinkPreview.ts";
import {
  HttpNotFoundError,
  HttpTimeoutError,
} from "../../../src/utils/HttpClient.ts";

describe("formatPreview", () => {
  it("returns null when all results are failures", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Failure",
        url: "https://a.com",
        error: new HttpNotFoundError({
          url: "https://a.com",
          status: 404,
          statusText: "Not Found",
          detail: "HTTP status 404",
        }),
      },
      {
        _tag: "Failure",
        url: "https://b.com",
        error: new HttpTimeoutError({
          url: "https://b.com",
          detail: "Timeout",
        }),
      },
    ];
    expect(formatPreview(results)).toBeNull();
  });

  it("formats single successful URL with all metadata", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com",
          title: "My Title",
          description: "My Description",
          image: "https://example.com/pic.jpg",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "My Title\n> My Description",
      image: "https://example.com/pic.jpg",
    });
  });

  it("formats single successful URL with title and image but no description", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com",
          title: "My Title",
          image: "https://example.com/pic.jpg",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "My Title",
      image: "https://example.com/pic.jpg",
    });
  });

  it("preserves fallbackImage for single successful URL when provided", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://www.pixiv.net/artworks/82775556",
          title: "Artwork Title",
          image: "https://pixiv.cat/82775556.jpg",
          fallbackImage:
            "https://embed.pixiv.net/decorate.php?illust_id=82775556",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "Artwork Title",
      image: "https://pixiv.cat/82775556.jpg",
      fallbackImage: "https://embed.pixiv.net/decorate.php?illust_id=82775556",
    });
  });

  it("returns null for single successful URL when title and image are missing", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com",
          description: "My Description",
        },
      },
    ];
    expect(formatPreview(results)).toBeNull();
  });

  it("formats single successful URL with missing title when image is present", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com",
          description: "My Description",
          image: "https://example.com/pic.jpg",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "> My Description",
      image: "https://example.com/pic.jpg",
    });
  });

  it("formats single successful URL omitting description when missing", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com",
          title: "Just Title",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "Just Title",
      image: undefined,
    });
  });

  it("formats multiple URLs with numbering, picking only the first image", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://first.com",
          title: "First Title",
          description: "First Desc",
          image: "https://first.com/img1.png",
        },
      },
      {
        _tag: "Success",
        data: {
          url: "https://second.com",
          title: "Second Title",
          description: "Second Desc",
          image: "https://second.com/img2.png",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "1. First Title\n> First Desc\n2. Second Title\n> Second Desc",
      image: "https://first.com/img1.png",
    });
  });

  it("formats multi-link with partial failures and picks first available image", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Failure",
        url: "https://fail.com",
        error: new HttpNotFoundError({
          url: "https://fail.com",
          status: 404,
          detail: "HTTP status 404",
        }),
      },
      {
        _tag: "Success",
        data: {
          url: "https://has-img.com",
          title: "Success Title",
          image: "https://has-img.com/img.png",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "1. [提取失败：HTTP 404]\n2. Success Title",
      image: "https://has-img.com/img.png",
    });
  });
  it("formats multiple URLs with mixed successes and failures using TaggedError message", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: { url: "https://success.com", title: "Success Title" },
      },
      {
        _tag: "Failure",
        url: "https://fail.com",
        error: new HttpNotFoundError({
          url: "https://fail.com",
          status: 404,
          statusText: "Not Found",
          detail: "HTTP status 404",
        }),
      },
      {
        _tag: "Failure",
        url: "http://127.0.0.1",
        error: new BlockedHostError({
          url: "http://127.0.0.1",
          hostname: "127.0.0.1",
        }),
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.text).toBe(
      "1. Success Title\n2. [提取失败：HTTP 404 Not Found]\n3. [提取失败：Blocked private or local address]",
    );
  });

  it("truncates long titles and descriptions in multi-link output", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://long.com",
          title: "中".repeat(60),
          description: "a".repeat(120),
        },
      },
      {
        _tag: "Success",
        data: {
          url: "https://short.com",
          title: "Short",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.text).toContain("1. " + "中".repeat(48) + "...");
    expect(formatted?.text).toContain("> " + "a".repeat(97) + "...");
    expect(formatted?.text).toContain("2. Short");
  });

  it("formats single github.com repo link hiding title and description when auto-generated OG image is present", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://github.com/kidonng/sakurako",
          title: "GitHub - kidonng/sakurako",
          description: "A QQ bot",
          image: "https://opengraph.githubassets.com/repo/kidonng/sakurako",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "",
      image: "https://opengraph.githubassets.com/repo/kidonng/sakurako",
    });
  });

  it("preserves title and hides redundant description for single github.com repo link with custom social preview image", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://github.com/meta/docusaurus",
          title:
            "GitHub - meta/docusaurus: Easy to maintain open source documentation websites.",
          description:
            "Easy to maintain open source documentation websites. - meta/docusaurus",
          image:
            "https://repository-images.githubusercontent.com/94911145/64c53280-0d22-11eb-8c92-1c4f0a8a5968",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "GitHub - meta/docusaurus: Easy to maintain open source documentation websites.",
      image:
        "https://repository-images.githubusercontent.com/94911145/64c53280-0d22-11eb-8c92-1c4f0a8a5968",
    });
  });

  it("preserves title and hides redundant description for single github.com repo link without image", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://github.com/kidonng/sakurako",
          title: "GitHub - kidonng/sakurako: A QQ bot",
          description:
            "A QQ bot. Contribute to kidonng/sakurako development by creating an account on GitHub.",
        },
      },
    ];
    expect(formatPreview(results)).toEqual({
      text: "GitHub - kidonng/sakurako: A QQ bot",
      image: undefined,
    });
  });

  it("preserves title and description for github.com org, PR sub-tab, and file links", () => {
    const orgResult = formatPreview([
      {
        _tag: "Success",
        data: {
          url: "https://github.com/MorpheApp/",
          title: "Morphe",
          description: "Morphe organization on GitHub",
          image: "https://avatars.githubusercontent.com/u/246280111?s=280&v=4",
        },
      },
    ]);
    expect(orgResult).toEqual({
      text: "Morphe\n> Morphe organization on GitHub",
      image: "https://avatars.githubusercontent.com/u/246280111?s=280&v=4",
    });

    const prChangesResult = formatPreview([
      {
        _tag: "Success",
        data: {
          url: "https://github.com/zed-industries/zed/pull/66733/changes",
          title: "Reverse ACP options by author · Pull Request #66733",
          description: "Changes in PR #66733",
          image: "https://avatars.githubusercontent.com/u/2111074?s=400&v=4",
        },
      },
    ]);
    expect(prChangesResult).toEqual({
      text: "Reverse ACP options by author · Pull Request #66733\n> Changes in PR #66733",
      image: "https://avatars.githubusercontent.com/u/2111074?s=400&v=4",
    });

    const fileResult = formatPreview([
      {
        _tag: "Success",
        data: {
          url: "https://github.com/kidonng/sakurako/blob/main/package.json",
          title: "sakurako/package.json at main · kidonng/sakurako",
          description: "A QQ bot",
          image: "https://opengraph.githubassets.com/repo/kidonng/sakurako",
        },
      },
    ]);
    expect(fileResult).toEqual({
      text: "sakurako/package.json at main · kidonng/sakurako\n> A QQ bot",
      image: "https://opengraph.githubassets.com/repo/kidonng/sakurako",
    });
  });

  it("formats single github.com PR link hiding title and description when auto-generated OG image is present", () => {
    const formatted = formatPreview([
      {
        _tag: "Success",
        data: {
          url: "https://github.com/zed-industries/zed/pull/66733",
          title: "Reverse ACP options · Pull Request #66733",
          description: "PR description",
          image:
            "https://opengraph.githubassets.com/abc/zed-industries/zed/pull/66733",
        },
      },
    ]);
    expect(formatted).toEqual({
      text: "",
      image:
        "https://opengraph.githubassets.com/abc/zed-industries/zed/pull/66733",
    });
  });

  it("formats multi-link containing github.com hiding redundant repo descriptions while keeping non-repo descriptions", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://github.com/kidonng/sakurako",
          title: "GitHub - kidonng/sakurako: A QQ bot",
          description: "A QQ bot",
          image: "https://opengraph.githubassets.com/repo/kidonng/sakurako",
        },
      },
      {
        _tag: "Success",
        data: {
          url: "https://github.com/meta/docusaurus",
          title:
            "GitHub - meta/docusaurus: Easy to maintain open source documentation websites.",
          description:
            "Easy to maintain open source documentation websites. - meta/docusaurus",
          image:
            "https://repository-images.githubusercontent.com/94911145/64c53280-0d22-11eb-8c92-1c4f0a8a5968",
        },
      },
      {
        _tag: "Success",
        data: {
          url: "https://github.com/zed-industries/zed/pull/66733/changes",
          title: "Reverse ACP options · Pull Request #66733",
          description: "Changes in PR #66733",
          image: "https://avatars.githubusercontent.com/u/2111074?s=400&v=4",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "1. GitHub - kidonng/sakurako: A QQ bot\n2. GitHub - meta/docusaurus: Easy to maintain open source documentation websites.\n3. Reverse ACP options · Pull Request #66733\n> Changes in PR #66733",
      image: "https://opengraph.githubassets.com/repo/kidonng/sakurako",
    });
  });

  it("formats news.ycombinator.com link displaying description as external link without image", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://news.ycombinator.com/item?id=50268380",
          title: "Git for the US Code | Hacker News",
          description: "https://lexifina.com/blog/git-for-the-us-code",
          image: "https://news.ycombinator.com/y18.svg",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "Git for the US Code | Hacker News\n> https://lexifina.com/blog/git-for-the-us-code",
      image: undefined,
    });
  });

  it("filters out SVG image in single and multi-link formatPreview even if present in metadata", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com/page",
          title: "Example Title",
          image: "https://example.com/vector.svg?query=1",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.image).toBeUndefined();
  });

  it("formats Danbooru link by hiding description", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://danbooru.donmai.us/posts/12459835",
          title: "moriya suwako (touhou) drawn by moni_monico | Danbooru",
          description: "View this 1536x2048 455 KB image",
          image:
            "https://cdn.donmai.us/original/3f/83/3f838e2c11d37cf557cf3f7ac284895b.jpg",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "moriya suwako (touhou) drawn by moni_monico | Danbooru",
      image:
        "https://cdn.donmai.us/original/3f/83/3f838e2c11d37cf557cf3f7ac284895b.jpg",
    });
  });

  it("returns null when single link is filtered", () => {
    const results: ScrapingResult[] = [
      { _tag: "Filtered", url: "https://example.com" },
    ];
    expect(formatPreview(results)).toBeNull();
  });

  it("returns null when all multiple links are filtered or failed", () => {
    const results: ScrapingResult[] = [
      { _tag: "Filtered", url: "https://example1.com" },
      {
        _tag: "Failure",
        url: "https://example2.com",
        error: new HttpTimeoutError({
          url: "https://example2.com",
          detail: "Timeout",
        }),
      },
      { _tag: "Filtered", url: "https://example3.com" },
    ];
    expect(formatPreview(results)).toBeNull();
  });

  it("formats multiple links with partial filtered placeholders and preserves valid image", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Filtered",
        url: "https://filtered-news.com",
      },
      {
        _tag: "Success",
        data: {
          url: "https://useful-blog.com",
          title: "Useful Title",
          description: "Useful Desc",
          image: "https://useful-blog.com/cover.png",
        },
      },
      {
        _tag: "Filtered",
        url: "https://t.me/promo",
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted).toEqual({
      text: "1. [已过滤]\n2. Useful Title\n> Useful Desc\n3. [已过滤]",
      image: "https://useful-blog.com/cover.png",
    });
  });

  it("does not use image from a filtered link even if first in list", () => {
    const results: ScrapingResult[] = [
      {
        _tag: "Filtered",
        url: "https://ad-banner.com",
      },
      {
        _tag: "Success",
        data: {
          url: "https://valid.com",
          title: "Valid Title",
          image: "https://valid.com/picture.jpg",
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.image).toBe("https://valid.com/picture.jpg");
  });

  it("uses standard truncation (width 100) when expanded is false or undefined", () => {
    const longDesc =
      "数字资产硬件钱包公司 Ballet Global 创始人 Bobby Lee 在彭博电视采访中表示，币安被盗比特币大概率无法追回，冻结资产不等于成功追回，仅稳定币仍有追回可能。目前币安已暂停充提并承诺全额赔付，约 30 亿美元涉案资产被冻结，但比特币市场未现大幅抛售。#币安被盗##加密货币#";
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        data: {
          url: "https://example.com/news",
          title: "新闻标题",
          description: longDesc,
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.text).toBe(
      "新闻标题\n> 数字资产硬件钱包公司 Ballet Global 创始人 Bobby Lee 在彭博电视采访中表示，币安被盗比特币大概率无...",
    );
  });

  it("uses extended truncation (width 280) when expanded is true", () => {
    const longDesc =
      "数字资产硬件钱包公司 Ballet Global 创始人 Bobby Lee 在彭博电视采访中表示，币安被盗比特币大概率无法追回，冻结资产不等于成功追回，仅稳定币仍有追回可能。目前币安已暂停充提并承诺全额赔付，约 30 亿美元涉案资产被冻结，但比特币市场未现大幅抛售。#币安被盗##加密货币#";
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        expanded: true,
        data: {
          url: "https://example.com/news",
          title: "新闻标题",
          description: longDesc,
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.text).toBe(`新闻标题\n> ${longDesc}`);
  });

  it("uses extended truncation for multiple items when expanded is true", () => {
    const longDesc =
      "数字资产硬件钱包公司 Ballet Global 创始人 Bobby Lee 在彭博电视采访中表示，币安被盗比特币大概率无法追回，冻结资产不等于成功追回，仅稳定币仍有追回可能。目前币安已暂停充提并承诺全额赔付，约 30 亿美元涉案资产被冻结，但比特币市场未现大幅抛售。#币安被盗##加密货币#";
    const results: ScrapingResult[] = [
      {
        _tag: "Success",
        expanded: true,
        data: {
          url: "https://example.com/news1",
          title: "新闻一",
          description: longDesc,
        },
      },
      {
        _tag: "Success",
        expanded: false,
        data: {
          url: "https://example.com/news2",
          title: "新闻二",
          description: longDesc,
        },
      },
    ];
    const formatted = formatPreview(results);
    expect(formatted?.text).toBe(
      `1. 新闻一\n> ${longDesc}\n2. 新闻二\n> 数字资产硬件钱包公司 Ballet Global 创始人 Bobby Lee 在彭博电视采访中表示，币安被盗比特币大概率无...`,
    );
  });
});
