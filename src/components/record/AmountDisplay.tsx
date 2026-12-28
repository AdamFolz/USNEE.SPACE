import type { Batch } from '../../types';
import { parseRecordAmount } from '../../domain/record';
import { formatAmount } from '../../utils/batchPresentation';
import { Surface } from '../ui';

export interface AmountDisplayProps {
  value: string;
  unit: string;
  batch?: Batch | null;
  error?: string;
  disabled?: boolean;
  onChange?: (value: string) => void;
  onUnitChange: (unit: 'мл' | 'мг') => void;
}

export function AmountDisplay({ value, unit, batch, error, disabled, onChange, onUnitChange }: AmountDisplayProps) {
  const amount = parseRecordAmount(value, unit, batch?.concentration);
  const remaining = batch && amount.calculatedMassMg !== undefined ? batch.remaining - amount.calculatedMassMg : undefined;
  return (
    <Surface variant="glass" className="min-w-0 p-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
        <div className="min-w-0">
          <label htmlFor="record-amount" className="mb-1.5 block text-body-sm font-semibold text-usnee-text2">Количество</label>
          <input
            id="record-amount"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'record-unit-current record-amount-error' : 'record-unit-current'}
            inputMode="decimal"
            enterKeyHint="done"
            value={value}
            readOnly={onChange === undefined}
            disabled={disabled}
            onChange={(event) => onChange?.(event.target.value)}
            placeholder="0"
            className="block h-12 w-full min-w-0 rounded-lg border border-usnee-borderStrong bg-usnee-bg px-3 text-[1.0625rem] tabular-nums text-usnee-text placeholder:text-usnee-text3 focus-visible:ring-2 focus-visible:ring-usnee-focus"
          />
          <span id="record-unit-current" className="sr-only">Единица: {unit}</span>
        </div>
        <div role="group" aria-labelledby="record-unit-label">
          <span id="record-unit-label" className="mb-1.5 block text-body-sm font-semibold text-usnee-text2">Единица</span>
          <div className="flex rounded-lg border border-usnee-borderStrong bg-usnee-bg p-px">
            {(['мл', 'мг'] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={option === unit}
                onClick={() => onUnitChange(option)}
                className={`inline-flex h-11 min-w-11 items-center justify-center rounded-md px-2 text-body-sm font-semibold focus-visible:ring-2 focus-visible:ring-usnee-focus ${option === unit ? 'bg-usnee-surface2 text-usnee-text underline decoration-2 underline-offset-4' : 'text-usnee-text2 hover:text-usnee-text'}`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      </div>
      {amount.calculatedMassMg !== undefined && <p className="mt-2 text-body-md text-usnee-text2">≈ {formatAmount(amount.calculatedMassMg)} мг</p>}
      {remaining !== undefined && remaining >= 0 && <p className="mt-1 text-caption text-usnee-text3">После записи: ≈ {formatAmount(remaining)} мг · {formatAmount(remaining / batch!.concentration)} мл</p>}
      {error && <p id="record-amount-error" role="alert" className="mt-2 text-body-sm text-usnee-danger">{error}</p>}
    </Surface>
  );
}
