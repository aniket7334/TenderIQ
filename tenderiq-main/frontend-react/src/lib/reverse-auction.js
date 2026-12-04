/*
 * GeM reverse auctions (4 Dec 2026). Bid numbers like "GEM/2026/R/781679" (an "R" in the middle)
 * are reverse auctions, not new tenders: they are the final price round of an earlier GeM bid
 * ("GEM/…/B/…"). Their dates are the auction's start and end, usually 1–3 days apart, which made
 * them look like fake tenders ("published 4 Dec, deadline 5 Dec"). They are real, so they stay
 * listed, but labelled and explained everywhere they appear.
 */

/** Is this tender a GeM reverse auction? */
export const isReverseAuction = (tender) =>
  /^GEM\/[^/]+\/R\//i.test((tender && (tender.reference_number || tender.reference_no)) || '');

export const REVERSE_AUCTION_LABEL = 'Reverse auction — qualified sellers only';

/** One-line explanation (tooltips). */
export const REVERSE_AUCTION_SHORT =
  'A reverse auction is the final price round of an earlier GeM bid: only sellers who qualified in that bid can take part, by lowering their prices; the lowest price wins.';

/** Full explanation (tender page and Support FAQ), as short paragraphs. */
export const REVERSE_AUCTION_HELP = [
  'A reverse auction (RA) is the last step of a GeM bid, not a new tender. First the buyer publishes a normal bid (its number has a "B", like GEM/2026/B/…) and sellers send their offers, usually over two to four weeks.',
  'After that bid closes, the buyer checks the offers. The sellers whose offers pass that check are invited to the reverse auction, which gets its own number with an "R" (like GEM/2026/R/…).',
  'During the auction, which usually runs for one to three days, these sellers see the current lowest price and can lower their own price as often as they want. When the auction ends, the lowest price wins.',
  'So the short gap between "auction starts" and "auction ends" is normal, and only sellers who qualified in the original bid can take part: a new company cannot join. The original bid document is in the Documents tab.',
];
