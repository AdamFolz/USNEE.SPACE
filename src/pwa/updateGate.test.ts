import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFormDraft, hasDraftEntries, loadFormDraft, saveFormDraft } from './draftStore';
import { clearUpdate, getUpdateState, markUpdateAvailable, snoozeUpdate, subscribeUpdate } from './updateGate';
import { hasUnsavedFormWork } from './formBusy';

describe('pwa draft/update gate', () => {
  beforeEach(() => {
    sessionStorage.clear();
    clearUpdate();
  });
  afterEach(() => {
    sessionStorage.clear();
    clearUpdate();
  });

  it('roundtrips a form draft through sessionStorage', () => {
    saveFormDraft('add', { dose: '2' });
    expect(hasDraftEntries()).toBe(true);
    expect(loadFormDraft<{ dose: string }>('add')).toEqual({ dose: '2' });
    clearFormDraft('add');
    expect(hasDraftEntries()).toBe(false);
    expect(loadFormDraft('add')).toBeNull();
  });

  it('ignores drafts older than a day', () => {
    sessionStorage.setItem('usnee-draft:add', JSON.stringify({ ts: Date.now() - 25 * 60 * 60 * 1000, data: {} }));
    expect(loadFormDraft('add')).toBeNull();
    expect(hasDraftEntries()).toBe(false);
  });

  it('blocks the reload while a draft exists', () => {
    expect(hasUnsavedFormWork()).toBe(false);
    saveFormDraft('add', { note: 'x' });
    expect(hasUnsavedFormWork()).toBe(true);
  });

  it('notifies subscribers on update state transitions', () => {
    let ticks = 0;
    const unsubscribe = subscribeUpdate(() => (ticks += 1));
    markUpdateAvailable();
    expect(getUpdateState().available).toBe(true);
    snoozeUpdate(60_000);
    expect(getUpdateState().snoozedUntil).toBeGreaterThan(Date.now());
    unsubscribe();
    markUpdateAvailable();
    expect(ticks).toBe(2);
  });
  it('keeps Later in this tab across a fresh document and expires on time', async () => {
    markUpdateAvailable();
    snoozeUpdate(60_000);
    const deadline = getUpdateState().snoozedUntil;
    vi.resetModules();
    const next = await import('./updateGate');
    next.markUpdateAvailable();
    expect(next.getUpdateState().snoozedUntil).toBe(deadline);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(deadline + 1);
    try {
      next.markUpdateAvailable();
      expect(next.getUpdateState().snoozedUntil).toBe(0);
    } finally { clock.mockRestore(); }
  });
});
