import { Circle, CircleDot } from 'lucide-react';

export interface MethodPickerProps {
  methods: Array<{ id: string; name: string; icon: string }>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function MethodPicker({ methods, selectedId, onSelect }: MethodPickerProps) {
  return (
    <div role="group" aria-label="Способ употребления" className="grid auto-rows-fr grid-cols-2 gap-2">
      {methods.map((method) => {
        const selected = method.id === selectedId;
        const Indicator = selected ? CircleDot : Circle;
        return (
          <button
            key={method.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(method.id)}
            className={`grid min-h-12 min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-1.5 rounded-lg border px-2 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-usnee-focus ${
              selected
                ? 'border-usnee-brand bg-usnee-surface2 text-usnee-text ring-1 ring-usnee-brand'
                : 'border-usnee-borderStrong bg-usnee-surface text-usnee-text2 hover:text-usnee-text'
            }`}
          >
            <Indicator className="h-4 w-4" aria-hidden="true" />
            <span className="min-w-0 text-body-sm font-semibold leading-tight [overflow-wrap:anywhere]">{method.name}</span>
          </button>
        );
      })}
    </div>
  );
}
