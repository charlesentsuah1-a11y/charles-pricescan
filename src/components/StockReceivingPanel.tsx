import {
  type FocusEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FileEdit,
  Hash,
  Lock,
  PackageCheck,
  RotateCcw,
  Save,
  ScanBarcode,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  fetchStockReceipts,
  getKnownCatalogDepartments,
  getTodayDateString,
  loadReceivingSessionDepartment,
  loadStockReceiptDrafts,
  lookupItemSmart,
  saveReceivingSessionDepartment,
  saveScanToD1,
  saveStockReceipt,
  saveStockReceiptDrafts,
  searchLocalItems,
} from '../db/catalogDb.ts';
import {
  ALL_DEMAADI_DEPARTMENT_AREAS,
  DEMAADI_CSV_DEPARTMENT_AREAS,
  DEMAADI_CSV_DEPARTMENTS,
  getDemaadiItemAreaInfo,
  getDepartmentForArea,
  loadDemaadiItemAreaIndex,
} from '../constants/csvDepartments.ts';
import type {
  AuthUser,
  CatalogItem,
  StockReceiptDraft,
  StockReceiptRecord,
} from '../types/catalog.ts';
import {
  type ScanFeedbackMode,
  executeScanFeedback,
  triggerNativeHardwareScanner,
  unlockScanAudio,
} from '../utils/scannerFeedback.ts';
import {BarcodeScannerViewport} from './BarcodeScannerViewport.tsx';

interface StockReceivingPanelProps {
  user: AuthUser;
  isOnline: boolean;
  textScale?: number;
  feedbackMode: ScanFeedbackMode;
  onFeedbackModeChange: (mode: ScanFeedbackMode) => void;
  onOpenReports: (preset?: '7days' | '14days') => void;
  onReceiptsChanged?: (
    totalCount: number,
    expiringSoonCount: number,
    expiring7DaysCount: number,
    expiring14DaysCount: number,
  ) => void;
}

type ReceivingSubView = 'entry' | 'drafts' | 'saved';

const SAVED_PAGE_SIZE = 5;
const DRAFTS_PAGE_SIZE = 5;

function summarizeExpiryAlerts(receipts: StockReceiptRecord[]): {
  expiringSoon: number;
  expiring7Days: number;
  expiring14Days: number;
} {
  const today = getTodayDateString();
  const todayMs = new Date(`${today}T00:00:00`).getTime();
  let expiringSoon = 0;
  let expiring7Days = 0;
  let expiring14Days = 0;
  for (const r of receipts) {
    const expMs = new Date(`${r.expiryDate}T00:00:00`).getTime();
    if (Number.isNaN(expMs)) continue;
    const diffDays = Math.round((expMs - todayMs) / (1000 * 60 * 60 * 24));
    if (diffDays <= 30) expiringSoon += 1;
    if (diffDays >= 0 && diffDays <= 7) expiring7Days += 1;
    if (diffDays >= 0 && diffDays <= 14) expiring14Days += 1;
  }
  return {expiringSoon, expiring7Days, expiring14Days};
}

export function StockReceivingPanel({
  user,
  isOnline,
  textScale = 1,
  feedbackMode,
  onFeedbackModeChange,
  onOpenReports,
  onReceiptsChanged,
}: StockReceivingPanelProps) {
  const isAdmin = user.role === 'admin';
  const effectiveStoreBranch = (user.storeBranch || '').trim() || (isAdmin ? 'Head Office' : 'Main Store');
  const hasStoreAssigned = Boolean(effectiveStoreBranch);

  const [subView, setSubView] = useState<ReceivingSubView>('entry');
  const [departments, setDepartments] = useState<string[]>(() => [...DEMAADI_CSV_DEPARTMENTS]);
  const [selectedDepartment, setSelectedDepartment] = useState<string>(() =>
    loadReceivingSessionDepartment(user.id, effectiveStoreBranch),
  );
  const [selectedDepartmentArea, setSelectedDepartmentArea] = useState<string>('');
  const [areaIndexVersion, setAreaIndexVersion] = useState(0);

  const [codeInput, setCodeInput] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<CatalogItem | null>(null);
  const [scannedBarcode, setScannedBarcode] = useState<string | undefined>(undefined);

  const [receivedDate, setReceivedDate] = useState(() => getTodayDateString());
  const [cartonsInput, setCartonsInput] = useState('');
  const [qtyInput, setQtyInput] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<StockReceiptDraft[]>(() =>
    loadStockReceiptDrafts(user.id, effectiveStoreBranch),
  );
  const [draftPage, setDraftPage] = useState(0);

  const [storeReceipts, setStoreReceipts] = useState<StockReceiptRecord[]>([]);
  const [savedPage, setSavedPage] = useState(0);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const [showNameSearch, setShowNameSearch] = useState(false);
  const [nameSearchQuery, setNameSearchQuery] = useState('');
  const [nameMatches, setNameMatches] = useState<CatalogItem[]>([]);
  const [showCodeSearch, setShowCodeSearch] = useState(false);
  const [codeSearchQuery, setCodeSearchQuery] = useState('');
  const [codeMatches, setCodeMatches] = useState<CatalogItem[]>([]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const cartonsInputRef = useRef<HTMLInputElement | null>(null);
  const deptSelectRef = useRef<HTMLSelectElement | null>(null);
  const requestIdRef = useRef(0);
  const feedbackModeRef = useRef(feedbackMode);
  feedbackModeRef.current = feedbackMode;

  // Scale from standard compact 1x sizes only when the user adjusts the header scale above/below 1x
  const scaledStyle = (baseRem: number) =>
    textScale !== 1
      ? {fontSize: `calc(${baseRem}rem * ${textScale})`, lineHeight: 1.2}
      : undefined;

  useEffect(() => {
    saveStockReceiptDrafts(user.id, effectiveStoreBranch, drafts);
  }, [user.id, effectiveStoreBranch, drafts]);

  useEffect(() => {
    saveReceivingSessionDepartment(user.id, effectiveStoreBranch, selectedDepartment);
  }, [user.id, effectiveStoreBranch, selectedDepartment]);

  useEffect(() => {
    let active = true;
    void loadDemaadiItemAreaIndex().then((loaded) => {
      if (loaded && active) {
        setAreaIndexVersion((v) => v + 1);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const departmentAreaOptions = useMemo(() => {
    if (selectedDepartment.trim()) {
      const matchedDept = DEMAADI_CSV_DEPARTMENTS.find(
        (d) => d.toLowerCase() === selectedDepartment.trim().toLowerCase(),
      );
      if (matchedDept && DEMAADI_CSV_DEPARTMENT_AREAS[matchedDept]) {
        return [...DEMAADI_CSV_DEPARTMENT_AREAS[matchedDept]];
      }
    }
    return [...ALL_DEMAADI_DEPARTMENT_AREAS];
  }, [selectedDepartment]);

  const resolvedSelectedItemArea = useMemo(() => {
    void areaIndexVersion;
    if (!selectedItem) return null;
    return getDemaadiItemAreaInfo(selectedItem.itemCode, selectedItem.department);
  }, [selectedItem, areaIndexVersion]);

  const refreshStoreReceipts = useCallback(async () => {
    try {
      const [localDepts, res] = await Promise.all([
        getKnownCatalogDepartments(),
        fetchStockReceipts(isOnline, {
          branchFilter: isAdmin ? effectiveStoreBranch : undefined,
          userStoreBranch: effectiveStoreBranch,
          isAdmin,
        }),
      ]);
      const mappedSet = new Set<string>(DEMAADI_CSV_DEPARTMENTS);
      for (const raw of [...localDepts, ...res.departments]) {
        const clean = (raw || '').trim();
        if (!clean) continue;
        const parent = getDepartmentForArea(clean);
        mappedSet.add(parent || clean);
      }
      const combinedDepts = Array.from(mappedSet).sort((a, b) => a.localeCompare(b));
      setDepartments(combinedDepts);
      setStoreReceipts(res.receipts);
      setPendingOfflineCount(res.pendingCount);
      const summary = summarizeExpiryAlerts(res.receipts);
      onReceiptsChanged?.(
        res.receipts.length,
        summary.expiringSoon,
        summary.expiring7Days,
        summary.expiring14Days,
      );
    } catch {
      // Ignore transient refresh failure
    }
  }, [isOnline, isAdmin, effectiveStoreBranch, onReceiptsChanged]);

  useEffect(() => {
    void refreshStoreReceipts();
  }, [refreshStoreReceipts]);

  useEffect(() => {
    if (!showNameSearch) {
      setNameMatches([]);
      return;
    }
    const clean = nameSearchQuery.trim();
    if (!clean) {
      setNameMatches([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void searchLocalItems(clean, 3)
        .then((items) => {
          if (active) setNameMatches(items);
        })
        .catch(() => {
          if (active) setNameMatches([]);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [nameSearchQuery, showNameSearch]);

  useEffect(() => {
    if (!showCodeSearch) {
      setCodeMatches([]);
      return;
    }
    const clean = codeSearchQuery.trim();
    if (!clean) {
      setCodeMatches([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void searchLocalItems(clean, 5)
        .then((items) => {
          if (!active) return;
          const q = clean.toUpperCase();
          const sorted = [...items].sort((a, b) => {
            const aExact = a.itemCode.toUpperCase() === q ? 0 : a.itemCode.toUpperCase().startsWith(q) ? 1 : 2;
            const bExact = b.itemCode.toUpperCase() === q ? 0 : b.itemCode.toUpperCase().startsWith(q) ? 1 : 2;
            return aExact - bExact;
          });
          setCodeMatches(sorted.slice(0, 5));
        })
        .catch(() => {
          if (active) setCodeMatches([]);
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [codeSearchQuery, showCodeSearch]);

  const resetEntryForm = useCallback(() => {
    setSelectedItem(null);
    setScannedBarcode(undefined);
    setCodeInput('');
    setCartonsInput('');
    setQtyInput('');
    setExpiryDate('');
    setReceivedDate(getTodayDateString());
    setEditingDraftId(null);
  }, []);

  const ensureDepartmentSelected = useCallback((): boolean => {
    if (!hasStoreAssigned) {
      setSaveError('Your account is not assigned to a store. Ask an admin to assign your store.');
      return false;
    }
    if (!selectedDepartment.trim()) {
      setSaveError('Select a Department from the dropdown first before receiving stock.');
      deptSelectRef.current?.focus();
      return false;
    }
    return true;
  }, [hasStoreAssigned, selectedDepartment]);

  const resolveItemForReceipt = useCallback(
    async (rawCode: string) => {
      const normalized = rawCode.trim().toUpperCase();
      setCodeInput(normalized);
      setSaveSuccess(null);
      setSaveError(null);
      setLookupError(null);

      if (!ensureDepartmentSelected()) {
        return;
      }

      if (!normalized) {
        codeInputRef.current?.focus();
        return;
      }

      const reqId = ++requestIdRef.current;
      setIsLookingUp(true);
      setSubView('entry');

      try {
        const res = await lookupItemSmart(normalized, isOnline, {
          storeBranch: effectiveStoreBranch,
          username: user.username,
        });
        if (reqId !== requestIdRef.current) return;

        if (res.status === 'found' && res.item) {
          setSelectedItem(res.item);
          const areaInfo = getDemaadiItemAreaInfo(res.item.itemCode, res.item.department);
          if (areaInfo?.departmentArea) {
            setSelectedDepartmentArea(areaInfo.departmentArea);
          }
          const itemBc =
            normalized !== res.item.itemCode.trim().toUpperCase()
              ? normalized
              : res.item.barcode || res.item.barcodes?.[0];
          setScannedBarcode(itemBc);
          setReceivedDate((prev) => prev || getTodayDateString());
          setEditingDraftId(null);
          setShowNameSearch(false);
          setNameSearchQuery('');
          setNameMatches([]);
          setShowCodeSearch(false);
          setCodeSearchQuery('');
          setCodeMatches([]);
          window.setTimeout(() => {
            cartonsInputRef.current?.focus();
          }, 50);
        } else {
          setSelectedItem(null);
          setScannedBarcode(undefined);
          setLookupError(
            res.message ||
              `No item found for "${normalized}". Try "By Name" search or check the code.`,
          );
        }
      } catch {
        if (reqId === requestIdRef.current) {
          setLookupError('Could not look up item details right now.');
        }
      } finally {
        if (reqId === requestIdRef.current) {
          setIsLookingUp(false);
        }
      }
    },
    [ensureDepartmentSelected, isOnline, effectiveStoreBranch, user.username],
  );

  // Support hardware / USB / Bluetooth barcode scanners directly inside Stock Receiving
  useEffect(() => {
    let buffer = '';
    let lastKeyTime = 0;
    let burstTimer: number | null = null;

    const flush = () => {
      if (burstTimer !== null) {
        window.clearTimeout(burstTimer);
        burstTimer = null;
      }
      if (buffer.length >= 3) {
        const scanned = buffer.trim().toUpperCase();
        buffer = '';
        executeScanFeedback(feedbackModeRef.current);
        setIsScanning(false);
        void resolveItemForReceipt(scanned);
      } else {
        buffer = '';
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const focused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (focused) return;

      const now = Date.now();
      if (now - lastKeyTime > 120) buffer = '';
      lastKeyTime = now;

      if (event.key === 'Enter' || event.key === 'Tab') {
        if (buffer.length >= 3) {
          event.preventDefault();
          flush();
        } else {
          buffer = '';
        }
        return;
      }

      if (event.key.length === 1 && /^[a-zA-Z0-9\-_./]$/.test(event.key)) {
        buffer += event.key;
        if (burstTimer !== null) window.clearTimeout(burstTimer);
        if (buffer.length >= 4) {
          burstTimer = window.setTimeout(flush, 130);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      if (burstTimer !== null) window.clearTimeout(burstTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [resolveItemForReceipt]);

  const handleContainerFocusCapture = (e: FocusEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
      target.id !== 'receiving-department'
    ) {
      window.setTimeout(() => {
        target.scrollIntoView({block: 'nearest', behavior: 'smooth'});
      }, 120);
    }
  };

  const handleBarcodeDetected = useCallback(
    (scannedCode: string) => {
      setIsScanning(false);
      void resolveItemForReceipt(scannedCode);
    },
    [resolveItemForReceipt],
  );

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void resolveItemForReceipt(codeInput);
  };

  const handleStartScan = () => {
    if (!ensureDepartmentSelected()) {
      return;
    }
    unlockScanAudio();
    setCodeInput('');
    setIsScanning(true);
    triggerNativeHardwareScanner();
  };

  const handleClear = () => {
    requestIdRef.current += 1;
    setIsScanning(false);
    resetEntryForm();
    setLookupError(null);
    setSaveError(null);
    setSaveSuccess(null);
    setShowNameSearch(false);
    setNameSearchQuery('');
    setNameMatches([]);
    setShowCodeSearch(false);
    setCodeSearchQuery('');
    setCodeMatches([]);
  };

  const validateCurrentEntry = (): {
    cartons: number;
    qty: number;
    effectiveDate: string;
    expiry: string;
  } | null => {
    if (!ensureDepartmentSelected()) return null;
    if (!selectedItem) {
      setSaveError('Scan or select an item first.');
      return null;
    }
    const cartons = Number(cartonsInput);
    if (!Number.isFinite(cartons) || cartons <= 0) {
      setSaveError('Enter a valid No. of Cartons greater than 0.');
      return null;
    }
    const qty = Number(qtyInput);
    if (!Number.isFinite(qty) || qty <= 0) {
      setSaveError('Enter a valid Qty greater than 0.');
      return null;
    }
    const effectiveDate = receivedDate.trim() || getTodayDateString();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
      setSaveError('Choose a valid Date Received.');
      return null;
    }
    if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      setSaveError('Choose an Expiry Date from the system calendar.');
      return null;
    }
    return {cartons, qty, effectiveDate, expiry: expiryDate};
  };

  const handleSaveAsDraft = () => {
    setSaveError(null);
    setSaveSuccess(null);
    const valid = validateCurrentEntry();
    if (!valid || !selectedItem) return;

    const now = new Date().toISOString();
    const barcodeValue =
      scannedBarcode || selectedItem.barcode || selectedItem.barcodes?.[0] || undefined;

    const resolvedArea =
      selectedDepartmentArea ||
      getDemaadiItemAreaInfo(selectedItem.itemCode, selectedItem.department)?.departmentArea ||
      undefined;

    if (editingDraftId) {
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === editingDraftId
            ? {
                ...d,
                department: selectedDepartment,
                departmentArea: resolvedArea,
                receivedDate: valid.effectiveDate,
                itemCode: selectedItem.itemCode,
                itemName: selectedItem.itemName || selectedItem.itemCode,
                barcode: barcodeValue,
                cartons: valid.cartons,
                qty: valid.qty,
                expiryDate: valid.expiry,
                updatedAt: now,
              }
            : d,
        ),
      );
      setSaveSuccess(
        `Draft updated: ${valid.cartons} ctn · Qty ${valid.qty} · Exp ${valid.expiry} × ${selectedItem.itemName}`,
      );
    } else {
      const nextDraft: StockReceiptDraft = {
        id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        department: selectedDepartment,
        departmentArea: resolvedArea,
        receivedDate: valid.effectiveDate,
        itemCode: selectedItem.itemCode,
        itemName: selectedItem.itemName || selectedItem.itemCode,
        barcode: barcodeValue,
        cartons: valid.cartons,
        qty: valid.qty,
        expiryDate: valid.expiry,
        storeBranch: effectiveStoreBranch,
        createdAt: now,
        updatedAt: now,
      };
      setDrafts((prev) => [nextDraft, ...prev]);
      setSaveSuccess(
        `Added to Drafts: ${valid.cartons} ctn · Qty ${valid.qty} · Exp ${valid.expiry} × ${selectedItem.itemName}`,
      );
    }

    resetEntryForm();
    setDraftPage(0);
  };

  const handleEditDraft = (draft: StockReceiptDraft) => {
    setSaveError(null);
    setSaveSuccess(null);
    setSelectedDepartment(draft.department);
    setSelectedDepartmentArea(
      draft.departmentArea ||
        getDemaadiItemAreaInfo(draft.itemCode, draft.department)?.departmentArea ||
        '',
    );
    setSelectedItem({
      itemCode: draft.itemCode,
      itemName: draft.itemName,
      barcode: draft.barcode,
      barcodes: draft.barcode ? [draft.barcode] : undefined,
      department: draft.department,
      sellingPrice: '',
      promoPrice: '',
      packSize: '',
      type: '',
      grnDate: '',
      penPo: '0',
      wh: '0',
      shop: '0',
      sales: '0',
      origin: 'live',
    });
    setScannedBarcode(draft.barcode);
    setCodeInput(draft.barcode || draft.itemCode);
    setReceivedDate(draft.receivedDate);
    setCartonsInput(String(draft.cartons));
    setQtyInput(String(draft.qty ?? draft.cartons));
    setExpiryDate(draft.expiryDate);
    setEditingDraftId(draft.id);
    setShowNameSearch(false);
    setSubView('entry');
    window.setTimeout(() => {
      cartonsInputRef.current?.focus();
    }, 50);
  };

  const handleDeleteDraft = (draftId: string) => {
    setDrafts((prev) => prev.filter((d) => d.id !== draftId));
    if (editingDraftId === draftId) {
      resetEntryForm();
    }
  };

  const commitDraftToSaved = async (draft: StockReceiptDraft) => {
    setSaveError(null);
    setSaveSuccess(null);
    setIsSaving(true);
    try {
      const {receipt, savedOffline} = await saveStockReceipt(
        {
          itemCode: draft.itemCode,
          itemName: draft.itemName,
          barcode: draft.barcode,
          department: draft.department,
          departmentArea:
            draft.departmentArea ||
            getDemaadiItemAreaInfo(draft.itemCode, draft.department)?.departmentArea ||
            undefined,
          cartons: draft.cartons,
          quantity: draft.qty ?? draft.cartons,
          receivedDate: draft.receivedDate,
          expiryDate: draft.expiryDate,
          storeBranch: effectiveStoreBranch,
          receivedBy: user.email,
          receivedByName: user.fullName || user.username,
        },
        isOnline,
      );
      setDrafts((prev) => prev.filter((d) => d.id !== draft.id));
      if (editingDraftId === draft.id) {
        resetEntryForm();
      }
      void saveScanToD1(
        {
          barcode: receipt.barcode || receipt.itemCode,
          itemCode: receipt.itemCode,
          productName: receipt.itemName,
          price: '',
          store: 'Demaadi',
          department: receipt.department,
          cartons: receipt.cartons,
          quantity: receipt.quantity,
          expiryDate: receipt.expiryDate,
          receiptDate: receipt.receivedDate,
          entryDate: getTodayDateString(),
          userId: user.id,
          username: user.username,
        },
        typeof navigator === 'undefined' ? isOnline : navigator.onLine,
      );
      executeScanFeedback(feedbackModeRef.current);
      setSaveSuccess(
        `Saved (locked): ${receipt.cartons ?? receipt.quantity} ctn · Qty ${receipt.quantity} · Exp ${receipt.expiryDate} × ${receipt.itemName}${
          savedOffline ? ' — offline queue' : ''
        }`,
      );
      setSavedPage(0);
      await refreshStoreReceipts();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save draft.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAllDrafts = async () => {
    if (drafts.length === 0) return;
    setSaveError(null);
    setSaveSuccess(null);
    setIsSaving(true);
    let savedCount = 0;
    const failed: StockReceiptDraft[] = [];

    try {
      for (const draft of drafts) {
        try {
          const {receipt} = await saveStockReceipt(
            {
              itemCode: draft.itemCode,
              itemName: draft.itemName,
              barcode: draft.barcode,
              department: draft.department,
              departmentArea:
                draft.departmentArea ||
                getDemaadiItemAreaInfo(draft.itemCode, draft.department)?.departmentArea ||
                undefined,
              cartons: draft.cartons,
              quantity: draft.qty ?? draft.cartons,
              receivedDate: draft.receivedDate,
              expiryDate: draft.expiryDate,
              storeBranch: effectiveStoreBranch,
              receivedBy: user.email,
              receivedByName: user.fullName || user.username,
            },
            isOnline,
          );
          void saveScanToD1(
            {
              barcode: receipt.barcode || receipt.itemCode,
              itemCode: receipt.itemCode,
              productName: receipt.itemName,
              price: '',
              store: 'Demaadi',
              department: receipt.department,
              cartons: receipt.cartons,
              quantity: receipt.quantity,
              expiryDate: receipt.expiryDate,
              receiptDate: receipt.receivedDate,
              entryDate: getTodayDateString(),
              userId: user.id,
              username: user.username,
            },
            typeof navigator === 'undefined' ? isOnline : navigator.onLine,
          );
          savedCount += 1;
        } catch {
          failed.push(draft);
        }
      }
      setDrafts(failed);
      if (savedCount > 0) {
        executeScanFeedback(feedbackModeRef.current);
        setSaveSuccess(
          `Saved ${savedCount} ${savedCount === 1 ? 'entry' : 'entries'} permanently to ${effectiveStoreBranch} (locked).`,
        );
        setSavedPage(0);
        await refreshStoreReceipts();
      }
      if (failed.length > 0) {
        setSaveError(`${failed.length} draft entries could not be saved and remain in Drafts.`);
      } else {
        setSubView('saved');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDirectSavePermanent = async (e: FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    setSaveSuccess(null);
    const valid = validateCurrentEntry();
    if (!valid || !selectedItem) return;

    setIsSaving(true);
    try {
      const barcodeValue =
        scannedBarcode || selectedItem.barcode || selectedItem.barcodes?.[0] || undefined;
      const {receipt, savedOffline} = await saveStockReceipt(
        {
          itemCode: selectedItem.itemCode,
          itemName: selectedItem.itemName || selectedItem.itemCode,
          barcode: barcodeValue,
          department: selectedDepartment,
          departmentArea:
            selectedDepartmentArea ||
            getDemaadiItemAreaInfo(selectedItem.itemCode, selectedItem.department)
              ?.departmentArea ||
            undefined,
          cartons: valid.cartons,
          quantity: valid.qty,
          receivedDate: valid.effectiveDate,
          expiryDate: valid.expiry,
          storeBranch: effectiveStoreBranch,
          receivedBy: user.email,
          receivedByName: user.fullName || user.username,
        },
        isOnline,
      );

      if (editingDraftId) {
        setDrafts((prev) => prev.filter((d) => d.id !== editingDraftId));
      }

      void saveScanToD1(
        {
          barcode: receipt.barcode || receipt.itemCode,
          itemCode: receipt.itemCode,
          productName: receipt.itemName,
          price: selectedItem.promoPrice || selectedItem.sellingPrice || '',
          store: 'Demaadi',
          department: receipt.department,
          cartons: receipt.cartons,
          quantity: receipt.quantity,
          expiryDate: receipt.expiryDate,
          receiptDate: receipt.receivedDate,
          entryDate: getTodayDateString(),
          userId: user.id,
          username: user.username,
        },
        typeof navigator === 'undefined' ? isOnline : navigator.onLine,
      );

      executeScanFeedback(feedbackModeRef.current);
      setSaveSuccess(
        `Saved (locked): ${receipt.cartons ?? receipt.quantity} ctn · Qty ${receipt.quantity} · Exp ${receipt.expiryDate} × ${receipt.itemName}${
          savedOffline ? ' — offline queue' : ''
        }`,
      );
      resetEntryForm();
      setSavedPage(0);
      await refreshStoreReceipts();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save stock receipt.');
    } finally {
      setIsSaving(false);
    }
  };

  const selectLocalMatch = (item: CatalogItem) => {
    if (!ensureDepartmentSelected()) return;
    setSelectedItem(item);
    setScannedBarcode(item.barcode || item.barcodes?.[0]);
    setCodeInput(item.barcode || item.itemCode);
    setReceivedDate((prev) => prev || getTodayDateString());
    setEditingDraftId(null);
    setLookupError(null);
    setSaveError(null);
    setSaveSuccess(null);
    setShowNameSearch(false);
    setNameSearchQuery('');
    setNameMatches([]);
    setShowCodeSearch(false);
    setCodeSearchQuery('');
    setCodeMatches([]);
    setSubView('entry');
    window.setTimeout(() => {
      cartonsInputRef.current?.focus();
    }, 50);
  };

  const totalDraftPages = Math.max(1, Math.ceil(drafts.length / DRAFTS_PAGE_SIZE));
  const safeDraftPage = Math.min(draftPage, totalDraftPages - 1);
  const pagedDrafts = useMemo(
    () =>
      drafts.slice(
        safeDraftPage * DRAFTS_PAGE_SIZE,
        safeDraftPage * DRAFTS_PAGE_SIZE + DRAFTS_PAGE_SIZE,
      ),
    [drafts, safeDraftPage],
  );

  const totalSavedPages = Math.max(1, Math.ceil(storeReceipts.length / SAVED_PAGE_SIZE));
  const safeSavedPage = Math.min(savedPage, totalSavedPages - 1);
  const pagedSaved = useMemo(
    () =>
      storeReceipts.slice(
        safeSavedPage * SAVED_PAGE_SIZE,
        safeSavedPage * SAVED_PAGE_SIZE + SAVED_PAGE_SIZE,
      ),
    [storeReceipts, safeSavedPage],
  );

  const expiryAlertSummary = useMemo(
    () => summarizeExpiryAlerts(storeReceipts),
    [storeReceipts],
  );

  const isDepartmentLockedByDrafts = drafts.length > 0 || Boolean(editingDraftId);

  return (
    <div
      ref={containerRef}
      onFocusCapture={handleContainerFocusCapture}
      className="receipt-standard-scale flex flex-1 flex-col justify-between gap-2 sm:gap-3 lg:grid lg:grid-cols-12 lg:items-start lg:gap-5"
    >
      {/* Left: Scanner + Action Bar (below scanner on mobile, left column on desktop) */}
      <div className="flex shrink-0 flex-col gap-2 sm:gap-3 lg:col-span-5 lg:gap-0 lg:space-y-3">
        <BarcodeScannerViewport
          barcode={codeInput}
          isScanning={isScanning}
          isLoading={isLookingUp}
          inputRef={codeInputRef}
          feedbackMode={feedbackMode}
          onFeedbackModeChange={onFeedbackModeChange}
          onBarcodeChange={(val) => setCodeInput(val)}
          onSubmitLookup={handleFormSubmit}
          onBarcodeDetected={handleBarcodeDetected}
        />

        {/* Mobile Action Bar (positioned immediately below scanner, above Stock Receipt & Expiry card) */}
        <div className="grid shrink-0 grid-cols-2 gap-2.5 lg:hidden">
          <button
            type="button"
            onClick={handleClear}
            style={scaledStyle(0.875)}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-[#FCD223] px-4 py-1.5 text-sm font-bold text-[#0B1220] shadow-xs transition-colors hover:bg-[#F2C60D] active:scale-[0.99] whitespace-nowrap shrink-0 sm:min-h-13 sm:text-base"
          >
            <RotateCcw className="h-4 w-4 sm:h-5 sm:w-5" />
            <span>Clear</span>
          </button>

          <button
            type="button"
            onClick={isScanning ? () => setIsScanning(false) : handleStartScan}
            style={scaledStyle(0.875)}
            className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-4 py-1.5 text-sm font-bold text-white shadow-xs transition-colors active:scale-[0.99] whitespace-nowrap shrink-0 sm:min-h-13 sm:text-base ${
              isScanning ? 'bg-slate-800 hover:bg-slate-900' : 'bg-[#EA3829] hover:bg-[#D52C1E]'
            }`}
          >
            {isScanning ? (
              <Square className="h-4 w-4 sm:h-5 sm:w-5" />
            ) : (
              <ScanBarcode className="h-4 w-4 sm:h-5 sm:w-5" />
            )}
            <span>{isScanning ? 'Stop Scan' : 'Scan'}</span>
          </button>
        </div>

        <div className="hidden grid-cols-2 gap-3 lg:grid">
          <button
            type="button"
            onClick={handleClear}
            style={scaledStyle(1)}
            className="inline-flex min-h-[54px] items-center justify-center gap-2 rounded-2xl bg-[#FCD223] px-5 py-3 text-base font-bold text-[#0B1220] shadow-xs transition-colors hover:bg-[#F2C60D] active:scale-[0.99] whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-5 w-5" />
            <span>Clear</span>
          </button>

          <button
            type="button"
            onClick={isScanning ? () => setIsScanning(false) : handleStartScan}
            style={scaledStyle(1)}
            className={`inline-flex min-h-[54px] items-center justify-center gap-2 rounded-2xl px-5 py-3 text-base font-bold text-white shadow-xs transition-colors active:scale-[0.99] whitespace-nowrap shrink-0 ${
              isScanning ? 'bg-slate-800 hover:bg-slate-900' : 'bg-[#EA3829] hover:bg-[#D52C1E]'
            }`}
          >
            {isScanning ? <Square className="h-5 w-5" /> : <ScanBarcode className="h-5 w-5" />}
            <span>{isScanning ? 'Stop Scan' : 'Scan'}</span>
          </button>
        </div>
      </div>

      {/* Right: Department Setup + Entry / Drafts / Store Saved Panel */}
      <div className="flex flex-1 flex-col justify-between gap-2 sm:gap-3 lg:col-span-7">
        <section className="flex flex-1 flex-col justify-between rounded-2xl border border-slate-200 bg-white p-2.5 sm:p-4">
          {/* Top Bar: Store + Pre-Receiving Department Selector + Tabs */}
          <div className="shrink-0 space-y-1.5 border-b border-slate-100 pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2
                  style={scaledStyle(0.95)}
                  className="font-display text-sm font-extrabold text-[#0B1220] sm:text-base"
                >
                  Stock Receipt &amp; Expiry
                </h2>
                <p
                  style={scaledStyle(0.75)}
                  className="text-[11px] font-medium text-slate-500 sm:text-xs"
                >
                  Store:{' '}
                  <strong className="text-slate-700">
                    {effectiveStoreBranch || 'Unassigned'}
                  </strong>
                </p>
              </div>

              <div className="flex flex-wrap shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (ensureDepartmentSelected()) {
                      setShowCodeSearch(false);
                      setShowNameSearch((prev) => !prev);
                      setSubView('entry');
                    }
                  }}
                  style={scaledStyle(0.75)}
                  className={`inline-flex min-h-8 items-center gap-1 rounded-xl border px-2.5 py-1 text-[11px] font-bold transition-colors whitespace-nowrap sm:text-xs ${
                    showNameSearch
                      ? 'theme-accent-btn border-transparent'
                      : 'border-[var(--theme-border)] bg-[var(--theme-surface-alt)] text-[var(--theme-ink)] hover:opacity-90'
                  }`}
                >
                  {showNameSearch ? <X className="h-3.5 w-3.5" /> : <Search className="h-3.5 w-3.5" />}
                  <span>By Name</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (ensureDepartmentSelected()) {
                      setShowNameSearch(false);
                      setShowCodeSearch((prev) => !prev);
                      setSubView('entry');
                    }
                  }}
                  style={scaledStyle(0.75)}
                  className={`inline-flex min-h-8 items-center gap-1 rounded-xl border px-2.5 py-1 text-[11px] font-bold transition-colors whitespace-nowrap sm:text-xs ${
                    showCodeSearch
                      ? 'theme-accent-btn border-transparent'
                      : 'border-[var(--theme-border)] bg-[var(--theme-surface-alt)] text-[var(--theme-ink)] hover:opacity-90'
                  }`}
                >
                  {showCodeSearch ? <X className="h-3.5 w-3.5" /> : <Hash className="h-3.5 w-3.5" />}
                  <span>By Code</span>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenReports()}
                  style={scaledStyle(0.75)}
                  className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-surface-alt)] px-2.5 py-1 text-[11px] font-bold text-[var(--theme-ink)] hover:opacity-90 whitespace-nowrap sm:text-xs"
                >
                  <span>Reports</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Department & Department Area Selectors — derived from Demaadi_110f6dfa.csv */}
            <div className="flex flex-col gap-1.5">
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <label
                    htmlFor="receiving-department"
                    style={scaledStyle(0.75)}
                    className="shrink-0 text-[11px] font-bold text-slate-600 sm:text-xs"
                  >
                    Dept:
                  </label>
                  <select
                    ref={deptSelectRef}
                    id="receiving-department"
                    value={selectedDepartment}
                    disabled={!hasStoreAssigned || isDepartmentLockedByDrafts}
                    onChange={(e) => {
                      const nextDept = e.target.value;
                      setSelectedDepartment(nextDept);
                      if (nextDept && selectedDepartmentArea) {
                        const matched = DEMAADI_CSV_DEPARTMENTS.find(
                          (d) => d.toLowerCase() === nextDept.toLowerCase(),
                        );
                        const allowed = matched ? DEMAADI_CSV_DEPARTMENT_AREAS[matched] || [] : [];
                        if (
                          allowed.length > 0 &&
                          !allowed.some(
                            (a) => a.toLowerCase() === selectedDepartmentArea.toLowerCase(),
                          )
                        ) {
                          setSelectedDepartmentArea('');
                        }
                      } else if (!nextDept) {
                        setSelectedDepartmentArea('');
                      }
                      setSaveError(null);
                    }}
                    style={scaledStyle(0.75)}
                    className={`min-h-8 min-w-0 flex-1 rounded-xl border px-2 py-1 text-xs font-bold focus:outline-none ${
                      !selectedDepartment
                        ? 'border-[#C8161D] bg-[#FFF5F5] text-[#C8161D]'
                        : 'border-slate-200 bg-slate-50 text-slate-900 focus:border-[#C8161D] focus:bg-white'
                    } disabled:opacity-75`}
                  >
                    <option value="">-- Select Department --</option>
                    {departments.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex min-w-0 items-center gap-1.5">
                  <label
                    htmlFor="receiving-department-area"
                    style={scaledStyle(0.75)}
                    className="shrink-0 text-[11px] font-bold text-slate-600 sm:text-xs"
                  >
                    Area:
                  </label>
                  <select
                    id="receiving-department-area"
                    value={selectedDepartmentArea}
                    disabled={!hasStoreAssigned}
                    onChange={(e) => {
                      const nextArea = e.target.value;
                      setSelectedDepartmentArea(nextArea);
                      if (nextArea && !selectedDepartment && !isDepartmentLockedByDrafts) {
                        const parentDept = getDepartmentForArea(nextArea);
                        if (parentDept) {
                          setSelectedDepartment(parentDept);
                        }
                      }
                      setSaveError(null);
                    }}
                    style={scaledStyle(0.75)}
                    className="min-h-8 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none disabled:opacity-75"
                  >
                    <option value="">
                      {selectedDepartment ? '-- All Areas in Dept --' : '-- Department Area --'}
                    </option>
                    {departmentAreaOptions.map((area) => (
                      <option key={area} value={area}>
                        {area}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Sub-view Tabs: Entry | Drafts | Store Log */}
              <div className="flex flex-wrap shrink-0 gap-1 rounded-xl bg-slate-100 p-0.5">
                <button
                  type="button"
                  onClick={() => setSubView('entry')}
                  style={scaledStyle(0.75)}
                  className={`min-h-7 flex-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors whitespace-nowrap sm:flex-initial ${
                    subView === 'entry'
                      ? 'bg-white text-[#0B1220] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Entry
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowNameSearch(false);
                    setShowCodeSearch(false);
                    setSubView('drafts');
                  }}
                  style={scaledStyle(0.75)}
                  className={`min-h-7 flex-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors whitespace-nowrap sm:flex-initial ${
                    subView === 'drafts'
                      ? 'bg-white text-[#0B1220] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Drafts ({drafts.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowNameSearch(false);
                    setShowCodeSearch(false);
                    setSubView('saved');
                  }}
                  style={scaledStyle(0.75)}
                  className={`min-h-7 flex-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors whitespace-nowrap sm:flex-initial ${
                    subView === 'saved'
                      ? 'bg-white text-[#0B1220] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Log ({storeReceipts.length})
                </button>
              </div>
            </div>
          </div>

          {/* Middle Content Area */}
          <div className="flex flex-1 flex-col justify-center gap-2 py-2">
            {(expiryAlertSummary.expiring7Days > 0 || expiryAlertSummary.expiring14Days > 0) && (
              <div
                role="status"
                style={scaledStyle(0.72)}
                className={`flex shrink-0 flex-wrap items-center justify-between gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold sm:text-xs ${
                  expiryAlertSummary.expiring7Days > 0
                    ? 'border-red-300 bg-red-50 text-[#C8161D]'
                    : 'border-amber-300 bg-[#FFF7DA] text-[#8C4A0B]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>Expiry Alert:</span>
                </span>
                <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
                  <button
                    type="button"
                    onClick={() => onOpenReports('7days')}
                    className={`rounded-lg px-2 py-0.5 whitespace-nowrap ${
                      expiryAlertSummary.expiring7Days > 0
                        ? 'bg-[#C8161D] text-white hover:bg-[#a91218]'
                        : 'bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    Next 7 days: {expiryAlertSummary.expiring7Days}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenReports('14days')}
                    className={`rounded-lg px-2 py-0.5 whitespace-nowrap ${
                      expiryAlertSummary.expiring14Days > 0
                        ? 'bg-[#D97706] text-white hover:bg-[#b45309]'
                        : 'bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    Next 14 days: {expiryAlertSummary.expiring14Days}
                  </button>
                </div>
              </div>
            )}

            {saveSuccess && (
              <div
                role="status"
                style={scaledStyle(0.75)}
                className="shrink-0 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900 sm:text-xs"
              >
                {saveSuccess}
              </div>
            )}

            {lookupError && (
              <div
                role="alert"
                style={scaledStyle(0.75)}
                className="shrink-0 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-900 sm:text-xs"
              >
                {lookupError}
              </div>
            )}

            {saveError && (
              <div
                role="alert"
                style={scaledStyle(0.75)}
                className="shrink-0 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] font-semibold text-red-800 sm:text-xs"
              >
                {saveError}
              </div>
            )}

            {!hasStoreAssigned ? (
              <div
                style={scaledStyle(0.75)}
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-center text-xs font-semibold text-red-800"
              >
                Your staff account has no store assigned yet. An administrator must assign your store
                before stock receipts can be recorded or viewed.
              </div>
            ) : subView === 'drafts' ? (
              <div className="flex flex-1 flex-col justify-between gap-2">
                {drafts.length === 0 ? (
                  <div className="my-auto rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-center">
                    <p
                      style={scaledStyle(0.8)}
                      className="text-xs font-bold text-slate-800 sm:text-sm"
                    >
                      No draft entries yet
                    </p>
                    <p style={scaledStyle(0.7)} className="mt-0.5 text-[11px] text-slate-500">
                      Scan an item on Entry and tap Save as Draft.
                    </p>
                  </div>
                ) : (
                  <>
                    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                      {pagedDrafts.map((draft) => (
                        <li
                          key={draft.id}
                          className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 flex-1">
                            <p
                              style={scaledStyle(0.75)}
                              className="text-xs font-bold text-[#0B1220] break-words"
                            >
                              {draft.itemName}
                            </p>
                            <div
                              style={scaledStyle(0.68)}
                              className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-600 tabular-nums"
                            >
                              <span>Rec {draft.receivedDate}</span>
                              <span aria-hidden="true">·</span>
                              <span>{draft.cartons} ctn</span>
                              <span aria-hidden="true">·</span>
                              <span>Qty {draft.qty ?? draft.cartons}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-bold text-[#C8161D]">
                                Exp {draft.expiryDate}
                              </span>
                            </div>
                            <div
                              style={scaledStyle(0.64)}
                              className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-semibold text-slate-500"
                            >
                              <span>Dept: {draft.department}</span>
                              {(draft.departmentArea ||
                                getDemaadiItemAreaInfo(draft.itemCode, draft.department)
                                  ?.departmentArea) && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    Area:{' '}
                                    {draft.departmentArea ||
                                      getDemaadiItemAreaInfo(draft.itemCode, draft.department)
                                        ?.departmentArea}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap shrink-0 items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleEditDraft(draft)}
                              title="Edit draft"
                              className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                            >
                              <FileEdit className="h-3 w-3" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteDraft(draft.id)}
                              title="Discard draft"
                              className="inline-flex min-h-7 items-center justify-center rounded-lg border border-red-200 bg-red-50 px-1.5 py-1 text-[11px] font-bold text-red-700 hover:bg-red-100"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => void commitDraftToSaved(draft)}
                              className="inline-flex min-h-7 items-center gap-1 rounded-lg bg-[#0F8A4B] px-2 py-1 text-[11px] font-bold text-white hover:bg-[#0c723e] disabled:opacity-60"
                            >
                              <Save className="h-3 w-3" />
                              <span>Save</span>
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>

                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                        <button
                          type="button"
                          disabled={safeDraftPage === 0}
                          onClick={() => setDraftPage((p) => Math.max(0, p - 1))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white disabled:opacity-40"
                          aria-label="Previous drafts page"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <span className="font-mono tabular-nums">
                          {safeDraftPage + 1}/{totalDraftPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeDraftPage >= totalDraftPages - 1}
                          onClick={() => setDraftPage((p) => Math.min(totalDraftPages - 1, p + 1))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white disabled:opacity-40"
                          aria-label="Next drafts page"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleSaveAllDrafts()}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-xl bg-[#C8161D] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#a91218] disabled:opacity-60 whitespace-nowrap"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>{isSaving ? 'Saving...' : `Save All (${drafts.length})`}</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : subView === 'saved' ? (
              <div className="flex flex-1 flex-col justify-between gap-2">
                {storeReceipts.length === 0 ? (
                  <div className="my-auto rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-center">
                    <p
                      style={scaledStyle(0.8)}
                      className="text-xs font-bold text-slate-800 sm:text-sm"
                    >
                      No saved receipts for {effectiveStoreBranch}
                    </p>
                    <p style={scaledStyle(0.7)} className="mt-0.5 text-[11px] text-slate-500">
                      Saved entries are shared store-wide and locked.
                    </p>
                  </div>
                ) : (
                  <>
                    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                      {pagedSaved.map((rec) => (
                        <li
                          key={rec.id}
                          className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 flex-1">
                            <p
                              style={scaledStyle(0.75)}
                              className="text-xs font-bold text-[#0B1220] break-words"
                            >
                              {rec.itemName}
                            </p>
                            <div
                              style={scaledStyle(0.68)}
                              className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-600 tabular-nums"
                            >
                              <span>Rec {rec.receivedDate}</span>
                              <span aria-hidden="true">·</span>
                              <span>{rec.cartons ?? rec.quantity} ctn</span>
                              <span aria-hidden="true">·</span>
                              <span>Qty {rec.quantity}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-bold text-[#C8161D]">
                                Exp {rec.expiryDate}
                              </span>
                            </div>
                            <div
                              style={scaledStyle(0.64)}
                              className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-semibold text-slate-500"
                            >
                              <span>
                                Dept:{' '}
                                {getDemaadiItemAreaInfo(rec.itemCode, rec.department)?.department ||
                                  rec.department}
                              </span>
                              {(rec.departmentArea ||
                                getDemaadiItemAreaInfo(rec.itemCode, rec.department)
                                  ?.departmentArea) && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    Area:{' '}
                                    {rec.departmentArea ||
                                      getDemaadiItemAreaInfo(rec.itemCode, rec.department)
                                        ?.departmentArea}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 self-end text-[10px] font-bold text-slate-500 whitespace-nowrap sm:self-center">
                            <Lock className="h-3 w-3" />
                            <span>Locked</span>
                          </span>
                        </li>
                      ))}
                    </ul>

                    <div className="flex shrink-0 items-center justify-between gap-2 text-[11px] font-semibold text-slate-600">
                      <span className="truncate">{effectiveStoreBranch} (read-only)</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={safeSavedPage === 0}
                          onClick={() => setSavedPage((p) => Math.max(0, p - 1))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white disabled:opacity-40"
                          aria-label="Previous saved receipts page"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <span className="font-mono tabular-nums">
                          {safeSavedPage + 1}/{totalSavedPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeSavedPage >= totalSavedPages - 1}
                          onClick={() => setSavedPage((p) => Math.min(totalSavedPages - 1, p + 1))}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white disabled:opacity-40"
                          aria-label="Next saved receipts page"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : showNameSearch ? (
              <div className="flex flex-col gap-2">
                <div className="relative shrink-0">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    autoFocus
                    value={nameSearchQuery}
                    onChange={(e) => setNameSearchQuery(e.target.value)}
                    placeholder="Type item name or code..."
                    style={scaledStyle(0.8)}
                    className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                  />
                </div>
                {nameMatches.length > 0 ? (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                    {nameMatches.map((match) => (
                      <li key={match.itemCode}>
                        <button
                          type="button"
                          onClick={() => selectLocalMatch(match)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50"
                        >
                          <div className="min-w-0 flex-1">
                            <p
                              style={scaledStyle(0.75)}
                              className="truncate text-xs font-bold text-slate-900"
                            >
                              {match.itemName || match.itemCode}
                            </p>
                            <p
                              style={scaledStyle(0.68)}
                              className="truncate font-mono text-[11px] text-slate-500"
                            >
                              {match.itemCode}
                              {match.barcode ? ` · ${match.barcode}` : ''}
                            </p>
                          </div>
                          <span className="shrink-0 text-[11px] font-bold text-[#C8161D]">
                            Select
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p style={scaledStyle(0.75)} className="py-3 text-center text-xs text-slate-500">
                    {nameSearchQuery.trim()
                      ? 'No matching items found.'
                      : 'Start typing a product name to pick an item.'}
                  </p>
                )}
              </div>
            ) : showCodeSearch ? (
              <div className="flex flex-col gap-2">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (codeSearchQuery.trim()) {
                      void resolveItemForReceipt(codeSearchQuery);
                    }
                  }}
                  className="flex shrink-0 items-center gap-1.5"
                >
                  <div className="relative flex-1">
                    <Hash className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      inputMode="text"
                      autoFocus
                      value={codeSearchQuery}
                      onChange={(e) => setCodeSearchQuery(e.target.value)}
                      placeholder="Enter item code or barcode..."
                      style={scaledStyle(0.8)}
                      className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 font-mono text-xs text-slate-900 focus:border-[var(--theme-accent)] focus:bg-white focus:outline-none sm:text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isLookingUp || !codeSearchQuery.trim()}
                    style={scaledStyle(0.75)}
                    className="theme-accent-btn inline-flex h-9 shrink-0 items-center gap-1 rounded-xl px-3 text-xs font-bold disabled:opacity-50 whitespace-nowrap"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>{isLookingUp ? 'Finding...' : 'Find'}</span>
                  </button>
                </form>
                {codeMatches.length > 0 ? (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                    {codeMatches.map((match) => (
                      <li key={match.itemCode}>
                        <button
                          type="button"
                          onClick={() => selectLocalMatch(match)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50"
                        >
                          <div className="min-w-0 flex-1">
                            <p
                              style={scaledStyle(0.75)}
                              className="truncate font-mono text-xs font-extrabold text-[var(--theme-accent-ink)]"
                            >
                              {match.itemCode}
                              {match.barcode ? ` · ${match.barcode}` : ''}
                            </p>
                            <p
                              style={scaledStyle(0.72)}
                              className="truncate text-xs font-semibold text-slate-800"
                            >
                              {match.itemName || match.itemCode}
                            </p>
                          </div>
                          <span className="shrink-0 text-[11px] font-bold text-[var(--theme-accent)]">
                            Select
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p style={scaledStyle(0.75)} className="py-3 text-center text-xs text-slate-500">
                    {codeSearchQuery.trim()
                      ? 'Press Find to check live catalog & database for this code.'
                      : 'Enter an exact item code or barcode to look up instantly.'}
                  </p>
                )}
              </div>
            ) : !selectedDepartment ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#C8161D]/40 bg-[#FFF8F8] px-4 py-4 text-center sm:py-6">
                <PackageCheck className="h-7 w-7 text-[#C8161D]" />
                <p
                  style={scaledStyle(0.875)}
                  className="mt-1.5 text-xs font-bold text-[#0B1220] sm:text-sm"
                >
                  Choose a Department first
                </p>
                <p
                  style={scaledStyle(0.72)}
                  className="mt-0.5 max-w-md text-[11px] text-slate-600 sm:text-xs"
                >
                  Select the department above once before scanning items and recording expiry dates.
                </p>
              </div>
            ) : !selectedItem ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-center sm:py-6">
                <PackageCheck className="h-7 w-7 text-slate-400" />
                <p
                  style={scaledStyle(0.875)}
                  className="mt-1.5 text-xs font-bold text-slate-800 sm:text-sm"
                >
                  Ready to scan ({selectedDepartment})
                </p>
                <p
                  style={scaledStyle(0.72)}
                  className="mt-0.5 max-w-md text-[11px] text-slate-500 sm:text-xs"
                >
                  Scan an item to fill code and description, then enter Date Received, Expiry
                  Date, No. of Cartons, and Qty.
                </p>
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleDirectSavePermanent(e)}
                className="flex flex-col gap-2"
              >
                {/* System-generated Item Code + Description */}
                <div className="rounded-xl border border-[#8FCBFF] bg-[#EAF5FF] px-3 py-2">
                  <p
                    style={scaledStyle(0.875)}
                    className="truncate font-display text-xs font-extrabold text-[#0B1220] uppercase sm:text-sm"
                  >
                    {selectedItem.itemName || 'UNNAMED CATALOG ITEM'}
                  </p>
                  <div
                    style={scaledStyle(0.72)}
                    className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600 sm:text-xs"
                  >
                    <span>
                      Code:{' '}
                      <strong className="font-mono text-[#0B1220]">{selectedItem.itemCode}</strong>
                    </span>
                    {(scannedBarcode || selectedItem.barcode) && (
                      <span>
                        BC:{' '}
                        <strong className="font-mono text-[#0B1220]">
                          {scannedBarcode || selectedItem.barcode}
                        </strong>
                      </span>
                    )}
                    <span>
                      Dept: <strong className="text-[#0B1220]">{selectedDepartment}</strong>
                    </span>
                    {(selectedDepartmentArea || resolvedSelectedItemArea?.departmentArea) && (
                      <span>
                        Area:{' '}
                        <strong className="text-[#0B1220]">
                          {selectedDepartmentArea || resolvedSelectedItemArea?.departmentArea}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>

                {/* Date Received + Expiry Date + No. of Cartons + Qty */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor="receipt-date"
                      style={scaledStyle(0.7)}
                      className="block text-[11px] font-bold text-slate-700"
                    >
                      Date Received
                    </label>
                    <input
                      id="receipt-date"
                      type="date"
                      required
                      value={receivedDate}
                      onChange={(e) => setReceivedDate(e.target.value)}
                      style={scaledStyle(0.8)}
                      className="mt-0.5 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none sm:min-h-10 sm:text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="receipt-expiry-date"
                      style={scaledStyle(0.7)}
                      className="block text-[11px] font-bold text-slate-700"
                    >
                      Expiry Date
                    </label>
                    <input
                      id="receipt-expiry-date"
                      type="date"
                      required
                      value={expiryDate}
                      onChange={(e) => setExpiryDate(e.target.value)}
                      style={scaledStyle(0.8)}
                      className="mt-0.5 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none sm:min-h-10 sm:text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="receipt-cartons"
                      style={scaledStyle(0.7)}
                      className="block text-[11px] font-bold text-slate-700"
                    >
                      No. of Cartons
                    </label>
                    <input
                      ref={cartonsInputRef}
                      id="receipt-cartons"
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={cartonsInput}
                      onChange={(e) => setCartonsInput(e.target.value)}
                      placeholder="e.g. 12"
                      style={scaledStyle(0.8)}
                      className="mt-0.5 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none sm:min-h-10 sm:text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="receipt-qty"
                      style={scaledStyle(0.7)}
                      className="block text-[11px] font-bold text-slate-700"
                    >
                      Qty
                    </label>
                    <input
                      id="receipt-qty"
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={qtyInput}
                      onChange={(e) => setQtyInput(e.target.value)}
                      placeholder="e.g. 240"
                      style={scaledStyle(0.8)}
                      className="mt-0.5 min-h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:border-[#C8161D] focus:outline-none sm:min-h-10 sm:text-sm"
                    />
                  </div>
                </div>

                {/* Draft / Save Permanently Actions */}
                <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={resetEntryForm}
                    style={scaledStyle(0.72)}
                    className="inline-flex min-h-9 items-center justify-center rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveAsDraft}
                    style={scaledStyle(0.72)}
                    className="inline-flex min-h-9 items-center justify-center gap-1 rounded-xl border border-[#0B63B8] bg-[#EAF5FF] px-3 py-1.5 text-xs font-bold text-[#0B63B8] hover:bg-[#dbeeff] whitespace-nowrap"
                  >
                    <FileEdit className="h-3.5 w-3.5" />
                    <span>{editingDraftId ? 'Update Draft' : 'Save as Draft'}</span>
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    style={scaledStyle(0.72)}
                    className="inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#C8161D] px-3.5 py-1.5 text-xs font-bold text-white transition-colors hover:bg-[#a91218] disabled:opacity-60 whitespace-nowrap sm:flex-initial"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>{isSaving ? 'Saving...' : 'Save Permanently'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Quiet Footer Note */}
          <div
            style={scaledStyle(0.68)}
            className="flex shrink-0 items-center justify-between border-t border-slate-100 pt-1.5 text-[11px] font-medium text-slate-500"
          >
            <span className="truncate">
              {storeReceipts.length} saved · {drafts.length} draft{drafts.length === 1 ? '' : 's'}
              {pendingOfflineCount > 0 ? ` · ${pendingOfflineCount} pending` : ''}
            </span>
            <span className="hidden shrink-0 items-center gap-1 text-slate-500 sm:inline-flex">
              <Lock className="h-3 w-3" />
              <span>Locked after save</span>
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
