import { describe, expect, it } from "bun:test";
import {
  isGenericIconUrl,
  isInvalidTitle,
  isTitleRedundantInMessage,
} from "../../../src/features/link-preview/DecisionHeuristics.ts";

describe("DecisionHeuristics", () => {
  describe("isInvalidTitle", () => {
    it("flags empty, undefined, and whitespace-only titles as invalid", () => {
      expect(isInvalidTitle(undefined)).toBe(true);
      expect(isInvalidTitle("")).toBe(true);
      expect(isInvalidTitle("   \n\t ")).toBe(true);
    });

    it("flags generic SPA placeholders as invalid", () => {
      expect(isInvalidTitle("React App")).toBe(true);
      expect(isInvalidTitle("react app")).toBe(true);
      expect(isInvalidTitle("Vite App")).toBe(true);
      expect(isInvalidTitle("Create React App")).toBe(true);
      expect(isInvalidTitle("Loading...")).toBe(true);
      expect(isInvalidTitle("加载中...")).toBe(true);
      expect(isInvalidTitle("加载中")).toBe(true);
    });

    it("flags standard error status titles as invalid", () => {
      expect(isInvalidTitle("404 Not Found")).toBe(true);
      expect(isInvalidTitle("404")).toBe(true);
      expect(isInvalidTitle("403 Forbidden")).toBe(true);
      expect(isInvalidTitle("500 Internal Server Error")).toBe(true);
      expect(isInvalidTitle("Not Found")).toBe(true);
      expect(isInvalidTitle("Error")).toBe(true);
      expect(isInvalidTitle("页面未找到")).toBe(true);
      expect(isInvalidTitle("网页不存在")).toBe(true);
    });

    it("accepts legitimate content titles", () => {
      expect(isInvalidTitle("Bliss (Windows XP)")).toBe(false);
      expect(isInvalidTitle("GitHub - Effect-TS/effect")).toBe(false);
      expect(isInvalidTitle("Hello World - My Personal Blog")).toBe(false);
      expect(isInvalidTitle("404 Ways to Optimize React")).toBe(false);
    });
  });

  describe("isGenericIconUrl", () => {
    it("flags undefined or empty URLs as generic/invalid", () => {
      expect(isGenericIconUrl(undefined)).toBe(true);
      expect(isGenericIconUrl("")).toBe(true);
    });

    it("flags URLs with icon, logo, favicon, avatar, or chevron keywords", () => {
      expect(isGenericIconUrl("https://example.com/assets/logo.png")).toBe(
        true,
      );
      expect(isGenericIconUrl("https://example.com/favicon.ico")).toBe(true);
      expect(
        isGenericIconUrl("https://example.com/static/user-avatar.jpg"),
      ).toBe(true);
      expect(
        isGenericIconUrl("https://example.com/images/nav-chevron.png"),
      ).toBe(true);
      expect(isGenericIconUrl("https://example.com/ui/arrow-right.png")).toBe(
        true,
      );
      expect(isGenericIconUrl("https://example.com/spinner.gif")).toBe(true);
      expect(isGenericIconUrl("https://example.com/placeholder.png")).toBe(
        true,
      );
      expect(isGenericIconUrl("https://example.com/icon-32x32.png")).toBe(true);
    });

    it("accepts legitimate content images", () => {
      expect(
        isGenericIconUrl(
          "https://i.ytimg.com/vi/AoNnbz237E0/maxresdefault.jpg",
        ),
      ).toBe(false);
      expect(
        isGenericIconUrl("https://example.com/uploads/2026/11/cover-photo.jpg"),
      ).toBe(false);
      expect(
        isGenericIconUrl("https://opengraph.githubassets.com/123/org/repo"),
      ).toBe(false);
    });
  });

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
          "DSA-6575-1",
          "debian火速跟进 www.security-tracker.debian.org/tracker/DSA-6575-1",
        ),
      ).toBe(false);
      expect(
        isTitleRedundantInMessage(
          "microserver-nat-traversal",
          "https://manateelazycat.github.io/2026/11/19/microserver-nat-traversal/",
        ),
      ).toBe(false);
    });

    it("does not match ASCII titles inside longer English words", () => {
      expect(
        isTitleRedundantInMessage(
          "Update",
          "Updated firmware notes https://example.com/fw",
        ),
      ).toBe(false);
      expect(
        isTitleRedundantInMessage(
          "Release",
          "PreRelease build ready https://example.com/build",
        ),
      ).toBe(false);
      expect(
        isTitleRedundantInMessage(
          "Release Notes",
          "Check Release Notes today https://example.com/notes",
        ),
      ).toBe(true);
    });

    it("returns false for short titles (normalized display width < 6) to avoid accidental hits", () => {
      expect(
        isTitleRedundantInMessage("Go", "Go check out https://go.dev"),
      ).toBe(false);
      expect(
        isTitleRedundantInMessage(
          "AI",
          "这篇关于 AI 的文章 https://example.com/a",
        ),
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
});
