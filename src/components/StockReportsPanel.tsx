import {useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  Download,
  FileSpreadsheet,
  Layers,
  RefreshCw,
  Search,
} from 'lucide-react';
import {mergeDepartmentOptions, normalizeDepartmentLabel} from '../constants/departments.ts';
import {fetchStockReceipts, getTodayDateString} from '../db/catalogDb.ts';
import type {AuthUser, StockReceiptRecord, StoreDepartmentActivity} from '../types/catalog.ts';

interface StockReportsPanelProps {
  user: AuthUser;
  isOnline: boolean;
  initialExpiryPreset?: ExpiryPreset;
  initialPresetNonce?: number;
}

type ReportTab = 'expiry' | 'receipts';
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

function escapeCsvCell(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function StockReportsPanel({
  user,
  isOnline,
  initialExpiryPreset = 'all',
  initialPresetNonce = 0,
}: StockReportsPanelProps) {
  const isAdmin = user.role === 'admin';
  const assignedStore = (user.storeBranch || '').trim();
  const hasStoreAccess = isAdmin || Boolean(assignedStore);

  const today = useMemo(() => getTodayDateString(), []);
  const [activeTab, setActiveTab] = useState<ReportTab>('expiry');
  const [receipts, setReceipts] = useState<StockReceiptRecord[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedDepartment, setSelectedDepartment] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);

  // Expiry report filters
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

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetchStockReceipts(isOnline, {
        branchFilter: isAdmin && selectedBranch ? selectedBranch : undefined,
        departmentFilter: selectedDepartment || undefined,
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
  }, [isOnline, isAdmin, selectedBranch, selectedDepartment, assignedStore]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const applyExpiryPreset = useCallback(
    (preset: ExpiryPreset) => {
      setExpiryPreset(preset);
      setExpiryExactDate('');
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
    setActiveTab('expiry');
    applyExpiryPreset(initialExpiryPreset);
  }, [initialExpiryPreset, initialPresetNonce, applyExpiryPreset]);

  const deptScopedReceipts = useMemo(() => {
    const deptKey = normalizeDepartmentLabel(selectedDepartment).toLowerCase();
    if (!deptKey) return receipts;
    return receipts.filter(
      (r) => normalizeDepartmentLabel(r.department || 'GENERAL').toLowerCase() === deptKey,
    );
  }, [receipts, selectedDepartment]);

  const expiryFiltered = useMemo(() => {
    const q = expirySearch.trim().toUpperCase();
    const withinNum =
      expiryWithinDays.trim() !== '' && Number.isFinite(Number(expiryWithinDays))
        ? Math.max(0, Math.floor(Number(expiryWithinDays)))
        : null;

    return deptScopedReceipts
      .filter((rec) => {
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
            (rec.department || '').toUpperCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  }, [
    deptScopedReceipts,
    today,
    expiryPreset,
    expiryWithinDays,
    expiryExactDate,
    expiryFrom,
    expiryTo,
    expirySearch,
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
    return deptScopedReceipts
      .filter((rec) => {
        if (receivedFrom && rec.receivedDate < receivedFrom) return false;
        if (receivedTo && rec.receivedDate > receivedTo) return false;
        if (q) {
          const hit =
            rec.itemCode.toUpperCase().includes(q) ||
            rec.itemName.toUpperCase().includes(q) ||
            (rec.barcode || '').toUpperCase().includes(q) ||
            (rec.department || '').toUpperCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const cmp = b.receivedDate.localeCompare(a.receivedDate);
        if (cmp !== 0) return cmp;
        return b.createdAt.localeCompare(a.createdAt);
      });
  }, [deptScopedReceipts, receivedFrom, receivedTo, receiptSearch]);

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

  const exportCsv = () => {
    const rows = activeTab === 'expiry' ? expiryFiltered : receiptFiltered;
    const headers = [
      'Store',
      'Department',
      'Item Code',
      'Item Description',
      'Barcode',
      'No. of Cartons',
      'Qty',
      'Date Received',
      'Expiry Date',
      'Status',
      'Received By',
    ];
    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => {
        const daysLeft = diffDaysFromToday(r.expiryDate, today);
        const status = formatExpiryStatus(daysLeft).label;
        const cartons = typeof r.cartons === 'number' && r.cartons > 0 ? r.cartons : r.quantity;
        return [
          r.storeBranch || assignedStore || '',
          r.department || 'GENERAL',
          r.itemCode,
          r.itemName,
          r.barcode || '',
          cartons,
          r.quantity,
          r.receivedDate,
          r.expiryDate,
          status,
          r.receivedByName || r.receivedBy,
        ]
          .map(escapeCsvCell)
          .join(',');
      }),
    ];

    const blob = new Blob([lines.join('\n')], {type: 'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      activeTab === 'expiry'
        ? `expiry-report-${today}.csv`
        : `stock-receipt-report-${today}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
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
            <span>Store &amp; Department Reports</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-slate-700">
              {isAdmin ? selectedBranch || 'All Stores' : `${assignedStore} Only`}
            </span>
            {pendingCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700">{pendingCount} pending offline sync</span>
              </>
            )}
          </div>
          <h2 className="mt-0.5 font-display text-xl font-extrabold text-[#0B1220]">
            Generate Report
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActiveTab('expiry')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                activeTab === 'expiry'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Expiry Report
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('receipts')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                activeTab === 'receipts'
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Stock Receipt Report
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadData()}
            disabled={isLoading}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={exportCsv}
            disabled={activeRows.length === 0}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#0B1220] px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </section>

      {/* Store-Wise & Department-Wise Filter Bar */}
      <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <Building2 className="h-4 w-4 shrink-0 text-slate-500" />
          <label htmlFor="report-store-scope" className="text-xs font-bold text-slate-700">
            Store:
          </label>
          {isAdmin ? (
            <select
              id="report-store-scope"
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              className="min-h-9 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            >
              <option value="">All Stores</option>
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          ) : (
            <span
              id="report-store-scope"
              className="inline-flex min-h-9 items-center rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800"
            >
              {assignedStore}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Layers className="h-4 w-4 shrink-0 text-slate-500" />
          <label htmlFor="report-department-filter" className="text-xs font-bold text-slate-700">
            Department:
          </label>
          <select
            id="report-department-filter"
            value={selectedDepartment}
            onChange={(e) => setSelectedDepartment(e.target.value)}
            className="min-h-9 max-w-[240px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
          >
            <option value="">All Departments</option>
            {departments.map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </select>
        </div>
      </section>

      {activeTab === 'expiry' ? (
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
