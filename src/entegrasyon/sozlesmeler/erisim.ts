/**
 * Kapı erişimi sözleşmesi: akıllı kilit, anahtar kutusu, otel kart kilit sistemleri (ADR-003; Sistem_Mimarisi.md §6.4, §5.7).
 * Aday ara katman: Seam (TTLock, Nuki, igloohome, KeyNest …). Otel tipi RFID kart sistemleri (ASSA ABLOY Vingcard,
 * Salto, dormakaba) için destek ve yol TEYİT EDİLECEK: çoğu yerel kodlayıcı (encoder) yazılımı ister.
 *
 * Kurallar:
 *  - Kod bizde üretilir, şifreli saklanır, loglanmaz; kilit etiketinde misafir adı yok (en az veri).
 *  - Kod girişten önce cihaza yüklenir; giriş anında platformun ayakta olması gerekmez (NFR-03).
 *  - İlk açılış olayı (webhook) self check-in'de KBS'yi tetikler. Çevrimdışı kilitte yedek kod ve otelci "girdi" işareti.
 *  - Tekil anahtarlar: `kod:{erisimKoduId}:{cihazId}`, `acilis:{checkinSureciId}`.
 */
import type { AdapterContext } from '../../moduller/kanal/tipler.js';

export interface AccessCapabilities {
  timeBoundCodes: boolean;      // PIN, zaman pencereli
  offlineCodes: boolean;        // internetsiz yedek kod
  unlockEvents: boolean;        // açılış olayı API'ye geliyor mu (KBS tetiği)
  batteryReporting: boolean;
  mobileKeys: boolean;          // telefonla açma
  rfidCards: boolean;           // kart kodlama (otel tipi sistemler)
  codeLength?: { min: number; max: number };
}

export interface DeviceInfo { deviceRef: string; kind: 'lock' | 'keybox_compartment' | 'building_panel'; brand?: string; online: boolean; batteryPercent?: number }

export type AccessEvent =
  | { type: 'unlocked'; deviceRef: string; occurredAt: Date; codeRef?: string; method: 'pin' | 'card' | 'mobile' | 'other' | 'unknown' }
  | { type: 'code_set' | 'code_failed'; deviceRef: string; codeRef: string; reason?: string }
  | { type: 'device_offline' | 'device_online'; deviceRef: string; occurredAt: Date }
  | { type: 'battery_low'; deviceRef: string; batteryPercent?: number };

export interface AccessControl {
  readonly provider: string;    // 'seam' | ...
  readonly capabilities: AccessCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  listDevices(ctx: AdapterContext): Promise<DeviceInfo[]>;
  createTimeBoundCode(ctx: AdapterContext, i: { deviceRef: string; code: string; validFrom: Date; validTo: Date; label: string }):
    Promise<{ codeRef: string; state: 'set' | 'pending' }>;
  updateCodeWindow(ctx: AdapterContext, codeRef: string, w: { validFrom: Date; validTo: Date }): Promise<{ state: 'set' | 'pending' }>;
  revokeCode(ctx: AdapterContext, codeRef: string): Promise<{ state: 'removed' | 'pending' }>;
  createOfflineBackupCode?(ctx: AdapterContext, i: { deviceRef: string; validFrom: Date; validTo: Date }):
    Promise<{ code: string; validFrom: Date; validTo: Date; mustFirstUseBy?: Date }>;
  parseWebhook(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): Array<{ externalEventId: string; event: AccessEvent }>;
}
