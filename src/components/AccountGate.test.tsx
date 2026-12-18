import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { AccountGate } from './AccountGate';
import { openTelegramAccount } from '../integrations/account';

vi.mock('../integrations/account', () => ({ openTelegramAccount: vi.fn() }));

beforeEach(() => vi.mocked(openTelegramAccount).mockReset());

it('keeps the local diary accessible after a network error', async () => {
  const start = vi.fn();
  vi.mocked(openTelegramAccount).mockRejectedValueOnce(new TypeError('offline'));
  render(<AccountGate start={start} />);
  await userEvent.click(screen.getByText('Войти через Telegram'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Сервис входа недоступен');
  expect(start).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('Открыть локально'));
  expect(start).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledWith(false);
});

it('starts Telegram sync only after explicit entry and successful verification', async () => {
  const start = vi.fn();
  vi.mocked(openTelegramAccount).mockResolvedValueOnce(undefined);
  render(<AccountGate start={start} />);
  expect(openTelegramAccount).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('Войти через Telegram'));
  expect(start).toHaveBeenCalledWith(true);
});

it('explains how to reopen a rejected session', async () => {
  vi.mocked(openTelegramAccount).mockRejectedValueOnce(new Error('Invalid Telegram session'));
  render(<AccountGate start={vi.fn()} />);
  await userEvent.click(screen.getByText('Войти через Telegram'));
  expect(await screen.findByRole('alert')).toHaveTextContent('открой его заново из Telegram');
});
