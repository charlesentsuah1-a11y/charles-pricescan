import {
  type D1UserRow,
  type PagesFunctionContext,
  type WorkerEnv,
  addDaysToDateStr,
  d1UserToPublic,
  ensureD1Schema,
  generateTokenHex,
  getTodayDateStr,
  hashPasswordWorker,
  isUniqueConstraintError,
  jsonResponse,
  optionsResponse,
  requireWorkerUser,
  revokeAllUserSessions,
  validateEmailFormat,
  verifyPaystackReference,
  verifyWorkerMutationOrigin,
} from './_d1.ts';

export async function handleUsersRequest(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return optionsResponse(request, env);
  }

  if (!verifyWorkerMutationOrigin(request, env)) {
    return jsonResponse(
      request,
      {ok: false, message: 'Cross-origin request rejected.'},
      403,
      undefined,
      env,
    );
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse(
      request,
      {ok: false, message: 'D1 binding DB is not configured.'},
      500,
      undefined,
      env,
    );
  }
  await ensureD1Schema(db);

  if (request.method === 'GET') {
    const authUser = await requireWorkerUser(db, request);
    if (!authUser) {
      return jsonResponse(
        request,
        {ok: false, message: 'Authentication required.'},
        401,
        undefined,
        env,
      );
    }

    const url = new URL(request.url);
    const filterUsername = (url.searchParams.get('username') || '').trim().toLowerCase();
    const filterId = (url.searchParams.get('id') || '').trim();

    if (authUser.role !== 'admin') {
      return jsonResponse(request, {ok: true, users: [d1UserToPublic(authUser)]}, 200, undefined, env);
    }

    if (filterId) {
      const row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(filterId).first<D1UserRow>();
      return jsonResponse(
        request,
        {ok: true, users: row ? [d1UserToPublic(row)] : []},
        200,
        undefined,
        env,
      );
    }

    if (filterUsername) {
      const row = await db
        .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?')
        .bind(filterUsername, filterUsername)
        .first<D1UserRow>();
      return jsonResponse(
        request,
        {ok: true, users: row ? [d1UserToPublic(row)] : []},
        200,
        undefined,
        env,
      );
    }

    const {results} = await db
      .prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 500')
      .all<D1UserRow>();
    return jsonResponse(
      request,
      {
        ok: true,
        users: (results || []).map(d1UserToPublic),
      },
      200,
      undefined,
      env,
    );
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
      return jsonResponse(request, {ok: false, message: 'Full name is required.'}, 400, undefined, env);
    }
    if (!email || !validateEmailFormat(email)) {
      return jsonResponse(
        request,
        {ok: false, message: 'A valid email address or phone number is required.'},
        400,
        undefined,
        env,
      );
    }
    if (password.length < 4 || password.length > 128) {
      return jsonResponse(
        request,
        {ok: false, message: 'Password must be between 4 and 128 characters.'},
        400,
        undefined,
        env,
      );
    }

    const username =
      rawUsername
        .replace(/\s+/g, '.')
        .replace(/[^a-z0-9._-]+/g, '')
        .slice(0, 32) ||
      (email.includes('@') ? email.split('@')[0] : email)
        .replace(/[^a-z0-9._-]+/g, '.')
        .slice(0, 32) ||
      `user_${Date.now().toString(36)}`;

    const existing = await db
      .prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?')
      .bind(email, username)
      .first<{id: string}>();
    if (existing) {
      return jsonResponse(request, {ok: false, message: 'Account already exists.'}, 409, undefined, env);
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

    try {
      const insertRes = await db
        .prepare(
          `INSERT INTO users (
            id, username, email, full_name, phone_number, store_branch, role, status,
            password_hash, subscription_status, signup_date, trial_end_date,
            created_at, updated_at, last_login_at, sign_in_count, email_verified
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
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

      if (!insertRes.success) {
        return jsonResponse(
          request,
          {ok: false, message: 'Unable to save account to database.'},
          500,
          undefined,
          env,
        );
      }
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return jsonResponse(
          request,
          {ok: false, message: 'Account already exists.'},
          409,
          undefined,
          env,
        );
      }
      return jsonResponse(
        request,
        {ok: false, message: 'Database error while creating account.'},
        500,
        undefined,
        env,
      );
    }

    const created = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<D1UserRow>();
    if (!created) {
      return jsonResponse(
        request,
        {ok: false, message: 'Account persistence verification failed.'},
        500,
        undefined,
        env,
      );
    }

    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const sessionRes = await db
      .prepare(
        'INSERT INTO sessions (token, user_id, expires_at, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(token, id, expiresAt, nowIso, nowIso)
      .run();

    if (!sessionRes.success) {
      return jsonResponse(
        request,
        {ok: false, message: 'Account created, but session could not be initialized. Please sign in.'},
        500,
        undefined,
        env,
      );
    }

    return jsonResponse(
      request,
      {
        ok: true,
        token,
        expiresAt,
        user: d1UserToPublic(created),
      },
      201,
      undefined,
      env,
    );
  }

  if (request.method === 'PATCH') {
    const authUser = await requireWorkerUser(db, request);
    if (!authUser) {
      return jsonResponse(
        request,
        {ok: false, message: 'Authentication required.'},
        401,
        undefined,
        env,
      );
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
      status?: 'approved' | 'pending' | 'rejected' | 'suspended' | 'disabled';
    };

    const targetId = authUser.role === 'admin' && body.id ? body.id.trim() : authUser.id;
    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first<D1UserRow>();
    if (!target) {
      return jsonResponse(request, {ok: false, message: 'User not found.'}, 404, undefined, env);
    }

    const today = getTodayDateStr();
    const nowIso = new Date().toISOString();
    const nextFullName = body.fullName ? body.fullName.trim().slice(0, 80) : target.full_name;
    const nextBranch = body.storeBranch ? body.storeBranch.trim().slice(0, 80) : target.store_branch;
    const nextPhone = body.phoneNumber !== undefined ? body.phoneNumber.trim() || null : target.phone_number;
    const allowedStatuses = new Set(['approved', 'pending', 'rejected', 'suspended', 'disabled']);
    const nextStatus =
      authUser.role === 'admin' && body.status && allowedStatuses.has(body.status)
        ? body.status
        : target.status;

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
          undefined,
          env,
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

    if (nextStatus === 'suspended' || nextStatus === 'rejected' || nextStatus === 'disabled') {
      await revokeAllUserSessions(db, target.id);
    }

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first<D1UserRow>();
    return jsonResponse(
      request,
      {
        ok: true,
        user: updated ? d1UserToPublic(updated) : null,
      },
      200,
      undefined,
      env,
    );
  }

  return jsonResponse(request, {ok: false, message: 'Method not allowed.'}, 405, undefined, env);
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  return handleUsersRequest(context.request, context.env);
}
