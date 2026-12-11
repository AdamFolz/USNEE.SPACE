import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BottomSheet } from './BottomSheet';

vi.mock('../../integrations/telegram', () => ({ registerTelegramBackHandler: vi.fn(() => vi.fn()) }));

describe('BottomSheet', () => {
  it('closes on Escape', async () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open onClose={onClose} title="Тест">
        <button type="button">Внутри</button>
      </BottomSheet>
    );
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('exposes dialog semantics and hides the backdrop from the a11y tree', () => {
    render(
      <BottomSheet open onClose={() => {}} title="Тест">
        <button type="button">Внутри</button>
      </BottomSheet>
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // The only announced "Закрыть" control is the close button inside the panel.
    expect(screen.getByRole('button', { name: 'Закрыть' })).toBeInTheDocument();
  });

  it('traps Tab focus inside the panel', async () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open onClose={onClose} title="Тест">
        <button type="button">Первый</button>
        <button type="button">Второй</button>
      </BottomSheet>
    );
    const close = screen.getByRole('button', { name: 'Закрыть' });
    await waitFor(() => expect(document.activeElement).toBe(close));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Первый' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Второй' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(close);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Второй' }));
  });

  it('locks background scrolling (body and app-scroll) and restores it on close', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(false);
      // Нестабильный колбэк — регрессия на пересъёмку фокуса при re-render.
      return (
        <>
          <main className="app-scroll" data-testid="scroll">
            <button type="button" onClick={() => setOpen(true)}>Открыть</button>
          </main>
          {open && (
            <BottomSheet open={open} onClose={() => setOpen(false)} title="Тест">
              <button type="button">Внутри</button>
            </BottomSheet>
          )}
        </>
      );
    }
    render(<Harness />);
    const scrollHost = document.querySelector<HTMLElement>('.app-scroll')!;
    await user.click(screen.getByRole('button', { name: 'Открыть' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(document.body.style.overflow).toBe('hidden');
    expect(scrollHost.style.overflow).toBe('hidden');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.style.overflow).not.toBe('hidden');
    expect(scrollHost.style.overflow).not.toBe('hidden');
  });

  it('returns focus to the trigger even when onClose identity changes while open', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(false);
      // bump меняет состояние родителя → onClose пересоздаётся при каждом клике внутри.
      const [bump, setBump] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Открыть</button>
          <BottomSheet
            open={open}
            onClose={() => {
              setBump((n) => n + 1);
              setOpen(false);
            }}
            title="Тест"
          >
            <button type="button" onClick={() => setBump((n) => n + 1)}>
              Внутри {bump}
            </button>
          </BottomSheet>
        </>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Открыть' });
    await user.click(opener);
    const inside = await screen.findByRole('button', { name: /^Внутри/ });
    await user.click(inside); // re-render with a new onClose callback
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(opener);
  });
});
