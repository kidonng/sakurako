/* oxlint-disable effecttsgo/unstable-api-usage */
import { Effect, Predicate, Redacted, Schema } from "effect";
import stringWidth from "string-width";
import { HttpClientRequest } from "effect/http";
import { fetchJson } from "../../utils/HttpClient.ts";
import {
  DEFAULT_DESCRIPTION_MAX_WIDTH,
  isScrapingResult,
  ScrapingFiltered,
  type ScrapingResult,
} from "./LinkPreview.ts";
import { truncate } from "../../utils/TextWidth.ts";
import {
  isGenericIconUrl,
  isInvalidTitle,
  isTitleRedundantInMessage,
} from "./DecisionHeuristics.ts";

export const OPENROUTER_DECISIONS_URL =
  "https://openrouter.ai/api/alpha/decisions";
const DEFAULT_THRESHOLD = 0.7;
const DEFAULT_TITLE_SPECIFICITY_THRESHOLD = 0.5;
const DEFAULT_TITLE_STANDALONE_THRESHOLD = 0.5;

interface DecisionsNoulCriteria {
  readonly true: string;
  readonly false: string;
}

interface DecisionsNoulQuestion {
  readonly type: "noul";
  readonly instructions: string;
  readonly criteria: DecisionsNoulCriteria;
}

export interface DecisionsImageUrlPart {
  readonly type: "image_url";
  readonly image_url: {
    readonly url: string;
  };
}

interface DecisionsStateContext {
  readonly user_message: string;
  readonly previews: Record<
    string,
    {
      readonly url: string;
      readonly title?: string;
      readonly description?: string;
      readonly standard_truncated?: string;
    }
  >;
}

type DecisionsState =
  | DecisionsStateContext
  | ReadonlyArray<DecisionsStateContext | DecisionsImageUrlPart>;

interface DecisionsRequest {
  readonly model: string;
  readonly state: DecisionsState;
  readonly questions: Record<string, DecisionsNoulQuestion>;
}

const DecisionsAnswerSchema = Schema.Struct({
  type: Schema.optional(Schema.String),
  noul: Schema.optional(Schema.Finite),
});
const DecisionsResponseSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  answers: Schema.optional(Schema.Record(Schema.String, DecisionsAnswerSchema)),
  usage: Schema.optional(
    Schema.Struct({
      input_tokens: Schema.optional(Schema.Finite),
      output_tokens: Schema.optional(Schema.Finite),
      cost: Schema.optional(Schema.Finite),
    }),
  ),
});

class DecisionFilterError extends Schema.TaggedError<
  DecisionFilterError,
  {
    readonly brand: unique symbol;
  }
>()("DecisionFilterError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `DecisionFilterError: ${String(this.cause)}`;
  }
}

const makeTitleSpecificityQuestion = (key: string): DecisionsNoulQuestion => ({
  type: "noul",
  instructions: `Evaluate whether \`previews.${key}.title\` is a genuine, page-specific title for \`previews.${key}.url\`, rather than an error/loading shell or a generic site-wide name, tagline, or container label.`,
  criteria: {
    true: 'The title identifies this specific page, article, post, author feed (e.g. "various的动态"), media item, or advisory ID (e.g. "DSA-6575-1"). For a site root homepage URL, the site\'s own name or tagline is also valid.',
    false:
      'The title is an unhydrated SPA shell, loading/error state (e.g. "React App", "404 Not Found", "Loading..."), OR for a deep-linked URL pointing to a specific item/article/record, the title is only a generic site-wide brand name, homepage tagline, or static container label (e.g. "Vulnerability-Lookup", "UnWall | Read Full Articles Without Paywalls", "Shared note") that reveals nothing about the specific target.',
  },
});

const makeTitleStandaloneQuestion = (
  key: string,
  hasImages: boolean = false,
): DecisionsNoulQuestion => ({
  type: "noul",
  instructions: hasImages
    ? `Assuming only \`previews.${key}.title\` would be shown as a link preview (with no preview image or description), evaluate whether it provides meaningful context or readability value beyond \`previews.${key}.url\`, the user's message, and attached images in \`state\`.`
    : `Assuming only \`previews.${key}.title\` would be shown as a link preview (with no preview image or description), evaluate whether it provides meaningful context or readability value beyond \`previews.${key}.url\` and \`user_message\`.`,
  criteria: {
    true: "The title adds real context or readability: for example, an editorialized headline distinct from the URL slug (even if the user summarized the topic in another language), or a formatted natural-language title noticeably easier to read than a long hyphenated or encoded URL slug.",
    false:
      'The title is a verbatim or near-verbatim duplicate of text already provided by the user, or a bare opaque identifier, code, or short token already plainly readable verbatim in the URL (e.g. "DSA-6575-1" from ".../DSA-6575-1") that adds neither semantic context nor readability.',
  },
});

const makeDescriptionQuestion = (
  key: string,
  hasImages: boolean = false,
): DecisionsNoulQuestion => ({
  type: "noul",
  instructions: hasImages
    ? `Evaluate whether \`previews.${key}.description\` offers substantive incremental knowledge compared to the user's message and attached images in \`state\`.`
    : `Evaluate whether \`previews.${key}.description\` offers substantive incremental knowledge compared to \`user_message\`.`,
  criteria: {
    true: hasImages
      ? "The description contains distinct, substantive details, technical explanations, or factual reporting absent from the user's message and attached images."
      : "The description contains distinct, substantive details, technical explanations, or factual reporting absent from `user_message`.",
    false: hasImages
      ? "The description is redundant with the user's message or attached images, vacuous, generic site shell text (e.g. login wall, cookie banner), or promotional noise."
      : "The description is redundant with `user_message`, vacuous, generic site shell text (e.g. login wall, cookie banner), or promotional noise.",
  },
});

const makeSufficiencyQuestion = (key: string): DecisionsNoulQuestion => ({
  type: "noul",
  instructions: `Is \`previews.${key}.standard_truncated\` sufficient on its own to convey the essential incremental information?`,
  criteria: {
    true: "The essential new facts are already clear within `standard_truncated`, so expanding is unnecessary.",
    false:
      "Crucial new facts or core conclusions only appear in the tail of `description` and are lost in `standard_truncated`.",
  },
});

function applyLocalHeuristics(
  rawMessage: string,
  results: ReadonlyArray<ScrapingResult>,
): ReadonlyArray<ScrapingResult> {
  const isSuccess = isScrapingResult("Success");
  return results.map((item) => {
    if (!isSuccess(item)) {
      return item;
    }
    const rawTitle = item.data.title;
    const rawDescription = item.data.description;
    const rawImage = item.data.image;
    const rawFallbackImage = item.data.fallbackImage;

    const hasRawTitle = rawTitle !== undefined && rawTitle.trim().length > 0;
    if (hasRawTitle && isInvalidTitle(rawTitle)) {
      return ScrapingFiltered({ url: item.data.url });
    }

    const candidateImage =
      rawImage && !isGenericIconUrl(rawImage) ? rawImage : undefined;
    const candidateFallbackImage =
      rawFallbackImage && !isGenericIconUrl(rawFallbackImage)
        ? rawFallbackImage
        : undefined;

    const survivingTitle = hasRawTitle ? rawTitle : undefined;
    const hasRawDescription =
      rawDescription !== undefined && rawDescription.trim().length > 0;

    if (!survivingTitle && !candidateImage) {
      return ScrapingFiltered({ url: item.data.url });
    }

    if (
      !candidateImage &&
      !hasRawDescription &&
      survivingTitle &&
      isTitleRedundantInMessage(survivingTitle, rawMessage)
    ) {
      return ScrapingFiltered({ url: item.data.url });
    }

    return {
      ...item,
      data: {
        ...item.data,
        title: survivingTitle,
        image: candidateImage,
        fallbackImage: candidateFallbackImage,
      },
    };
  });
}

export const filterPreviewResults = Effect.fn(
  "DecisionFilter.filterPreviewResults",
)(function* (
  rawMessage: string,
  results: ReadonlyArray<ScrapingResult>,
  apiKey?: Redacted.Redacted<string>,
  model?: string,
  threshold: number = DEFAULT_THRESHOLD,
  userImages?: ReadonlyArray<string>,
) {
  const localResults = applyLocalHeuristics(rawMessage, results);
  const resolvedModel = model?.trim();

  if (!apiKey || !resolvedModel || localResults.length === 0) {
    return localResults;
  }

  const isSuccess = isScrapingResult("Success");
  const successEntries = localResults.flatMap((item, index) =>
    isSuccess(item) ? [{ index, data: item.data }] : [],
  );

  if (successEntries.length === 0) {
    return localResults;
  }

  const filterEffect = Effect.gen(function* () {
    const previews: Record<
      string,
      {
        readonly url: string;
        readonly title?: string;
        readonly description?: string;
        readonly standard_truncated?: string;
      }
    > = {};
    const questions: Record<string, DecisionsNoulQuestion> = {};
    const sufficiencyAskedKeys = new Set<string>();
    const specificityAskedKeys = new Set<string>();
    const standaloneAskedKeys = new Set<string>();
    const locallyRedundantTitleKeys = new Set<string>();

    const hasImages = Boolean(userImages && userImages.length > 0);
    for (const entry of successEntries) {
      const key = `preview_${entry.index}`;
      const rawTitle = entry.data.title;
      const rawDescription = entry.data.description;

      const hasRawTitle = rawTitle !== undefined && rawTitle.trim().length > 0;
      const isLocallyRedundant =
        hasRawTitle && isTitleRedundantInMessage(rawTitle, rawMessage);
      if (isLocallyRedundant) {
        locallyRedundantTitleKeys.add(key);
      }

      const isLongDescription =
        rawDescription !== undefined &&
        stringWidth(rawDescription) > DEFAULT_DESCRIPTION_MAX_WIDTH;
      const standardTruncated = rawDescription
        ? truncate(rawDescription, DEFAULT_DESCRIPTION_MAX_WIDTH)
        : undefined;

      previews[key] = {
        url: entry.data.url,
        title: hasRawTitle ? rawTitle : undefined,
        description: rawDescription,
        standard_truncated: standardTruncated,
      };

      if (hasRawTitle) {
        specificityAskedKeys.add(key);
        questions[`${key}_title_is_page_specific`] =
          makeTitleSpecificityQuestion(key);
        if (!entry.data.image && !isLocallyRedundant) {
          standaloneAskedKeys.add(key);
          questions[`${key}_title_has_standalone_value`] =
            makeTitleStandaloneQuestion(key, hasImages);
        }
      }

      if (rawDescription !== undefined && rawDescription.trim().length > 0) {
        questions[`${key}_description_has_substantive_info`] =
          makeDescriptionQuestion(key, hasImages);
        if (isLongDescription) {
          sufficiencyAskedKeys.add(key);
          questions[`${key}_standard_is_sufficient`] =
            makeSufficiencyQuestion(key);
        }
      }
    }

    let answers: Record<string, typeof DecisionsAnswerSchema.Type> = {};

    if (Object.keys(questions).length > 0) {
      const stateContext: DecisionsStateContext = {
        user_message: rawMessage,
        previews,
      };
      const state: DecisionsState =
        userImages && userImages.length > 0
          ? [
              stateContext,
              ...userImages.map((url): DecisionsImageUrlPart => ({
                type: "image_url",
                image_url: { url },
              })),
            ]
          : stateContext;

      const payload: DecisionsRequest = {
        model: resolvedModel,
        state,
        questions,
      };

      const request = yield* HttpClientRequest.post(
        OPENROUTER_DECISIONS_URL,
      ).pipe(
        HttpClientRequest.bearerToken(Redacted.value(apiKey)),
        HttpClientRequest.bodyJson(payload),
      );

      const responseData = yield* fetchJson(
        request,
        DecisionsResponseSchema,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new DecisionFilterError({
              cause: cause.detail ?? cause.message,
            }),
        ),
      );

      if (!responseData.answers) {
        return yield* new DecisionFilterError({
          cause: "Missing or invalid 'answers' envelope in Decisions response",
        });
      }

      answers = responseData.answers ?? {};
    }

    const updated: ScrapingResult[] = [];
    for (let index = 0; index < localResults.length; index++) {
      const item = localResults[index]!;
      if (!isSuccess(item)) {
        updated.push(item);
        continue;
      }
      const key = `preview_${index}`;
      const rawTitle = item.data.title;
      const rawDescription = item.data.description;
      const candidateImage = item.data.image;
      const candidateFallbackImage = item.data.fallbackImage;

      // Stage 1: Title page-specificity evaluation (cascade gate)
      const hasRawTitle = rawTitle !== undefined && rawTitle.trim().length > 0;
      let titleSpecific = true;
      let specificityScore: number | undefined = undefined;
      if (hasRawTitle && specificityAskedKeys.has(key)) {
        const specificityAnswer =
          answers[`${key}_title_is_page_specific`] ?? answers[key];
        specificityScore = Predicate.isNumber(specificityAnswer?.noul)
          ? specificityAnswer.noul
          : undefined;
        if (
          specificityScore === undefined ||
          specificityScore < DEFAULT_TITLE_SPECIFICITY_THRESHOLD
        ) {
          titleSpecific = false;
        }
      }

      // Title cascade: if title was present and invalid/generic shell, drop entire preview
      if (hasRawTitle && !titleSpecific) {
        const scoreText =
          specificityScore !== undefined ? String(specificityScore) : "unknown";
        yield* Effect.logInfo(
          `Filtered link preview for ${item.data.url} (invalid/generic title, score: ${scoreText})`,
        );
        updated.push(ScrapingFiltered({ url: item.data.url }));
        continue;
      }

      // Description evaluation
      let survivingDescription: string | undefined = undefined;
      let expanded = false;
      if (rawDescription !== undefined && rawDescription.trim().length > 0) {
        const descAnswer =
          answers[`${key}_description_has_substantive_info`] ??
          answers[`${key}_has_substantive_info`] ??
          answers[key];
        const descScore = Predicate.isNumber(descAnswer?.noul)
          ? descAnswer.noul
          : undefined;
        const descPassed = descScore !== undefined && descScore >= threshold;
        if (descPassed) {
          survivingDescription = rawDescription;
          if (sufficiencyAskedKeys.has(key)) {
            const sufficiencyAnswer = answers[`${key}_standard_is_sufficient`];
            const sufficiencyScore = Predicate.isNumber(sufficiencyAnswer?.noul)
              ? sufficiencyAnswer.noul
              : undefined;
            if (
              sufficiencyScore !== undefined &&
              sufficiencyScore < threshold
            ) {
              expanded = true;
            }
          }
        } else {
          const scoreText =
            descScore !== undefined ? String(descScore) : "unknown";
          yield* Effect.logInfo(
            `Stripped link preview description for ${item.data.url} (score: ${scoreText})`,
          );
        }
      }

      // Stage 2: Title standalone value check (only when no image or description survives)
      if (!candidateImage && !survivingDescription && hasRawTitle) {
        if (locallyRedundantTitleKeys.has(key)) {
          yield* Effect.logInfo(
            `Filtered link preview for ${item.data.url} (redundant title in user message, no surviving image/description)`,
          );
          updated.push(ScrapingFiltered({ url: item.data.url }));
          continue;
        }
        if (standaloneAskedKeys.has(key)) {
          const standaloneAnswer =
            answers[`${key}_title_has_standalone_value`] ?? answers[key];
          const standaloneScore = Predicate.isNumber(standaloneAnswer?.noul)
            ? standaloneAnswer.noul
            : undefined;
          if (
            standaloneScore === undefined ||
            standaloneScore < DEFAULT_TITLE_STANDALONE_THRESHOLD
          ) {
            const scoreText =
              standaloneScore !== undefined
                ? String(standaloneScore)
                : "unknown";
            yield* Effect.logInfo(
              `Filtered link preview for ${item.data.url} (non-standalone title, score: ${scoreText})`,
            );
            updated.push(ScrapingFiltered({ url: item.data.url }));
            continue;
          }
        }
      }

      const survivingTitle =
        hasRawTitle && titleSpecific ? rawTitle : undefined;

      // Anchor invariant: preview must have at least surviving title or image
      if (!survivingTitle && !candidateImage) {
        yield* Effect.logInfo(
          `Filtered link preview for ${item.data.url} (lacks surviving title or image anchor)`,
        );
        updated.push(ScrapingFiltered({ url: item.data.url }));
        continue;
      }

      updated.push({
        ...item,
        data: {
          ...item.data,
          title: survivingTitle,
          description: survivingDescription,
          image: candidateImage,
          fallbackImage: candidateFallbackImage,
        },
        expanded,
      });
    }

    return updated;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `Decision filter failed, falling back to original preview: ${String(error)}`,
      ).pipe(Effect.as(localResults)),
    ),
  );

  return yield* filterEffect;
});
