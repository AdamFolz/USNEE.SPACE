import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export const AppBackContext = createContext<(() => void) | null>(null);

// Never traverse browser history unless we saw the preceding entry inside this app.
export function useRouteReturn() {
  const { key, pathname, search } = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const trail = useRef<{ keys: string[]; at: number }>({ keys: [], at: -1 });
  const pending = useRef(false);

  useLayoutEffect(() => {
    const history = trail.current;
    if (history.keys[history.at] === key) return;
    pending.current = false;
    if (action === 'PUSH') {
      history.keys.splice(++history.at, Infinity, key);
    } else if (action === 'REPLACE' && history.at !== -1) {
      history.keys[history.at] = key;
    } else {
      const index = history.keys.indexOf(key);
      if (index !== -1) history.at = index;
      else trail.current = { keys: [key], at: 0 };
    }
  }, [action, key]);

  return useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    if (trail.current.at > 0) { navigate(-1); return; }
    const parent: Record<string, string> = {
      '/add/bulk': '/add', '/accounts': '/settings', '/settings': '/profile',
      '/sites': new URLSearchParams(search).has('route') ? '/add' : '/settings'
    };
    navigate(parent[pathname.replace(/\/+$/, '')] ?? '/', { replace: true });
  }, [navigate, pathname, search]);
}

export function useAppBack() {
  const back = useContext(AppBackContext);
  const navigate = useNavigate();
  return useCallback(() => back ? back() : navigate('/', { replace: true }), [back, navigate]);
}
