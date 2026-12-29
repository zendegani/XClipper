export { isAllowedImageUrl } from '../shared/media';

const DEFAULT_DOWNLOAD_FILENAME = 'xclipper.md';
const MAX_PATH_SEGMENT_LENGTH = 80;
const MAX_DOWNLOAD_PATH_LENGTH = 200;

function parseUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isHttpsXUrl(raw: string | undefined): boolean {
  const url = parseUrl(raw);
  return url?.protocol === 'https:' && url.hostname === 'x.com';
}

export function isExtensionPageSender(
  sender: chrome.runtime.MessageSender,
  extensionId: string,
  // chrome.runtime.getURL(''). Chrome serves pages from chrome-extension://<id>/,
  // Firefox from moz-extension://<per-install UUID>/, which is not the ID.
  extensionBaseUrl: string
): boolean {
  if (!extensionId || sender.id !== extensionId) return false;
  const own = parseUrl(extensionBaseUrl);
  if (!own) return false;

  const candidates = [sender.url, sender.origin];

  // Compare scheme + host, not URL.origin: that is "null" for these schemes
  // outside the browser.
  return candidates.some((candidate) => {
    const url = parseUrl(candidate);
    return url?.protocol === own.protocol && url.host === own.host;
  });
}

export function isTrustedXContentSender(
  sender: chrome.runtime.MessageSender
): boolean {
  if (isHttpsXUrl(sender.url)) return true;

  const senderUrl = parseUrl(sender.url);
  if (!senderUrl || senderUrl.protocol === 'about:') {
    if (isHttpsXUrl(sender.origin)) return true;
  }

  return !sender.url && !sender.origin && isHttpsXUrl(sender.tab?.url);
}

function sanitizePathSegment(segment: string): string {
  return segment
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from download filenames
    .replace(/[<>:"|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(0, MAX_PATH_SEGMENT_LENGTH);
}

function truncatePathPreservingExtension(path: string): string {
  if (path.length <= MAX_DOWNLOAD_PATH_LENGTH) return path;

  const lastSlash = path.lastIndexOf('/');
  const finalSegment = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  const lastDot = finalSegment.lastIndexOf('.');
  const hasExtension = lastDot > 0 && lastDot < finalSegment.length - 1;

  if (hasExtension) {
    const extension = finalSegment.slice(lastDot);
    if (extension.length < MAX_DOWNLOAD_PATH_LENGTH) {
      return path
        .slice(0, MAX_DOWNLOAD_PATH_LENGTH - extension.length)
        .replace(/\/+$/g, '') + extension;
    }
  }

  return path.slice(0, MAX_DOWNLOAD_PATH_LENGTH).replace(/\/+$/g, '');
}

export function sanitizeFilePath(name: string): string {
  const sanitized = String(name ?? '')
    .normalize('NFKC')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .map(sanitizePathSegment)
    .filter(Boolean)
    .join('/')
    .replace(/^\/+/, '');

  if (!sanitized) return DEFAULT_DOWNLOAD_FILENAME;

  return truncatePathPreservingExtension(sanitized) || DEFAULT_DOWNLOAD_FILENAME;
}
