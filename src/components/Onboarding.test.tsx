import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import Onboarding from './Onboarding';

describe('Onboarding', () => {
  it('walks through all slides and reaches onDone', async () => {
    const onDone = vi.fn();
    render(<Onboarding onDone={onDone} />);
    expect(screen.getByText('Дневник употребления')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Далее/ }));
    expect(screen.getByText('Новая запись')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Далее/ }));
    expect(screen.getByText(/В недельной выписке собраны отмеченные часы сна/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Далее/ }));
    expect(screen.getByText('Уровни и ранги')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Далее/ }));
    expect(screen.getByText('Синхронизация в Telegram')).toBeInTheDocument();
    expect(screen.getByText(/Синхронизацию можно выключить/)).toBeInTheDocument();
    expect(screen.getByText(/Сон, самочувствие, вода, еда и NORS пока остаются на устройстве/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Далее/ }));
    expect(screen.getByText('Резервная копия')).toBeInTheDocument();
    expect(screen.getByText(/У меня есть файл/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Начать/ }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('skips straight to onDone', async () => {
    const onDone = vi.fn();
    render(<Onboarding onDone={onDone} />);
    await userEvent.click(screen.getByRole('button', { name: 'Пропустить знакомство' }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('jumps back via step dots', async () => {
    const onDone = vi.fn();
    render(<Onboarding onDone={onDone} />);
    await userEvent.click(screen.getByRole('button', { name: /Далее/ }));
    expect(screen.getByText('Новая запись')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Шаг 1 из 6' }));
    expect(screen.getByText('Дневник употребления')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Назад' })).toBeDisabled();
  });
});
