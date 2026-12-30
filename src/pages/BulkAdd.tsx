import { useAppBack } from '../hooks/useAppBack';
import { registerTelegramBackHandler } from '../integrations/telegram';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Save, Trash2 } from 'lucide-react';
import { Button, Dialog, Surface, TopBar } from '../components/ui';
import { SubstanceIcon } from '../components/record/SubstanceIcon';
import { METHODS } from '../constants/methods';
import { SUBSTANCES } from '../constants/substances';
import { useQuickRecordDefaults } from '../hooks/useQuickRecordDefaults';
import { parseRecordAmount, type QuickRecordDraft } from '../domain/record';
import { prepareRecordCommand, persistPreparedRecord, PreparedRecordCommand } from '../services/recordPersistence';
import { useAppStore } from '../stores/appStore';
import { describeWriteError } from '../utils/storagePersist';

interface BulkRow {
  key: number;
  substanceId: string;
  methodId: string;
  amountInput: string;
  amountUnit: QuickRecordDraft['amountUnit'];
  occurredAt: number;
}

// Native fields share the same height and radius; 16px avoids focus-zoom on iOS.
const fieldClass = 'block min-h-12 w-full min-w-0 max-w-full rounded-md border border-usnee-border bg-usnee-surface text-base text-usnee-text';

const toLocalInput = (timestamp: number) => {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const rowErrors = (row: BulkRow): string[] => {
  const errors: string[] = [];
  if (!row.substanceId) errors.push('вещество');
  if (!row.methodId) errors.push('способ');
  if (!parseRecordAmount(row.amountInput, row.amountUnit).valid) errors.push('количество');
  if (!Number.isFinite(row.occurredAt) || row.occurredAt > Date.now() + 300_000) errors.push('время');
  return errors;
};

export default function BulkAdd() {
  const navigate = useNavigate();
  const returnToPrevious = useAppBack();
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const defaults = useQuickRecordDefaults();
  const setLastRecordContext = useAppStore((state) => state.setLastRecordContext);
  const now = Date.now();
  const [rows, setRows] = useState<BulkRow[]>([
    { key: 1, substanceId: '', methodId: '', amountInput: '', amountUnit: 'мг', occurredAt: now }
  ]);
  const pending = useRef(new Map<number, PreparedRecordCommand>());
  const writing = useRef(false);
  const remaining = useRef<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [problems, setProblems] = useState<string[]>([]);

  useEffect(() => {
    if (touched || saving) return registerTelegramBackHandler(() => {
      if (!saving) setLeaveOpen(true);
    }, 'screen');
  }, [touched, saving]);
  const totalValid = rows.filter((row) => rowErrors(row).length === 0).length;

  const update = (key: number, patch: Partial<BulkRow>) => {
    pending.current.delete(key);
    setTouched(true);
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    setProblems([]);
  };

  const addRow = () => {
    setTouched(true);
    setRows((current) => {
      const last = current[current.length - 1];
      // Повторяем вещество, способ и единицу прошлой строки: чаще всего доза следующая
      // вводится тем же способом, а заполнять всё заново долго.
      return [
        ...current,
        {
          key: current.reduce((max, row) => Math.max(max, row.key), 0) + 1,
          substanceId: last?.substanceId ?? '',
          methodId: last?.methodId ?? '',
          amountInput: '',
          amountUnit: last?.amountUnit ?? 'мг',
          occurredAt: now
        }
      ];
    });
  };

  const removeRow = (key: number) => {
    pending.current.delete(key);
    setRows((current) => (current.length === 1 ? current : current.filter((row) => row.key !== key)));
  };

  const draftFor = (row: BulkRow): QuickRecordDraft => {
    const substance = SUBSTANCES.find((item) => item.id === row.substanceId);
    const method = METHODS.find((item) => item.id === row.methodId);
    return {
      substanceId: row.substanceId,
      substanceName: substance?.name,
      methodId: row.methodId,
      methodName: method?.name,
      amountInput: row.amountInput.replace(',', '.'),
      amountUnit: row.amountUnit,
      occurredAt: row.occurredAt,
      alone: true
    };
  };

  const save = async () => {
    if (writing.current || totalValid !== rows.length || defaults.status !== 'ready') return;
    const usable = rows.filter((row) => rowErrors(row).length === 0);
    if (!usable.length) {
      setProblems(['Заполни хотя бы одну строку: вещество, способ и количество.']);
      return;
    }

    writing.current = true;
    const completed = new Set<number>();
    setSaving(true);
    setProblems([]);
    const failed: string[] = [];
    const prepared: PreparedRecordCommand[] = [];
    let last: BulkRow | null = null;

    for (const row of usable) {
      try {
        const batch = defaults.batch && remaining.current !== undefined
          ? { ...defaults.batch, remaining: remaining.current } : defaults.batch;
        const previous = pending.current.get(row.key);
        const command = prepareRecordCommand(draftFor(row), batch, previous && {
          entryId: previous.entry.id, operationId: previous.operation.operationId, movementId: previous.movement?.id
        });
        pending.current.set(row.key, command);
        await persistPreparedRecord(command);
        completed.add(row.key);
        pending.current.delete(row.key);
        remaining.current = command.nextBatchRemaining;
        prepared.push(command);
        last = row;
      } catch (error) {
        const substance = SUBSTANCES.find((item) => item.id === row.substanceId)?.name ?? 'строка';
        failed.push(`${substance}: ${describeWriteError(error)}`);
      }
    }

    writing.current = false;
    setSaving(false);
    setSavedCount(count => count + prepared.length);

    if (last) {
      const entry = prepared[prepared.length - 1]?.entry;
      if (entry) {
        setLastRecordContext({
          substanceId: entry.substanceId,
          substanceName: entry.substanceName,
          methodId: entry.methodId,
          methodName: entry.methodName,
          amountUnit: entry.doseUnit,
          batchId: entry.batchId,
          injectionSite: entry.injectionSite
        });
      }
    }

    if (failed.length) {
      setRows(rows.filter(row => !completed.has(row.key)));
      setProblems(failed);
      return;
    }
    navigate('/history', { replace: true });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <TopBar title="Массовая запись" eyebrow="ПАЧКОЙ ЗА ДЕНЬ" />

      <p className="text-body-sm text-usnee-text2">
        Вспомнил вечером — впиши всё сразу. Строки сохранятся по очереди, каждая останется на устройстве.
      </p>

      <fieldset disabled={saving} className="min-w-0 space-y-3">
        {rows.map((row, index) => {
          const errors = rowErrors(row);
          return (
            <Surface key={row.key} className="min-w-0 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption uppercase text-usnee-text3">Строка {index + 1}</span>
                {rows.length > 1 && (
                  <Button
                    iconOnly
                    variant="ghost"
                    onClick={() => removeRow(row.key)}
                    aria-label={`Удалить строку ${index + 1}`}
                    className="shrink-0 text-usnee-text3 hover:text-usnee-danger"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </div>

              <div className="mt-2 grid min-w-0 gap-2 min-[520px]:grid-cols-2">
                <label className="relative block min-w-0">
                  <span className="sr-only">Вещество</span>
                  <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
                    <SubstanceIcon substanceId={row.substanceId} color={SUBSTANCES.find((s) => s.id === row.substanceId)?.color} />
                  </span>
                  <select
                    value={row.substanceId}
                    onChange={(event) => update(row.key, { substanceId: event.target.value })}
                    className={`${fieldClass} pl-11 pr-2`}
                  >
                    <option value="">Вещество</option>
                    {SUBSTANCES.map((substance) => (
                      <option key={substance.id} value={substance.id}>
                        {substance.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block min-w-0">
                  <span className="sr-only">Способ</span>
                  <select
                    value={row.methodId}
                    onChange={(event) => update(row.key, { methodId: event.target.value })}
                    className={`${fieldClass} px-3`}
                  >
                    <option value="">Способ</option>
                    {METHODS.map((method) => (
                      <option key={method.id} value={method.id}>
                        {method.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="mt-2 grid min-w-0 grid-cols-2 gap-2">
                <input
                  value={row.amountInput}
                  onChange={(event) => update(row.key, { amountInput: event.target.value })}
                  inputMode="decimal"
                  aria-label="Количество"
                  placeholder="0"
                  className={`${fieldClass} num px-3 text-center`}
                />
                <select
                  value={row.amountUnit}
                  onChange={(event) => update(row.key, { amountUnit: event.target.value as QuickRecordDraft['amountUnit'] })}
                  aria-label="Единица"
                  className={`${fieldClass} px-3 text-center`}
                >
                  <option value="мг">мг</option>
                  <option value="мл">мл</option>
                  <option value="шт">шт</option>
                  <option value="доза">доза</option>
                </select>
                <input
                  type="datetime-local"
                  value={toLocalInput(row.occurredAt)}
                  onChange={(event) => {
                    const parsed = new Date(event.target.value).getTime();
                    update(row.key, { occurredAt: parsed });
                  }}
                  aria-label="Когда"
                  className={`${fieldClass} num col-span-full px-3`}
                />
              </div>

              {errors.length > 0 && (
                <p className="mt-2 text-caption text-usnee-text3">Не хватает: {errors.join(', ')}</p>
              )}
            </Surface>
          );
        })}
      </fieldset>

      <Button disabled={saving} variant="secondary" onClick={addRow}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        Ещё строка
      </Button>

      {problems.length > 0 && (
        <Surface variant="danger" className="p-3">
          <p className="text-body-sm font-semibold text-usnee-danger">
            {savedCount > 0 ? `Сохранилось ${savedCount}, остальное нет` : 'Не сохранилось'}
          </p>
          <ul className="mt-1 space-y-0.5 text-caption text-usnee-text2">
            {problems.map((problem, index) => (
              <li key={index}>{problem}</li>
            ))}
          </ul>
        </Surface>
      )}

      <Button onClick={() => void save()} loading={saving} disabled={totalValid !== rows.length || defaults.status !== 'ready'}>
        <Save className="h-5 w-5" aria-hidden="true" />
        Записать {totalValid === rows.length ? `${totalValid} шт.` : 'пачкой'}
      </Button>

      <Dialog open={leaveOpen} onClose={() => setLeaveOpen(false)} title="Выйти из формы?"
        footer={<><Button variant="secondary" onClick={() => setLeaveOpen(false)}>Остаться</Button>
          <Button variant="danger" onClick={returnToPrevious}>Выйти без сохранения</Button></>}>
        Введённые строки не сохранятся.
      </Dialog>
      <p className="pb-2 text-center text-caption text-usnee-text3">
        Отменить можно по одной — в журнале, пока запись свежая.
      </p>
    </div>
  );
}
