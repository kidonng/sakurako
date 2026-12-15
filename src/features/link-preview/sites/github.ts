import type { SiteDisplayRule } from "../LinkPreviewSites.ts";

const GITHUB_AUTO_OG_IMAGE_HOST = "opengraph.githubassets.com";
const GITHUB_REPO_PATH_REGEX = /^\/([^/]+)\/([^/]+)\/?$/;
const GITHUB_AUTO_OG_PATH_REGEX =
  /^\/[^/]+\/[^/]+(?:\/(?:issues|pull|discussions)\/\d+)?\/?$/;

function isGithubAutoOgPage(url: URL): boolean {
  return (
    url.hostname.toLowerCase() === "github.com" &&
    GITHUB_AUTO_OG_PATH_REGEX.test(url.pathname)
  );
}

function isGithubAutoOgImage(rawImage?: string): boolean {
  if (!rawImage) {
    return false;
  }
  let imageUrl: URL;
  try {
    imageUrl = new URL(rawImage);
  } catch {
    return false;
  }
  return (
    (imageUrl.protocol === "http:" || imageUrl.protocol === "https:") &&
    imageUrl.hostname.toLowerCase() === GITHUB_AUTO_OG_IMAGE_HOST
  );
}

function isGithubRepoWithRedundantDescription(
  url: URL,
  title?: string,
): boolean {
  if (url.hostname.toLowerCase() !== "github.com" || !title) {
    return false;
  }
  const match = url.pathname.match(GITHUB_REPO_PATH_REGEX);
  if (!match) {
    return false;
  }
  const slug = `${match[1]}/${match[2]}`.toLowerCase();
  const normalizedTitle = title.trim().toLowerCase();
  const withoutPrefix = normalizedTitle.startsWith("github - ")
    ? normalizedTitle.slice("github - ".length)
    : normalizedTitle;
  if (!withoutPrefix.startsWith(slug)) {
    return false;
  }
  const suffix = withoutPrefix.slice(slug.length);
  return suffix === "" || suffix.startsWith(":") || suffix.startsWith(" · ");
}

const githubDisplayRule: SiteDisplayRule = {
  id: "github",
  match: (url, context) =>
    isGithubAutoOgPage(url) && isGithubAutoOgImage(context.image),
  getPolicy: ({ isSingle }) => ({
    hideDescription: true,
    hideTitle: isSingle,
  }),
};

const githubRepoDisplayRule: SiteDisplayRule = {
  id: "github-repo",
  match: (url, context) =>
    isGithubRepoWithRedundantDescription(url, context.title),
  getPolicy: () => ({
    hideDescription: true,
  }),
};

export const githubDisplayRules: ReadonlyArray<SiteDisplayRule> = [
  githubDisplayRule,
  githubRepoDisplayRule,
];
