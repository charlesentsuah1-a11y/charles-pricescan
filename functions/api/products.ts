import {
  type PagesFunctionContext,
  type WorkerEnv,
  ensureD1Schema,
  jsonResponse,
  optionsResponse,
  requireWorkerUser,
  verifyWorkerMutationOrigin,
} from './_d1.ts';

interface D1ProductRow {
  id: string;
  item_code: string;
  barcode: string | null;
  barcodes_json: string | null;
  item_name: string;
  department: string | null;
  pack_size: string | null;
  type: string | null;
  store_branch: string | null;
  created_at: string;
  updated_at: string;
}

export async function handleProductsRequest(request: Request, env: WorkerEnv): Promise<Response> {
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
    const q = (url.searchParams.get('q') || '').trim();
    const department = (url.searchParams.get('department') || '').trim();
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100)));

    if (code) {
      const row = await db
        .prepare(
          `SELECT * FROM products
           WHERE LOWER(item_code) = ? OR upper(barcode) = ? OR barcodes_json LIKE ?
           LIMIT 1`,
        )
        .bind(code.toLowerCase(), code, `%${code}%`)
        .first<D1ProductRow>();
      return jsonResponse(request, {ok: true, product: row ?? null}, 200, undefined, env);
    }

    if (q && department) {
      const pattern = `%${q}%`;
      const {results} = await db
        .prepare(
          `SELECT * FROM products
           WHERE department = ? AND (item_name LIKE ? OR item_code LIKE ? OR barcode LIKE ?)
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .bind(department, pattern, pattern, pattern, limit)
        .all<D1ProductRow>();
      return jsonResponse(request, {ok: true, products: results || []}, 200, undefined, env);
    }

    if (q) {
      const pattern = `%${q}%`;
      const {results} = await db
        .prepare(
          `SELECT * FROM products
           WHERE item_name LIKE ? OR item_code LIKE ? OR barcode LIKE ?
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .bind(pattern, pattern, pattern, limit)
        .all<D1ProductRow>();
      return jsonResponse(request, {ok: true, products: results || []}, 200, undefined, env);
    }

    if (department) {
      const {results} = await db
        .prepare('SELECT * FROM products WHERE department = ? ORDER BY updated_at DESC LIMIT ?')
        .bind(department, limit)
        .all<D1ProductRow>();
      return jsonResponse(request, {ok: true, products: results || []}, 200, undefined, env);
    }

    const {results} = await db
      .prepare('SELECT * FROM products ORDER BY updated_at DESC LIMIT ?')
      .bind(limit)
      .all<D1ProductRow>();
    return jsonResponse(request, {ok: true, products: results || []}, 200, undefined, env);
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
      barcodes?: string[];
      itemName?: string;
      item_name?: string;
      name?: string;
      department?: string;
      packSize?: string;
      pack_size?: string;
      type?: string;
      storeBranch?: string;
      store_branch?: string;
    };

    const itemCode = String(body.itemCode || body.item_code || body.code || body.barcode || '')
      .trim()
      .toUpperCase()
      .slice(0, 64);
    const itemName = String(body.itemName || body.item_name || body.name || '').trim().slice(0, 200);
    const barcode = body.barcode ? String(body.barcode).trim().toUpperCase().slice(0, 64) : null;
    const barcodesList = Array.isArray(body.barcodes)
      ? Array.from(
          new Set(
            [barcode, ...body.barcodes]
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map((v) => v.trim().toUpperCase().slice(0, 64)),
          ),
        )
      : barcode
        ? [barcode]
        : [];

    if (!itemCode || !itemName) {
      return jsonResponse(
        request,
        {ok: false, message: 'itemCode and itemName are required.'},
        400,
        undefined,
        env,
      );
    }

    const nowIso = new Date().toISOString();
    const primaryBarcode = barcodesList[0] || barcode || null;
    const barcodesJson = barcodesList.length > 0 ? JSON.stringify(barcodesList) : null;
    const storeBranch = String(body.storeBranch || body.store_branch || '').trim() || 'Demaadi';
    const packSize = (body.packSize || body.pack_size || '').trim() || null;

    const upsertRes = await db
      .prepare(
        `INSERT INTO products (
          id, item_code, barcode, barcodes_json, item_name, department,
          pack_size, type, store_branch, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_code) DO UPDATE SET
          barcode = COALESCE(excluded.barcode, products.barcode),
          barcodes_json = COALESCE(excluded.barcodes_json, products.barcodes_json),
          item_name = excluded.item_name,
          department = COALESCE(excluded.department, products.department),
          pack_size = COALESCE(excluded.pack_size, products.pack_size),
          type = COALESCE(excluded.type, products.type),
          store_branch = COALESCE(excluded.store_branch, products.store_branch),
          updated_at = excluded.updated_at`,
      )
      .bind(
        itemCode,
        itemCode,
        primaryBarcode,
        barcodesJson,
        itemName,
        body.department?.trim() || null,
        packSize,
        body.type?.trim() || null,
        storeBranch,
        nowIso,
        nowIso,
      )
      .run();
    if (upsertRes.success === false) {
      return jsonResponse(request, {ok: false, message: 'Failed to save product to database.'}, 500, undefined, env);
    }

    const saved = await db
      .prepare('SELECT * FROM products WHERE item_code = ?')
      .bind(itemCode)
      .first<D1ProductRow>();
    return jsonResponse(request, {ok: true, product: saved}, 201, undefined, env);
  }

  if (request.method === 'DELETE') {
    if (!verifyWorkerMutationOrigin(request, env)) {
      return jsonResponse(request, {ok: false, message: 'Cross-origin request rejected.'}, 403, undefined, env);
    }
    const authUser = await requireWorkerUser(db, request);
    if (!authUser) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }
    if (authUser.role !== 'admin') {
      return jsonResponse(request, {ok: false, message: 'Administrator access required.'}, 403, undefined, env);
    }
    const url = new URL(request.url);
    const idOrCode = (url.searchParams.get('id') || url.searchParams.get('itemCode') || '').trim();
    if (!idOrCode) {
      return jsonResponse(request, {ok: false, message: 'id or itemCode is required.'}, 400, undefined, env);
    }
    await db
      .prepare('DELETE FROM products WHERE id = ? OR LOWER(item_code) = ?')
      .bind(idOrCode, idOrCode.toLowerCase())
      .run();
    return jsonResponse(request, {ok: true, deleted: idOrCode}, 200, undefined, env);
  }

  return jsonResponse(request, {ok: false, message: 'Method not allowed.'}, 405, undefined, env);
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  return handleProductsRequest(context.request, context.env);
}
