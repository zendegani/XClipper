import type { ExtractedContent, TweetMetadata } from '../types/messages';
import { isAllowedImageUrl } from './media';
import type { Settings } from './settings';

export interface PostProcessOptions {
  includeMetadata: boolean;
  downloadImages: boolean;
  videoAttachments?: { renderedUrl: string; downloadUrl: string }[];
  inlineStats?: boolean;
  obsidianFriendly?: boolean;
  filenameTemplate?: string;
  // Comma-separated tags template used only by the Obsidian-friendly schema.
  // Same placeholder vocabulary as filename templates. Empty/undefined falls
  // back to DEFAULT_TAGS_TEMPLATE so existing users see no change.
  obsidianTagsTemplate?: string;
  // Per-field opt-out for the YAML frontmatter. Undefined → emit every field
  // (legacy behavior). A `false` entry suppresses that field; missing keys are
  // treated as enabled so newly-added fields don't silently disappear for
  // users with an older saved map.
  frontmatterFields?: Record<string, boolean>;
}

export const FRONTMATTER_FIELDS_DEFAULT = [
  'author',
  'handle',
  'source',
  'date',
  'type',
  'likes',
  'reposts',
  'replies',
  'bookmarks',
  'views',
  'reposted_by',
  'reposted_at',
] as const;

export const FRONTMATTER_FIELDS_OBSIDIAN = [
  'title',
  'source',
  'author',
  'author_name',
  'handle',
  'published',
  'created',
  'type',
  'description',
  'tags',
  'likes',
  'reposts',
  'replies',
  'bookmarks',
  'views',
  'reposted_by',
  'reposted_at',
] as const;

export const FILENAME_PLACEHOLDERS = ['date', 'datetime', 'handle', 'author', 'id', 'slug', 'type'] as const;
export const TAGS_PLACEHOLDERS = [...FILENAME_PLACEHOLDERS] as const;

// Reproduces the pre-feature behavior exactly: `tags: [clippings, x, <type>]`
// in the Obsidian-friendly frontmatter. Persisted as the empty-string sentinel
// in storage so the default can evolve without forcing a re-save.
export const DEFAULT_TAGS_TEMPLATE = 'clippings, x, {type}';

const DESCRIPTION_MAX_CHARS = 200;

export function todayISODate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isoToDateOnly(iso: string): string {
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : iso;
}

// Pull a short, plain-text preview from the markdown body. Drops the
// author H1, frontmatter, blockquotes, list bullets, link/image syntax,
// and emoji-prefixed UI lines so the description reads like prose.
export function buildDescription(markdown: string, data: ExtractedContent): string {
  let body = markdown.slice(skipContext(data, markdown));
  body = body.replace(/^---[\s\S]*?---\s*/m, '');
  body = body.replace(/^# .*$/m, '');
  const lines = body.split('\n');
  const kept: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('>')) continue;
    if (line.startsWith('---')) continue;
    if (/^!\[/.test(line)) continue;
    kept.push(line);
    if (kept.join(' ').length >= DESCRIPTION_MAX_CHARS + 80) break;
  }
  let text = kept.join(' ');
  text = text.replace(/!\[[^\]]*\]\([^)]+\)/g, '');
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  text = text.replace(/[*_`]/g, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length <= DESCRIPTION_MAX_CHARS) return text;
  return text.slice(0, DESCRIPTION_MAX_CHARS).replace(/\s+\S*$/, '') + '…';
}

export function buildTitle(data: ExtractedContent): string {
  if (data.type === 'article' && data.title) return data.title;
  const noun = data.type === 'thread' ? 'Thread' : 'Post';
  return `${noun} by ${data.author.handle} on X`;
}

function yamlEscape(value: string): string {
  // Quote when the value contains characters that would break a bare scalar.
  if (/[:#\n"'\\]/.test(value) || /^[\s-]/.test(value) || /\s$/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return `"${value}"`;
}

function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const k = n / 1000;
    return (k < 10 ? k.toFixed(1) : Math.round(k).toString()) + 'K';
  }
  const m = n / 1_000_000;
  return (m < 10 ? m.toFixed(1) : Math.round(m).toString()) + 'M';
}

function buildStatsLine(m: TweetMetadata): string {
  const parts: string[] = [];
  if (m.replies !== undefined) parts.push(`💬 ${formatCount(m.replies)}`);
  if (m.reposts !== undefined) parts.push(`🔁 ${formatCount(m.reposts)}`);
  if (m.likes !== undefined) parts.push(`❤️ ${formatCount(m.likes)}`);
  if (m.bookmarks !== undefined) parts.push(`🔖 ${formatCount(m.bookmarks)}`);
  if (m.views !== undefined) parts.push(`👁 ${formatCount(m.views)}`);
  return parts.join(' · ');
}

export interface PostProcessResult {
  markdown: string;
  filename: string;
  type: ExtractedContent['type'];
  images: { url: string; filename: string }[];
}

// Single source of truth: "Save images locally" only takes effect when the
// action actually writes a file. Clipboard copies must keep absolute URLs
// since they can't carry sibling files.
export function resolveDownloadImages(
  action: 'download' | 'copy',
  userToggle: boolean
): boolean {
  return action === 'download' && userToggle === true;
}

// Single source of truth for Settings → postProcess options. Every Markdown
// export path goes through here so a new setting is wired once, not per call
// site (#135 was five call sites missing the tags template). Callers spread in
// only what is specific to their call: videoAttachments, or downloadImages:
// false in zip mode.
export function markdownOptions(
  settings: Settings,
  intent: 'download' | 'copy' | 'obsidian'
): PostProcessOptions {
  // "Add to Obsidian" is *the* Obsidian path — force the Obsidian schema
  // regardless of the toggle, and leave images as remote URLs: the deeplink
  // carries Markdown via URL, not a folder of sibling files.
  const obsidianFriendly = intent === 'obsidian' || settings.obsidianFriendly;
  return {
    includeMetadata: settings.includeMetadata,
    downloadImages: intent === 'obsidian' ? false : resolveDownloadImages(intent, settings.downloadImages),
    inlineStats: settings.inlineStats,
    obsidianFriendly,
    filenameTemplate: settings.filenameTemplate.trim(),
    obsidianTagsTemplate: settings.obsidianTagsTemplate.trim(),
    frontmatterFields: obsidianFriendly ? settings.frontmatterFieldsObsidian : settings.frontmatterFields,
  };
}

// Strip characters that would break a filename on at least one major FS.
// Leaves Unicode letters/digits alone — Chrome's downloads.download sanitizes
// further on Windows, but we want to keep e.g. CJK handles readable.
function sanitizeFilenamePart(s: string): string {
  return s.replace(/[/\\:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
}

function slugify(text: string, max = 60): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
}

// Compact filesystem-safe datetime: YYYY-MM-DD_HHMM (UTC). Avoids colons
// (Windows) and spaces.
function isoToDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return isoToDateOnly(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`
  );
}

// Plain-text preview for {slug} on non-article tweets: drop frontmatter, the
// author H1, blockquote markers, and link/image syntax so the slug reads like
// the tweet body.
function previewForSlug(data: ExtractedContent): string {
  if (data.type === 'article' && data.title) return data.title;
  let body = data.markdown.slice(skipContext(data, data.markdown));
  body = body.replace(/^---[\s\S]*?---\s*/m, '');
  body = body.replace(/^# .*$/m, '');
  body = body.replace(/!\[[^\]]*\]\([^)]+\)/g, '');
  body = body.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  body = body.replace(/^[>\s-]+/gm, '');
  body = body.replace(/[*_`]/g, '');
  return body.replace(/\s+/g, ' ').trim();
}

// renderMarkdown puts a reply's context (issue #154) above the post and closes
// it with the first rule. The description, slug, and thread stats are about
// the post, so they start past that rule.
function skipContext(data: ExtractedContent, md: string, from = 0): number {
  if (!data.body?.context?.length) return from;
  const rule = md.indexOf('\n---\n', from);
  return rule < 0 ? from : rule + 4;
}

const FILENAME_MAX_CHARS = 120;

export function applyFilenameTemplate(template: string, data: ExtractedContent): string {
  const handle = data.author.handle.replace('@', '');
  const replacements: Record<string, string> = {
    date: isoToDateOnly(data.date),
    datetime: isoToDateTime(data.date),
    handle,
    author: data.author.name,
    id: data.tweetId,
    slug: slugify(previewForSlug(data)),
    type: data.type,
  };

  let rendered = template.replace(
    /\{(date|datetime|handle|author|id|slug|type)\}/g,
    (_, key: string) => sanitizeFilenamePart(replacements[key] ?? '')
  );
  rendered = rendered.replace(/\.md$/i, '');
  rendered = rendered.replace(/[/\\:*?"<>|]/g, '');
  rendered = rendered.replace(/\s+/g, ' ').trim();
  if (rendered.length > FILENAME_MAX_CHARS) {
    rendered = rendered.slice(0, FILENAME_MAX_CHARS).trim();
  }
  return rendered ? `${rendered}.md` : '';
}

// Obsidian tag rules: no whitespace, no `#`, no slashes/backslashes, no commas.
// Spaces collapse to `-`; everything else illegal is dropped. Empty result
// means the tag was unusable and should be filtered out by the caller.
function sanitizeTag(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[#,/\\]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function applyTagsTemplate(template: string, data: ExtractedContent): string[] {
  const handle = data.author.handle.replace('@', '');
  const replacements: Record<string, string> = {
    date: isoToDateOnly(data.date),
    datetime: isoToDateTime(data.date),
    handle,
    author: data.author.name,
    id: data.tweetId,
    slug: slugify(previewForSlug(data)),
    type: data.type,
  };

  const knownPlaceholder = /\{(date|datetime|handle|author|id|slug|type)\}/g;
  // Non-global: we only need a yes/no answer per piece, and a /g RegExp
  // retains `lastIndex` between .test() calls which causes intermittent misses.
  const anyPlaceholder = /\{[^}]+\}/;

  return template
    .split(',')
    .map((piece) => piece.trim())
    .filter(Boolean)
    .map((piece) => {
      const resolved = piece.replace(knownPlaceholder, (_, key: string) => replacements[key] ?? '');
      // Anything still bracketed is an unknown placeholder — autocomplete steers
      // users away from these but a manual typer can still produce them; drop
      // the whole tag rather than emit garbage like `#foo-{bar}`.
      if (anyPlaceholder.test(resolved)) return '';
      return sanitizeTag(resolved);
    })
    .filter(Boolean);
}

export function buildFilename(data: ExtractedContent, template?: string): string {
  if (template && template.trim()) {
    const fromTemplate = applyFilenameTemplate(template.trim(), data);
    if (fromTemplate) return fromTemplate;
  }

  const handle = data.author.handle.replace('@', '');
  const id = data.tweetId;
  // A profile repost must not replace the author's own file in the same folder.
  const repostHandle = data.body?.metadata.repost?.handle.replace(/^@/, '');
  if (repostHandle) return `${repostHandle}-repost-${id}.md`;

  if (data.type === 'article' && data.title) {
    return `${handle}-${slugify(data.title)}.md`;
  }

  return `${handle}-${id}.md`;
}

function stripSourceFooter(md: string): string {
  return md.replace(/\n+---\n+> Source:.*\n> Date:.*$/s, '');
}

export function deriveBasename(url: string, defaultExt: string): string {
  const urlObj = new URL(url);
  let fname = urlObj.pathname.split('/').pop() || 'image';
  const formatMatch = url.match(/format=([a-zA-Z0-9]+)/);
  if (formatMatch && !fname.includes('.')) fname += `.${formatMatch[1]}`;
  if (!fname.includes('.')) fname += `.${defaultExt}`;
  return fname.replace(/[^a-zA-Z0-9_.-]/g, '_');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function postProcess(
  data: ExtractedContent,
  opts: PostProcessOptions
): PostProcessResult {
  const baseFilename = buildFilename(data, opts.filenameTemplate);
  let finalMarkdown = data.markdown;

  if (opts.includeMetadata) {
    finalMarkdown = stripSourceFooter(finalMarkdown);

    const m = data.metadata;
    const fields = opts.frontmatterFields;
    const includeField = (key: string) => !fields || fields[key] !== false;
    const lines = ['---'];

    if (opts.obsidianFriendly) {
      // Obsidian-friendly schema: wikilink author for backlinks, split
      // published/created dates, synthesized title, tags array. Engagement
      // metrics still emitted at the bottom for Dataview queries.
      if (includeField('title')) lines.push(`title: ${yamlEscape(buildTitle(data))}`);
      if (includeField('source')) lines.push(`source: "${data.sourceUrl}"`);
      if (includeField('author')) lines.push(`author: "[[${data.author.handle}]]"`);
      if (includeField('author_name')) lines.push(`author_name: ${yamlEscape(data.author.name)}`);
      if (includeField('handle')) lines.push(`handle: "${data.author.handle}"`);
      if (includeField('published')) lines.push(`published: ${isoToDateOnly(data.date)}`);
      if (includeField('created')) lines.push(`created: ${todayISODate()}`);
      if (includeField('type')) lines.push(`type: ${data.type}`);
      if (includeField('description')) {
        const desc = buildDescription(finalMarkdown, data);
        if (desc) lines.push(`description: ${yamlEscape(desc)}`);
      }
      if (includeField('tags')) {
        const template = (opts.obsidianTagsTemplate ?? '').trim() || DEFAULT_TAGS_TEMPLATE;
        const tags = applyTagsTemplate(template, data);
        if (tags.length > 0) lines.push(`tags: [${tags.join(', ')}]`);
      }
    } else {
      if (includeField('author')) lines.push(`author: "${data.author.name}"`);
      if (includeField('handle')) lines.push(`handle: "${data.author.handle}"`);
      if (includeField('source')) lines.push(`source: "${data.sourceUrl}"`);
      if (includeField('date')) lines.push(`date: ${data.date}`);
      if (includeField('type')) lines.push(`type: ${data.type}`);
    }

    // Present only on a file saved because a profile reposted the post.
    // Each key follows its Frontmatter-fields toggle. A missing key stays on.
    const repost = data.body?.metadata.repost;
    if (repost?.handle && includeField('reposted_by')) {
      lines.push(`reposted_by: "${repost.handle.replace(/^@/, '')}"`);
    }
    if (repost?.date && includeField('reposted_at')) {
      lines.push(`reposted_at: ${repost.date}`);
    }

    if (m) {
      if (m.likes !== undefined && includeField('likes')) lines.push(`likes: ${m.likes}`);
      if (m.reposts !== undefined && includeField('reposts')) lines.push(`reposts: ${m.reposts}`);
      if (m.replies !== undefined && includeField('replies')) lines.push(`replies: ${m.replies}`);
      if (m.bookmarks !== undefined && includeField('bookmarks')) lines.push(`bookmarks: ${m.bookmarks}`);
      if (m.views !== undefined && includeField('views')) lines.push(`views: ${m.views}`);
    }
    lines.push('---', '');
    finalMarkdown = lines.join('\n') + finalMarkdown;
  }

  if (opts.inlineStats && data.metadata) {
    const line = buildStatsLine(data.metadata);
    if (line) {
      // For threads, engagement stats belong to the first tweet — place them
      // before the first `---` separator (which divides tweet 1 from tweet 2).
      // The first `---` in the body (after any frontmatter) is the thread
      // separator; the source footer uses `---` too but sits after all tweets.
      const isThread = data.type === 'thread';
      if (isThread) {
        // Skip past frontmatter (if present) to find the first thread separator.
        const fmEnd = finalMarkdown.startsWith('---')
          ? finalMarkdown.indexOf('---', finalMarkdown.indexOf('\n') + 1)
          : -1;
        const searchStart = skipContext(data, finalMarkdown, fmEnd >= 0 ? fmEnd + 3 : 0);
        const sepIdx = finalMarkdown.indexOf('\n---\n', searchStart);
        if (sepIdx >= 0) {
          finalMarkdown =
            finalMarkdown.slice(0, sepIdx) +
            `\n\n${line}` +
            finalMarkdown.slice(sepIdx);
        } else {
          // Single-tweet thread or no separator found — fall through to default.
          finalMarkdown = finalMarkdown.replace(/\s*$/, '') + `\n\n${line}\n`;
        }
      } else {
        const footerRe = /\n+---\n+> Source:/;
        if (footerRe.test(finalMarkdown)) {
          finalMarkdown = finalMarkdown.replace(footerRe, `\n\n${line}\n\n---\n> Source:`);
        } else {
          finalMarkdown = finalMarkdown.replace(/\s*$/, '') + `\n\n${line}\n`;
        }
      }
    }
  }

  const imagesToDownload: { url: string; filename: string }[] = [];

  if (opts.downloadImages) {
    const dirName = baseFilename.replace('.md', '');

    finalMarkdown = finalMarkdown.replace(
      /!\[(.*?)\]\((https:\/\/[^)]+)\)/g,
      (match, alt, imgUrl) => {
        if (!isAllowedImageUrl(imgUrl)) {
          return match;
        }
        // Link-card OG previews are belong to the destination site, not the
        // tweet's own media — keep them as remote URLs so we don't accumulate
        // third-party thumbnails on disk.
        if (alt === 'Link card preview') {
          return match;
        }

        try {
          const localPath = `${dirName}/${deriveBasename(imgUrl, 'jpg')}`;

          if (!imagesToDownload.find((i) => i.url === imgUrl)) {
            imagesToDownload.push({ url: imgUrl, filename: localPath });
          }

          return `![${alt}](${localPath})`;
        } catch {
          return match;
        }
      }
    );

    for (const v of opts.videoAttachments ?? []) {
      if (!isAllowedImageUrl(v.downloadUrl)) continue;
      const localPath = `${dirName}/${deriveBasename(v.downloadUrl, 'mp4')}`;
      const linkRe = new RegExp(
        `(\\[▶ (?:Video|GIF)\\]\\()${escapeRegExp(v.renderedUrl)}(\\))`,
        'g'
      );
      // Replace via a function, not a replacement string: localPath carries the
      // user's filename template, and buildFilename doesn't strip '$' — a
      // template like "$1" would otherwise be read back as a capture group.
      let linked = false;
      finalMarkdown = finalMarkdown.replace(linkRe, (_match, open: string, close: string) => {
        linked = true;
        return `${open}${localPath}${close}`;
      });
      // Only queue what the Markdown actually points at. A missing renderer
      // token must not leave an orphan .mp4 on disk.
      if (!linked) continue;
      if (!imagesToDownload.find((i) => i.url === v.downloadUrl)) {
        imagesToDownload.push({ url: v.downloadUrl, filename: localPath });
      }
    }
  }

  return {
    markdown: finalMarkdown,
    filename: baseFilename,
    type: data.type,
    images: imagesToDownload,
  };
}
