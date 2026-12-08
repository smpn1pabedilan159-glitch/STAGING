/**
 * Sanitizes external URLs rendered in `<a href>` so only `http:` and `https:` URLs are clickable,
 * blocking `javascript:`, `data:`, `vbscript:`, and malformed schemes.
 */
export function safeExternalUrl(raw?: string | null, fallback = '#'): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}
