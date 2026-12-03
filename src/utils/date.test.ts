import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatDateTime,
  formatDate,
  formatTime,
  generateId,
  startOfDay,
  startOfMonth,
  startOfWeek,
  timeSince
} from './date';

// Все границы считаются локальным временем (date-fns работает в TZ машины),
// поэтому ожидаемые точки собираются локальным конструктором new Date(y, m, d, ...).
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

afterEach(() => {
  vi.useRealTimers();
});

function freezeLocal(now: Date): void {
  vi.useFakeTimers({ now: now.getTime() });
}

describe('formatTime / formatDate', () => {
  it('полуночь и конец суток', () => {
    expect(formatTime(new Date(2026, 10, 15, 0, 0, 0, 0).getTime())).toBe('00:00');
    expect(formatTime(new Date(2026, 10, 15, 23, 59, 59, 999).getTime())).toBe('23:59');
    expect(formatTime(new Date(2026, 10, 15, 9, 5, 0, 0).getTime())).toBe('09:05');
  });

  it('переход через месяц и год в дате', () => {
    expect(formatDate(new Date(2026, 10, 30).getTime())).toBe('30 нояб.');
    expect(formatDate(new Date(2026, 11, 1).getTime())).toBe('01 дек.');
    expect(formatDate(new Date(2026, 11, 31).getTime())).toBe('31 дек.');
    expect(formatDate(new Date(2027, 0, 1).getTime())).toBe('01 янв.');
  });

  it('невалидный ввод бросает, а не печатает Invalid Date', () => {
    expect(() => formatTime(Number.NaN)).toThrow();
    expect(() => formatDate(new Date('не дата').getTime())).toThrow();
  });
});

describe('formatDateTime — сегодня/вчера на границах дня', () => {
  it('00:00:00.000 и 23:59:59.999 одного дня — оба «Сегодня»', () => {
    freezeLocal(new Date(2026, 10, 15, 12, 0, 0, 0)); // воскресенье, середина дня
    expect(formatDateTime(new Date(2026, 10, 15, 0, 0, 0, 0).getTime())).toBe('Сегодня, 00:00');
    expect(formatDateTime(new Date(2026, 10, 15, 23, 59, 59, 999).getTime())).toBe('Сегодня, 23:59');
  });

  it('вчера 23:59:59.999 — «Вчера», позавчера 00:00 — уже дата', () => {
    freezeLocal(new Date(2026, 10, 15, 0, 0, 0, 500)); // «сейчас» ровно за секунду до полуночи
    expect(formatDateTime(new Date(2026, 10, 14, 23, 59, 59, 999).getTime())).toBe('Вчера, 23:59');
    expect(formatDateTime(new Date(2026, 10, 13, 0, 0, 0, 0).getTime())).toBe('13 нояб., 00:00');
  });

  it('граница года: 31 дек 23:59 относительно 1 янв — «Вчера»', () => {
    freezeLocal(new Date(2027, 0, 1, 0, 30, 0, 0));
    expect(formatDateTime(new Date(2026, 11, 31, 23, 59, 59, 999).getTime())).toBe('Вчера, 23:59');
    expect(formatDateTime(new Date(2026, 11, 30, 23, 59, 0, 0).getTime())).toBe('30 дек., 23:59');
  });

  it('граница месяца: 30 ноя 23:59 относительно 1 дек — «Вчера»', () => {
    freezeLocal(new Date(2026, 11, 1, 0, 30, 0, 0));
    expect(formatDateTime(new Date(2026, 10, 30, 23, 59, 59, 999).getTime())).toBe('Вчера, 23:59');
    expect(formatDateTime(new Date(2026, 10, 29, 12, 0, 0, 0).getTime())).toBe('29 нояб., 12:00');
  });

  it('високосный край: 29 фев 23:59 относительно 1 мар — «Вчера»', () => {
    freezeLocal(new Date(2024, 2, 1, 0, 30, 0, 0));
    expect(formatDateTime(new Date(2024, 1, 29, 23, 59, 59, 999).getTime())).toBe('Вчера, 23:59');
  });

  it('будущее и невалидный ввод: будущее — «Сегодня», NaN бросает', () => {
    freezeLocal(new Date(2026, 10, 15, 12, 0, 0, 0));
    expect(formatDateTime(Date.now() + 5 * HOUR)).toBe('Сегодня, 17:00');
    expect(() => formatDateTime(Number.NaN)).toThrow();
  });
});

describe('timeSince — границы порогов мин/ч/д', () => {
  const NOW = new Date(2026, 10, 15, 12, 0, 0, 0).getTime();

  it('ровно секунда до полуночи всё ещё «сейчас», порог минуты — ровно 60 секунд', () => {
    freezeLocal(new Date(NOW));
    expect(timeSince(NOW)).toBe('Только что');
    expect(timeSince(NOW - 59_999)).toBe('Только что');
    expect(timeSince(NOW - 60_000)).toBe('1 мин назад');
    expect(timeSince(NOW - 59 * 60_000 - 999)).toBe('59 мин назад');
  });

  it('час/сутки/неделя: 23ч остаётся часами, 24ч — уже днями, 7д — датой', () => {
    freezeLocal(new Date(NOW));
    expect(timeSince(NOW - HOUR)).toBe('1 ч назад');
    expect(timeSince(NOW - 23 * HOUR - 59 * 60_000)).toBe('23 ч назад');
    expect(timeSince(NOW - DAY)).toBe('1 д назад');
    expect(timeSince(NOW - 6 * DAY - 23 * HOUR)).toBe('6 д назад');
    expect(timeSince(NOW - 7 * DAY)).toBe(formatDate(NOW - 7 * DAY));
    expect(timeSince(NOW - 7 * DAY)).toBe('08 нояб.');
  });

  it('будущий timestamp не даёт отрицательных значений; NaN бросает', () => {
    freezeLocal(new Date(NOW));
    expect(timeSince(NOW + 10 * 60_000)).toBe('Только что');
    expect(() => timeSince(Number.NaN)).toThrow();
  });
});

describe('startOfDay', () => {
  it('23:59:59.999 и 00:00:00.001 одного дня — одно и то же начало суток', () => {
    const late = new Date(2026, 10, 15, 23, 59, 59, 999).getTime();
    const early = new Date(2026, 10, 15, 0, 0, 0, 1).getTime();
    expect(startOfDay(late)).toBe(startOfDay(early));
    expect(startOfDay(late)).toBe(new Date(2026, 10, 15, 0, 0, 0, 0).getTime());
  });

  it('идемпотентность и обнуление полей', () => {
    const midnight = startOfDay(new Date(2026, 10, 15, 23, 59, 59, 999).getTime());
    expect(startOfDay(midnight)).toBe(midnight);
    const d = new Date(midnight);
    expect([d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()]).toEqual([0, 0, 0, 0]);
    expect(d.getDate()).toBe(15);
  });

  it('DST-подобные края (переводы часов): сутки остаются одними календарными, длина — 23/24/25 ч', () => {
    // 08.03.2026 и 01.11.2026 — переводы в ряде TZ; 29.03.2026 — EU.
    // В TZ без переходов assertions ниже тоже верны: проверка на множество длин, а не на фиксированные 86400000.
    for (const day of [new Date(2026, 2, 8), new Date(2026, 2, 9), new Date(2026, 10, 1), new Date(2026, 10, 2), new Date(2026, 2, 29), new Date(2026, 2, 30)]) {
      const start = startOfDay(day.getTime());
      const asDate = new Date(start);
      expect([asDate.getFullYear(), asDate.getMonth(), asDate.getDate()])
        .toEqual([day.getFullYear(), day.getMonth(), day.getDate()]);
    }
    for (const [from, to] of [[new Date(2026, 2, 8), new Date(2026, 2, 9)], [new Date(2026, 10, 1), new Date(2026, 10, 2)], [new Date(2026, 2, 29), new Date(2026, 2, 30)]] as const) {
      const length = startOfDay(to.getTime()) - startOfDay(from.getTime());
      expect([23 * HOUR, DAY, 25 * HOUR]).toContain(length);
    }
  });

  it('переход через месяц/год: 31 дек 23:59 и 1 янв 00:00 — разные сутки', () => {
    const before = startOfDay(new Date(2026, 11, 31, 23, 59, 59, 999).getTime());
    const after = startOfDay(new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
    expect(after).not.toBe(before);
    expect(after - before).toBe(DAY); // в TZ без ночного перехода ровно сутки; в иных — смещение на час не меняет календарный факт
  });

  it('NaN -> NaN', () => {
    expect(Number.isNaN(startOfDay(Number.NaN))).toBe(true);
  });
});

describe('startOfWeek — неделя с понедельника', () => {
  it('воскресенье принадлежит неделе с понедельника той же недели', () => {
    // 15.11.2026 — воскресенье; понедельник этой недели — 09.11.2026
    expect(startOfWeek(new Date(2026, 10, 15, 23, 59, 59, 999).getTime()))
      .toBe(new Date(2026, 10, 9, 0, 0, 0, 0).getTime());
  });

  it('сам понедельник и середина недели, суббота — всё в понедельник 00:00', () => {
    expect(startOfWeek(new Date(2026, 10, 9, 0, 0, 0, 0).getTime())).toBe(new Date(2026, 10, 9).getTime());
    expect(startOfWeek(new Date(2026, 10, 11, 13, 45).getTime())).toBe(new Date(2026, 10, 9).getTime());
    expect(startOfWeek(new Date(2026, 10, 14, 23, 59).getTime())).toBe(new Date(2026, 10, 9).getTime());
  });

  it('переход через год: чт 01.01.2026 -> пн 29.12.2025', () => {
    expect(startOfWeek(new Date(2026, 0, 1, 12, 0).getTime()))
      .toBe(new Date(2025, 11, 29, 0, 0, 0, 0).getTime());
  });

  it('переход через месяц: вс 01.11.2026 -> пн 26.10.2026', () => {
    expect(startOfWeek(new Date(2026, 10, 1, 23, 59, 59, 999).getTime()))
      .toBe(new Date(2026, 9, 26, 0, 0, 0, 0).getTime());
  });

  it('високосный край: 29.02.2024 (чт) -> 26.02.2024 (пн)', () => {
    expect(startOfWeek(new Date(2024, 1, 29, 12, 0).getTime()))
      .toBe(new Date(2024, 1, 26, 0, 0, 0, 0).getTime());
  });

  it('результат всегда понедельник и полночь', () => {
    for (const day of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const start = new Date(startOfWeek(new Date(2026, 10, day + 7, 17, 30).getTime()));
      expect(start.getDay()).toBe(1);
      expect([start.getHours(), start.getMinutes()]).toEqual([0, 0]);
    }
  });

  it('NaN -> NaN', () => {
    expect(Number.isNaN(startOfWeek(Number.NaN))).toBe(true);
  });
});

describe('startOfMonth', () => {
  it('середина месяца -> первое, 00:00:00.000', () => {
    expect(startOfMonth(new Date(2026, 10, 15, 23, 59, 59, 999).getTime()))
      .toBe(new Date(2026, 10, 1, 0, 0, 0, 0).getTime());
  });

  it('уже первое в полночь — без изменений', () => {
    const first = new Date(2026, 10, 1, 0, 0, 0, 0).getTime();
    expect(startOfMonth(first)).toBe(first);
  });

  it('конец декабря -> 1 декабря того же года (месяц не перескакивает)', () => {
    const start = new Date(startOfMonth(new Date(2026, 11, 31, 23, 59, 59, 999).getTime()));
    expect([start.getFullYear(), start.getMonth(), start.getDate()]).toEqual([2026, 11, 1]);
  });

  it('високос: 29 фев 2024 -> 1 фев 2024', () => {
    expect(startOfMonth(new Date(2024, 1, 29, 12, 0).getTime()))
      .toBe(new Date(2024, 1, 1, 0, 0, 0, 0).getTime());
  });

  it('DST-подобный край: старт месяца остаётся полночью первого числа', () => {
    // 01.11.2026 — перевод в ряде TZ; полночь в этих зонах существует.
    const start = new Date(startOfMonth(new Date(2026, 10, 30, 12, 0).getTime()));
    expect([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours(), start.getMinutes()])
      .toEqual([2026, 10, 1, 0, 0]);
  });

  it('NaN -> NaN', () => {
    expect(Number.isNaN(startOfMonth(Number.NaN))).toBe(true);
  });
});

describe('generateId', () => {
  it('формат base36 и уникальность на плотной серии', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      const id = generateId();
      expect(id).toMatch(/^[0-9a-z]+$/);
      expect(id.length).toBeGreaterThan(3);
      ids.add(id);
    }
    expect(ids.size).toBe(1000);
  });
});
