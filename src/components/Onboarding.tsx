import { useState } from 'react';
import { ChevronRight, SkipForward, CalendarDays, PenLine, Lock, Send, Orbit } from 'lucide-react';
import { ImportFromFile } from './ImportFromFile';

import { RabbitEye } from '../pages/RabbitEye';
import './Onboarding.css';

interface OnboardingProps {
  onDone: () => void;
}

const slides = [
  {
    icon: null,
    title: 'Дневник употребления',
    text: 'Как часто повторяются эпизоды употребления? Увеличиваются ли перерывы между ними? USNEE собирает записи в хронологию. В ней видны интервалы, а рядом — данные о сне и самочувствии.'
  },
  {
    icon: PenLine,
    title: 'Новая запись',
    text: 'Выбери вещество из списка или укажи своё название. Добавь способ употребления, количество и время. Можно отметить, был ты один или в компании. Если вспомнишь позже, добавь запись задним числом.'
  },
  {
    icon: CalendarDays,
    title: 'Неделя в цифрах',
    text: 'В журнале видны записи и паузы за 12 недель. В недельной выписке собраны отмеченные часы сна, количество воды и отметки самочувствия.'
  },
  {
    icon: Orbit,
    title: 'Уровни и ранги',
    text: 'За отметку о сне или настроении начисляется 5 XP, за воду — 2 XP. Ранг зависит от числа записей, дней с записями, регулярности и достижений.'
  },
  {
    icon: Send,
    title: 'Синхронизация в Telegram',
    text: 'При первом входе через Telegram синхронизируются записи основного журнала. Сон, самочувствие, вода, еда и NORS пока остаются на устройстве. Синхронизацию можно выключить в настройках. В локальном режиме записи остаются в браузере.'
  },
  {
    icon: Lock,
    title: 'Резервная копия',
    text: 'При очистке данных сайта история может исчезнуть. Перед сменой телефона сохрани дневник в файл. Его можно зашифровать паролем. PIN для входа в приложение сам по себе данные не шифрует.'
  }
];

export default function Onboarding({ onDone }: OnboardingProps) {
  const [current, setCurrent] = useState(0);
  const [direction, setDirection] = useState<'left' | 'right'>('right');

  const goNext = () => {
    if (current < slides.length - 1) {
      setDirection('right');
      setCurrent(c => c + 1);
    }
  };

  const goPrev = () => {
    if (current > 0) {
      setDirection('left');
      setCurrent(c => c - 1);
    }
  };

  const SlideIcon = slides[current].icon;
  const progress = ((current + 1) / slides.length) * 100;

  return (
    <div className="rabbit-intro flex h-full flex-col">
      {/* Skip button */}
      <div className="flex items-center justify-between gap-4 p-4">
        <div className="flex items-center gap-2 text-caption uppercase tracking-[.12em] text-usnee-text3">USNEE · 18+</div>
        <button
          type="button"
          aria-label="Пропустить знакомство"
          onClick={onDone}
          className="flex min-h-11 items-center gap-1 text-sm text-usnee-text2 transition-colors hover:text-usnee-text active:scale-95"
        >
          <SkipForward className="h-4 w-4" />
          Пропустить
        </button>
      </div>

      <div className="px-6"><div className="h-1.5 overflow-hidden rounded-full bg-usnee-surface2"><div className="h-full rounded-full bg-usnee-accent transition-[width] duration-500" style={{ width: `${progress}%` }} /></div></div>

      {/* Slide content with directional transition */}
      <div className="relative flex flex-1 flex-col px-6">
        <div
          key={current}
          className={`flex flex-1 flex-col items-center justify-center gap-4 py-4 ${
            direction === 'right' ? 'animate-slide-in-right' : 'animate-slide-in-left'
          }`}
        >
          {SlideIcon ? (
            <div className="intro-orbit"><SlideIcon strokeWidth={1.4} size={36} /></div>
          ) : <RabbitEye />}
          <h2 aria-live="polite" className="text-center text-2xl font-bold text-usnee-text">
            {slides[current].title}
          </h2>
          <p className="text-center text-base leading-relaxed text-usnee-text2">
            {slides[current].text}
          </p>
        </div>
      </div>

      {/* Dots */}
      <div className="flex justify-center py-1">
        {slides.map((_, i) => (
          <button
            type="button"
            aria-label={`Шаг ${i + 1} из ${slides.length}${i === current ? ', текущий' : ''}`}
            aria-current={i === current ? 'step' : undefined}
            key={i}
            onClick={() => {
              setDirection(i > current ? 'right' : 'left');
              setCurrent(i);
            }}
            className="grid min-h-11 flex-1 max-w-11 place-items-center"
          >
            <span className={i === current ? 'h-2 w-6 rounded-full bg-usnee-accent' : 'h-2 w-2 rounded-full bg-usnee-border'} />
          </button>
        ))}
      </div>

      {current === slides.length - 1 && (
        <p className="px-6 pb-4 text-center text-[11px] leading-relaxed text-usnee-text3">
          При угрозе жизни позвони в местную экстренную службу. USNEE не вызывает помощь автоматически.
        </p>
      )}

      {current === slides.length - 1 && (
        <div className="px-6 pb-2">
          <ImportFromFile
            label="У меня есть файл — восстановить данные"
            onDone={(summary) => {
              window.alert(summary);
              onDone();
            }}
          />
        </div>
      )}

      {/* Navigation */}
      <div className="flex items-center justify-between gap-3 px-6 py-3">
        <button
          type="button"
          onClick={goPrev}
          disabled={current === 0}
          className="min-h-[48px] rounded-xl px-4 text-sm font-medium text-usnee-text2 transition-all active:scale-95 disabled:opacity-0"
        >
          Назад
        </button>

        {current === slides.length - 1 ? (
          <button
            onClick={onDone}
            className="big-tap flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl intro-next font-semibold transition-all active:scale-95"
          >
            Начать
            <ChevronRight className="h-4 w-4" />
          </button>
        ) : (
          <button
            onClick={goNext}
            className="big-tap flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl intro-next font-semibold transition-all active:scale-95"
          >
            Далее
            <ChevronRight className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
export { Onboarding };
