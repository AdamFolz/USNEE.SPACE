import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteInjectionSite, getEntries, getInjectionSite, getInjectionSites, putInjectionSite } from '../utils/db';
import InjectionMap from './InjectionMap';

vi.mock('../utils/db', () => ({
  getEntries: vi.fn(),
  getInjectionSites: vi.fn(),
  putInjectionSite: vi.fn(),
  getInjectionSite: vi.fn(),
  getInjectionSitesByZone: vi.fn(),
  deleteInjectionSite: vi.fn()
}));

const mockedEntries = vi.mocked(getEntries);
const mockedSites = vi.mocked(getInjectionSites);
const mockedPut = vi.mocked(putInjectionSite);
const mockedGetSite = vi.mocked(getInjectionSite);
const mockedDelete = vi.mocked(deleteInjectionSite);

const entry = { id: 'e1', siteId: 's1', timestamp: Date.now() - 1000, substanceId: 'meph', methodId: 'inject', dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1 };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/sites']}>
      <Routes>
        <Route path="/sites" element={<InjectionMap />} />
        <Route path="/settings" element={<div>Настройки открыты</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('InjectionMap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedEntries.mockResolvedValue([entry]);
    mockedSites.mockResolvedValue([{ id: 's1', zoneId: 'forearms', label: 'левое предплечье', createdAt: 1, updatedAt: 1 }]);
    mockedPut.mockResolvedValue(undefined);
    mockedGetSite.mockResolvedValue({ id: 's1', zoneId: 'forearms', label: 'левое предплечье', createdAt: 1, updatedAt: 1 });
    mockedDelete.mockResolvedValue({ removed: true, entriesStillReferencing: 1 });
  });

  it('opens site history from the site name', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'левое предплечье' }));
    expect(await screen.findByText('1 записей на точке · 1 всего в дневнике')).toBeInTheDocument();
    expect(screen.getByText('1 мл')).toBeInTheDocument();
  });

  it('renames a site inline', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('левое предплечье');
    await user.click(screen.getByRole('button', { name: 'Переименовать левое предплечье' }));
    const input = screen.getByLabelText('Название точки');
    await user.clear(input);
    await user.type(input, 'правое предплечье{Enter}');
    expect(mockedPut).toHaveBeenCalledWith(expect.objectContaining({ id: 's1', label: 'правое предплечье' }));
  });

  it('deletes a site only after confirmation', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();
    await screen.findByText('левое предплечье');
    await user.click(screen.getByRole('button', { name: 'Удалить левое предплечье' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('1 записей'));
    expect(mockedDelete).toHaveBeenCalledWith('s1');
    confirm.mockRestore();
  });

  it('shows sites of the zone with derived state and usage', async () => {
    renderPage();
    expect(await screen.findByText('левое предплечье')).toBeInTheDocument();
    expect(screen.queryByText('была недавно')).not.toBeInTheDocument();
    expect(screen.queryByText('отдыхает')).not.toBeInTheDocument();
    expect(screen.getByText(/· 1 записей/)).toBeInTheDocument();
    // Сводка зоны: сколько записей и какая точка последняя.
    expect(screen.getByText(/1 записей в зоне · последняя: левое предплечье/)).toBeInTheDocument();
  });

  it('lists sites that entries still reference after the site was deleted', async () => {
    mockedEntries.mockResolvedValue([{ ...entry, siteId: 'gone' }]);
    renderPage();
    expect(await screen.findByText('Точки вне справочника')).toBeInTheDocument();
    expect(screen.getByText(/1 записей · последний раз/)).toBeInTheDocument();
  });

  it('adds a new site to the selected zone', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('левое предплечье');
    await user.click(screen.getByRole('button', { name: /Добавить точку/ }));
    expect(mockedPut).toHaveBeenCalledWith(expect.objectContaining({ zoneId: 'forearms' }));
  });
});
