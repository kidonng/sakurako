# Link Preview Two-Stage Title Filtering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refine link preview title filtering from a single overly permissive `0.3` check into a two-stage gate (page-specificity cascade + standalone-value check for title-only cards) paired with a local verbatim-in-message heuristic.

**Architecture:** `DecisionHeuristics.ts` adds a URL-stripping, punctuation-normalized verbatim-duplicate check (`isTitleRedundantInMessage`) that only drops title-only cards locally and never short-circuits cards with images or descriptions. `DecisionFilter.ts` replaces `title_is_meaningful` (`0.3`) with `title_is_page_specific` (`0.5`, cascade-drops entire preview including images on failure) and conditional `title_has_standalone_value` (`0.5`, asked only when no candidate image and not locally redundant, enforced only when no image or description survives).

**Tech Stack:** TypeScript, Bun (`bun:test`), Effect 4, `string-width`, OpenRouter Decisions API (`noul` questions).

**Spec:** `.superpowers/specs/2026-12-15-link-preview-title-filtering-design.md`

## Global Constraints

- Explicit `.ts` extensions in all local relative imports (`allowImportingTsExtensions: true`, `verbatimModuleSyntax: true`).
- Never mock global `fetch`; use `makeTestHttpClient` from `test/TestHttpClient.ts`.
- Keep Linux Kernel commit message style (avoid Conventional Commits).
- Preserve `DEFAULT_THRESHOLD = 0.7` for `description_has_substantive_info` and `standard_is_sufficient`, and keep the anchor invariant (must retain surviving `title` or `image`).
- Never drop a card containing a valid `image` (or surviving `description`) due to title redundancy alone (Option 2: keep title as caption when page is valid and has image/description).
- Thresholds pinned by spec: `DEFAULT_TITLE_SPECIFICITY_THRESHOLD = 0.5`, `DEFAULT_TITLE_STANDALONE_THRESHOLD = 0.5`.

## Review Focus

- **URL text in `user_message` must not trigger verbatim-in-message match**: when `user_message` contains `https://security-tracker.debian.org/tracker/DSA-6575-1` or a hyphenated slug URL, stripping URLs before matching prevents URL tokens from being mistaken for user-written prose (pinned in Task 1).
- **Short title accidentally appearing inside unrelated prose**: titles with normalized display width `< 6` (e.g. `"Go"`, `"AI"`, `"News"`) must return `false` from `isTitleRedundantInMessage` so normal sentences don't false-trigger (pinned in Task 1).
- **Verbatim-duplicate title with a promotional description (no image)**: must NOT be dropped locally before checking the description, must skip Q2, and MUST still be dropped after the model strips the promotional description (`< 0.7`) so the redundant title doesn't leak as a title-only card (pinned in Task 2).
- **Verbatim-duplicate title with a valid content image**: must NOT be dropped locally or by Stage 2, must skip Q2, and must retain both `title` and `image` once Q1 passes (pinned in Task 2).
- **Deep-link site-shell title scoring between `0.3` and `0.5` with a non-icon OG banner** (CVE / UnWall regression guard): scoring `0.35` on Q1 must cascade-drop the entire preview including the image under the raised `0.5` threshold (pinned in Task 2).

---

### Task 1: Add Local Verbatim Title-in-Message Heuristic

**Files:**
- Modify: `src/features/link-preview/DecisionHeuristics.ts`
- Test: `test/features/link-preview/DecisionHeuristics.test.ts`

**Interfaces:**
- Consumes: `stringWidth` from `"string-width"`
- Produces: `export function isTitleRedundantInMessage(title: string | undefined, rawMessage: string): boolean` in `src/features/link-preview/DecisionHeuristics.ts`

- [ ] **Step 1: Write failing tests for `isTitleRedundantInMessage` in `test/features/link-preview/DecisionHeuristics.test.ts`**

Add a `describe("isTitleRedundantInMessage", ...)` block importing `isTitleRedundantInMessage` from `../../../src/features/link-preview/DecisionHeuristics.ts`:

```ts
describe("isTitleRedundantInMessage", () => {
  it("returns true when message already contains the title verbatim (LazyCat case)", () => {
    expect(
      isTitleRedundantInMessage(
        "为什么懒猫微服的内网穿透比 Tailscale 更适合国内?",
        "为什么懒猫微服的内网穿透比 Tailscale 更适合国内?\nhttps://manateelazycat.github.io/2026/11/19/microserver-nat-traversal/",
      ),
    ).toBe(true);
  });

  it("matches across full-width/half-width punctuation, case, and whitespace differences", () => {
    expect(
      isTitleRedundantInMessage(
        "为什么懒猫微服的内网穿透比 Tailscale 更适合国内?",
        "为什么懒猫微服的内网穿透比  tailscale  更适合国内？ https://example.com/post",
      ),
    ).toBe(true);
  });

  it("ignores URL text when checking message containment (does not match slug or URL ID)", () => {
    expect(
      isTitleRedundantInMessage(
        "DSA-6575-1",
        "debian火速跟进\nhttps://security-tracker.debian.org/tracker/DSA-6575-1",
      ),
    ).toBe(false);
    expect(
      isTitleRedundantInMessage(
        "microserver-nat-traversal",
        "https://manateelazycat.github.io/2026/11/19/microserver-nat-traversal/",
      ),
    ).toBe(false);
  });

  it("returns false for short titles (normalized display width < 6) to avoid accidental hits", () => {
    expect(
      isTitleRedundantInMessage("Go", "Go check out https://go.dev"),
    ).toBe(false);
    expect(
      isTitleRedundantInMessage("AI", "这篇关于 AI 的文章 https://example.com/a"),
    ).toBe(false);
    expect(
      isTitleRedundantInMessage("News", "Latest News https://example.com"),
    ).toBe(false);
  });

  it("returns false when message summarizes in another language or title is empty", () => {
    expect(
      isTitleRedundantInMessage(
        "Meet the Candidates for the openSUSE Board Election 2026",
        "openSUSE 2026 年董事会投票已开始，5 名候选人将竞争 3 个席位。https://news.opensuse.org/2026/11/19/opensuse-board-election-2026-candidates/",
      ),
    ).toBe(false);
    expect(isTitleRedundantInMessage(undefined, "some message")).toBe(false);
    expect(isTitleRedundantInMessage("   ", "some message")).toBe(false);
    expect(isTitleRedundantInMessage("Valid Article Title", "")).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test test/features/link-preview/DecisionHeuristics.test.ts`
Expected: FAIL (`isTitleRedundantInMessage` is not exported from `DecisionHeuristics.ts`).

- [ ] **Step 3: Implement `isTitleRedundantInMessage` in `src/features/link-preview/DecisionHeuristics.ts`**

Add `export function isTitleRedundantInMessage(title: string | undefined, rawMessage: string): boolean`:
- Strip `https?://\S+` occurrences from `rawMessage` first.
- Normalize both `title` and URL-stripped `rawMessage` via a private helper `normalizeForContainment(text: string): string`:
  - `text.normalize("NFKC").toLowerCase()` (handles full-width `？`/`！`/`：`/alphanumerics automatically)
  - Normalize curly quotes (`[‘’]` -> `'`, `[“”]` -> `"`) and collapse `\s+` to a single space, trim, and strip trailing/leading punctuation `[?!.,;:'"()[\]{}—–-]+`.
- Return `false` if `normalizedTitle.length === 0`, `normalizedMessage.length === 0`, or `stringWidth(normalizedTitle) < 6`.
- Return `normalizedMessage.includes(normalizedTitle)`.

- [ ] **Step 4: Run tests and checks to verify Task 1 passes**

Run: `bun test test/features/link-preview/DecisionHeuristics.test.ts && bun run check && bun run lint`
Expected: All tests in `DecisionHeuristics.test.ts` PASS, zero type/lint errors.

- [ ] **Step 5: Commit Task 1**

Stage `src/features/link-preview/DecisionHeuristics.ts` and `test/features/link-preview/DecisionHeuristics.test.ts`, and commit using Linux Kernel commit style (`link-preview: Add local verbatim title-in-message heuristic`).

---

### Task 2: Upgrade `DecisionFilter` to Two-Stage Title Filtering and Update Tests

**Files:**
- Modify: `src/features/link-preview/DecisionFilter.ts`
- Test: `test/features/link-preview/DecisionFilter.test.ts`
- Test: `test/features/link-preview/LinkPreviewBot.test.ts:785-847`

**Interfaces:**
- Consumes: `isGenericIconUrl`, `isInvalidTitle`, `isTitleRedundantInMessage` from `./DecisionHeuristics.ts`
- Produces: Existing `filterPreviewResults` signature unchanged in `src/features/link-preview/DecisionFilter.ts`; Decisions question keys `${key}_title_is_page_specific` (threshold `0.5`) and `${key}_title_has_standalone_value` (threshold `0.5`).

- [ ] **Step 1: Update existing question-key assertions and add failing tests for two-stage title filtering**

In `test/features/link-preview/DecisionFilter.test.ts`:
- Update existing `preview_*_title_is_meaningful` key assertions/mocks (lines ~343, 870, 875, 920, 974, 990, 1023) to `preview_*_title_is_page_specific` (and for pure-title tests like line 342, expect both `preview_1_title_is_page_specific` and `preview_1_title_has_standalone_value`).
- Update the cascade test (`cascade-fails entire preview when title score is below 0.3`) to assert threshold `0.5` (e.g., score `0.35` with a non-icon OG image still cascade-drops the entire preview, guarding the CVE / UnWall regression).
- Add targeted tests for the new behavior:
  1. `locally filters title-only card when title is verbatim in user_message (LazyCat case) without calling OpenRouter` — assert HTTP mock is NOT called and result is `Filtered` (also covers fallback/no-key mode).
  2. `keeps title and image when title is verbatim in user_message but valid image exists, without asking standalone question` — assert `preview_0_title_is_page_specific` IS asked, `preview_0_title_has_standalone_value` is NOT asked, and result is `Success` with both `title` and `image`.
  3. `does not ask standalone question when valid image exists (Report URI / CoolApk / NASA case)` — assert `preview_0_title_is_page_specific` IS asked, `preview_0_title_has_standalone_value` is NOT asked, and card survives when Q1 >= `0.5`.
  4. `filters title-only card when Q1 passes but Q2 standalone value is below 0.5 (Debian DSA-6575-1 case)` — Q1 = `0.85`, Q2 = `0.2`, no image/description -> result is `Filtered` and info log mentions `non-standalone title` and `0.2`.
  5. `keeps title-only card when both Q1 and Q2 pass >= 0.5 (openSUSE editorialized title case)` — Q1 = `0.9`, Q2 = `0.85`, no image/description -> result is `Success` with `title`.
  6. `drops verbatim-duplicate title card when accompanying promotional description is stripped by model (no image)` — user message contains exact title, page has promotional description and no image; assert Q1 and description question ARE asked, Q2 is NOT asked; when Q1 = `0.9` and description = `0.2`, result is `Filtered`.
  7. `keeps verbatim-duplicate title card when accompanying substantive description passes >= 0.7 (no image)` — same setup as #6, but description = `0.9` -> result is `Success` retaining both `title` and `description`.
  8. `cascade-drops deep-link site-shell title with non-icon OG image when Q1 scores 0.35 < 0.5 (CVE / UnWall case)` — Q1 = `0.35`, `image = "https://unwall.app/og-card.png"`, `description` high score -> result is `Filtered`.

In `test/features/link-preview/LinkPreviewBot.test.ts`:
- Update line 804 from `preview_0_title_is_meaningful` to `preview_0_title_is_page_specific`.

- [ ] **Step 2: Run tests to verify the new tests fail**

Run: `bun test test/features/link-preview/DecisionFilter.test.ts test/features/link-preview/LinkPreviewBot.test.ts`
Expected: FAIL on the new question keys, `0.5` threshold, local verbatim filtering, and Q2 standalone logic.

- [ ] **Step 3: Implement two-stage title filtering in `src/features/link-preview/DecisionFilter.ts`**

Update `src/features/link-preview/DecisionFilter.ts`:
- Import `isTitleRedundantInMessage` from `./DecisionHeuristics.ts`.
- Replace `DEFAULT_TITLE_THRESHOLD = 0.3` with:
  ```ts
  const DEFAULT_TITLE_SPECIFICITY_THRESHOLD = 0.5;
  const DEFAULT_TITLE_STANDALONE_THRESHOLD = 0.5;
  ```
- Replace `makeTitleQuestion` with two builders:
  - `makeTitleSpecificityQuestion(key: string): DecisionsNoulQuestion`:
    - `instructions`: ``Evaluate whether `previews.${key}.title` is a genuine, page-specific title for `previews.${key}.url`, rather than an error/loading shell or a generic site-wide name, tagline, or container label.``
    - `criteria.true`: `The title identifies this specific page, article, post, author feed (e.g. "various的动态"), media item, or advisory ID (e.g. "DSA-6575-1"). For a site root homepage URL, the site's own name or tagline is also valid.`
    - `criteria.false`: `The title is an unhydrated SPA shell, loading/error state (e.g. "React App", "404 Not Found", "Loading..."), OR for a deep-linked URL pointing to a specific item/article/record, the title is only a generic site-wide brand name, homepage tagline, or static container label (e.g. "Vulnerability-Lookup", "UnWall | Read Full Articles Without Paywalls", "Shared note") that reveals nothing about the specific target.`
  - `makeTitleStandaloneQuestion(key: string, hasImages: boolean = false): DecisionsNoulQuestion`:
    - `instructions`: when `hasImages` is true, reference ``the user's message and attached images in `state` ``; otherwise reference `` `user_message` `` — asking whether showing only `previews.${key}.title` (with no image or description) provides meaningful context or readability value beyond `previews.${key}.url` and the user context.
    - `criteria.true`: `The title adds real context or readability: for example, an editorialized headline distinct from the URL slug (even if the user summarized the topic in another language), or a formatted natural-language title noticeably easier to read than a long hyphenated or encoded URL slug.`
    - `criteria.false`: `The title is a verbatim or near-verbatim duplicate of text already provided by the user, or a bare opaque identifier, code, or short token already plainly readable verbatim in the URL (e.g. "DSA-6575-1" from ".../DSA-6575-1") that adds neither semantic context nor readability.`
- Update `applyLocalHeuristics(rawMessage: string, results: ReadonlyArray<ScrapingResult>)`:
  - After checking `isInvalidTitle(rawTitle)` and computing `candidateImage` / `candidateFallbackImage` / `survivingTitle`, check `hasRawDescription = item.data.description !== undefined && item.data.description.trim().length > 0`.
  - If `!candidateImage && !hasRawDescription && survivingTitle && isTitleRedundantInMessage(survivingTitle, rawMessage)`, return `ScrapingFiltered({ url: item.data.url })`.
- In `filterPreviewResults`:
  - Track `specificityAskedKeys`, `standaloneAskedKeys`, and `locallyRedundantTitleKeys` (per-preview `isTitleRedundantInMessage(rawTitle, rawMessage)`).
  - For each entry with `hasRawTitle`:
    - Always add `${key}_title_is_page_specific` (`makeTitleSpecificityQuestion(key)`).
    - If `!entry.data.image && !isLocallyRedundant`, add `${key}_title_has_standalone_value` (`makeTitleStandaloneQuestion(key, hasImages)`).
  - During evaluation:
    - **Stage 1 (Page specificity cascade)**: lookup `answers[\`${key}_title_is_page_specific\`] ?? answers[key]`. If `score === undefined || score < DEFAULT_TITLE_SPECIFICITY_THRESHOLD`, log info `Filtered link preview for ${item.data.url} (invalid/generic title, score: ${scoreText})` and push `ScrapingFiltered`.
    - **Description evaluation**: keep existing `>= threshold` (`0.7`) and `expanded` logic unchanged.
    - **Stage 2 (Standalone check when `!candidateImage && !survivingDescription && hasRawTitle`)**:
      - If `locallyRedundantTitleKeys.has(key)`: log info `Filtered link preview for ${item.data.url} (redundant title in user message, no surviving image/description)` and push `ScrapingFiltered`.
      - Else if `standaloneAskedKeys.has(key)`: lookup `answers[\`${key}_title_has_standalone_value\`] ?? answers[key]`. If `score === undefined || score < DEFAULT_TITLE_STANDALONE_THRESHOLD`, log info `Filtered link preview for ${item.data.url} (non-standalone title, score: ${scoreText})` and push `ScrapingFiltered`.
    - Anchor check and `Success` assembly remain unchanged.

- [ ] **Step 4: Run full test suite, type check, lint, and knip**

Run: `bun test && bun run check && bun run lint && bun run knip`
Expected: All tests PASS, zero type errors, zero lint errors, zero unused exports.

- [ ] **Step 5: Commit Task 2**

Stage `src/features/link-preview/DecisionFilter.ts`, `test/features/link-preview/DecisionFilter.test.ts`, and `test/features/link-preview/LinkPreviewBot.test.ts`, and commit using Linux Kernel commit style (`link-preview: Split title filtering into page-specificity and standalone gates`).
