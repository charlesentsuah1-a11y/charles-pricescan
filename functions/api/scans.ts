import {
  type PagesFunctionContext,
  type WorkerEnv,
  ensureD1Schema,
  getTodayDateStr,
  jsonResponse,
  optionsResponse,
  requireWorkerUser,
  verifyWorkerMutationOrigin,
} from './_d1.ts';

interface D1ScanRow {
  id: string;
  barcode: string;
  item_code: string | null;
  product_name: string;
  price: string;
  store: string;
  department: string | null;
  cartons: number;
  quantity: number;
  expiry_date: string;
  receipt_date: string;
  entry_date: string;
  user_id: string | null;
  username: string | null;
  created_at: string;
}

export async function handleScansRequest(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return optionsResponse(request, env);
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse(request, {ok: false, message: 'D1 binding DB is not configured.'}, 500, undefined, env);
  }
  await ensureD1Schema(db);

  const authUser = await requireWorkerUser(db, request);
  if (!authUser) {
    return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
  }

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const barcode = (url.searchParams.get('barcode') || '').trim().toUpperCase();
    const store = (url.searchParams.get('store') || '').trim();
    const expiryFrom = (url.searchParams.get('expiryFrom') || '').trim();
    const expiryTo = (url.searchParams.get('expiryTo') || '').trim();
    const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get('limit') || 200)));

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (barcode) {
      clauses.push('(upper(barcode) = ? OR upper(item_code) = ?)');
      params.push(barcode, barcode);
    }
    if (store) {
      clauses.push('lower(store) = lower(?)');
      params.push(store);
    }
    if (expiryFrom) {
      clauses.push("expiry_date != '' AND expiry_date >= ?");
      params.push(expiryFrom);
    }
    if (expiryTo) {
      clauses.push("expiry_date != '' AND expiry_date <= ?");
      params.push(expiryTo);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const sql = `SELECT * FROM scans ${whereSql} ORDER BY created_at DESC LIMIT ?`;
    const {results} = await db
      .prepare(sql)
      .bind(...params, limit)
      .all<D1ScanRow>();

    return jsonResponse(request, {
      ok: true,
      scans: results || [],
    }, 200, undefined, env);
  }

  if (request.method === 'POST') {
    if (!verifyWorkerMutationOrigin(request, env)) {
      return jsonResponse(request, {ok: false, message: 'Cross-origin request rejected.'}, 403, undefined, env);
    }
    const body = (await request.json().catch(() => ({}))) as {
      barcode?: string;
      itemCode?: string;
      item_code?: string;
      productName?: string;
      product_name?: string;
      itemName?: string;
      item_name?: string;
      price?: string | number;
      sellingPrice?: string | number;
      selling_price?: string | number;
      store?: string;
      department?: string;
      cartons?: number;
      quantity?: number;
      qty?: number;
      expiryDate?: string;
      expiry_date?: string;
      receiptDate?: string;
      receipt_date?: string;
      receivedDate?: string;
      received_date?: string;
      entryDate?: string;
      entry_date?: string;
      userId?: string;
      user_id?: string;
      username?: string;
    };

    const barcode = String(body.barcode || body.itemCode || body.item_code || '')
      .trim()
      .toUpperCase()
      .slice(0, 64);
    const itemCode = String(body.itemCode || body.item_code || body.barcode || '')
      .trim()
      .toUpperCase()
      .slice(0, 64);
    const productName = String(
      body.productName || body.product_name || body.itemName || body.item_name || itemCode || '',
    )
      .trim()
      .slice(0, 200);
    const rawPrice = body.price ?? body.sellingPrice ?? body.selling_price ?? '';
    const price = String(rawPrice).trim().slice(0, 40);
    const store = 'Demaadi';
    const expiryDate = String(body.expiryDate || body.expiry_date || '').trim().slice(0, 20);
    const receiptDate = String(
      body.receiptDate || body.receipt_date || body.receivedDate || body.received_date || '',
    )
      .trim()
      .slice(0, 20);
    const entryDate = String(body.entryDate || body.entry_date || getTodayDateStr())
      .trim()
      .slice(0, 20);
    const department = body.department ? String(body.department).trim().slice(0, 80) : null;
    const cartons = Number.isFinite(Number(body.cartons)) ? Number(body.cartons) : 0;
    const quantity = Number.isFinite(Number(body.quantity ?? body.qty))
      ? Number(body.quantity ?? body.qty)
      : 0;
    const userId = authUser.id;
    const username = authUser.username;

    if (!barcode || !productName) {
      return jsonResponse(
        request,
        {ok: false, message: 'barcode and productName are required to record a scan.'},
        400,
        undefined,
        env,
      );
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    const insertRes = await db
      .prepare(
        `INSERT INTO scans (
          id, barcode, item_code, product_name, price, store,
          department, cartons, quantity, expiry_date, receipt_date, entry_date,
          user_id, username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        barcode,
        itemCode || barcode,
        productName,
        price,
        store,
        department,
        cartons,
        quantity,
        expiryDate,
        receiptDate,
        entryDate,
        userId,
        username,
        nowIso,
      )
      .run();
    if (insertRes.success === false) {
      return jsonResponse(request, {ok: false, message: 'Failed to save scan to database.'}, 500, undefined, env);
    }

    // Keep products & prices synced in D1 whenever a scanned product is saved
    if (itemCode) {
      await db
        .prepare(
          `INSERT INTO products (id, item_code, barcode, item_name, department, store_branch, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(item_code) DO UPDATE SET
             barcode = COALESCE(excluded.barcode, products.barcode),
             item_name = excluded.item_name,
             department = COALESCE(excluded.department, products.department),
             updated_at = excluded.updated_at`,
        )
        .bind(itemCode, itemCode, barcode, productName, department, store, nowIso, nowIso)
        .run();

      if (price) {
        await db
          .prepare(
            `INSERT INTO prices (id, item_code, barcode, selling_price, store, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(item_code) DO UPDATE SET
               barcode = COALESCE(excluded.barcode, prices.barcode),
               selling_price = excluded.selling_price,
               store = excluded.store,
               updated_at = excluded.updated_at`,
          )
          .bind(itemCode, itemCode, barcode, price, store, nowIso)
          .run();
      }
    }

    const saved = await db.prepare('SELECT * FROM scans WHERE id = ?').bind(id).first<D1ScanRow>();
    return jsonResponse(request, {ok: true, scan: saved}, 201, undefined, env);
  }

  return jsonResponse(request, {ok: false, message: 'Method not allowed.'}, 405, undefined, env);
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  return handleScansRequest(context.request, context.env);
}
