-- Demaadi Cloudflare D1 Database Schema (database_name = "demaadi-db", binding = "DB")

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone_number TEXT,
  store_branch TEXT DEFAULT 'Main Store',
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'approved',
  password_hash TEXT NOT NULL,
  recovery_code_hash TEXT,
  recovery_code_expires_at TEXT,
  admin_reset_requested INTEGER NOT NULL DEFAULT 0,
  admin_reset_requested_at TEXT,
  reset_request_note TEXT,
  subscription_status TEXT NOT NULL DEFAULT 'trial',
  signup_date TEXT NOT NULL,
  trial_end_date TEXT NOT NULL,
  subscription_start_date TEXT,
  subscription_end_date TEXT,
  momo_payment_number TEXT,
  momo_network TEXT,
  paystack_reference TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  sign_in_count INTEGER NOT NULL DEFAULT 0,
  email_verified INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone_number);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt_at TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  locked_until TEXT
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_locked_until ON login_attempts(locked_until);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  item_code TEXT NOT NULL UNIQUE,
  barcode TEXT,
  barcodes_json TEXT,
  item_name TEXT NOT NULL,
  department TEXT,
  pack_size TEXT,
  type TEXT,
  store_branch TEXT DEFAULT 'Demaadi',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_item_code ON products(item_code);
CREATE INDEX IF NOT EXISTS idx_products_item_code_lower ON products(LOWER(item_code));
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_department ON products(department);
CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products(updated_at DESC);

CREATE TABLE IF NOT EXISTS prices (
  id TEXT PRIMARY KEY,
  item_code TEXT NOT NULL UNIQUE,
  barcode TEXT,
  selling_price TEXT NOT NULL DEFAULT '',
  promo_price TEXT DEFAULT '',
  promo_start_date TEXT DEFAULT '',
  promo_end_date TEXT DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'GHS',
  store TEXT NOT NULL DEFAULT 'Demaadi',
  wh_qty TEXT DEFAULT '0',
  shop_qty TEXT DEFAULT '0',
  sales_qty TEXT DEFAULT '0',
  grn_date TEXT DEFAULT '',
  pen_po TEXT DEFAULT '0',
  updated_at TEXT NOT NULL,
  primary_price_source TEXT DEFAULT 'https://item.melcom.com',
  secondary_price_source TEXT DEFAULT 'https://www.melcom.com',
  primary_regular_price TEXT DEFAULT '',
  primary_promo_price TEXT DEFAULT '',
  secondary_regular_price TEXT DEFAULT '',
  secondary_promo_price TEXT DEFAULT '',
  source_url TEXT DEFAULT '',
  last_price_verification_date TEXT DEFAULT '',
  last_promo_verification_date TEXT DEFAULT '',
  price_discrepancy_status TEXT DEFAULT 'normal',
  source_verification_status TEXT DEFAULT 'verified_primary'
);

CREATE INDEX IF NOT EXISTS idx_prices_item_code ON prices(item_code);
CREATE INDEX IF NOT EXISTS idx_prices_item_code_lower ON prices(LOWER(item_code));
CREATE INDEX IF NOT EXISTS idx_prices_barcode ON prices(barcode);
CREATE INDEX IF NOT EXISTS idx_prices_promo_end_date ON prices(promo_end_date);

CREATE TABLE IF NOT EXISTS scans (
  id TEXT PRIMARY KEY,
  barcode TEXT NOT NULL,
  item_code TEXT,
  product_name TEXT NOT NULL,
  price TEXT NOT NULL DEFAULT '',
  store TEXT NOT NULL DEFAULT 'Demaadi',
  department TEXT,
  cartons REAL DEFAULT 0,
  quantity REAL DEFAULT 0,
  expiry_date TEXT DEFAULT '',
  receipt_date TEXT DEFAULT '',
  entry_date TEXT NOT NULL,
  user_id TEXT,
  username TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scans_barcode ON scans(barcode);
CREATE INDEX IF NOT EXISTS idx_scans_store ON scans(store);
CREATE INDEX IF NOT EXISTS idx_scans_entry_date ON scans(entry_date);
CREATE INDEX IF NOT EXISTS idx_scans_expiry_date ON scans(expiry_date);
CREATE INDEX IF NOT EXISTS idx_scans_item_code ON scans(item_code);
CREATE INDEX IF NOT EXISTS idx_scans_department ON scans(department);
CREATE INDEX IF NOT EXISTS idx_scans_user_id ON scans(user_id);
CREATE INDEX IF NOT EXISTS idx_scans_created_at ON scans(created_at DESC);

CREATE TABLE IF NOT EXISTS price_comparisons (
  id TEXT PRIMARY KEY,
  report_date TEXT NOT NULL,
  item_code TEXT NOT NULL,
  barcode TEXT DEFAULT '',
  item_name TEXT NOT NULL,
  department TEXT DEFAULT '',
  db_selling_price REAL NOT NULL DEFAULT 0,
  db_promo_price REAL NOT NULL DEFAULT 0,
  live_selling_price REAL NOT NULL DEFAULT 0,
  live_promo_price REAL NOT NULL DEFAULT 0,
  price_diff REAL NOT NULL DEFAULT 0,
  price_diff_pct REAL,
  promo_diff REAL NOT NULL DEFAULT 0,
  promo_diff_pct REAL,
  has_price_change INTEGER NOT NULL DEFAULT 0,
  has_promo_change INTEGER NOT NULL DEFAULT 0,
  is_new_promo INTEGER NOT NULL DEFAULT 0,
  is_ended_promo INTEGER NOT NULL DEFAULT 0,
  categories_json TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_price_cmp_date ON price_comparisons(report_date);
CREATE INDEX IF NOT EXISTS idx_price_cmp_code ON price_comparisons(item_code);
CREATE INDEX IF NOT EXISTS idx_price_cmp_date_checked ON price_comparisons(report_date, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_price_comparisons_report_checked ON price_comparisons(report_date, checked_at);

CREATE TABLE IF NOT EXISTS price_history (
  id TEXT PRIMARY KEY,
  date_recorded TEXT NOT NULL,
  item_code TEXT NOT NULL,
  barcode TEXT DEFAULT '',
  item_name TEXT NOT NULL,
  department TEXT DEFAULT '',
  previous_price REAL NOT NULL DEFAULT 0,
  new_price REAL NOT NULL DEFAULT 0,
  price_diff REAL NOT NULL DEFAULT 0,
  price_diff_pct REAL,
  change_type TEXT NOT NULL,
  detected_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_price_hist_date ON price_history(date_recorded);
CREATE INDEX IF NOT EXISTS idx_price_hist_code ON price_history(item_code);
CREATE INDEX IF NOT EXISTS idx_price_hist_date_detected ON price_history(date_recorded, detected_at DESC);

CREATE TABLE IF NOT EXISTS promo_history (
  id TEXT PRIMARY KEY,
  date_recorded TEXT NOT NULL,
  item_code TEXT NOT NULL,
  barcode TEXT DEFAULT '',
  item_name TEXT NOT NULL,
  department TEXT DEFAULT '',
  normal_price REAL NOT NULL DEFAULT 0,
  promo_price REAL NOT NULL DEFAULT 0,
  promo_start_date TEXT DEFAULT '',
  promo_end_date TEXT DEFAULT '',
  promo_status TEXT NOT NULL DEFAULT 'Active',
  change_reason TEXT NOT NULL DEFAULT 'new_promo',
  ended_date TEXT DEFAULT '',
  detected_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_promo_hist_date ON promo_history(date_recorded);
CREATE INDEX IF NOT EXISTS idx_promo_hist_code ON promo_history(item_code);
CREATE INDEX IF NOT EXISTS idx_promo_history_item_code_lower ON promo_history(LOWER(item_code));
CREATE INDEX IF NOT EXISTS idx_promo_hist_status ON promo_history(promo_status);
CREATE INDEX IF NOT EXISTS idx_promo_hist_date_detected ON promo_history(date_recorded, detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_promo_hist_status_date ON promo_history(promo_status, date_recorded);

CREATE TABLE IF NOT EXISTS app_ads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT DEFAULT '',
  link_url TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active',
  start_date TEXT DEFAULT '',
  end_date TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_app_ads_status_updated ON app_ads(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS barcode_discoveries (
  id TEXT PRIMARY KEY,
  item_code TEXT NOT NULL,
  sku TEXT DEFAULT '',
  item_name TEXT NOT NULL,
  brand TEXT DEFAULT '',
  category TEXT DEFAULT '',
  size_variant TEXT DEFAULT '',
  barcode TEXT NOT NULL,
  barcode_type TEXT DEFAULT 'EAN-13',
  source_name TEXT NOT NULL,
  source_url TEXT DEFAULT '',
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  discovery_date TEXT NOT NULL,
  last_verification_date TEXT NOT NULL,
  discovered_by TEXT DEFAULT 'system'
);

CREATE INDEX IF NOT EXISTS idx_barcode_discoveries_code ON barcode_discoveries(item_code);
CREATE INDEX IF NOT EXISTS idx_barcode_discoveries_barcode ON barcode_discoveries(barcode);
CREATE INDEX IF NOT EXISTS idx_barcode_discoveries_status ON barcode_discoveries(verification_status);


