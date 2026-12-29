// Cloudflare Pages limits each deployed asset, excluding JSON and metadata.
const MIB = 1024 * 1024;
export const MAX_HTML_BYTES = 25 * MIB;
export const HTML_TOO_LARGE = "Game HTML exceeds the 25 MiB (26,214,400 bytes) UTF-8 limit.";

export function htmlSizeWarning(bytes) {
  return bytes > 10 * MIB
    ? `Note: this game file is ${(bytes / MIB).toFixed(2)} MiB (over 10 MiB). It was published as-is, though loading may take a moment.`
    : null;
}
