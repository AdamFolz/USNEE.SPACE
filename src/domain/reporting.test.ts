import { describe, it, expect } from 'vitest';
import type { ConsumptionEntry } from '../types';
import { buildInsights } from './insights';
import { buildObservationHistory } from './observationHistory';
import { completedSleepMs, durationLabel, periodStart } from './reporting';

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const now = at(29,12);
const row = (id: string, timestamp: number, extra: Partial<ConsumptionEntry> = {}): ConsumptionEntry => ({
  id, timestamp, updatedAt: timestamp, createdAt: timestamp, substanceId: 'custom', methodId: 'fixture',
  dose: 1, doseUnit: 'fixture', methodDetails: {}, alone: true, ...extra
});
describe('one retrospective calendar for visible counts', () => {
  it('separates individual entries and distinct days; future, undone and duplicate IDs do not inflate totals', () => {
    const entries = [row('a',at(29,9)), row('b',at(29,10)), row('c',at(23,0)), row('d',at(22,23)), row('e',at(1,10)),
      row('future',now+60_000), row('undo',at(27,0)), row('undo',at(27,0),{reversedAt:now}), row('a',at(29,9))];
    for (const [period, w, count, days] of [['7d',7,3,2], ['30d',30,5,4], ['all','all',5,4]] as const) {
      const history=buildObservationHistory({entries,moods:[],sleep:[],water:[],food:[]},period,'journal',now);
      expect(history).toMatchObject({sourceCount:count,recordedDays:days});
      expect(buildInsights(entries,[],[],w,now).summary).toMatchObject({entriesCount:count,daysWithEntries:days});
    }
  });
  it('includes the first local midnight exactly, including DST transition weeks', () => {
    for(const now of [new Date(2026,2,10,12), new Date(2026,10,3,12)]) {
      const first=new Date(now); first.setDate(first.getDate()-6); first.setHours(0,0,0,0);
      expect(periodStart('7d',+now)).toBe(+first);
      expect(buildInsights([row('in',+first),row('out',+first-1)],[],[],7,+now).summary.entriesCount).toBe(1);
    }
  });
  it('uses the newest journal revision before filtering its date and never revives a cancelled ID', () => {
    const late=row('edit',at(22,20),{updatedAt:now}), early=row('edit',at(27,20));
    const undone=row('u',at(28,10),{reversedAt:0}), active=row('u',at(28,11));
    expect(buildInsights([late,early,undone,active],[],[],7,now).summary.entriesCount).toBe(0);
  });
  it('does not make absence, partial data or a short positive sleep duration look like zero hours', () => {
    const short={id:'s',startTime:now-120_000,endTime:now,duration:120_000};
    const zero={id:'z',startTime:now-360000,endTime:now,duration:0};
    const unknown={id:'x',startTime:now-360000,endTime:now};
    const open={id:'o',startTime:now-30000,duration:30000};
    const clockError={id:'f',startTime:now+5,endTime:now+9,duration:4};
    const inconsistent={id:'b',startTime:now,endTime:now,duration:1};
    for (const s of [zero,unknown,open,clockError,inconsistent]) expect(completedSleepMs(s,now)).toBeNull();
    expect(buildInsights([],[],[zero,unknown,open],7,now).summary.avgSleepHours).toBeNull();
    const avg=buildInsights([],[],[short,zero],7,now).summary.avgSleepHours!;
    expect(durationLabel(avg*3600000)).toBe('2 мин');
    expect(durationLabel(2)).toBe('<1 мин');
    const tiny=buildObservationHistory({entries:[],moods:[],water:[],food:[],sleep:[{...short,startTime:now-10_000,duration:10_000}]},'7d','sleep',now);
    expect(tiny.status === 'ok' && tiny.total).toBeCloseTo(1 / 6);
    expect(durationLabel(null)).toBe('—');
  });
});
