/** What leads in to an address at the end of the words before it: "find us at", "visit", "our website is", "at"… */
const LEAD_IN =
  /[,;:–—-]?\s*(?:and\s+)?(?:(?:you\s+can\s+)?(?:find|visit|reach|see)\s+us(?:\s+online)?(?:\s+(?:at|on))?|check\s+out|go\s+to|visit|see|(?:our\s+)?(?:web\s*site|site|home\s*page|url)(?:\s+is)?\s*:?|at|on)\s*$/i;

/**
 * The words typed around a web address, without the address and the words that only led in to it ("We are Northwind
 * Supplies. Find us at www.northwind.example" → "We are Northwind Supplies"): the profile's description draft, so
 * nothing the person typed about their business is lost.
 */
export function wordsAround(text: string, link: string): string {
  const at = text.indexOf(link);
  const before = at >= 0 ? text.slice(0, at) : text;
  const after = at >= 0 ? text.slice(at + link.length) : '';
  return `${before.replace(LEAD_IN, '')} ${after}`
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[\s,.;:!?–—-]+|[\s,.;:!?–—-]+$/g, '')
    .replace(/^(?:and|but)\s+/i, '')
    .slice(0, 4000);
}
