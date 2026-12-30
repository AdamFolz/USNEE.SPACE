import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDB, getEntries } from '../utils/db';
import { encryptData } from '../utils/crypto';
import { ImportFromFile } from './ImportFromFile';

const ts = Date.UTC(2026, 10, 15);
const entry = { id: 'fixture-entry', substanceId: 'custom', substanceName: 'Тест', methodId: 'oral', dose: 1, doseUnit: 'шт', alone: false, methodDetails: {}, timestamp: ts, createdAt: ts, updatedAt: ts };
const v1 = JSON.stringify({ entries: [entry] });
const v2 = JSON.stringify({ format: 'usnee-export', v: 2, entries: [entry], entriesByStore: {} });

beforeEach(() => {
  closeDB();
  indexedDB = new IDBFactory();
});
afterEach(() => vi.restoreAllMocks());

function choose(text: string) {
  const file = new File([text], 'fixture.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => text });
  fireEvent.change(screen.getByLabelText('Файл резервной копии'), { target: { files: [file] } });
}

describe('quick backup import with real crypto and IndexedDB', () => {
  it.each([v1, v2])('reads plain legacy and current backups without a password', async (text) => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    const done = vi.fn();
    render(<ImportFromFile onDone={done} />);
    choose(text);
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(prompt).not.toHaveBeenCalled();
    expect((await getEntries()).map(e => e.id)).toEqual([entry.id]);
  });

  it.each([v1, v2])('decrypts a genuine JSON envelope and does not duplicate on retry', async (text) => {
    const encrypted = await encryptData(text, 'test-password');
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('test-password');
    const done = vi.fn();
    render(<ImportFromFile onDone={done} />);
    choose(encrypted);
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect((await getEntries()).map(e => e.id)).toEqual([entry.id]);
    choose(encrypted);
    await waitFor(() => expect(done).toHaveBeenCalledTimes(2));
    expect(await getEntries()).toHaveLength(1);
  });

  it('surfaces a wrong password and allows retry without partial writes', async () => {
    const encrypted = await encryptData(v2, 'test-password');
    const prompt = vi.spyOn(window, 'prompt').mockReturnValueOnce('wrong').mockReturnValue('test-password');
    const done = vi.fn();
    render(<ImportFromFile onDone={done} />);
    choose(encrypted);
    expect(await screen.findByRole('alert')).toHaveTextContent(/расшифровать/);
    expect(await getEntries()).toHaveLength(0);
    expect(done).not.toHaveBeenCalled();
    choose(encrypted);
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await getEntries()).toHaveLength(1);
  });

  it('cancels without a write, and reports a malformed file without prompting', async () => {
    const encrypted = await encryptData(v2, 'test-password');
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    const done = vi.fn();
    render(<ImportFromFile onDone={done} />);
    choose(encrypted);
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(await getEntries()).toHaveLength(0);
    choose('{broken');
    expect(await screen.findByRole('alert')).toHaveTextContent(/JSON/);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(await getEntries()).toHaveLength(0);
    expect(done).not.toHaveBeenCalled();
  });
});
