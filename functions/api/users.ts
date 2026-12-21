import {
  type D1Database,
  type D1UserRow,
  type PagesFunctionContext,
  type WorkerEnv,
  addDaysToDateStr,
  d1UserToPublic,
  ensureD1Schema,
  extractBearerOrCookieToken,
  generateTokenHex,
  getTodayDateStr,
  hashPasswordWorker,
  jsonResponse,
  optionsResponse,
  verifyPaystackReference,
} from './_d1.ts';

async function getAuthenticatedUser(db: D1Database, request: Request): Promise<D1UserRow | null> {
  const token = extractBearerOrCookieToken(request);
  if (!token) return null;
  const session = await db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
    .bind(token)
    .first<{user_id: string; expires_at: string}>();
  if (!session || session.expires_at < new Date().toISOString()) {
    return null;
  }
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first<D1UserRow>();
}

export async function handleUsersRequest(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return optionsResponse(request);
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse(request, {ok: false, message: 'D1 binding DB is not configured.'}, 500);
  }
  await ensureD1Schema(db);

  if (request.method === 'GET') {
    const authUser = await getAuthenticatedUser(db, request);
    if (!authUser) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }

    const url = new URL(request.url);
    const filterUsername = (url.searchParams.get('username') || '').trim().toLowerCase();
    const filterId = (url.searchParams.get('id') || '').trim();

    if (authUser.role !== 'admin') {
      return jsonResponse(request, {ok: true, users: [d1UserToPublic(authUser)]});
    }

    if (filterId) {
      const row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(filterId).first<D1UserRow>();
      return jsonResponse(request, {ok: true, users: row ? [d1UserToPublic(row)] : []});
    }

    if (filterUsername) {
      const row = await db
        .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?')
        .bind(filterUsername, filterUsername)
        .first<D1UserRow>();
      return jsonResponse(request, {ok: true, users: row ? [d1UserToPublic(row)] : []});
    }

    const {results} = await db
      .prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 500')
      .all<D1UserRow>();
    return jsonResponse(request, {
      ok: true,
      users: (results || []).map(d1UserToPublic),
    });
  }

  if (request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      fullName?: string;
      name?: string;
      username?: string;
      email?: string;
      phoneNumber?: string;
      storeBranch?: string;
      password?: string;
    };

    const fullName = String(body.fullName || body.name || '').trim().slice(0, 80);
    const rawEmail = String(body.email || '').trim().toLowerCase();
    const rawPhone = String(body.phoneNumber || '').trim();
    const password = String(body.password || '');
    const rawUsername = String(body.username || '').trim().toLowerCase();
    const email = rawEmail || (rawPhone ? `${rawPhone.replace(/\D/g, '')}@gh.demaadi.local` : '');

    if (fullName.length < 2) {
      return jsonResponse(request, {ok: false, message: 'Full name is required.'}, 400);
    }
    if (!email) {
      return jsonResponse(request, {ok: false, message: 'Email or phone number is required.'}, 400);
    }
    if (password.length < 4 || password.length > 128) {
      return jsonResponse(
        request,
        {ok: false, message: 'Password must be between 4 and 128 characters.'},
        400,
      );
    }

    const username =
      rawUsername ||
      (email.includes('@') ? email.split('@')[0] : email)
        .replace(/[^a-z0-9._-]+/g, '.')
        .slice(0, 32) ||
      `user_${Date.now().toString(36)}`;

    const existing = await db
      .prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?')
      .bind(email, username)
      .first<{id: string}>();
    if (existing) {
      return jsonResponse(request, {ok: false, message: 'Account already exists.'}, 409);
    }

    const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM users').first<{cnt: number}>();
    const isBootstrapAdmin = (countRow?.cnt ?? 0) === 0;
    const role = isBootstrapAdmin ? 'admin' : 'user';
    const today = getTodayDateStr();
    const trialEndDate = addDaysToDateStr(today, 30);
    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    const passwordHash = await hashPasswordWorker(password);
    const storeBranch = String(body.storeBranch || '').trim() || 'Main Store';

    await db
      .prepare(
        `INSERT INTO users (
          id, username, email, full_name, phone_number, store_branch, role, status,
          password_hash, subscription_status, signup_date, trial_end_date,
          created_at, updated_at, last_login_at, sign_in_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .bind(
        id,
        username,
        email,
        fullName,
        rawPhone || null,
        storeBranch,
        role,
        passwordHash,
        isBootstrapAdmin ? 'exempt' : 'trial',
        today,
        trialEndDate,
        nowIso,
        nowIso,
        nowIso,
      )
      .run();

    const created = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<D1UserRow>();
    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await db
      .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(token, id, expiresAt, nowIso)
      .run();

    return jsonResponse(
      request,
      {
        ok: true,
        token,
        expiresAt,
        user: created ? d1UserToPublic(created) : null,
      },
      201,
    );
  }

  if (request.method === 'PATCH') {
    const authUser = await getAuthenticatedUser(db, request);
    if (!authUser) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }

    const body = (await request.json().catch(() => ({}))) as {
      id?: string;
      fullName?: string;
      storeBranch?: string;
      phoneNumber?: string;
      momoPaymentNumber?: string;
      momoNetwork?: string;
      paystackReference?: string;
      subscriptionStatus?: 'trial' | 'active' | 'expired' | 'exempt';
      status?: 'approved' | 'pending' | 'rejected' | 'suspended';
    };

    const targetId = authUser.role === 'admin' && body.id ? body.id.trim() : authUser.id;
    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first<D1UserRow>();
    if (!target) {
      return jsonResponse(request, {ok: false, message: 'User not found.'}, 404);
    }

    const today = getTodayDateStr();
    const nowIso = new Date().toISOString();
    const nextFullName = body.fullName ? body.fullName.trim().slice(0, 80) : target.full_name;
    const nextBranch = body.storeBranch ? body.storeBranch.trim().slice(0, 80) : target.store_branch;
    const nextPhone = body.phoneNumber !== undefined ? body.phoneNumber.trim() || null : target.phone_number;
    const nextStatus =
      authUser.role === 'admin' && body.status ? body.status : target.status;

    let nextSubStatus = target.subscription_status;
    let nextSubStart = target.subscription_start_date;
    let nextSubEnd = target.subscription_end_date;
    let nextMomoNum = target.momo_payment_number;
    let nextMomoNet = target.momo_network;
    let nextPayRef = target.paystack_reference;

    if (body.paystackReference && body.paystackReference.trim().length >= 3) {
      const ref = body.paystackReference.trim();
      const check = await verifyPaystackReference(ref, env);
      if (!check.verified) {
        return jsonResponse(
          request,
          {ok: false, message: check.message || 'Payment verification failed.'},
          check.reason === 'unconfigured' ? 503 : 402,
        );
      }
      nextSubStatus = 'active';
      nextSubStart = today;
      nextSubEnd = addDaysToDateStr(today, 30);
      nextMomoNum = body.momoPaymentNumber?.trim() || nextMomoNum;
      nextMomoNet = body.momoNetwork?.trim() || nextMomoNet;
      nextPayRef = ref;
    } else if (authUser.role === 'admin' && body.subscriptionStatus) {
      nextSubStatus = body.subscriptionStatus;
    }

    await db
      .prepare(
        `UPDATE users SET
          full_name = ?, store_branch = ?, phone_number = ?, status = ?,
          subscription_status = ?, subscription_start_date = ?, subscription_end_date = ?,
          momo_payment_number = ?, momo_network = ?, paystack_reference = ?, updated_at = ?
        WHERE id = ?`,
      )
      .bind(
        nextFullName,
        nextBranch,
        nextPhone,
        nextStatus,
        nextSubStatus,
        nextSubStart,
        nextSubEnd,
        nextMomoNum,
        nextMomoNet,
        nextPayRef,
        nowIso,
        target.id,
      )
      .run();

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first<D1UserRow>();
    return jsonResponse(request, {
      ok: true,
      user: updated ? d1UserToPublic(updated) : null,
    });
  }

  return jsonResponse(request, {ok: false, message: 'Method not allowed.'}, 405);
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  return handleUsersRequest(context.request, context.env);
}
