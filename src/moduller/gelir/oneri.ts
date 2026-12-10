/**
 * Fiyat öneri motorunun takılacağı sözleşme (ADR-004).
 * MVP'de basit, kural tabanlı bir sağlayıcı çalışır; kuluçkada geliştirilen motor aynı arayüzü uygular.
 * Motor ayrı bir Python worker olabilir: bu durumda öneriler `fiyat_onerisi` tablosuna aynı biçimde yazılır.
 */
export interface OneriBaglami {
  otelId: string;
  /** Öneri yapılacak gün aralığı */
  baslangic: string;
  bitis: string;
}

export interface FiyatOnerisi {
  fiyatPlaniId: string;
  gun: string;
  mevcutFiyat: string | null;
  /** Yalnızca yön (kural tabanlı sağlayıcı) ya da tutar (motor) */
  yon: 'artir' | 'azalt' | 'koru';
  onerilenFiyat?: string;
  onerilenMinKonaklama?: number;
  /** 0–1 */
  guven: number;
  /** Sahibe gösterilecek gerekçe: "Bütçenin %8 gerisinde; geçen yıl bu noktada 5 oda daha doluydu" */
  gerekce: string;
  /** Açıklanabilirlik (NFR-07): kullanılan girdiler */
  girdiler: Record<string, unknown>;
  /** Otopilot eşiği içinde mi (sahip açtıysa onaysız uygulanabilir) */
  otopilotUygun: boolean;
}

export interface FiyatOnerici {
  readonly ad: string;      // 'kural_tabanli' | 'gina_motor_v1' ...
  readonly surum: string;
  oner(b: OneriBaglami): Promise<FiyatOnerisi[]>;
}
