import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { readBackupImport, runBackupImport, formatImportReport } from '../utils/backup';

interface Props {
  onDone: (summary: string) => void;
  onError?: (message: string) => void;
  label?: string;
}

/**
 * «У меня есть файл» — импорт бэкапа без захода в настройки.
 * Показывается на онбординге и на пустом Home: человек с очищенным кешем
 * восстанавливается из файла, не ища кнопку в настройках.
 */
export function ImportFromFile({ onDone, onError, label = 'У меня есть файл' }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const reportError = (message: string) => {
    setError(message);
    onError?.(message);
  };

  const handleClick = () => inputRef.current?.click();

  const handleChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const parsedFile = await readBackupImport(await file.text());
      if (!parsedFile) return;
      const report = await runBackupImport(parsedFile);
      if (report.accepted === 0) {
        reportError('В файле нет корректных записей');
        return;
      }
      onDone(formatImportReport(report));
    } catch (err) {
      reportError('Ошибка импорта: ' + (err as Error)?.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-usnee-border bg-usnee-surface2 px-4 text-sm font-semibold text-usnee-text transition-all active:scale-95"
      >
        <Upload className="h-4 w-4" aria-hidden="true" />
        {busy ? 'Восстановление…' : label}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-usnee-danger">{error}</p>}
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleChange}
        className="hidden"
        aria-label="Файл резервной копии"
      />
    </>
  );
}
