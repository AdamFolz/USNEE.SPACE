import { useLayoutEffect, useState } from 'react';
import './ThemeCatalog.css';

const themes = { rabbit: 'Rabbit', aurora: 'Аврора', classic: 'Классика', 'press-amber': 'Оттиск · янтарь', 'press-silver': 'Оттиск · серебро' };
type Theme = keyof typeof themes;
const key = 'usnee:theme';

function parseTheme(name: string | null | undefined): Theme {
  return name && Object.prototype.hasOwnProperty.call(themes, name) ? name as Theme : 'rabbit';
}

function currentTheme(): Theme {
  return parseTheme(document.documentElement.dataset.theme);
}

function showTheme(name: Theme) {
  document.documentElement.dataset.theme = name;
  const color = { rabbit: '#060a12', aurora: '#051312', classic: '#12100d', 'press-amber': '#0c0c0b', 'press-silver': '#0c0c0b' }[name];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  const app = window.Telegram?.WebApp;
  try { app?.setHeaderColor?.(color); } catch {}
  try { app?.setBackgroundColor?.(color); } catch {}
}

export function initTheme() {
  let name;
  try { name = localStorage.getItem(key); } catch { name = null; }
  showTheme(parseTheme(name));
}

function Cover({ name }: { name: Theme }) {
  return (
    <svg viewBox="0 0 100 84" aria-hidden="true" fill="none" stroke="currentColor">
      {Array.from({ length: 16 }, (_, i) => {
        const d = i * 1.65;
        if (name === 'rabbit') return (
          <ellipse key={i} cx="50" cy="42" rx={8+d} ry={8+d/2}
            strokeDasharray=".6 2" transform={`rotate(${i*12} 50 42)`} />
        );
        if (name.startsWith('press')) return (
          <path key={i} opacity={1-i/24} d={`M16 ${14+d} H${76-i} M${21+d} 14 V70`} />
        );
        if (name === 'aurora') return (
          <path key={i} opacity={1-i/21} d={`M-5 ${36+d} C24 ${-38+d*3} 60 ${110-d} 105 ${14+d}`} />
        );
        return <path key={i} opacity={1-i/21} d={`M14 ${25+d} Q31 ${20+d} 50 ${32+d} Q69 ${20+d} 86 ${25+d}`} />;
      })}
    </svg>
  );
}

export function ThemeCatalog() {
  const [saved, setSaved] = useState(currentTheme);
  const [selected, select] = useState(saved);
  const [temporary, setTemporary] = useState(false);
  useLayoutEffect(() => {
    showTheme(selected);
    return () => { showTheme(saved); };
  }, [saved, selected]);

  function apply() {
    try {
      localStorage.setItem(key, selected);
      setTemporary(false);
    } catch { setTemporary(true); }
    setSaved(selected);
  }

  return (
    <section className="theme-catalog" aria-label="Каталог тем">
      <h2 className="font-semibold">Каталог тем</h2>
      <div className="theme-covers">
        {(Object.keys(themes) as Theme[]).map(name => (
          <button type="button" className={`cover-${name}`} key={name}
            aria-pressed={selected === name} onClick={() => select(name)}>
            <Cover name={name} />
            <span>{themes[name]}</span>
          </button>
        ))}
      </div>
      <p role="status">{selected !== saved ? 'Предпросмотр' : temporary
        ? 'Не удалось сохранить тему. Она действует до перезагрузки.'
        : 'Текущая тема'} · {themes[selected]}</p>
      {selected !== saved && (
        <div className="theme-actions">
          <button type="button" onClick={() => select(saved)}>Отмена</button>
          <button type="button" onClick={apply}>Применить</button>
        </div>
      )}
    </section>
  );
}
