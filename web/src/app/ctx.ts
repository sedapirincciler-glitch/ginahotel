import { createContext, useContext } from 'react';
import type { Api } from '../api.js';
import type { Locale } from '../i18n.js';

export interface AppCtx {
  api: Api;
  hotelId: string;
  hotelName: string;
  /** Shown on values the user typed (K-02) */
  userName?: string;
  today: string;
  locale: Locale;
  t: (key: string, params?: Record<string, unknown>) => string;
  setLocale: (l: Locale) => void;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
  fail: (e: unknown) => void;
  openRes: (id: string) => void;
  newRes: (preset?: { roomTypeId?: string; checkIn?: string }) => void;
  /** Bumped after every change, so screens reload */
  version: number;
  changed: () => void;
  demo?: { channelConnectionId: string; reset: () => void; trySignup?: () => void };
}
export const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);
