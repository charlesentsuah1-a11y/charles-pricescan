import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  BadgeCheck,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  Edit3,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  createCollectionItemInRedis,
  deleteCollectionItemInRedis,
  fetchCollectionItemsFromRedis,
  fetchCollectionsSummaryFromRedis,
  updateCollectionItemInRedis,
} from '../db/catalogDb.ts';
import type {AppCollectionName, AppEntityRecord, AuthUser} from '../types/catalog.ts';

interface StoreRecordsPanelProps {
  currentUser: AuthUser;
}

interface CollectionConfig {
  key: AppCollectionName;
  label: string;
  singular: string;
  primaryLabel: string;
  primaryPlaceholder: string;
  showCode?: boolean;
  showBarcode?: boolean;
  showPrice?: boolean;
  showAmount?: boolean;
  showQuantity?: boolean;
  showCategory?: boolean;
  categoryLabel?: string;
  categoryPlaceholder?: string;
  showContact?: boolean;
  showRole?: boolean;
  rolePlaceholder?: string;
  showDepartment?: boolean;
  showDate?: boolean;
}

const COLLECTION_TABS: CollectionConfig[] = [
  {
    key: 'products',
    label: 'Products',
    singular: 'Product',
    primaryLabel: 'Product Name',
    primaryPlaceholder: 'e.g. Rice 5kg Bag',
    showCode: true,
    showBarcode: true,
    showPrice: true,
    showQuantity: true,
    showCategory: true,
    categoryLabel: 'Category',
    categoryPlaceholder: 'e.g. Groceries',
  },
  {
    key: 'sales',
    label: 'Sales',
    singular: 'Sale',
    primaryLabel: 'Sale Description / Item',
    primaryPlaceholder: 'e.g. Counter Sale #104',
    showCode: true,
    showAmount: true,
    showQuantity: true,
    showDate: true,
  },
  {
    key: 'expenses',
    label: 'Expenses',
    singular: 'Expense',
    primaryLabel: 'Expense Title',
    primaryPlaceholder: 'e.g. Store Electricity Top-up',
    showCategory: true,
    categoryLabel: 'Expense Category',
    categoryPlaceholder: 'e.g. Utilities',
    showAmount: true,
    showDate: true,
  },
  {
    key: 'customers',
    label: 'Customers',
    singular: 'Customer',
    primaryLabel: 'Customer Name',
    primaryPlaceholder: 'e.g. Ama Boateng',
    showContact: true,
    showCategory: true,
    categoryLabel: 'Tier / Segment',
    categoryPlaceholder: 'e.g. Wholesale',
  },
  {
    key: 'staff',
    label: 'Staff',
    singular: 'Staff Member',
    primaryLabel: 'Staff Name',
    primaryPlaceholder: 'e.g. Kofi Asare',
    showRole: true,
    rolePlaceholder: 'e.g. Cashier / Stock Clerk',
    showDepartment: true,
    showContact: true,
  },
  {
    key: 'officers',
    label: 'Officers',
    singular: 'Officer',
    primaryLabel: 'Officer Name',
    primaryPlaceholder: 'e.g. Yaw Owusu',
    showRole: true,
    rolePlaceholder: 'e.g. Floor Supervisor',
    showDepartment: true,
    showContact: true,
  },
];

function CollectionIcon({collection}: {collection: AppCollectionName}) {
  switch (collection) {
    case 'products':
      return <Package className="h-3.5 w-3.5" />;
    case 'sales':
      return <ShoppingCart className="h-3.5 w-3.5" />;
    case 'expenses':
      return <Receipt className="h-3.5 w-3.5" />;
    case 'customers':
      return <Users className="h-3.5 w-3.5" />;
    case 'staff':
      return <Briefcase className="h-3.5 w-3.5" />;
    case 'officers':
      return <BadgeCheck className="h-3.5 w-3.5" />;
  }
}

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function StoreRecordsPanel({currentUser}: StoreRecordsPanelProps) {
  const [activeCollection, setActiveCollection] = useState<AppCollectionName>('products');
  const [counts, setCounts] = useState<Record<AppCollectionName, number>>({
    products: 0,
    sales: 0,
    expenses: 0,
    customers: 0,
    staff: 0,
    officers: 0,
  });
  const [items, setItems] = useState<AppEntityRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Form fields
  const [primaryText, setPrimaryText] = useState('');
  const [codeValue, setCodeValue] = useState('');
  const [barcodeValue, setBarcodeValue] = useState('');
  const [priceValue, setPriceValue] = useState('');
  const [amountValue, setAmountValue] = useState('');
  const [quantityValue, setQuantityValue] = useState('');
  const [categoryValue, setCategoryValue] = useState('');
  const [roleValue, setRoleValue] = useState('');
  const [departmentValue, setDepartmentValue] = useState('');
  const [phoneValue, setPhoneValue] = useState('');
  const [emailValue, setEmailValue] = useState('');
  const [storeBranchValue, setStoreBranchValue] = useState(currentUser.storeBranch || '');
  const [dateValue, setDateValue] = useState(() => getTodayIsoDate());
  const [notesValue, setNotesValue] = useState('');

  const activeConfig =
    COLLECTION_TABS.find((t) => t.key === activeCollection) ?? COLLECTION_TABS[0];

  const resetForm = useCallback(() => {
    setEditingId(null);
    setPrimaryText('');
    setCodeValue('');
    setBarcodeValue('');
    setPriceValue('');
    setAmountValue('');
    setQuantityValue('');
    setCategoryValue('');
    setRoleValue('');
    setDepartmentValue('');
    setPhoneValue('');
    setEmailValue('');
    setStoreBranchValue(currentUser.storeBranch || '');
    setDateValue(getTodayIsoDate());
    setNotesValue('');
  }, [currentUser.storeBranch]);

  const loadRecords = useCallback(async (collection: AppCollectionName) => {
    setIsLoading(true);
    try {
      const [summary, list] = await Promise.all([
        fetchCollectionsSummaryFromRedis(),
        fetchCollectionItemsFromRedis(collection),
      ]);
      setCounts(summary);
      setItems(list);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `Failed to load ${collection} records.`,
      });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRecords(activeCollection);
  }, [activeCollection, loadRecords]);

  const handleSelectTab = (key: AppCollectionName) => {
    setActiveCollection(key);
    setShowForm(false);
    setConfirmDeleteId(null);
    setFeedback(null);
    resetForm();
  };

  const handleStartEdit = (record: AppEntityRecord) => {
    setEditingId(record.id);
    setPrimaryText(record.name || record.title || '');
    setCodeValue(record.code || '');
    setBarcodeValue(record.barcode || '');
    setPriceValue(record.price !== undefined ? String(record.price) : '');
    setAmountValue(record.amount !== undefined ? String(record.amount) : '');
    setQuantityValue(record.quantity !== undefined ? String(record.quantity) : '');
    setCategoryValue(record.category || '');
    setRoleValue(record.role || '');
    setDepartmentValue(record.department || '');
    setPhoneValue(record.phone || '');
    setEmailValue(record.email || '');
    setStoreBranchValue(record.storeBranch || currentUser.storeBranch || '');
    setDateValue(record.date || getTodayIsoDate());
    setNotesValue(record.notes || '');
    setShowForm(true);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setIsSaving(true);
    try {
      const useTitleField = activeCollection === 'sales' || activeCollection === 'expenses';
      const payload: Partial<AppEntityRecord> = {
        ...(useTitleField ? {title: primaryText.trim()} : {name: primaryText.trim()}),
        code: activeConfig.showCode && codeValue.trim() ? codeValue.trim().toUpperCase() : undefined,
        barcode:
          activeConfig.showBarcode && barcodeValue.trim()
            ? barcodeValue.trim().toUpperCase()
            : undefined,
        price:
          activeConfig.showPrice && priceValue.trim() !== '' ? Number(priceValue) : undefined,
        amount:
          activeConfig.showAmount && amountValue.trim() !== '' ? Number(amountValue) : undefined,
        quantity:
          activeConfig.showQuantity && quantityValue.trim() !== ''
            ? Number(quantityValue)
            : undefined,
        category:
          activeConfig.showCategory && categoryValue.trim() ? categoryValue.trim() : undefined,
        role: activeConfig.showRole && roleValue.trim() ? roleValue.trim() : undefined,
        department:
          activeConfig.showDepartment && departmentValue.trim()
            ? departmentValue.trim()
            : undefined,
        phone: activeConfig.showContact && phoneValue.trim() ? phoneValue.trim() : undefined,
        email: activeConfig.showContact && emailValue.trim() ? emailValue.trim() : undefined,
        storeBranch: storeBranchValue.trim() || undefined,
        date: activeConfig.showDate && dateValue.trim() ? dateValue.trim() : undefined,
        notes: notesValue.trim() || undefined,
      };

      if (editingId) {
        await updateCollectionItemInRedis(activeCollection, editingId, payload);
        setFeedback({type: 'ok', text: `Updated ${activeConfig.singular.toLowerCase()} record.`});
      } else {
        await createCollectionItemInRedis(activeCollection, payload);
        setFeedback({type: 'ok', text: `Saved new ${activeConfig.singular.toLowerCase()} record.`});
      }

      resetForm();
      setShowForm(false);
      await loadRecords(activeCollection);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not save record.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setFeedback(null);
    try {
      await deleteCollectionItemInRedis(activeCollection, id);
      setConfirmDeleteId(null);
      setFeedback({type: 'ok', text: `Deleted ${activeConfig.singular.toLowerCase()} record.`});
      await loadRecords(activeCollection);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not delete record.',
      });
    }
  };

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredItems = items.filter((item) => {
    if (!normalizedSearch) return true;
    return [
      item.name,
      item.title,
      item.code,
      item.barcode,
      item.category,
      item.role,
      item.department,
      item.phone,
      item.email,
      item.storeBranch,
      item.notes,
    ]
      .filter(Boolean)
      .some((field) => String(field).toLowerCase().includes(normalizedSearch));
  });

  return (
    <div className="space-y-4 pb-6">
      {/* Header & Tabs */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
              <ClipboardList className="h-5 w-5 text-[#C8161D]" />
              <span>Store Operations &amp; Records</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Manage products, sales, expenses, customers, staff, and officers.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (showForm) {
                  setShowForm(false);
                  resetForm();
                } else {
                  resetForm();
                  setShowForm(true);
                }
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#C8161D] px-3 text-xs font-bold text-white hover:bg-[#a91218] whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showForm ? 'Close Form' : `Add ${activeConfig.singular}`}</span>
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={() => void loadRecords(activeCollection)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#040D1E] px-3 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* 6 Collection Tabs */}
        <div className="mt-4 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {COLLECTION_TABS.map((tab) => {
            const isSelected = activeCollection === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleSelectTab(tab.key)}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                  isSelected
                    ? 'border-[#C8161D] bg-[#C8161D] text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-1.5 truncate">
                  <CollectionIcon collection={tab.key} />
                  <span className="truncate">{tab.label}</span>
                </span>
                <span
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-extrabold ${
                    isSelected ? 'bg-white/20 text-white' : 'bg-white text-slate-800'
                  }`}
                >
                  {counts[tab.key] ?? 0}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {feedback && (
        <div
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs font-semibold ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {feedback.type === 'ok' && <CheckCircle2 className="h-4 w-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Add / Edit Record Form */}
      {showForm && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-slate-900">
              {editingId ? `Edit ${activeConfig.singular}` : `New ${activeConfig.singular}`}
            </h3>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                resetForm();
              }}
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-bold text-slate-700">
                {activeConfig.primaryLabel}
              </label>
              <input
                type="text"
                required
                value={primaryText}
                onChange={(e) => setPrimaryText(e.target.value)}
                placeholder={activeConfig.primaryPlaceholder}
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>

            {activeConfig.showCode && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Item / Ref Code
                </label>
                <input
                  type="text"
                  value={codeValue}
                  onChange={(e) => setCodeValue(e.target.value)}
                  placeholder="e.g. 170036"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showBarcode && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Barcode</label>
                <input
                  type="text"
                  value={barcodeValue}
                  onChange={(e) => setBarcodeValue(e.target.value)}
                  placeholder="Optional barcode"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showPrice && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Price</label>
                <input
                  type="number"
                  step="0.01"
                  value={priceValue}
                  onChange={(e) => setPriceValue(e.target.value)}
                  placeholder="0.00"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showAmount && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Amount</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={amountValue}
                  onChange={(e) => setAmountValue(e.target.value)}
                  placeholder="0.00"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showQuantity && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Quantity</label>
                <input
                  type="number"
                  step="1"
                  value={quantityValue}
                  onChange={(e) => setQuantityValue(e.target.value)}
                  placeholder="0"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showCategory && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  {activeConfig.categoryLabel || 'Category'}
                </label>
                <input
                  type="text"
                  value={categoryValue}
                  onChange={(e) => setCategoryValue(e.target.value)}
                  placeholder={activeConfig.categoryPlaceholder || 'Category'}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showRole && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Position / Role
                </label>
                <input
                  type="text"
                  value={roleValue}
                  onChange={(e) => setRoleValue(e.target.value)}
                  placeholder={activeConfig.rolePlaceholder || 'Role'}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showDepartment && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Department</label>
                <input
                  type="text"
                  value={departmentValue}
                  onChange={(e) => setDepartmentValue(e.target.value)}
                  placeholder="e.g. Sales Floor"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            {activeConfig.showContact && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Phone</label>
                  <input
                    type="tel"
                    value={phoneValue}
                    onChange={(e) => setPhoneValue(e.target.value)}
                    placeholder="Phone number"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Email</label>
                  <input
                    type="email"
                    value={emailValue}
                    onChange={(e) => setEmailValue(e.target.value)}
                    placeholder="Optional email"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Shop / Branch</label>
              <input
                type="text"
                value={storeBranchValue}
                onChange={(e) => setStoreBranchValue(e.target.value)}
                placeholder="Branch name"
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>

            {activeConfig.showDate && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Date</label>
                <input
                  type="date"
                  value={dateValue}
                  onChange={(e) => setDateValue(e.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            )}

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-bold text-slate-700">Notes</label>
              <input
                type="text"
                value={notesValue}
                onChange={(e) => setNotesValue(e.target.value)}
                placeholder="Optional notes"
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#C8161D] px-4 text-xs font-bold text-white hover:bg-[#a91218] disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            <span>
              {isSaving
                ? 'Saving...'
                : editingId
                  ? `Update ${activeConfig.singular}`
                  : `Save ${activeConfig.singular}`}
            </span>
          </button>
        </form>
      )}

      {/* Records List */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={`Search ${activeConfig.label.toLowerCase()}...`}
            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
          />
        </div>

        {isLoading ? (
          <p className="mt-4 text-xs text-slate-500">
            Loading {activeConfig.label.toLowerCase()}...
          </p>
        ) : filteredItems.length === 0 ? (
          <p className="mt-4 text-xs text-slate-500">
            No {activeConfig.label.toLowerCase()} saved yet. Tap &ldquo;Add {activeConfig.singular}&rdquo; above to add one.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100">
            {filteredItems.map((record) => {
              const displayName = record.name || record.title || record.code || record.id;
              const isConfirmDelete = confirmDeleteId === record.id;
              return (
                <li key={record.id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-bold text-slate-900">{displayName}</p>
                        {record.code && (
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                            {record.code}
                          </span>
                        )}
                        {record.category && (
                          <span className="rounded-md bg-[#EAF5FF] px-2 py-0.5 text-[10px] font-bold text-[#0B4A8A]">
                            {record.category}
                          </span>
                        )}
                        {record.role && (
                          <span className="rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white">
                            {record.role}
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                        {record.price !== undefined && (
                          <span>
                            Price:{' '}
                            <strong className="font-mono text-[#C8161D]">
                              {record.price.toFixed(2)}
                            </strong>
                          </span>
                        )}
                        {record.amount !== undefined && (
                          <span>
                            Amount:{' '}
                            <strong className="font-mono text-[#C8161D]">
                              {record.amount.toFixed(2)}
                            </strong>
                          </span>
                        )}
                        {record.quantity !== undefined && (
                          <span>
                            Qty: <strong className="font-mono text-slate-900">{record.quantity}</strong>
                          </span>
                        )}
                        {record.barcode && (
                          <span className="font-mono text-slate-500">BC: {record.barcode}</span>
                        )}
                        {record.department && <span>{record.department}</span>}
                        {record.phone && <span>{record.phone}</span>}
                        {record.email && <span>{record.email}</span>}
                        {record.storeBranch && <span>{record.storeBranch}</span>}
                        {record.date && <span>{record.date}</span>}
                      </div>

                      {record.notes && (
                        <p className="mt-1 text-xs text-slate-500">{record.notes}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(record)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmDeleteId(isConfirmDelete ? null : record.id)
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  {isConfirmDelete && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-2.5">
                      <span className="text-xs font-bold text-red-800">
                        Delete &ldquo;{displayName}&rdquo;?
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDelete(record.id)}
                          className="inline-flex h-7 items-center rounded-lg bg-red-600 px-2.5 text-xs font-bold text-white hover:bg-red-700"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="inline-flex h-7 items-center rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
