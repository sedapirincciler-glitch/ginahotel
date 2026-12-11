/**
 * Stand-in for the AI document reader (K-22): reads one room type per line, e.g.
 *   "Standart Oda – 5 oda – 2 kişi – 110 EUR"   "Deluxe, 4 rooms, 2+1, €155"
 * Real provider later; same contract.
 */
import type { DocumentExtractor, ExtractedRoomType } from '../contracts/document-ai.js';

export function fakeDocumentExtractor(): DocumentExtractor {
  return {
    async extractRoomsAndPrices({ text }) {
      const out: ExtractedRoomType[] = [];
      const notes: string[] = [];
      for (const raw of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        const rooms = /(\d+)\s*(oda|rooms?|adet)\b/i.exec(raw);
        const price = /(?:€|eur|euro|tl|₺|try)\s*(\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur|euro|tl|₺|try)/i.exec(raw);
        const pax = /(\d)\s*\+\s*(\d)|(\d)\s*(kişi|kisi|people|adults?|pax)/i.exec(raw);
        if (!rooms && !price) { notes.push(raw); continue; }
        const name = raw.split(/[–\-,:|(]|\d/)[0].trim();
        if (!name) { notes.push(raw); continue; }
        const currency = /tl|₺|try/i.test(raw) ? 'TRY' : 'EUR';
        out.push({ name, code: name.normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || undefined,
          rooms: rooms ? Number(rooms[1]) : undefined, adults: pax ? Number(pax[1] ?? pax[3]) : undefined, children: pax?.[2] ? Number(pax[2]) : undefined,
          price: price ? (price[1] ?? price[2]).replace(',', '.') : undefined, currency });
      }
      return { room_types: out, notes };
    },
  };
}
