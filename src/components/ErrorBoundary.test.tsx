import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from './ErrorBoundary';

function Exploder({ message = 'boom' }: { message?: string }): JSX.Element {
  throw new Error(message);
}

function StringExploder(): JSX.Element {
  throw 'обычная строка, не Error';
}

function Fine(): JSX.Element {
  return <p>Полезный контент</p>;
}

let errorSpy: ReturnType<typeof vi.spyOn>;
let reloadSpy: ReturnType<typeof vi.fn>;
let realLocation: Location;

beforeAll(() => {
  // Паттерн из Settings.integration.test.tsx: пишем location целиком и
  // обязательно возвращаем настоящий объект в afterAll — иначе следующие
  // файлы на общем потоке получают location без рабочей навигации.
  realLocation = window.location;
  reloadSpy = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { ...realLocation, reload: reloadSpy }
  });
});

afterAll(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: realLocation
  });
});

beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errorSpy.mockRestore();
  reloadSpy.mockClear();
});

describe('ErrorBoundary', () => {
  it('без падения пропускает детей', () => {
    render(<ErrorBoundary><Fine /></ErrorBoundary>);
    expect(screen.getByText('Полезный контент')).toBeInTheDocument();
    expect(screen.queryByText('Что-то сломалось на экране')).not.toBeInTheDocument();
  });

  it('падение дочернего компонента — человекочитаемый текст, а не пустой экран', () => {
    const { container } = render(<ErrorBoundary><Exploder /></ErrorBoundary>);
    expect(screen.getByRole('heading', { name: 'Что-то сломалось на экране' })).toBeInTheDocument();
    expect(container.textContent).not.toBe('');
  });

  it('локальные данные не объявляются потерянными', () => {
    const { container } = render(<ErrorBoundary><Exploder /></ErrorBoundary>);
    const text = container.textContent ?? '';
    expect(text).toContain('Сами записи целы');
    expect(text).toContain('на этом устройстве');
    expect(text).not.toMatch(/потер|утрач|удалены/i);
  });

  it('componentDidCatch оставляет след в консоли, а не глотает молча', () => {
    render(<ErrorBoundary><Exploder /></ErrorBoundary>);
    const trace = errorSpy.mock.calls.find(([label]: unknown[]) => label === 'USNEE render error');
    expect(trace).toBeDefined();
    expect(trace?.[1]).toBeInstanceOf(Error);
    expect((trace?.[1] as Error).message).toBe('boom');
    expect(typeof trace?.[2]).toBe('string');
    expect(String(trace?.[2])).toContain('Exploder'); // componentStack
    // и след виден пользователю в отладочной строке
    expect(screen.getByText(/Технически: boom/)).toBeInTheDocument();
  });

  it('не-Error падение строится в текст через String()', () => {
    render(<ErrorBoundary><StringExploder /></ErrorBoundary>);
    expect(screen.getByRole('heading', { name: 'Что-то сломалось на экране' })).toBeInTheDocument();
    expect(screen.getByText(/Технически: обычная строка, не Error/)).toBeInTheDocument();
  });

  it('кнопка повтора перезагружает страницу', () => {
    render(<ErrorBoundary><Exploder /></ErrorBoundary>);
    fireEvent.click(screen.getByRole('button', { name: /Перезагрузить/ }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('соседи за границей падения продолжают работать — экран не белый', () => {
    render(
      <>
        <ErrorBoundary><Exploder /></ErrorBoundary>
        <p>Навигация на месте</p>
      </>
    );
    expect(screen.getByText('Навигация на месте')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Что-то сломалось на экране' })).toBeInTheDocument();
  });
});
