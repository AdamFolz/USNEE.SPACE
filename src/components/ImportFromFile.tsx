import { useRef } from 'react';
import { Upload } from 'lucide-react';
import { decryptData } from '../utils/crypto';
import { parseBackupImport, runBackupImport, formatImportReport } from '../utils/backup';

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

  const handleClick = () => inputRef.current?.click();

  const handleChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      let data = text;
      // Зашифрованный файл ≠ JSON: пробуем расшифровку только тогда, когда JSON.parse не взошёл.
      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(data);
      } catch {
        const password = window.prompt('Файл зашифрован. Введи пароль:');
        if (!password) return;
        data = await decryptData(text, password);
        parsedRaw = JSON.parse(data);
      }
      const parsedFile = parseBackupImport(parsedRaw);
      const report = await runBackupImport(parsedFile);
      if (report.accepted === 0) {
        onError?.('В файле нет корректных записей');
        return;
      }
      onDone(formatImportReport(report));
    } catch (err) {
      onError?.('Ошибка импорта: ' + (err as Error)?.message);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-usnee-border bg-usnee-surface2 px-4 text-sm font-semibold text-usnee-text transition-all active:scale-95"
      >
        <Upload className="h-4 w-4" aria-hidden="true" />
        {label}
      </button>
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
