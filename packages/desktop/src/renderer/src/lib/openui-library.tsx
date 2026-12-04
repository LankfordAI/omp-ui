import { createContext, useCallback, useContext, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  defineComponent,
  useFormName,
  useIsStreaming,
  useTriggerAction,
  type PromptOptions,
} from "@openuidev/react-lang";
import {
  Button as OpenUIButton,
  Card as OpenUICard,
  CardSourceContext,
  ContextCardBlock as OpenUIContextCardBlock,
  Image as OpenUIImage,
  ImageBlock as OpenUIImageBlock,
  ImageText as OpenUIImageText,
  ImageTextLarge as OpenUIImageTextLarge,
  ListBlock as OpenUIListBlock,
  ListItem as OpenUIListItem,
  VisualCardBlock as OpenUIVisualCardBlock,
  useCardSourceContext,
  type CardSource,
  type SourceWithFavicon,
} from "@openuidev/react-ui";
import {
  openuiChatAdditionalRules,
  openuiChatExamples,
  openuiChatLibrary,
} from "@openuidev/react-ui/genui-lib";
import { ChevronLeft, ChevronRight, Globe } from "lucide-react";
import { Markdown } from "../components/Markdown";
import { useTabMachine } from "../components/MarkdownMachineContext";
import { Modal } from "../components/ui";
import { cn } from "./cn";
import { openOpenUiExternalUrl, sanitizeOpenUiImageSrc } from "./openui-sanitize";
import { IS_ELECTRON } from "./platform";

/**
 * Optional notice sink provided by the enclosing OpenUI surface so blocked
 * external links or remote loopback addresses can display an inline notice.
 */
export const OpenUiNoticeContext = createContext<((message: string) => void) | null>(null);

export function useOpenUiNotice(): ((message: string) => void) | undefined {
  return useContext(OpenUiNoticeContext) ?? undefined;
}

/**
 * Renders the Card's bottom Sources strip without remote Google favicon URLs,
 * routing every external link click through `openOpenUiExternalUrl`.
 */
function SafeSourcesStrip(): ReactNode {
  const sources = useCardSourceContext();
  const machine = useTabMachine();
  const onNotice = useOpenUiNotice();

  if (sources.length === 0) return null;

  return (
    <div className="openui-listed-sources">
      <div className="openui-listed-sources-header">
        <span className="openui-listed-sources-header__title">Sources</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {sources.map((source, index) => {
          const url = typeof source.url === "string" ? source.url.trim() : "";
          const hasUrl = url !== "";
          const handleOpen = (): void => {
            if (!hasUrl) return;
            openOpenUiExternalUrl(url, { machine, isElectron: IS_ELECTRON, onNotice });
          };
          return (
            <div
              key={source.url ?? `${source.sourceName}-${index}`}
              className={cn(
                "openui-listed-source-item",
                hasUrl && "openui-listed-source-item--has-url cursor-pointer",
              )}
              data-source-id={index}
              role={hasUrl ? "button" : undefined}
              tabIndex={hasUrl ? 0 : undefined}
              onClick={hasUrl ? handleOpen : undefined}
              onKeyDown={
                hasUrl
                  ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        handleOpen();
                      }
                    }
                  : undefined
              }
            >
              <div className="openui-listed-source-item__header">
                <div className="openui-listed-source-item__logo flex items-center justify-center">
                  <Globe size={14} aria-hidden />
                </div>
                <span className="openui-listed-source-item__source-name">{source.sourceName}</span>
              </div>
              <div className="openui-listed-source-item__title">{source.title}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const BODY_SIZE_VARS: Record<string, string> = {
  small: "--openui-text-body-sm",
  default: "--openui-text-body-default",
  large: "--openui-text-body-lg",
  "small-heavy": "--openui-text-body-sm-heavy",
  "large-heavy": "--openui-text-body-lg-heavy",
};

const CITATION_RE = /\[(\d+)\]/g;

function extractCitationIndices(text: string, sourceCount: number): number[] {
  if (sourceCount === 0) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const match of text.matchAll(CITATION_RE)) {
    const n = Number.parseInt(match[1] ?? "", 10);
    if (n >= 1 && n <= sourceCount && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function CitationChips({ indices, sources }: { indices: number[]; sources: SourceWithFavicon[] }): ReactNode {
  const machine = useTabMachine();
  const onNotice = useOpenUiNotice();
  if (indices.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {indices.map((n) => {
        const source = sources[n - 1];
        if (!source) return null;
        const url = typeof source.url === "string" ? source.url.trim() : "";
        const hasUrl = url !== "";
        const handleClick = (): void => {
          if (!hasUrl) return;
          openOpenUiExternalUrl(url, { machine, isElectron: IS_ELECTRON, onNotice });
        };
        return (
          <button
            key={n}
            type="button"
            disabled={!hasUrl}
            onClick={handleClick}
            title={source.title}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border border-line bg-sunken px-2 py-0.5 text-xs text-ink-mid",
              hasUrl && "cursor-pointer hover:border-line-strong hover:text-ink",
            )}
          >
            <Globe size={11} aria-hidden />
            <span>[{n}]</span>
            <span className="max-w-[14rem] truncate">{source.sourceName}</span>
          </button>
        );
      })}
    </div>
  );
}

function chooseCodeFence(code: string): string {
  let longest = 2;
  for (const match of code.matchAll(/`+/g)) {
    if (match[0].length > longest) longest = match[0].length;
  }
  return "`".repeat(longest + 1);
}

function readRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function readNodeProps(value: unknown): Record<string, unknown> {
  const rec = readRecord(value);
  return readRecord(rec.props);
}

function withItemContext(action: unknown, itemContext: Record<string, unknown>): unknown {
  if (!action || typeof action !== "object") return action;
  const act = readRecord(action);
  const existingParams = readRecord(act.params);
  return {
    ...act,
    params: {
      ...existingParams,
      ...itemContext,
    },
  };
}

function renderSimpleTag(tagNode: unknown): ReactNode {
  const props = readNodeProps(tagNode);
  if (typeof props.text !== "string" || props.text === "") return null;
  return (
    <span className="inline-flex items-center rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-ink">
      {props.text}
    </span>
  );
}

const MAX_GALLERY_GRID = 5;

function getGalleryLayoutClass(count: number): string {
  switch (count) {
    case 1:
      return "openui-gallery--single";
    case 2:
      return "openui-gallery--double";
    case 3:
      return "openui-gallery--triple";
    case 4:
      return "openui-gallery--quad";
    default:
      return "openui-gallery--default";
  }
}

function SafeImageGallery({ images }: { images: Array<{ src: string; alt?: string; details?: string }> }): ReactNode {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const visible = useMemo(() => images.slice(0, MAX_GALLERY_GRID), [images]);
  const layoutClass = useMemo(() => getGalleryLayoutClass(images.length), [images.length]);

  const close = useCallback(() => setOpenIndex(null), []);
  const prev = useCallback(() => {
    setOpenIndex((idx) => (idx === null ? null : (idx - 1 + images.length) % images.length));
  }, [images.length]);
  const next = useCallback(() => {
    setOpenIndex((idx) => (idx === null ? null : (idx + 1) % images.length));
  }, [images.length]);

  if (images.length === 0) return null;
  const active = openIndex !== null ? images[openIndex] : null;

  return (
    <div className={cn("openui-gallery", layoutClass)}>
      <div className="openui-gallery__grid">
        {visible.map((image, index) => (
          <div
            key={`${image.src.slice(0, 32)}-${index}`}
            className={cn("openui-gallery__image", index === 0 && "openui-gallery__image--main")}
            onClick={() => setOpenIndex(index)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setOpenIndex(index);
              }
            }}
          >
            <img src={image.src} alt={image.alt || `Gallery image ${index + 1}`} />
          </div>
        ))}
        {images.length > MAX_GALLERY_GRID && (
          <div className="openui-gallery__show-all-button">
            <OpenUIButton variant="primary" size="small" onClick={() => setOpenIndex(0)}>
              Show All
            </OpenUIButton>
          </div>
        )}
      </div>
      {active !== null && openIndex !== null && (
        <Modal onClose={close} width="w-[46rem]">
          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-center overflow-hidden rounded bg-sunken">
              <img
                src={active.src}
                alt={active.alt || `Gallery image ${openIndex + 1}`}
                className="max-h-[70vh] max-w-full object-contain"
              />
            </div>
            {(active.details || active.alt) && (
              <p className="text-sm text-ink-mid">{active.details || active.alt}</p>
            )}
            {images.length > 1 && (
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={prev}
                  className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1 text-xs text-ink hover:bg-hover"
                >
                  <ChevronLeft size={14} /> Previous
                </button>
                <span className="text-xs text-ink-dim">
                  {openIndex + 1} / {images.length}
                </span>
                <button
                  type="button"
                  onClick={next}
                  className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1 text-xs text-ink hover:bg-hover"
                >
                  Next <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

const upstream = openuiChatLibrary.components;

const SafeCard = defineComponent({
  name: "Card",
  props: upstream.Card.props,
  description: upstream.Card.description,
  component: ({ props, renderNode }) => {
    const rawSources = Array.isArray(props.sources) ? (props.sources as CardSource[]) : [];
    const enrichedSources = useMemo<SourceWithFavicon[]>(
      () =>
        rawSources.map((source) => ({
          ...source,
          faviconUrl: "",
        })),
      [rawSources],
    );
    return (
      <CardSourceContext.Provider value={enrichedSources}>
        <OpenUICard
          width="full"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--openui-space-m)",
          }}
        >
          {renderNode(props.children)}
          <SafeSourcesStrip />
        </OpenUICard>
      </CardSourceContext.Provider>
    );
  },
});

const SafeMarkDownRenderer = defineComponent({
  name: "MarkDownRenderer",
  props: upstream.MarkDownRenderer.props,
  description: upstream.MarkDownRenderer.description,
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const text = props.textMarkdown == null ? "" : String(props.textMarkdown);
    const variant = props.variant ?? "clear";
    return (
      <div
        className={cn(
          "openui-markdown-renderer",
          variant === "card" && "rounded-lg border border-line bg-raised p-3",
          variant === "sunk" && "rounded-lg bg-sunken p-3",
        )}
      >
        <Markdown text={text} streaming={isStreaming} />
      </div>
    );
  },
});

const SafeTextContent = defineComponent({
  name: "TextContent",
  props: upstream.TextContent.props,
  description: upstream.TextContent.description,
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const sources = useCardSourceContext();
    const size = typeof props.size === "string" ? props.size : "default";
    const varName = BODY_SIZE_VARS[size] ?? BODY_SIZE_VARS.default;
    const style: CSSProperties | undefined =
      size === "default"
        ? undefined
        : ({
            "--openui-text-body-default": `var(${varName})`,
            "--openui-text-body-default-letter-spacing": `var(${varName}-letter-spacing)`,
            font: `var(${varName})`,
          } as CSSProperties);
    const text = props.text == null ? "" : String(props.text);
    const cited = useMemo(() => extractCitationIndices(text, sources.length), [text, sources.length]);
    return (
      <div className="openui-text-content" style={style}>
        <Markdown text={text} streaming={isStreaming} />
        <CitationChips indices={cited} sources={sources} />
      </div>
    );
  },
});

const SafeCodeBlock = defineComponent({
  name: "CodeBlock",
  props: upstream.CodeBlock.props,
  description: upstream.CodeBlock.description,
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const lang = typeof props.language === "string" ? props.language.replace(/[^a-zA-Z0-9_+-]/g, "") : "";
    const code = props.codeString == null ? "" : String(props.codeString);
    const fence = chooseCodeFence(code);
    const fenced = `${fence}${lang}\n${code}\n${fence}`;
    return <Markdown text={fenced} streaming={isStreaming} />;
  },
});

const SafeImage = defineComponent({
  name: "Image",
  props: upstream.Image.props,
  description: "Image with alt text and optional inline data:image/* or blob: URI (external http(s) URLs are blocked)",
  component: ({ props }) => {
    const safeSrc = sanitizeOpenUiImageSrc(props.src);
    if (safeSrc === null) return null;
    return <OpenUIImage src={safeSrc} alt={String(props.alt ?? "")} />;
  },
});

const SafeImageBlock = defineComponent({
  name: "ImageBlock",
  props: upstream.ImageBlock.props,
  description: "Image block with loading state; src must be an inline data:image/* or blob: URI (external http(s) URLs are blocked)",
  component: ({ props }) => {
    const safeSrc = sanitizeOpenUiImageSrc(props.src);
    if (safeSrc === null) return null;
    return <OpenUIImageBlock src={safeSrc} alt={props.alt ? String(props.alt) : undefined} />;
  },
});

const SafeImageGalleryComponent = defineComponent({
  name: "ImageGallery",
  props: upstream.ImageGallery.props,
  description: "Gallery grid of images with modal preview; each src must be an inline data:image/* or blob: URI (external http(s) URLs are blocked)",
  component: ({ props }) => {
    const raw = Array.isArray(props.images) ? props.images : [];
    const safeImages: Array<{ src: string; alt?: string; details?: string }> = [];
    for (const item of raw) {
      const entry = readRecord(item);
      const safeSrc = sanitizeOpenUiImageSrc(entry.src);
      if (safeSrc === null) continue;
      safeImages.push({
        src: safeSrc,
        alt: typeof entry.alt === "string" ? entry.alt : undefined,
        details: typeof entry.details === "string" ? entry.details : undefined,
      });
    }
    if (safeImages.length === 0) return null;
    return <SafeImageGallery images={safeImages} />;
  },
});

const SafeImageText = defineComponent({
  name: "ImageText",
  props: upstream.ImageText.props,
  description: "A small square image (thumbnail/avatar) with a title and optional subtitle. src must be an inline data:image/* or blob: URI (external http(s) URLs are blocked; prefer IconText when no inline image exists).",
  component: ({ props }) => {
    const safeSrc = sanitizeOpenUiImageSrc(props.src);
    if (safeSrc === null) {
      return (
        <div className="openui-image-text openui-image-text--horizontal">
          <div className="openui-image-text__content">
            <div className={cn("text-sm text-ink", props.bold && "font-semibold")}>{String(props.title ?? "")}</div>
            {props.subtitle && <div className="text-xs text-ink-mid">{String(props.subtitle)}</div>}
          </div>
        </div>
      );
    }
    return (
      <OpenUIImageText
        src={safeSrc}
        alt={props.alt}
        title={props.title}
        subtitle={props.subtitle}
        bold={props.bold}
        layout={props.layout}
        imageSize={props.imageSize}
      />
    );
  },
});

const SafeImageTextLarge = defineComponent({
  name: "ImageTextLarge",
  props: upstream.ImageTextLarge.props,
  description: "A full-width banner image above a bold title and optional subtitle. src must be an inline data:image/* or blob: URI (external http(s) URLs are blocked).",
  component: ({ props }) => {
    const safeSrc = sanitizeOpenUiImageSrc(props.src);
    if (safeSrc === null) {
      return (
        <div className="openui-image-text-large">
          <div className="openui-image-text-large__content">
            <div className="text-base font-semibold text-ink">{String(props.title ?? "")}</div>
            {props.subtitle && <div className="text-sm text-ink-mid">{String(props.subtitle)}</div>}
          </div>
        </div>
      );
    }
    return (
      <OpenUIImageTextLarge
        src={safeSrc}
        alt={props.alt}
        title={props.title}
        subtitle={props.subtitle}
      />
    );
  },
});

const SafeContextCardBlock = defineComponent({
  name: "ContextCardBlock",
  props: upstream.ContextCardBlock.props,
  description: upstream.ContextCardBlock.description,
  component: ({ props }) => {
    const triggerAction = useTriggerAction();
    const formName = useFormName();
    const isStreaming = useIsStreaming();
    const items: unknown[] = Array.isArray(props.items) ? props.items : [];
    const isClickable = Boolean(props.action) && !isStreaming;

    const getTitleText = (item: unknown): string => {
      const title = readNodeProps(item).title;
      if (typeof title === "string") return title;
      const text = readNodeProps(title).text;
      return typeof text === "string" ? text : "";
    };

    const handleItemClick = (index: number): void => {
      const item = items[index];
      if (!item || !props.action || isStreaming) return;
      const itemProps = readNodeProps(item);
      const { id, body, bgColor, bgImageSrc, bgImageAlt } = itemProps;
      const safeBg = sanitizeOpenUiImageSrc(bgImageSrc) ?? undefined;
      triggerAction(
        getTitleText(item) || (typeof id === "string" ? id : "") || `Context card ${index + 1}`,
        formName,
        withItemContext(props.action, {
          itemIndex: index,
          itemId: id,
          itemTitle: getTitleText(item),
          itemBody: body,
          itemBgColor: bgColor,
          itemBgImageSrc: safeBg,
          itemBgImageAlt: bgImageAlt,
        }) as never,
      );
    };

    return (
      <OpenUIContextCardBlock
        layout={props.layout ?? "grid"}
        responsive={props.responsive !== false}
        gap={props.gap}
        clickable={isClickable}
        onItemClick={handleItemClick}
        items={items.map((rawItem: unknown) => {
          const itemProps = readNodeProps(rawItem);
          const safeBg = sanitizeOpenUiImageSrc(itemProps.bgImageSrc) ?? undefined;
          return {
            id: typeof itemProps.id === "string" ? itemProps.id : undefined,
            title:
              typeof itemProps.title === "string"
                ? itemProps.title
                : renderSimpleTag(itemProps.title),
            body: typeof itemProps.body === "string" ? itemProps.body : "",
            bgColor: itemProps.bgColor as never,
            bgImageSrc: safeBg,
            bgImageAlt: safeBg && typeof itemProps.bgImageAlt === "string" ? itemProps.bgImageAlt : undefined,
          };
        })}
      />
    );
  },
});

const SafeVisualCardBlock = defineComponent({
  name: "VisualCardBlock",
  props: upstream.VisualCardBlock.props,
  description: upstream.VisualCardBlock.description,
  component: ({ props, renderNode }) => {
    const triggerAction = useTriggerAction();
    const formName = useFormName();
    const isStreaming = useIsStreaming();
    const items: unknown[] = Array.isArray(props.items) ? props.items : [];
    const isClickable = Boolean(props.action) && !isStreaming;

    const handleItemClick = (index: number): void => {
      const item = items[index];
      if (!item || !props.action || isStreaming) return;
      const itemProps = readNodeProps(item);
      const { id, body, tag, bgImageSrc, bgImageAlt } = itemProps;
      const bodyProps = readNodeProps(body);
      const bodyValue = typeof bodyProps.value === "string" ? bodyProps.value : undefined;
      const bodySubtext = typeof bodyProps.subtext === "string" ? bodyProps.subtext : undefined;
      const tagProps = readNodeProps(tag);
      const tagText = typeof tagProps.text === "string" ? tagProps.text : undefined;
      const safeBg = sanitizeOpenUiImageSrc(bgImageSrc) ?? undefined;
      triggerAction(
        bodyValue || tagText || (typeof id === "string" ? id : "") || `Visual card ${index + 1}`,
        formName,
        withItemContext(props.action, {
          itemIndex: index,
          itemId: id,
          itemTag: tagText,
          itemBody: bodyValue,
          itemBodySubtext: bodySubtext,
          itemBgImageSrc: safeBg,
          itemBgImageAlt: bgImageAlt,
        }) as never,
      );
    };

    return (
      <OpenUIVisualCardBlock
        layout={props.layout ?? "grid"}
        responsive={props.responsive !== false}
        gap={props.gap}
        clickable={isClickable}
        onItemClick={handleItemClick}
        items={items.map((rawItem: unknown) => {
          const itemProps = readNodeProps(rawItem);
          const safeBg = sanitizeOpenUiImageSrc(itemProps.bgImageSrc) ?? "";
          return {
            id: typeof itemProps.id === "string" ? itemProps.id : undefined,
            tag: renderSimpleTag(itemProps.tag),
            body: itemProps.body ? renderNode(itemProps.body) : null,
            bgImageSrc: safeBg,
            bgImageAlt: safeBg && typeof itemProps.bgImageAlt === "string" ? itemProps.bgImageAlt : undefined,
          };
        })}
      />
    );
  },
});

const SafeVisualCardItem = defineComponent({
  name: "VisualCardItem",
  props: upstream.VisualCardItem.props,
  description:
    "A single card inside a VisualCardBlock: a BoldText body panel, an optional Tag, and an optional inline data:image/* or blob: background image (pass null for bgImageSrc when no inline image exists; external http(s) URLs are blocked).",
  component: upstream.VisualCardItem.component,
});

const SafeListBlock = defineComponent({
  name: "ListBlock",
  props: upstream.ListBlock.props,
  description: upstream.ListBlock.description,
  component: ({ props }) => {
    const triggerAction = useTriggerAction();
    const items: unknown[] = Array.isArray(props.items) ? props.items : [];
    const requestedVariant = props.variant ?? "number";
    const size = props.size ?? "default";
    const listHasSubtitle = items.some((item: unknown) => Boolean(readNodeProps(item).subtitle));
    const sanitizedImages: Array<{ src: string; alt: string } | undefined> = items.map((item: unknown) => {
      const img = readRecord(readNodeProps(item).image);
      const safeSrc = sanitizeOpenUiImageSrc(img.src);
      if (safeSrc === null) return undefined;
      return {
        src: safeSrc,
        alt: typeof img.alt === "string" ? img.alt : "",
      };
    });
    const effectiveVariant =
      requestedVariant === "image" && sanitizedImages.some((img) => img !== undefined)
        ? "image"
        : "number";

    return (
      <OpenUIListBlock variant={effectiveVariant} size={size}>
        {items.map((rawItem: unknown, index: number) => {
          const itemProps = readNodeProps(rawItem);
          const title = String(itemProps.title ?? "");
          const subtitle = itemProps.subtitle ? String(itemProps.subtitle) : undefined;
          const actionLabel = itemProps.actionLabel ? String(itemProps.actionLabel) : undefined;
          const action = itemProps.action;
          const hasAction = Boolean(action);
          const handleClick = hasAction ? () => triggerAction(title, undefined, action as never) : undefined;
          return (
            <OpenUIListItem
              key={index}
              title={title}
              subtitle={subtitle}
              listHasSubtitle={listHasSubtitle}
              image={effectiveVariant === "image" ? sanitizedImages[index] : undefined}
              actionLabel={hasAction ? actionLabel : undefined}
              actionIcon={hasAction ? <ChevronRight size={16} /> : undefined}
              onClick={handleClick}
            />
          );
        })}
      </OpenUIListBlock>
    );
  },
});

/**
 * Hardened `omp-ui` OpenUI component library derived from `openuiChatLibrary`.
 * Preserves every upstream Zod prop schema so `toJSONSchema()` and positional
 * OpenUI Lang argument parsing stay 100% compatible with the upstream catalog.
 */
export const ompUiOpenUiLibrary = openuiChatLibrary.extend({
  components: {
    override: [
      SafeCard,
      SafeMarkDownRenderer,
      SafeTextContent,
      SafeCodeBlock,
      SafeImage,
      SafeImageBlock,
      SafeImageGalleryComponent,
      SafeImageText,
      SafeImageTextLarge,
      SafeContextCardBlock,
      SafeVisualCardBlock,
      SafeVisualCardItem,
      SafeListBlock,
    ],
  },
});

const REMOTE_IMAGE_URL_LINE_RE = /https?:\/\/[^\s"'`)>]+/i;

function sanitizeExampleForOmpUi(example: string): string {
  return example
    .split("\n")
    .map((line) => {
      if (line.startsWith("Example 3 —")) {
        return "Example 3 — Form response (help-me-choose/plan asks: inspiration cards FIRST, then a compact form):";
      }
      if (line.startsWith("Example 4 —")) {
        return "Example 4 — Recommendations with clickable cards and links (same pattern for products, movies, restaurants, articles):";
      }
      if (
        /(?:ContextCardItem|VisualCardItem|ImageBlock|ImageText|ImageTextLarge|\bImage\()/i.test(line) &&
        REMOTE_IMAGE_URL_LINE_RE.test(line)
      ) {
        // Preserve positional argument count when neutralizing an optional image URL slot.
        return line.replace(/,\s*"https?:\/\/[^"]*"/gi, ", null");
      }
      return line;
    })
    .join("\n");
}

const OMP_UI_ADDITIONAL_RULES: string[] = [
  ...openuiChatAdditionalRules.filter(
    (rule) =>
      !/Every image slot .* requires a REAL URL/i.test(rule) &&
      !/If no image URL is in context/i.test(rule),
  ),
  "External http(s) image URLs are blocked by omp-ui security policy; never emit external image URLs. Use Icon, charts, tinted gray ContextCardItems, or inline data:image/* URIs instead.",
  "Interactive @ToAssistant actions (FollowUpBlock, Button, clickable card blocks, Form submit) immediately send a user message into this live session when clicked.",
];

export const ompUiOpenUiPromptOptions: PromptOptions = {
  preamble:
    "Emit raw OpenUI Lang 1.0 inside omp-ui_render_ui({ title, ui }) starting with `root = Card([...])`. Do not wrap `ui` in markdown code fences, and do not repeat the card's contents in surrounding prose.",
  examples: openuiChatExamples.map(sanitizeExampleForOmpUi),
  additionalRules: OMP_UI_ADDITIONAL_RULES,
  toolCalls: false,
  bindings: true,
};
