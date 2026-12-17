import {
  type D1Database,
  type D1UserRow,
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
  verifyPasswordWorker,
} from '../functions/api/_d1.ts';
import {handlePricesRequest} from '../functions/api/prices.ts';
import {handleProductsRequest} from '../functions/api/products.ts';
import {handleScansRequest} from '../functions/api/scans.ts';
import {handleUsersRequest} from '../functions/api/users.ts';
import {DEFAULT_STORE_BRANCHES} from './constants/storeBranches.ts';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function buildSessionCookie(token: string, request: Request, maxAgeSeconds = 30 * 24 * 3600): string {
  const isHttps = request.url.startsWith('https://');
  const parts = [
    `demaadi_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function clearSessionCookieHeader(request: Request): string {
  return buildSessionCookie('', request, 0);
}

function generateRecoveryCode(length = 8): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += RECOVERY_ALPHABET[bytes[i]! % RECOVERY_ALPHABET.length];
  }
  return out;
}

async function getSessionUser(db: D1Database, request: Request): Promise<{user: D1UserRow; token: string} | null> {
  const token = extractBearerOrCookieToken(request);
  if (!token) return null;
  const session = await db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
    .bind(token)
    .first<{user_id: string; expires_at: string}>();
  if (!session || session.expires_at < new Date().toISOString()) {
    return null;
  }
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first<D1UserRow>();
  if (!user) return null;
  return {user, token};
}

async function ensureEnvAdminInD1(db: D1Database, env: WorkerEnv): Promise<void> {
  const password = env.ADMIN_PASSWORD?.trim();
  if (!password) return;

  const rawUsername = (env.ADMIN_USERNAME?.trim() || 'admin').toLowerCase();
  const email = rawUsername.includes('@') ? rawUsername : `${rawUsername}@demaadi.local`;
  const username = rawUsername.includes('@') ? rawUsername.split('@')[0] || 'admin' : rawUsername;

  const existing = await db
    .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?')
    .bind(username, email)
    .first<D1UserRow>();

  const nowIso = new Date().toISOString();
  const today = getTodayDateStr();

  if (!existing) {
    const passwordHash = await hashPasswordWorker(password);
    await db
      .prepare(
        `INSERT INTO users (
          id, username, email, full_name, store_branch, role, status,
          password_hash, subscription_status, signup_date, trial_end_date,
          created_at, updated_at, sign_in_count
        ) VALUES (?, ?, ?, ?, 'Head Office', 'admin', 'approved', ?, 'exempt', ?, ?, ?, ?, 0)`,
      )
      .bind(
        crypto.randomUUID(),
        username,
        email,
        'Administrator',
        passwordHash,
        today,
        today,
        nowIso,
        nowIso,
      )
      .run();
    return;
  }

  const valid = await verifyPasswordWorker(password, existing.password_hash);
  if (!valid || existing.role !== 'admin' || existing.status !== 'approved') {
    const nextHash = valid ? existing.password_hash : await hashPasswordWorker(password);
    await db
      .prepare(
        `UPDATE users SET password_hash = ?, role = 'admin', status = 'approved',
         subscription_status = 'exempt', updated_at = ? WHERE id = ?`,
      )
      .bind(nextHash, nowIso, existing.id)
      .run();
  }
}

async function handleApiRoute(request: Request, env: WorkerEnv, pathname: string): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return optionsResponse(request);
  }

  if (pathname === '/health' || pathname === '/api/health') {
    return jsonResponse(request, {
      ok: true,
      status: 'ready',
      database: env.DB ? 'cloudflare-d1' : 'unconfigured',
      binding: 'DB',
    });
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse(
      request,
      {ok: false, message: 'D1 database binding "DB" is not configured in Wrangler.'},
      500,
    );
  }

  await ensureD1Schema(db);
  await ensureEnvAdminInD1(db, env);

  // Required D1 REST routes (backed by functions/api/*)
  if (pathname === '/api/users') {
    return handleUsersRequest(request, env);
  }
  if (pathname === '/api/products') {
    return handleProductsRequest(request, env);
  }
  if (pathname === '/api/prices') {
    return handlePricesRequest(request, env);
  }
  if (pathname === '/api/scans') {
    return handleScansRequest(request, env);
  }

  // Auth status
  if (pathname === '/api/auth/status' && request.method === 'GET') {
    return jsonResponse(request, {
      bootstrapRequired: false,
      defaultAdminUsername: env.ADMIN_USERNAME?.trim() || 'admin',
      emailDeliveryConfigured: false,
      envAdminOverride: Boolean(env.ADMIN_PASSWORD?.trim()),
      availableBranches: [...DEFAULT_STORE_BRANCHES],
      defaultBranch: '',
    });
  }

  // Sign Up
  if (pathname === '/api/auth/signup' && request.method === 'POST') {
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
    const rawUsername = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');

    const email =
      rawEmail ||
      (rawPhone
        ? `${rawPhone.replace(/\D/g, '')}@gh.demaadi.local`
        : rawUsername
          ? `${rawUsername}@demaadi.local`
          : '');

    if (fullName.length < 2) {
      return jsonResponse(request, {ok: false, message: 'Please enter your full name.'}, 400);
    }
    if (!email) {
      return jsonResponse(request, {ok: false, message: 'Please enter a valid email or username.'}, 400);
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
      return jsonResponse(
        request,
        {ok: false, existingAccount: true, message: 'Account already exists'},
        409,
      );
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

    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    await db
      .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(token, id, expiresAt, nowIso)
      .run();

    const created = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<D1UserRow>();
    return jsonResponse(
      request,
      {
        token,
        expiresAt,
        user: created ? d1UserToPublic(created) : null,
      },
      201,
      {'Set-Cookie': buildSessionCookie(token, request)},
    );
  }

  // Login (username, email, or phone number + password)
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      username?: string;
      password?: string;
    };
    const identifier = String(body.identifier || body.email || body.username || '')
      .trim()
      .toLowerCase();
    const password = String(body.password || '');

    if (!identifier || !password) {
      return jsonResponse(
        request,
        {ok: false, message: 'Enter your username/email and password.'},
        400,
      );
    }

    const user = await db
      .prepare(
        `SELECT * FROM users
         WHERE lower(username) = ? OR lower(email) = ? OR phone_number = ?
         LIMIT 1`,
      )
      .bind(identifier, identifier, identifier)
      .first<D1UserRow>();

    if (!user || !(await verifyPasswordWorker(password, user.password_hash))) {
      return jsonResponse(
        request,
        {ok: false, message: 'Invalid username/email or password.'},
        401,
      );
    }

    if (user.status !== 'approved') {
      return jsonResponse(
        request,
        {
          ok: false,
          status: user.status,
          message:
            user.status === 'suspended'
              ? 'Your account has been suspended by the administrator.'
              : 'Your account access was cancelled by the administrator.',
        },
        403,
      );
    }

    const pubUser = d1UserToPublic(user);
    if (pubUser.isTrialExpired) {
      return jsonResponse(
        request,
        {
          ok: false,
          code: 'TRIAL_EXPIRED',
          trialExpired: true,
          trialExpiresAt: pubUser.trialEndDate,
          user: pubUser,
          message: 'Your Trial Version has expired. Please renew your subscription to continue.',
        },
        403,
      );
    }

    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `UPDATE users SET
          admin_reset_requested = 0, admin_reset_requested_at = NULL,
          reset_request_note = NULL, recovery_code_hash = NULL, recovery_code_expires_at = NULL,
          last_login_at = ?, sign_in_count = sign_in_count + 1, updated_at = ?
         WHERE id = ?`,
      )
      .bind(nowIso, nowIso, user.id)
      .run();

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<D1UserRow>();
    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    await db
      .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(token, user.id, expiresAt, nowIso)
      .run();

    return jsonResponse(
      request,
      {
        token,
        expiresAt,
        user: updated ? d1UserToPublic(updated) : pubUser,
      },
      200,
      {'Set-Cookie': buildSessionCookie(token, request)},
    );
  }

  // Check active session
  if (pathname === '/api/auth/session' && (request.method === 'GET' || request.method === 'POST')) {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'No active session.'}, 401);
    }
    const pub = d1UserToPublic(auth.user);
    if (auth.user.status !== 'approved' || pub.isTrialExpired) {
      return jsonResponse(
        request,
        {
          ok: false,
          code: pub.isTrialExpired ? 'TRIAL_EXPIRED' : 'FORBIDDEN',
          trialExpired: pub.isTrialExpired,
          trialExpiresAt: pub.trialEndDate,
          user: pub,
          message: 'Your subscription or trial has expired.',
        },
        403,
      );
    }
    return jsonResponse(request, {
      token: auth.token,
      expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
      user: pub,
    });
  }

  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    const token = extractBearerOrCookieToken(request);
    if (token) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    }
    return jsonResponse(
      request,
      {ok: true, message: 'Signed out.'},
      200,
      {'Set-Cookie': clearSessionCookieHeader(request)},
    );
  }

  // Account recovery step 1: request one-time code
  if (pathname === '/api/auth/recover-request' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      username?: string;
      note?: string;
    };
    const identifier = String(body.identifier || body.email || body.username || '')
      .trim()
      .toLowerCase();
    const note = String(body.note || '').trim().slice(0, 240);
    if (!identifier) {
      return jsonResponse(request, {ok: false, message: 'Enter your username or email.'}, 400);
    }

    const user = await db
      .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ? LIMIT 1')
      .bind(identifier, identifier)
      .first<D1UserRow>();
    if (user && user.status === 'approved') {
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `UPDATE users SET admin_reset_requested = 1, admin_reset_requested_at = ?,
           reset_request_note = ?, updated_at = ? WHERE id = ?`,
        )
        .bind(nowIso, note || 'Requested via Sign In page', nowIso, user.id)
        .run();
    }
    return jsonResponse(request, {
      ok: true,
      adminResetRequested: true,
      message:
        'Recovery request recorded. Ask your administrator for a one-time recovery code, then enter it below.',
    });
  }

  // Account recovery step 2: verify recovery code & set new password
  if (pathname === '/api/auth/recover-complete' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      recoveryCode?: string;
      newPassword?: string;
    };
    const identifier = String(body.identifier || body.email || '').trim().toLowerCase();
    const recoveryCode = String(body.recoveryCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const newPassword = String(body.newPassword || '');

    if (!identifier || recoveryCode.length < 6) {
      return jsonResponse(
        request,
        {ok: false, message: 'Enter your username/email and valid recovery code.'},
        400,
      );
    }
    if (newPassword.length < 4 || newPassword.length > 128) {
      return jsonResponse(
        request,
        {ok: false, message: 'New password must be between 4 and 128 characters.'},
        400,
      );
    }

    const user = await db
      .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ? LIMIT 1')
      .bind(identifier, identifier)
      .first<D1UserRow>();

    const validCode =
      user &&
      user.recovery_code_hash &&
      user.recovery_code_expires_at &&
      user.recovery_code_expires_at > new Date().toISOString() &&
      (await verifyPasswordWorker(recoveryCode, user.recovery_code_hash));

    if (!user || !validCode) {
      return jsonResponse(
        request,
        {ok: false, message: 'Invalid or expired recovery code.'},
        401,
      );
    }

    const nowIso = new Date().toISOString();
    const newHash = await hashPasswordWorker(newPassword);
    await db
      .prepare(
        `UPDATE users SET
          password_hash = ?, admin_reset_requested = 0, admin_reset_requested_at = NULL,
          reset_request_note = NULL, recovery_code_hash = NULL, recovery_code_expires_at = NULL,
          last_login_at = ?, sign_in_count = sign_in_count + 1, updated_at = ?
         WHERE id = ?`,
      )
      .bind(newHash, nowIso, nowIso, user.id)
      .run();

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<D1UserRow>();
    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    await db
      .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(token, user.id, expiresAt, nowIso)
      .run();

    return jsonResponse(
      request,
      {
        token,
        expiresAt,
        user: updated ? d1UserToPublic(updated) : null,
      },
      200,
      {'Set-Cookie': buildSessionCookie(token, request)},
    );
  }

  // Paystack Mobile Money subscription activation for D1 user
  if (pathname === '/api/auth/subscription-activate' && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      password?: string;
      momoPaidNumber?: string;
      momoNetwork?: string;
      paystackReference?: string;
    };

    let targetUser: D1UserRow | null = auth?.user ?? null;
    if (!targetUser && body.identifier) {
      const cleanId = body.identifier.trim().toLowerCase();
      const candidate = await db
        .prepare(
          'SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ? OR phone_number = ? LIMIT 1',
        )
        .bind(cleanId, cleanId, cleanId)
        .first<D1UserRow>();
      if (candidate && body.password && (await verifyPasswordWorker(body.password, candidate.password_hash))) {
        targetUser = candidate;
      }
    }

    if (!targetUser) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }

    const ref = String(body.paystackReference || '').trim();
    if (ref.length < 3) {
      return jsonResponse(
        request,
        {ok: false, message: 'Please enter a valid Paystack reference.'},
        400,
      );
    }

    const today = getTodayDateStr();
    const subEndDate = addDaysToDateStr(today, 30);
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `UPDATE users SET
          subscription_status = 'active',
          subscription_start_date = ?,
          subscription_end_date = ?,
          momo_payment_number = ?,
          momo_network = ?,
          paystack_reference = ?,
          updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        today,
        subEndDate,
        String(body.momoPaidNumber || '').trim() || null,
        String(body.momoNetwork || '').trim() || null,
        ref,
        nowIso,
        targetUser.id,
      )
      .run();

    const updated = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(targetUser.id)
      .first<D1UserRow>();
    return jsonResponse(request, {
      ok: true,
      user: updated ? d1UserToPublic(updated) : null,
      message: `Payment received. Your subscription is active until ${subEndDate}`,
    });
  }

  // Profile update
  if (pathname === '/api/auth/profile' && request.method === 'PATCH') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }
    const body = (await request.json().catch(() => ({}))) as {
      fullName?: string;
      email?: string;
      storeBranch?: string;
    };
    const nextName = String(body.fullName || auth.user.full_name).trim().slice(0, 80);
    const nextEmail = body.email ? body.email.trim().toLowerCase() : auth.user.email;
    const nextBranch = body.storeBranch ? body.storeBranch.trim().slice(0, 80) : auth.user.store_branch;
    const nowIso = new Date().toISOString();

    await db
      .prepare('UPDATE users SET full_name = ?, email = ?, store_branch = ?, updated_at = ? WHERE id = ?')
      .bind(nextName, nextEmail, nextBranch, nowIso, auth.user.id)
      .run();

    const updated = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(auth.user.id)
      .first<D1UserRow>();
    return jsonResponse(request, {ok: true, user: updated ? d1UserToPublic(updated) : null});
  }

  // Change password
  if (pathname === '/api/auth/change-password' && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }
    const body = (await request.json().catch(() => ({}))) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const currentPw = String(body.currentPassword || '');
    const newPw = String(body.newPassword || '');
    if (!(await verifyPasswordWorker(currentPw, auth.user.password_hash))) {
      return jsonResponse(request, {ok: false, message: 'Current password is incorrect.'}, 401);
    }
    if (newPw.length < 4 || newPw.length > 128) {
      return jsonResponse(request, {ok: false, message: 'New password must be 4-128 characters.'}, 400);
    }

    const nowIso = new Date().toISOString();
    const newHash = await hashPasswordWorker(newPw);
    await db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(newHash, nowIso, auth.user.id)
      .run();

    const updated = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(auth.user.id)
      .first<D1UserRow>();
    return jsonResponse(request, {
      ok: true,
      token: auth.token,
      user: updated ? d1UserToPublic(updated) : null,
    });
  }

  // Admin: list users & issue recovery code
  if (pathname === '/api/admin/users' && request.method === 'GET') {
    const auth = await getSessionUser(db, request);
    if (!auth || auth.user.role !== 'admin') {
      return jsonResponse(request, {ok: false, message: 'Administrator access required.'}, 403);
    }
    const {results} = await db
      .prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 500')
      .all<D1UserRow>();
    return jsonResponse(request, {
      ok: true,
      users: (results || []).map(d1UserToPublic),
    });
  }

  const issueCodeMatch = /^\/api\/admin\/users\/([^/]+)\/issue-recovery-code$/.exec(pathname);
  if (issueCodeMatch && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    if (!auth || auth.user.role !== 'admin') {
      return jsonResponse(request, {ok: false, message: 'Administrator access required.'}, 403);
    }
    const targetId = decodeURIComponent(issueCodeMatch[1]!);
    const code = generateRecoveryCode(8);
    const codeHash = await hashPasswordWorker(code);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await db
      .prepare(
        `UPDATE users SET recovery_code_hash = ?, recovery_code_expires_at = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(codeHash, expiresAt, new Date().toISOString(), targetId)
      .run();
    return jsonResponse(request, {ok: true, recoveryCode: code, expiresAt});
  }

  // Stock Receipts backed by D1 scans table
  if (pathname === '/api/stock-receipts') {
    if (request.method === 'GET') {
      const {results} = await db
        .prepare('SELECT * FROM scans ORDER BY created_at DESC LIMIT 500')
        .all<{
          id: string;
          barcode: string;
          item_code: string | null;
          product_name: string;
          store: string;
          department: string | null;
          cartons: number;
          quantity: number;
          expiry_date: string;
          receipt_date: string;
          entry_date: string;
          username: string | null;
          created_at: string;
        }>();
      const receipts = (results || []).map((r) => ({
        id: r.id,
        itemCode: r.item_code || r.barcode,
        itemName: r.product_name,
        barcode: r.barcode,
        department: r.department || 'GENERAL',
        cartons: r.cartons || r.quantity || 1,
        quantity: r.quantity || 1,
        receivedDate: r.receipt_date || r.entry_date,
        expiryDate: r.expiry_date || '',
        storeBranch: r.store || 'Melcom',
        receivedBy: r.username || 'staff',
        receivedByName: r.username || 'Staff',
        status: 'saved' as const,
        createdAt: r.created_at,
        updatedAt: r.created_at,
      }));
      return jsonResponse(request, {
        ok: true,
        receipts,
        branches: ['Melcom', ...DEFAULT_STORE_BRANCHES],
        departments: [],
        activities: [],
      });
    }
    if (request.method === 'POST') {
      const cloned = new Request(new URL('/api/scans', request.url).toString(), request);
      return handleScansRequest(cloned, env);
    }
  }

  // Catalog lookup against D1 products & prices
  if (pathname === '/api/catalog/lookup' && request.method === 'GET') {
    const url = new URL(request.url);
    const code = (url.searchParams.get('code') || '').trim().toUpperCase();
    const checkedAt = new Date().toISOString();
    if (!code) {
      return jsonResponse(
        request,
        {
          status: 'upstream_error',
          queryCode: code,
          sourceUrl: 'Demaadi D1 Catalog',
          message: 'Enter a valid item code or barcode.',
          checkedAt,
        },
        400,
      );
    }

    const row = await db
      .prepare(
        `SELECT p.item_code, p.barcode, p.barcodes_json, p.item_name, p.department, p.pack_size, p.type,
                pr.selling_price, pr.promo_price, pr.wh_qty, pr.shop_qty, pr.sales_qty, pr.grn_date, pr.pen_po
         FROM products p
         LEFT JOIN prices pr ON upper(pr.item_code) = upper(p.item_code)
         WHERE upper(p.item_code) = ? OR upper(p.barcode) = ? OR p.barcodes_json LIKE ?
         LIMIT 1`,
      )
      .bind(code, code, `%${code}%`)
      .first<Record<string, unknown>>();

    if (row) {
      return jsonResponse(request, {
        status: 'found',
        queryCode: code,
        sourceUrl: 'Demaadi D1 Catalog',
        dataSource: 'database',
        checkedAt,
        item: {
          itemCode: String(row.item_code || code),
          itemName: String(row.item_name || ''),
          barcode: row.barcode ? String(row.barcode) : undefined,
          sellingPrice: String(row.selling_price || ''),
          promoPrice: String(row.promo_price || ''),
          department: String(row.department || ''),
          packSize: String(row.pack_size || ''),
          type: String(row.type || ''),
          grnDate: String(row.grn_date || ''),
          penPo: String(row.pen_po || '0'),
          wh: String(row.wh_qty || '0'),
          shop: String(row.shop_qty || '0'),
          sales: String(row.sales_qty || '0'),
          origin: 'live',
        },
      });
    }

    return jsonResponse(request, {
      status: 'not_found',
      queryCode: code,
      sourceUrl: 'Demaadi D1 Catalog',
      checkedAt,
      message: 'Item not found in D1 catalog.',
    });
  }

  // Scan history backed by D1 scans table
  if (pathname === '/api/catalog/history') {
    if (request.method === 'GET') {
      const {results} = await db
        .prepare('SELECT * FROM scans ORDER BY created_at DESC LIMIT 15')
        .all<{
          id: string;
          barcode: string;
          item_code: string | null;
          product_name: string;
          price: string;
          store: string;
          department: string | null;
          username: string | null;
          created_at: string;
        }>();
      const entries = (results || []).map((r) => ({
        id: r.id,
        barcode: r.barcode,
        status: 'found' as const,
        scannedAt: r.created_at,
        dataSource: 'database' as const,
        storeBranch: r.store || 'Melcom',
        username: r.username || undefined,
        item: {
          itemCode: r.item_code || r.barcode,
          itemName: r.product_name,
          barcode: r.barcode,
          sellingPrice: r.price || '',
          promoPrice: '',
          department: r.department || '',
          packSize: '',
          type: '',
          grnDate: '',
          penPo: '0',
          wh: '0',
          shop: '0',
          sales: '0',
          origin: 'live' as const,
        },
      }));
      return jsonResponse(request, {entries});
    }
    if (request.method === 'POST' || request.method === 'DELETE') {
      return jsonResponse(request, {ok: true, entries: []});
    }
  }

  // Usage & Sync Status backed by D1 counts
  if (pathname === '/api/catalog/usage' && request.method === 'GET') {
    const scansRow = await db.prepare('SELECT COUNT(*) AS cnt FROM scans').first<{cnt: number}>();
    const usersRow = await db.prepare('SELECT COUNT(*) AS cnt FROM users').first<{cnt: number}>();
    const totalLookups = scansRow?.cnt ?? 0;
    return jsonResponse(request, {
      totalUses: totalLookups,
      totalLookups,
      totalSignIns: usersRow?.cnt ?? 0,
      connectedDevicesCount: usersRow?.cnt ?? 0,
      updatedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/usage/sync' && request.method === 'POST') {
    const scansRow = await db.prepare('SELECT COUNT(*) AS cnt FROM scans').first<{cnt: number}>();
    const totalLookups = scansRow?.cnt ?? 0;
    return jsonResponse(request, {
      totalUses: totalLookups,
      totalLookups,
      totalSignIns: 1,
      updatedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/sync-status' && request.method === 'GET') {
    const prodRow = await db.prepare('SELECT COUNT(*) AS cnt FROM products').first<{cnt: number}>();
    return jsonResponse(request, {
      version: 'd1-v1',
      count: prodRow?.cnt ?? 0,
      upstreamReachable: true,
      checkedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/barcodes' && request.method === 'GET') {
    const {results} = await db
      .prepare('SELECT item_code, barcode, barcodes_json FROM products WHERE barcode IS NOT NULL LIMIT 5000')
      .all<{item_code: string; barcode: string | null; barcodes_json: string | null}>();
    const mappings: Record<string, string[]> = {};
    let totalBarcodes = 0;
    for (const row of results || []) {
      const list = new Set<string>();
      if (row.barcode) list.add(row.barcode);
      if (row.barcodes_json) {
        try {
          const parsed = JSON.parse(row.barcodes_json);
          if (Array.isArray(parsed)) {
            for (const b of parsed) if (typeof b === 'string' && b) list.add(b);
          }
        } catch {
          // ignore malformed JSON
        }
      }
      if (list.size > 0) {
        mappings[row.item_code] = Array.from(list);
        totalBarcodes += list.size;
      }
    }
    return jsonResponse(request, {
      mappings,
      totalBarcodes,
      checkedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/sync-barcodes' && request.method === 'POST') {
    return jsonResponse(request, {
      ok: true,
      linkedCount: 0,
      totalBarcodes: 0,
      mappings: {},
      checkedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/shop-report' && request.method === 'GET') {
    const scansRow = await db.prepare('SELECT COUNT(*) AS cnt FROM scans').first<{cnt: number}>();
    const totalLookups = scansRow?.cnt ?? 0;
    return jsonResponse(request, {
      scope: 'all',
      userBranch: 'Melcom',
      companyUsage: {
        totalUses: totalLookups,
        totalLookups,
        totalSignIns: 1,
        updatedAt: new Date().toISOString(),
      },
      companyTotalBranchesActive: 1,
      companyTotalLookups: totalLookups,
      companyTotalBarcodesLinked: 0,
      shops: [],
      generatedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/expiry-register/summary' && request.method === 'GET') {
    return jsonResponse(request, {
      ok: true,
      loaded: false,
      count: 0,
      summary: {
        totalRecords: 0,
        totalClosingQty: 0,
        totalStockValue: 0,
        totalCostValue: 0,
        expiredCount: 0,
        criticalCount: 0,
        warningCount: 0,
        watchCount: 0,
        safeCount: 0,
      },
    });
  }

  if (pathname === '/api/expiry-register' && request.method === 'GET') {
    return jsonResponse(request, {
      ok: true,
      loaded: false,
      count: 0,
      filteredCount: 0,
      page: 1,
      pageSize: 100,
      totalPages: 1,
      records: [],
      filterOptions: {zones: [], stores: [], departments: [], groups: [], subGroups: []},
      summary: {
        totalRecords: 0,
        totalClosingQty: 0,
        totalStockValue: 0,
        totalCostValue: 0,
        expiredCount: 0,
        criticalCount: 0,
        warningCount: 0,
        watchCount: 0,
        safeCount: 0,
      },
    });
  }

  return jsonResponse(request, {ok: false, message: `Unknown API endpoint: ${pathname}`}, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return handleApiRoute(request, env, url.pathname);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Static assets binding ASSETS is not configured.', {status: 500});
  },
};
