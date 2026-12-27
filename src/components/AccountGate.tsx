import { useState } from 'react';
import { Send, Smartphone } from 'lucide-react';
import { openTelegramAccount } from '../integrations/account';
import { Button } from './ui/Button';
import { InlineNotice } from './ui/InlineNotice';

type GateError = 'session' | 'network';
export function AccountGate({ start, initialError = null }: { start: (telegramSync: boolean) => Promise<void>; initialError?: GateError | null }) {
  const [busy, setBusy] = useState<'telegram' | 'local' | null>(null);
  const [error, setError] = useState<GateError | null>(initialError);

  async function enter(mode: 'telegram' | 'local') {
    if (busy) return;
    setError(null);
    setBusy(mode);
    try {
      if (mode === 'telegram') await openTelegramAccount();
      await start(mode === 'telegram');
    } catch (reason) {
      setError(reason instanceof Error && reason.message === 'Invalid Telegram session' ? 'session' : 'network');
      setBusy(null);
    }
  }

  return (
    <main className="app-shell overflow-y-auto px-5 text-usnee-text">
      <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center gap-7 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(24px,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3 text-sm font-bold tracking-widest">
          <span aria-hidden="true" className="display grid h-10 w-10 place-items-center rounded-xl bg-usnee-brand text-2xl text-white">U</span>
          USNEE
        </div>
        {import.meta.env.MODE === 'p1' && <InlineNotice tone="pending" title="P1 TEST">Только искусственные данные и отдельный тестовый аккаунт.</InlineNotice>}
        <section className="space-y-4" aria-labelledby="account-title">
          <h1 id="account-title" className="display text-4xl leading-tight">Твой дневник<br />в Telegram</h1>
          <p className="text-body-sm text-usnee-text2">
            При первом входе через Telegram записи этого аккаунта будут автоматически синхронизироваться с сервером в ЕС. Отключить синхронизацию можно в настройках.
          </p>
          {error && (
            <InlineNotice tone="danger" title={error === 'session' ? 'Telegram не подтвердил вход' : 'Сервис входа недоступен'}>
              {error === 'session' ? 'Закрой приложение и открой его заново из Telegram.' : 'Проверь соединение и попробуй ещё раз.'}
            </InlineNotice>
          )}
          <Button size="lg" className="w-full" disabled={!!busy} loading={busy === 'telegram'} onClick={() => void enter('telegram')}>
            {!busy && <Send size={18} aria-hidden="true" />}
            {busy === 'telegram' ? 'Проверяем вход…' : error === 'network' ? 'Повторить вход' : 'Войти через Telegram'}
          </Button>
        </section>
        <section className="space-y-3 border-t border-usnee-border pt-5" aria-labelledby="local-title">
          <h2 id="local-title" className="text-title-md">На этом устройстве</h2>
          <p className="text-body-sm text-usnee-text2">
            Здесь остались записи из прежней версии. Этот дневник работает без синхронизации.
          </p>
          <Button variant="secondary" className="w-full" disabled={!!busy} loading={busy === 'local'} onClick={() => void enter('local')}>
            <Smartphone size={17} aria-hidden="true" />Открыть локально
          </Button>
          <details className="text-body-sm text-usnee-text2">
            <summary className="cursor-pointer py-3">Как перенести записи?</summary>
            Открой локальный дневник и экспортируй данные в настройках. Затем заново открой приложение через Telegram, войди и импортируй файл в настройках.
          </details>
        </section>
      </div>
    </main>
  );
}
