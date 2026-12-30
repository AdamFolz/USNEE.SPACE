import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ListPlus, Save } from 'lucide-react';
import { useAppBack } from '../../hooks/useAppBack';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { QuickRecordDraft } from '../../domain/record';
import { findRecentDuplicate, lastRecordContextFromEntry, parseRecordAmount, validateRecordDraft } from '../../domain/record';
import { createInjectionSite, getSiteBoard, INJECTION_ROUTES, SITE_OPTIONS, SITE_ZONES_BY_ROUTE, type SiteBoard } from '../../domain/injectionSites';
import type { SiteZoneId } from '../../types';
import { useQuickRecordDefaults } from '../../hooks/useQuickRecordDefaults';
import { clearFormDraft, loadFormDraft, saveFormDraft } from '../../pwa/draftStore';
import { prepareRecordCommand, persistPreparedRecord, PreparedRecordCommand, reversePreparedRecord } from '../../services/recordPersistence';
import { useAppStore } from '../../stores/appStore';
import { applyHomeBatchRemaining } from '../../hooks/useHomeData';
import { getEntries } from '../../utils/db';
import { describeWriteError } from '../../utils/storagePersist';
import { trackEvent } from '../../integrations/analytics';
import { buildLastRecordContext } from '../../domain/record';
import { computeRecordXpDelta } from '../../services/xpService';
import type { RecordXpFeedback } from '../../domain/gamificationFeedback';
import { METHODS } from '../../constants/methods';
import { SUBSTANCES } from '../../constants/substances';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { disableClosingConfirmation, enableClosingConfirmation, registerTelegramBackHandler } from '../../integrations/telegram';
import { BottomSheet, Button, Dialog, InlineNotice, Surface, TopBar } from '../ui';
import { AmountDisplay } from './AmountDisplay';
import { SiteHistoryMap } from './SiteHistoryMap';
import { MethodGuidance } from './MethodGuidance';
import { MethodPicker } from './MethodPicker';
import { SubstancePicker } from './SubstancePicker';
import { ChoiceChip } from './ChoiceChip';
import { RecordResult } from './RecordResult';

function toLocalDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(timestamp - offset).toISOString().slice(0, 16);
}

function isDraftDirty(current: QuickRecordDraft, baseline: QuickRecordDraft, draftTouched: boolean, explicitRouteInput: boolean): boolean {
  // Auto-filled defaults are not unsaved user input. Preserve the guard for an explicitly passed draft.
  if (!draftTouched) return explicitRouteInput && Boolean(current.amountInput.trim() || (current.notes ?? '').trim());
  return (
    current.amountInput !== baseline.amountInput ||
    current.substanceId !== baseline.substanceId ||
    current.methodId !== baseline.methodId ||
    current.methodDetails?.route !== baseline.methodDetails?.route ||
    current.siteId !== baseline.siteId ||
    current.alone !== baseline.alone ||
    (current.notes ?? '') !== (baseline.notes ?? '') ||
    current.batchId !== baseline.batchId ||
    current.amountUnit !== baseline.amountUnit ||
    Math.abs(current.occurredAt - baseline.occurredAt) > 60_000
  );
}

export function QuickRecordScreen() {
  const navigate = useNavigate();
  const routeState = useLocation().state;
  const explicitRouteInput = !!routeState && typeof routeState === 'object' && Object.keys(routeState).length > 0;
  const returnToPrevious = useAppBack();
  const defaults = useQuickRecordDefaults();
  const online = useOnlineStatus();
  const refreshEntries = useAppStore((state) => state.refreshEntries);
  const setLastRecordContext = useAppStore((state) => state.setLastRecordContext);
  const [draft, setDraft] = useState<QuickRecordDraft | null>(null);
  const [picker, setPicker] = useState<'substance' | null>(null);
  const [substanceQuery, setSubstanceQuery] = useState('');
  const [customName, setCustomName] = useState('');
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [savedCommand, setSavedCommand] = useState<PreparedRecordCommand | null>(null);
  const [siteBoard, setSiteBoard] = useState<SiteBoard | null>(null);
  const [siteZoneTab, setSiteZoneTab] = useState<SiteZoneId>('forearms');
  const siteRequest = useRef(0);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [siteLabel, setSiteLabel] = useState('');
  const [undoing, setUndoing] = useState(false);
  const [xpFeedback, setXpFeedback] = useState<RecordXpFeedback | null>(null);
  const commandRef = useRef<PreparedRecordCommand | null>(null);
  const baselineRef = useRef<QuickRecordDraft | null>(null);

  useEffect(() => {
    const stored = loadFormDraft<QuickRecordDraft>('quick-record');
    if (stored) setDraft(stored);
  }, []);

  useEffect(() => {
    if (draft && !savedCommand) saveFormDraft('quick-record', draft);
    if (savedCommand) clearFormDraft('quick-record');
  }, [draft, savedCommand]);

  const current = draft ?? defaults.draft;
  const batch = current.batchId ? defaults.batch : null;
  const injectionRoute = INJECTION_ROUTES.find(({ value }) => value === current.methodDetails?.route);
  const siteZones = siteBoard?.zones.filter(({ zone }) => injectionRoute && SITE_ZONES_BY_ROUTE[injectionRoute.id].includes(zone.id)) ?? [];
  const activeSiteZone = siteZones.find(({ zone }) => zone.id === siteZoneTab) ?? siteZones[0];
  const activeSites = activeSiteZone?.sites.filter(({ site }) => !site.route || site.route === injectionRoute?.id) ?? [];

  useEffect(() => {
    let active = true;
    void getSiteBoard().then((board) => { if (active) setSiteBoard(board); }).catch(() => { if (active) setMapError(true); });
    return () => { active = false; };
  }, []);
  const errors = useMemo(() => validateRecordDraft(current, batch), [current, batch]);
  const amount = parseRecordAmount(current.amountInput, current.amountUnit, batch?.concentration);

  if (defaults.status === 'ready' && !baselineRef.current) {
    baselineRef.current = defaults.draft;
  }

  const dirty = useMemo(() => {
    if (savedCommand || defaults.status !== 'ready') return false;
    const baseline = baselineRef.current ?? defaults.draft;
    return isDraftDirty(current, baseline, draft !== null, explicitRouteInput);
  }, [current, defaults.draft, defaults.status, draft, savedCommand, explicitRouteInput]);

  const goHome = () => navigate('/');

  const handleSubstanceSelect = (id: string) => {
    setSubstanceQuery('');
    if (id === 'custom') {
      update({ substanceId: 'custom', substanceName: customName.trim() || undefined });
      return;
    }
    const substance = SUBSTANCES.find((s) => s.id === id);
    setCustomName('');
    update({
      substanceId: id,
      substanceName: substance?.name,
      batchId: defaults.batch?.substanceId === id ? defaults.batch.id : undefined
    });
    setPicker(null);
  };

  const handleMethodSelect = (id: string) => {
    if (id === current.methodId) return;
    setMapOpen(false);
    setSiteLabel('');
    const method = METHODS.find((m) => m.id === id);
    update({
      methodId: id,
      methodName: method?.name,
      methodDetails: undefined,
      siteId: undefined,
      amountInput: '',
      amountUnit: id === 'inject' ? 'мл' : 'мг'
    });
  };

  const requestLeave = useCallback(() => {
    if (saving) return;
    if (picker) {
      setPicker(null);
      return;
    }
    if (duplicateOpen) {
      setDuplicateOpen(false);
      return;
    }
    if (leaveOpen) {
      setLeaveOpen(false);
      return;
    }
    if (mapOpen) { setMapOpen(false); return; }
    if (dirty) {
      setLeaveOpen(true);
      return;
    }
    returnToPrevious();
  }, [dirty, duplicateOpen, leaveOpen, mapOpen, picker, returnToPrevious, saving]);

  useEffect(() => {
    if (defaults.status !== 'ready' || savedCommand) return undefined;
    return registerTelegramBackHandler(requestLeave, 'screen');
  }, [defaults.status, savedCommand, requestLeave]);

  useEffect(() => {
    if (savedCommand) return undefined;
    enableClosingConfirmation();
    return () => disableClosingConfirmation();
  }, [savedCommand]);

  if (defaults.status === 'loading') {
    return (
      <div
        role="status"
        aria-label="Загрузка быстрой записи"
        className="h-72 animate-pulse rounded-hero bg-usnee-surface motion-reduce:animate-none"
      />
    );
  }
  if (defaults.status === 'error') {
    return (
      <InlineNotice tone="danger" title="Не удалось открыть быструю запись">
        Локальные данные недоступны. Вернись и попробуй снова.
      </InlineNotice>
    );
  }

  const update = (partial: Partial<QuickRecordDraft>) => {
    siteRequest.current++;
    commandRef.current = null;
    const next = { ...current, ...partial };
    saveFormDraft('quick-record', next);
    setDraft(next);
    setSaveError('');
    setDuplicateOpen(false);
  };

  const selectSite = (id: string, label: string) => {
    const selected = current.siteId !== id;
    update({ siteId: selected ? id : undefined, methodDetails: { ...current.methodDetails, site: selected ? label : undefined } });
  };

  const createCurrentSite = async (label: string) => {
    if (!activeSiteZone || !injectionRoute || !label) return;
    const existing = activeSites.find(({ displayLabel }) => displayLabel === label);
    if (existing) { selectSite(existing.site.id, label); return; }
    try {
      const request = ++siteRequest.current;
      const site = await createInjectionSite({ zoneId: activeSiteZone.zone.id, route: injectionRoute.id, label });
      if (request === siteRequest.current) {
        setSiteLabel('');
        selectSite(site.id, label);
      }
      setSiteBoard(await getSiteBoard());
    } catch {
      setSaveError('Не удалось добавить место');
    }
  };

  const save = async (duplicateAcknowledged = false) => {
    if (saving || savedCommand) return;
    const duplicate = findRecentDuplicate(defaults.entries, current);
    if (duplicate && !duplicateAcknowledged) {
      setDuplicateOpen(true);
      return;
    }
    setDuplicateOpen(false);
    setSaving(true);
    setSaveError('');
    try {
      const prepared = commandRef.current ?? prepareRecordCommand(current, batch);
      commandRef.current = prepared;
      const { feedback } = await computeRecordXpDelta(() => persistPreparedRecord(prepared));
      setXpFeedback(feedback);
      await refreshEntries();
      if (prepared.batchId && prepared.nextBatchRemaining !== undefined) {
        applyHomeBatchRemaining(prepared.batchId, prepared.nextBatchRemaining);
      }
      setLastRecordContext(buildLastRecordContext({
        substanceId: prepared.entry.substanceId,
        substanceName: prepared.entry.substanceName,
        methodId: prepared.entry.methodId,
        methodName: prepared.entry.methodName,
        amountUnit: prepared.entry.doseUnit,
        batchId: prepared.batchId,
        methodDetails: prepared.entry.methodDetails,
        injectionSite: prepared.entry.injectionSite
      }));
      setSavedCommand(prepared);
      clearFormDraft('quick-record');
      setLeaveOpen(false);
    } catch (error) {
      setSaveError(describeWriteError(error));
    } finally {
      setSaving(false);
    }
  };

  const undo = async () => {
    if (!savedCommand || undoing) return;
    setUndoing(true);
    try {
      await reversePreparedRecord(savedCommand);
      trackEvent('record_undone');
      setXpFeedback(null);
      await refreshEntries();
      const remaining = await getEntries();
      setLastRecordContext(lastRecordContextFromEntry(remaining[remaining.length - 1] ?? null));
      if (savedCommand.batchId && savedCommand.expectedBatchRemaining !== undefined) {
        applyHomeBatchRemaining(savedCommand.batchId, savedCommand.expectedBatchRemaining);
      }
      navigate('/');
    } catch (error) {
      setSaveError(describeWriteError(error));
    } finally {
      setUndoing(false);
    }
  };

  if (savedCommand) {
    return (
      <RecordResult
        undoing={undoing}
        feedback={xpFeedback}
        onHome={() => navigate('/')}
        onAnother={() => {
          commandRef.current = null;
          const next = { ...current, methodDetails: undefined, siteId: undefined, amountInput: '', occurredAt: Date.now() };
          setSavedCommand(null);
          setXpFeedback(null);
          setDraft(next);
          baselineRef.current = next;
        }}
        onUndo={undo}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pb-4">
        <TopBar
          title="Новая запись"
          className="[&_h1]:whitespace-normal [&_h1]:leading-tight"
          eyebrow={online ? undefined : 'Без сети'}
          compact
          action={<Link
            to="/add/bulk"
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-usnee-borderStrong bg-usnee-surface2 px-3 text-body-sm font-semibold text-usnee-text transition-colors focus-visible:ring-2 focus-visible:ring-usnee-focus"
          >
            <ListPlus className="h-4 w-4" aria-hidden="true" />
            Пачкой
          </Link>}
        />
        {!online && (
          <InlineNotice tone="info" title="Работа без сети">
            Запись сохранится на устройстве.
          </InlineNotice>
        )}

        <Surface variant="glass" className="space-y-3 p-4">
          <button
            type="button"
            onClick={() => setPicker('substance')}
            className="flex min-h-12 w-full items-center justify-between rounded-lg bg-usnee-surface2 px-4 text-left focus-visible:ring-2 focus-visible:ring-usnee-focus"
          >
            <span>
              <span className="block text-caption text-usnee-text3">Вещество</span>
              <strong>{current.substanceName || 'Выбери вещество'}</strong>
            </span>
            <ChevronDown className="h-5 w-5" />
          </button>
          {defaults.batch && defaults.batch.substanceId === current.substanceId && (
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-caption text-usnee-text3">Партия</p>
                <p className="text-body-sm font-bold">
                  {defaults.batch.name} · ≈{Math.round((defaults.batch.remaining / defaults.batch.concentration) * 10) / 10} мл
                </p>
              </div>
              <ChoiceChip
                selected={Boolean(current.batchId)}
                onClick={() => update({ batchId: current.batchId ? undefined : defaults.batch!.id })}
              >
                {current.batchId ? 'Используется' : 'Без партии'}
              </ChoiceChip>
            </div>
          )}
        </Surface>

        <div className="space-y-2">
          <p className="px-1 text-caption uppercase text-usnee-text3">Способ</p>
          <MethodPicker methods={METHODS} selectedId={current.methodId} onSelect={handleMethodSelect} />
        </div>

        {current.methodId === 'inject' && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Способ инъекции">
            {INJECTION_ROUTES.map(({ id, label, value }) => (
              <ChoiceChip key={id} selected={injectionRoute?.id === id} onClick={() => {
                if (injectionRoute?.id === id) return;
                setSiteZoneTab(SITE_ZONES_BY_ROUTE[id][0]);
                setSiteLabel('');
                update({ siteId: undefined, methodDetails: { ...current.methodDetails, route: value, site: undefined } });
              }}>{label}</ChoiceChip>
            ))}
          </div>
        )}

        {current.methodId === 'inject' && (
          <>
            <Button variant="secondary" aria-expanded={mapOpen} onClick={() => setMapOpen(!mapOpen)}>
              Карта мест{current.siteId && typeof current.methodDetails?.site === 'string' ? ' · ' + current.methodDetails.site : ''}
            </Button>
            {mapOpen && !injectionRoute && <p role="status" className="text-body-sm text-usnee-text2">Для отметки выбери В/В или В/М выше. <Link className="underline" to="/sites?route=all">История мест</Link></p>}
            {mapOpen && injectionRoute && !activeSiteZone && <p role="status">{mapError ? 'Карта недоступна. Можно сохранить запись без места.' : 'Загрузка карты…'}</p>}
            <MethodGuidance methodId="inject" />
          </>
        )}

        {current.methodId === 'inject' && mapOpen && activeSiteZone && (
          <Surface className="space-y-3 p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-body-sm font-bold">Место записи</h2>
                <Link to={'/sites?route=' + injectionRoute?.id} className="py-2 text-body-sm text-usnee-accent2 underline">История мест</Link>
              </div>
              <p className="text-caption text-usnee-text3">Отметь, где уже была инъекция. Числа рядом с зонами показывают количество записей.</p>
            </div>
            <SiteHistoryMap
              zones={siteZones.map(group => ({ ...group, sites: group.sites.filter(({ site }) => !site.route || site.route === injectionRoute?.id) }))}
              selected={activeSiteZone.zone.id}
              onSelect={id => { siteRequest.current++; setSiteZoneTab(id); setSiteLabel(''); }}
            />
            <div role="tabpanel" className="flex flex-wrap gap-2">
              {activeSites.map(({ site, displayLabel, usage }) => (
                <button
                  key={site.id}
                  type="button"
                  aria-pressed={current.siteId === site.id}
                  onClick={() => selectSite(site.id, displayLabel)}
                  className={`min-h-11 rounded-lg border px-3 text-body-sm focus-visible:ring-2 focus-visible:ring-usnee-focus ${current.siteId === site.id ? 'border-usnee-accent bg-usnee-accent/15 text-usnee-accent2' : 'border-usnee-border bg-usnee-surface2 text-usnee-text'}`}
                >
                  {displayLabel}<span className="ml-2 text-caption text-usnee-text3">{usage.uses}</span>
                </button>
              ))}
              {SITE_OPTIONS[activeSiteZone.zone.id]?.filter(label => !activeSites.some(({ displayLabel }) => displayLabel === label)).map(label => (
                <ChoiceChip key={label} selected={false} onClick={() => void createCurrentSite(label)}>{label}</ChoiceChip>
              ))}
              <input
                value={siteLabel}
                onChange={(event) => setSiteLabel(event.target.value)}
                aria-label="Название точки"
                placeholder="Например, левая сторона"
                className="min-h-11 min-w-0 w-full rounded-lg border border-usnee-border bg-usnee-bg px-3 text-body-sm"
              />
              <button
                type="button"
                onClick={() => void createCurrentSite(siteLabel.trim())}
                disabled={siteLabel.trim().length === 0}
                className="min-h-11 rounded-lg border border-dashed border-usnee-border px-3 text-body-sm text-usnee-text2 focus-visible:ring-2 focus-visible:ring-usnee-focus"
              >
                Добавить точку
              </button>
            </div>
            {Boolean(siteBoard?.orphanUsages.length) && (
              <p className="text-caption text-usnee-text3">Есть записи с точками, которых больше нет в справочнике.</p>
            )}
          </Surface>
        )}

        <AmountDisplay
          value={current.amountInput}
          unit={current.amountUnit}
          batch={batch}
          error={saveError || (current.amountInput && !amount.valid ? amount.error : undefined)}
          disabled={saving}
          onChange={(amountInput) => update({ amountInput })}
          onUnitChange={(amountUnit) => update({ amountUnit, amountInput: '' })}
        />
        {errors.length > 0 && current.amountInput && (
          <p role="alert" className="text-body-sm text-usnee-danger">
            {errors[0]}
          </p>
        )}
        <Button size="lg" className="w-full" disabled={errors.length > 0} loading={saving} onClick={() => void save()}>
          <Save className="h-5 w-5" />
          Записать
        </Button>

        <div>
          <p className="mb-2 text-label uppercase text-usnee-text3">Компания</p>
          <div className="flex gap-2">
            <ChoiceChip selected={current.alone} onClick={() => update({ alone: true })}>
              Один
            </ChoiceChip>
            <ChoiceChip selected={!current.alone} onClick={() => update({ alone: false })}>
              Не один
            </ChoiceChip>
          </div>
        </div>
        <Surface className="space-y-3 p-4">
          <label className="block text-body-sm font-bold" htmlFor="record-time">
            Время
          </label>
          <input
            id="record-time"
            type="datetime-local"
            value={toLocalDateTime(current.occurredAt)}
            onChange={(event) => update({ occurredAt: new Date(event.target.value).getTime() })}
            className="block min-h-12 w-full min-w-0 max-w-full rounded-lg border border-usnee-border bg-usnee-bg px-3 text-base"
          />
          <label className="block text-body-sm font-bold" htmlFor="record-note">
            Заметка
          </label>
          <textarea
            id="record-note"
            value={current.notes ?? ''}
            onChange={(event) => update({ notes: event.target.value })}
            rows={2}
            className="w-full resize-none rounded-lg border border-usnee-border bg-usnee-bg p-3"
            placeholder="Необязательно"
          />
        </Surface>
        {current.methodId !== 'inject' && <MethodGuidance methodId={current.methodId} />}
        <Button variant="ghost" onClick={goHome}>
          На главную
        </Button>
      </div>

      <BottomSheet open={picker === 'substance'} onClose={() => setPicker(null)} title="Выбери вещество">
        <SubstancePicker
          substances={SUBSTANCES}
          selectedId={current.substanceId}
          onSelect={handleSubstanceSelect}
          query={substanceQuery}
          onQueryChange={setSubstanceQuery}
          customName={customName}
          onCustomNameChange={(value) => {
            setCustomName(value);
            update({ substanceName: value.trim() || undefined });
          }}
        />
      </BottomSheet>
      <Dialog
        open={duplicateOpen}
        onClose={() => setDuplicateOpen(false)}
        title="Похоже на повторную запись"
        description="Такая же комбинация вещества и способа уже была в течение последнего часа."
        footer={
          <div className="flex flex-col gap-2">
            <Button variant="danger" onClick={() => void save(true)}>
              Всё равно сохранить
            </Button>
            <Button variant="secondary" onClick={() => setDuplicateOpen(false)}>
              Вернуться и проверить
            </Button>
          </div>
        }
      >
        <p className="text-body-sm text-usnee-text2">Проверь количество и время перед сохранением.</p>
      </Dialog>
      <Dialog
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title="Выйти без сохранения?"
        description="Запись не будет добавлена в журнал."
        footer={
          <div className="flex flex-col gap-2">
            <Button variant="secondary" onClick={returnToPrevious}>
              Выйти
            </Button>
            <Button variant="secondary" onClick={() => setLeaveOpen(false)}>
              Остаться
            </Button>
            <Button variant="ghost" onClick={() => {
              clearFormDraft('quick-record');
              setDraft(null);
              returnToPrevious();
            }}>
              Удалить черновик и выйти
            </Button>
          </div>
        }
      >
        <p className="text-body-sm text-usnee-text2">Можно вернуться и сохранить запись.</p>
      </Dialog>
    </div>
  );
}
