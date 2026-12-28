export interface TelegramBackButton {
  show: () => void;
  hide: () => void;
  onClick: (handler: () => void) => void;
  offClick: (handler: () => void) => void;
}

export interface TelegramHapticFeedback {
  impactOccurred: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged: () => void;
}

export interface TelegramThemeParams {
  bg_color?: string;
  secondary_bg_color?: string;
}

export interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: { start_param?: string };
  themeParams?: TelegramThemeParams;
  viewportHeight?: number;
  viewportStableHeight?: number;
  BackButton?: TelegramBackButton;
  HapticFeedback?: TelegramHapticFeedback;
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  enableClosingConfirmation?: () => void;
  disableClosingConfirmation?: () => void;
  onEvent?: (event: 'viewportChanged', handler: () => void) => void;
  offEvent?: (event: 'viewportChanged', handler: () => void) => void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

type BackLayer = 'route' | 'screen' | 'overlay';
const backHandlers: Array<{ handler: () => void; layer: BackLayer }> = [];
let attachedBackButton: TelegramBackButton | null = null;

// Both the visible arrow and Telegram dispatch one action to the topmost layer.
export const requestAppBack = () => {
  for (const layer of ['overlay', 'screen', 'route'] as const) {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i].layer === layer) { backHandlers[i].handler(); return; }
    }
  }
};

export function getTelegramWebApp(): TelegramWebApp | null {
  return window.Telegram?.WebApp ?? null;
}

const START_PARAM_ROUTES: Record<string, string> = {
  add: '/add',
  record: '/add',
  history: '/history',
  safety: '/safety',
  sos: '/safety',
  progress: '/progress',
  stats: '/progress',
  settings: '/settings'
};

export function getTelegramStartParam(): string | null {
  try {
    const fromInitData = window.Telegram?.WebApp?.initDataUnsafe?.start_param;
    if (fromInitData) return fromInitData;
    const fromQuery = new URLSearchParams(window.location.search).get('tgWebAppStartParam');
    return fromQuery || null;
  } catch {
    return null;
  }
}

export function startParamToPath(param: string | null): string {
  if (!param) return '/';
  return START_PARAM_ROUTES[param] ?? '/';
}

const DEFAULT_SURFACE = '#0b0d1a';

export function initTelegramMiniApp(): boolean {
  const webApp = getTelegramWebApp();
  if (!webApp) return false;

  webApp.expand?.();
  if (!document.documentElement.dataset.theme) {
    const theme = webApp.themeParams ?? {};
    webApp.setHeaderColor?.(theme.secondary_bg_color ?? theme.bg_color ?? DEFAULT_SURFACE);
    webApp.setBackgroundColor?.(theme.bg_color ?? theme.secondary_bg_color ?? DEFAULT_SURFACE);
  }
  webApp.ready?.();
  return true;
}

export function enableClosingConfirmation(): void {
  getTelegramWebApp()?.enableClosingConfirmation?.();
}

export function disableClosingConfirmation(): void {
  getTelegramWebApp()?.disableClosingConfirmation?.();
}

export function subscribeTelegramViewport(): (() => void) | undefined {
  const webApp = getTelegramWebApp();
  if (!webApp) return undefined;

  const update = () => {
    const stableHeight = webApp.viewportStableHeight || webApp.viewportHeight;
    if (webApp.viewportHeight) {
      document.documentElement.style.setProperty('--tg-viewport-height', `${webApp.viewportHeight}px`);
    }
    if (stableHeight) {
      document.documentElement.style.setProperty('--tg-viewport-stable-height', `${stableHeight}px`);
    }
  };

  update();
  webApp.onEvent?.('viewportChanged', update);
  return () => webApp.offEvent?.('viewportChanged', update);
}

function syncTelegramBackButton() {
  const nextButton = getTelegramWebApp()?.BackButton ?? null;

  if (attachedBackButton && attachedBackButton !== nextButton) {
    attachedBackButton.offClick(requestAppBack);
    attachedBackButton.hide();
    attachedBackButton = null;
  }

  if (backHandlers.length === 0) {
    if (attachedBackButton) {
      attachedBackButton.offClick(requestAppBack);
      attachedBackButton.hide();
      attachedBackButton = null;
    }
    return;
  }

  if (!nextButton) return;
  if (attachedBackButton !== nextButton) {
    nextButton.onClick(requestAppBack);
    attachedBackButton = nextButton;
  }
  nextButton.show();
}

/**
 * Haptic feedback via Telegram WebApp. No-op outside Telegram (PWA).
 */
export function hapticImpact(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft' = 'light'): void {
  getTelegramWebApp()?.HapticFeedback?.impactOccurred(style);
}

export function hapticNotification(type: 'error' | 'success' | 'warning'): void {
  getTelegramWebApp()?.HapticFeedback?.notificationOccurred(type);
}

export function hapticSelection(): void {
  getTelegramWebApp()?.HapticFeedback?.selectionChanged();
}

/**
 * Overlays outrank screen guards and routes regardless of React effect ordering.
 * Within each layer, the last registration wins.
 */
export function registerTelegramBackHandler(handler: () => void, layer: BackLayer = 'overlay'): () => void {
  const entry = { handler, layer };
  backHandlers.push(entry);
  syncTelegramBackButton();

  return () => {
    const index = backHandlers.indexOf(entry);
    if (index >= 0) backHandlers.splice(index, 1);
    syncTelegramBackButton();
  };
}
