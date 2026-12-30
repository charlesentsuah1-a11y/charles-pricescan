import {
  type PagesFunctionContext,
  type WorkerEnv,
  ensureD1Schema,
  jsonResponse,
  optionsResponse,
  requireWorkerUser,
  verifyWorkerMutationOrigin,
} from './_d1.ts';

interface D1PriceRow {
  id: string;
  item_code: string;
  barcode: string | null;
  selling_price: string;
  promo_price: string | null;
  currency: string;
  store: string;
  wh_qty: string | null;
  shop_qty: string | null;
  sales_qty: string | null;
  grn_date: string | null;
  pen_po: string | null;
  updated_at: string;
}

export async function handlePricesRequest(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return optionsResponse(request, env);
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse(request, {ok: false, message: 'D1 binding DB is not configured.'}, 500, undefined, env);
  }
  await ensureD1Schema(db);

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const code = (url.searchParams.get('code') || url.searchParams.get('barcode') || '')
      .trim()
      .toUpperCase();
    const store = (url.searchParams.get('store') || '').trim();
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100)));

    if (code) {
      const row = await db
        .prepare(
          `SELECT pr.*, p.item_name, p.department
           FROM prices pr
           LEFT JOIN products p ON LOWER(p.item_code) = LOWER(pr.item_code)
           WHERE LOWER(pr.item_code) = ? OR upper(pr.barcode) = ?
           LIMIT 1`,
        )
        .bind(code.toLowerCase(), code)
        .first<D1PriceRow & {item_name?: string; department?: string}>();
      return jsonResponse(request, {ok: true, price: row ?? null}, 200, undefined, env);
    }

    if (store) {
      const {results} = await db
        .prepare(
          `SELECT pr.*, p.item_name, p.department
           FROM prices pr
           LEFT JOIN products p ON LOWER(p.item_code) = LOWER(pr.item_code)
           WHERE lower(pr.store) = lower(?)
           ORDER BY pr.updated_at DESC LIMIT ?`,
        )
        .bind(store, limit)
        .all();
      return jsonResponse(request, {ok: true, prices: results || []}, 200, undefined, env);
    }

    const {results} = await db
      .prepare(
        `SELECT pr.*, p.item_name, p.department
         FROM prices pr
         LEFT JOIN products p ON LOWER(p.item_code) = LOWER(pr.item_code)
         ORDER BY pr.updated_at DESC LIMIT ?`,
      )
      .bind(limit)
      .all();
    return jsonResponse(request, {ok: true, prices: results || []}, 200, undefined, env);
  }

  if (request.method === 'POST') {
    if (!verifyWorkerMutationOrigin(request, env)) {
      return jsonResponse(request, {ok: false, message: 'Cross-origin request rejected.'}, 403, undefined, env);
    }
    const authUser = await requireWorkerUser(db, request);
    if (!authUser) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }
    const body = (await request.json().catch(() => ({}))) as {
      itemCode?: string;
      item_code?: string;
      code?: string;
      barcode?: string;
      sellingPrice?: string | number;
      selling_price?: string | number;
      promoPrice?: string | number;
      promo_price?: string | number;
      currency?: string;
      store?: string;
      whQty?: string | number;
      wh_qty?: string | number;
      shopQty?: string | number;
      shop_qty?: string | number;
      salesQty?: string | number;
      sales_qty?: string | number;
      grnDate?: string;
      grn_date?: string;
      penPo?: string | number;
      pen_po?: string | number;
    };

    const itemCode = String(body.itemCode || body.item_code || body.code || body.barcode || '')
      .trim()
      .toUpperCase()
      .slice(0, 64);
    if (!itemCode) {
      return jsonResponse(request, {ok: false, message: 'itemCode is required.'}, 400, undefined, env);
    }

    const nowIso = new Date().toISOString();
    const barcode = body.barcode ? String(body.barcode).trim().toUpperCase().slice(0, 64) : null;
    const rawSelling = body.sellingPrice ?? body.selling_price;
    const sellingPrice =
      rawSelling !== undefined && rawSelling !== null ? String(rawSelling).trim() : '';
    const rawPromo = body.promoPrice ?? body.promo_price;
    const promoPrice =
      rawPromo !== undefined && rawPromo !== null ? String(rawPromo).trim() : '';
    const store = String(body.store || '').trim() || 'Demaadi';

    const upsertRes = await db
      .prepare(
        `INSERT INTO prices (
          id, item_code, barcode, selling_price, promo_price, currency,
          store, wh_qty, shop_qty, sales_qty, grn_date, pen_po, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_code) DO UPDATE SET
          barcode = COALESCE(excluded.barcode, prices.barcode),
          selling_price = excluded.selling_price,
          promo_price = excluded.promo_price,
          store = excluded.store,
          wh_qty = excluded.wh_qty,
          shop_qty = excluded.shop_qty,
          sales_qty = excluded.sales_qty,
          grn_date = excluded.grn_date,
          pen_po = excluded.pen_po,
          updated_at = excluded.updated_at`,
      )
      .bind(
        itemCode,
        itemCode,
        barcode,
        sellingPrice,
        promoPrice,
        String(body.currency || 'GHS').trim() || 'GHS',
        store,
        String(body.whQty ?? body.wh_qty ?? '0'),
        String(body.shopQty ?? body.shop_qty ?? '0'),
        String(body.salesQty ?? body.sales_qty ?? '0'),
        String(body.grnDate ?? body.grn_date ?? ''),
        String(body.penPo ?? body.pen_po ?? '0'),
        nowIso,
      )
      .run();
    if (upsertRes.success === false) {
      return jsonResponse(request, {ok: false, message: 'Failed to save price to database.'}, 500, undefined, env);
    }

    const saved = await db
      .prepare('SELECT * FROM prices WHERE item_code = ?')
      .bind(itemCode)
      .first<D1PriceRow>();
    return jsonResponse(request, {ok: true, price: saved}, 201, undefined, env);
  }

  return jsonResponse(request, {ok: false, message: 'Method not allowed.'}, 405, undefined, env);
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  return handlePricesRequest(context.request, context.env);
}
