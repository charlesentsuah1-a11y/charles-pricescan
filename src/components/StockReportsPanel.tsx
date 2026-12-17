import {type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import {mergeDepartmentOptions, normalizeDepartmentLabel} from '../constants/departments.ts';
import {
  EXPIRY_SORT_OPTION_LABELS,
  type ExpiryRegisterSortBy,
  downloadExpiryRegisterFile,
  fetchExpiryRegisterQuery,
  fetchStockReceipts,
  getTodayDateString,
  uploadExpiryRegisterCsv,
} from '../db/catalogDb.ts';
import type {
  AuthUser,
  ExpiryRegisterQueryResponse,
  StockReceiptRecord,
  StoreDepartmentActivity,
} from '../types/catalog.ts';
import {exportTabularReport, type ReportColumn, type ReportExportFormat} from '../utils/reportExporters.ts';
import {MultiSelectFilter} from './MultiSelectFilter.tsx';

interface StockReportsPanelProps {
  user: AuthUser;
  isOnline: boolean;
  initialExpiryPreset?: ExpiryPreset;
  initialPresetNonce?: number;
  initialTab?: ReportTab;
}

export type ReportTab = 'expiry' | 'register' | 'receipts';
export type ExpiryPreset = 'all' | 'expired' | '1day' | '7days' | '14days' | '30days' | 'thisMonth';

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

function formatExpiryStatus(daysLeft: number | null): {
  label: string;
  toneClass: string;
} {
  if (daysLeft === null) {
    return {label: 'Unknown', toneClass: 'text-slate-500'};
  }
  if (daysLeft < 0) {
    const overdue = Math.abs(daysLeft);
    return {
      label: `Expired ${overdue} ${overdue === 1 ? 'day' : 'days'} ago`,
      toneClass: 'text-[#C8161D]',
    };
  }
  if (daysLeft === 0) {
    return {label: 'Expires today', toneClass: 'text-[#C8161D]'};
  }
  if (daysLeft === 1) {
    return {label: 'Expires in 1 day', toneClass: 'text-[#D97706]'};
  }
  if (daysLeft <= 30) {
    return {label: `Close to expiry (${daysLeft}d left)`, toneClass: 'text-[#D97706]'};
  }
  return {label: `${daysLeft} days left`, toneClass: 'text-[#0F8A4B]'};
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
}: StockReportsPanelProps) {
  const isAdmin = user.role === 'admin';
  const assignedStore = (user.storeBranch || '').trim() || 'Main Store';
  const hasStoreAccess = isAdmin || Boolean(assignedStore);

  const today = useMemo(() => getTodayDateString(), []);
  const [activeTab, setActiveTab] = useState<ReportTab>(initialTab);
  const [receipts, setReceipts] = useState<StockReceiptRecord[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [selectedZones, setSelectedZones] = useState<string[]>([]);
  const [selectedDepartments, setSelectedDepartments] = useState<string[]>([]);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [selectedSubGroups, setSelectedSubGroups] = useState<string[]>([]);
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
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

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
      const res = await fetchStockReceipts(isOnline, {
        userStoreBranch: assignedStore,
        isAdmin,
      });
      setReceipts(res.receipts);
      setBranches(res.branches);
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
    applyExpiryPreset(initialExpiryPreset);
  }, [initialTab, initialExpiryPreset, initialPresetNonce, applyExpiryPreset]);

  const receiptFacetOptions = useMemo(() => {
    const storeSet = new Set<string>(branches);
    const zoneSet = new Set<string>();
    const deptSet = new Set<string>(departments);
    const groupSet = new Set<string>();
    const subGroupSet = new Set<string>();

    for (const r of receipts) {
      const storeVal = r.storeBranch || assignedStore || 'Unassigned';
      const deptVal = normalizeDepartmentLabel(r.department || 'GENERAL') || 'GENERAL';
      storeSet.add(storeVal);
      zoneSet.add(storeVal);
      deptSet.add(deptVal);
      groupSet.add(deptVal);
      subGroupSet.add(deptVal);
    }

    const toSorted = (s: Set<string>) => Array.from(s).filter(Boolean).sort((a, b) => a.localeCompare(b));
    return {
      stores: toSorted(storeSet),
      zones: toSorted(zoneSet),
      departments: toSorted(deptSet),
      groups: toSorted(groupSet),
      subGroups: toSorted(subGroupSet),
    };
  }, [branches, departments, receipts, assignedStore]);

  const scopedReceipts = useMemo(() => {
    const storeFilterSet = new Set(selectedStores.map((s) => s.toLowerCase()));
    const zoneFilterSet = new Set(selectedZones.map((z) => z.toLowerCase()));
    const deptFilterSet = new Set(
      selectedDepartments.map((d) => normalizeDepartmentLabel(d).toLowerCase()),
    );
    const groupFilterSet = new Set(
      selectedGroups.map((g) => normalizeDepartmentLabel(g).toLowerCase()),
    );
    const subGroupFilterSet = new Set(
      selectedSubGroups.map((sg) => normalizeDepartmentLabel(sg).toLowerCase()),
    );

    return receipts.filter((r) => {
      const storeVal = (r.storeBranch || assignedStore || 'Unassigned').trim().toLowerCase();
      const deptVal = normalizeDepartmentLabel(r.department || 'GENERAL').toLowerCase();
      if (isAdmin && storeFilterSet.size > 0 && !storeFilterSet.has(storeVal)) return false;
      if (zoneFilterSet.size > 0 && !zoneFilterSet.has(storeVal)) return false;
      if (deptFilterSet.size > 0 && !deptFilterSet.has(deptVal)) return false;
      if (groupFilterSet.size > 0 && !groupFilterSet.has(deptVal)) return false;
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
    selectedGroups,
    selectedSubGroups,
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
    return sortReceiptRows(filtered, storeSortBy);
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
    return sortReceiptRows(filtered, storeSortBy);
  }, [scopedReceipts, receivedFrom, receivedTo, receiptSearch, sortReceiptRows, storeSortBy]);

  const activeRows = activeTab === 'expiry' ? expiryFiltered : receiptFiltered;

  const storeDepartmentActivities = useMemo(() => {
    const map = new Map<string, StoreDepartmentActivity>();
    for (const r of activeRows) {
      const storeLabel = r.storeBranch || assignedStore || 'Unassigned';
      const deptLabel = normalizeDepartmentLabel(r.department) || 'GENERAL';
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

  const exportReport = async (format: ReportExportFormat) => {
    setExportingFormat(format);
    setRegNotice(null);
    try {
      if (activeTab === 'register') {
        const withinNum =
          expiryWithinDays.trim() !== '' && Number.isFinite(Number(expiryWithinDays))
            ? Math.max(0, Math.floor(Number(expiryWithinDays)))
            : null;
        await downloadExpiryRegisterFile(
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
        );
        return;
      }

      const rows = activeTab === 'expiry' ? expiryFiltered : receiptFiltered;
      const storeLabelList = isAdmin ? selectedStores : assignedStore ? [assignedStore] : [];
      const filterParts: string[] = [];
      if (storeLabelList.length > 0) filterParts.push(`Stores: ${storeLabelList.join(', ')}`);
      if (selectedZones.length > 0) filterParts.push(`Zones: ${selectedZones.join(', ')}`);
      if (selectedDepartments.length > 0) {
        filterParts.push(`Dept: ${selectedDepartments.join(', ')}`);
      }
      if (selectedGroups.length > 0) filterParts.push(`Groups: ${selectedGroups.join(', ')}`);
      if (selectedSubGroups.length > 0) {
        filterParts.push(`Sub Groups: ${selectedSubGroups.join(', ')}`);
      }
      if (activeTab === 'expiry' && expiryPreset !== 'all') {
        filterParts.push(`Window: ${expiryPreset}`);
      }
      const columns: ReportColumn<StockReceiptRecord>[] = [
        {
          header: 'Store',
          excelWidth: 20,
          pdfMaxChars: 16,
          pdfRatio: 10,
          getValue: (r) => r.storeBranch || assignedStore || '',
        },
        {
          header: 'Department',
          excelWidth: 20,
          pdfMaxChars: 15,
          pdfRatio: 10,
          getValue: (r) => r.department || 'GENERAL',
        },
        {
          header: 'Item Code',
          excelWidth: 14,
          pdfMaxChars: 12,
          pdfRatio: 8,
          getValue: (r) => r.itemCode,
        },
        {
          header: 'Item Description',
          excelWidth: 40,
          pdfMaxChars: 30,
          pdfRatio: 20,
          getValue: (r) => r.itemName,
        },
        {
          header: 'Barcode',
          excelWidth: 18,
          pdfMaxChars: 15,
          pdfRatio: 10,
          getValue: (r) => r.barcode || '',
        },
        {
          header: 'Cartons',
          excelWidth: 12,
          pdfMaxChars: 8,
          pdfRatio: 6,
          type: 'number',
          getValue: (r) => (typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity),
        },
        {
          header: 'Qty',
          excelWidth: 12,
          pdfMaxChars: 8,
          pdfRatio: 6,
          type: 'number',
          getValue: (r) => r.quantity,
        },
        {
          header: 'Received Date',
          excelWidth: 14,
          pdfMaxChars: 10,
          pdfRatio: 8,
          getValue: (r) => r.receivedDate,
        },
        {
          header: 'Expiry Date',
          excelWidth: 14,
          pdfMaxChars: 10,
          pdfRatio: 8,
          getValue: (r) => r.expiryDate,
        },
        {
          header: 'Expiry Status',
          excelWidth: 24,
          pdfMaxChars: 18,
          pdfRatio: 11,
          getValue: (r) => formatExpiryStatus(diffDaysFromToday(r.expiryDate, today)).label,
          getPdfTextColor: (r) => {
            const d = diffDaysFromToday(r.expiryDate, today);
            if (d !== null && d <= 0) return '0.784 0.086 0.114';
            if (d !== null && d <= 30) return '0.78 0.42 0.04';
            return '0.06 0.54 0.29';
          },
        },
        {
          header: 'Received By',
          excelWidth: 18,
          pdfMaxChars: 14,
          pdfRatio: 8,
          getValue: (r) => r.receivedByName || r.receivedBy,
        },
      ];

      const totalCartons = rows.reduce(
        (acc, r) => acc + (typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity),
        0,
      );
      const totalQty = rows.reduce((acc, r) => acc + r.quantity, 0);

      await exportTabularReport(format, {
        title: activeTab === 'expiry' ? 'Store Expiry Report' : 'Store Stock Receipts Report',
        reportDate: today,
        todayStr: today,
        filtersSummary: filterParts.length > 0 ? filterParts.join(' | ') : 'All Records',
        sortLabel: STORE_RECEIPT_SORT_LABELS[storeSortBy],
        summaryLine: `Entries: ${rows.length.toLocaleString()} | Cartons: ${Math.round(totalCartons * 100) / 100} | Total Qty: ${Math.round(totalQty * 100) / 100}`,
        filenameBase:
          activeTab === 'expiry'
            ? `store-expiry-report-${today}`
            : `stock-receipt-report-${today}`,
        sheetName: activeTab === 'expiry' ? 'Store Expiry' : 'Stock Receipts',
        columns,
        rows,
        totalsRow: {
          0: 'TOTAL',
          1: `${rows.length.toLocaleString()} entries`,
          5: Math.round(totalCartons * 100) / 100,
          6: Math.round(totalQty * 100) / 100,
        },
      });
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
    selectedGroups.length > 0 ||
    selectedSubGroups.length > 0 ||
    storeSortBy !== 'expiryAsc' ||
    (activeTab === 'expiry'
      ? expiryPreset !== 'all' ||
        Boolean(expiryFrom || expiryTo || expiryExactDate || expiryWithinDays || expirySearch)
      : Boolean(receivedFrom || receivedTo || receiptSearch));

  const clearAllStoreFilters = () => {
    setSelectedStores([]);
    setSelectedZones([]);
    setSelectedDepartments([]);
    setSelectedGroups([]);
    setSelectedSubGroups([]);
    setStoreSortBy('expiryAsc');
    if (activeTab === 'expiry') {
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

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 pb-8">
      {/* Header + Report Type Switcher */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
            <FileSpreadsheet className="h-3.5 w-3.5 text-[#0F8A4B]" />
            <span>
              {activeTab === 'register'
                ? 'Company Item Expiry Register'
                : 'Store & Department Reports'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-slate-700">
              {activeTab === 'register'
                ? `${(regData?.summary.totalRecords ?? 0).toLocaleString()} lots${regData?.reportDate ? ` · Date ${regData.reportDate}` : ''}`
                : isAdmin
                  ? selectedStores.length > 0
                    ? selectedStores.join(', ')
                    : 'All Stores'
                  : `${assignedStore} Only`}
            </span>
            {pendingCount > 0 && activeTab !== 'register' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700">{pendingCount} pending offline sync</span>
              </>
            )}
          </div>
          <h2 className="mt-0.5 font-display text-xl font-extrabold text-[#0B1220]">
            {activeTab === 'register' ? 'Expiry Register Database' : 'Generate Report'}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActiveTab('register')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'register'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Expiry Register
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('expiry')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'expiry'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Store Expiry
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('receipts')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'receipts'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Stock Receipts
            </button>
          </div>

          {activeTab === 'register' && isAdmin && (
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
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#C8161D]/30 bg-red-50 px-3 py-1.5 text-xs font-bold text-[#C8161D] hover:bg-red-100 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{regUploading ? 'Uploading...' : 'Upload CSV'}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void (activeTab === 'register' ? loadRegisterData() : loadData())}
            disabled={activeTab === 'register' ? regLoading : isLoading}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${(activeTab === 'register' ? regLoading : isLoading) ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>

          <div
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1"
            role="group"
            aria-label="Export report files"
          >
            <button
              type="button"
              onClick={() => void exportReport('pdf')}
              disabled={
                Boolean(exportingFormat) ||
                (activeTab === 'register'
                  ? (regData?.summary.matchingRecords ?? 0) === 0
                  : activeRows.length === 0)
              }
              className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#C8161D] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#a91117] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'pdf' ? 'PDF...' : 'PDF'}</span>
            </button>
            <button
              type="button"
              onClick={() => void exportReport('xlsx')}
              disabled={
                Boolean(exportingFormat) ||
                (activeTab === 'register'
                  ? (regData?.summary.matchingRecords ?? 0) === 0
                  : activeRows.length === 0)
              }
              className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#0F8A4B] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#0b703c] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'xlsx' ? 'Excel...' : 'Excel'}</span>
            </button>
            <button
              type="button"
              onClick={() => void exportReport('csv')}
              disabled={
                Boolean(exportingFormat) ||
                (activeTab === 'register'
                  ? (regData?.summary.matchingRecords ?? 0) === 0
                  : activeRows.length === 0)
              }
              className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#0B1220] px-2.5 py-1 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'csv' ? 'CSV...' : 'CSV'}</span>
            </button>
          </div>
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

      {activeTab === 'register' ? (
        <section className="rounded-2xl border border-slate-200 bg-white px-4 py-3 sm:px-5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold text-slate-700">
              Filter &amp; Combine Any Criteria (Stores, Zones, Departments, Groups, Sub Groups, Sort Order)
            </p>
            {hasActiveRegisterFilters && (
              <button
                type="button"
                onClick={clearAllRegisterFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-[#C8161D] hover:bg-red-50 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset All Filters</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <MultiSelectFilter
              id="reg-store-filter"
              label="Stores"
              allLabel="All Stores"
              options={regData?.facets.stores ?? []}
              selected={regStores}
              onChange={(next) => {
                setRegStores(next);
                setRegPage(1);
              }}
            />

            <MultiSelectFilter
              id="reg-zone-filter"
              label="Zones"
              allLabel="All Zones"
              options={regData?.facets.zones ?? []}
              selected={regZones}
              onChange={(next) => {
                setRegZones(next);
                setRegPage(1);
              }}
            />

            <MultiSelectFilter
              id="reg-dept-filter"
              label="Departments"
              allLabel="All Departments"
              options={regData?.facets.departments ?? []}
              selected={regDepts}
              onChange={(next) => {
                setRegDepts(next);
                setRegPage(1);
              }}
            />

            <MultiSelectFilter
              id="reg-group-filter"
              label="Groups"
              allLabel="All Groups"
              options={regData?.facets.groups ?? []}
              selected={regGroups}
              onChange={(next) => {
                setRegGroups(next);
                setRegPage(1);
              }}
            />

            <MultiSelectFilter
              id="reg-subgroup-filter"
              label="Sub Groups"
              allLabel="All Sub Groups"
              options={regData?.facets.subGroups ?? []}
              selected={regSubGroups}
              onChange={(next) => {
                setRegSubGroups(next);
                setRegPage(1);
              }}
            />

            <div>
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
                className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              >
                {(Object.entries(EXPIRY_SORT_OPTION_LABELS) as Array<[ExpiryRegisterSortBy, string]>).map(
                  ([key, labelText]) => (
                    <option key={key} value={key}>
                      {labelText}
                    </option>
                  ),
                )}
              </select>
            </div>
          </div>
        </section>
      ) : (
        <section className="rounded-2xl border border-slate-200 bg-white px-4 py-3 sm:px-5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold text-slate-700">
              Filter &amp; Combine Criteria (Stores, Zones, Departments, Groups, Sub Groups, Sort Order)
            </p>
            {hasActiveStoreFilters && (
              <button
                type="button"
                onClick={clearAllStoreFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-[#C8161D] hover:bg-red-50 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset All Filters</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {isAdmin ? (
              <MultiSelectFilter
                id="report-store-scope"
                label="Stores"
                allLabel="All Stores"
                options={receiptFacetOptions.stores}
                selected={selectedStores}
                onChange={setSelectedStores}
              />
            ) : (
              <div>
                <label htmlFor="report-store-scope" className="block text-xs font-bold text-slate-600">
                  Store
                </label>
                <span
                  id="report-store-scope"
                  className="mt-1 inline-flex min-h-9 w-full items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800"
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
            />

            <MultiSelectFilter
              id="report-department-filter"
              label="Departments"
              allLabel="All Departments"
              options={receiptFacetOptions.departments}
              selected={selectedDepartments}
              onChange={setSelectedDepartments}
            />

            <MultiSelectFilter
              id="report-group-filter"
              label="Groups"
              allLabel="All Groups"
              options={receiptFacetOptions.groups}
              selected={selectedGroups}
              onChange={setSelectedGroups}
            />

            <MultiSelectFilter
              id="report-subgroup-filter"
              label="Sub Groups"
              allLabel="All Sub Groups"
              options={receiptFacetOptions.subGroups}
              selected={selectedSubGroups}
              onChange={setSelectedSubGroups}
            />

            <div>
              <label htmlFor="store-sort-select" className="block text-xs font-bold text-slate-600">
                Sort Order
              </label>
              <select
                id="store-sort-select"
                value={storeSortBy}
                onChange={(e) => setStoreSortBy(e.target.value as StoreReceiptSortBy)}
                className="mt-1 min-h-9 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              >
                {(Object.entries(STORE_RECEIPT_SORT_LABELS) as Array<[StoreReceiptSortBy, string]>).map(
                  ([key, labelText]) => (
                    <option key={key} value={key}>
                      {labelText}
                    </option>
                  ),
                )}
              </select>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'register' ? (
        <>
          {/* Expiry Register Date & Search Filters */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {id: 'all', label: 'All'},
                  {id: 'expired', label: 'Expired'},
                  {id: '1day', label: 'Expiring in 1 Day'},
                  {id: '7days', label: 'Close to Expiry (7d)'},
                  {id: '14days', label: 'Close to Expiry (14d)'},
                  {id: '30days', label: 'Close to Expiry (30d)'},
                  {id: 'thisMonth', label: 'This Month'},
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyExpiryPreset(preset.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                    expiryPreset === preset.id && !expiryExactDate
                      ? 'border-[#C8161D] bg-[#C8161D] text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reg-expiry-within" className="block text-xs font-bold text-slate-600">
                  Expiry Within (Days)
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reg-expiry-exact" className="block text-xs font-bold text-slate-600">
                  Specific Expiry Date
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reg-search" className="block text-xs font-bold text-slate-600">
                  Item Description or Lot No.
                </label>
                <div className="relative mt-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    id="reg-search"
                    type="search"
                    value={expirySearch}
                    onChange={(e) => setExpirySearch(e.target.value)}
                    placeholder="Search item, lot, zone..."
                    className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Summary KPIs */}
            <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500">Matching Lots</p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-[#0B1220] tabular-nums sm:text-lg">
                  {(regData?.summary.matchingRecords ?? 0).toLocaleString()}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500">Balance Qty</p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-[#0B1220] tabular-nums sm:text-lg">
                  {(regData?.summary.totalQty ?? 0).toLocaleString(undefined, {
                    maximumFractionDigits: 2,
                  })}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500">Value of Goods</p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-[#0B1220] tabular-nums sm:text-lg">
                  GH₵{' '}
                  {(regData?.summary.totalValue ?? 0).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#C8161D]">
                  Expired ({(regData?.summary.expiredCount ?? 0).toLocaleString()})
                </p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-[#C8161D] tabular-nums sm:text-lg">
                  GH₵{' '}
                  {(regData?.summary.expiredValue ?? 0).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#D97706]">
                  Close ≤30d ({(regData?.summary.expiring30DaysCount ?? 0).toLocaleString()})
                </p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-[#D97706] tabular-nums sm:text-lg">
                  GH₵{' '}
                  {(regData?.summary.expiring30DaysValue ?? 0).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </p>
              </div>
            </div>
          </section>

          {/* Expiry Register Table & Mobile List */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {regLoading && !regData ? (
              <p className="py-10 text-center text-xs font-medium text-slate-500">
                Loading Item Expiry Register...
              </p>
            ) : !regData || regData.records.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <AlertTriangle className="mx-auto h-7 w-7 text-slate-300" />
                <p className="mt-2 text-sm font-bold text-slate-700">
                  No matching expiry register records
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Adjust Zone, Department, Group, Sub Group, or date filters.
                </p>
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                        <th className="px-3.5 py-3">Store / Zone / Dept</th>
                        <th className="px-3.5 py-3">Group / Sub Group</th>
                        <th className="px-3.5 py-3">Item Description</th>
                        <th className="px-3.5 py-3">Lot No.</th>
                        <th className="px-3.5 py-3 text-right">Bal. Qty</th>
                        <th className="px-3.5 py-3 text-right">Price</th>
                        <th className="px-3.5 py-3 text-right">Value</th>
                        <th className="px-3.5 py-3">Expiry Date</th>
                        <th className="px-3.5 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {regData.records.map((rec) => {
                        const daysLeft = diffDaysFromToday(rec.expiryDate, today);
                        const status = formatExpiryStatus(daysLeft);
                        return (
                          <tr key={rec.id} className="hover:bg-slate-50/70">
                            <td className="px-3.5 py-2.5 text-slate-700">
                              <span className="font-bold text-[#0B1220]">{rec.store}</span>
                              <span className="block text-xs font-medium text-slate-700">
                                {rec.zone}
                              </span>
                              <span className="block text-xs text-slate-500">{rec.department}</span>
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-700">
                              <span className="font-semibold text-slate-800">{rec.group}</span>
                              <span className="block text-xs text-slate-500">{rec.subGroup}</span>
                            </td>
                            <td className="max-w-xs px-3.5 py-2.5 font-semibold text-slate-900">
                              <span className="line-clamp-2">{rec.itemName}</span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-700">
                              {rec.lotNo}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {rec.balanceQty.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                              {rec.price.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {rec.valueOfGoods.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-slate-900 tabular-nums">
                              {rec.expiryDate}
                            </td>
                            <td className={`px-3.5 py-2.5 font-bold ${status.toneClass}`}>
                              {status.label}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <ul className="divide-y divide-slate-100 md:hidden">
                  {regData.records.map((rec) => {
                    const daysLeft = diffDaysFromToday(rec.expiryDate, today);
                    const status = formatExpiryStatus(daysLeft);
                    return (
                      <li key={rec.id} className="px-4 py-3 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-display text-sm font-bold text-slate-900">
                            {rec.itemName}
                          </p>
                          <span className="shrink-0 font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                            GH₵{' '}
                            {rec.valueOfGoods.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                          <span className="font-bold text-[#0B1220]">{rec.store}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-800">{rec.zone}</span>
                          <span aria-hidden="true">·</span>
                          <span>{rec.subGroup}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Lot <strong className="font-mono">{rec.lotNo}</strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">Qty {rec.balanceQty}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-semibold text-slate-800">
                            Exp {rec.expiryDate}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={`font-bold ${status.toneClass}`}>{status.label}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {/* Pagination Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
                  <span className="font-mono tabular-nums">
                    Showing {((regData.page - 1) * regData.pageSize + 1).toLocaleString()}–
                    {Math.min(
                      regData.page * regData.pageSize,
                      regData.summary.matchingRecords,
                    ).toLocaleString()}{' '}
                    of {regData.summary.matchingRecords.toLocaleString()} lots · Page{' '}
                    {regData.page.toLocaleString()} of {regData.totalPages.toLocaleString()}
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
          </section>
        </>
      ) : activeTab === 'expiry' ? (
        <>
          {/* Expiry Report Filters */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {id: 'all', label: 'All'},
                  {id: 'expired', label: 'Expired'},
                  {id: '1day', label: 'Expiring in 1 Day'},
                  {id: '7days', label: 'Close to Expiry (7d)'},
                  {id: '14days', label: 'Close to Expiry (14d)'},
                  {id: '30days', label: 'Close to Expiry (30d)'},
                  {id: 'thisMonth', label: 'This Month'},
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyExpiryPreset(preset.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap ${
                    expiryPreset === preset.id && !expiryExactDate
                      ? 'border-[#C8161D] bg-[#C8161D] text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label
                  htmlFor="expiry-from"
                  className="block text-xs font-bold text-slate-600"
                >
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="expiry-within"
                  className="block text-xs font-bold text-slate-600"
                >
                  Expiry Within (Days)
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
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="expiry-exact"
                  className="block text-xs font-bold text-slate-600"
                >
                  Specific Expiry Date
                </label>
                <input
                  id="expiry-exact"
                  type="date"
                  value={expiryExactDate}
                  onChange={(e) => {
                    setExpiryExactDate(e.target.value);
                    setExpiryPreset('all');
                  }}
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="expiry-search"
                  className="block text-xs font-bold text-slate-600"
                >
                  Item or Barcode
                </label>
                <div className="relative mt-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    id="expiry-search"
                    type="search"
                    value={expirySearch}
                    onChange={(e) => setExpirySearch(e.target.value)}
                    placeholder="Filter code or name..."
                    className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Summary Metrics */}
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-5">
              <div>
                <p className="text-xs font-medium text-slate-500">Matching Entries</p>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-[#0B1220] tabular-nums">
                  {expirySummary.batches}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Total Cartons</p>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-[#0B1220] tabular-nums">
                  {expirySummary.totalCartons}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Total Qty</p>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-[#0B1220] tabular-nums">
                  {expirySummary.totalQty}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-[#C8161D]">Expired Qty</p>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-[#C8161D] tabular-nums">
                  {expirySummary.expiredQty}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-[#D97706]">Close to Expiry (≤30d)</p>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-[#D97706] tabular-nums">
                  {expirySummary.closeQty}
                </p>
              </div>
            </div>
          </section>

          {/* Expiry Table / Mobile List */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {isLoading ? (
              <p className="py-10 text-center text-xs font-medium text-slate-500">
                Loading expiry report...
              </p>
            ) : expiryFiltered.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <AlertTriangle className="mx-auto h-7 w-7 text-slate-300" />
                <p className="mt-2 text-sm font-bold text-slate-700">
                  No matching expiry records
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Adjust the store, department, or expiry date range.
                </p>
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                        <th className="px-3.5 py-3">Date Received</th>
                        <th className="px-3.5 py-3">Store / Dept</th>
                        <th className="px-3.5 py-3">Item Code</th>
                        <th className="px-3.5 py-3">Description</th>
                        <th className="px-3.5 py-3 text-right">Cartons</th>
                        <th className="px-3.5 py-3 text-right">Qty</th>
                        <th className="px-3.5 py-3">Expiry Date</th>
                        <th className="px-3.5 py-3">Expiry Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {expiryFiltered.map((rec) => {
                        const daysLeft = diffDaysFromToday(rec.expiryDate, today);
                        const status = formatExpiryStatus(daysLeft);
                        const cartons =
                          typeof rec.cartons === 'number' && rec.cartons > 0
                            ? rec.cartons
                            : rec.quantity;
                        return (
                          <tr key={rec.id} className="hover:bg-slate-50/70">
                            <td className="px-3.5 py-2.5 font-mono text-slate-700 tabular-nums">
                              {rec.receivedDate}
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-700">
                              <span className="font-semibold text-slate-900">
                                {rec.storeBranch || assignedStore}
                              </span>
                              <span className="block text-xs text-slate-500">
                                {rec.department || 'GENERAL'}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-slate-900">
                              {rec.itemCode}
                            </td>
                            <td className="max-w-xs truncate px-3.5 py-2.5 font-semibold text-slate-900">
                              {rec.itemName}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {cartons}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {rec.quantity}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-slate-900 tabular-nums">
                              {rec.expiryDate}
                            </td>
                            <td className={`px-3.5 py-2.5 font-bold ${status.toneClass}`}>
                              {status.label}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <ul className="divide-y divide-slate-100 md:hidden">
                  {expiryFiltered.map((rec) => {
                    const daysLeft = diffDaysFromToday(rec.expiryDate, today);
                    const status = formatExpiryStatus(daysLeft);
                    const cartons =
                      typeof rec.cartons === 'number' && rec.cartons > 0
                        ? rec.cartons
                        : rec.quantity;
                    return (
                      <li key={rec.id} className="px-4 py-3 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-display text-sm font-bold text-slate-900">
                            {rec.itemName}
                          </p>
                          <span className="shrink-0 font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                            {cartons} ctn · Qty {rec.quantity}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                          <span className="font-mono font-semibold text-slate-800">
                            {rec.itemCode}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{rec.department || 'GENERAL'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Rec: <strong className="font-mono">{rec.receivedDate}</strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Exp: <strong className="font-mono">{rec.expiryDate}</strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={`font-bold ${status.toneClass}`}>{status.label}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>
        </>
      ) : (
        <>
          {/* Stock Receipt Report Filters */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setReceivedFrom('');
                  setReceivedTo('');
                }}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold whitespace-nowrap ${
                  !receivedFrom && !receivedTo
                    ? 'border-[#C8161D] bg-[#C8161D] text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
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
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold whitespace-nowrap ${
                  receivedFrom === today && receivedTo === today
                    ? 'border-[#C8161D] bg-[#C8161D] text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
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
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold whitespace-nowrap ${
                  receivedFrom === addDaysToDate(today, -6) && receivedTo === today
                    ? 'border-[#C8161D] bg-[#C8161D] text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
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
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                This Month
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="received-from"
                  className="block text-xs font-bold text-slate-600"
                >
                  Stock Received From
                </label>
                <input
                  id="received-from"
                  type="date"
                  value={receivedFrom}
                  onChange={(e) => setReceivedFrom(e.target.value)}
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="received-to"
                  className="block text-xs font-bold text-slate-600"
                >
                  Stock Received To
                </label>
                <input
                  id="received-to"
                  type="date"
                  value={receivedTo}
                  onChange={(e) => setReceivedTo(e.target.value)}
                  className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="receipt-item-search"
                  className="block text-xs font-bold text-slate-600"
                >
                  Check Item Receipt Dates &amp; Cartons
                </label>
                <div className="relative mt-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    id="receipt-item-search"
                    type="search"
                    value={receiptSearch}
                    onChange={(e) => setReceiptSearch(e.target.value)}
                    placeholder="Item code, description, or dept..."
                    className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Store & Department Activity Summary */}
          {storeDepartmentActivities.length > 0 && (
            <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
              <h3 className="font-display text-sm font-extrabold text-[#0B1220]">
                Store &amp; Department Activity Summary
              </h3>
              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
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
            </section>
          )}

          {/* Item-by-Item Date, Cartons & Qty Summary */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-extrabold text-[#0B1220]">
                  Dates Received, No. of Cartons &amp; Qty by Item
                </h3>
                <p className="text-xs text-slate-500">
                  Shows every date an item was received, department, no. of cartons, qty, and expiry
                  date
                </p>
              </div>
              <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
                {itemDateBreakdown.length} {itemDateBreakdown.length === 1 ? 'item' : 'items'} ·{' '}
                {Math.round(
                  receiptFiltered.reduce(
                    (acc, r) =>
                      acc + (typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity),
                    0,
                  ) * 1000,
                ) / 1000}{' '}
                ctn ·{' '}
                {Math.round(receiptFiltered.reduce((acc, r) => acc + r.quantity, 0) * 1000) /
                  1000}{' '}
                qty
              </span>
            </div>

            {isLoading ? (
              <p className="py-8 text-center text-xs font-medium text-slate-500">
                Loading stock receipt report...
              </p>
            ) : itemDateBreakdown.length === 0 ? (
              <div className="py-8 text-center">
                <Calendar className="mx-auto h-7 w-7 text-slate-300" />
                <p className="mt-2 text-sm font-bold text-slate-700">
                  No stock receipts match your filter
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Try clearing the date range, department, or search filter.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {itemDateBreakdown.map((group) => (
                  <li key={`${group.itemCode}-${group.department}`} className="py-3.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-display text-sm font-bold text-slate-900">
                          {group.itemName}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500">
                          Code: {group.itemCode} · Dept: {group.department}
                          {group.storeBranch ? ` · Store: ${group.storeBranch}` : ''}
                          {group.barcode ? ` · Barcode: ${group.barcode}` : ''}
                        </p>
                      </div>
                      <p className="font-mono text-sm font-extrabold text-[#0B63B8] tabular-nums">
                        {group.totalCartons} ctn · Qty {group.totalQty}
                      </p>
                    </div>

                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-100 text-xs font-bold text-slate-500">
                            <th className="py-1.5 pr-4">Date Received</th>
                            <th className="py-1.5 pr-4">No. of Cartons</th>
                            <th className="py-1.5 pr-4">Qty</th>
                            <th className="py-1.5 pr-4">Expiry Date</th>
                            <th className="py-1.5">Store</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50">
                          {group.entries.map((e) => (
                            <tr key={e.id}>
                              <td className="py-1.5 pr-4 font-mono font-semibold text-slate-800 tabular-nums">
                                {e.receivedDate}
                              </td>
                              <td className="py-1.5 pr-4 font-mono font-bold text-slate-900 tabular-nums">
                                {e.cartons}
                              </td>
                              <td className="py-1.5 pr-4 font-mono font-bold text-slate-900 tabular-nums">
                                {e.quantity}
                              </td>
                              <td className="py-1.5 pr-4 font-mono text-slate-700 tabular-nums">
                                {e.expiryDate}
                              </td>
                              <td className="py-1.5 text-slate-600">
                                {e.storeBranch || assignedStore}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
