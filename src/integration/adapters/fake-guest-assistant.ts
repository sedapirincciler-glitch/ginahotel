/**
 * Stand-in guest assistant: keyword matching over the hotel's facts, Turkish and English. Real model later, same
 * contract. Requests and problems are recognised by a few keywords; anything it cannot answer goes to a person.
 */
import type { GuestAssistant } from '../contracts/guest-assistant.js';
import type { ReviewAssistant, ReviewTopic } from '../contracts/review-ai.js';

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

// ---------------------------------------------------------------- reviews (ADR-025): keyword topics and sentiment
const TOPIC_WORDS: Record<ReviewTopic, RegExp> = {
  cleanliness: /temiz|kirli|toz|clean|dirty|dust|hijyen|hygien|spotless|tidy|immaculate/i, staff: /personel|çalışan|ekip|güler|ilgili|staff|host|friendly|helpful|rude|kaba/i,
  location: /konum|merkez|yürüme|location|central|walking|close to/i, breakfast: /kahvalt|breakfast/i, room: /oda\b|odalar|room\b|rooms|spacious|geniş|küçük oda|small room/i,
  bed: /yatak|yastık|bed|pillow|mattress/i, bathroom: /banyo|duş|tuvalet|bathroom|shower|toilet/i, noise: /gürült|ses\b|sesli|noise|noisy|loud|quiet|sessiz/i,
  value: /fiyat|pahalı|ucuz|değer|price|expensive|cheap|value|worth/i, wifi: /wi-?fi|internet/i, parking: /otopark|park yeri|parking/i, pool: /havuz|pool/i,
  checkin: /check.?in|giriş|kapı kodu|door code|self/i, view: /manzara|view|deniz/i,
};
const POS = /harika|mükemmel|güzel|temiz|ilgili|güler|tavsiye|muhteşem|keyifli|rahat|lezzetli|yardımcı|geniş|great|excellent|amazing|lovely|clean|friendly|helpful|recommend|perfect|beautiful|comfortable|delicious|spotless/gi;
const NEG = /kirli|kötü|berbat|gürültü|soğuk|bozuk|eski|pahalı|kaba|yavaş|maalesef|dirty|bad|terrible|awful|noisy|cold|broken|old|expensive|rude|slow|unfortunately|disappointing|smell|koku/gi;
const score = (s: string) => { const p = (s.match(POS) ?? []).length, n = (s.match(NEG) ?? []).length; return p + n === 0 ? 0 : Math.round(((p - n) / (p + n)) * 1000) / 1000; };
export function fakeReviewAssistant(): ReviewAssistant {
  return {
    async analyze({ text, title }) {
      const all = `${title ?? ''}. ${text}`;
      const language = /[çğışöüÇĞİŞÖÜ]|\b(ve|çok|bir|otel|oda)\b/i.test(all) ? 'tr' : 'en';
      const sentences = all.split(/(?<=[.!?])\s+|\n+|,\s*(?:ama|fakat|but)\s+/i);
      const topics = (Object.keys(TOPIC_WORDS) as ReviewTopic[]).flatMap((topic) => {
        const hits = sentences.filter((s) => TOPIC_WORDS[topic].test(s));
        return hits.length ? [{ topic, sentiment: score(hits.join(' ')) }] : [];
      });
      return { language, sentiment: score(all), topics };
    },
    async draftReply({ hotel, author, analysis, signature }) {
      const tr = analysis.language === 'tr';
      const name = author ? author.split(' ')[0] : '';
      const good = analysis.topics.filter((t) => t.sentiment > 0).map((t) => t.topic);
      const bad = analysis.topics.filter((t) => t.sentiment < 0).map((t) => t.topic);
      const L: Record<string, [string, string]> = { cleanliness: ['temizlik', 'cleanliness'], staff: ['ekibimiz', 'our team'], location: ['konumumuz', 'our location'], breakfast: ['kahvaltımız', 'our breakfast'],
        room: ['odalarımız', 'our rooms'], bed: ['yataklar', 'the beds'], bathroom: ['banyolar', 'the bathrooms'], noise: ['ses yalıtımı', 'noise'], value: ['fiyat/performans', 'value'], wifi: ['Wi-Fi', 'Wi-Fi'],
        parking: ['otopark', 'parking'], pool: ['havuzumuz', 'our pool'], checkin: ['giriş süreci', 'check-in'], view: ['manzara', 'the view'] };
      const list = (xs: string[]) => xs.map((x) => L[x][tr ? 0 : 1]).join(', ');
      const cap = (s: string) => s.charAt(0).toLocaleUpperCase(tr ? 'tr' : 'en') + s.slice(1);
      if (tr) return [`${name ? `Sevgili ${name}` : 'Merhaba'},`, `${hotel}'ı tercih ettiğiniz ve görüşlerinizi paylaştığınız için teşekkür ederiz.`,
        good.length ? `${cap(list(good))} hakkındaki güzel sözleriniz bizi çok mutlu etti.` : '',
        bad.length ? `${cap(list(bad))} konusunda yaşadığınız aksaklık için özür dileriz; ekibimizle konuyu ele aldık.` : '',
        'Sizi yeniden ağırlamayı umuyoruz.', signature].filter(Boolean).join('\n');
      return [`${name ? `Dear ${name}` : 'Hello'},`, `Thank you for staying at ${hotel} and for sharing your thoughts.`,
        good.length ? `We are delighted you enjoyed ${list(good)}.` : '',
        bad.length ? `We are sorry about ${list(bad)}; we have taken it up with our team.` : '',
        'We hope to welcome you again.', signature].filter(Boolean).join('\n');
    },
  };
}
/** The demo and tests use one stand-in for both the guest chat and the reviews (domain llm). */
export function fakeLlm() { return { ...fakeGuestAssistant(), ...fakeReviewAssistant() }; }
