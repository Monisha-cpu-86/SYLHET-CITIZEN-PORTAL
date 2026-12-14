import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import app from '../src/app.js';
import db from '../src/db.js';
import { removeReportImage } from '../src/services/photos.js';
import { CLIENT_ORIGIN } from '../src/config/env.js';
import { SCC_REPORT_CATEGORIES } from '../../shared/sylhet.js';

const citizens = [
  { id: 1, email: 'demo@example.com', name: 'Demo User', password: 'demo123', role: 'citizen', department: null },
  { id: 2, email: 'ayesha@example.com', name: 'Ayesha Rahman', password: 'ayesha123', role: 'citizen', department: null },
  { id: 3, email: 'tanvir@example.com', name: 'Tanvir Hasan', password: 'tanvir123', role: 'citizen', department: null },
];
const admin = {
  id: 4,
  email: 'admin@scc.local',
  name: 'SCC Super Admin',
  password: 'SCCadmin2026!',
  role: 'super_admin',
  department: null,
};

let users;
let complaints;
let history;
let sessions;
let photos;
let storedPhotoFiles;
let nextComplaintId;
let nextHistoryId;
let nextPhotoId;

const originalExecute = db.execute;
const originalGetConnection = db.getConnection;

function userSafe(user) {
  if (!user) return undefined;
  const { id, email, name, role, department } = user;
  return { id, email, name, role, department };
}

function executeResult(rows = [], result = {}) {
  return [rows, result];
}

function writeResult(result = {}) {
  return [result, undefined];
}

function createMockConnection() {
  return {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params = []) {
      const query = sql.replace(/\s+/g, ' ').trim();
      if (query.startsWith('SELECT * FROM complaints WHERE id = ? AND deleted_at IS NULL FOR UPDATE')) {
        const complaint = complaints.find((entry) => entry.id === Number(params[0]) && !entry.deleted_at);
        return executeResult(complaint ? [{ ...complaint }] : []);
      }
      if (query.startsWith('SELECT id, report_code FROM complaints WHERE id = ? AND deleted_at IS NULL FOR UPDATE')) {
        const complaint = complaints.find((entry) => entry.id === Number(params[0]) && !entry.deleted_at);
        return executeResult(complaint ? [{ id: complaint.id, report_code: complaint.report_code }] : []);
      }
      if (query.startsWith("SELECT id FROM users WHERE id = ? AND role = 'citizen'")) {
        const user = users.find((entry) => entry.id === Number(params[0]) && entry.role === 'citizen' && !entry.deleted_at);
        return executeResult(user ? [{ id: user.id }] : []);
      }
      if (query.startsWith('UPDATE complaints SET report_code = ? WHERE id = ?')) {
        const complaint = complaints.find((entry) => entry.id === Number(params[1]));
        complaint.report_code = params[0];
        return writeResult({ affectedRows: 1 });
      }
      if (query.startsWith('UPDATE complaints SET deleted_at = ?')) {
        const complaint = complaints.find((entry) => entry.id === Number(params[2]));
        assert.ok(complaint, `Expected complaint ${params[2]} to exist`);
        complaint.deleted_at = params[0];
        complaint.updated_at = params[1];
        return writeResult({ affectedRows: 1 });
      }
      if (query.startsWith('UPDATE complaints SET ')) {
        const fields = [...query.matchAll(/`([^`]+)` = \?/g)].map((match) => match[1]);
        const complaintId = Number(params[params.length - 1]);
        const complaint = complaints.find((entry) => entry.id === complaintId);
        assert.ok(complaint, `Expected complaint ${complaintId} to exist`);
        fields.forEach((field, index) => { complaint[field] = params[index]; });
        return writeResult({ affectedRows: 1 });
      }
      if (query.startsWith('INSERT INTO complaints')) {
        if (query.includes("VALUES (?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?)")) {
          const [user_id, type, ward, description, priority, latitude, longitude, location_text, location_not_shared, created_at, updated_at] = params;
          const complaint = {
            id: nextComplaintId++,
            user_id,
            type,
            ward,
            description,
            status: 'submitted',
            priority,
            latitude,
            longitude,
            location_text,
            location_not_shared,
            created_at,
            updated_at,
            report_code: null,
            public_response: null,
            internal_notes: null,
            due_at: null,
            assigned_department: null,
            assigned_to: null,
            deleted_at: null,
          };
          complaints.push(complaint);
          return writeResult({ insertId: complaint.id });
        }
        const [user_id, type, ward, description, priority, latitude, longitude, location_text, location_not_shared, idempotency_key, created_at, updated_at] = params;
        const complaint = {
          id: nextComplaintId++,
          user_id,
          type,
          ward,
          description,
          status: 'submitted',
          priority,
          latitude,
          longitude,
          location_text,
          location_not_shared,
          idempotency_key,
          created_at,
          updated_at,
          report_code: null,
          public_response: null,
          internal_notes: null,
          due_at: null,
          assigned_department: null,
          assigned_to: null,
          deleted_at: null,
        };
        complaints.push(complaint);
        return writeResult({ insertId: complaint.id });
      }
      if (query.startsWith('INSERT INTO complaint_status_history')) {
        const [complaint_id, changed_by, from_status, to_status, ...rest] = params;
        const includesPublicNote = query.includes('public_note');
        history.push({
          id: nextHistoryId++,
          complaint_id,
          changed_by,
          from_status,
          to_status,
          public_note: includesPublicNote ? rest[0] || null : null,
          internal_note: includesPublicNote && rest.length > 2 ? rest[1] : null,
          created_at: rest[rest.length - 1],
        });
        return writeResult({ insertId: nextHistoryId - 1 });
      }
      if (query.startsWith('INSERT INTO complaint_photos')) {
        const [complaint_id, file_name, mime_type, file_size, width, height, created_at] = params;
        storedPhotoFiles.push(file_name);
        photos.push({
          id: nextPhotoId++,
          complaint_id,
          file_name,
          mime_type,
          file_size,
          width,
          height,
          photo_kind: 'issue',
          created_at,
        });
        return writeResult({ insertId: nextPhotoId - 1 });
      }
      if (query.startsWith('INSERT INTO notifications') || query.startsWith('INSERT INTO audit_log')) {
        return writeResult({ insertId: 1 });
      }
      throw new Error(`Unexpected transactional query: ${query}`);
    },
  };
}

async function mockExecute(sql, params = []) {
  const query = sql.replace(/\s+/g, ' ').trim();
  if (query.startsWith('SELECT session_data, expires_at FROM sessions WHERE session_id = ?')) {
    const stored = sessions.get(params[0]);
    return executeResult(stored ? [{ session_data: stored.session_data, expires_at: stored.expires_at }] : []);
  }
  if (query.startsWith('INSERT INTO sessions')) {
    sessions.set(params[0], { session_data: params[1], expires_at: params[2] });
    return executeResult([], { affectedRows: 1 });
  }
  if (query.startsWith('DELETE FROM sessions WHERE session_id = ?')) {
    sessions.delete(params[0]);
    return executeResult([], { affectedRows: 1 });
  }
  if (query.startsWith('UPDATE sessions SET expires_at = ? WHERE session_id = ?')) {
    const stored = sessions.get(params[1]);
    if (stored) stored.expires_at = params[0];
    return executeResult([], { affectedRows: stored ? 1 : 0 });
  }
  if (query.startsWith('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL')) {
    const user = users.find((entry) => entry.email === params[0]);
    return executeResult(user ? [{ ...user }] : []);
  }
  if (query.startsWith('SELECT id, email, name, role, department FROM users WHERE id = ?')) {
    const user = users.find((entry) => entry.id === Number(params[0]));
    return executeResult(user ? [userSafe(user)] : []);
  }
  if (query.startsWith('SELECT id, role FROM users WHERE id = ?')) {
    const user = users.find((entry) => entry.id === Number(params[0])
      && ['super_admin', 'scc_officer', 'viewer'].includes(entry.role) && !entry.deleted_at);
    return executeResult(user ? [{ id: user.id, role: user.role }] : []);
  }
  if (query.startsWith('UPDATE users SET password_hash = ?')) {
    const user = users.find((entry) => entry.id === Number(params[1])
      && ['super_admin', 'scc_officer', 'viewer'].includes(entry.role) && !entry.deleted_at);
    if (user) user.password_hash = params[0];
    return executeResult([], { affectedRows: user ? 1 : 0 });
  }
  if (query.startsWith('UPDATE users SET `department` = ?')) {
    const user = users.find((entry) => entry.id === Number(params[1]) && entry.role === 'super_admin' && !entry.deleted_at);
    if (user) user.department = params[0];
    return executeResult([], { affectedRows: user ? 1 : 0 });
  }
  if (query.startsWith('SELECT id, name, email, role, department, created_at FROM users WHERE id = ?')) {
    const user = users.find((entry) => entry.id === Number(params[0]) && !entry.deleted_at);
    return executeResult(user ? [{
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      department: user.department,
      created_at: user.created_at || null,
    }] : []);
  }
  if (query.startsWith('SELECT id FROM complaints WHERE user_id = ? AND idempotency_key = ?')) {
    const complaint = complaints.find((entry) => entry.user_id === Number(params[0]) && entry.idempotency_key === params[1]);
    return executeResult(complaint ? [{ id: complaint.id }] : []);
  }
  if (query.startsWith('SELECT COUNT(*) AS count FROM complaints WHERE user_id = ? AND created_at')) {
    const count = complaints.filter((entry) => entry.user_id === Number(params[0])).length;
    return executeResult([{ count }]);
  }
  if (query.startsWith('INSERT INTO complaints')) {
    const [user_id, type, ward, description, priority, latitude, longitude, location_text, location_not_shared, idempotency_key, created_at, updated_at] = params;
    const complaint = {
      id: nextComplaintId++,
      user_id,
      type,
      ward,
      description,
      status: 'submitted',
      priority,
      latitude,
      longitude,
      location_text,
      location_not_shared,
      idempotency_key,
      created_at,
      updated_at,
      report_code: null,
      public_response: null,
      internal_notes: null,
      due_at: null,
      assigned_department: null,
      assigned_to: null,
      deleted_at: null,
    };
    complaints.push(complaint);
    return executeResult([], { insertId: complaint.id });
  }
  if (query.startsWith('UPDATE complaints SET report_code = ? WHERE id = ?')) {
    const complaint = complaints.find((entry) => entry.id === Number(params[1]));
    complaint.report_code = params[0];
    return executeResult([], { affectedRows: 1 });
  }
  if (query.startsWith('INSERT INTO complaint_status_history')) {
    const [complaint_id, changed_by, from_status, to_status, created_at] = params;
    history.push({ id: nextHistoryId++, complaint_id, changed_by, from_status, to_status, public_note: null, created_at });
    return executeResult([], { insertId: nextHistoryId - 1 });
  }
  if (query.startsWith('SELECT complaint_id, from_status, to_status, public_note, created_at FROM complaint_status_history')) {
    return executeResult(history.filter((entry) => params.map(Number).includes(entry.complaint_id)));
  }
  if (query.startsWith('SELECT id, complaint_id, mime_type, file_size, width, height, photo_kind FROM complaint_photos')) {
    return executeResult(photos.filter((photo) => params.map(Number).includes(photo.complaint_id)));
  }
  if (query.startsWith('SELECT c.*, COALESCE(c.report_code') && query.includes('WHERE c.id = ? AND c.user_id = ?')) {
    const complaint = complaints.find((entry) => entry.id === Number(params[0])
      && entry.user_id === Number(params[1]) && !entry.deleted_at);
    return executeResult(complaint ? [{ ...complaint }] : []);
  }
  if (query.startsWith('SELECT c.*, COALESCE(c.report_code') && query.includes('WHERE c.user_id = ?')) {
    const pagination = query.match(/LIMIT (\d+) OFFSET (\d+)$/);
    const userId = Number(params[0]);
    const limit = Number(pagination?.[1]);
    const offset = Number(pagination?.[2]);
    const rows = complaints.filter((entry) => entry.user_id === userId && !entry.deleted_at)
      .sort((left, right) => right.created_at - left.created_at)
      .slice(offset, offset + limit);
    return executeResult(rows.map((entry) => ({ ...entry })));
  }
  if (query.startsWith('SELECT COUNT(*) AS total FROM complaints WHERE user_id = ?')) {
    return executeResult([{ total: complaints.filter((entry) => entry.user_id === Number(params[0]) && !entry.deleted_at).length }]);
  }
  if (query.startsWith('SELECT c.id, c.report_code, c.user_id, u.name AS citizen_name')) {
    const pagination = query.match(/LIMIT (\d+) OFFSET (\d+)$/);
    const limit = Number(pagination?.[1]);
    const offset = Number(pagination?.[2]);
    return executeResult(complaints.filter((entry) => !entry.deleted_at).map((entry) => {
      const citizen = users.find((user) => user.id === entry.user_id);
      return {
        ...entry,
        citizen_name: citizen.name,
        citizen_email: citizen.email,
        is_overdue: 0,
      };
    }).slice(offset, offset + limit));
  }
  if (query.startsWith('SELECT COUNT(*) AS total FROM complaints c JOIN users u')) {
    return executeResult([{ total: complaints.filter((entry) => !entry.deleted_at).length }]);
  }
  if (query.startsWith('SELECT COUNT(*) AS total, SUM(status IN')) {
    const visible = complaints.filter((entry) => !entry.deleted_at
      && (!query.includes('c.user_id = ?') || entry.user_id === Number(params[0])));
    return executeResult([{
      total: visible.length,
      inProgress: visible.filter((entry) => ['submitted', 'open', 'acknowledged', 'reopened', 'in_progress'].includes(entry.status)).length,
      resolved: visible.filter((entry) => ['resolved', 'confirmed_resolved'].includes(entry.status)).length,
    }]);
  }
  if (query.startsWith('SELECT c.type AS name, COUNT(*) AS value')) {
    const visible = complaints.filter((entry) => !entry.deleted_at
      && (!query.includes('c.user_id = ?') || entry.user_id === Number(params[0])));
    return executeResult([...new Set(visible.map((entry) => entry.type))].map((name) => ({
      name,
      value: visible.filter((entry) => entry.type === name).length,
    })));
  }
  if (query.startsWith('SELECT c.ward AS name, COUNT(*) AS value')) {
    const visible = complaints.filter((entry) => !entry.deleted_at && entry.ward
      && (!query.includes('c.user_id = ?') || entry.user_id === Number(params[0])));
    return executeResult([...new Set(visible.map((entry) => entry.ward))].map((name) => ({
      name,
      value: visible.filter((entry) => entry.ward === name).length,
    })));
  }
  if (query.startsWith('SELECT c.status AS name, COUNT(*) AS value')) {
    const visible = complaints.filter((entry) => !entry.deleted_at
      && (!query.includes('c.user_id = ?') || entry.user_id === Number(params[0])));
    return executeResult([...new Set(visible.map((entry) => entry.status))].map((name) => ({
      name,
      value: visible.filter((entry) => entry.status === name).length,
    })));
  }
  if (query.startsWith('SELECT c.report_code, c.type, c.ward, c.status, c.public_response')) {
    const scoped = query.includes('c.user_id = ?');
    const ownerId = scoped ? Number(params[0]) : null;
    const searchParams = params.slice(scoped ? 1 : 0);
    const visible = complaints.filter((entry) => !entry.deleted_at && (!scoped || entry.user_id === ownerId));
    const matches = visible.filter((entry) => searchParams.length === 0 || searchParams.some((pattern) => {
      const term = String(pattern).replace(/%/g, '').toLowerCase();
      return [entry.report_code, entry.type, entry.ward, entry.description].some((value) => String(value || '').toLowerCase().includes(term));
    }));
    return executeResult(matches.slice(0, 5).map((entry) => ({
      report_code: entry.report_code,
      type: entry.type,
      ward: entry.ward,
      status: entry.status,
      public_response: entry.public_response,
    })));
  }
  if (query.startsWith('SELECT c.*, u.name AS citizen_name, u.email AS citizen_email')) {
    const complaint = complaints.find((entry) => entry.id === Number(params[0]) && !entry.deleted_at);
    if (!complaint) return executeResult([]);
    const citizen = users.find((user) => user.id === complaint.user_id);
    return executeResult([{ ...complaint, citizen_name: citizen.name, citizen_email: citizen.email, assigned_name: null, is_overdue: 0 }]);
  }
  if (query.startsWith('SELECT h.*, u.name AS changed_by_name FROM complaint_status_history')) {
    return executeResult(history.filter((entry) => entry.complaint_id === Number(params[0])).map((entry) => ({
      ...entry,
      changed_by_name: users.find((user) => user.id === entry.changed_by)?.name,
    })));
  }
  if (query.startsWith('SELECT id, mime_type, file_size, width, height, photo_kind, created_at FROM complaint_photos')) {
    return executeResult(photos.filter((photo) => photo.complaint_id === Number(params[0])));
  }
  if (query.startsWith('SELECT * FROM complaints WHERE id = ?')) {
    const complaint = complaints.find((entry) => entry.id === Number(params[0]));
    return executeResult(complaint ? [{ ...complaint }] : []);
  }
  if (query.startsWith('INSERT INTO audit_log')) {
    return executeResult([], { insertId: 1 });
  }
  throw new Error(`Unexpected query: ${query}`);
}

test('API integration: login, report visibility, ownership, and public status response', async (t) => {
  users = await Promise.all([...citizens, admin].map(async (user) => ({
    ...user,
    password_hash: await bcrypt.hash(user.password, 4),
    deleted_at: null,
  })));
  complaints = [];
  history = [];
  sessions = new Map();
  photos = [];
  storedPhotoFiles = [];
  nextComplaintId = 1;
  nextHistoryId = 1;
  nextPhotoId = 1;
  db.execute = mockExecute;
  db.getConnection = async () => createMockConnection();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const previousDatabaseReady = app.locals.databaseReady;
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    app.locals.databaseReady = previousDatabaseReady;
    db.execute = originalExecute;
    db.getConnection = originalGetConnection;
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const startupHealth = await fetch(`${baseUrl}/api/health`);
  assert.equal(startupHealth.status, 503);
  assert.deepEqual(await startupHealth.json(), { status: 'starting', database: 'connecting' });
  app.locals.databaseReady = true;

  async function request(path, { cookie, method = 'GET', body, headers = {} } = {}) {
    const isFormData = body instanceof FormData;
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
        ...(body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
        ...(body ? { Origin: CLIENT_ORIGIN } : {}),
      },
      ...(body ? { body: isFormData ? body : JSON.stringify(body) } : {}),
    });
    const contentType = response.headers.get('content-type') || '';
    let responseBody = null;
    if (contentType.includes('application/json')) {
      responseBody = await response.json();
    } else if (contentType.includes('application/x-ndjson')) {
      const frames = (await response.text()).trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
      responseBody = {
        assistant: 'Civic Pulse AI',
        reply: frames.filter((frame) => typeof frame.token === 'string').map((frame) => frame.token).join(''),
        model: frames.find((frame) => frame.model)?.model,
        fallback: frames.some((frame) => frame.fallback),
      };
    }
    return {
      response,
      body: responseBody,
      cookie: response.headers.get('set-cookie')?.split(';')[0] || cookie,
      setCookie: response.headers.get('set-cookie') || '',
    };
  }

  const originalQuery = db.query;
  try {
    db.query = async (sql) => {
      assert.equal(sql, 'SELECT 1');
      return [[{ 1: 1 }], []];
    };
    const healthy = await request('/api/health');
    assert.equal(healthy.response.status, 200);
    assert.deepEqual(healthy.body, { status: 'ok', database: 'mysql' });
  } finally {
    db.query = originalQuery;
  }

  assert.equal(app.get('trust proxy'), 1);
  const unauthenticated = await request('/api/complaints');
  assert.equal(unauthenticated.response.status, 401);

  const citizenSessions = new Map();
  for (const user of citizens) {
    await t.test(`login and current-user API work for ${user.email}`, async () => {
      const login = await request('/api/auth/login', {
        method: 'POST',
        body: { email: user.email, password: user.password },
      });
      assert.equal(login.response.status, 200);
      assert.deepEqual(login.body, userSafe(user));
      assert.match(login.setCookie, /HttpOnly/i);
      assert.match(login.setCookie, /Path=\//i);
      assert.match(login.setCookie, /SameSite=Lax/i);
      assert.doesNotMatch(login.setCookie, /Domain=/i);
      const me = await request('/api/auth/me', { cookie: login.cookie });
      assert.equal(me.response.status, 200);
      assert.deepEqual(me.body, userSafe(user));
      citizenSessions.set(user.id, login.cookie);
    });
  }

  const adminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: admin.email, password: admin.password },
  });
  assert.equal(adminLogin.response.status, 200);
  assert.deepEqual(adminLogin.body, userSafe(admin));
  const superAdminDepartment = await request(`/api/admin/staff/${admin.id}`, {
    cookie: adminLogin.cookie,
    method: 'PATCH',
    body: { department: 'Water & drainage' },
  });
  assert.equal(superAdminDepartment.response.status, 200);
  assert.equal(superAdminDepartment.body.department, 'Water & drainage');
  const protectedSuperAdminRole = await request(`/api/admin/staff/${admin.id}`, {
    cookie: adminLogin.cookie,
    method: 'PATCH',
    body: { role: 'viewer' },
  });
  assert.equal(protectedSuperAdminRole.response.status, 403);
  const resetPassword = await request(`/api/admin/staff/${admin.id}/reset-password`, {
    cookie: adminLogin.cookie,
    method: 'POST',
    body: { password: 'UpdatedAdminPass2026!' },
  });
  assert.equal(resetPassword.response.status, 200);
  assert.equal(await bcrypt.compare('UpdatedAdminPass2026!', users.find((entry) => entry.id === admin.id).password_hash), true);
  const invalidLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: citizens[0].email, password: 'incorrect' },
  });
  assert.equal(invalidLogin.response.status, 401);

  const originalExecuteForErrorTest = db.execute;
  try {
    db.execute = async () => {
      throw new Error('test-only internal detail');
    };
    const internalError = await request('/api/complaints', {
      cookie: citizenSessions.get(citizens[0].id),
    });
    assert.equal(internalError.response.status, 500);
    assert.equal(internalError.body.message, 'Internal Server Error');
    assert.match(internalError.body.requestId, /^[0-9a-f-]{36}$/i);
    assert.equal(internalError.response.headers.get('x-request-id'), internalError.body.requestId);
    assert.equal(internalError.body.stack, undefined);
  } finally {
    db.execute = originalExecuteForErrorTest;
  }

  const missingLocation = await request('/api/complaints', {
    method: 'POST',
    cookie: citizenSessions.get(citizens[0].id),
    body: {
      type: SCC_REPORT_CATEGORIES[0],
      description: 'This report has no pin and no location opt out.',
      ward: 'Ward 12',
      priority: 'normal',
    },
  });
  assert.equal(missingLocation.response.status, 400);
  assert.match(missingLocation.body.message, /map location|without sharing your location/);

  const submit = await request('/api/complaints', {
    method: 'POST',
    cookie: citizenSessions.get(citizens[0].id),
    body: {
      type: SCC_REPORT_CATEGORIES[0],
      description: 'A pothole needs repair beside the public library entrance.',
      ward: 'Ward 12',
      priority: 'normal',
      latitude: 24.8945,
      longitude: 91.8681,
      locationText: 'Beside the public library',
      idempotencyKey: 'integration-report-roundtrip',
    },
  });
  assert.equal(submit.response.status, 201);
  assert.equal(submit.body.user_id, citizens[0].id);
  assert.equal(submit.body.status, 'submitted');
  assert.equal(submit.body.report_code, 'SCC-2026-000001');
  assert.equal(submit.body.history.length, 1);
  assert.equal(submit.body.internal_notes, undefined);

  const photo = await sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 80, g: 130, b: 40 } },
  }).png().toBuffer();
  const formData = new FormData();
  formData.append('type', SCC_REPORT_CATEGORIES[0]);
  formData.append('description', 'This report includes a valid uploaded image.');
  formData.append('ward', 'Ward 12');
  formData.append('priority', 'normal');
  formData.append('locationNotShared', 'true');
  formData.append('photos', new Blob([photo], { type: 'image/png' }), 'integration-photo.png');
  const photoSubmit = await request('/api/complaints', {
    method: 'POST',
    cookie: citizenSessions.get(citizens[0].id),
    body: formData,
    headers: { 'Idempotency-Key': 'integration-photo-roundtrip' },
  });
  assert.equal(photoSubmit.response.status, 201);
  assert.equal(photoSubmit.body.photos.length, 1);
  assert.equal(photoSubmit.body.photos[0].mime_type, 'image/webp');

  const adminReports = await request('/api/admin/reports', { cookie: adminLogin.cookie });
  assert.equal(adminReports.response.status, 200);
  assert.equal(adminReports.body.total, 2);
  const adminSubmittedReport = adminReports.body.items.find((item) => item.id === submit.body.id);
  assert.equal(adminSubmittedReport.report_code, submit.body.report_code);
  assert.equal(adminSubmittedReport.citizen_email, citizens[0].email);

  const ownerListing = await request('/api/complaints', { cookie: citizenSessions.get(citizens[0].id) });
  assert.equal(ownerListing.response.status, 200);
  assert.equal(ownerListing.body.total, 2);
  assert.ok(ownerListing.body.items.some((item) => item.id === submit.body.id));
  const otherCitizenList = await request('/api/complaints', { cookie: citizenSessions.get(citizens[1].id) });
  assert.equal(otherCitizenList.response.status, 200);
  assert.equal(otherCitizenList.body.total, 0);
  const otherCitizenDetail = await request(`/api/complaints/${submit.body.id}`, {
    cookie: citizenSessions.get(citizens[1].id),
  });
  assert.equal(otherCitizenDetail.response.status, 404);

  const statusResponse = await request(`/api/admin/reports/${submit.body.id}`, {
    cookie: adminLogin.cookie,
    method: 'PATCH',
    body: {
      status: 'in_progress',
      public_response: 'The road crew has been assigned to inspect this location.',
      internal_notes: 'Integration-only private staff note.',
    },
  });
  assert.equal(statusResponse.response.status, 200);
  assert.equal(statusResponse.body.status, 'in_progress');
  assert.equal(statusResponse.body.public_response, 'The road crew has been assigned to inspect this location.');

  const citizenRoundtrip = await request(`/api/complaints/${submit.body.id}`, {
    cookie: citizenSessions.get(citizens[0].id),
  });
  assert.equal(citizenRoundtrip.response.status, 200);
  assert.equal(citizenRoundtrip.body.status, 'in_progress');
  assert.equal(citizenRoundtrip.body.public_response, statusResponse.body.public_response);
  assert.equal(citizenRoundtrip.body.internal_notes, undefined);
  assert.ok(citizenRoundtrip.body.history.some((entry) => entry.to_status === 'in_progress'));

  const adminCanReadPublicResponse = await request(`/api/admin/reports/${submit.body.id}`, { cookie: adminLogin.cookie });
  assert.equal(adminCanReadPublicResponse.response.status, 200);
  assert.equal(adminCanReadPublicResponse.body.internal_notes, 'Integration-only private staff note.');
  assert.equal(adminCanReadPublicResponse.body.public_response, statusResponse.body.public_response);

  const citizenAssistant = await request('/api/assistant/chat', {
    cookie: citizenSessions.get(citizens[0].id),
    method: 'POST',
    body: { message: 'How many reports do I have?' },
  });
  assert.equal(citizenAssistant.response.status, 200);
  assert.match(citizenAssistant.response.headers.get('content-type'), /application\/x-ndjson/);
  assert.match(citizenAssistant.body.reply, /currently shows 2 your reports/);
  const staffAssistant = await request('/api/assistant/chat', {
    cookie: adminLogin.cookie,
    method: 'POST',
    body: { message: 'How many reports are in the database?' },
  });
  assert.equal(staffAssistant.response.status, 200);
  assert.match(staffAssistant.body.reply, /currently shows 2 reports/);
  const invalidAssistantMessage = await request('/api/assistant/chat', {
    cookie: citizenSessions.get(citizens[0].id),
    method: 'POST',
    body: { message: '  ' },
  });
  assert.equal(invalidAssistantMessage.response.status, 400);

  const createdByStaff = await request('/api/admin/reports', {
    cookie: adminLogin.cookie,
    method: 'POST',
    body: {
      user_id: citizens[1].id,
      type: 'Roads',
      ward: 'Ward 2',
      description: 'Staff-entered pothole report for the citizen.',
      priority: 'normal',
    },
  });
  assert.equal(createdByStaff.response.status, 201);
  assert.match(createdByStaff.body.report_code, /^SCC-\d{4}-\d{6}$/);
  const archivedByAdmin = await request(`/api/admin/reports/${createdByStaff.body.id}`, {
    cookie: adminLogin.cookie,
    method: 'DELETE',
    body: {},
  });
  assert.equal(archivedByAdmin.response.status, 200);
  assert.equal(complaints.find((entry) => entry.id === createdByStaff.body.id).deleted_at instanceof Date, true);
});

after(async () => {
  await Promise.all((storedPhotoFiles || []).map(removeReportImage));
  db.execute = originalExecute;
  db.getConnection = originalGetConnection;
});
