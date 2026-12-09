export interface MelcomItem {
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
  item?: MelcomItem;
  checkedAt: string;
  dataSource?: LookupDataSource;
  syncChange?: LookupSyncChange;
}

export interface ScanHistoryEntry {
  id: string;
  barcode: string;
  status: LookupStatus;
  item?: MelcomItem;
  message?: string;
  scannedAt: string;
  dataSource?: LookupDataSource;
  syncChange?: LookupSyncChange;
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
  userUses?: number;
  updatedAt: string;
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
  items: MelcomItem[];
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
export type UserStatus = 'pending' | 'approved' | 'suspended';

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
  status?: UserStatus;
  existingAccount?: boolean;
  emailSent?: boolean;
  adminResetRequested?: boolean;
}

export interface AuthHistoryCheckResponse {
  found: boolean;
  status?: UserStatus;
  hasSignedInBefore?: boolean;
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
