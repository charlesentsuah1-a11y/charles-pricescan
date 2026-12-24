import {type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  Building2,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Square,
  Tag,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import {mergeDepartmentOptions, normalizeDepartmentLabel} from '../constants/departments.ts';
import {normalizeItemCodeNumber} from '../utils/itemCode.ts';
import {
  computePriceDifference,
  consolidateStockReceiptRecords,
  dedupeByKeyLatest,
  describePromoChange,
  formatConsistentDate,
  formatPromoPeriod,
  getExpiryRemark,
  resolvePromoPrices,
} from '../utils/reportStandards.ts';
import {
  DEFAULT_STORE_BRANCHES,
  resolveKnownOrCustomBranch,
} from '../constants/storeBranches.ts';
import {
  ALL_DEMAADI_DEPARTMENT_AREAS,
  DEMAADI_CSV_DEPARTMENT_AREAS,
  DEMAADI_CSV_DEPARTMENTS,
  getDemaadiItemAreaInfo,
  getDepartmentForArea,
  loadDemaadiItemAreaIndex,
} from '../constants/csvDepartments.ts';
import {
  EXPIRY_SORT_OPTION_LABELS,
  type ExpiryRegisterSortBy,
  type PriceComparisonScope,
  downloadExpiryRegisterFile,
  fetchExpiryRegisterQuery,
  fetchStockReceipts,
  getCatalogSellingPriceMap,
  getKnownCatalogDepartments,
  getPriceComparisonDates,
  getPriceComparisonRunSummary,
  getTodayDateString,
  listPriceComparisonRecords,
  listPriceHistoryRecords,
  listPromoHistoryRecords,
  runDailyPriceComparison,
  triggerServerDailySync,
  uploadExpiryRegisterCsv,
} from '../db/catalogDb.ts';
import type {
  AuthUser,
  ExpiryRegisterQueryResponse,
  PriceComparisonCategory,
  PriceComparisonRecord,
  PriceComparisonRunSummary,
  PriceHistoryRecord,
  PromoHistoryRecord,
  PromoLifecycleStatus,
  StockReceiptRecord,
  StoreDepartmentActivity,
} from '../types/catalog.ts';
import {
  PROMO_ENDED_GRACE_DAYS,
  PROMO_ENDED_REPORT_WINDOW_DAYS,
  computePromoDateAlerts,
  diffMonitorDays,
  formatPromoStatusDisplay,
  getReductionResumeInfo,
  isReducedToClearItem,
  normalizeMonitorDate,
} from '../utils/pricePromoMonitor.ts';
import {exportTabularReport, type ReportColumn, type ReportExportFormat} from '../utils/reportExporters.ts';
import {
  type ReportSaveMode,
  type SaveReportResult,
  clearSavedReportFolder,
  getReportSaveCapabilities,
  loadReportSaveMode,
  loadSavedReportFolderName,
  pickReportFolder,
  saveReportSaveMode,
} from '../utils/reportSaveLocation.ts';
import {MultiSelectFilter} from './MultiSelectFilter.tsx';

interface StockReportsPanelProps {
  user: AuthUser;
  isOnline: boolean;
  initialExpiryPreset?: ExpiryPreset;
  initialPresetNonce?: number;
  initialTab?: ReportTab;
  initialPromoAlertFilter?: 'starting' | 'ending' | 'reduced_to_clear' | 'ended_7days' | null;
}

export type ReportTab =
  | 'receipts'
  | 'expiry'
  | 'register'
  | 'price'
  | 'promo'
  | 'price_promo';
export type ReportCategory = 'receipts' | 'expiry' | 'price' | 'promo';
export type ExpirySource = 'register' | 'store';
export type ExpiryPreset = 'all' | 'expired' | '1day' | '7days' | '14days' | '30days' | 'thisMonth';
type PriceCompareSortBy =
  | 'diffDesc'
  | 'increaseDesc'
  | 'dropDesc'
  | 'codeAsc'
  | 'nameAsc'
  | 'deptAsc'
  | 'checkedDesc';

function resolveCategoryFromTab(tab: ReportTab): ReportCategory {
  if (tab === 'receipts') return 'receipts';
  if (tab === 'price' || tab === 'price_promo') return 'price';
  if (tab === 'promo') return 'promo';
  return 'expiry';
}

const FILTER_FIELD_CLASS =
  'min-w-[140px] flex-1 basis-[155px] sm:basis-[165px] lg:max-w-[215px]';
const FILTER_SEARCH_CLASS =
  'min-w-[180px] flex-[1.3] basis-[210px] lg:max-w-[280px]';

const PRICE_REPORT_META: Record<
  PriceComparisonCategory,
  {title: string; shortLabel: string; description: string; filenamePrefix: string}
> = {
  price_change: {
    title: 'Daily Price Change Report',
    shortLabel: 'Daily Price Change',
    description: 'DB selling price vs Demaadi Live Catalog price',
    filenamePrefix: 'daily-price-change-report',
  },
  promo_change: {
    title: 'Daily Promo Price Change Report',
    shortLabel: 'Daily Promo Price Change',
    description: 'DB promo price vs Demaadi Live Catalog promo price',
    filenamePrefix: 'daily-promo-price-change-report',
  },
  new_promo: {
    title: 'New Promo Report',
    shortLabel: 'New Promo Report',
    description: 'Items newly added to promotion in Demaadi Live Catalog',
    filenamePrefix: 'new-promo-report',
  },
  ended_promo: {
    title: 'Ended Promo Reports',
    shortLabel: 'Ended Promo Reports',
    description: 'Items whose previous DB promo has ended online',
    filenamePrefix: 'ended-promo-report',
  },
};

const PRICE_COMPARE_SORT_LABELS: Record<PriceCompareSortBy, string> = {
  diffDesc: 'Largest Price / Promo Diff',
  increaseDesc: 'Biggest Price Increase',
  dropDesc: 'Biggest Price Drop',
  codeAsc: 'Item Code (A–Z)',
  nameAsc: 'Item Description (A–Z)',
  deptAsc: 'Department (A–Z)',
  checkedDesc: 'Latest Checked',
};

function safeNum(val: number | string | null | undefined): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : 0;
}

function safeMoneyOrDash(val: number | string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '-';
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatGhs(val: number | string | null | undefined): string {
  const n = safeNum(val);
  return n > 0 ? n.toFixed(2) : '—';
}

function formatDiff(val: number | string | null | undefined): string {
  const n = safeNum(val);
  if (Math.abs(n) < 0.005) return '0.00';
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}`;
}

function diffDaysFromToday(dateStr: string, todayStr: string): number | null {
  const target = new Date(`${dateStr}T00:00:00`).getTime();
  const base = new Date(`${todayStr}T00:00:00`).getTime();
  if (Number.isNaN(target) || Number.isNaN(base)) return null;
  return Math.round((target - base) / (1000 * 60 * 60 * 24));
}

function getMonthBounds(todayStr: string): {start: string; end: string} {
  const [yStr, mStr] = todayStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = new Date(year, month, 0).getDate();
  return {
    start: `${yStr}-${mStr}-01`,
    end: `${yStr}-${mStr}-${String(lastDay).padStart(2, '0')}`,
  };
}

function addDaysToDate(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return getTodayDateString(d);
}

export type StoreReceiptSortBy =
  | 'expiryAsc'
  | 'expiryDesc'
  | 'receivedDesc'
  | 'qtyDesc'
  | 'qtyAsc'
  | 'cartonsDesc'
  | 'nameAsc'
  | 'nameDesc'
  | 'storeAsc'
  | 'deptAsc';

const STORE_RECEIPT_SORT_LABELS: Record<StoreReceiptSortBy, string> = {
  expiryAsc: 'Expiry Date (Earliest First)',
  expiryDesc: 'Expiry Date (Latest First)',
  receivedDesc: 'Received Date (Newest First)',
  qtyDesc: 'Highest Qty',
  qtyAsc: 'Lowest Qty',
  cartonsDesc: 'Highest Cartons',
  nameAsc: 'Item Description (A–Z)',
  nameDesc: 'Item Description (Z–A)',
  storeAsc: 'Store (A–Z)',
  deptAsc: 'Department (A–Z)',
};

export function StockReportsPanel({
  user,
  isOnline,
  initialExpiryPreset = 'all',
  initialPresetNonce = 0,
  initialTab = 'register',
  initialPromoAlertFilter = null,
}: StockReportsPanelProps) {
  const isAdmin = user.role === 'admin';
  const assignedStore = (user.storeBranch || '').trim() || 'Main Store';
  const hasStoreAccess = isAdmin || Boolean(assignedStore);

  const today = useMemo(() => getTodayDateString(), []);
  const [activeTab, setActiveTab] = useState<ReportTab>(initialTab);
  const [expandedSection, setExpandedSection] = useState<ReportCategory | null>(null);
  const [expirySource, setExpirySource] = useState<ExpirySource>(() =>
    initialTab === 'expiry' ? 'store' : 'register',
  );
  const [receipts, setReceipts] = useState<StockReceiptRecord[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [selectedZones, setSelectedZones] = useState<string[]>([]);
  const [selectedDepartments, setSelectedDepartments] = useState<string[]>([]);
  const [selectedDepartmentAreas, setSelectedDepartmentAreas] = useState<string[]>([]);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [selectedSubGroups, setSelectedSubGroups] = useState<string[]>([]);
  const [areaIndexVersion, setAreaIndexVersion] = useState(0);
  const [storeSortBy, setStoreSortBy] = useState<StoreReceiptSortBy>('expiryAsc');
  const [isLoading, setIsLoading] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);

  // Expiry report filters (shared for store receipts expiry and Expiry Register)
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>(initialExpiryPreset);
  const [expiryFrom, setExpiryFrom] = useState('');
  const [expiryTo, setExpiryTo] = useState('');
  const [expiryExactDate, setExpiryExactDate] = useState('');
  const [expiryWithinDays, setExpiryWithinDays] = useState(() =>
    initialExpiryPreset === '1day'
      ? '1'
      : initialExpiryPreset === '7days'
        ? '7'
        : initialExpiryPreset === '14days'
          ? '14'
          : initialExpiryPreset === '30days'
            ? '30'
            : '',
  );
  const [expirySearch, setExpirySearch] = useState('');

  // Stock receipt report filters
  const [receivedFrom, setReceivedFrom] = useState('');
  const [receivedTo, setReceivedTo] = useState('');
  const [receiptSearch, setReceiptSearch] = useState('');

  // Item Expiry Register state (83,824+ uploaded CSV database records)
  const [regStores, setRegStores] = useState<string[]>([]);
  const [regZones, setRegZones] = useState<string[]>([]);
  const [regDepts, setRegDepts] = useState<string[]>([]);
  const [regGroups, setRegGroups] = useState<string[]>([]);
  const [regSubGroups, setRegSubGroups] = useState<string[]>([]);
  const [regSortBy, setRegSortBy] = useState<ExpiryRegisterSortBy>('expiryAsc');
  const [regPage, setRegPage] = useState(1);
  const [regDebouncedSearch, setRegDebouncedSearch] = useState('');
  const [regData, setRegData] = useState<ExpiryRegisterQueryResponse | null>(null);
  const [regLoading, setRegLoading] = useState(false);
  const [regUploading, setRegUploading] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<ReportExportFormat | null>(null);
  const [regNotice, setRegNotice] = useState<{ok: boolean; text: string} | null>(null);
  const [saveMode, setSaveMode] = useState<ReportSaveMode>(() => loadReportSaveMode());
  const [savedFolderName, setSavedFolderName] = useState<string>(() => loadSavedReportFolderName());
  const [exportSaveNotice, setExportSaveNotice] = useState<{ok: boolean; text: string} | null>(null);
  const saveLocationCaps = useMemo(() => getReportSaveCapabilities(), []);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Daily DB vs Demaadi Live Catalog Price & Promo comparison + History monitoring state
  const [priceViewMode, setPriceViewMode] = useState<'history' | 'compare'>('history');
  const [promoViewMode, setPromoViewMode] = useState<'history' | 'compare'>('history');
  const [priceHistoryRecords, setPriceHistoryRecords] = useState<PriceHistoryRecord[]>([]);
  const [promoHistoryRecords, setPromoHistoryRecords] = useState<PromoHistoryRecord[]>([]);
  const [historyDateFilter, setHistoryDateFilter] = useState<string>('');
  const [priceFromDate, setPriceFromDate] = useState<string>('');
  const [priceToDate, setPriceToDate] = useState<string>('');
  const [promoFromDate, setPromoFromDate] = useState<string>('');
  const [promoToDate, setPromoToDate] = useState<string>('');
  const [endedFromDate, setEndedFromDate] = useState<string>('');
  const [endedToDate, setEndedToDate] = useState<string>('');
  const [endedTodayOnly, setEndedTodayOnly] = useState<boolean>(false);
  const [promoAlertDateFilter, setPromoAlertDateFilter] = useState<
    'none' | 'starting_today' | 'ending_today' | 'ended_past_7_days' | 'reduced_to_clear'
  >('none');
  const [groupByMainDept, setGroupByMainDept] = useState<boolean>(true);
  const [promoAlertsDismissed, setPromoAlertsDismissed] = useState<boolean>(false);
  const [priceChangeFilter, setPriceChangeFilter] = useState<'all' | 'increase' | 'reduction'>('all');
  const [promoStatusFilter, setPromoStatusFilter] = useState<'all' | PromoLifecycleStatus>('all');
  const [promoReasonFilter, setPromoReasonFilter] = useState<
    | 'all'
    | 'new_promo'
    | 'price_changed'
    | 'regular_price_changed'
    | 'period_changed'
    | 'ended'
  >('all');
  const [promoReportKind, setPromoReportKind] = useState<
    Exclude<PriceComparisonCategory, 'price_change'>
  >('promo_change');
  const [compareDate, setCompareDate] = useState<string>(() => getTodayDateString());
  const [availableCompareDates, setAvailableCompareDates] = useState<string[]>([]);
  const [compareRecords, setCompareRecords] = useState<PriceComparisonRecord[]>([]);
  const [compareSummary, setCompareSummary] = useState<PriceComparisonRunSummary | null>(null);
  const [compareScope, setCompareScope] = useState<PriceComparisonScope>('all');
  const [compareDepts, setCompareDepts] = useState<string[]>([]);
  const [compareAreas, setCompareAreas] = useState<string[]>([]);
  const [compareSearch, setCompareSearch] = useState('');
  const [compareSortBy, setCompareSortBy] = useState<PriceCompareSortBy>('diffDesc');
  const [catalogDepts, setCatalogDepts] = useState<string[]>([]);
  const [catalogPriceMap, setCatalogPriceMap] = useState<Map<string, number>>(() => new Map());
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareRunning, setCompareRunning] = useState(false);
  const compareAbortRef = useRef<AbortController | null>(null);
  const hasPickedCompareDateRef = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setRegDebouncedSearch(expirySearch);
      setRegPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [expirySearch]);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [res, priceMap] = await Promise.all([
        fetchStockReceipts(isOnline, {
          userStoreBranch: assignedStore,
          isAdmin,
        }),
        getCatalogSellingPriceMap(),
      ]);
      setReceipts(res.receipts);
      setBranches(res.branches);
      setCatalogPriceMap(priceMap);
      setDepartments(
        mergeDepartmentOptions(
          res.departments,
          res.receipts.map((r) => r.department || 'GENERAL'),
        ),
      );
      setPendingCount(res.pendingCount);
    } finally {
      setIsLoading(false);
    }
  }, [isOnline, isAdmin, assignedStore]);

  useEffect(() => {
    let active = true;
    loadDemaadiItemAreaIndex().then((loaded) => {
      if (active && loaded) {
        setAreaIndexVersion((v) => v + 1);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const loadComparisonData = useCallback(
    async (explicitDate?: string) => {
      setCompareLoading(true);
      try {
        const targetDate = explicitDate ?? compareDate;
        const [dates, depts, records, summary, priceHist, promoHist] = await Promise.all([
          getPriceComparisonDates(),
          getKnownCatalogDepartments(),
          listPriceComparisonRecords(targetDate, {syncFromServer: true}),
          getPriceComparisonRunSummary(targetDate),
          listPriceHistoryRecords(undefined, {syncFromServer: true}),
          listPromoHistoryRecords(undefined, {syncFromServer: true}),
        ]);
        setPriceHistoryRecords(priceHist);
        setPromoHistoryRecords(promoHist);

        const updatedDates = await getPriceComparisonDates();
        const historyDates = [
          ...priceHist.map((r) => r.dateRecorded),
          ...promoHist.map((r) => r.dateRecorded),
        ].filter(Boolean);
        const mergedDates = Array.from(
          new Set([today, ...dates, ...updatedDates, ...historyDates]),
        ).sort((a, b) => b.localeCompare(a));
        setAvailableCompareDates(mergedDates);
        setCatalogDepts(depts);

        if (
          !hasPickedCompareDateRef.current &&
          !explicitDate &&
          records.length === 0 &&
          updatedDates.length > 0 &&
          updatedDates[0] !== targetDate
        ) {
          const latestDate = updatedDates[0]!;
          setCompareDate(latestDate);
          const [latestRecs, latestSummary] = await Promise.all([
            listPriceComparisonRecords(latestDate),
            getPriceComparisonRunSummary(latestDate),
          ]);
          setCompareRecords(latestRecs);
          setCompareSummary(latestSummary);
          return;
        }

        setCompareRecords(records);
        setCompareSummary(summary);
      } finally {
        setCompareLoading(false);
      }
    },
    [compareDate, isOnline, today],
  );

  const loadRegisterData = useCallback(async () => {
    setRegLoading(true);
    try {
      const withinNum =
        expiryWithinDays.trim() !== '' && Number.isFinite(Number(expiryWithinDays))
          ? Math.max(0, Math.floor(Number(expiryWithinDays)))
          : null;
      const res = await fetchExpiryRegisterQuery(
        {
          stores: regStores.length > 0 ? regStores : undefined,
          zones: regZones.length > 0 ? regZones : undefined,
          departments: regDepts.length > 0 ? regDepts : undefined,
          groups: regGroups.length > 0 ? regGroups : undefined,
          subGroups: regSubGroups.length > 0 ? regSubGroups : undefined,
          preset: expiryPreset,
          expiryFrom: expiryFrom || undefined,
          expiryTo: expiryTo || undefined,
          expiryExactDate: expiryExactDate || undefined,
          withinDays: withinNum,
          q: regDebouncedSearch || undefined,
          sortBy: regSortBy,
          page: regPage,
          pageSize: 50,
        },
        isOnline,
      );
      setRegData(res);
    } finally {
      setRegLoading(false);
    }
  }, [
    isOnline,
    regStores,
    regZones,
    regDepts,
    regGroups,
    regSubGroups,
    expiryPreset,
    expiryFrom,
    expiryTo,
    expiryExactDate,
    expiryWithinDays,
    regDebouncedSearch,
    regSortBy,
    regPage,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    void loadRegisterData();
  }, [loadRegisterData]);

  useEffect(() => {
    void loadComparisonData();
  }, [loadComparisonData]);

  useEffect(() => {
    const onSyncUpdated = () => {
      void loadComparisonData();
    };
    window.addEventListener('demaadi:daily-sync-updated', onSyncUpdated);
    return () => {
      window.removeEventListener('demaadi:daily-sync-updated', onSyncUpdated);
    };
  }, [loadComparisonData]);

  useEffect(() => {
    return () => {
      compareAbortRef.current?.abort();
    };
  }, []);

  const applyExpiryPreset = useCallback(
    (preset: ExpiryPreset) => {
      setExpiryPreset(preset);
      setExpiryExactDate('');
      setRegPage(1);
      if (preset === 'all') {
        setExpiryFrom('');
        setExpiryTo('');
        setExpiryWithinDays('');
      } else if (preset === 'expired') {
        setExpiryFrom('');
        setExpiryTo('');
        setExpiryWithinDays('');
      } else if (preset === '1day') {
        setExpiryFrom('');
        setExpiryTo('');
        setExpiryWithinDays('1');
      } else if (preset === '7days') {
        setExpiryFrom('');
        setExpiryTo('');
        setExpiryWithinDays('7');
      } else if (preset === '14days') {
        setExpiryFrom('');
        setExpiryTo('');
        setExpiryWithinDays('14');
      } else if (preset === '30days') {
        setExpiryFrom('');
        setExpiryTo('');
        setExpiryWithinDays('30');
      } else if (preset === 'thisMonth') {
        const {start, end} = getMonthBounds(today);
        setExpiryFrom(start);
        setExpiryTo(end);
        setExpiryWithinDays('');
      }
    },
    [today],
  );

  useEffect(() => {
    setActiveTab(initialTab);
    if (initialTab === 'register') {
      setExpirySource('register');
    } else if (initialTab === 'expiry') {
      setExpirySource('store');
    }
    if (initialPromoAlertFilter === 'starting') {
      setPromoViewMode('history');
      setHistoryDateFilter('');
      setPromoFromDate('');
      setPromoToDate('');
      setEndedFromDate('');
      setEndedToDate('');
      setEndedTodayOnly(false);
      setPromoStatusFilter('all');
      setPromoReasonFilter('all');
      setPromoAlertDateFilter('starting_today');
    } else if (initialPromoAlertFilter === 'ending') {
      setPromoViewMode('history');
      setHistoryDateFilter('');
      setPromoFromDate('');
      setPromoToDate('');
      setEndedFromDate('');
      setEndedToDate('');
      setEndedTodayOnly(false);
      setPromoStatusFilter('all');
      setPromoReasonFilter('all');
      setPromoAlertDateFilter('ending_today');
    } else if (initialPromoAlertFilter === 'ended_7days') {
      setPromoViewMode('history');
      setHistoryDateFilter('');
      setPromoFromDate('');
      setPromoToDate('');
      setEndedFromDate('');
      setEndedToDate('');
      setEndedTodayOnly(false);
      setPromoStatusFilter('all');
      setPromoReasonFilter('all');
      setPromoAlertDateFilter('ended_past_7_days');
    } else if (initialPromoAlertFilter === 'reduced_to_clear') {
      setPromoViewMode('history');
      setHistoryDateFilter('');
      setPromoFromDate('');
      setPromoToDate('');
      setEndedFromDate('');
      setEndedToDate('');
      setEndedTodayOnly(false);
      setPromoStatusFilter('all');
      setPromoReasonFilter('all');
      setPromoAlertDateFilter('reduced_to_clear');
    } else {
      setPromoAlertDateFilter('none');
    }
    applyExpiryPreset(initialExpiryPreset);
  }, [initialTab, initialExpiryPreset, initialPresetNonce, initialPromoAlertFilter, applyExpiryPreset]);

  const resolveMainDepartment = useCallback(
    (itemCode?: string, rawDept?: string): string => {
      void areaIndexVersion;
      const deptInfo = getDemaadiItemAreaInfo(itemCode || '', rawDept || '');
      if (deptInfo?.department) {
        return normalizeDepartmentLabel(deptInfo.department) || deptInfo.department.toUpperCase();
      }
      const parent = getDepartmentForArea(rawDept || '');
      if (parent) {
        return normalizeDepartmentLabel(parent) || parent.toUpperCase();
      }
      return normalizeDepartmentLabel(rawDept || 'GENERAL') || 'GENERAL';
    },
    [areaIndexVersion],
  );

  const activeCategory = resolveCategoryFromTab(activeTab);
  const priceReportKind: PriceComparisonCategory =
    activeCategory === 'promo' ? promoReportKind : 'price_change';

  const receiptFacetOptions = useMemo(() => {
    const storeMap = new Map<string, string>();
    const addStore = (raw: string) => {
      const resolved = resolveKnownOrCustomBranch(raw);
      if (resolved && !storeMap.has(resolved.toLowerCase())) {
        storeMap.set(resolved.toLowerCase(), resolved);
      }
    };
    for (const def of DEFAULT_STORE_BRANCHES) addStore(def);
    for (const b of branches) addStore(b);

    const zoneSet = new Set<string>();
    const deptSet = new Set<string>(DEMAADI_CSV_DEPARTMENTS);
    const groupSet = new Set<string>();
    const subGroupSet = new Set<string>();
    const extraAreas = new Set<string>();

    // Map catalog department strings (which are often Department Areas like "FOOD CUPBOARD")
    // into their parent top-level Department when recognized.
    for (const d of departments) {
      const parentDept = getDepartmentForArea(d);
      if (parentDept) {
        deptSet.add(parentDept);
        if (d.trim().toLowerCase() !== parentDept.toLowerCase()) {
          extraAreas.add(d.trim());
        }
      } else if (d.trim()) {
        deptSet.add(d.trim());
      }
    }

    for (const r of receipts) {
      const storeVal = resolveKnownOrCustomBranch(r.storeBranch || assignedStore || '') || 'Unassigned';
      const deptInfo = getDemaadiItemAreaInfo(r.itemCode, r.department);
      const deptVal = normalizeDepartmentLabel(deptInfo?.department || r.department || 'GENERAL') || 'GENERAL';
      const areaVal = (deptInfo?.departmentArea || r.department || '').trim();
      if (storeVal !== 'Unassigned') addStore(storeVal);
      zoneSet.add(storeVal);
      deptSet.add(deptVal);
      if (areaVal && areaVal.toLowerCase() !== deptVal.toLowerCase()) {
        extraAreas.add(areaVal);
      }
      groupSet.add(areaVal || deptVal);
      subGroupSet.add(deptVal);
    }

    const departmentAreas = (() => {
      const set = new Set<string>();
      if (selectedDepartments.length > 0) {
        for (const d of selectedDepartments) {
          const matchedKey = DEMAADI_CSV_DEPARTMENTS.find(
            (name) => name.toLowerCase() === d.trim().toLowerCase(),
          );
          const areas = matchedKey ? DEMAADI_CSV_DEPARTMENT_AREAS[matchedKey] || [] : [];
          for (const a of areas) set.add(a);
        }
      } else {
        for (const a of ALL_DEMAADI_DEPARTMENT_AREAS) set.add(a);
        for (const a of extraAreas) set.add(a);
      }
      return Array.from(set).filter(Boolean).sort((a, b) => a.localeCompare(b));
    })();

    const toSorted = (s: Set<string>) => Array.from(s).filter(Boolean).sort((a, b) => a.localeCompare(b));
    return {
      stores: Array.from(storeMap.values()).sort((a, b) => a.localeCompare(b)),
      zones: toSorted(zoneSet),
      departments: toSorted(deptSet),
      groups: toSorted(groupSet),
      subGroups: toSorted(subGroupSet),
      departmentAreas,
    };
  }, [branches, departments, receipts, assignedStore, selectedDepartments, areaIndexVersion]);

  const registerStoreOptions = useMemo(() => {
    const storeMap = new Map<string, string>();
    for (const def of DEFAULT_STORE_BRANCHES) {
      storeMap.set(def.toLowerCase(), def);
    }
    for (const raw of regData?.facets?.stores ?? []) {
      const resolved = resolveKnownOrCustomBranch(raw);
      if (resolved && !storeMap.has(resolved.toLowerCase())) {
        storeMap.set(resolved.toLowerCase(), resolved);
      }
    }
    return Array.from(storeMap.values()).sort((a, b) => a.localeCompare(b));
  }, [regData?.facets?.stores]);

  const scopedReceipts = useMemo(() => {
    const storeFilterSet = new Set(selectedStores.map((s) => s.toLowerCase()));
    const zoneFilterSet = new Set(selectedZones.map((z) => z.toLowerCase()));
    const deptFilterSet = new Set(
      selectedDepartments.map((d) => normalizeDepartmentLabel(d).toLowerCase()),
    );
    const areaFilterSet = new Set(
      selectedDepartmentAreas.map((a) => a.trim().toLowerCase()),
    );
    const groupFilterSet = new Set(
      selectedGroups.map((g) => normalizeDepartmentLabel(g).toLowerCase()),
    );
    const subGroupFilterSet = new Set(
      selectedSubGroups.map((sg) => normalizeDepartmentLabel(sg).toLowerCase()),
    );

    return receipts.filter((r) => {
      const storeVal = (r.storeBranch || assignedStore || 'Unassigned').trim().toLowerCase();
      const deptInfo = getDemaadiItemAreaInfo(r.itemCode, r.department);
      const deptVal = normalizeDepartmentLabel(deptInfo?.department || r.department || 'GENERAL').toLowerCase();
      const areaVal = (deptInfo?.departmentArea || r.department || '').trim().toLowerCase();
      if (isAdmin && storeFilterSet.size > 0 && !storeFilterSet.has(storeVal)) return false;
      if (zoneFilterSet.size > 0 && !zoneFilterSet.has(storeVal)) return false;
      if (deptFilterSet.size > 0 && !deptFilterSet.has(deptVal)) return false;
      if (areaFilterSet.size > 0 && !areaFilterSet.has(areaVal)) return false;
      if (groupFilterSet.size > 0 && !groupFilterSet.has(areaVal) && !groupFilterSet.has(deptVal)) return false;
      if (subGroupFilterSet.size > 0 && !subGroupFilterSet.has(deptVal)) return false;
      return true;
    });
  }, [
    receipts,
    assignedStore,
    isAdmin,
    selectedStores,
    selectedZones,
    selectedDepartments,
    selectedDepartmentAreas,
    selectedGroups,
    selectedSubGroups,
    areaIndexVersion,
  ]);

  const sortReceiptRows = useCallback(
    (rows: StockReceiptRecord[], sortOrder: StoreReceiptSortBy) => {
      const copy = [...rows];
      const getCartons = (r: StockReceiptRecord) =>
        typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity;
      const getStore = (r: StockReceiptRecord) => r.storeBranch || assignedStore || '';

      if (sortOrder === 'expiryAsc') {
        copy.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || b.quantity - a.quantity);
      } else if (sortOrder === 'expiryDesc') {
        copy.sort((a, b) => b.expiryDate.localeCompare(a.expiryDate) || b.quantity - a.quantity);
      } else if (sortOrder === 'receivedDesc') {
        copy.sort(
          (a, b) =>
            b.receivedDate.localeCompare(a.receivedDate) || b.createdAt.localeCompare(a.createdAt),
        );
      } else if (sortOrder === 'qtyDesc') {
        copy.sort((a, b) => b.quantity - a.quantity);
      } else if (sortOrder === 'qtyAsc') {
        copy.sort((a, b) => a.quantity - b.quantity);
      } else if (sortOrder === 'cartonsDesc') {
        copy.sort((a, b) => getCartons(b) - getCartons(a));
      } else if (sortOrder === 'nameAsc') {
        copy.sort((a, b) => a.itemName.localeCompare(b.itemName));
      } else if (sortOrder === 'nameDesc') {
        copy.sort((a, b) => b.itemName.localeCompare(a.itemName));
      } else if (sortOrder === 'storeAsc') {
        copy.sort(
          (a, b) =>
            getStore(a).localeCompare(getStore(b)) || a.expiryDate.localeCompare(b.expiryDate),
        );
      } else if (sortOrder === 'deptAsc') {
        copy.sort(
          (a, b) =>
            (a.department || 'GENERAL').localeCompare(b.department || 'GENERAL') ||
            a.expiryDate.localeCompare(b.expiryDate),
        );
      }
      return copy;
    },
    [assignedStore],
  );

  const expiryFiltered = useMemo(() => {
    const q = expirySearch.trim().toUpperCase();
    const withinNum =
      expiryWithinDays.trim() !== '' && Number.isFinite(Number(expiryWithinDays))
        ? Math.max(0, Math.floor(Number(expiryWithinDays)))
        : null;

    const filtered = scopedReceipts.filter((rec) => {
      const daysLeft = diffDaysFromToday(rec.expiryDate, today);
      if (expiryPreset === 'expired' && (daysLeft === null || daysLeft >= 0)) {
        return false;
      }
      if (withinNum !== null) {
        if (daysLeft === null || daysLeft < 0 || daysLeft > withinNum) {
          return false;
        }
      }
      if (expiryExactDate && rec.expiryDate !== expiryExactDate) {
        return false;
      }
      if (expiryFrom && rec.expiryDate < expiryFrom) {
        return false;
      }
      if (expiryTo && rec.expiryDate > expiryTo) {
        return false;
      }
      if (q) {
        const hit =
          rec.itemCode.toUpperCase().includes(q) ||
          rec.itemName.toUpperCase().includes(q) ||
          (rec.barcode || '').toUpperCase().includes(q) ||
          (rec.department || '').toUpperCase().includes(q) ||
          (rec.storeBranch || '').toUpperCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
    return sortReceiptRows(consolidateStockReceiptRecords(filtered), storeSortBy);
  }, [
    scopedReceipts,
    today,
    expiryPreset,
    expiryWithinDays,
    expiryExactDate,
    expiryFrom,
    expiryTo,
    expirySearch,
    sortReceiptRows,
    storeSortBy,
  ]);

  const expirySummary = useMemo(() => {
    let totalCartons = 0;
    let totalQty = 0;
    let expiredQty = 0;
    let closeQty = 0;
    for (const r of expiryFiltered) {
      const cartons = typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity;
      totalCartons += cartons;
      totalQty += r.quantity;
      const d = diffDaysFromToday(r.expiryDate, today);
      if (d !== null && d < 0) expiredQty += r.quantity;
      else if (d !== null && d <= 30) closeQty += r.quantity;
    }
    return {
      batches: expiryFiltered.length,
      totalCartons: Math.round(totalCartons * 1000) / 1000,
      totalQty: Math.round(totalQty * 1000) / 1000,
      expiredQty: Math.round(expiredQty * 1000) / 1000,
      closeQty: Math.round(closeQty * 1000) / 1000,
    };
  }, [expiryFiltered, today]);

  const expiryAlertTotals = useMemo(() => {
    const consolidated = consolidateStockReceiptRecords(scopedReceipts);
    let expired = 0;
    let due30 = 0;
    for (const r of consolidated) {
      const d = diffDaysFromToday(r.expiryDate, today);
      if (d === null) continue;
      if (d < 0) expired += 1;
      else if (d <= 30) due30 += 1;
    }
    return {expired, due30, total: expired + due30};
  }, [scopedReceipts, today]);

  const receiptFiltered = useMemo(() => {
    const q = receiptSearch.trim().toUpperCase();
    const filtered = scopedReceipts.filter((rec) => {
      if (receivedFrom && rec.receivedDate < receivedFrom) return false;
      if (receivedTo && rec.receivedDate > receivedTo) return false;
      if (q) {
        const hit =
          rec.itemCode.toUpperCase().includes(q) ||
          rec.itemName.toUpperCase().includes(q) ||
          (rec.barcode || '').toUpperCase().includes(q) ||
          (rec.department || '').toUpperCase().includes(q) ||
          (rec.storeBranch || '').toUpperCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
    return sortReceiptRows(consolidateStockReceiptRecords(filtered), storeSortBy);
  }, [scopedReceipts, receivedFrom, receivedTo, receiptSearch, sortReceiptRows, storeSortBy]);

  const activeRows =
    activeCategory === 'expiry' && expirySource === 'store' ? expiryFiltered : receiptFiltered;

  const storeDepartmentActivities = useMemo(() => {
    const map = new Map<string, StoreDepartmentActivity>();
    for (const r of activeRows) {
      const storeLabel = r.storeBranch || assignedStore || 'Unassigned';
      const deptLabel = resolveMainDepartment(r.itemCode, r.department);
      const key = `${storeLabel.toLowerCase()}::${deptLabel.toLowerCase()}`;
      const cartons = typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity;
      const existing = map.get(key) ?? {
        storeBranch: storeLabel,
        department: deptLabel,
        receiptCount: 0,
        totalCartons: 0,
        totalQty: 0,
        lastReceivedDate: r.receivedDate,
        lastUpdatedAt: r.updatedAt || r.createdAt,
      };
      existing.receiptCount += 1;
      existing.totalCartons = Math.round((existing.totalCartons + cartons) * 1000) / 1000;
      existing.totalQty = Math.round(((existing.totalQty || 0) + r.quantity) * 1000) / 1000;
      if (r.receivedDate > existing.lastReceivedDate) existing.lastReceivedDate = r.receivedDate;
      map.set(key, existing);
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        a.storeBranch.localeCompare(b.storeBranch) || a.department.localeCompare(b.department),
    );
  }, [activeRows, assignedStore]);

  const itemDateBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        itemCode: string;
        itemName: string;
        department: string;
        storeBranch?: string;
        barcode?: string;
        totalCartons: number;
        totalQty: number;
        entries: Array<{
          id: string;
          receivedDate: string;
          cartons: number;
          quantity: number;
          expiryDate: string;
          department: string;
          storeBranch?: string;
        }>;
      }
    >();

    for (const rec of receiptFiltered) {
      const key = `${rec.itemCode}::${(rec.department || 'GENERAL').toLowerCase()}`;
      const cartons =
        typeof rec.cartons === 'number' && rec.cartons > 0 ? rec.cartons : rec.quantity;
      const group = map.get(key) ?? {
        itemCode: rec.itemCode,
        itemName: rec.itemName,
        department: rec.department || 'GENERAL',
        storeBranch: rec.storeBranch,
        barcode: rec.barcode,
        totalCartons: 0,
        totalQty: 0,
        entries: [],
      };
      group.totalCartons = Math.round((group.totalCartons + cartons) * 1000) / 1000;
      group.totalQty = Math.round((group.totalQty + rec.quantity) * 1000) / 1000;
      if (!group.barcode && rec.barcode) group.barcode = rec.barcode;
      group.entries.push({
        id: rec.id,
        receivedDate: rec.receivedDate,
        cartons,
        quantity: rec.quantity,
        expiryDate: rec.expiryDate,
        department: rec.department || 'GENERAL',
        storeBranch: rec.storeBranch,
      });
      map.set(key, group);
    }

    return Array.from(map.values()).sort((a, b) => b.totalQty - a.totalQty);
  }, [receiptFiltered]);

  const handleCsvUploadChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRegUploading(true);
    setRegNotice(null);
    try {
      const text = await file.text();
      const uploaded = await uploadExpiryRegisterCsv(file.name, text);
      setRegNotice({
        ok: true,
        text: `${uploaded.message} (Report date: ${uploaded.reportDate}, ${uploaded.zonesCount} zones)`,
      });
      setRegPage(1);
      await loadRegisterData();
    } catch (err) {
      setRegNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to import Expiry CSV.',
      });
    } finally {
      setRegUploading(false);
    }
  };

  const priceCategoryCounts = useMemo(() => {
    let priceChange = 0;
    let promoChange = 0;
    let newPromo = 0;
    let endedPromo = 0;
    for (const r of compareRecords) {
      if (r.hasPriceChange) priceChange += 1;
      if (r.hasPromoChange) promoChange += 1;
      if (r.isNewPromo) newPromo += 1;
      if (r.isEndedPromo) endedPromo += 1;
    }
    return {
      price_change: priceChange,
      promo_change: promoChange,
      new_promo: newPromo,
      ended_promo: endedPromo,
    };
  }, [compareRecords]);

  const compareDepartmentOptions = useMemo(() => {
    const deptSet = new Set<string>(DEMAADI_CSV_DEPARTMENTS);
    const rawList = [
      ...catalogDepts,
      ...compareRecords.map((r) => r.department || ''),
      ...priceHistoryRecords.map((r) => r.department || ''),
      ...promoHistoryRecords.map((r) => r.department || ''),
    ];
    for (const raw of rawList) {
      const clean = (raw || '').trim();
      if (!clean) continue;
      const parent = getDepartmentForArea(clean);
      deptSet.add(parent || clean);
    }
    return Array.from(deptSet).sort((a, b) => a.localeCompare(b));
  }, [catalogDepts, compareRecords, priceHistoryRecords, promoHistoryRecords]);

  const compareAreaOptions = useMemo(() => {
    const areaSet = new Set<string>();
    if (compareDepts.length > 0) {
      for (const d of compareDepts) {
        const matchedKey = DEMAADI_CSV_DEPARTMENTS.find(
          (name) => name.toLowerCase() === d.trim().toLowerCase(),
        );
        const areas = matchedKey ? DEMAADI_CSV_DEPARTMENT_AREAS[matchedKey] || [] : [];
        for (const a of areas) areaSet.add(a);
      }
    } else {
      for (const a of ALL_DEMAADI_DEPARTMENT_AREAS) areaSet.add(a);
    }
    return Array.from(areaSet).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [compareDepts]);

  const filteredPriceHistoryRows = useMemo(() => {
    void areaIndexVersion;
    const q = compareSearch.trim().toUpperCase();
    const deptSet = new Set(compareDepts.map((d) => normalizeDepartmentLabel(d).toLowerCase()));
    const areaSet = new Set(compareAreas.map((a) => a.trim().toLowerCase()));

    const filtered = priceHistoryRecords.filter((rec) => {
      const diff = computePriceDifference(rec.previousPrice, rec.newPrice);
      if (Math.abs(diff) < 0.005) return false;
      const resolvedChangeType = diff > 0 ? 'increase' : 'reduction';
      if (historyDateFilter && rec.dateRecorded !== historyDateFilter) return false;
      if (priceFromDate && rec.dateRecorded < priceFromDate) return false;
      if (priceToDate && rec.dateRecorded > priceToDate) return false;
      if (priceChangeFilter !== 'all' && resolvedChangeType !== priceChangeFilter) return false;
      const deptInfo = getDemaadiItemAreaInfo(rec.itemCode, rec.department);
      const resolvedDept = normalizeDepartmentLabel(
        deptInfo?.department || rec.department || 'GENERAL',
      ).toLowerCase();
      const resolvedArea = (deptInfo?.departmentArea || rec.department || '').trim().toLowerCase();
      if (deptSet.size > 0 && !deptSet.has(resolvedDept)) {
        return false;
      }
      if (areaSet.size > 0 && !areaSet.has(resolvedArea)) {
        return false;
      }
      if (q) {
        const hit =
          rec.itemCode.toUpperCase().includes(q) ||
          rec.itemName.toUpperCase().includes(q) ||
          (rec.barcode || '').toUpperCase().includes(q) ||
          (rec.department || '').toUpperCase().includes(q) ||
          resolvedDept.toUpperCase().includes(q) ||
          resolvedArea.toUpperCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const deduped = dedupeByKeyLatest(
      filtered,
      (rec) => {
        const code = normalizeItemCodeNumber(rec.itemCode);
        const itemKey = code || rec.itemName.trim().replace(/\s+/g, ' ').toUpperCase();
        return `${itemKey}||${formatConsistentDate(rec.dateRecorded) || rec.dateRecorded}`;
      },
      (rec) => rec.detectedAt || rec.dateRecorded,
    );

    const sorted = [...deduped];
    if (compareSortBy === 'diffDesc') {
      sorted.sort((a, b) => Math.abs(b.priceDiff) - Math.abs(a.priceDiff));
    } else if (compareSortBy === 'increaseDesc') {
      sorted.sort((a, b) => b.priceDiff - a.priceDiff);
    } else if (compareSortBy === 'dropDesc') {
      sorted.sort((a, b) => a.priceDiff - b.priceDiff);
    } else if (compareSortBy === 'codeAsc') {
      sorted.sort((a, b) => a.itemCode.localeCompare(b.itemCode));
    } else if (compareSortBy === 'nameAsc') {
      sorted.sort((a, b) => a.itemName.localeCompare(b.itemName));
    } else if (compareSortBy === 'deptAsc') {
      sorted.sort(
        (a, b) =>
          (a.department || 'GENERAL').localeCompare(b.department || 'GENERAL') ||
          a.itemName.localeCompare(b.itemName),
      );
    } else {
      sorted.sort(
        (a, b) =>
          b.dateRecorded.localeCompare(a.dateRecorded) ||
          b.detectedAt.localeCompare(a.detectedAt),
      );
    }
    return sorted;
  }, [
    priceHistoryRecords,
    historyDateFilter,
    priceFromDate,
    priceToDate,
    priceChangeFilter,
    compareDepts,
    compareAreas,
    compareSearch,
    areaIndexVersion,
    compareSortBy,
  ]);

  const priceHistorySummary = useMemo(() => {
    let increases = 0;
    let reductions = 0;
    let netDiff = 0;
    for (const r of priceHistoryRecords) {
      if (historyDateFilter && r.dateRecorded !== historyDateFilter) continue;
      if (priceFromDate && r.dateRecorded < priceFromDate) continue;
      if (priceToDate && r.dateRecorded > priceToDate) continue;
      if (r.changeType === 'increase') increases += 1;
      else if (r.changeType === 'reduction') reductions += 1;
      netDiff += Number.isFinite(r.priceDiff) ? r.priceDiff : 0;
    }
    return {
      total: increases + reductions,
      increases,
      reductions,
      netDiff: Math.round(netDiff * 100) / 100,
    };
  }, [priceHistoryRecords, historyDateFilter, priceFromDate, priceToDate]);

  const promoHistoryStatusCounts = useMemo(() => {
    let active = 0;
    let upcoming = 0;
    let ended = 0;
    let endedToday = 0;
    let priceChanged = 0;
    for (const r of promoHistoryRecords) {
      if (historyDateFilter && r.dateRecorded !== historyDateFilter) continue;
      if (promoFromDate && r.dateRecorded < promoFromDate) continue;
      if (promoToDate && r.dateRecorded > promoToDate) continue;
      if (r.changeReason === 'price_changed') priceChanged += 1;
      if (r.promoStatus === 'Active') active += 1;
      else if (r.promoStatus === 'Upcoming') upcoming += 1;
      else {
        ended += 1;
        if ((r.endedDate || r.dateRecorded) === today) endedToday += 1;
      }
    }
    return {active, upcoming, ended, endedToday, priceChanged, total: active + upcoming + ended};
  }, [promoHistoryRecords, historyDateFilter, promoFromDate, promoToDate, today]);

  const promoDateAlerts = useMemo(
    () => computePromoDateAlerts(promoHistoryRecords, today),
    [promoHistoryRecords, today],
  );

  const filteredPromoHistoryRows = useMemo(() => {
    void areaIndexVersion;
    const q = compareSearch.trim().toUpperCase();
    const deptSet = new Set(compareDepts.map((d) => normalizeDepartmentLabel(d).toLowerCase()));
    const areaSet = new Set(compareAreas.map((a) => a.trim().toLowerCase()));

    const filtered = promoHistoryRecords.filter((rec) => {
      if (promoAlertDateFilter === 'starting_today') {
        if (normalizeMonitorDate(rec.promoStartDate) !== today) return false;
        if (rec.promoStatus === 'Ended') return false;
      } else if (promoAlertDateFilter === 'ending_today') {
        const endsToday = normalizeMonitorDate(rec.promoEndDate) === today;
        const endedRef = normalizeMonitorDate(rec.endedDate || rec.promoEndDate);
        const daysSinceEnded = endedRef ? diffMonitorDays(endedRef, today) : -1;
        const endedWithinGrace =
          rec.promoStatus === 'Ended' &&
          daysSinceEnded >= 0 &&
          daysSinceEnded <= PROMO_ENDED_GRACE_DAYS;
        if (!endsToday && !endedWithinGrace) return false;
      } else if (promoAlertDateFilter === 'ended_past_7_days') {
        if (rec.promoStatus !== 'Ended') return false;
        const endedRef = normalizeMonitorDate(rec.endedDate || rec.promoEndDate || rec.dateRecorded);
        if (!endedRef) return false;
        const daysSinceEnded = diffMonitorDays(endedRef, today);
        if (daysSinceEnded < 0 || daysSinceEnded > PROMO_ENDED_REPORT_WINDOW_DAYS) return false;
      } else if (promoAlertDateFilter === 'reduced_to_clear') {
        if (
          !isReducedToClearItem({
            itemName: rec.itemName,
            department: rec.department,
            normalPrice: rec.normalPrice,
            promoPrice: rec.promoPrice,
            promoStatus: rec.promoStatus,
          })
        ) {
          return false;
        }
      } else {
        if (historyDateFilter && rec.dateRecorded !== historyDateFilter) return false;

        if (endedTodayOnly) {
          if (rec.promoStatus !== 'Ended') return false;
          const endedOn = rec.endedDate || rec.dateRecorded;
          if (endedOn !== today) return false;
        } else if (endedFromDate || endedToDate) {
          if (rec.promoStatus !== 'Ended') return false;
          const endedOn = rec.endedDate || rec.dateRecorded;
          if (endedFromDate && endedOn < endedFromDate) return false;
          if (endedToDate && endedOn > endedToDate) return false;
        } else {
          if (promoFromDate && rec.dateRecorded < promoFromDate) return false;
          if (promoToDate && rec.dateRecorded > promoToDate) return false;
          if (promoStatusFilter !== 'all' && rec.promoStatus !== promoStatusFilter) return false;
        }
      }

      if (promoReasonFilter !== 'all' && rec.changeReason !== promoReasonFilter) return false;
      const deptInfo = getDemaadiItemAreaInfo(rec.itemCode, rec.department);
      const resolvedDept = resolveMainDepartment(rec.itemCode, rec.department).toLowerCase();
      const resolvedArea = (deptInfo?.departmentArea || rec.department || '').trim().toLowerCase();
      if (deptSet.size > 0 && !deptSet.has(resolvedDept)) {
        return false;
      }
      if (areaSet.size > 0 && !areaSet.has(resolvedArea)) {
        return false;
      }
      if (q) {
        const hit =
          rec.itemCode.toUpperCase().includes(q) ||
          rec.itemName.toUpperCase().includes(q) ||
          (rec.barcode || '').toUpperCase().includes(q) ||
          (rec.department || '').toUpperCase().includes(q) ||
          resolvedDept.toUpperCase().includes(q) ||
          resolvedArea.toUpperCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const deduped = dedupeByKeyLatest(
      filtered,
      (rec) => {
        const code = normalizeItemCodeNumber(rec.itemCode);
        const itemKey = code || rec.itemName.trim().replace(/\s+/g, ' ').toUpperCase();
        return `${itemKey}||${formatConsistentDate(rec.dateRecorded) || rec.dateRecorded}||${rec.changeReason}`;
      },
      (rec) => rec.detectedAt || rec.dateRecorded,
    );

    const sorted = [...deduped];
    const compareInner = (a: PromoHistoryRecord, b: PromoHistoryRecord) => {
      if (compareSortBy === 'diffDesc') {
        return b.normalPrice - b.promoPrice - (a.normalPrice - a.promoPrice);
      }
      if (compareSortBy === 'increaseDesc') {
        return b.promoPrice - a.promoPrice;
      }
      if (compareSortBy === 'dropDesc') {
        return a.promoPrice - b.promoPrice;
      }
      if (compareSortBy === 'codeAsc') {
        return a.itemCode.localeCompare(b.itemCode);
      }
      if (compareSortBy === 'nameAsc') {
        return a.itemName.localeCompare(b.itemName);
      }
      if (compareSortBy === 'deptAsc') {
        return (
          resolveMainDepartment(a.itemCode, a.department).localeCompare(
            resolveMainDepartment(b.itemCode, b.department),
          ) || a.itemName.localeCompare(b.itemName)
        );
      }
      return (
        b.dateRecorded.localeCompare(a.dateRecorded) ||
        b.detectedAt.localeCompare(a.detectedAt)
      );
    };
    sorted.sort((a, b) => {
      if (groupByMainDept) {
        const deptCmp = resolveMainDepartment(a.itemCode, a.department).localeCompare(
          resolveMainDepartment(b.itemCode, b.department),
        );
        if (deptCmp !== 0) return deptCmp;
      }
      return compareInner(a, b);
    });
    return sorted;
  }, [
    promoHistoryRecords,
    historyDateFilter,
    promoFromDate,
    promoToDate,
    endedFromDate,
    endedToDate,
    endedTodayOnly,
    promoAlertDateFilter,
    promoStatusFilter,
    promoReasonFilter,
    compareDepts,
    compareAreas,
    compareSearch,
    compareSortBy,
    areaIndexVersion,
    today,
    groupByMainDept,
    resolveMainDepartment,
  ]);

  const activePriceReportRows = useMemo(() => {
    void areaIndexVersion;
    const q = compareSearch.trim().toUpperCase();
    const deptSet = new Set(compareDepts.map((d) => normalizeDepartmentLabel(d).toLowerCase()));
    const areaSet = new Set(compareAreas.map((a) => a.trim().toLowerCase()));

    const filtered = compareRecords.filter((rec) => {
      if (priceReportKind === 'price_change' && !rec.hasPriceChange) return false;
      if (priceReportKind === 'promo_change' && !rec.hasPromoChange) return false;
      if (priceReportKind === 'new_promo' && !rec.isNewPromo) return false;
      if (priceReportKind === 'ended_promo' && !rec.isEndedPromo) return false;
      const deptInfo = getDemaadiItemAreaInfo(rec.itemCode, rec.department);
      const resolvedDept = normalizeDepartmentLabel(
        deptInfo?.department || rec.department || 'GENERAL',
      ).toLowerCase();
      const resolvedArea = (deptInfo?.departmentArea || rec.department || '').trim().toLowerCase();
      if (deptSet.size > 0 && !deptSet.has(resolvedDept)) {
        return false;
      }
      if (areaSet.size > 0 && !areaSet.has(resolvedArea)) {
        return false;
      }
      if (q) {
        const hit =
          rec.itemCode.toUpperCase().includes(q) ||
          rec.itemName.toUpperCase().includes(q) ||
          (rec.barcode || '').toUpperCase().includes(q) ||
          (rec.department || '').toUpperCase().includes(q) ||
          resolvedDept.toUpperCase().includes(q) ||
          resolvedArea.toUpperCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const primaryDiff = (rec: PriceComparisonRecord) => {
      if (priceReportKind === 'price_change') return rec.priceDiff;
      if (priceReportKind === 'promo_change') return rec.promoDiff;
      if (priceReportKind === 'new_promo') return rec.livePromoPrice;
      return -rec.dbPromoPrice;
    };

    const deduped = dedupeByKeyLatest(
      filtered,
      (rec) => {
        const code = normalizeItemCodeNumber(rec.itemCode);
        return code || rec.itemName.trim().replace(/\s+/g, ' ').toUpperCase();
      },
      (rec) => rec.checkedAt || rec.reportDate,
    );

    const sorted = [...deduped];
    const compareInner = (a: PriceComparisonRecord, b: PriceComparisonRecord) => {
      if (compareSortBy === 'diffDesc') return Math.abs(primaryDiff(b)) - Math.abs(primaryDiff(a));
      if (compareSortBy === 'increaseDesc') return primaryDiff(b) - primaryDiff(a);
      if (compareSortBy === 'dropDesc') return primaryDiff(a) - primaryDiff(b);
      if (compareSortBy === 'codeAsc') return a.itemCode.localeCompare(b.itemCode);
      if (compareSortBy === 'nameAsc') return a.itemName.localeCompare(b.itemName);
      if (compareSortBy === 'deptAsc') {
        return (
          resolveMainDepartment(a.itemCode, a.department).localeCompare(
            resolveMainDepartment(b.itemCode, b.department),
          ) || a.itemName.localeCompare(b.itemName)
        );
      }
      return b.checkedAt.localeCompare(a.checkedAt);
    };
    sorted.sort((a, b) => {
      if (groupByMainDept) {
        const deptCmp = resolveMainDepartment(a.itemCode, a.department).localeCompare(
          resolveMainDepartment(b.itemCode, b.department),
        );
        if (deptCmp !== 0) return deptCmp;
      }
      return compareInner(a, b);
    });
    return sorted;
  }, [
    compareRecords,
    priceReportKind,
    compareDepts,
    compareAreas,
    compareSearch,
    compareSortBy,
    areaIndexVersion,
    groupByMainDept,
    resolveMainDepartment,
  ]);

  const handleRunPriceComparison = async () => {
    if (compareRunning) return;
    if (compareScope === 'department' && compareDepts.length === 0) {
      setRegNotice({
        ok: false,
        text: 'Select one or more Departments first, or switch Scope to Priority or All Items.',
      });
      return;
    }
    setRegNotice(null);
    const controller = new AbortController();
    compareAbortRef.current = controller;
    setCompareRunning(true);
    hasPickedCompareDateRef.current = true;
    setCompareDate(today);
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('demaadi:daily-sync-started'));
      }
      const serverSyncPromise = triggerServerDailySync({force: true}).catch(() => null);
      const result = await runDailyPriceComparison({
        scope: compareScope,
        departments: compareDepts,
        batchSize: 40,
        signal: controller.signal,
        onProgress: (progressSummary) => {
          setCompareSummary(progressSummary);
          void listPriceComparisonRecords(today).then(setCompareRecords);
        },
      });
      const serverStatus = await serverSyncPromise;
      if (typeof window !== 'undefined' && serverStatus) {
        window.dispatchEvent(
          new CustomEvent('demaadi:daily-sync-updated', {detail: serverStatus}),
        );
      }
      const mergedSummary: PriceComparisonRunSummary = serverStatus
        ? {
            ...result,
            syncRef: result.syncRef || serverStatus.syncRef || undefined,
            updatedProductsCount: Math.max(
              result.updatedProductsCount ?? 0,
              serverStatus.updatedProductsCount ?? 0,
            ),
            promoUpdatedCount: Math.max(
              result.promoUpdatedCount ?? 0,
              serverStatus.promoUpdatedCount ?? 0,
            ),
            attentionCount: Math.max(
              result.attentionCount ?? 0,
              serverStatus.attentionCount ?? 0,
            ),
            failedCount: Math.max(
              result.failedCount ?? 0,
              serverStatus.failedCount ?? 0,
            ),
            attentionItems:
              (result.attentionItems?.length ?? 0) > 0
                ? result.attentionItems
                : serverStatus.attentionItems ?? [],
          }
        : result;
      setCompareSummary(mergedSummary);
      await loadComparisonData(today);

      const failedCount = mergedSummary.failedCount ?? 0;
      const attentionCount = mergedSummary.attentionCount ?? 0;
      const updatedDb = mergedSummary.updatedProductsCount ?? 0;
      const promoUpdated = mergedSummary.promoUpdatedCount ?? 0;
      const noChanges =
        mergedSummary.priceChangeCount === 0 &&
        mergedSummary.promoChangeCount === 0 &&
        mergedSummary.newPromoCount === 0 &&
        promoUpdated === 0 &&
        mergedSummary.endedPromoCount === 0;

      setRegNotice({
        ok: failedCount === 0,
        text: noChanges
          ? `Refreshed ${safeNum(mergedSummary.comparedCount).toLocaleString()} item(s) against latest baseline — NO CHANGE detected (${failedCount} failed, ${attentionCount} attention).`
          : `Sync ${mergedSummary.syncRef || ''} complete — scanned ${safeNum(mergedSummary.comparedCount).toLocaleString()}, ${mergedSummary.priceChangeCount ?? 0} price change(s), ${mergedSummary.promoChangeCount ?? 0} promo change(s), ${mergedSummary.newPromoCount ?? 0} new promo(s), ${promoUpdated} promo(s) updated, ${mergedSummary.endedPromoCount ?? 0} ended, ${updatedDb} DB record(s) updated, ${attentionCount} attention, ${failedCount} failed.`,
      });
    } catch (err) {
      setRegNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to complete daily Demaadi sync & update.',
      });
    } finally {
      compareAbortRef.current = null;
      setCompareRunning(false);
    }
  };

  const handleStopPriceComparison = () => {
    compareAbortRef.current?.abort();
  };

  const applySaveResultNotice = (res: SaveReportResult | null | undefined) => {
    if (!res) {
      setExportSaveNotice({ok: false, text: 'No report records available to export.'});
      return;
    }
    if (res.cancelled) {
      setExportSaveNotice({ok: true, text: res.message || 'Report save cancelled.'});
      return;
    }
    setExportSaveNotice({
      ok: res.saved,
      text: res.message || `Saved report to ${res.locationLabel}.`,
    });
  };

  const handleSaveModeChange = async (next: ReportSaveMode) => {
    setExportSaveNotice(null);
    if (next === 'folder') {
      if (!savedFolderName) {
        const picked = await pickReportFolder();
        if (picked.ok && picked.name) {
          setSavedFolderName(picked.name);
          setSaveMode('folder');
          setExportSaveNotice({
            ok: true,
            text: picked.message || `Reports will now save to "${picked.name}".`,
          });
          return;
        }
        if (picked.cancelled) return;
        setExportSaveNotice({
          ok: false,
          text: picked.message || 'Unable to choose a folder on this device.',
        });
        return;
      }
    }
    setSaveMode(next);
    saveReportSaveMode(next);
  };

  const handlePickReportFolder = async () => {
    setExportSaveNotice(null);
    const picked = await pickReportFolder();
    if (picked.cancelled) return;
    if (picked.ok && picked.name) {
      setSavedFolderName(picked.name);
      setSaveMode('folder');
      setExportSaveNotice({
        ok: true,
        text: picked.message || `Reports will now save to "${picked.name}".`,
      });
    } else {
      setExportSaveNotice({
        ok: false,
        text: picked.message || 'Unable to choose a folder on this device.',
      });
    }
  };

  const handleClearReportFolder = async () => {
    await clearSavedReportFolder();
    setSavedFolderName('');
    const fallbackMode: ReportSaveMode = saveLocationCaps.saveFilePicker ? 'prompt' : 'default';
    setSaveMode(fallbackMode);
    saveReportSaveMode(fallbackMode);
    setExportSaveNotice({ok: true, text: 'Cleared saved report folder.'});
  };

  const resolveExpiryReportIdentity = (dateSuffix: string = today) => {
    const withinNum =
      expiryWithinDays.trim() !== '' && Number.isFinite(Number(expiryWithinDays))
        ? Math.max(0, Math.floor(Number(expiryWithinDays)))
        : null;
    if (expiryPreset === 'expired') {
      return {
        title: 'Expired Report',
        sheetName: 'Expired Report',
        filenameBase: `expired-report-${dateSuffix}`,
      };
    }
    if (expiryPreset === '1day' || withinNum === 1) {
      return {
        title: 'Close to Expiry (1 Day) Report',
        sheetName: 'Close to Expiry 1 Day',
        filenameBase: `close-to-expiry-1-day-report-${dateSuffix}`,
      };
    }
    if (expiryPreset === '7days' || withinNum === 7) {
      return {
        title: 'Close to Expiry (7 Days) Report',
        sheetName: 'Close to Expiry 7 Days',
        filenameBase: `close-to-expiry-7-days-report-${dateSuffix}`,
      };
    }
    if (expiryPreset === '14days' || withinNum === 14) {
      return {
        title: 'Close to Expiry (14 Days) Report',
        sheetName: 'Close to Expiry 14 Days',
        filenameBase: `close-to-expiry-14-days-report-${dateSuffix}`,
      };
    }
    if (expiryPreset === '30days' || withinNum === 30) {
      return {
        title: 'Close to Expiry (30 Days) Report',
        sheetName: 'Close to Expiry 30 Days',
        filenameBase: `close-to-expiry-30-days-report-${dateSuffix}`,
      };
    }
    if (expiryPreset === 'thisMonth') {
      return {
        title: 'Close to Expiry (This Month) Report',
        sheetName: 'Close to Expiry Month',
        filenameBase: `close-to-expiry-this-month-report-${dateSuffix}`,
      };
    }
    if (withinNum !== null) {
      return {
        title: `Close to Expiry (${withinNum} Days) Report`,
        sheetName: `Close to Expiry ${withinNum}d`,
        filenameBase: `close-to-expiry-${withinNum}-days-report-${dateSuffix}`,
      };
    }
    return {
      title: 'Expiry Report',
      sheetName: 'Expiry Report',
      filenameBase: `expiry-report-${dateSuffix}`,
    };
  };

  const resolvePriceReportIdentity = (dateSuffix: string = today) => {
    if (priceChangeFilter === 'increase') {
      return {
        title: 'Price Increase Report',
        sheetName: 'Price Increase Report',
        filenameBase: `price-increase-report-${dateSuffix}`,
      };
    }
    if (priceChangeFilter === 'reduction') {
      return {
        title: 'Price Drop Report',
        sheetName: 'Price Drop Report',
        filenameBase: `price-drop-report-${dateSuffix}`,
      };
    }
    return {
      title: 'Price Change Report',
      sheetName: 'Price Change Report',
      filenameBase: `price-change-report-${dateSuffix}`,
    };
  };

  const resolvePromoReportIdentity = (dateSuffix: string = today) => {
    if (promoViewMode === 'compare') {
      const meta = PRICE_REPORT_META[priceReportKind];
      return {
        title: meta.title,
        sheetName: meta.shortLabel.slice(0, 31),
        filenameBase: `${meta.filenamePrefix}-${compareDate}`,
      };
    }
    if (promoAlertDateFilter === 'starting_today') {
      return {
        title: 'Promo Starting Today Report',
        sheetName: 'Promo Starting Today',
        filenameBase: `promo-starting-today-report-${today}`,
      };
    }
    if (promoAlertDateFilter === 'ending_today') {
      return {
        title: `Promo Ending & Ended (${PROMO_ENDED_GRACE_DAYS}-Day Alert)`,
        sheetName: 'Promo Ending 3d Alert',
        filenameBase: `promo-ending-3d-alert-${today}`,
      };
    }
    if (promoAlertDateFilter === 'ended_past_7_days') {
      return {
        title: `Ended Promos (Past ${PROMO_ENDED_REPORT_WINDOW_DAYS} Days)`,
        sheetName: 'Ended Past 7 Days',
        filenameBase: `ended-promos-past-7-days-${today}`,
      };
    }
    if (promoAlertDateFilter === 'reduced_to_clear') {
      return {
        title: 'Reduced to Clear Report',
        sheetName: 'Reduced to Clear',
        filenameBase: `reduced-to-clear-report-${today}`,
      };
    }
    if (endedTodayOnly) {
      return {
        title: 'Ended Today Promo Report',
        sheetName: 'Ended Today Promo',
        filenameBase: `ended-today-promo-report-${today}`,
      };
    }
    if (promoReasonFilter === 'new_promo') {
      return {
        title: 'New Promo Report',
        sheetName: 'New Promo Report',
        filenameBase: `new-promo-report-${dateSuffix}`,
      };
    }
    if (promoReasonFilter === 'price_changed') {
      return {
        title: 'Promo Price Change Report',
        sheetName: 'Promo Price Change',
        filenameBase: `promo-price-change-report-${dateSuffix}`,
      };
    }
    if (promoReasonFilter === 'regular_price_changed') {
      return {
        title: 'Promo Normal Price Change Report',
        sheetName: 'Promo Normal Price Chg',
        filenameBase: `promo-normal-price-change-report-${dateSuffix}`,
      };
    }
    if (promoReasonFilter === 'period_changed') {
      return {
        title: 'Promo Dates Change Report',
        sheetName: 'Promo Dates Change',
        filenameBase: `promo-dates-change-report-${dateSuffix}`,
      };
    }
    if (
      promoReasonFilter === 'ended' ||
      promoStatusFilter === 'Ended' ||
      endedFromDate ||
      endedToDate
    ) {
      return {
        title: 'Ended Promo Report',
        sheetName: 'Ended Promo Report',
        filenameBase: `ended-promo-report-${dateSuffix}`,
      };
    }
    if (promoStatusFilter === 'Active') {
      return {
        title: 'Active Promo Report',
        sheetName: 'Active Promo Report',
        filenameBase: `active-promo-report-${dateSuffix}`,
      };
    }
    if (promoStatusFilter === 'Upcoming') {
      return {
        title: 'Upcoming Promo Report',
        sheetName: 'Upcoming Promo Report',
        filenameBase: `upcoming-promo-report-${dateSuffix}`,
      };
    }
    return {
      title: 'Promo Report',
      sheetName: 'Promo Report',
      filenameBase: `promo-report-${dateSuffix}`,
    };
  };

  const exportReport = async (format: ReportExportFormat) => {
    setExportingFormat(format);
    setRegNotice(null);
    setExportSaveNotice(null);
    try {
      if (activeCategory === 'price' && priceViewMode === 'history') {
        const rows = filteredPriceHistoryRows;
        const priceRangeLabel =
          priceFromDate || priceToDate
            ? `${priceFromDate || 'Start'} to ${priceToDate || today}`
            : historyDateFilter || 'All Retained (40 days)';
        const filterParts: string[] = [`Price Change Date: ${priceRangeLabel}`];
        if (priceChangeFilter !== 'all') {
          filterParts.push(
            `Change: ${priceChangeFilter === 'increase' ? 'Price Increases' : 'Price Reductions'}`,
          );
        }
        if (compareDepts.length > 0) filterParts.push(`Dept: ${compareDepts.join(', ')}`);
        if (compareSearch.trim()) filterParts.push(`Search: "${compareSearch.trim()}"`);

        const columns: ReportColumn<PriceHistoryRecord>[] = [
          {
            header: 'S/No',
            excelWidth: 8,
            pdfMaxChars: 6,
            pdfRatio: 4,
            type: 'number',
            format: 'integer',
            getValue: (_r, idx) => idx + 1,
          },
          {
            header: 'Item Code',
            excelWidth: 14,
            pdfMaxChars: 10,
            pdfRatio: 8,
            getValue: (r) => normalizeItemCodeNumber(r.itemCode),
          },
          {
            header: 'Description',
            excelWidth: 42,
            pdfMaxChars: 34,
            pdfRatio: 24,
            getValue: (r) => r.itemName,
          },
          {
            header: 'Old Price',
            excelWidth: 14,
            pdfMaxChars: 10,
            pdfRatio: 8,
            type: 'number',
            getValue: (r) => r.previousPrice,
          },
          {
            header: 'New Price',
            excelWidth: 14,
            pdfMaxChars: 10,
            pdfRatio: 8,
            type: 'number',
            getValue: (r) => r.newPrice,
          },
          {
            header: 'Price Difference',
            excelWidth: 16,
            pdfMaxChars: 12,
            pdfRatio: 10,
            type: 'number',
            getValue: (r) => computePriceDifference(r.previousPrice, r.newPrice),
            getPdfTextColor: (r) =>
              computePriceDifference(r.previousPrice, r.newPrice) > 0
                ? '0.784 0.086 0.114'
                : '0.06 0.54 0.29',
          },
          {
            header: 'Change Type',
            excelWidth: 14,
            pdfMaxChars: 11,
            pdfRatio: 8,
            getValue: (r) =>
              computePriceDifference(r.previousPrice, r.newPrice) > 0 ? 'Increase' : 'Reduction',
            getPdfTextColor: (r) =>
              computePriceDifference(r.previousPrice, r.newPrice) > 0
                ? '0.784 0.086 0.114'
                : '0.06 0.54 0.29',
          },
          {
            header: 'Department',
            excelWidth: 20,
            pdfMaxChars: 15,
            pdfRatio: 11,
            getValue: (r) => r.department || 'GENERAL',
          },
          {
            header: 'Date Recorded',
            excelWidth: 14,
            pdfMaxChars: 10,
            pdfRatio: 9,
            getValue: (r) => formatConsistentDate(r.dateRecorded) || r.dateRecorded,
          },
        ];

        const totalDiff =
          Math.round(
            rows.reduce((acc, r) => acc + computePriceDifference(r.previousPrice, r.newPrice), 0) *
              100,
          ) / 100;
        const incCount = rows.filter(
          (r) => computePriceDifference(r.previousPrice, r.newPrice) > 0,
        ).length;
        const decCount = rows.filter(
          (r) => computePriceDifference(r.previousPrice, r.newPrice) < 0,
        ).length;

        const priceIdentity = resolvePriceReportIdentity(historyDateFilter || today);
        const saveRes = await exportTabularReport(format, {
          title: priceIdentity.title,
          reportDate: historyDateFilter || today,
          todayStr: today,
          filtersSummary: filterParts.join(' | '),
          sortLabel: PRICE_COMPARE_SORT_LABELS[compareSortBy],
          summaryLine: `Records: ${rows.length.toLocaleString()} | Increases: ${incCount.toLocaleString()} | Reductions: ${decCount.toLocaleString()} | Net Price Diff: ${formatDiff(totalDiff)}`,
          filenameBase: priceIdentity.filenameBase,
          sheetName: priceIdentity.sheetName,
          columns,
          rows,
          totalsRow: {
            0: 'TOTAL',
            2: `${rows.length.toLocaleString()} change(s)`,
            5: totalDiff,
          },
        });
        applySaveResultNotice(saveRes);
        return;
      }

      if (activeCategory === 'promo' && promoViewMode === 'history') {
        const rows = filteredPromoHistoryRows;
        const filterParts: string[] = [];
        if (promoAlertDateFilter === 'starting_today') {
          filterParts.push(`Promo Starting Today (${today})`);
        } else if (promoAlertDateFilter === 'ending_today') {
          filterParts.push(`Promo Ending / Ended (3-Day Alert · ${today})`);
        } else if (promoAlertDateFilter === 'ended_past_7_days') {
          filterParts.push(`Ended Promos: Past ${PROMO_ENDED_REPORT_WINDOW_DAYS} Days`);
        } else if (promoAlertDateFilter === 'reduced_to_clear') {
          filterParts.push('Reduced to Clear Items (with Normal Price Resume Dates)');
        } else if (endedTodayOnly) {
          filterParts.push(`Ended Promo: Today (${today})`);
        } else if (endedFromDate || endedToDate) {
          filterParts.push(`Ended Promo: ${endedFromDate || 'Start'} to ${endedToDate || today}`);
        } else if (promoFromDate || promoToDate) {
          filterParts.push(`Promo Dates: ${promoFromDate || 'Start'} to ${promoToDate || today}`);
        } else {
          filterParts.push(`Date: ${historyDateFilter || 'All Active & Retained'}`);
        }
        if (groupByMainDept) {
          filterParts.push('Grouped by Main Department');
        }
        if (
          promoAlertDateFilter === 'none' &&
          !endedTodayOnly &&
          !endedFromDate &&
          !endedToDate &&
          promoStatusFilter !== 'all'
        ) {
          filterParts.push(`Status: ${formatPromoStatusDisplay(promoStatusFilter)}`);
        }
        if (promoReasonFilter !== 'all') {
          filterParts.push(`Change: ${promoReasonFilter.replace(/_/g, ' ')}`);
        }
        if (compareDepts.length > 0) filterParts.push(`Dept: ${compareDepts.join(', ')}`);
        if (compareSearch.trim()) filterParts.push(`Search: "${compareSearch.trim()}"`);

        const columns: ReportColumn<PromoHistoryRecord>[] = [
          {
            header: 'S/No',
            excelWidth: 8,
            pdfMaxChars: 6,
            pdfRatio: 4,
            type: 'number',
            format: 'integer',
            getValue: (_r, idx) => idx + 1,
          },
          {
            header: 'Item Code',
            excelWidth: 14,
            pdfMaxChars: 9,
            pdfRatio: 7,
            getValue: (r) => normalizeItemCodeNumber(r.itemCode),
          },
          {
            header: 'Item Description',
            excelWidth: 38,
            pdfMaxChars: 28,
            pdfRatio: 18,
            getValue: (r) => r.itemName,
          },
          {
            header: 'Old Price',
            excelWidth: 13,
            pdfMaxChars: 9,
            pdfRatio: 7,
            type: 'number',
            getValue: (r) => resolvePromoPrices(r).oldPrice,
          },
          {
            header: 'New Price',
            excelWidth: 13,
            pdfMaxChars: 9,
            pdfRatio: 7,
            type: 'number',
            getValue: (r) => resolvePromoPrices(r).newPrice,
          },
          {
            header: 'Old Promo Price',
            excelWidth: 15,
            pdfMaxChars: 10,
            pdfRatio: 7,
            type: 'number',
            getValue: (r) => resolvePromoPrices(r).oldPromoPrice,
          },
          {
            header: 'New Promo Price',
            excelWidth: 15,
            pdfMaxChars: 10,
            pdfRatio: 7,
            type: 'number',
            getValue: (r) => resolvePromoPrices(r).newPromoPrice,
          },
          {
            header: 'Promo Start Date - End Date',
            excelWidth: 26,
            pdfMaxChars: 23,
            pdfRatio: 14,
            getValue: (r) => formatPromoPeriod(r.promoStartDate, r.promoEndDate),
          },
          {
            header: 'Promo Change',
            excelWidth: 24,
            pdfMaxChars: 19,
            pdfRatio: 11,
            getValue: (r) => describePromoChange(r, today),
            getPdfTextColor: (r) =>
              r.promoStatus === 'Ended' || r.changeReason === 'ended'
                ? '0.784 0.086 0.114'
                : r.changeReason === 'new_promo'
                  ? '0.043 0.388 0.722'
                  : '0.06 0.54 0.29',
          },
          {
            header: 'Status',
            excelWidth: 13,
            pdfMaxChars: 10,
            pdfRatio: 7,
            getValue: (r) => formatPromoStatusDisplay(r.promoStatus),
            getPdfTextColor: (r) =>
              r.promoStatus === 'Ended'
                ? '0.784 0.086 0.114'
                : r.promoStatus === 'Upcoming'
                  ? '0.043 0.388 0.722'
                  : '0.06 0.54 0.29',
          },
          {
            header: 'Main Department',
            excelWidth: 20,
            pdfMaxChars: 15,
            pdfRatio: 9,
            getValue: (r) => resolveMainDepartment(r.itemCode, r.department),
          },
          {
            header: 'Reduction / Resume',
            excelWidth: 28,
            pdfMaxChars: 24,
            pdfRatio: 13,
            getValue: (r) => {
              const rtc = isReducedToClearItem({
                itemName: r.itemName,
                department: r.department,
                normalPrice: r.normalPrice,
                promoPrice: r.promoPrice,
                promoStatus: r.promoStatus,
              });
              if (!rtc) return '';
              return getReductionResumeInfo({
                promoEndDate: r.promoEndDate,
                normalPrice: r.normalPrice,
                todayStr: today,
              }).message;
            },
          },
          {
            header: 'Date Recorded',
            excelWidth: 14,
            pdfMaxChars: 10,
            pdfRatio: 7,
            getValue: (r) => formatConsistentDate(r.dateRecorded) || r.dateRecorded,
          },
        ];

        const activeC = rows.filter((r) => r.promoStatus === 'Active').length;
        const upcomingC = rows.filter((r) => r.promoStatus === 'Upcoming').length;
        const endedC = rows.filter((r) => r.promoStatus === 'Ended').length;

        const promoIdentity = resolvePromoReportIdentity(historyDateFilter || today);
        const saveRes = await exportTabularReport(format, {
          title: promoIdentity.title,
          reportDate: historyDateFilter || today,
          todayStr: today,
          filtersSummary: filterParts.join(' | '),
          sortLabel: PRICE_COMPARE_SORT_LABELS[compareSortBy],
          summaryLine: `Promos: ${rows.length.toLocaleString()} | Active: ${activeC} | Upcoming: ${upcomingC} | ${formatPromoStatusDisplay('Ended')}: ${endedC}`,
          filenameBase: promoIdentity.filenameBase,
          sheetName: promoIdentity.sheetName,
          columns,
          rows,
          totalsRow: {
            0: 'TOTAL',
            2: `${rows.length.toLocaleString()} promo record(s)`,
            9: `${activeC} Active / ${endedC} Ended`,
          },
        });
        applySaveResultNotice(saveRes);
        return;
      }

      if (activeCategory === 'price' || activeCategory === 'promo') {
        const meta = PRICE_REPORT_META[priceReportKind];
        const compareIdentity =
          activeCategory === 'price'
            ? resolvePriceReportIdentity(compareDate)
            : {
                title: meta.title,
                sheetName: meta.shortLabel.slice(0, 31),
                filenameBase: `${meta.filenamePrefix}-${compareDate}`,
              };
        const rows = activePriceReportRows;
        const filterParts: string[] = [`Report Date: ${compareDate}`];
        if (compareDepts.length > 0) filterParts.push(`Dept: ${compareDepts.join(', ')}`);
        if (compareSearch.trim()) filterParts.push(`Search: "${compareSearch.trim()}"`);

        const columns: ReportColumn<PriceComparisonRecord>[] = [
          {
            header: 'S/No',
            excelWidth: 8,
            pdfMaxChars: 6,
            pdfRatio: 4,
            type: 'number',
            format: 'integer',
            getValue: (_r, idx) => idx + 1,
          },
          {
            header: 'Item Code',
            excelWidth: 14,
            pdfMaxChars: 10,
            pdfRatio: 8,
            getValue: (r) => normalizeItemCodeNumber(r.itemCode),
          },
          {
            header: 'Item Description',
            excelWidth: 38,
            pdfMaxChars: 28,
            pdfRatio: 20,
            getValue: (r) => r.itemName,
          },
          {
            header: 'Department',
            excelWidth: 18,
            pdfMaxChars: 14,
            pdfRatio: 10,
            getValue: (r) => r.department || 'GENERAL',
          },
          {
            header: 'Old Price',
            excelWidth: 13,
            pdfMaxChars: 9,
            pdfRatio: 7,
            type: 'number',
            getValue: (r) => r.dbSellingPrice,
          },
          {
            header: 'New Price',
            excelWidth: 13,
            pdfMaxChars: 9,
            pdfRatio: 7,
            type: 'number',
            getValue: (r) => r.liveSellingPrice,
          },
          {
            header: 'Price Difference',
            excelWidth: 16,
            pdfMaxChars: 10,
            pdfRatio: 8,
            type: 'number',
            getValue: (r) => computePriceDifference(r.dbSellingPrice, r.liveSellingPrice),
            getPdfTextColor: (r) => {
              const d = computePriceDifference(r.dbSellingPrice, r.liveSellingPrice);
              return d > 0
                ? '0.784 0.086 0.114'
                : d < 0
                  ? '0.06 0.54 0.29'
                  : '0.2 0.25 0.33';
            },
          },
          {
            header: 'Old Promo Price',
            excelWidth: 15,
            pdfMaxChars: 10,
            pdfRatio: 8,
            type: 'number',
            getValue: (r) => r.dbPromoPrice,
          },
          {
            header: 'New Promo Price',
            excelWidth: 15,
            pdfMaxChars: 10,
            pdfRatio: 8,
            type: 'number',
            getValue: (r) => r.livePromoPrice,
          },
          {
            header: 'Promo Diff / Status',
            excelWidth: 20,
            pdfMaxChars: 16,
            pdfRatio: 11,
            getValue: (r) => {
              if (r.isNewPromo) return `NEW (${safeNum(r.livePromoPrice).toFixed(2)})`;
              if (r.isEndedPromo) {
                return `${formatPromoStatusDisplay('Ended')} (was ${safeNum(r.dbPromoPrice).toFixed(2)})`;
              }
              if (r.hasPromoChange) return formatDiff(r.promoDiff);
              return '—';
            },
            getPdfTextColor: (r) =>
              r.isNewPromo
                ? '0.043 0.388 0.722'
                : r.isEndedPromo
                  ? '0.784 0.086 0.114'
                  : r.promoDiff < 0
                    ? '0.06 0.54 0.29'
                    : '0.2 0.25 0.33',
          },
          {
            header: 'Checked At',
            excelWidth: 20,
            pdfMaxChars: 16,
            pdfRatio: 9,
            getValue: (r) => r.checkedAt.slice(0, 19).replace('T', ' '),
          },
        ];

        const totalPriceDiff =
          Math.round(
            rows.reduce(
              (acc, r) => acc + computePriceDifference(r.dbSellingPrice, r.liveSellingPrice),
              0,
            ) * 100,
          ) / 100;
        const totalPromoDiff = Math.round(rows.reduce((acc, r) => acc + r.promoDiff, 0) * 100) / 100;

        const saveRes = await exportTabularReport(format, {
          title: compareIdentity.title,
          reportDate: compareDate,
          todayStr: today,
          filtersSummary: filterParts.join(' | '),
          sortLabel: PRICE_COMPARE_SORT_LABELS[compareSortBy],
          summaryLine: `Report: ${compareIdentity.title} | Items: ${rows.length.toLocaleString()} | Source: Local Database vs Demaadi Live Catalog`,
          filenameBase: compareIdentity.filenameBase,
          sheetName: compareIdentity.sheetName,
          columns,
          rows,
          totalsRow: {
            0: 'TOTAL',
            2: `${rows.length.toLocaleString()} item(s)`,
            6: totalPriceDiff,
            9: priceReportKind === 'promo_change' ? formatDiff(totalPromoDiff) : `${rows.length} items`,
          },
        });
        applySaveResultNotice(saveRes);
        return;
      }

      if (activeCategory === 'expiry' && expirySource === 'register') {
        const withinNum =
          expiryWithinDays.trim() !== '' && Number.isFinite(Number(expiryWithinDays))
            ? Math.max(0, Math.floor(Number(expiryWithinDays)))
            : null;
        const expiryIdentity = resolveExpiryReportIdentity(today);
        const saveRes = await downloadExpiryRegisterFile(
          {
            stores: regStores.length > 0 ? regStores : undefined,
            zones: regZones.length > 0 ? regZones : undefined,
            departments: regDepts.length > 0 ? regDepts : undefined,
            groups: regGroups.length > 0 ? regGroups : undefined,
            subGroups: regSubGroups.length > 0 ? regSubGroups : undefined,
            preset: expiryPreset,
            expiryFrom: expiryFrom || undefined,
            expiryTo: expiryTo || undefined,
            expiryExactDate: expiryExactDate || undefined,
            withinDays: withinNum,
            q: regDebouncedSearch || undefined,
            sortBy: regSortBy,
          },
          format,
          isOnline,
          expiryIdentity,
        );
        applySaveResultNotice(saveRes);
        return;
      }

      const isStoreExpiry = activeCategory === 'expiry';
      const rows = isStoreExpiry ? expiryFiltered : receiptFiltered;
      const storeLabelList = isAdmin ? selectedStores : assignedStore ? [assignedStore] : [];
      const filterParts: string[] = [];
      if (storeLabelList.length > 0) filterParts.push(`Stores: ${storeLabelList.join(', ')}`);
      if (selectedZones.length > 0) filterParts.push(`Zones: ${selectedZones.join(', ')}`);
      if (selectedDepartments.length > 0) {
        filterParts.push(`Dept: ${selectedDepartments.join(', ')}`);
      }
      if (selectedDepartmentAreas.length > 0) {
        filterParts.push(`Area: ${selectedDepartmentAreas.join(', ')}`);
      }
      if (selectedGroups.length > 0) filterParts.push(`Groups: ${selectedGroups.join(', ')}`);
      if (selectedSubGroups.length > 0) {
        filterParts.push(`Sub Groups: ${selectedSubGroups.join(', ')}`);
      }
      if (isStoreExpiry && expiryPreset !== 'all') {
        filterParts.push(`Window: ${expiryPreset}`);
      }
      if (!isStoreExpiry && (receivedFrom || receivedTo)) {
        filterParts.push(`Received: ${receivedFrom || '...'} to ${receivedTo || '...'}`);
      }
      const searchUsed = isStoreExpiry ? expirySearch.trim() : receiptSearch.trim();
      if (searchUsed) {
        filterParts.push(`Search: "${searchUsed}"`);
      }

      const getStoreItemPrice = (r: StockReceiptRecord): number | string => {
        const code = normalizeItemCodeNumber(r.itemCode);
        const p = code ? catalogPriceMap.get(code) : undefined;
        return typeof p === 'number' && p > 0 ? p : '';
      };

      const columns: ReportColumn<StockReceiptRecord>[] = isStoreExpiry
        ? [
            {
              header: 'S/No',
              excelWidth: 8,
              pdfMaxChars: 6,
              pdfRatio: 4,
              type: 'number',
              format: 'integer',
              getValue: (_r, idx) => idx + 1,
            },
            {
              header: 'Item Code',
              excelWidth: 14,
              pdfMaxChars: 10,
              pdfRatio: 8,
              getValue: (r) => normalizeItemCodeNumber(r.itemCode),
            },
            {
              header: 'Item Description',
              excelWidth: 42,
              pdfMaxChars: 32,
              pdfRatio: 22,
              getValue: (r) => r.itemName,
            },
            {
              header: 'Price',
              excelWidth: 13,
              pdfMaxChars: 9,
              pdfRatio: 7,
              type: 'number',
              getValue: (r) => getStoreItemPrice(r),
            },
            {
              header: 'Expiry Date',
              excelWidth: 14,
              pdfMaxChars: 10,
              pdfRatio: 8,
              getValue: (r) => formatConsistentDate(r.expiryDate) || r.expiryDate,
            },
            {
              header: 'Quantity',
              excelWidth: 12,
              pdfMaxChars: 8,
              pdfRatio: 7,
              type: 'number',
              getValue: (r) => r.quantity,
            },
            {
              header: 'Remark',
              excelWidth: 16,
              pdfMaxChars: 13,
              pdfRatio: 9,
              getValue: (r) => getExpiryRemark(r.expiryDate, today).label,
              getPdfTextColor: (r) => getExpiryRemark(r.expiryDate, today).pdfRgb,
            },
            {
              header: 'Store',
              excelWidth: 20,
              pdfMaxChars: 15,
              pdfRatio: 10,
              getValue: (r) => r.storeBranch || assignedStore || '',
            },
            {
              header: 'Department',
              excelWidth: 18,
              pdfMaxChars: 14,
              pdfRatio: 9,
              getValue: (r) => r.department || 'GENERAL',
            },
            {
              header: 'Cartons',
              excelWidth: 11,
              pdfMaxChars: 7,
              pdfRatio: 6,
              type: 'number',
              getValue: (r) =>
                typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity,
            },
            {
              header: 'Received Date',
              excelWidth: 14,
              pdfMaxChars: 10,
              pdfRatio: 8,
              getValue: (r) => formatConsistentDate(r.receivedDate) || r.receivedDate,
            },
          ]
        : [
            {
              header: 'Date Received',
              excelWidth: 14,
              pdfMaxChars: 10,
              pdfRatio: 8,
              getValue: (r) => formatConsistentDate(r.receivedDate) || r.receivedDate,
            },
            {
              header: 'S/No',
              excelWidth: 8,
              pdfMaxChars: 6,
              pdfRatio: 4,
              type: 'number',
              format: 'integer',
              getValue: (_r, idx) => idx + 1,
            },
            {
              header: 'Item Code',
              excelWidth: 14,
              pdfMaxChars: 10,
              pdfRatio: 8,
              getValue: (r) => normalizeItemCodeNumber(r.itemCode),
            },
            {
              header: 'Item Description',
              excelWidth: 40,
              pdfMaxChars: 30,
              pdfRatio: 20,
              getValue: (r) => r.itemName,
            },
            {
              header: 'Quantity Received',
              excelWidth: 16,
              pdfMaxChars: 9,
              pdfRatio: 7,
              type: 'number',
              getValue: (r) => r.quantity,
            },
            {
              header: 'Cartons',
              excelWidth: 11,
              pdfMaxChars: 7,
              pdfRatio: 6,
              type: 'number',
              getValue: (r) =>
                typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity,
            },
            {
              header: 'Expiry Date',
              excelWidth: 14,
              pdfMaxChars: 10,
              pdfRatio: 8,
              getValue: (r) => formatConsistentDate(r.expiryDate) || r.expiryDate,
            },
            {
              header: 'Store',
              excelWidth: 18,
              pdfMaxChars: 14,
              pdfRatio: 9,
              getValue: (r) => r.storeBranch || assignedStore || '',
            },
            {
              header: 'Department',
              excelWidth: 18,
              pdfMaxChars: 13,
              pdfRatio: 8,
              getValue: (r) => r.department || 'GENERAL',
            },
            {
              header: 'Barcode',
              excelWidth: 16,
              pdfMaxChars: 14,
              pdfRatio: 9,
              getValue: (r) => r.barcode || '',
            },
            {
              header: 'Received By',
              excelWidth: 16,
              pdfMaxChars: 13,
              pdfRatio: 7,
              getValue: (r) => r.receivedByName || r.receivedBy,
            },
            {
              header: 'Remark',
              excelWidth: 16,
              pdfMaxChars: 13,
              pdfRatio: 8,
              getValue: (r) => getExpiryRemark(r.expiryDate, today).label,
              getPdfTextColor: (r) => getExpiryRemark(r.expiryDate, today).pdfRgb,
            },
          ];

      const totalCartons = rows.reduce(
        (acc, r) => acc + (typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity),
        0,
      );
      const totalQty = rows.reduce((acc, r) => acc + r.quantity, 0);

      const storeExpiryIdentity = isStoreExpiry ? resolveExpiryReportIdentity(today) : null;
      const saveRes = await exportTabularReport(format, {
        title: storeExpiryIdentity ? storeExpiryIdentity.title : 'Stock Receipt Report',
        reportDate: today,
        todayStr: today,
        filtersSummary: filterParts.length > 0 ? filterParts.join(' | ') : 'All Records',
        sortLabel: STORE_RECEIPT_SORT_LABELS[storeSortBy],
        summaryLine: `Entries: ${rows.length.toLocaleString()} | Cartons: ${Math.round(totalCartons * 100) / 100} | Total Qty: ${Math.round(totalQty * 100) / 100}`,
        filenameBase: storeExpiryIdentity
          ? storeExpiryIdentity.filenameBase
          : `stock-receipt-report-${today}`,
        sheetName: storeExpiryIdentity ? storeExpiryIdentity.sheetName : 'Stock Receipt',
        columns,
        rows,
        totalsRow: isStoreExpiry
          ? {
              0: 'TOTAL',
              2: `${rows.length.toLocaleString()} entries`,
              5: Math.round(totalQty * 100) / 100,
              9: Math.round(totalCartons * 100) / 100,
            }
          : {
              0: 'TOTAL',
              3: `${rows.length.toLocaleString()} entries`,
              4: Math.round(totalQty * 100) / 100,
              5: Math.round(totalCartons * 100) / 100,
            },
      });
      applySaveResultNotice(saveRes);
    } catch (err) {
      setRegNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to generate report file.',
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const hasActiveRegisterFilters =
    regStores.length > 0 ||
    regZones.length > 0 ||
    regDepts.length > 0 ||
    regGroups.length > 0 ||
    regSubGroups.length > 0 ||
    expiryPreset !== 'all' ||
    Boolean(expiryFrom || expiryTo || expiryExactDate || expiryWithinDays || expirySearch);

  const clearAllRegisterFilters = () => {
    setRegStores([]);
    setRegZones([]);
    setRegDepts([]);
    setRegGroups([]);
    setRegSubGroups([]);
    setRegSortBy('expiryAsc');
    setExpiryPreset('all');
    setExpiryFrom('');
    setExpiryTo('');
    setExpiryExactDate('');
    setExpiryWithinDays('');
    setExpirySearch('');
    setRegPage(1);
  };

  const hasActiveStoreFilters =
    (isAdmin && selectedStores.length > 0) ||
    selectedZones.length > 0 ||
    selectedDepartments.length > 0 ||
    selectedDepartmentAreas.length > 0 ||
    selectedGroups.length > 0 ||
    selectedSubGroups.length > 0 ||
    storeSortBy !== 'expiryAsc' ||
    (activeCategory === 'expiry'
      ? expiryPreset !== 'all' ||
        Boolean(expiryFrom || expiryTo || expiryExactDate || expiryWithinDays || expirySearch)
      : Boolean(receivedFrom || receivedTo || receiptSearch));

  const clearAllStoreFilters = () => {
    setSelectedStores([]);
    setSelectedZones([]);
    setSelectedDepartments([]);
    setSelectedDepartmentAreas([]);
    setSelectedGroups([]);
    setSelectedSubGroups([]);
    setStoreSortBy('expiryAsc');
    if (activeCategory === 'expiry') {
      setExpiryPreset('all');
      setExpiryFrom('');
      setExpiryTo('');
      setExpiryExactDate('');
      setExpiryWithinDays('');
      setExpirySearch('');
    } else {
      setReceivedFrom('');
      setReceivedTo('');
      setReceiptSearch('');
    }
  };

  if (!hasStoreAccess) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 py-6">
        <section className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
          <h2 className="font-display text-lg font-extrabold text-[#0B1220]">
            Store Assignment Required
          </h2>
          <p className="mt-1 text-sm text-red-800">
            Staff can only view reports for their assigned store. Please ask an administrator to
            assign your store first.
          </p>
        </section>
      </div>
    );
  }

  const isExportDisabled =
    Boolean(exportingFormat) ||
    (activeCategory === 'price'
      ? (priceViewMode === 'history'
          ? filteredPriceHistoryRows.length === 0
          : activePriceReportRows.length === 0)
      : activeCategory === 'promo'
        ? (promoViewMode === 'history'
            ? filteredPromoHistoryRows.length === 0
            : activePriceReportRows.length === 0)
        : activeCategory === 'expiry' && expirySource === 'register'
          ? (regData?.summary?.matchingRecords ?? 0) === 0
          : activeRows.length === 0);

  const hasActiveCompareFilters =
    compareDepts.length > 0 ||
    compareAreas.length > 0 ||
    Boolean(compareSearch.trim()) ||
    Boolean(historyDateFilter) ||
    Boolean(priceFromDate) ||
    Boolean(priceToDate) ||
    Boolean(promoFromDate) ||
    Boolean(promoToDate) ||
    Boolean(endedFromDate) ||
    Boolean(endedToDate) ||
    endedTodayOnly ||
    promoAlertDateFilter !== 'none' ||
    priceChangeFilter !== 'all' ||
    promoStatusFilter !== 'all' ||
    promoReasonFilter !== 'all';
  const clearCompareFilters = () => {
    setCompareDepts([]);
    setCompareAreas([]);
    setCompareSearch('');
    setHistoryDateFilter('');
    setPriceFromDate('');
    setPriceToDate('');
    setPromoFromDate('');
    setPromoToDate('');
    setEndedFromDate('');
    setEndedToDate('');
    setEndedTodayOnly(false);
    setPromoAlertDateFilter('none');
    setPriceChangeFilter('all');
    setPromoStatusFilter('all');
    setPromoReasonFilter('all');
    setCompareSortBy('diffDesc');
  };

  const formatDateRangeText = (from: string, to: string, fallback: string) => {
    if (from && to) return `${from} to ${to}`;
    if (from) return `from ${from}`;
    if (to) return `up to ${to}`;
    return fallback;
  };

  const shiftDateStr = (daysAgo: number) => {
    const dt = new Date();
    dt.setDate(dt.getDate() - daysAgo);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };

  const renderPriceHistoryTable = () => (
    <section className="rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div>
          <h4 className="font-display text-base font-extrabold text-[#0B1220]">
            Daily Price Monitoring History
          </h4>
          <p className="text-xs text-slate-500">
            Selling price increases &amp; reductions retained for 40 days ·{' '}
            {priceFromDate || priceToDate
              ? formatDateRangeText(priceFromDate, priceToDate, 'All retained dates')
              : historyDateFilter
                ? `Date ${historyDateFilter}`
                : 'All retained dates'}
          </p>
        </div>
        <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
          {filteredPriceHistoryRows.length.toLocaleString()}{' '}
          {filteredPriceHistoryRows.length === 1 ? 'record' : 'records'}
        </span>
      </div>

      {compareLoading ? (
        <p className="py-10 text-center text-xs font-medium text-slate-500">
          Loading price monitoring history...
        </p>
      ) : filteredPriceHistoryRows.length === 0 ? (
        <div className="px-4 py-10 text-center">
          <TrendingUp className="mx-auto h-7 w-7 text-slate-300" />
          <p className="mt-2 text-sm font-bold text-slate-700">
            No price changes recorded for the selected filters
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Run Daily Sync or click &ldquo;Compare DB vs Demaadi Live&rdquo; above to detect and
            store selling price changes.
          </p>
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                  <th className="px-3 py-3 text-right">S/No</th>
                  <th className="px-3 py-3">Item Code</th>
                  <th className="px-3 py-3">Description</th>
                  <th className="px-3 py-3 text-right">Old Price</th>
                  <th className="px-3 py-3 text-right">New Price</th>
                  <th className="px-3 py-3 text-right">Price Difference</th>
                  <th className="px-3 py-3">Change Type</th>
                  <th className="px-3 py-3">Department</th>
                  <th className="px-3 py-3">Date Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPriceHistoryRows.map((rec, idx) => {
                  const diff = computePriceDifference(rec.previousPrice, rec.newPrice);
                  const isInc = diff > 0;
                  const diffTone = isInc ? 'text-[#C8161D]' : 'text-[#0F8A4B]';
                  const pct =
                    rec.previousPrice > 0
                      ? Math.round((diff / rec.previousPrice) * 10000) / 100
                      : null;
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="px-3 py-2.5 font-mono font-bold text-[#0B4EA2] tabular-nums">
                        {normalizeItemCodeNumber(rec.itemCode) || '—'}
                      </td>
                      <td className="max-w-xs px-3 py-2.5 font-semibold text-slate-900">
                        {rec.itemName}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                        {formatGhs(rec.previousPrice)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatGhs(rec.newPrice)}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${diffTone}`}>
                        <span className="inline-flex items-center justify-end gap-0.5">
                          {isInc ? (
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowDownRight className="h-3.5 w-3.5" />
                          )}
                          {formatDiff(diff)}
                          {pct !== null ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''}
                        </span>
                      </td>
                      <td className={`px-3 py-2.5 font-bold ${diffTone}`}>
                        {isInc ? 'Increase' : 'Reduction'}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">
                        {rec.department || 'GENERAL'}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-700 tabular-nums">
                        {formatConsistentDate(rec.dateRecorded) || rec.dateRecorded}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="divide-y divide-slate-100 md:hidden">
            {filteredPriceHistoryRows.map((rec, idx) => {
              const diff = computePriceDifference(rec.previousPrice, rec.newPrice);
              const isInc = diff > 0;
              return (
                <li key={rec.id} className="px-4 py-3 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display text-sm font-bold text-slate-900">
                      <span className="mr-1.5 font-mono text-xs text-slate-400">#{idx + 1}</span>
                      {rec.itemName}
                    </p>
                    <span className="shrink-0 font-mono font-bold text-[#0B4EA2] tabular-nums">
                      {normalizeItemCodeNumber(rec.itemCode) || '—'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-slate-500">
                    {rec.department || 'GENERAL'} · Recorded{' '}
                    {formatConsistentDate(rec.dateRecorded) || rec.dateRecorded}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-2 font-mono tabular-nums">
                    <span className="font-bold text-slate-900">
                      Old: GH₵ {formatGhs(rec.previousPrice)} → New: GH₵ {formatGhs(rec.newPrice)}
                    </span>
                    <span className={`font-bold ${isInc ? 'text-[#C8161D]' : 'text-[#0F8A4B]'}`}>
                      {isInc ? 'Increase' : 'Reduction'} ({formatDiff(diff)})
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );

  const renderPromoHistoryTable = () => (
    <section className="rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div>
          <h4 className="font-display text-base font-extrabold text-[#0B1220]">
            Daily Promo Monitoring History
          </h4>
          <p className="text-xs text-slate-500">
            {promoAlertDateFilter === 'starting_today'
              ? `Showing promos starting today (${today})`
              : promoAlertDateFilter === 'ending_today'
                ? `Showing promos ending today or ended within ${PROMO_ENDED_GRACE_DAYS} days`
                : promoAlertDateFilter === 'ended_past_7_days'
                  ? `Showing promos that ended in the past ${PROMO_ENDED_REPORT_WINDOW_DAYS} days`
                  : promoAlertDateFilter === 'reduced_to_clear'
                    ? 'Showing Reduced to Clear items and when normal price resumes'
                    : endedTodayOnly
                      ? `Showing promos ended today (${today})`
                      : endedFromDate || endedToDate
                        ? `Ended promos ${formatDateRangeText(endedFromDate, endedToDate, 'all dates')}`
                        : promoFromDate || promoToDate
                          ? `Promo changes ${formatDateRangeText(promoFromDate, promoToDate, 'all dates')}`
                          : `Ended promo alerts stay for ${PROMO_ENDED_GRACE_DAYS} days; Past ${PROMO_ENDED_REPORT_WINDOW_DAYS}-day ended report available above`}
          </p>
        </div>
        <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
          {filteredPromoHistoryRows.length.toLocaleString()}{' '}
          {filteredPromoHistoryRows.length === 1 ? 'record' : 'records'}
        </span>
      </div>

      {compareLoading ? (
        <p className="py-10 text-center text-xs font-medium text-slate-500">
          Loading promotional history...
        </p>
      ) : filteredPromoHistoryRows.length === 0 ? (
        <div className="px-4 py-10 text-center">
          <Tag className="mx-auto h-7 w-7 text-slate-300" />
          <p className="mt-2 text-sm font-bold text-slate-700">
            No promotional records match the selected filters
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Run Daily Sync or click &ldquo;Compare DB vs Demaadi Live&rdquo; above to detect new,
            updated, or ended promotions.
          </p>
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                  <th className="px-3 py-3 text-right">S/No</th>
                  <th className="px-3 py-3">Item Code</th>
                  <th className="px-3 py-3">Item Description</th>
                  <th className="px-3 py-3 text-right">Old Price</th>
                  <th className="px-3 py-3 text-right">New Price</th>
                  <th className="px-3 py-3 text-right">Old Promo Price</th>
                  <th className="px-3 py-3 text-right">New Promo Price</th>
                  <th className="px-3 py-3">Promo Start Date - End Date</th>
                  <th className="px-3 py-3">Promo Change</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Main Department</th>
                  <th className="px-3 py-3">Date Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(() => {
                  const deptCounts = new Map<string, number>();
                  if (groupByMainDept) {
                    for (const row of filteredPromoHistoryRows) {
                      const md = resolveMainDepartment(row.itemCode, row.department);
                      deptCounts.set(md, (deptCounts.get(md) || 0) + 1);
                    }
                  }
                  let prevMainDept = '';
                  return filteredPromoHistoryRows.flatMap((rec, idx) => {
                    const mainDept = resolveMainDepartment(rec.itemCode, rec.department);
                    const showDeptHeader = groupByMainDept && mainDept !== prevMainDept;
                    prevMainDept = mainDept;
                    const prices = resolvePromoPrices(rec);
                    const periodLabel = formatPromoPeriod(rec.promoStartDate, rec.promoEndDate);
                    const changeLabel = describePromoChange(rec, today);
                    const isRtc = isReducedToClearItem({
                      itemName: rec.itemName,
                      department: rec.department,
                      normalPrice: rec.normalPrice,
                      promoPrice: rec.promoPrice,
                      promoStatus: rec.promoStatus,
                    });
                    const rtcInfo = isRtc
                      ? getReductionResumeInfo({
                          promoEndDate: rec.promoEndDate,
                          normalPrice: rec.normalPrice,
                          todayStr: today,
                        })
                      : null;
                    const statusTone =
                      rec.promoStatus === 'Ended'
                        ? 'text-[#C8161D]'
                        : rec.promoStatus === 'Upcoming'
                          ? 'text-[#0B63B8]'
                          : 'text-[#0F8A4B]';
                    const out = [];
                    if (showDeptHeader) {
                      out.push(
                        <tr
                          key={`dept-hdr-${mainDept}`}
                          className="border-y border-slate-200 bg-[var(--theme-accent-soft)]"
                        >
                          <td
                            colSpan={12}
                            className="px-3 py-2 text-[11px] font-extrabold tracking-wide text-[var(--theme-accent-ink)] uppercase"
                          >
                            {mainDept}{' '}
                            <span className="ml-1 font-mono opacity-80">
                              ({deptCounts.get(mainDept) || 0}{' '}
                              {(deptCounts.get(mainDept) || 0) === 1 ? 'item' : 'items'})
                            </span>
                          </td>
                        </tr>,
                      );
                    }
                    out.push(
                      <tr key={rec.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-[#0B4EA2] tabular-nums">
                          {normalizeItemCodeNumber(rec.itemCode) || '—'}
                        </td>
                        <td className="max-w-xs px-3 py-2.5 font-semibold text-slate-900">
                          <div>{rec.itemName}</div>
                          {rtcInfo && (
                            <div className="mt-0.5 text-[11px] font-bold text-amber-700">
                              Reduced to Clear · {rtcInfo.message}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                          {formatGhs(prices.oldPrice)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {formatGhs(prices.newPrice)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                          {prices.oldPromoPrice > 0 ? formatGhs(prices.oldPromoPrice) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {prices.newPromoPrice > 0 ? formatGhs(prices.newPromoPrice) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-700 tabular-nums">
                          {periodLabel || '—'}
                        </td>
                        <td className={`px-3 py-2.5 font-bold ${statusTone}`}>{changeLabel}</td>
                        <td className={`px-3 py-2.5 font-bold ${statusTone}`}>
                          {formatPromoStatusDisplay(rec.promoStatus)}
                        </td>
                        <td className="px-3 py-2.5 text-slate-700 font-semibold">
                          {mainDept}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-700 tabular-nums">
                          {formatConsistentDate(rec.dateRecorded) || rec.dateRecorded}
                        </td>
                      </tr>,
                    );
                    return out;
                  });
                })()}
              </tbody>
            </table>
          </div>

          <ul className="divide-y divide-slate-100 md:hidden">
            {filteredPromoHistoryRows.map((rec, idx) => {
              const prices = resolvePromoPrices(rec);
              const periodLabel = formatPromoPeriod(rec.promoStartDate, rec.promoEndDate);
              const changeLabel = describePromoChange(rec, today);
              const statusTone =
                rec.promoStatus === 'Ended'
                  ? 'text-[#C8161D]'
                  : rec.promoStatus === 'Upcoming'
                    ? 'text-[#0B63B8]'
                    : 'text-[#0F8A4B]';
              return (
                <li key={rec.id} className="px-4 py-3 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display text-sm font-bold text-slate-900">
                      <span className="mr-1.5 font-mono text-xs text-slate-400">#{idx + 1}</span>
                      {rec.itemName}
                    </p>
                    <span className={`shrink-0 font-bold ${statusTone}`}>
                      {formatPromoStatusDisplay(rec.promoStatus)}
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-slate-500">
                    <strong className="text-[#0B4EA2]">
                      {normalizeItemCodeNumber(rec.itemCode) || '—'}
                    </strong>{' '}
                    · {changeLabel} · {rec.department || 'GENERAL'} · Recorded{' '}
                    {formatConsistentDate(rec.dateRecorded) || rec.dateRecorded}
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-2 font-mono tabular-nums">
                    <div>
                      <span className="block text-[11px] text-slate-500">Regular (Old → New)</span>
                      <span className="font-bold text-slate-900">
                        {formatGhs(prices.oldPrice)} → {formatGhs(prices.newPrice)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">Promo (Old → New)</span>
                      <span className="font-bold text-slate-900">
                        {prices.oldPromoPrice > 0 ? formatGhs(prices.oldPromoPrice) : '—'} →{' '}
                        {prices.newPromoPrice > 0 ? formatGhs(prices.newPromoPrice) : '—'}
                      </span>
                    </div>
                    <div className="col-span-2">
                      <span className="block text-[11px] text-slate-500">
                        Promo Start Date - End Date
                      </span>
                      <span className="block text-[11px] font-bold text-slate-900">
                        {periodLabel || '—'}
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );

  const renderCompareTable = () => (
    <section className="rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div>
          <h4 className="font-display text-base font-extrabold text-[#0B1220]">
            {PRICE_REPORT_META[priceReportKind].title}
          </h4>
          <p className="text-xs text-slate-500">
            {PRICE_REPORT_META[priceReportKind].description} · Date {compareDate}
          </p>
        </div>
        <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
          {activePriceReportRows.length.toLocaleString()}{' '}
          {activePriceReportRows.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      {compareLoading ? (
        <p className="py-10 text-center text-xs font-medium text-slate-500">
          Loading comparison records...
        </p>
      ) : activePriceReportRows.length === 0 ? (
        <div className="px-4 py-10 text-center">
          <TrendingUp className="mx-auto h-7 w-7 text-slate-300" />
          <p className="mt-2 text-sm font-bold text-slate-700">
            No items in {PRICE_REPORT_META[priceReportKind].title} for {compareDate}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Click &ldquo;Compare DB vs Demaadi Live&rdquo; above or scan items to check today&apos;s
            live price and promo differences.
          </p>
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                  <th className="px-3 py-3 text-right">S/No</th>
                  <th className="px-3 py-3">Item Code</th>
                  <th className="px-3 py-3">Item Description</th>
                  <th className="px-3 py-3">Department</th>
                  <th className="px-3 py-3 text-right">Old Price</th>
                  <th className="px-3 py-3 text-right">New Price</th>
                  <th className="px-3 py-3 text-right">Price Difference</th>
                  <th className="px-3 py-3 text-right">Old Promo Price</th>
                  <th className="px-3 py-3 text-right">New Promo Price</th>
                  <th className="px-3 py-3 text-right">Promo Diff / Status</th>
                  <th className="px-3 py-3">Checked At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activePriceReportRows.map((rec, idx) => {
                  const pDiff = computePriceDifference(rec.dbSellingPrice, rec.liveSellingPrice);
                  const priceDiffTone =
                    pDiff > 0
                      ? 'text-[#C8161D]'
                      : pDiff < 0
                        ? 'text-[#0F8A4B]'
                        : 'text-slate-500';
                  const promoStatusText = rec.isNewPromo
                    ? `NEW GH₵ ${safeNum(rec.livePromoPrice).toFixed(2)}`
                    : rec.isEndedPromo
                      ? `${formatPromoStatusDisplay('Ended')} (was ${safeNum(rec.dbPromoPrice).toFixed(2)})`
                      : rec.hasPromoChange
                        ? formatDiff(rec.promoDiff)
                        : '—';
                  const promoTone = rec.isNewPromo
                    ? 'text-[#0B63B8]'
                    : rec.isEndedPromo
                      ? 'text-[#C8161D]'
                      : rec.promoDiff < 0
                        ? 'text-[#0F8A4B]'
                        : rec.promoDiff > 0
                          ? 'text-[#C8161D]'
                          : 'text-slate-500';
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="px-3 py-2.5 font-mono font-bold text-[#0B4EA2] tabular-nums">
                        {normalizeItemCodeNumber(rec.itemCode) || '—'}
                      </td>
                      <td className="max-w-xs px-3 py-2.5 font-semibold text-slate-900">
                        {rec.itemName}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">
                        {rec.department || 'GENERAL'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                        {formatGhs(rec.dbSellingPrice)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatGhs(rec.liveSellingPrice)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${priceDiffTone}`}
                      >
                        {Math.abs(pDiff) >= 0.005 ? (
                          <span className="inline-flex items-center justify-end gap-0.5">
                            {pDiff > 0 ? (
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            ) : (
                              <ArrowDownRight className="h-3.5 w-3.5" />
                            )}
                            {formatDiff(pDiff)}
                            {rec.priceDiffPct !== null
                              ? ` (${rec.priceDiffPct > 0 ? '+' : ''}${rec.priceDiffPct}%)`
                              : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                        {formatGhs(rec.dbPromoPrice)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatGhs(rec.livePromoPrice)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono font-bold tabular-nums ${promoTone}`}
                      >
                        {promoStatusText}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-600 tabular-nums">
                        {rec.checkedAt.slice(0, 19).replace('T', ' ')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="divide-y divide-slate-100 md:hidden">
            {activePriceReportRows.map((rec, idx) => (
              <li key={rec.id} className="px-4 py-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-display text-sm font-bold text-slate-900">
                    <span className="mr-1.5 font-mono text-xs text-slate-400">#{idx + 1}</span>
                    {rec.itemName}
                  </p>
                  <span className="shrink-0 font-mono font-bold text-[#0B4EA2] tabular-nums">
                    {normalizeItemCodeNumber(rec.itemCode) || '—'}
                  </span>
                </div>
                <p className="mt-0.5 text-slate-500">{rec.department || 'GENERAL'}</p>
                <div className="mt-2 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-2 font-mono tabular-nums">
                  <div>
                    <span className="block text-[11px] text-slate-500">Selling (DB → Live)</span>
                    <span className="font-bold text-slate-900">
                      {formatGhs(rec.dbSellingPrice)} → {formatGhs(rec.liveSellingPrice)}
                    </span>
                    {rec.hasPriceChange && (
                      <span
                        className={`block font-bold ${
                          rec.priceDiff > 0 ? 'text-[#C8161D]' : 'text-[#0F8A4B]'
                        }`}
                      >
                        {formatDiff(rec.priceDiff)}
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-500">Promo (DB → Live)</span>
                    <span className="font-bold text-slate-900">
                      {formatGhs(rec.dbPromoPrice)} → {formatGhs(rec.livePromoPrice)}
                    </span>
                    <span
                      className={`block font-bold ${
                        rec.isNewPromo
                          ? 'text-[#0B63B8]'
                          : rec.isEndedPromo
                            ? 'text-[#C8161D]'
                            : 'text-slate-700'
                      }`}
                    >
                      {rec.isNewPromo
                        ? 'New Promo'
                        : rec.isEndedPromo
                          ? formatPromoStatusDisplay('Ended')
                          : rec.hasPromoChange
                            ? formatDiff(rec.promoDiff)
                            : '—'}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );

  const receiptTotalCartons =
    Math.round(
      receiptFiltered.reduce(
        (acc, r) => acc + (typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity),
        0,
      ) * 1000,
    ) / 1000;
  const receiptTotalQty =
    Math.round(receiptFiltered.reduce((acc, r) => acc + r.quantity, 0) * 1000) / 1000;

  const activeReportMeta: {title: string; subtitle: string; count: number} =
    activeCategory === 'receipts'
      ? {
          title: 'Stock Receipt Report',
          subtitle: isAdmin
            ? selectedStores.length > 0
              ? selectedStores.join(', ')
              : 'All Stores'
            : `${assignedStore} Only`,
          count: receiptFiltered.length,
        }
      : activeCategory === 'expiry'
        ? {
            title: resolveExpiryReportIdentity(today).title,
            subtitle:
              expirySource === 'register'
                ? `Company Register · ${regData?.reportDate ? `Date ${regData.reportDate}` : 'All uploaded lots'}`
                : `Store Batches · ${
                    isAdmin
                      ? selectedStores.length > 0
                        ? selectedStores.join(', ')
                        : 'All Stores'
                      : `${assignedStore} Only`
                  }`,
            count:
              expirySource === 'register'
                ? (regData?.summary?.matchingRecords ?? 0)
                : expiryFiltered.length,
          }
        : activeCategory === 'promo'
          ? {
              title: resolvePromoReportIdentity(
                promoViewMode === 'history' ? historyDateFilter || today : compareDate,
              ).title,
              subtitle:
                promoViewMode === 'history' ? 'Saved promo history' : `Compare Date ${compareDate}`,
              count:
                promoViewMode === 'history'
                  ? filteredPromoHistoryRows.length
                  : activePriceReportRows.length,
            }
          : {
              title: resolvePriceReportIdentity(
                priceViewMode === 'history' ? historyDateFilter || today : compareDate,
              ).title,
              subtitle:
                priceViewMode === 'history' ? 'Saved price history' : `Compare Date ${compareDate}`,
              count:
                priceViewMode === 'history'
                  ? filteredPriceHistoryRows.length
                  : activePriceReportRows.length,
            };

  const renderStockReceiptFilters = () => (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-extrabold tracking-wide text-slate-700 uppercase">
          Filters
        </span>
        {hasActiveStoreFilters && (
          <button
            type="button"
            onClick={clearAllStoreFilters}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-[#C8161D] hover:bg-red-50 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset Filters</span>
          </button>
        )}
      </div>

      {/* Quick Receipt Date Strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            setReceivedFrom('');
            setReceivedTo('');
          }}
          className={`rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
            !receivedFrom && !receivedTo
              ? 'border-[#C8161D] bg-[#C8161D] text-white'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          All Dates
        </button>
        <button
          type="button"
          onClick={() => {
            setReceivedFrom(today);
            setReceivedTo(today);
          }}
          className={`rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
            receivedFrom === today && receivedTo === today
              ? 'border-[#C8161D] bg-[#C8161D] text-white'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          Today
        </button>
        <button
          type="button"
          onClick={() => {
            setReceivedFrom(addDaysToDate(today, -6));
            setReceivedTo(today);
          }}
          className={`rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
            receivedFrom === addDaysToDate(today, -6) && receivedTo === today
              ? 'border-[#C8161D] bg-[#C8161D] text-white'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          Last 7 Days
        </button>
        <button
          type="button"
          onClick={() => {
            const {start, end} = getMonthBounds(today);
            setReceivedFrom(start);
            setReceivedTo(end);
          }}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
        >
          This Month
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2.5">
        {isAdmin ? (
          <MultiSelectFilter
            id="report-store-scope"
            label="Stores"
            allLabel="All Stores"
            options={receiptFacetOptions?.stores ?? []}
            selected={selectedStores}
            onChange={setSelectedStores}
            className={FILTER_FIELD_CLASS}
          />
        ) : (
          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="report-store-scope" className="block text-xs font-bold text-slate-600">
              Store
            </label>
            <span
              id="report-store-scope"
              className="mt-1 inline-flex min-h-9 w-full items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-800"
            >
              <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span className="truncate">{assignedStore}</span>
            </span>
          </div>
        )}

        <MultiSelectFilter
          id="report-zone-filter"
          label="Zones"
          allLabel="All Zones"
          options={receiptFacetOptions.zones}
          selected={selectedZones}
          onChange={setSelectedZones}
          className={FILTER_FIELD_CLASS}
        />

        <MultiSelectFilter
          id="report-department-filter"
          label="Departments"
          allLabel="All Departments"
          options={receiptFacetOptions.departments}
          selected={selectedDepartments}
          onChange={setSelectedDepartments}
          className={FILTER_FIELD_CLASS}
        />

        <MultiSelectFilter
          id="report-area-filter"
          label="Department Areas"
          allLabel="All Areas"
          options={receiptFacetOptions.departmentAreas}
          selected={selectedDepartmentAreas}
          onChange={setSelectedDepartmentAreas}
          className={FILTER_FIELD_CLASS}
        />

        <MultiSelectFilter
          id="report-group-filter"
          label="Groups"
          allLabel="All Groups"
          options={receiptFacetOptions.groups}
          selected={selectedGroups}
          onChange={setSelectedGroups}
          className={FILTER_FIELD_CLASS}
        />

        <MultiSelectFilter
          id="report-subgroup-filter"
          label="Sub Groups"
          allLabel="All Sub Groups"
          options={receiptFacetOptions.subGroups}
          selected={selectedSubGroups}
          onChange={setSelectedSubGroups}
          className={FILTER_FIELD_CLASS}
        />

        <div className={FILTER_FIELD_CLASS}>
          <label htmlFor="received-from" className="block text-xs font-bold text-slate-600">
            Received From
          </label>
          <input
            id="received-from"
            type="date"
            value={receivedFrom}
            onChange={(e) => setReceivedFrom(e.target.value)}
            className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
          />
        </div>

        <div className={FILTER_FIELD_CLASS}>
          <label htmlFor="received-to" className="block text-xs font-bold text-slate-600">
            Received To
          </label>
          <input
            id="received-to"
            type="date"
            value={receivedTo}
            onChange={(e) => setReceivedTo(e.target.value)}
            className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
          />
        </div>

        <div className={FILTER_SEARCH_CLASS}>
          <label
            htmlFor="receipt-item-search"
            className="block text-xs font-bold text-slate-600"
          >
            Search Item Code / Name
          </label>
          <div className="relative mt-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              id="receipt-item-search"
              type="search"
              value={receiptSearch}
              onChange={(e) => setReceiptSearch(e.target.value)}
              placeholder="Item code, description, or dept..."
              className="min-h-9 w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
            />
          </div>
        </div>

        <div className={FILTER_FIELD_CLASS}>
          <label htmlFor="store-sort-select" className="block text-xs font-bold text-slate-600">
            Sort Order
          </label>
          <select
            id="store-sort-select"
            value={storeSortBy}
            onChange={(e) => setStoreSortBy(e.target.value as StoreReceiptSortBy)}
            className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
          >
            {(
              Object.entries(STORE_RECEIPT_SORT_LABELS) as Array<[StoreReceiptSortBy, string]>
            ).map(([key, labelText]) => (
              <option key={key} value={key}>
                {labelText}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex justify-end border-t border-slate-200/80 pt-2.5">
        <button
          type="button"
          onClick={() => setExpandedSection(null)}
          className="inline-flex min-h-8 items-center justify-center rounded-xl bg-[#C8161D] px-5 py-1.5 text-xs font-extrabold text-white shadow-xs hover:bg-[#a91117] whitespace-nowrap shrink-0"
        >
          OK
        </button>
      </div>
    </div>
  );

  const renderExpiryFilters = () => (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold tracking-wide text-slate-700 uppercase">
            Filters
          </span>
          <div
            className="inline-flex items-center gap-1 rounded-xl bg-slate-200/70 p-1"
            role="group"
            aria-label="Expiry data source"
          >
            <button
              type="button"
              onClick={() => {
                setExpirySource('register');
                setActiveTab('register');
              }}
              className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                expirySource === 'register'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Company Expiry Register
            </button>
            <button
              type="button"
              onClick={() => {
                setExpirySource('store');
                setActiveTab('expiry');
              }}
              className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                expirySource === 'store'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Store Expiry Batches
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {expirySource === 'register' && isAdmin && (
            <>
              <input
                ref={uploadInputRef}
                type="file"
                accept=".csv,.txt"
                onChange={(e) => void handleCsvUploadChange(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                disabled={regUploading || !isOnline}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#C8161D]/30 bg-red-50 px-2.5 py-1.5 text-xs font-bold text-[#C8161D] hover:bg-red-100 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{regUploading ? 'Uploading...' : 'Upload CSV'}</span>
              </button>
            </>
          )}
          {(expirySource === 'register' ? hasActiveRegisterFilters : hasActiveStoreFilters) && (
            <button
              type="button"
              onClick={expirySource === 'register' ? clearAllRegisterFilters : clearAllStoreFilters}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-[#C8161D] hover:bg-red-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset Filters</span>
            </button>
          )}
        </div>
      </div>

      {/* Expiry Quick Window Strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            {id: 'all', label: 'All'},
            {id: 'expired', label: 'Expired'},
            {id: '1day', label: 'Expiring in 1 Day'},
            {id: '7days', label: 'Within 7 days'},
            {id: '14days', label: 'Within 14 days'},
            {id: '30days', label: 'Within 30 days'},
            {id: 'thisMonth', label: 'This Month'},
          ] as const
        ).map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => applyExpiryPreset(preset.id)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
              expiryPreset === preset.id && !expiryExactDate
                ? 'border-[#C8161D] bg-[#C8161D] text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {expirySource === 'register' ? (
        <div className="flex flex-wrap items-end gap-2.5">
          <MultiSelectFilter
            id="reg-store-filter"
            label="Stores"
            allLabel="All Stores"
            options={registerStoreOptions}
            selected={regStores}
            onChange={(next) => {
              setRegStores(next);
              setRegPage(1);
            }}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="reg-zone-filter"
            label="Zones"
            allLabel="All Zones"
            options={regData?.facets?.zones ?? []}
            selected={regZones}
            onChange={(next) => {
              setRegZones(next);
              setRegPage(1);
            }}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="reg-dept-filter"
            label="Departments"
            allLabel="All Departments"
            options={regData?.facets?.departments ?? []}
            selected={regDepts}
            onChange={(next) => {
              setRegDepts(next);
              setRegPage(1);
            }}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="reg-group-filter"
            label="Department Areas"
            allLabel="All Areas"
            options={regData?.facets?.groups ?? []}
            selected={regGroups}
            onChange={(next) => {
              setRegGroups(next);
              setRegPage(1);
            }}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="reg-subgroup-filter"
            label="Sub Groups"
            allLabel="All Sub Groups"
            options={regData?.facets?.subGroups ?? []}
            selected={regSubGroups}
            onChange={(next) => {
              setRegSubGroups(next);
              setRegPage(1);
            }}
            className={FILTER_FIELD_CLASS}
          />

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="reg-expiry-from" className="block text-xs font-bold text-slate-600">
              Expiry From
            </label>
            <input
              id="reg-expiry-from"
              type="date"
              value={expiryFrom}
              onChange={(e) => {
                setExpiryFrom(e.target.value);
                setExpiryPreset('all');
                setRegPage(1);
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="reg-expiry-to" className="block text-xs font-bold text-slate-600">
              Expiry To
            </label>
            <input
              id="reg-expiry-to"
              type="date"
              value={expiryTo}
              onChange={(e) => {
                setExpiryTo(e.target.value);
                setExpiryPreset('all');
                setRegPage(1);
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="reg-expiry-within" className="block text-xs font-bold text-slate-600">
              Within (Days)
            </label>
            <input
              id="reg-expiry-within"
              type="number"
              min="0"
              max="3650"
              placeholder="e.g. 7, 30, 90"
              value={expiryWithinDays}
              onChange={(e) => {
                setExpiryWithinDays(e.target.value);
                setExpiryPreset('all');
                setRegPage(1);
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="reg-expiry-exact" className="block text-xs font-bold text-slate-600">
              Specific Date
            </label>
            <input
              id="reg-expiry-exact"
              type="date"
              value={expiryExactDate}
              onChange={(e) => {
                setExpiryExactDate(e.target.value);
                setExpiryPreset('all');
                setRegPage(1);
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_SEARCH_CLASS}>
            <label htmlFor="reg-search" className="block text-xs font-bold text-slate-600">
              Search Item Code / Name / Lot
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                id="reg-search"
                type="search"
                value={expirySearch}
                onChange={(e) => setExpirySearch(e.target.value)}
                placeholder="Item code, description, lot, zone..."
                className="min-h-9 w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
              />
            </div>
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="reg-sort-select" className="block text-xs font-bold text-slate-600">
              Sort Order
            </label>
            <select
              id="reg-sort-select"
              value={regSortBy}
              onChange={(e) => {
                setRegSortBy(e.target.value as ExpiryRegisterSortBy);
                setRegPage(1);
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            >
              {(
                Object.entries(EXPIRY_SORT_OPTION_LABELS) as Array<[ExpiryRegisterSortBy, string]>
              ).map(([key, labelText]) => (
                <option key={key} value={key}>
                  {labelText}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2.5">
          {isAdmin ? (
            <MultiSelectFilter
              id="expiry-store-scope"
              label="Stores"
              allLabel="All Stores"
              options={receiptFacetOptions?.stores ?? []}
              selected={selectedStores}
              onChange={setSelectedStores}
              className={FILTER_FIELD_CLASS}
            />
          ) : (
            <div className={FILTER_FIELD_CLASS}>
              <label htmlFor="expiry-store-scope" className="block text-xs font-bold text-slate-600">
                Store
              </label>
              <span
                id="expiry-store-scope"
                className="mt-1 inline-flex min-h-9 w-full items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-800"
              >
                <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <span className="truncate">{assignedStore}</span>
              </span>
            </div>
          )}

          <MultiSelectFilter
            id="expiry-zone-filter"
            label="Zones"
            allLabel="All Zones"
            options={receiptFacetOptions.zones}
            selected={selectedZones}
            onChange={setSelectedZones}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="expiry-department-filter"
            label="Departments"
            allLabel="All Departments"
            options={receiptFacetOptions.departments}
            selected={selectedDepartments}
            onChange={setSelectedDepartments}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="expiry-area-filter"
            label="Department Areas"
            allLabel="All Areas"
            options={receiptFacetOptions.departmentAreas}
            selected={selectedDepartmentAreas}
            onChange={setSelectedDepartmentAreas}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="expiry-group-filter"
            label="Groups"
            allLabel="All Groups"
            options={receiptFacetOptions.groups}
            selected={selectedGroups}
            onChange={setSelectedGroups}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="expiry-subgroup-filter"
            label="Sub Groups"
            allLabel="All Sub Groups"
            options={receiptFacetOptions.subGroups}
            selected={selectedSubGroups}
            onChange={setSelectedSubGroups}
            className={FILTER_FIELD_CLASS}
          />

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="expiry-from" className="block text-xs font-bold text-slate-600">
              Expiry From
            </label>
            <input
              id="expiry-from"
              type="date"
              value={expiryFrom}
              onChange={(e) => {
                setExpiryFrom(e.target.value);
                setExpiryPreset('all');
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="expiry-to" className="block text-xs font-bold text-slate-600">
              Expiry To
            </label>
            <input
              id="expiry-to"
              type="date"
              value={expiryTo}
              onChange={(e) => {
                setExpiryTo(e.target.value);
                setExpiryPreset('all');
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="expiry-within" className="block text-xs font-bold text-slate-600">
              Within (Days)
            </label>
            <input
              id="expiry-within"
              type="number"
              min="0"
              max="3650"
              placeholder="e.g. 1, 7, 30"
              value={expiryWithinDays}
              onChange={(e) => {
                setExpiryWithinDays(e.target.value);
                setExpiryPreset('all');
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="expiry-exact" className="block text-xs font-bold text-slate-600">
              Specific Date
            </label>
            <input
              id="expiry-exact"
              type="date"
              value={expiryExactDate}
              onChange={(e) => {
                setExpiryExactDate(e.target.value);
                setExpiryPreset('all');
              }}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            />
          </div>

          <div className={FILTER_SEARCH_CLASS}>
            <label htmlFor="expiry-search" className="block text-xs font-bold text-slate-600">
              Search Item Code / Barcode
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                id="expiry-search"
                type="search"
                value={expirySearch}
                onChange={(e) => setExpirySearch(e.target.value)}
                placeholder="Filter code or name..."
                className="min-h-9 w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
              />
            </div>
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="expiry-sort-select" className="block text-xs font-bold text-slate-600">
              Sort Order
            </label>
            <select
              id="expiry-sort-select"
              value={storeSortBy}
              onChange={(e) => setStoreSortBy(e.target.value as StoreReceiptSortBy)}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            >
              {(
                Object.entries(STORE_RECEIPT_SORT_LABELS) as Array<[StoreReceiptSortBy, string]>
              ).map(([key, labelText]) => (
                <option key={key} value={key}>
                  {labelText}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="flex justify-end border-t border-slate-200/80 pt-2.5">
        <button
          type="button"
          onClick={() => setExpandedSection(null)}
          className="inline-flex min-h-8 items-center justify-center rounded-xl bg-[#C8161D] px-5 py-1.5 text-xs font-extrabold text-white shadow-xs hover:bg-[#a91117] whitespace-nowrap shrink-0"
        >
          OK
        </button>
      </div>
    </div>
  );

  const renderPromoFilters = () => {
    const isEndedView = endedTodayOnly || promoStatusFilter === 'Ended' || promoReasonFilter === 'ended';
    const activeDateFrom = isEndedView ? endedFromDate : promoFromDate;
    const activeDateTo = isEndedView ? endedToDate : promoToDate;

    const applyPromoDateRange = (from: string, to: string) => {
      setHistoryDateFilter('');
      setEndedTodayOnly(false);
      setPromoAlertDateFilter('none');
      if (isEndedView) {
        setPromoFromDate('');
        setPromoToDate('');
        setEndedFromDate(from);
        setEndedToDate(to);
        if (from || to) setPromoStatusFilter('Ended');
      } else {
        setEndedFromDate('');
        setEndedToDate('');
        setPromoFromDate(from);
        setPromoToDate(to);
      }
    };

    const activeQuickType =
      promoAlertDateFilter === 'starting_today'
        ? 'starting_today'
        : promoAlertDateFilter === 'ending_today'
          ? 'ending_today'
          : promoAlertDateFilter === 'ended_past_7_days'
            ? 'ended_past_7_days'
            : promoAlertDateFilter === 'reduced_to_clear'
              ? 'reduced_to_clear'
              : endedTodayOnly
                ? 'ended_today'
                : promoReasonFilter === 'price_changed'
                  ? 'price_changed'
                  : promoReasonFilter === 'new_promo'
                    ? 'new_promo'
                    : promoStatusFilter === 'Active' && promoReasonFilter === 'all'
                      ? 'active'
                      : promoStatusFilter === 'Ended' && !endedTodayOnly && promoReasonFilter === 'all'
                        ? 'ended_all'
                        : promoStatusFilter === 'all' && promoReasonFilter === 'all'
                          ? 'all'
                          : 'custom';

    const selectQuickPromoType = (
      kind:
        | 'all'
        | 'active'
        | 'starting_today'
        | 'ending_today'
        | 'ended_past_7_days'
        | 'reduced_to_clear'
        | 'price_changed'
        | 'new_promo'
        | 'ended_today'
        | 'ended_all',
    ) => {
      setHistoryDateFilter('');
      if (kind === 'starting_today') {
        setPromoFromDate('');
        setPromoToDate('');
        setEndedFromDate('');
        setEndedToDate('');
        setEndedTodayOnly(false);
        setPromoStatusFilter('all');
        setPromoReasonFilter('all');
        setPromoAlertDateFilter('starting_today');
        return;
      }
      if (kind === 'ending_today') {
        setPromoFromDate('');
        setPromoToDate('');
        setEndedFromDate('');
        setEndedToDate('');
        setEndedTodayOnly(false);
        setPromoStatusFilter('all');
        setPromoReasonFilter('all');
        setPromoAlertDateFilter('ending_today');
        return;
      }
      if (kind === 'ended_past_7_days') {
        setPromoFromDate('');
        setPromoToDate('');
        setEndedFromDate('');
        setEndedToDate('');
        setEndedTodayOnly(false);
        setPromoStatusFilter('all');
        setPromoReasonFilter('all');
        setPromoAlertDateFilter('ended_past_7_days');
        return;
      }
      if (kind === 'reduced_to_clear') {
        setPromoFromDate('');
        setPromoToDate('');
        setEndedFromDate('');
        setEndedToDate('');
        setEndedTodayOnly(false);
        setPromoStatusFilter('all');
        setPromoReasonFilter('all');
        setPromoAlertDateFilter('reduced_to_clear');
        return;
      }
      setPromoAlertDateFilter('none');
      if (kind === 'all') {
        setEndedTodayOnly(false);
        setEndedFromDate('');
        setEndedToDate('');
        setPromoStatusFilter('all');
        setPromoReasonFilter('all');
        return;
      }
      if (kind === 'active') {
        setEndedTodayOnly(false);
        setEndedFromDate('');
        setEndedToDate('');
        setPromoStatusFilter('Active');
        setPromoReasonFilter('all');
        return;
      }
      if (kind === 'price_changed') {
        setEndedTodayOnly(false);
        setEndedFromDate('');
        setEndedToDate('');
        setPromoStatusFilter('all');
        setPromoReasonFilter('price_changed');
        return;
      }
      if (kind === 'new_promo') {
        setEndedTodayOnly(false);
        setEndedFromDate('');
        setEndedToDate('');
        setPromoStatusFilter('all');
        setPromoReasonFilter('new_promo');
        return;
      }
      if (kind === 'ended_today') {
        setPromoFromDate('');
        setPromoToDate('');
        setEndedFromDate('');
        setEndedToDate('');
        setPromoReasonFilter('all');
        setPromoStatusFilter('Ended');
        setEndedTodayOnly(true);
        return;
      }
      // ended_all
      setPromoFromDate('');
      setPromoToDate('');
      setEndedTodayOnly(false);
      setPromoReasonFilter('all');
      setPromoStatusFilter('Ended');
    };

    return (
      <div className="space-y-3.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4">
        {/* Step 1: Source */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-extrabold text-slate-700">1. Show:</span>
            <div
              className="inline-flex items-center gap-1 rounded-xl bg-slate-200/70 p-1"
              role="group"
              aria-label="Promo report source"
            >
              <button
                type="button"
                onClick={() => setPromoViewMode('history')}
                className={`rounded-lg px-3 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                  promoViewMode === 'history'
                    ? 'bg-white text-[#0B1220] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Saved History ({promoHistoryRecords.length})
              </button>
              <button
                type="button"
                onClick={() => setPromoViewMode('compare')}
                className={`rounded-lg px-3 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                  promoViewMode === 'compare'
                    ? 'bg-white text-[#0B1220] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Latest Check
              </button>
            </div>
          </div>

          {hasActiveCompareFilters && (
            <button
              type="button"
              onClick={clearCompareFilters}
              className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-[#C8161D] hover:bg-red-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Clear Filters</span>
            </button>
          )}
        </div>

        {/* Step 2: Quick promo type buttons (History mode) */}
        {promoViewMode === 'history' && (
          <div className="space-y-2">
            <p className="text-xs font-extrabold text-slate-700">2. What do you want to see?</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Promo report type">
              {(
                [
                  {id: 'all', label: 'All Promos'},
                  {id: 'starting_today', label: `Starting Today (${promoDateAlerts.startingCount})`},
                  {
                    id: 'ending_today',
                    label: `Ending/Ended (3d) (${promoDateAlerts.endingCount})`,
                  },
                  {
                    id: 'ended_past_7_days',
                    label: `Ended Past 7 Days (${promoDateAlerts.endedPast7DaysCount})`,
                  },
                  {
                    id: 'reduced_to_clear',
                    label: `Reduced to Clear (${promoDateAlerts.reducedToClearCount})`,
                  },
                  {id: 'active', label: 'Active Now'},
                  {id: 'price_changed', label: 'Promo Price Changed'},
                  {id: 'new_promo', label: 'New Promos'},
                  {id: 'ended_today', label: 'Ended Today'},
                  {id: 'ended_all', label: 'All Ended'},
                ] as const
              ).map((opt) => {
                const isActive = activeQuickType === opt.id;
                const isEndedBtn =
                  opt.id === 'ended_today' ||
                  opt.id === 'ended_all' ||
                  opt.id === 'ending_today' ||
                  opt.id === 'ended_past_7_days';
                const isRtcBtn = opt.id === 'reduced_to_clear';
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => selectQuickPromoType(opt.id)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                      isActive
                        ? isEndedBtn
                          ? 'bg-[#C8161D] text-white shadow-xs'
                          : isRtcBtn
                            ? 'bg-amber-600 text-white shadow-xs'
                            : 'theme-accent-btn shadow-xs'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Step 3: Dates & simple dropdowns */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-extrabold text-slate-700">
              {promoViewMode === 'history'
                ? isEndedView
                  ? '3. Pick Ended Dates:'
                  : '3. Pick Dates:'
                : '2. Pick Check Date:'}
            </p>
            {promoViewMode === 'history' && (
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Quick promo dates">
                {(
                  [
                    {label: 'All Dates', from: '', to: ''},
                    {label: 'Today', from: today, to: today},
                    {label: 'Last 7 Days', from: shiftDateStr(6), to: today},
                    {label: 'Last 30 Days', from: shiftDateStr(29), to: today},
                  ] as const
                ).map((preset) => {
                  const active =
                    !endedTodayOnly &&
                    activeDateFrom === preset.from &&
                    activeDateTo === preset.to &&
                    !historyDateFilter;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => applyPromoDateRange(preset.from, preset.to)}
                      className={`rounded-lg px-2 py-0.5 text-[11px] font-bold transition-colors ${
                        active
                          ? 'bg-[#0B1220] text-white'
                          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            {promoViewMode === 'history' ? (
              <>
                <div className={FILTER_FIELD_CLASS}>
                  <label htmlFor="promo-from-date" className="block text-xs font-bold text-slate-600">
                    From
                  </label>
                  <input
                    id="promo-from-date"
                    type="date"
                    value={activeDateFrom}
                    max={activeDateTo || undefined}
                    onChange={(e) => applyPromoDateRange(e.target.value, activeDateTo)}
                    className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                  />
                </div>

                <div className={FILTER_FIELD_CLASS}>
                  <label htmlFor="promo-to-date" className="block text-xs font-bold text-slate-600">
                    To
                  </label>
                  <input
                    id="promo-to-date"
                    type="date"
                    value={activeDateTo}
                    min={activeDateFrom || undefined}
                    onChange={(e) => applyPromoDateRange(activeDateFrom, e.target.value)}
                    className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                  />
                </div>

                <div className={FILTER_FIELD_CLASS}>
                  <label
                    htmlFor="promo-status-select"
                    className="block text-xs font-bold text-slate-600"
                  >
                    Status
                  </label>
                  <select
                    id="promo-status-select"
                    value={promoStatusFilter}
                    onChange={(e) => {
                      setEndedTodayOnly(false);
                      setPromoAlertDateFilter('none');
                      const next = e.target.value as 'all' | PromoLifecycleStatus;
                      setPromoStatusFilter(next);
                      if (next === 'Ended') {
                        setPromoFromDate('');
                        setPromoToDate('');
                      } else {
                        setEndedFromDate('');
                        setEndedToDate('');
                      }
                    }}
                    className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                  >
                    <option value="all">All Statuses</option>
                    <option value="Active">Active</option>
                    <option value="Upcoming">Upcoming</option>
                    <option value="Ended">{formatPromoStatusDisplay('Ended')}</option>
                  </select>
                </div>

                <div className={FILTER_FIELD_CLASS}>
                  <label
                    htmlFor="promo-reason-select"
                    className="block text-xs font-bold text-slate-600"
                  >
                    Change Type
                  </label>
                  <select
                    id="promo-reason-select"
                    value={promoReasonFilter}
                    onChange={(e) => {
                      setEndedTodayOnly(false);
                      setPromoAlertDateFilter('none');
                      setPromoReasonFilter(
                        e.target.value as
                          | 'all'
                          | 'new_promo'
                          | 'price_changed'
                          | 'regular_price_changed'
                          | 'period_changed'
                          | 'ended',
                      );
                    }}
                    className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                  >
                    <option value="all">All Changes</option>
                    <option value="new_promo">New Promo</option>
                    <option value="price_changed">Promo Price Changed</option>
                    <option value="regular_price_changed">Normal Price Changed</option>
                    <option value="period_changed">Promo Dates Changed</option>
                    <option value="ended">Promo Ended</option>
                  </select>
                </div>
              </>
            ) : (
              <div className={FILTER_FIELD_CLASS}>
                <label htmlFor="promo-date-select" className="block text-xs font-bold text-slate-600">
                  Check Date
                </label>
                <select
                  id="promo-date-select"
                  value={compareDate}
                  onChange={(e) => {
                    hasPickedCompareDateRef.current = true;
                    setCompareDate(e.target.value);
                  }}
                  className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                >
                  {(availableCompareDates.length > 0 ? availableCompareDates : [today]).map((dt) => (
                    <option key={dt} value={dt}>
                      {dt === today ? `${dt} (Today)` : dt}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        {/* Step 4: Narrow down (optional) */}
        <div className="space-y-2">
          <p className="text-xs font-extrabold text-slate-700">
            {promoViewMode === 'history' ? '4. Narrow down (optional):' : '3. Narrow down (optional):'}
          </p>
          <div className="flex flex-wrap items-end gap-2.5">
            <MultiSelectFilter
              id="promo-dept-filter"
              label="Department"
              allLabel="All Departments"
              options={compareDepartmentOptions}
              selected={compareDepts}
              onChange={setCompareDepts}
              className={FILTER_FIELD_CLASS}
            />

            <MultiSelectFilter
              id="promo-area-filter"
              label="Area"
              allLabel="All Areas"
              options={compareAreaOptions}
              selected={compareAreas}
              onChange={setCompareAreas}
              className={FILTER_FIELD_CLASS}
            />

            <div className={FILTER_SEARCH_CLASS}>
              <label htmlFor="promo-search-input" className="block text-xs font-bold text-slate-600">
                Search item
              </label>
              <div className="relative mt-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  id="promo-search-input"
                  type="search"
                  value={compareSearch}
                  onChange={(e) => setCompareSearch(e.target.value)}
                  placeholder="Code, name, or barcode..."
                  className="min-h-9 w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
                />
              </div>
            </div>

            <div className={FILTER_FIELD_CLASS}>
              <label htmlFor="promo-sort-select" className="block text-xs font-bold text-slate-600">
                Sort by
              </label>
              <select
                id="promo-sort-select"
                value={compareSortBy}
                onChange={(e) => setCompareSortBy(e.target.value as PriceCompareSortBy)}
                className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
              >
                {(Object.entries(PRICE_COMPARE_SORT_LABELS) as Array<[PriceCompareSortBy, string]>).map(
                  ([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ),
                )}
              </select>
            </div>
          </div>
        </div>

        {/* Separated Live Check action */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-3">
          <span className="text-[11px] font-medium text-slate-500">
            Want fresh promos from the live catalog?
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Items to check live"
              value={compareScope}
              onChange={(e) => setCompareScope(e.target.value as PriceComparisonScope)}
              disabled={compareRunning}
              className="min-h-8 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#C8161D] focus:outline-none disabled:opacity-60"
            >
              <option value="priority">Priority items</option>
              <option value="department">Selected departments</option>
              <option value="all">All catalog items</option>
            </select>

            {compareRunning ? (
              <button
                type="button"
                onClick={handleStopPriceComparison}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1 text-xs font-bold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRunPriceComparison()}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-[#C8161D] px-3 py-1 text-xs font-bold text-white shadow-xs hover:bg-[#a91117] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Check Live</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-200/80 pt-2.5">
          <button
            type="button"
            onClick={() => setExpandedSection(null)}
            className="inline-flex min-h-8 items-center justify-center rounded-xl bg-[#C8161D] px-5 py-1.5 text-xs font-extrabold text-white shadow-xs hover:bg-[#a91117] whitespace-nowrap shrink-0"
          >
            OK
          </button>
        </div>
      </div>
    );
  };

  const renderPriceFilters = () => (
    <div className="space-y-3.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4">
      {/* Step 1: Source */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold text-slate-700">1. Show:</span>
          <div
            className="inline-flex items-center gap-1 rounded-xl bg-slate-200/70 p-1"
            role="group"
            aria-label="Price report source"
          >
            <button
              type="button"
              onClick={() => setPriceViewMode('history')}
              className={`rounded-lg px-3 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                priceViewMode === 'history'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Saved History ({priceHistoryRecords.length})
            </button>
            <button
              type="button"
              onClick={() => setPriceViewMode('compare')}
              className={`rounded-lg px-3 py-1 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                priceViewMode === 'compare'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Latest Check ({priceCategoryCounts.price_change})
            </button>
          </div>
        </div>

        {hasActiveCompareFilters && (
          <button
            type="button"
            onClick={clearCompareFilters}
            className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-[#C8161D] hover:bg-red-50 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Clear Filters</span>
          </button>
        )}
      </div>

      {/* Step 2: Dates & Price direction */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-extrabold text-slate-700">
            {priceViewMode === 'history' ? '2. Pick Dates & Change:' : '2. Pick Check Date:'}
          </p>
          {priceViewMode === 'history' && (
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label="Quick price dates"
            >
              {(
                [
                  {label: 'All Dates', from: '', to: ''},
                  {label: 'Today', from: today, to: today},
                  {label: 'Last 7 Days', from: shiftDateStr(6), to: today},
                  {label: 'Last 30 Days', from: shiftDateStr(29), to: today},
                ] as const
              ).map((preset) => {
                const active =
                  priceFromDate === preset.from && priceToDate === preset.to && !historyDateFilter;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setHistoryDateFilter('');
                      setPriceFromDate(preset.from);
                      setPriceToDate(preset.to);
                    }}
                    className={`rounded-lg px-2 py-0.5 text-[11px] font-bold transition-colors ${
                      active
                        ? 'bg-[#0B1220] text-white'
                        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-2.5">
          {priceViewMode === 'history' ? (
            <>
              <div className={FILTER_FIELD_CLASS}>
                <label htmlFor="price-from-date" className="block text-xs font-bold text-slate-600">
                  From
                </label>
                <input
                  id="price-from-date"
                  type="date"
                  value={priceFromDate}
                  max={priceToDate || undefined}
                  onChange={(e) => {
                    setHistoryDateFilter('');
                    setPriceFromDate(e.target.value);
                  }}
                  className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                />
              </div>

              <div className={FILTER_FIELD_CLASS}>
                <label htmlFor="price-to-date" className="block text-xs font-bold text-slate-600">
                  To
                </label>
                <input
                  id="price-to-date"
                  type="date"
                  value={priceToDate}
                  min={priceFromDate || undefined}
                  onChange={(e) => {
                    setHistoryDateFilter('');
                    setPriceToDate(e.target.value);
                  }}
                  className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                />
              </div>

              <div className={FILTER_FIELD_CLASS}>
                <label
                  htmlFor="price-change-type"
                  className="block text-xs font-bold text-slate-600"
                >
                  Change
                </label>
                <select
                  id="price-change-type"
                  value={priceChangeFilter}
                  onChange={(e) =>
                    setPriceChangeFilter(e.target.value as 'all' | 'increase' | 'reduction')
                  }
                  className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                >
                  <option value="all">All changes</option>
                  <option value="increase">Price went UP</option>
                  <option value="reduction">Price went DOWN</option>
                </select>
              </div>
            </>
          ) : (
            <div className={FILTER_FIELD_CLASS}>
              <label htmlFor="price-date-select" className="block text-xs font-bold text-slate-600">
                Check Date
              </label>
              <select
                id="price-date-select"
                value={compareDate}
                onChange={(e) => {
                  hasPickedCompareDateRef.current = true;
                  setCompareDate(e.target.value);
                }}
                className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
              >
                {(availableCompareDates.length > 0 ? availableCompareDates : [today]).map((dt) => (
                  <option key={dt} value={dt}>
                    {dt === today ? `${dt} (Today)` : dt}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Step 3: Narrow down (optional) */}
      <div className="space-y-2">
        <p className="text-xs font-extrabold text-slate-700">3. Narrow down (optional):</p>
        <div className="flex flex-wrap items-end gap-2.5">
          <MultiSelectFilter
            id="price-dept-filter"
            label="Department"
            allLabel="All Departments"
            options={compareDepartmentOptions}
            selected={compareDepts}
            onChange={setCompareDepts}
            className={FILTER_FIELD_CLASS}
          />

          <MultiSelectFilter
            id="price-area-filter"
            label="Area"
            allLabel="All Areas"
            options={compareAreaOptions}
            selected={compareAreas}
            onChange={setCompareAreas}
            className={FILTER_FIELD_CLASS}
          />

          <div className={FILTER_SEARCH_CLASS}>
            <label htmlFor="price-search-input" className="block text-xs font-bold text-slate-600">
              Search item
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                id="price-search-input"
                type="search"
                value={compareSearch}
                onChange={(e) => setCompareSearch(e.target.value)}
                placeholder="Code, name, or barcode..."
                className="min-h-9 w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none"
              />
            </div>
          </div>

          <div className={FILTER_FIELD_CLASS}>
            <label htmlFor="price-sort-select" className="block text-xs font-bold text-slate-600">
              Sort by
            </label>
            <select
              id="price-sort-select"
              value={compareSortBy}
              onChange={(e) => setCompareSortBy(e.target.value as PriceCompareSortBy)}
              className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
            >
              {(Object.entries(PRICE_COMPARE_SORT_LABELS) as Array<[PriceCompareSortBy, string]>).map(
                ([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>
      </div>

      {/* Separated Live Check action */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-3">
        <span className="text-[11px] font-medium text-slate-500">
          Want fresh prices from the live catalog?
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Items to check live"
            value={compareScope}
            onChange={(e) => setCompareScope(e.target.value as PriceComparisonScope)}
            disabled={compareRunning}
            className="min-h-8 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#C8161D] focus:outline-none disabled:opacity-60"
          >
            <option value="priority">Priority items</option>
            <option value="department">Selected departments</option>
            <option value="all">All catalog items</option>
          </select>

          {compareRunning ? (
            <button
              type="button"
              onClick={handleStopPriceComparison}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1 text-xs font-bold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Square className="h-3.5 w-3.5" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRunPriceComparison()}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-[#C8161D] px-3 py-1 text-xs font-bold text-white shadow-xs hover:bg-[#a91117] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Check Live</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex justify-end border-t border-slate-200/80 pt-2.5">
        <button
          type="button"
          onClick={() => setExpandedSection(null)}
          className="inline-flex min-h-8 items-center justify-center rounded-xl bg-[#C8161D] px-5 py-1.5 text-xs font-extrabold text-white shadow-xs hover:bg-[#a91117] whitespace-nowrap shrink-0"
        >
          OK
        </button>
      </div>
    </div>
  );

  const renderActiveSummary = () => {
    if (activeCategory === 'receipts') {
      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-[11px] font-bold text-slate-500">Total Entries</p>
              <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
                {receiptFiltered.length.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-[11px] font-bold text-slate-500">Unique Items</p>
              <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
                {itemDateBreakdown.length.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-[11px] font-bold text-slate-500">Total Cartons</p>
              <p className="font-mono text-lg font-extrabold text-[#0B63B8] tabular-nums">
                {safeNum(receiptTotalCartons).toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-[11px] font-bold text-slate-500">Total Quantity</p>
              <p className="font-mono text-lg font-extrabold text-[#0F8A4B] tabular-nums">
                {safeNum(receiptTotalQty).toLocaleString()}
              </p>
            </div>
          </div>

          {storeDepartmentActivities.length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-extrabold text-slate-600 uppercase">
                Store &amp; Department Activity
              </h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {storeDepartmentActivities.map((act) => (
                  <div
                    key={`${act.storeBranch}-${act.department}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-bold text-slate-900">{act.department}</p>
                      <p className="truncate text-xs text-slate-500">
                        {act.storeBranch} · Last {act.lastReceivedDate}
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono tabular-nums">
                      <p className="font-extrabold text-[#0B1220]">
                        {act.totalCartons} ctn · Qty {act.totalQty ?? act.totalCartons}
                      </p>
                      <p className="text-xs text-slate-500">{act.receiptCount} entries</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }

    if (activeCategory === 'expiry') {
      if (expirySource === 'register') {
        return (
          <div className="flex flex-wrap items-stretch gap-2.5">
            <div className="min-w-[130px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-xs font-semibold text-slate-500">Matching Lots</p>
              <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
                {(regData?.summary?.matchingRecords ?? 0).toLocaleString()}
              </p>
            </div>
            <div className="min-w-[130px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-xs font-semibold text-slate-500">Balance Qty</p>
              <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
                {(regData?.summary?.totalQty ?? 0).toLocaleString(undefined, {
                  maximumFractionDigits: 2,
                })}
              </p>
            </div>
            <div className="min-w-[150px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <p className="text-xs font-semibold text-slate-500">Value of Goods</p>
              <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
                GH₵{' '}
                {(regData?.summary?.totalValue ?? 0).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => applyExpiryPreset('expired')}
              className="min-w-[150px] flex-1 rounded-xl border border-red-200 bg-[#FFF5F5] px-3 py-2.5 text-left transition-opacity hover:opacity-85"
            >
              <p className="text-xs font-bold text-[#C8161D]">
                Expired ({(regData?.summary?.expiredCount ?? 0).toLocaleString()})
              </p>
              <p className="font-mono text-lg font-extrabold text-[#C8161D] tabular-nums">
                GH₵{' '}
                {(regData?.summary?.expiredValue ?? 0).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </p>
            </button>
            <button
              type="button"
              onClick={() => applyExpiryPreset('30days')}
              className="min-w-[160px] flex-1 rounded-xl border border-amber-200 bg-[#FFF9E6] px-3 py-2.5 text-left transition-opacity hover:opacity-85"
            >
              <p className="text-xs font-bold text-[#B45309]">
                Close ≤30 days ({(regData?.summary?.expiring30DaysCount ?? 0).toLocaleString()})
              </p>
              <p className="font-mono text-lg font-extrabold text-[#D97706] tabular-nums">
                GH₵{' '}
                {(regData?.summary?.expiring30DaysValue ?? 0).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </p>
            </button>
          </div>
        );
      }

      return (
        <div className="flex flex-wrap items-stretch gap-2.5">
          <div className="min-w-[120px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
            <p className="text-xs font-semibold text-slate-500">Matching Entries</p>
            <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
              {expirySummary.batches}
            </p>
          </div>
          <div className="min-w-[120px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
            <p className="text-xs font-semibold text-slate-500">Total Cartons</p>
            <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
              {expirySummary.totalCartons}
            </p>
          </div>
          <div className="min-w-[120px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
            <p className="text-xs font-semibold text-slate-500">Total Qty</p>
            <p className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
              {expirySummary.totalQty}
            </p>
          </div>
          <button
            type="button"
            onClick={() => applyExpiryPreset('expired')}
            className="min-w-[130px] flex-1 rounded-xl border border-red-200 bg-[#FFF5F5] px-3 py-2.5 text-left transition-opacity hover:opacity-85"
          >
            <p className="text-xs font-bold text-[#C8161D]">Expired Qty</p>
            <p className="font-mono text-lg font-extrabold text-[#C8161D] tabular-nums">
              {expirySummary.expiredQty}
            </p>
          </button>
          <button
            type="button"
            onClick={() => applyExpiryPreset('30days')}
            className="min-w-[160px] flex-1 rounded-xl border border-amber-200 bg-[#FFF9E6] px-3 py-2.5 text-left transition-opacity hover:opacity-85"
          >
            <p className="text-xs font-bold text-[#B45309]">Close to Expiry (≤30d)</p>
            <p className="font-mono text-lg font-extrabold text-[#D97706] tabular-nums">
              {expirySummary.closeQty}
            </p>
          </button>
        </div>
      );
    }

    if (activeCategory === 'promo') {
      if (promoViewMode === 'history') {
        return (
          <div
            aria-label="Promo status summary"
            className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
          >
            {(
              [
                {
                  id: 'all',
                  label: 'All Promos',
                  count: promoHistoryStatusCounts.total,
                  selected:
                    !endedTodayOnly &&
                    !endedFromDate &&
                    !endedToDate &&
                    promoStatusFilter === 'all' &&
                    promoReasonFilter === 'all',
                  accentBorder: 'border-slate-900',
                  accentBg: 'bg-slate-100',
                  accentText: 'text-[#0B1220]',
                  onClick: () => {
                    setEndedTodayOnly(false);
                    setEndedFromDate('');
                    setEndedToDate('');
                    setPromoStatusFilter('all');
                    setPromoReasonFilter('all');
                  },
                },
                {
                  id: 'Active',
                  label: 'Current / Active',
                  count: promoHistoryStatusCounts.active,
                  selected:
                    !endedTodayOnly &&
                    !endedFromDate &&
                    !endedToDate &&
                    promoStatusFilter === 'Active',
                  accentBorder: 'border-[#0F8A4B]',
                  accentBg: 'bg-[#ECF9F1]',
                  accentText: 'text-[#0F8A4B]',
                  onClick: () => {
                    setEndedTodayOnly(false);
                    setEndedFromDate('');
                    setEndedToDate('');
                    setPromoStatusFilter('Active');
                  },
                },
                {
                  id: 'Upcoming',
                  label: 'Upcoming',
                  count: promoHistoryStatusCounts.upcoming,
                  selected:
                    !endedTodayOnly &&
                    !endedFromDate &&
                    !endedToDate &&
                    promoStatusFilter === 'Upcoming',
                  accentBorder: 'border-[#0B63B8]',
                  accentBg: 'bg-[#EEF6FF]',
                  accentText: 'text-[#0B63B8]',
                  onClick: () => {
                    setEndedTodayOnly(false);
                    setEndedFromDate('');
                    setEndedToDate('');
                    setPromoStatusFilter('Upcoming');
                  },
                },
                {
                  id: 'price_changed',
                  label: 'Promo Price Chg',
                  count: promoHistoryStatusCounts.priceChanged,
                  selected: promoReasonFilter === 'price_changed' && !endedTodayOnly,
                  accentBorder: 'border-[#D97706]',
                  accentBg: 'bg-[#FFF9E6]',
                  accentText: 'text-[#B45309]',
                  onClick: () => {
                    setEndedTodayOnly(false);
                    setEndedFromDate('');
                    setEndedToDate('');
                    setPromoStatusFilter('all');
                    setPromoReasonFilter('price_changed');
                  },
                },
                {
                  id: 'ended_today',
                  label: 'Ended Today',
                  count: promoHistoryStatusCounts.endedToday,
                  selected: endedTodayOnly,
                  accentBorder: 'border-[#C8161D]',
                  accentBg: 'bg-[#FFF5F5]',
                  accentText: 'text-[#C8161D]',
                  onClick: () => {
                    setEndedTodayOnly(true);
                    setEndedFromDate('');
                    setEndedToDate('');
                    setPromoStatusFilter('Ended');
                    setPromoReasonFilter('all');
                  },
                },
                {
                  id: 'Ended',
                  label: formatPromoStatusDisplay('Ended'),
                  count: promoHistoryStatusCounts.ended,
                  selected:
                    !endedTodayOnly &&
                    (promoStatusFilter === 'Ended' ||
                      Boolean(endedFromDate) ||
                      Boolean(endedToDate)),
                  accentBorder: 'border-[#C8161D]',
                  accentBg: 'bg-[#FFF5F5]',
                  accentText: 'text-[#C8161D]',
                  onClick: () => {
                    setEndedTodayOnly(false);
                    setPromoStatusFilter('Ended');
                    setPromoReasonFilter('all');
                  },
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors ${
                  item.selected
                    ? `${item.accentBorder} ${item.accentBg}`
                    : 'border-slate-200 bg-slate-50/70 hover:bg-white'
                }`}
              >
                <span
                  className={`truncate text-[11px] font-extrabold ${
                    item.selected ? item.accentText : 'text-slate-700'
                  }`}
                >
                  {item.label}
                </span>
                <span className="font-mono text-base font-extrabold text-[#0B1220] tabular-nums">
                  {item.count.toLocaleString()}
                </span>
              </button>
            ))}
          </div>
        );
      }

      return (
        <div
          aria-label="Promo report types"
          className="flex flex-wrap items-stretch gap-2.5"
        >
          {(
            [
              {
                id: 'promo_change',
                accentBorder: 'border-[#D97706]',
                accentBg: 'bg-[#FFF9E6]',
                accentText: 'text-[#B45309]',
                Icon: Tag,
              },
              {
                id: 'new_promo',
                accentBorder: 'border-[#0F8A4B]',
                accentBg: 'bg-[#ECF9F1]',
                accentText: 'text-[#0F8A4B]',
                Icon: ArrowDownRight,
              },
              {
                id: 'ended_promo',
                accentBorder: 'border-[#C8161D]',
                accentBg: 'bg-[#FFF5F5]',
                accentText: 'text-[#C8161D]',
                Icon: AlertTriangle,
              },
            ] as const
          ).map(({id, accentBorder, accentBg, accentText, Icon}) => {
            const meta = PRICE_REPORT_META[id];
            const isSelected = promoReportKind === id;
            const count = priceCategoryCounts[id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => setPromoReportKind(id)}
                className={`flex min-w-[200px] flex-1 basis-[220px] items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                  isSelected
                    ? `${accentBorder} ${accentBg} shadow-xs ring-1 ring-inset ring-current/10`
                    : 'border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-white'
                }`}
              >
                <div className="min-w-0">
                  <span
                    className={`block truncate text-xs font-extrabold ${
                      isSelected ? accentText : 'text-slate-800'
                    }`}
                  >
                    {meta.title}
                  </span>
                  <span className="block truncate text-[11px] text-slate-500">
                    {meta.description}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="font-mono text-lg font-extrabold text-[#0B1220] tabular-nums">
                    {safeNum(count).toLocaleString()}
                  </span>
                  <Icon className={`h-4 w-4 ${accentText}`} />
                </div>
              </button>
            );
          })}
        </div>
      );
    }

    // Price Summary
    return (
      <div className="space-y-3">
        <div
          aria-label="Price change summary"
          className="flex flex-wrap items-stretch gap-2.5"
        >
          {(
            [
              {
                id: 'all' as const,
                label: 'All Price Changes',
                value: safeNum(priceHistorySummary.total).toLocaleString(),
                activeClass: 'border-slate-900 bg-slate-100 text-[#0B1220]',
                labelClass: 'text-slate-700',
              },
              {
                id: 'increase' as const,
                label: 'Price Increases',
                value: safeNum(priceHistorySummary.increases).toLocaleString(),
                activeClass: 'border-[#C8161D] bg-[#FFF5F5] text-[#C8161D]',
                labelClass: 'text-[#C8161D]',
              },
              {
                id: 'reduction' as const,
                label: 'Price Reductions',
                value: safeNum(priceHistorySummary.reductions).toLocaleString(),
                activeClass: 'border-[#0F8A4B] bg-[#ECF9F1] text-[#0F8A4B]',
                labelClass: 'text-[#0F8A4B]',
              },
            ]
          ).map((item) => {
            const selected = priceViewMode === 'history' && priceChangeFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setPriceViewMode('history');
                  setPriceChangeFilter(item.id);
                }}
                className={`flex min-w-[140px] flex-1 basis-[155px] items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors ${
                  selected
                    ? item.activeClass
                    : 'border-slate-200 bg-slate-50/70 hover:bg-white'
                }`}
              >
                <span className={`text-xs font-extrabold ${selected ? '' : item.labelClass}`}>
                  {item.label}
                </span>
                <span className="font-mono text-base font-extrabold text-[#0B1220] tabular-nums">
                  {item.value}
                </span>
              </button>
            );
          })}
          <div className="flex min-w-[140px] flex-1 basis-[155px] items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <span className="text-xs font-extrabold text-slate-600">Net Diff</span>
            <span
              className={`font-mono text-base font-extrabold tabular-nums ${
                priceHistorySummary.netDiff > 0
                  ? 'text-[#C8161D]'
                  : priceHistorySummary.netDiff < 0
                    ? 'text-[#0F8A4B]'
                    : 'text-[#0B1220]'
              }`}
            >
              {safeNum(priceHistorySummary.netDiff) > 0 ? '+' : ''}
              GH₵ {safeNum(priceHistorySummary.netDiff).toFixed(2)}
            </span>
          </div>
        </div>

        {compareSummary &&
          (compareRunning || compareSummary.totalTargetCount > 0 || compareSummary.syncRef) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800">
                  {compareRunning
                    ? 'Syncing live source against latest DB baseline & updating records...'
                    : compareSummary.status === 'completed'
                      ? 'Baseline sync & automatic DB update completed'
                      : 'Latest sync & comparison snapshot'}
                </span>
                <span className="font-mono text-[11px] font-bold text-slate-600 tabular-nums">
                  {compareSummary.syncRef ? `${compareSummary.syncRef} · ` : ''}
                  {compareSummary.lastRunAt
                    ? `Updated ${compareSummary.lastRunAt.slice(11, 16)} GMT`
                    : ''}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 border-t border-slate-200/70 pt-2 sm:grid-cols-5 lg:grid-cols-9">
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Scanned</span>
                  <span className="font-mono text-xs font-extrabold text-[#0B1220] tabular-nums">
                    {safeNum(compareSummary.comparedCount).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Price Chg</span>
                  <span className="font-mono text-xs font-extrabold text-[#C8161D] tabular-nums">
                    {safeNum(compareSummary.priceChangeCount).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Promo Price</span>
                  <span className="font-mono text-xs font-extrabold text-[#B45309] tabular-nums">
                    {safeNum(compareSummary.promoChangeCount).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">New Promos</span>
                  <span className="font-mono text-xs font-extrabold text-[#0F8A4B] tabular-nums">
                    {safeNum(compareSummary.newPromoCount).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Promo Upd</span>
                  <span className="font-mono text-xs font-extrabold text-[#0B63B8] tabular-nums">
                    {safeNum(compareSummary.promoUpdatedCount).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Ended</span>
                  <span className="font-mono text-xs font-extrabold text-[#C8161D] tabular-nums">
                    {safeNum(compareSummary.endedPromoCount).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">DB Updated</span>
                  <span className="font-mono text-xs font-extrabold text-[#1A73E8] tabular-nums">
                    {(compareSummary.updatedProductsCount ?? 0).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Attention</span>
                  <span
                    className={`font-mono text-xs font-extrabold tabular-nums ${
                      (compareSummary.attentionCount ?? 0) > 0
                        ? 'text-[#B45309]'
                        : 'text-slate-700'
                    }`}
                  >
                    {(compareSummary.attentionCount ?? 0).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500">Failed</span>
                  <span
                    className={`font-mono text-xs font-extrabold tabular-nums ${
                      (compareSummary.failedCount ?? 0) > 0 ? 'text-[#C8161D]' : 'text-slate-700'
                    }`}
                  >
                    {(compareSummary.failedCount ?? 0).toLocaleString()}
                  </span>
                </div>
              </div>
              {compareSummary.attentionItems && compareSummary.attentionItems.length > 0 && (
                <p className="mt-2 border-t border-amber-200/80 pt-1.5 text-[11px] font-semibold text-amber-800">
                  Attention required:{' '}
                  {compareSummary.attentionItems
                    .slice(0, 5)
                    .map((a) => `${a.itemCode} (${a.reason})`)
                    .join(' · ')}
                </p>
              )}
              {compareRunning && compareSummary.totalTargetCount > 0 && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-[#C8161D] transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (compareSummary.comparedCount / compareSummary.totalTargetCount) * 100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}
      </div>
    );
  };

  const renderActivePreview = () => {
    if (activeCategory === 'price') {
      return priceViewMode === 'history' ? renderPriceHistoryTable() : renderCompareTable();
    }

    if (activeCategory === 'promo') {
      return promoViewMode === 'history' ? renderPromoHistoryTable() : renderCompareTable();
    }

    if (activeCategory === 'expiry') {
      if (expirySource === 'register') {
        return (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            {regLoading && !regData ? (
              <p className="py-10 text-center text-xs font-medium text-slate-500">
                Loading Item Expiry Register...
              </p>
            ) : !regData || (regData?.records ?? []).length === 0 ? (
              <div className="px-4 py-10 text-center">
                <AlertTriangle className="mx-auto h-7 w-7 text-slate-300" />
                <p className="mt-2 text-sm font-bold text-slate-700">
                  No matching expiry register records
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Adjust Zone, Department, Group, Sub Group, or date filters above.
                </p>
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                        <th className="px-3 py-3 text-right">S/No</th>
                        <th className="px-3.5 py-3">Item Code</th>
                        <th className="px-3.5 py-3">Item Description</th>
                        <th className="px-3.5 py-3 text-right">Price</th>
                        <th className="px-3.5 py-3">Expiry Date</th>
                        <th className="px-3.5 py-3 text-right">Quantity</th>
                        <th className="px-3.5 py-3">Remark</th>
                        <th className="px-3.5 py-3">Store</th>
                        <th className="px-3.5 py-3">Zone</th>
                        <th className="px-3.5 py-3">Department</th>
                        <th className="px-3.5 py-3">Lot No.</th>
                        <th className="px-3.5 py-3 text-right">Value (GHS)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(regData?.records ?? []).map((rec, idx) => {
                        const serialNo = ((regData?.page ?? 1) - 1) * (regData?.pageSize ?? 50) + idx + 1;
                        const remark = getExpiryRemark(rec.expiryDate, today);
                        const formattedExp = formatConsistentDate(rec.expiryDate) || rec.expiryDate;
                        return (
                          <tr key={rec.id} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                              {serialNo}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-[#0B4EA2] tabular-nums">
                              {normalizeItemCodeNumber(rec.itemCode) || '—'}
                            </td>
                            <td className="max-w-xs px-3.5 py-2.5 font-semibold text-slate-900">
                              <span className="line-clamp-2">{rec.itemName}</span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                              {safeMoneyOrDash(rec.price)}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                              {formattedExp}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {safeNum(rec.balanceQty).toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </td>
                            <td className={`px-3.5 py-2.5 font-bold whitespace-nowrap ${remark.toneClass}`}>
                              {remark.label || '—'}
                            </td>
                            <td className="px-3.5 py-2.5 font-bold text-[#0B1220] whitespace-nowrap">
                              {rec.store}
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                              {rec.zone}
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-600 whitespace-nowrap">
                              {rec.department}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-700">
                              {rec.lotNo}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {safeMoneyOrDash(rec.valueOfGoods)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <ul className="divide-y divide-slate-100 md:hidden">
                  {(regData?.records ?? []).map((rec, idx) => {
                    const serialNo = ((regData?.page ?? 1) - 1) * (regData?.pageSize ?? 50) + idx + 1;
                    const remark = getExpiryRemark(rec.expiryDate, today);
                    const formattedExp = formatConsistentDate(rec.expiryDate) || rec.expiryDate;
                    return (
                      <li key={rec.id} className="px-4 py-3 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono text-[11px] font-bold text-slate-400 tabular-nums">
                              #{serialNo}
                            </span>
                            <p className="font-display text-sm font-bold text-slate-900">
                              {rec.itemName}
                            </p>
                          </div>
                          <span className={`shrink-0 font-bold whitespace-nowrap ${remark.toneClass}`}>
                            {remark.label || '—'}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                          <span className="font-mono font-extrabold text-[#0B4EA2] tabular-nums">
                            Item Code: {normalizeItemCodeNumber(rec.itemCode) || '—'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            Price {safeMoneyOrDash(rec.price)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-semibold text-slate-800">
                            Exp {formattedExp}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-bold text-slate-900 tabular-nums">
                            Qty{' '}
                            {safeNum(rec.balanceQty).toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-bold text-[#0B1220]">{rec.store}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-800">{rec.zone}</span>
                          <span aria-hidden="true">·</span>
                          <span>{rec.department}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Lot <strong className="font-mono">{rec.lotNo}</strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-bold text-slate-900 tabular-nums">
                            Val GH₵ {safeMoneyOrDash(rec.valueOfGoods)}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
                  <span className="font-mono tabular-nums">
                    Showing {((safeNum(regData.page) - 1) * safeNum(regData.pageSize) + 1).toLocaleString()}–
                    {Math.min(
                      safeNum(regData.page) * safeNum(regData.pageSize),
                      safeNum(regData.summary?.matchingRecords),
                    ).toLocaleString()}{' '}
                    of {safeNum(regData.summary?.matchingRecords).toLocaleString()} lots · Page{' '}
                    {safeNum(regData.page).toLocaleString()} of {safeNum(regData.totalPages).toLocaleString()}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={regData.page <= 1 || regLoading}
                      onClick={() => setRegPage((p) => Math.max(1, p - 1))}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>Prev</span>
                    </button>
                    <button
                      type="button"
                      disabled={regData.page >= regData.totalPages || regLoading}
                      onClick={() => setRegPage((p) => Math.min(regData.totalPages, p + 1))}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <span>Next</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        );
      }

      return (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          {isLoading ? (
            <p className="py-10 text-center text-xs font-medium text-slate-500">
              Loading expiry report...
            </p>
          ) : expiryFiltered.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <AlertTriangle className="mx-auto h-7 w-7 text-slate-300" />
              <p className="mt-2 text-sm font-bold text-slate-700">No matching expiry records</p>
              <p className="mt-1 text-xs text-slate-500">
                Adjust the store, department, or expiry date range above.
              </p>
            </div>
          ) : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                      <th className="px-3 py-3 text-right">S/No</th>
                      <th className="px-3 py-3">Item Code</th>
                      <th className="px-3 py-3">Item Description</th>
                      <th className="px-3 py-3 text-right">Price</th>
                      <th className="px-3 py-3">Expiry Date</th>
                      <th className="px-3 py-3 text-right">Quantity</th>
                      <th className="px-3 py-3">Remark</th>
                      <th className="px-3 py-3">Store</th>
                      <th className="px-3 py-3">Department</th>
                      <th className="px-3 py-3 text-right">Cartons</th>
                      <th className="px-3 py-3">Received Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {expiryFiltered.map((rec, idx) => {
                      const code = normalizeItemCodeNumber(rec.itemCode);
                      const price = code ? catalogPriceMap.get(code) : undefined;
                      const remark = getExpiryRemark(rec.expiryDate, today);
                      const cartons =
                        typeof rec.cartons === 'number' && rec.cartons > 0
                          ? rec.cartons
                          : rec.quantity;
                      return (
                        <tr key={rec.id} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-bold text-[#0B4EA2] tabular-nums">
                            {code || '—'}
                          </td>
                          <td className="max-w-xs px-3 py-2.5 font-semibold text-slate-900">
                            {rec.itemName}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                            {typeof price === 'number' && price > 0 ? price.toFixed(2) : '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono font-bold text-slate-900 tabular-nums">
                            {formatConsistentDate(rec.expiryDate) || rec.expiryDate}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                            {rec.quantity}
                          </td>
                          <td className={`px-3 py-2.5 font-bold ${remark.toneClass}`}>
                            {remark.label || '—'}
                          </td>
                          <td className="px-3 py-2.5 font-semibold text-slate-900">
                            {rec.storeBranch || assignedStore}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">
                            {rec.department || 'GENERAL'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                            {cartons}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-700 tabular-nums">
                            {formatConsistentDate(rec.receivedDate) || rec.receivedDate}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <ul className="divide-y divide-slate-100 md:hidden">
                {expiryFiltered.map((rec, idx) => {
                  const code = normalizeItemCodeNumber(rec.itemCode);
                  const price = code ? catalogPriceMap.get(code) : undefined;
                  const remark = getExpiryRemark(rec.expiryDate, today);
                  const cartons =
                    typeof rec.cartons === 'number' && rec.cartons > 0
                      ? rec.cartons
                      : rec.quantity;
                  return (
                    <li key={rec.id} className="px-4 py-3 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-display text-sm font-bold text-slate-900">
                          <span className="mr-1.5 font-mono text-xs text-slate-400">
                            #{idx + 1}
                          </span>
                          {rec.itemName}
                        </p>
                        <span className={`shrink-0 font-bold ${remark.toneClass}`}>
                          {remark.label || '—'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                        <span className="font-mono font-bold text-[#0B4EA2] tabular-nums">
                          Item Code: {code || '—'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Price:{' '}
                          <strong className="font-mono text-slate-900">
                            {typeof price === 'number' && price > 0 ? price.toFixed(2) : '—'}
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Exp:{' '}
                          <strong className="font-mono text-slate-900">
                            {formatConsistentDate(rec.expiryDate) || rec.expiryDate}
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Qty: <strong className="font-mono text-slate-900">{rec.quantity}</strong>{' '}
                          ({cartons} ctn)
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{rec.department || 'GENERAL'}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Rec:{' '}
                          <strong className="font-mono">
                            {formatConsistentDate(rec.receivedDate) || rec.receivedDate}
                          </strong>
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      );
    }

    // Stock Receipt preview — EXACT mandatory sequence: Date Received | S/No | Item Code | Item Description | ...
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {isLoading ? (
          <p className="py-10 text-center text-xs font-medium text-slate-500">
            Loading stock receipt report...
          </p>
        ) : receiptFiltered.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <Calendar className="mx-auto h-7 w-7 text-slate-300" />
            <p className="mt-2 text-sm font-bold text-slate-700">
              No stock receipts match your filter
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Try clearing the date range, department, or search filter above.
            </p>
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                    <th className="px-3 py-3">Date Received</th>
                    <th className="px-3 py-3 text-right">S/No</th>
                    <th className="px-3 py-3">Item Code</th>
                    <th className="px-3 py-3">Item Description</th>
                    <th className="px-3 py-3 text-right">Quantity Received</th>
                    <th className="px-3 py-3 text-right">Cartons</th>
                    <th className="px-3 py-3">Expiry Date</th>
                    <th className="px-3 py-3">Store</th>
                    <th className="px-3 py-3">Department</th>
                    <th className="px-3 py-3">Barcode</th>
                    <th className="px-3 py-3">Received By</th>
                    <th className="px-3 py-3">Remark</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receiptFiltered.map((rec, idx) => {
                    const code = normalizeItemCodeNumber(rec.itemCode);
                    const remark = getExpiryRemark(rec.expiryDate, today);
                    const cartons =
                      typeof rec.cartons === 'number' && rec.cartons > 0
                        ? rec.cartons
                        : rec.quantity;
                    return (
                      <tr key={rec.id} className="hover:bg-slate-50/70">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-slate-800 tabular-nums">
                          {formatConsistentDate(rec.receivedDate) || rec.receivedDate}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-[#0B4EA2] tabular-nums">
                          {code || '—'}
                        </td>
                        <td className="max-w-xs px-3 py-2.5 font-semibold text-slate-900">
                          {rec.itemName}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {rec.quantity}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {cartons}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-700 tabular-nums">
                          {formatConsistentDate(rec.expiryDate) || rec.expiryDate}
                        </td>
                        <td className="px-3 py-2.5 text-slate-700">
                          {rec.storeBranch || assignedStore || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          {rec.department || 'GENERAL'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-600 tabular-nums">
                          {rec.barcode || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          {rec.receivedByName || rec.receivedBy || '—'}
                        </td>
                        <td className={`px-3 py-2.5 font-bold ${remark.toneClass}`}>
                          {remark.label || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-slate-100 md:hidden">
              {receiptFiltered.map((rec, idx) => {
                const code = normalizeItemCodeNumber(rec.itemCode);
                const remark = getExpiryRemark(rec.expiryDate, today);
                const cartons =
                  typeof rec.cartons === 'number' && rec.cartons > 0
                    ? rec.cartons
                    : rec.quantity;
                return (
                  <li key={rec.id} className="px-4 py-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-display text-sm font-bold text-slate-900">
                        <span className="mr-1.5 font-mono text-xs text-slate-400">#{idx + 1}</span>
                        {rec.itemName}
                      </p>
                      <span className="shrink-0 font-mono text-xs font-extrabold text-[#0B63B8] tabular-nums">
                        {formatConsistentDate(rec.receivedDate) || rec.receivedDate}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                      <span className="font-mono font-bold text-[#0B4EA2] tabular-nums">
                        Item Code: {code || '—'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Qty: <strong className="font-mono text-slate-900">{rec.quantity}</strong>{' '}
                        ({cartons} ctn)
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Exp:{' '}
                        <strong className="font-mono">
                          {formatConsistentDate(rec.expiryDate) || rec.expiryDate}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{rec.storeBranch || assignedStore}</span>
                      <span aria-hidden="true">·</span>
                      <span>{rec.department || 'GENERAL'}</span>
                      {rec.barcode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">BC: {rec.barcode}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className={`font-bold ${remark.toneClass}`}>{remark.label || '—'}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    );
  };

  const isActiveLoading =
    activeCategory === 'price' || activeCategory === 'promo'
      ? compareLoading || compareRunning
      : activeCategory === 'expiry' && expirySource === 'register'
        ? regLoading
        : isLoading;

  const blueprintReportSections: Array<{
    id: 'receipts' | 'expiry' | 'promo' | 'price';
    title: string;
    description: string;
    countLabel: string;
    onSelect: () => void;
    renderFilters: () => React.JSX.Element;
  }> = [
    {
      id: 'receipts',
      title: 'Stock Receipt Report',
      description: 'Items received by store, zone, department, and date',
      countLabel: `${receiptFiltered.length.toLocaleString()} entries`,
      onSelect: () => setActiveTab('receipts'),
      renderFilters: renderStockReceiptFilters,
    },
    {
      id: 'expiry',
      title: 'Expiry Report',
      description: 'Expired and soon-to-expire stock (Company Register or Store Batches)',
      countLabel: `${(expirySource === 'register'
        ? (regData?.summary?.matchingRecords ?? 0)
        : expiryFiltered.length
      ).toLocaleString()} records`,
      onSelect: () => setActiveTab(expirySource === 'register' ? 'register' : 'expiry'),
      renderFilters: renderExpiryFilters,
    },
    {
      id: 'promo',
      title: 'Promo Reports',
      description: 'Active, upcoming, changed, and ended promotions',
      countLabel: `${(promoViewMode === 'history'
        ? filteredPromoHistoryRows.length
        : activePriceReportRows.length
      ).toLocaleString()} items`,
      onSelect: () => setActiveTab('promo'),
      renderFilters: renderPromoFilters,
    },
    {
      id: 'price',
      title: 'Price Report',
      description: 'Price increases, reductions, and live catalog comparisons',
      countLabel: `${(priceViewMode === 'history'
        ? filteredPriceHistoryRows.length
        : activePriceReportRows.length
      ).toLocaleString()} items`,
      onSelect: () => setActiveTab('price'),
      renderFilters: renderPriceFilters,
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3.5 pb-8">
      {/* REPORT CENTER HEADER */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-[#C8161D]" />
              <h2 className="font-display text-xl font-black tracking-wide text-[#0B1220] uppercase underline decoration-[#C8161D] decoration-2 underline-offset-4">
                Report Center
              </h2>
            </div>
            <p className="mt-1.5 text-xs font-medium text-slate-600">
              Choose a report below, set your filters, export in your preferred format, and check
              the summary and preview. Every report includes the{' '}
              <strong className="text-[#0B4EA2]">Item Code</strong> column (the 6-or-less digit item code number).
            </p>
            {pendingCount > 0 &&
              (activeCategory === 'receipts' ||
                (activeCategory === 'expiry' && expirySource === 'store')) && (
                <p className="mt-1 text-xs font-bold text-amber-700">
                  {pendingCount} pending offline sync
                </p>
              )}
          </div>

          <button
            type="button"
            onClick={() =>
              void (activeCategory === 'price' || activeCategory === 'promo'
                ? isOnline
                  ? handleRunPriceComparison()
                  : loadComparisonData()
                : activeCategory === 'expiry' && expirySource === 'register'
                  ? loadRegisterData()
                  : loadData())
            }
            disabled={isActiveLoading}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isActiveLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Data</span>
          </button>
        </div>
      </section>

      {regNotice && (
        <section
          className={`rounded-2xl border px-4 py-3 text-xs font-semibold ${
            regNotice.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {regNotice.text}
        </section>
      )}

      {!promoAlertsDismissed &&
        (promoDateAlerts.totalCount > 0 ||
          promoDateAlerts.endedPast7DaysCount > 0 ||
          promoDateAlerts.reducedToClearCount > 0) && (
        <section
          role="alert"
          aria-live="polite"
          className="rounded-2xl border border-amber-300 bg-amber-50/80 p-3.5 sm:p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <Bell className="mt-0.5 h-4 w-4 shrink-0 text-[var(--theme-accent)]" />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs font-extrabold text-slate-900">
                  Promo &amp; Clearance Alerts — {today}
                </p>

                {promoDateAlerts.startingCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-white/90 px-3 py-2">
                    <div className="min-w-0 text-xs text-slate-800">
                      <span className="font-extrabold text-[#0F8A4B]">
                        Starting Today ({promoDateAlerts.startingCount}):
                      </span>{' '}
                      <span className="text-slate-600">
                        {promoDateAlerts.startingToday
                          .slice(0, 3)
                          .map((r) => r.itemName)
                          .join(', ')}
                        {promoDateAlerts.startingCount > 3
                          ? ` +${promoDateAlerts.startingCount - 3} more`
                          : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('promo');
                        setPromoViewMode('history');
                        setHistoryDateFilter('');
                        setPromoFromDate('');
                        setPromoToDate('');
                        setEndedFromDate('');
                        setEndedToDate('');
                        setEndedTodayOnly(false);
                        setPromoStatusFilter('all');
                        setPromoReasonFilter('all');
                        setPromoAlertDateFilter('starting_today');
                      }}
                      className="rounded-lg bg-[#0F8A4B] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0b703c] whitespace-nowrap shrink-0"
                    >
                      View Starting
                    </button>
                  </div>
                )}

                {promoDateAlerts.endingCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-white/90 px-3 py-2">
                    <div className="min-w-0 text-xs text-slate-800">
                      <span className="font-extrabold text-[#C8161D]">
                        Ending / Ended (3-Day Alert · {promoDateAlerts.endingCount}):
                      </span>{' '}
                      <span className="text-slate-600">
                        {promoDateAlerts.endingToday
                          .slice(0, 3)
                          .map((r) => r.itemName)
                          .join(', ')}
                        {promoDateAlerts.endingCount > 3
                          ? ` +${promoDateAlerts.endingCount - 3} more`
                          : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('promo');
                        setPromoViewMode('history');
                        setHistoryDateFilter('');
                        setPromoFromDate('');
                        setPromoToDate('');
                        setEndedFromDate('');
                        setEndedToDate('');
                        setEndedTodayOnly(false);
                        setPromoStatusFilter('all');
                        setPromoReasonFilter('all');
                        setPromoAlertDateFilter('ending_today');
                      }}
                      className="rounded-lg bg-[#C8161D] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#a91117] whitespace-nowrap shrink-0"
                    >
                      View 3-Day Alert
                    </button>
                  </div>
                )}

                {promoDateAlerts.endedPast7DaysCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-white/90 px-3 py-2">
                    <div className="min-w-0 text-xs text-slate-800">
                      <span className="font-extrabold text-rose-700">
                        Ended in Past 7 Days ({promoDateAlerts.endedPast7DaysCount}):
                      </span>{' '}
                      <span className="text-slate-600">
                        Full 7-day ended promotion history ready for review or export.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('promo');
                        setPromoViewMode('history');
                        setHistoryDateFilter('');
                        setPromoFromDate('');
                        setPromoToDate('');
                        setEndedFromDate('');
                        setEndedToDate('');
                        setEndedTodayOnly(false);
                        setPromoStatusFilter('all');
                        setPromoReasonFilter('all');
                        setPromoAlertDateFilter('ended_past_7_days');
                      }}
                      className="rounded-lg bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-800 whitespace-nowrap shrink-0"
                    >
                      Past 7 Days
                    </button>
                  </div>
                )}

                {promoDateAlerts.reducedToClearCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-white/95 px-3 py-2">
                    <div className="min-w-0 text-xs text-slate-800">
                      <span className="font-extrabold text-amber-800">
                        Reduced to Clear ({promoDateAlerts.reducedToClearCount}):
                      </span>{' '}
                      <span className="text-slate-700">
                        {(() => {
                          const first = promoDateAlerts.reducedToClear[0];
                          const info = getReductionResumeInfo({
                            promoEndDate: first?.promoEndDate,
                            normalPrice: first?.normalPrice,
                            todayStr: today,
                          });
                          return `${first?.itemName} — ${info.message}`;
                        })()}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('promo');
                        setPromoViewMode('history');
                        setHistoryDateFilter('');
                        setPromoFromDate('');
                        setPromoToDate('');
                        setEndedFromDate('');
                        setEndedToDate('');
                        setEndedTodayOnly(false);
                        setPromoStatusFilter('all');
                        setPromoReasonFilter('all');
                        setPromoAlertDateFilter('reduced_to_clear');
                      }}
                      className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-700 whitespace-nowrap shrink-0"
                    >
                      View Reduced
                    </button>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPromoAlertsDismissed(true)}
              aria-label="Dismiss promo date alerts"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-amber-900 hover:bg-amber-200/60"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* Interactive Next-Filter Guide & Main Department Grouping Bar */}
      <section className="rounded-2xl border border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-extrabold tracking-wide text-[var(--theme-accent-ink)] uppercase">
              Guided Filter Suggestion
            </p>
            <p className="mt-0.5 text-xs font-semibold text-slate-800">
              {activeCategory === 'promo'
                ? promoAlertDateFilter === 'none' &&
                  promoStatusFilter === 'all' &&
                  promoReasonFilter === 'all' &&
                  !endedTodayOnly
                  ? 'Next step: Choose a promo filter such as Ended Past 7 Days, Ending/Ended (3d), or Reduced to Clear.'
                  : compareDepts.length === 0
                    ? 'Next step: Narrow by Main Department (for example SUPERMARKET) to group matching items.'
                    : 'Ready: Export grouped results below or pick a specific Department Area.'
                : activeCategory === 'expiry'
                  ? expiryPreset === 'all'
                    ? 'Next step: Select an urgency window (Expired, 7 Days, or 30 Days) to focus your expiry report.'
                    : selectedDepartments.length === 0
                      ? 'Next step: Filter by Main Department (e.g. SUPERMARKET) to assign follow-up.'
                      : 'Ready: Group by Main Department and export PDF or Excel.'
                  : activeCategory === 'receipts'
                    ? !receivedFrom && !receivedTo
                      ? 'Next step: Pick a receipt date range or filter by Main Department.'
                      : selectedDepartments.length === 0
                        ? 'Next step: Choose a Main Department (e.g. SUPERMARKET) to organize deliveries.'
                        : 'Ready: Download your grouped Stock Receipt report.'
                    : !priceFromDate && !priceToDate && priceChangeFilter === 'all'
                      ? 'Next step: Choose Price Increases, Price Reductions, or a date range.'
                      : compareDepts.length === 0
                        ? 'Next step: Filter by Main Department (e.g. SUPERMARKET).'
                        : 'Ready: Export your grouped Price Change report.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setGroupByMainDept((prev) => !prev)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
              groupByMainDept
                ? 'theme-accent-btn'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {groupByMainDept ? 'Grouped by Main Dept: ON' : 'Group by Main Dept: OFF'}
          </button>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {activeCategory === 'promo' &&
            promoAlertDateFilter === 'none' &&
            promoStatusFilter === 'all' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPromoViewMode('history');
                    setPromoAlertDateFilter('ended_past_7_days');
                    setExpandedSection('promo');
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
                >
                  Ended Past 7 Days ({promoDateAlerts.endedPast7DaysCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPromoViewMode('history');
                    setPromoAlertDateFilter('reduced_to_clear');
                    setExpandedSection('promo');
                  }}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-50"
                >
                  Reduced to Clear ({promoDateAlerts.reducedToClearCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPromoViewMode('history');
                    setPromoAlertDateFilter('ending_today');
                    setExpandedSection('promo');
                  }}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-bold text-[#C8161D] hover:bg-red-50"
                >
                  Ending/Ended 3d ({promoDateAlerts.endingCount})
                </button>
              </>
            )}
          {activeCategory === 'expiry' && expiryPreset === 'all' && (
            <>
              <button
                type="button"
                onClick={() => {
                  applyExpiryPreset('expired');
                  setExpandedSection('expiry');
                }}
                className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-bold text-[#C8161D] hover:bg-red-50"
              >
                Expired Only
              </button>
              <button
                type="button"
                onClick={() => {
                  applyExpiryPreset('7days');
                  setExpandedSection('expiry');
                }}
                className="rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-50"
              >
                Expiring in 7 Days
              </button>
              <button
                type="button"
                onClick={() => {
                  applyExpiryPreset('30days');
                  setExpandedSection('expiry');
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
              >
                Expiring in 30 Days
              </button>
            </>
          )}
          {(activeCategory === 'promo' || activeCategory === 'price') &&
            compareDepts.length === 0 && (
              <button
                type="button"
                onClick={() => {
                  setCompareDepts(['SUPERMARKET']);
                  setExpandedSection(activeCategory);
                }}
                className="rounded-lg border border-[var(--theme-accent-border)] bg-white px-2.5 py-1 text-[11px] font-bold text-[var(--theme-accent-ink)] hover:bg-slate-50"
              >
                + SUPERMARKET
              </button>
            )}
          {(activeCategory === 'receipts' || activeCategory === 'expiry') &&
            selectedDepartments.length === 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedDepartments(['SUPERMARKET']);
                  setExpandedSection(activeCategory);
                }}
                className="rounded-lg border border-[var(--theme-accent-border)] bg-white px-2.5 py-1 text-[11px] font-bold text-[var(--theme-accent-ink)] hover:bg-slate-50"
              >
                + SUPERMARKET
              </button>
            )}
          {activeCategory === 'price' && priceChangeFilter === 'all' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setPriceChangeFilter('increase');
                  setExpandedSection('price');
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
              >
                Price Increases
              </button>
              <button
                type="button"
                onClick={() => {
                  setPriceChangeFilter('reduction');
                  setExpandedSection('price');
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
              >
                Price Reductions
              </button>
            </>
          )}
        </div>
      </section>

      {/* 1. Stock Receipt Report -> Filters
          2. Expiry Report        -> Filters
          3. Promo Reports        -> Filters
          4. Price Report         -> Filters */}
      {blueprintReportSections.map((section) => {
        const isSelected = activeCategory === section.id;
        const isExpanded = expandedSection === section.id;
        return (
          <section
            key={section.id}
            className={`rounded-2xl border bg-white transition-colors ${
              isSelected
                ? 'border-[#C8161D]/50 shadow-xs ring-1 ring-[#C8161D]/10'
                : 'border-slate-200 hover:border-slate-300'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                section.onSelect();
                setExpandedSection((prev) => (prev === section.id ? null : section.id));
              }}
              aria-expanded={isExpanded}
              className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left sm:px-5"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    className={`font-display text-base font-extrabold sm:text-lg ${
                      isSelected ? 'text-[#C8161D]' : 'text-[#0B1220]'
                    }`}
                  >
                    {section.title}
                  </h3>
                  {isSelected && (
                    <span className="rounded-md bg-[#C8161D]/10 px-2 py-0.5 text-[10px] font-extrabold tracking-wide text-[#C8161D] uppercase">
                      Active
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">{section.description}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                <span className="hidden font-mono text-xs font-bold text-slate-700 tabular-nums sm:inline">
                  {section.countLabel}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold ${
                    isExpanded
                      ? 'border-[#C8161D]/30 bg-red-50 text-[#C8161D]'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  <span>Filters</span>
                  {isExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </span>
              </div>
            </button>

            {isExpanded && <div className="px-4 pb-4 sm:px-5 sm:pb-5">{section.renderFilters()}</div>}
          </section>
        );
      })}

      {/* 5. Export Filter Reports (PDF, XLSX, XLS, ODS, CSV) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-display text-base font-extrabold text-[#0B1220] sm:text-lg">
              Export Filter Reports
            </h3>
            <p className="text-xs text-slate-500">
              Download <strong className="text-slate-800">{activeReportMeta.title}</strong> (
              {activeReportMeta.count.toLocaleString()} matching rows, includes{' '}
              <strong className="text-[#0B4EA2]">Item Code</strong> column)
            </p>
          </div>

          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Export report files"
          >
            <button
              type="button"
              onClick={() => void exportReport('pdf')}
              disabled={isExportDisabled}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#C8161D] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#a91117] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'pdf' ? 'Exporting...' : 'PDF'}</span>
            </button>
            <button
              type="button"
              onClick={() => void exportReport('xlsx')}
              disabled={isExportDisabled}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#0F8A4B] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#0b703c] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'xlsx' ? 'Exporting...' : 'XLSX'}</span>
            </button>
            <button
              type="button"
              onClick={() => void exportReport('xls')}
              disabled={isExportDisabled}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#0B63B8] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#094f95] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'xls' ? 'Exporting...' : 'XLS'}</span>
            </button>
            <button
              type="button"
              onClick={() => void exportReport('ods')}
              disabled={isExportDisabled}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#6D28D9] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#5b21b6] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'ods' ? 'Exporting...' : 'ODS'}</span>
            </button>
            <button
              type="button"
              onClick={() => void exportReport('csv')}
              disabled={isExportDisabled}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#0B1220] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'csv' ? 'Exporting...' : 'CSV'}</span>
            </button>
          </div>
        </div>

        {/* Save Location Selector */}
        <div className="mt-3 flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="report-save-location"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700"
            >
              {saveMode === 'share' ? (
                <Share2 className="h-3.5 w-3.5 text-[#0B63B8]" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 text-[#0F8A4B]" />
              )}
              <span>Save location:</span>
            </label>
            <select
              id="report-save-location"
              value={saveMode}
              onChange={(e) => void handleSaveModeChange(e.target.value as ReportSaveMode)}
              className="min-h-8 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#0B63B8] focus:bg-white focus:outline-none"
            >
              {saveLocationCaps.saveFilePicker && (
                <option value="prompt">Ask where to save (Save As…)</option>
              )}
              {saveLocationCaps.directoryPicker && (
                <option value="folder">
                  {savedFolderName ? `Saved folder: ${savedFolderName}` : 'Saved folder (choose once)'}
                </option>
              )}
              {saveLocationCaps.fileShare && (
                <option value="share">Share / Save to device app</option>
              )}
              <option value="default">Browser Downloads folder</option>
            </select>

            {saveLocationCaps.directoryPicker && (
              <button
                type="button"
                onClick={() => void handlePickReportFolder()}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[#0F8A4B]" />
                <span>{savedFolderName ? 'Change Folder' : 'Choose Folder'}</span>
              </button>
            )}

            {savedFolderName && saveMode === 'folder' && (
              <button
                type="button"
                onClick={() => void handleClearReportFolder()}
                className="inline-flex min-h-8 items-center rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 whitespace-nowrap shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          <p className="text-[11px] text-slate-500">
            {saveMode === 'folder' && savedFolderName
              ? `Exports save directly into "${savedFolderName}".`
              : saveMode === 'prompt'
                ? 'Choose a folder and filename each time you export.'
                : saveMode === 'share'
                  ? 'Opens your device share menu so you can save to Files, Drive, or any app.'
                  : saveLocationCaps.saveFilePicker
                    ? 'Saves straight to your browser Downloads folder.'
                    : 'Saves to your browser Downloads folder. To always pick a folder, enable "Ask where to save" in your browser download settings.'}
          </p>
        </div>

        {exportSaveNotice && (
          <p
            role="status"
            className={`mt-2.5 rounded-xl border px-3 py-2 text-xs font-semibold ${
              exportSaveNotice.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-[#C8161D]'
            }`}
          >
            {exportSaveNotice.text}
          </p>
        )}
      </section>

      {/* 6. Report Summary */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div>
            <h3 className="font-display text-base font-extrabold text-[#0B1220] sm:text-lg">
              Report Summary
            </h3>
            <p className="text-xs text-slate-500">
              {activeReportMeta.title} · {activeReportMeta.subtitle}
            </p>
          </div>
          <span className="font-mono text-xs font-bold text-slate-600 tabular-nums">
            {activeReportMeta.count.toLocaleString()} matching rows
          </span>
        </div>

        {renderActiveSummary()}

        {/* Quick cross-report snapshot */}
        <div
          aria-label="Overall daily snapshot"
          className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-4"
        >
          <button
            type="button"
            onClick={() => {
              setActiveTab('price');
              setPriceViewMode('history');
            }}
            className="text-left transition-opacity hover:opacity-80"
          >
            <p className="text-[11px] font-semibold text-slate-500">Price Changes</p>
            <p className="font-mono text-sm font-extrabold text-[#0B1220] tabular-nums">
              {safeNum(priceHistorySummary.total).toLocaleString()}
              <span className="ml-1.5 text-[11px] font-semibold text-slate-500">
                ↑{priceHistorySummary.increases ?? 0} · ↓{priceHistorySummary.reductions ?? 0}
              </span>
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('promo');
              setPromoViewMode('history');
            }}
            className="text-left transition-opacity hover:opacity-80"
          >
            <p className="text-[11px] font-semibold text-slate-500">Promo Changes</p>
            <p className="font-mono text-sm font-extrabold text-[#0B1220] tabular-nums">
              {safeNum(promoHistoryStatusCounts.total).toLocaleString()}
              <span className="ml-1.5 text-[11px] font-semibold text-[#0F8A4B]">
                {promoHistoryStatusCounts.active ?? 0} active
              </span>
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('promo');
              setPromoViewMode('history');
              setPromoStatusFilter('Ended');
            }}
            className="text-left transition-opacity hover:opacity-80"
          >
            <p className="text-[11px] font-semibold text-slate-500">New / Ended Promos</p>
            <p className="font-mono text-sm font-extrabold text-[#B45309] tabular-nums">
              {safeNum(priceCategoryCounts.new_promo).toLocaleString()}
              <span className="mx-1 text-slate-300">/</span>
              <span className="text-[#C8161D]">
                {safeNum(promoHistoryStatusCounts.ended || priceCategoryCounts.ended_promo).toLocaleString()}
              </span>
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab(expirySource === 'register' ? 'register' : 'expiry');
              applyExpiryPreset('30days');
            }}
            className="text-left transition-opacity hover:opacity-80"
          >
            <p className="text-[11px] font-semibold text-slate-500">Expiry Alerts (≤30d)</p>
            <p className="font-mono text-sm font-extrabold text-[#C8161D] tabular-nums">
              {(expirySource === 'register'
                ? (regData?.summary?.expiredCount ?? 0) + (regData?.summary?.expiring30DaysCount ?? 0)
                : expiryAlertTotals.total
              ).toLocaleString()}
              <span className="ml-1.5 text-[11px] font-semibold text-slate-500">
                {(expirySource === 'register'
                  ? (regData?.summary?.expiredCount ?? 0)
                  : expiryAlertTotals.expired
                ).toLocaleString()}{' '}
                exp
              </span>
            </p>
          </button>
        </div>
      </section>

      {/* 7. Report Preview */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div>
            <h3 className="font-display text-base font-extrabold text-[#0B1220] sm:text-lg">
              Report Preview
            </h3>
            <p className="text-xs text-slate-500">
              Previewing <strong className="text-slate-800">{activeReportMeta.title}</strong> —
              every record displays its <strong className="text-[#0B4EA2]">Item Code</strong>
            </p>
          </div>
          <span className="font-mono text-xs font-bold text-slate-600 tabular-nums">
            {activeReportMeta.count.toLocaleString()}{' '}
            {activeReportMeta.count === 1 ? 'row' : 'rows'}
          </span>
        </div>

        {renderActivePreview()}
      </section>
    </div>
  );
}
