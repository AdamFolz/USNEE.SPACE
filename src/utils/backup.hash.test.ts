// Мутационный контроль: 10000 записей одной формы обязаны дать 10000 уникальных operationId.
import { describe, expect, it } from 'vitest';
import { deterministicHash, importOperationId, contentHashOf } from './backup';

const COLLISION_TARGET = 0;

describe(' stressed: 10000 operationId уникальны (ровировка ревью тура 4)', () => {
  it('imp-hash не коллизирует на 10000 записей одинаковой формы', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const rec = {
        id: 'ent-' + i,
        amount: (i * 13) % 500,
        date: new Date(1_700_000_000_000 + i * 60_000).toISOString(),
        substanceId: ['weed', 'mdma', 'lsd', 'speed'][i % 4]
      };
      const op = importOperationId(rec.id, 'entry:create', contentHashOf(rec));
      seen.add(op);
    }
    expect(seen.size - 10_000).toBe(COLLISION_TARGET);
  });

  it('det_hash детерминирован и даёт 16 hex', () => {
    const a = deterministicHash('stable-input');
    const b = deterministicHash('stable-input');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it('числовые суффиксы не коллизируют (слабое место старого djb2-семейства)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100_000; i++) {
      seen.add(deterministicHash('fixed-entity:fixed-kind:counter=' + i));
    }
    expect(seen.size).toBe(100_000);
  });
});
