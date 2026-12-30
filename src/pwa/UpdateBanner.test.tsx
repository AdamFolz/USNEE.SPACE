import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateBanner } from './UpdateBanner';
import { clearUpdate, markUpdateAvailable, setUpdateApplier } from './updateGate';

afterEach(() => {
  cleanup();
  clearUpdate();
  setUpdateApplier(null);
  sessionStorage.clear();
});

describe('PWA update banner', () => {
  it('shows an update that became available before mounting', () => {
    markUpdateAvailable();
    render(<UpdateBanner />);
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeVisible();
  });

  it('does not apply an update while a form has declared unsaved work', async () => {
    const apply = vi.fn(async () => undefined);
    setUpdateApplier(apply);
    render(<><input data-usnee-unsaved="true" defaultValue="fixture" /><UpdateBanner /></>);
    markUpdateAvailable();
    await userEvent.click(await screen.findByRole('button', { name: 'Обновить' }));
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByText(/незавершённая запись/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Позже' }));
    expect(screen.queryByText(/Доступна новая версия/)).not.toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
  });
});
