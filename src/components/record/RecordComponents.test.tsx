import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RecordResult } from './RecordResult';

describe('record components', () => {
  it('result exposes local-only copy and actions', async () => { const home = vi.fn(); const another = vi.fn(); const undo = vi.fn(); render(<RecordResult undoing={false} onHome={home} onAnother={another} onUndo={undo} />); expect(screen.getByText('Сохранено на устройстве')).toBeInTheDocument(); expect(screen.getByText('На устройстве')).toBeInTheDocument(); await userEvent.click(screen.getByRole('button', { name: /Отменить запись/ })); expect(undo).toHaveBeenCalled(); });
  it('confirms the local save without claiming the server is absent or has acknowledged it', () => {
    render(<RecordResult undoing={false} onHome={vi.fn()} onAnother={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Сохранено на устройстве' })).toBeVisible();
    expect(screen.getByText('Статус синхронизации дневника можно посмотреть на главном экране.')).toBeVisible();
    expect(screen.queryByText(/появится позже|будет подключён серверный транспорт|сохранено на сервере/i)).toBeNull();
  });
});
