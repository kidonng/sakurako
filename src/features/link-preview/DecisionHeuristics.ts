import stringWidth from "string-width";

const INVALID_TITLE_PATTERNS = [
  /^(React App|Vite App|Create React App)$/i,
  /^(Loading(\.\.\.)?|加载中(\.\.\.)?)$/i,
  /^(404( Not Found)?|403( Forbidden)?|500( Internal Server Error)?|Not Found|Error)$/i,
  /^(页面未找到|网页不存在)$/i,
];

const GENERIC_ICON_PATTERNS = [
  /(^|[-_./])(logo|favicon|avatar|icon|chevron|arrow|spinner|placeholder)([-_./]|$)/i,
];

export function isInvalidTitle(title: string | undefined): boolean {
  if (!title) {
    return true;
  }
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return INVALID_TITLE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isGenericIconUrl(url: string | undefined): boolean {
  if (!url || url.trim().length === 0) {
    return true;
  }
  try {
    const parsed = new URL(url);
    const pathAndQuery = `${parsed.pathname}${parsed.search}`;
    return GENERIC_ICON_PATTERNS.some((pattern) => pattern.test(pathAndQuery));
  } catch {
    return GENERIC_ICON_PATTERNS.some((pattern) => pattern.test(url));
  }
}

const MIN_REDUNDANT_TITLE_WIDTH = 6;
const URL_PATTERN = /(?:https?:\/\/|\bwww\.)\S+/gi;
const EDGE_PUNCTUATION_PATTERN =
  /^[?!.,;:'"()[\]{}—–-]+|[?!.,;:'"()[\]{}—–-]+$/g;
const ASCII_ALNUM_PATTERN = /[a-z0-9]/;

function containsWithAsciiBoundaries(
  haystack: string,
  needle: string,
): boolean {
  const needsStartBoundary = ASCII_ALNUM_PATTERN.test(needle[0] ?? "");
  const needsEndBoundary = ASCII_ALNUM_PATTERN.test(
    needle[needle.length - 1] ?? "",
  );
  let offset = 0;
  while (offset <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, offset);
    if (idx === -1) {
      return false;
    }
    const prevOk =
      !needsStartBoundary ||
      idx === 0 ||
      !ASCII_ALNUM_PATTERN.test(haystack[idx - 1] ?? "");
    const nextIdx = idx + needle.length;
    const nextOk =
      !needsEndBoundary ||
      nextIdx === haystack.length ||
      !ASCII_ALNUM_PATTERN.test(haystack[nextIdx] ?? "");
    if (prevOk && nextOk) {
      return true;
    }
    offset = idx + 1;
  }
  return false;
}

function normalizeForContainment(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .replace(EDGE_PUNCTUATION_PATTERN, "")
    .trim();
}

export function isTitleRedundantInMessage(
  title: string | undefined,
  rawMessage: string,
): boolean {
  if (!title || !rawMessage) {
    return false;
  }
  const normalizedTitle = normalizeForContainment(title);
  if (
    normalizedTitle.length === 0 ||
    stringWidth(normalizedTitle) < MIN_REDUNDANT_TITLE_WIDTH
  ) {
    return false;
  }
  const messageWithoutUrls = rawMessage.replace(URL_PATTERN, " ");
  const normalizedMessage = normalizeForContainment(messageWithoutUrls);
  if (normalizedMessage.length === 0) {
    return false;
  }
  return containsWithAsciiBoundaries(normalizedMessage, normalizedTitle);
}
