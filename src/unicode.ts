/** UTF-16 offsets remain source offsets; never replace or split a surrogate pair. */
export function isUnicodeBoundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const previous = text.charCodeAt(offset - 1), current = text.charCodeAt(offset);
  return !(previous >= 0xD800 && previous <= 0xDBFF && current >= 0xDC00 && current <= 0xDFFF);
}

/** Return the greatest scalar boundary at or before a bounded UTF-16 offset. */
export function unicodeEnd(text: string, offset: number): number {
  const end = Math.max(0, Math.min(text.length, offset));
  return isUnicodeBoundary(text, end) ? end : end - 1;
}

export function truncateUnicode(text: string, maxChars: number): string {
  return text.slice(0, unicodeEnd(text, maxChars));
}
