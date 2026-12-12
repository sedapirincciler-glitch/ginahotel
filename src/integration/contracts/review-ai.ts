/**
 * Review analysis and reply drafts (ADR-025), served by the same AI provider as the guest assistant (domain llm).
 * The draft is only a proposal: a person edits it and sends it on the review site. Nothing is posted automatically.
 */
export const REVIEW_TOPICS = ['cleanliness', 'staff', 'location', 'breakfast', 'room', 'bed', 'bathroom', 'noise', 'value', 'wifi', 'parking', 'pool', 'checkin', 'view'] as const;
export type ReviewTopic = typeof REVIEW_TOPICS[number];
export interface ReviewAnalysis { language: string; sentiment: number; topics: Array<{ topic: ReviewTopic; sentiment: number }> }
export interface ReviewAssistant {
  analyze(input: { text: string; title?: string | null }): Promise<ReviewAnalysis>;
  draftReply(input: { hotel: string; author?: string | null; text: string; analysis: ReviewAnalysis; signature: string }): Promise<string>;
}
