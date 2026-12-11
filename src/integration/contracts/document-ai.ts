/**
 * Reading a hotel's own documents (price list, room list) during onboarding (K-22). The AI only proposes;
 * nothing is saved until the hotel approves (O-04). Provider: to be chosen (e.g. Claude API); the fake reads lines.
 */
export interface ExtractedRoomType { name: string; code?: string; rooms?: number; adults?: number; children?: number; price?: string; currency?: 'EUR' | 'TRY' }
export interface DocumentExtractor {
  extractRoomsAndPrices(input: { text: string; locale: 'tr' | 'en' }): Promise<{ room_types: ExtractedRoomType[]; notes: string[] }>;
}
