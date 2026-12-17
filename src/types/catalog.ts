export interface CatalogItem {
  itemName: string;
  itemCode: string;
  barcode?: string;
  barcodes?: string[];
  sellingPrice: string;
  promoPrice: string;
  department: string;
  packSize: string;
  type: string;
  grnDate: string;
  penPo: string;
  wh: string;
  shop: string;
  sales: string;
  updatedAt?: string;
  origin?: 'embedded' | 'live';
}

export type LookupStatus = 'found' | 'not_found' | 'upstream_error';

export type LookupDataSource = 'live' | 'database';

export type LookupSyncChange = 'unchanged' | 'updated' | 'added';

export interface LookupResponse {
  status: LookupStatus;
  queryCode: string;
  sourceUrl: string;
  upstreamStatus?: number;
  message?: string;
  item?: CatalogItem;
  checkedAt: string;
  dataSource?: LookupDataSource;
  syncChange?: LookupSyncChange;
}

export interface ScanHistoryEntry {
  id: string;
  barcode: string;
  status: LookupStatus;
  item?: CatalogItem;
  message?: string;
  scannedAt: string;
  dataSource?: LookupDataSource;
  syncChange?: LookupSyncChange;
  storeBranch?: string;
  username?: string;
}

export type CatalogTuple = [
  code: string,
  itemName: string,
  displayArea: string,
  sellingPrice: string,
  closingQty: string,
  barcode?: string | string[],
];

export interface CatalogSeedPayload {
  version: string;
  source: string;
  count: number;
  items: CatalogTuple[];
}

export interface DatabaseSyncProgress {
  status: 'idle' | 'running' | 'completed' | 'paused';
  processed: number;
  total: number;
  updated: number;
  added: number;
  targetDate: string | null;
}

export interface AppUsageStats {
  totalUses: number;
  totalLookups: number;
  totalSignIns: number;
  connectedDevicesCount?: number;
  userUses?: number;
  updatedAt: string;
}

export interface ShopLookupEntry {
  id: string;
  storeBranch: string;
  itemCode: string;
  itemName: string;
  barcode?: string;
  sellingPrice: string;
  shopQty: string;
  dataSource: LookupDataSource;
  username: string;
  checkedAt: string;
}

export interface ShopReportSummary {
  storeBranch: string;
  userCount: number;
  approvedUserCount: number;
  pendingUserCount: number;
  totalSignIns: number;
  totalUses: number;
  totalLookups: number;
  totalBarcodesLinked: number;
  lastActivityAt: string;
  recentLookups: ShopLookupEntry[];
}

export interface ShopReportsResponse {
  scope: 'all' | 'shop';
  userBranch: string;
  companyUsage: AppUsageStats;
  companyTotalBranchesActive: number;
  companyTotalLookups: number;
  companyTotalBarcodesLinked: number;
  shops: ShopReportSummary[];
  generatedAt: string;
}

export interface DatabaseStats {
  totalItems: number;
  barcodesCount: number;
  liveUpdatedCount: number;
  customAddedCount: number;
  appUses: number;
  localAppUses: number;
  totalLookups: number;
  totalSignIns: number;
  lastDailySyncDate: string | null;
  lastDailySyncAt: string | null;
  lastSyncSummary: string | null;
  seedVersion: string | null;
  syncProgress?: DatabaseSyncProgress;
}

export interface SyncStatusResponse {
  version: string;
  count: number;
  upstreamReachable: boolean;
  upstreamStatus?: number;
  checkedAt: string;
}

export interface SyncBatchResponse {
  items: CatalogItem[];
  notFoundCodes: string[];
  errorCodes: string[];
  checkedAt: string;
}

export interface BarcodeSyncResponse {
  mappings: Record<string, string[]>;
  totalBarcodes: number;
  checkedAt: string;
}

export type UserRole = 'admin' | 'user';
export type UserStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type SubscriptionStatus = 'trial' | 'active' | 'expired' | 'exempt';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  lastUsedAt?: string;
  signInCount?: number;
  useCount?: number;
  hasSignedInBefore?: boolean;
  adminResetRequested?: boolean;
  adminResetRequestedAt?: string;
  resetRequestNote?: string;
  reminderCount?: number;
  lastReminderAt?: string;
  reminderNote?: string;
  subscriptionStatus?: SubscriptionStatus;
  trialStartedAt?: string;
  trialExpiresAt?: string;
  trialTermsAcceptedAt?: string;
  trialDaysRemaining?: number;
  isTrialExpired?: boolean;
  subscriptionActivatedAt?: string;
  subscriptionPaymentRequested?: boolean;
  subscriptionPaymentRef?: string;
  subscriptionPaymentRequestedAt?: string;
  phoneNumber?: string;
  signupDate?: string;
  trialEndDate?: string;
  subscriptionStartDate?: string | null;
  subscriptionEndDate?: string | null;
  momoPaymentNumber?: string;
  momoNetwork?: 'MTN' | 'Telecel' | 'AT';
  paystackReference?: string;
}

export interface AuthStatusResponse {
  bootstrapRequired: boolean;
  defaultAdminUsername: string;
  emailDeliveryConfigured: boolean;
  envAdminOverride: boolean;
  availableBranches?: string[];
  defaultBranch?: string;
}

export interface AuthSessionResponse {
  token: string;
  expiresAt: string;
  user: AuthUser;
}

export interface AuthMessageResponse {
  ok: boolean;
  message: string;
  code?: string;
  bootstrapRequired?: boolean;
  status?: UserStatus;
  user?: AuthUser;
  existingAccount?: boolean;
  emailSent?: boolean;
  adminResetRequested?: boolean;
  reminderCount?: number;
  lastReminderAt?: string;
  retryAfterSeconds?: number;
  trialExpired?: boolean;
  trialExpiresAt?: string;
}

export interface AuthHistoryCheckResponse {
  found: boolean;
  status?: UserStatus;
  hasSignedInBefore?: boolean;
  reminderCount?: number;
  lastReminderAt?: string;
  message: string;
}

export interface LocalSignupRecord {
  username: string;
  email: string;
  fullName: string;
  storeBranch: string;
  status: UserStatus;
  submittedAt: string;
  updatedAt: string;
}

export interface RememberedAuthSummary {
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  role: UserRole;
  status: UserStatus;
  hasSignedInBefore: boolean;
  hasOfflineVerifier: boolean;
  lastSignedInAt: string;
}

export type AppCollectionName =
  | 'products'
  | 'sales'
  | 'expenses'
  | 'customers'
  | 'staff'
  | 'officers';

export interface AppEntityRecord {
  id: string;
  title?: string;
  name?: string;
  code?: string;
  barcode?: string;
  barcodes?: string[];
  category?: string;
  amount?: number;
  price?: number;
  quantity?: number;
  phone?: string;
  email?: string;
  role?: string;
  department?: string;
  storeBranch?: string;
  status?: string;
  notes?: string;
  date?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StockReceiptRecord {
  id: string;
  itemCode: string;
  itemName: string;
  barcode?: string;
  department: string;
  cartons?: number;
  quantity: number;
  receivedDate: string;
  expiryDate: string;
  storeBranch?: string;
  receivedBy: string;
  receivedByName?: string;
  status?: 'saved';
  createdAt: string;
  updatedAt: string;
}

export interface StockReceiptDraft {
  id: string;
  department: string;
  receivedDate: string;
  itemCode: string;
  itemName: string;
  barcode?: string;
  cartons: number;
  qty: number;
  expiryDate: string;
  storeBranch: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoreDepartmentActivity {
  storeBranch: string;
  department: string;
  receiptCount: number;
  totalCartons: number;
  totalQty?: number;
  lastReceivedDate: string;
  lastUpdatedAt: string;
}

export type ExpiryRegisterTuple = [
  zoneIdx: number,
  departmentIdx: number,
  groupIdx: number,
  subGroupIdx: number,
  itemName: string,
  lotNo: string,
  expiryDate: string,
  balanceQty: number,
  price: number,
  valueOfGoods: number,
];

export interface ExpiryRegisterDataset {
  version: string;
  reportDate: string;
  sourceFile: string;
  uploadedAt: string;
  count: number;
  zones: string[];
  departments: string[];
  groups: string[];
  subGroups: string[];
  items: ExpiryRegisterTuple[];
}

export interface ExpiryRegisterRecord {
  id: string;
  store: string;
  zone: string;
  department: string;
  group: string;
  subGroup: string;
  itemName: string;
  lotNo: string;
  expiryDate: string;
  balanceQty: number;
  price: number;
  valueOfGoods: number;
}

export interface ExpiryRegisterSummary {
  totalRecords: number;
  matchingRecords: number;
  totalQty: number;
  totalValue: number;
  expiredCount: number;
  expiredValue: number;
  expiring7DaysCount: number;
  expiring14DaysCount: number;
  expiring30DaysCount: number;
  expiring30DaysValue: number;
}

export interface ExpiryRegisterQueryResponse {
  ok: boolean;
  version: string;
  reportDate: string;
  sourceFile: string;
  uploadedAt: string;
  page: number;
  pageSize: number;
  totalPages: number;
  records: ExpiryRegisterRecord[];
  summary: ExpiryRegisterSummary;
  facets: {
    stores: string[];
    zones: string[];
    departments: string[];
    groups: string[];
    subGroups: string[];
  };
}

export interface ExpiryUploadResponse {
  ok: boolean;
  message: string;
  version: string;
  reportDate: string;
  sourceFile: string;
  uploadedAt: string;
  count: number;
  zonesCount: number;
  departmentsCount: number;
  groupsCount: number;
  subGroupsCount: number;
}

export type PriceComparisonCategory =
  | 'price_change'
  | 'promo_change'
  | 'new_promo'
  | 'ended_promo';

export interface PriceComparisonRecord {
  id: string;
  reportDate: string;
  itemCode: string;
  barcode?: string;
  itemName: string;
  department: string;
  dbSellingPrice: number;
  dbPromoPrice: number;
  liveSellingPrice: number;
  livePromoPrice: number;
  priceDiff: number;
  priceDiffPct: number | null;
  promoDiff: number;
  promoDiffPct: number | null;
  hasPriceChange: boolean;
  hasPromoChange: boolean;
  isNewPromo: boolean;
  isEndedPromo: boolean;
  categories: PriceComparisonCategory[];
  checkedAt: string;
}

export interface PriceComparisonRunSummary {
  reportDate: string;
  comparedCount: number;
  totalTargetCount: number;
  notFoundCount: number;
  errorCount: number;
  priceChangeCount: number;
  promoChangeCount: number;
  newPromoCount: number;
  endedPromoCount: number;
  lastRunAt: string | null;
  status: 'idle' | 'running' | 'completed' | 'paused';
}
