export type TextSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'pr'; readonly number: number };

/**
 * Splits rendered insight text into plain text and PR references. The server renders `{{pr:n}}`
 * placeholders as `#n` and rejects digits anywhere else in model prose, so every `#n` here is a
 * PR the server listed. The result is rendered as text and links, never as HTML.
 */
export function splitPrReferences(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(/#(\d{1,7})\b/g)) {
    const [whole, digits] = match;
    if (digits === undefined) continue;
    if (match.index > last) segments.push({ kind: 'text', text: text.slice(last, match.index) });
    segments.push({ kind: 'pr', number: Number(digits) });
    last = match.index + whole.length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

/** The PR a fact is about, for evidence ids like `prs.1234.cycleTimeHours`. */
export function prOfFact(factId: string): number | null {
  const match = /^prs\.(\d+)\./.exec(factId);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/** A link to the PR on GitHub; owner and name are encoded even though the API validated them. */
export function pullRequestUrl(repo: string, number: number): string {
  const [owner = '', name = ''] = repo.split('/');
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pull/${number}`;
}
