import { useState } from 'react';
import { Layers, MapPin, Moon, Activity, Crown, BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';

const plans = [
  { Icon: Layers, title: 'Каталог тем', text: 'Выбирай оформление дневника под себя. В каталоге можно будет сравнить темы на своих привычных экранах.' },
  { Icon: MapPin, title: 'Карта инъекций', text: 'На схеме мышц и вен выбранной части тела появятся точки прошлых инъекций. Нажми на точку, чтобы увидеть даты, повторные отметки и заметки о восстановлении. Карта не оценивает безопасность укола.' },
  { Icon: Moon, title: 'Еда, сон и вода', text: 'Обновим три раздела дневника, чтобы было проще отмечать питание, сон и воду и сопоставлять их с самочувствием.' },
  { Icon: Activity, title: 'Способы употребления', text: 'Для каждого способа появятся свои поля в дневнике и памятки о характерных рисках.' },
  { Icon: Crown, title: 'Профиль и Премиум', text: 'Расширим личный профиль и соберём в нём настройки дневника и доступные премиум-функции.' },
  { Icon: BookOpen, title: 'База знаний', text: 'Дополним карточки всех веществ в справочнике. Больше внимания уделим рискам сочетаний, признакам передозировки и первой помощи.' },
];

export function DiaryRoadmap() {
  const [index, setIndex] = useState(0);
  const { Icon, title, text } = plans[index];
  const move = (step: number) => setIndex(current => (current + step + plans.length) % plans.length);

  return (
    <details className="rounded-lg bg-usnee-surface2 p-3">
      <summary className="cursor-pointer text-sm font-medium text-usnee-text">Что впереди</summary>
      <div className="mt-4" aria-live="polite" aria-atomic="true">
        <h3 className="flex items-center gap-2 font-semibold text-usnee-text">
          <Icon aria-hidden="true" className="h-5 w-5 shrink-0" />
          {title}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-usnee-text2">{text}</p>
      </div>
      <div className="mt-3 flex items-center justify-between">
        <button type="button" className="big-tap rounded-lg bg-usnee-surface p-3" aria-label="Предыдущий план" onClick={() => move(-1)}>
          <ChevronLeft className="h-5 w-5 text-usnee-text" />
        </button>
        <span className="text-sm tabular-nums text-usnee-text2">В планах · {index + 1} / {plans.length}</span>
        <button type="button" className="big-tap rounded-lg bg-usnee-surface p-3" aria-label="Следующий план" onClick={() => move(1)}>
          <ChevronRight className="h-5 w-5 text-usnee-text" />
        </button>
      </div>
    </details>
  );
}
