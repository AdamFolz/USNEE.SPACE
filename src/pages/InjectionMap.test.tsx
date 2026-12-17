import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getEntries, getInjectionSites, putInjectionSite } from '../utils/db';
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
  });

  it('shows sites of the zone with derived state and usage', async () => {
    renderPage();
    expect(await screen.findByText('левое предплечье')).toBeInTheDocument();
    expect(screen.getByText('была недавно')).toBeInTheDocument();
    expect(screen.getByText(/1 записей/)).toBeInTheDocument();
  });

  it('adds a new site to the selected zone', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('левое предплечье');
    await user.click(screen.getByRole('button', { name: /Добавить точку/ }));
    expect(mockedPut).toHaveBeenCalledWith(expect.objectContaining({ zoneId: 'forearms' }));
  });
});
