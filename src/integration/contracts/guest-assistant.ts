/**
 * The guest assistant (ADR-024, K-22 provider to be chosen, e.g. Claude API). It answers only from the hotel's facts
 * it is given; it never invents. It also tells us when a message is a request or a problem (→ a task) or needs a person.
 */
export interface GuestFacts {
  hotel: string;
  locale: 'tr' | 'en';
  facts: Record<string, string>;   // key → the sentence a guest may be told, e.g. breakfast → "Kahvaltı 08:30–11:00"
}
export interface AssistantTurn { from: 'guest' | 'assistant' | 'staff'; text: string }
export interface AssistantReply {
  intent: 'info' | 'request' | 'issue' | 'handoff' | 'smalltalk';
  answer: string;                  // what the guest sees; for request/issue, a short confirmation
  used: string[];                  // fact keys the answer rests on (explainability; empty for handoff)
  task?: { category: 'request' | 'issue'; text: string };
}
export interface GuestAssistant {
  reply(input: { facts: GuestFacts; history: AssistantTurn[]; message: string }): Promise<AssistantReply>;
}
