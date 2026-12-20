import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const REDIS_FILE = path.join(ROOT, 'data/local-redis.json');
const CATALOG_FILE = path.join(ROOT, 'public/default-catalog.json');
const OUTPUT_SQL = path.join(ROOT, 'data/d1-seed.sql');

function parseJson(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

function sqlVal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    return Number.isFinite(v) ? String(v) : '0';
  }
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function normalizeCode(raw) {
  return String(raw ?? '').trim().toUpperCase();
}

function main() {
  if (!fs.existsSync(CATALOG_FILE)) {
    throw new Error(`Missing ${CATALOG_FILE}`);
  }
  const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
  const redis = fs.existsSync(REDIS_FILE)
    ? JSON.parse(fs.readFileSync(REDIS_FILE, 'utf8'))
    : {hashes: {}};
  const hashes = redis.hashes || {};

  // Build merged catalog map starting from default-catalog.json
  const itemsByCode = new Map();
  for (const tuple of catalog.items || []) {
    const code = normalizeCode(tuple[0]);
    if (!code) continue;
    const rawBc = tuple[5];
    const barcodes = Array.isArray(rawBc)
      ? rawBc.map(normalizeCode).filter((b) => b && b !== code)
      : typeof rawBc === 'string' && rawBc.trim() && normalizeCode(rawBc) !== code
        ? [normalizeCode(rawBc)]
        : [];
    itemsByCode.set(code, {
      itemCode: code,
      itemName: String(tuple[1] ?? '').trim(),
      department: String(tuple[2] ?? '').trim(),
      sellingPrice: String(tuple[3] ?? '').trim(),
      promoPrice: '',
      promoStartDate: '',
      promoEndDate: '',
      shop: String(tuple[4] ?? '0').trim() || '0',
      wh: '0',
      sales: '0',
      packSize: '',
      type: '',
      grnDate: '',
      penPo: '0',
      barcodes: Array.from(new Set(barcodes)),
      updatedAt: new Date().toISOString(),
    });
  }

  // Merge barcodes:by_item
  const barcodesByItem = hashes['barcodes:by_item'] || {};
  let mergedBarcodeCount = 0;
  for (const [rawCode, rawList] of Object.entries(barcodesByItem)) {
    const code = normalizeCode(rawCode);
    const list = parseJson(rawList);
    if (!code || !Array.isArray(list)) continue;
    const existing = itemsByCode.get(code) || {
      itemCode: code,
      itemName: code,
      department: '',
      sellingPrice: '',
      promoPrice: '',
      promoStartDate: '',
      promoEndDate: '',
      shop: '0',
      wh: '0',
      sales: '0',
      packSize: '',
      type: '',
      grnDate: '',
      penPo: '0',
      barcodes: [],
      updatedAt: new Date().toISOString(),
    };
    const mergedSet = new Set(existing.barcodes);
    for (const bc of list) {
      const norm = normalizeCode(bc);
      if (norm && norm !== code) {
        mergedSet.add(norm);
        mergedBarcodeCount += 1;
      }
    }
    existing.barcodes = Array.from(mergedSet);
    itemsByCode.set(code, existing);
  }

  // Merge products from old database (data/local-redis.json)
  let addedFromProducts = 0;
  let updatedFromProducts = 0;
  for (const rawProduct of Object.values(hashes.products || {})) {
    const p = parseJson(rawProduct);
    if (!p) continue;
    const code = normalizeCode(p.code || p.id);
    if (!code) continue;
    const existing = itemsByCode.get(code);
    const nextPrice =
      typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0
        ? p.price.toFixed(2)
        : '';
    const nextQty =
      typeof p.quantity === 'number' && Number.isFinite(p.quantity)
        ? String(p.quantity)
        : '';
    const prodBarcodes = new Set(existing?.barcodes || []);
    if (typeof p.barcode === 'string' && normalizeCode(p.barcode) && normalizeCode(p.barcode) !== code) {
      prodBarcodes.add(normalizeCode(p.barcode));
    }
    if (Array.isArray(p.barcodes)) {
      for (const b of p.barcodes) {
        const nb = normalizeCode(b);
        if (nb && nb !== code) prodBarcodes.add(nb);
      }
    }

    if (!existing) {
      addedFromProducts += 1;
      itemsByCode.set(code, {
        itemCode: code,
        itemName: String(p.name || p.title || code).trim(),
        department: String(p.category || '').trim(),
        sellingPrice: nextPrice,
        promoPrice: '',
        promoStartDate: '',
        promoEndDate: '',
        shop: nextQty || '0',
        wh: '0',
        sales: '0',
        packSize: '',
        type: '',
        grnDate: '',
        penPo: '0',
        barcodes: Array.from(prodBarcodes),
        updatedAt: String(p.updatedAt || new Date().toISOString()),
      });
    } else {
      let changed = false;
      const candidateName = String(p.name || p.title || '').trim();
      if (candidateName && candidateName !== code && candidateName !== existing.itemName) {
        existing.itemName = candidateName;
        changed = true;
      }
      const candidateDept = String(p.category || '').trim();
      if (candidateDept && !existing.department) {
        existing.department = candidateDept;
        changed = true;
      }
      if (nextPrice && nextPrice !== existing.sellingPrice) {
        existing.sellingPrice = nextPrice;
        changed = true;
      }
      if (nextQty && nextQty !== existing.shop) {
        existing.shop = nextQty;
        changed = true;
      }
      if (prodBarcodes.size !== existing.barcodes.length) {
        existing.barcodes = Array.from(prodBarcodes);
        changed = true;
      }
      if (p.updatedAt) {
        existing.updatedAt = String(p.updatedAt);
      }
      if (changed) updatedFromProducts += 1;
    }
  }

  // Merge catalog:item_baselines (authoritative regular + promo prices & dates)
  let baselinesApplied = 0;
  for (const [rawCode, rawBase] of Object.entries(hashes['catalog:item_baselines'] || {})) {
    const b = parseJson(rawBase);
    if (!b) continue;
    const code = normalizeCode(b.itemCode || rawCode);
    if (!code) continue;
    const existing = itemsByCode.get(code);
    if (!existing) continue;
    if (typeof b.sellingPrice === 'number' && Number.isFinite(b.sellingPrice) && b.sellingPrice > 0) {
      existing.sellingPrice = b.sellingPrice.toFixed(2);
    }
    if (typeof b.promoPrice === 'number' && Number.isFinite(b.promoPrice) && b.promoPrice > 0) {
      existing.promoPrice = b.promoPrice.toFixed(2);
    } else {
      existing.promoPrice = '';
    }
    existing.promoStartDate = String(b.promoStartDate || '');
    existing.promoEndDate = String(b.promoEndDate || '');
    if (b.updatedAt) existing.updatedAt = String(b.updatedAt);
    baselinesApplied += 1;
  }

  // 1. Update public/default-catalog.json so every offline device auto-seeds all merged items
  const nextTuples = Array.from(itemsByCode.values()).map((item) => {
    const base = [
      item.itemCode,
      item.itemName,
      item.department,
      item.sellingPrice,
      item.shop,
    ];
    if (item.barcodes.length === 1) {
      base.push(item.barcodes[0]);
    } else if (item.barcodes.length > 1) {
      base.push(item.barcodes);
    }
    return base;
  });

  const hasSeedChanges =
    addedFromProducts > 0 || updatedFromProducts > 0 || nextTuples.length !== (catalog.items || []).length;
  const nextVersion = hasSeedChanges ? 'csv-seed-3' : catalog.version || 'csv-seed-3';
  const nextCatalogPayload = {
    version: nextVersion,
    source: catalog.source || 'default-catalog',
    count: nextTuples.length,
    items: nextTuples,
  };
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(nextCatalogPayload), 'utf8');

  // 2. Generate private D1 SQL migration file (data/d1-seed.sql) matching schema.sql
  const lines = [
    '-- Demaadi Full Data Migration to Cloudflare D1 (demaadi-db / 056e11b6-4911-4f5d-a8aa-1a0de034a77d)',
    `-- Generated at: ${new Date().toISOString()}`,
    `-- Products & Prices: ${itemsByCode.size}`,
    '',
  ];

  const parseBoolFlag = (val) => {
    if (val === true || val === 1) return 1;
    if (typeof val === 'string') {
      const s = val.trim().toLowerCase();
      return s === '1' || s === 'true' || s === 'yes' ? 1 : 0;
    }
    return 0;
  };

  const addDaysIso = (baseIso, days) => {
    const dt = new Date(baseIso || Date.now());
    if (Number.isNaN(dt.getTime())) return new Date(Date.now() + days * 86_400_000).toISOString();
    return new Date(dt.getTime() + days * 86_400_000).toISOString();
  };

  const userLines = [
    '-- Demaadi User Information Migration to Cloudflare D1 (demaadi-db / 056e11b6-4911-4f5d-a8aa-1a0de034a77d)',
    `-- Generated at: ${new Date().toISOString()}`,
    '-- Legacy scrypt password hashes are verified and auto-upgraded to PBKDF2 on first Worker login.',
    '',
  ];

  // Users
  let userCount = 0;
  for (const [k, rawUser] of Object.entries(hashes)) {
    if (!k.startsWith('user:') || !rawUser || typeof rawUser !== 'object') continue;
    if (!rawUser.id || !rawUser.email || !rawUser.passwordHash) continue;
    userCount += 1;
    const createdAt = rawUser.createdAt || new Date().toISOString();
    const updatedAt = rawUser.updatedAt || createdAt;
    const signupDate = rawUser.trialStartedAt || createdAt;
    const trialEndDate = rawUser.trialExpiresAt || addDaysIso(signupDate, 30);
    const subStatus =
      rawUser.subscriptionStatus || (rawUser.role === 'admin' ? 'active' : 'trial');
    const sqlStmt = `INSERT INTO users (id, username, email, full_name, phone_number, store_branch, role, status, password_hash, recovery_code_hash, recovery_code_expires_at, admin_reset_requested, admin_reset_requested_at, reset_request_note, subscription_status, signup_date, trial_end_date, subscription_start_date, subscription_end_date, momo_payment_number, momo_network, paystack_reference, created_at, updated_at, last_login_at, sign_in_count) VALUES (${[
      rawUser.id,
      rawUser.username || rawUser.email,
      rawUser.email,
      rawUser.fullName || rawUser.name || rawUser.username || rawUser.email,
      rawUser.phoneNumber || null,
      rawUser.storeBranch || 'Main Store',
      rawUser.role || 'user',
      rawUser.status || 'approved',
      rawUser.passwordHash,
      rawUser.recoveryCodeHash || null,
      rawUser.recoveryCodeExpiresAt || null,
      parseBoolFlag(rawUser.adminResetRequested),
      rawUser.adminResetRequestedAt || null,
      rawUser.resetRequestNote || null,
      subStatus,
      signupDate,
      trialEndDate,
      rawUser.subscriptionStartDate || null,
      rawUser.subscriptionEndDate || null,
      rawUser.momoPaymentNumber || null,
      rawUser.momoNetwork || null,
      rawUser.paystackReference || null,
      createdAt,
      updatedAt,
      rawUser.lastLoginAt || null,
      Number(rawUser.signInCount || 0),
    ]
      .map(sqlVal)
      .join(', ')}) ON CONFLICT(email) DO UPDATE SET username=excluded.username, full_name=excluded.full_name, phone_number=excluded.phone_number, store_branch=excluded.store_branch, role=excluded.role, status=excluded.status, password_hash=excluded.password_hash, recovery_code_hash=excluded.recovery_code_hash, recovery_code_expires_at=excluded.recovery_code_expires_at, admin_reset_requested=excluded.admin_reset_requested, admin_reset_requested_at=excluded.admin_reset_requested_at, reset_request_note=excluded.reset_request_note, subscription_status=excluded.subscription_status, signup_date=excluded.signup_date, trial_end_date=excluded.trial_end_date, subscription_start_date=excluded.subscription_start_date, subscription_end_date=excluded.subscription_end_date, momo_payment_number=excluded.momo_payment_number, momo_network=excluded.momo_network, paystack_reference=excluded.paystack_reference, last_login_at=excluded.last_login_at, sign_in_count=MAX(users.sign_in_count, excluded.sign_in_count), updated_at=excluded.updated_at;`;
    userLines.push(sqlStmt);
    lines.push(sqlStmt);
  }

  // App devices & usage metadata
  const nowIso = new Date().toISOString();
  const deviceEntries = Object.entries(hashes['app:devices'] || {}).map(([id, raw]) => ({
    id,
    data: parseJson(raw),
  }));
  if (deviceEntries.length > 0) {
    const devStmt = `INSERT INTO app_settings (key, value, updated_at) VALUES (${sqlVal('migrated_app_devices')}, ${sqlVal(JSON.stringify(deviceEntries))}, ${sqlVal(nowIso)}) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;`;
    userLines.push(devStmt);
    lines.push(devStmt);
  }
  const usageHash = hashes['app:usage'];
  if (usageHash && typeof usageHash === 'object') {
    const usageStmt = `INSERT INTO app_settings (key, value, updated_at) VALUES (${sqlVal('migrated_app_usage')}, ${sqlVal(JSON.stringify(usageHash))}, ${sqlVal(nowIso)}) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;`;
    userLines.push(usageStmt);
    lines.push(usageStmt);
  }
  fs.writeFileSync(path.join(ROOT, 'data/d1-users.sql'), `${userLines.join('\n')}\n`, 'utf8');

  lines.push('');

  // Products & Prices
  for (const item of itemsByCode.values()) {
    const primaryBc = item.barcodes[0] || null;
    const bcJson = item.barcodes.length > 0 ? JSON.stringify(item.barcodes) : null;
    lines.push(
      `INSERT INTO products (id, item_code, barcode, barcodes_json, item_name, department, pack_size, type, store_branch, created_at, updated_at) VALUES (${[
        item.itemCode,
        item.itemCode,
        primaryBc,
        bcJson,
        item.itemName || item.itemCode,
        item.department || null,
        item.packSize || null,
        item.type || null,
        'Demaadi',
        item.updatedAt,
        item.updatedAt,
      ]
        .map(sqlVal)
        .join(', ')}) ON CONFLICT(item_code) DO UPDATE SET barcode=COALESCE(excluded.barcode, products.barcode), barcodes_json=COALESCE(excluded.barcodes_json, products.barcodes_json), item_name=excluded.item_name, department=COALESCE(excluded.department, products.department), updated_at=excluded.updated_at;`,
    );
    lines.push(
      `INSERT INTO prices (id, item_code, barcode, selling_price, promo_price, promo_start_date, promo_end_date, currency, store, wh_qty, shop_qty, sales_qty, grn_date, pen_po, updated_at) VALUES (${[
        item.itemCode,
        item.itemCode,
        primaryBc,
        item.sellingPrice || '',
        item.promoPrice || '',
        item.promoStartDate || '',
        item.promoEndDate || '',
        'GHS',
        'Demaadi',
        item.wh || '0',
        item.shop || '0',
        item.sales || '0',
        item.grnDate || '',
        item.penPo || '0',
        item.updatedAt,
      ]
        .map(sqlVal)
        .join(', ')}) ON CONFLICT(item_code) DO UPDATE SET barcode=COALESCE(excluded.barcode, prices.barcode), selling_price=excluded.selling_price, promo_price=excluded.promo_price, promo_start_date=excluded.promo_start_date, promo_end_date=excluded.promo_end_date, shop_qty=excluded.shop_qty, updated_at=excluded.updated_at;`,
    );
  }

  lines.push('');

  // Price comparisons
  let cmpCount = 0;
  for (const raw of Object.values(hashes['d1:price_comparisons'] || {})) {
    const rec = parseJson(raw);
    if (!rec?.id || !rec?.itemCode) continue;
    cmpCount += 1;
    lines.push(
      `INSERT INTO price_comparisons (id, report_date, item_code, barcode, item_name, department, db_selling_price, db_promo_price, live_selling_price, live_promo_price, price_diff, price_diff_pct, promo_diff, promo_diff_pct, has_price_change, has_promo_change, is_new_promo, is_ended_promo, categories_json, checked_at) VALUES (${[
        rec.id,
        rec.reportDate || '',
        rec.itemCode,
        rec.barcode || '',
        rec.itemName || rec.itemCode,
        rec.department || '',
        Number(rec.dbSellingPrice || 0),
        Number(rec.dbPromoPrice || 0),
        Number(rec.liveSellingPrice || 0),
        Number(rec.livePromoPrice || 0),
        Number(rec.priceDiff || 0),
        rec.priceDiffPct ?? null,
        Number(rec.promoDiff || 0),
        rec.promoDiffPct ?? null,
        rec.hasPriceChange ? 1 : 0,
        rec.hasPromoChange ? 1 : 0,
        rec.isNewPromo ? 1 : 0,
        rec.isEndedPromo ? 1 : 0,
        JSON.stringify(Array.isArray(rec.categories) ? rec.categories : []),
        rec.checkedAt || new Date().toISOString(),
      ]
        .map(sqlVal)
        .join(', ')}) ON CONFLICT(id) DO UPDATE SET live_selling_price=excluded.live_selling_price, live_promo_price=excluded.live_promo_price, checked_at=excluded.checked_at;`,
    );
  }

  // Price history
  let phCount = 0;
  for (const raw of Object.values(hashes['catalog:price_history'] || {})) {
    const rec = parseJson(raw);
    if (!rec?.id || !rec?.itemCode) continue;
    phCount += 1;
    lines.push(
      `INSERT INTO price_history (id, date_recorded, item_code, barcode, item_name, department, previous_price, new_price, price_diff, price_diff_pct, change_type, detected_at) VALUES (${[
        rec.id,
        rec.dateRecorded || '',
        rec.itemCode,
        rec.barcode || '',
        rec.itemName || rec.itemCode,
        rec.department || '',
        Number(rec.previousPrice || 0),
        Number(rec.newPrice || 0),
        Number(rec.priceDiff || 0),
        rec.priceDiffPct ?? null,
        rec.changeType || 'increase',
        rec.detectedAt || new Date().toISOString(),
      ]
        .map(sqlVal)
        .join(', ')}) ON CONFLICT(id) DO UPDATE SET new_price=excluded.new_price, detected_at=excluded.detected_at;`,
    );
  }

  // Promo history
  let prhCount = 0;
  for (const raw of Object.values(hashes['catalog:promo_history'] || {})) {
    const rec = parseJson(raw);
    if (!rec?.id || !rec?.itemCode) continue;
    prhCount += 1;
    lines.push(
      `INSERT INTO promo_history (id, date_recorded, item_code, barcode, item_name, department, normal_price, promo_price, promo_start_date, promo_end_date, promo_status, change_reason, ended_date, detected_at) VALUES (${[
        rec.id,
        rec.dateRecorded || '',
        rec.itemCode,
        rec.barcode || '',
        rec.itemName || rec.itemCode,
        rec.department || '',
        Number(rec.normalPrice || 0),
        Number(rec.promoPrice || 0),
        rec.promoStartDate || '',
        rec.promoEndDate || '',
        rec.promoStatus || 'Active',
        rec.changeReason || 'new_promo',
        rec.endedDate || '',
        rec.detectedAt || new Date().toISOString(),
      ]
        .map(sqlVal)
        .join(', ')}) ON CONFLICT(id) DO UPDATE SET promo_price=excluded.promo_price, promo_status=excluded.promo_status, detected_at=excluded.detected_at;`,
    );
  }

  fs.writeFileSync(OUTPUT_SQL, `${lines.join('\n')}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        catalogVersion: nextVersion,
        totalCatalogItems: itemsByCode.size,
        addedFromProducts,
        updatedFromProducts,
        baselinesApplied,
        mergedBarcodeLinks: mergedBarcodeCount,
        d1SqlFile: 'data/d1-seed.sql',
        d1Users: userCount,
        d1PriceComparisons: cmpCount,
        d1PriceHistory: phCount,
        d1PromoHistory: prhCount,
      },
      null,
      2,
    ),
  );
}

main();
