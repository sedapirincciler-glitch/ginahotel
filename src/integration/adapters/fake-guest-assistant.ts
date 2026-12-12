/**
 * Stand-in guest assistant: keyword matching over the hotel's facts, Turkish and English. Real model later, same
 * contract. Requests and problems are recognised by a few keywords; anything it cannot answer goes to a person.
 */
import type { GuestAssistant } from '../contracts/guest-assistant.js';

const TOPICS: Array<[string, RegExp]> = [
  ['wifi', /wi-?fi|wireless|internet|şifre|sifre|password/i],
  ['breakfast', /kahvalt|breakfast/i],
  ['check_out', /check.?out|çıkış|cikis|ayrıl/i],
  ['check_in', /check.?in|giriş saat|giris saat|kaçta gir/i],
  ['parking', /otopark|park\b|parking|araba|car\b/i],
  ['pool', /havuz|pool/i],
  ['quiet', /sessiz|gürültü|quiet|noise/i],
  ['pets', /evcil|köpek|kedi|pet|dog|cat\b/i],
  ['smoking', /sigara|smok/i],
  ['address', /adres|address|nerede|where is the hotel|konum|location|yol tarifi|directions/i],
  ['phone', /telefon|phone|call the hotel|aramak/i],
  ['amenities', /olanak|imkan|facilit|amenit|neler var|what do you have/i],
  ['house_manual', /klima nasıl|kombi|sıcak su|hot water|how (do|to) .*(work|use)|kullanım/i],
];
const ISSUE = /bozuk|çalışmıyor|calismiyor|arıza|ariza|akıyor|sızıntı|kırık|broken|not working|doesn'?t work|leak|no hot water|sıcak su yok|kirli|dirty/i;
const REQUEST = /havlu|towel|yastık|pillow|battaniye|blanket|temizlik|cleaning|clean my room|tuvalet kağıdı|toilet paper|şampuan|shampoo|ekstra|extra|getir|bring|isteyebilir|can i (get|have)/i;
const PERSON = /resepsiyon|yetkili|insan|gerçek kişi|real person|human|manager|müdür|şikayet|complain|iade|refund|fatura|invoice/i;
const HELLO = /^(merhaba|selam|iyi günler|günaydın|hello|hi|hey|good (morning|evening))\b[\s!.]*$/i;
const THANKS = /^(teşekkür|tesekkur|sağol|sagol|thanks|thank you)/i;

export function fakeGuestAssistant(): GuestAssistant {
  return {
    async reply({ facts, message }) {
      const tr = facts.locale === 'tr';
      const m = message.trim();
      if (HELLO.test(m)) return { intent: 'smalltalk', answer: tr ? `Merhaba! ${facts.hotel} için size nasıl yardımcı olabilirim?` : `Hello! How can I help you with ${facts.hotel}?`, used: [] };
      if (THANKS.test(m)) return { intent: 'smalltalk', answer: tr ? 'Rica ederim, iyi konaklamalar!' : "You're welcome, enjoy your stay!", used: [] };
      if (PERSON.test(m)) return { intent: 'handoff', answer: tr ? 'Mesajınızı ekibimize iletiyorum; en kısa sürede buradan yanıt verecekler.' : "I'm passing your message to our team; they will reply here shortly.", used: [] };
      if (ISSUE.test(m)) return { intent: 'issue', answer: tr ? 'Üzgünüz! Sorunu ekibe ilettim, en kısa sürede ilgilenecekler.' : "Sorry about that! I've told the team and they'll see to it shortly.", used: [], task: { category: 'issue', text: m } };
      if (REQUEST.test(m) && !/\?$/.test(m.replace(/[\s.!]+$/, '')) || /getir|bring|can i (get|have)|isteyebilir/i.test(m))
        return { intent: 'request', answer: tr ? 'Talebinizi ekibe ilettim, kısa süre içinde odanıza getirilecek.' : "I've passed your request to the team; it will be brought to your room shortly.", used: [], task: { category: 'request', text: m } };
      const hits = TOPICS.filter(([, re]) => re.test(m)).map(([k]) => k).filter((k) => facts.facts[k]);
      if (hits.length) return { intent: 'info', answer: hits.map((k) => facts.facts[k]).join(' '), used: hits };
      return { intent: 'handoff', answer: tr ? 'Bu konuda emin değilim; sorunuzu ekibimize iletiyorum, buradan yanıt verecekler.' : "I'm not sure about that; I'm passing your question to our team and they'll reply here.", used: [] };
    },
  };
}
