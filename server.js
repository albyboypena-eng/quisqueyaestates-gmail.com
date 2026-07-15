// DR Property Manager — zero-dependency Node server (no npm install required)
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

// tiny .env loader so an API key can be dropped in without any npm install
(function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
})();

// DATA_DIR can point at a mounted persistent disk (e.g. on Render) so data
// survives redeploys instead of resetting to whatever's checked into git.
const SEED_FILE = path.join(__dirname, 'data', 'db.json');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

// first boot on a fresh disk: seed it from the data committed to the repo
if (!fs.existsSync(DATA_FILE)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SEED_FILE) && path.resolve(SEED_FILE) !== path.resolve(DATA_FILE)) {
    fs.copyFileSync(SEED_FILE, DATA_FILE);
  }
}

// ---------- AI helper (Claude API, no SDK required) ----------
function callClaude(systemPrompt, userPrompt) {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return reject(new Error('AI_NOT_CONFIGURED'));
    const body = JSON.stringify({
      model: process.env.AI_MODEL || 'claude-haiku-4-5-20251001',
      max_tokens: 600,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    });
    const req = https.request(
      {
        hostname: 'api.anthropic.com',
        path: '/v1/messages',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.error) return reject(new Error(parsed.error.message || 'AI request failed'));
            resolve((parsed.content && parsed.content[0] && parsed.content[0].text) || '');
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ---------- data helpers ----------
function readDB() {
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}
function writeDB(db) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}
function nextId(list) {
  return list.length ? Math.max(...list.map((x) => x.id)) + 1 : 1;
}

// ---------- password hashing (scrypt, built into Node — no dependency needed) ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  const candidate = crypto.scryptSync(password, salt, 64).toString('hex');
  const hashBuf = Buffer.from(hash, 'hex');
  const candidateBuf = Buffer.from(candidate, 'hex');
  if (hashBuf.length !== candidateBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, candidateBuf);
}

// in-memory sessions: token -> user id
const sessions = {};

function getAuthUser(req) {
  const header = req.headers['authorization'] || '';
  const token = header.replace('Bearer ', '');
  const userId = sessions[token];
  if (!userId) return null;
  const db = readDB();
  return db.users.find((u) => u.id === userId) || null;
}

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = '';
    req.on('data', (c) => (chunks += c));
    req.on('end', () => {
      if (!chunks) return resolve({});
      try {
        resolve(JSON.parse(chunks));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

// resources with role-based write permissions
const RESOURCES = {
  properties: { rolesWrite: ['admin', 'manager'] },
  guests: { rolesWrite: ['admin', 'manager'] },
  bookings: { rolesWrite: ['admin', 'manager'] },
  transactions: { rolesWrite: ['admin', 'manager'] },
  cleaningTasks: { rolesWrite: ['admin', 'manager', 'cleaner'] },
  payouts: { rolesWrite: ['admin', 'manager'] },
  messages: { rolesWrite: ['admin', 'manager'] },
};

// owners only ever see data for properties they own; everyone else sees everything
function getOwnerPropertyIds(db, user) {
  if (user.role !== 'owner') return null;
  return db.properties.filter((p) => p.ownerId === user.id).map((p) => p.id);
}

function propertyNameOf(db, id) {
  const p = db.properties.find((x) => x.id === id);
  return p ? p.name : 'Unknown property';
}
function fmtMoney(n) {
  return `$${Number(n).toFixed(2)}`;
}

function computePropertySummary(db, property) {
  const income = db.transactions
    .filter((t) => t.propertyId === property.id && t.type === 'income')
    .reduce((sum, t) => sum + Number(t.amount), 0);
  const expenses = db.transactions
    .filter((t) => t.propertyId === property.id && t.type === 'expense')
    .reduce((sum, t) => sum + Number(t.amount), 0);
  const net = income - expenses;
  const commissionPercent = Number(property.commissionPercent) || 0;
  const managementFee = Math.round(income * (commissionPercent / 100) * 100) / 100;
  const ownerPayout = net - managementFee;
  const paidOut = db.payouts
    .filter((po) => po.propertyId === property.id && po.status === 'paid')
    .reduce((sum, po) => sum + Number(po.amount), 0);
  const balanceDue = Math.round((ownerPayout - paidOut) * 100) / 100;
  return { income, expenses, net, commissionPercent, managementFee, ownerPayout, paidOut, balanceDue };
}

// auto-create a checkout cleaning task whenever a non-cancelled booking is saved
function maybeAutoScheduleCleaning(db, booking) {
  if (!booking.checkOut || booking.status === 'cancelled') return;
  const exists = db.cleaningTasks.some(
    (t) => t.propertyId === booking.propertyId && t.bookingId === booking.id
  );
  if (exists) return;
  const cleaners = db.users.filter((u) => u.role === 'cleaner');
  db.cleaningTasks.push({
    id: nextId(db.cleaningTasks),
    propertyId: booking.propertyId,
    bookingId: booking.id,
    date: booking.checkOut,
    assignedTo: cleaners.length === 1 ? cleaners[0].name : '',
    status: 'pending',
    notes: 'Auto-scheduled checkout clean',
  });
}

async function handleApi(req, res, pathname, method) {
  // ---------- auth ----------
  if (pathname === '/api/login' && method === 'POST') {
    const { username, password } = await readBody(req);
    const db = readDB();
    const user = db.users.find((u) => u.username === username);
    if (!user || !verifyPassword(password, user.password)) {
      return sendJSON(res, 401, { error: 'Invalid username or password' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    sessions[token] = user.id;
    const { password: _pw, ...safeUser } = user;
    return sendJSON(res, 200, { token, user: safeUser });
  }

  // public property showcase for the landing page — no auth, no financial data
  if (pathname === '/api/properties/showcase' && method === 'GET') {
    const db = readDB();
    const showcase = db.properties.map((p) => ({
      name: p.name,
      address: p.address,
      bedrooms: p.bedrooms,
      bathrooms: p.bathrooms,
      notes: p.notes,
    }));
    return sendJSON(res, 200, showcase);
  }

  // public lead capture from the landing page — no auth required
  if (pathname === '/api/leads/submit' && method === 'POST') {
    const body = await readBody(req);
    if (!body.name || !body.email) {
      return sendJSON(res, 400, { error: 'Name and email are required' });
    }
    const db = readDB();
    db.leads.push({
      id: nextId(db.leads),
      name: body.name,
      email: body.email,
      phone: body.phone || '',
      propertyName: body.propertyName || '',
      propertyAddress: body.propertyAddress || '',
      bedrooms: body.bedrooms || '',
      notes: body.notes || '',
      status: 'new',
      source: 'landing_page',
      outreachDraft: '',
      createdAt: new Date().toISOString(),
    });
    writeDB(db);
    return sendJSON(res, 201, { ok: true });
  }

  // everything below requires auth
  const user = getAuthUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Not authenticated' });

  if (pathname === '/api/logout' && method === 'POST') {
    const token = (req.headers['authorization'] || '').replace('Bearer ', '');
    delete sessions[token];
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/me' && method === 'GET') {
    const { password: _pw, ...safeUser } = user;
    return sendJSON(res, 200, safeUser);
  }

  if (pathname === '/api/dashboard' && method === 'GET') {
    const db = readDB();
    const ownerPropertyIds = getOwnerPropertyIds(db, user);
    const visibleProperties = ownerPropertyIds
      ? db.properties.filter((p) => ownerPropertyIds.includes(p.id))
      : db.properties;
    const today = new Date().toISOString().slice(0, 10);
    const upcomingCheckIns = db.bookings
      .filter((b) => b.checkIn >= today && b.status !== 'cancelled')
      .filter((b) => !ownerPropertyIds || ownerPropertyIds.includes(b.propertyId))
      .sort((a, b) => a.checkIn.localeCompare(b.checkIn))
      .slice(0, 5);
    const visibleCleaningTasks = db.cleaningTasks.filter(
      (t) => !ownerPropertyIds || ownerPropertyIds.includes(t.propertyId)
    );
    const pendingCleaning = visibleCleaningTasks.filter((t) => t.status !== 'done').length;
    const propertySummary = visibleProperties.map((p) => ({
      id: p.id,
      name: p.name,
      ...computePropertySummary(db, p),
    }));

    // ---- alerts: overdue cleaning + outstanding owner balances ----
    const alerts = [];
    for (const t of visibleCleaningTasks) {
      if (t.status !== 'done' && t.date < today) {
        alerts.push({
          type: 'cleaning_overdue',
          propertyId: t.propertyId,
          message: `Cleaning overdue at ${propertyNameOf(db, t.propertyId)} (was due ${t.date})`,
        });
      }
    }
    for (const p of propertySummary) {
      if (p.balanceDue > 0) {
        alerts.push({
          type: 'balance_due',
          propertyId: p.id,
          message: `${fmtMoney(p.balanceDue)} owed to owner for ${p.name}`,
        });
      }
    }

    return sendJSON(res, 200, {
      totalProperties: visibleProperties.length,
      upcomingCheckIns,
      pendingCleaning,
      propertySummary,
      alerts,
    });
  }

  // ---------- users (for assigning property owners) ----------
  if (pathname === '/api/users' && method === 'GET') {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const db = readDB();
    return sendJSON(res, 200, db.users.map(({ password, ...u }) => u));
  }

  if (pathname === '/api/users' && method === 'POST') {
    if (user.role !== 'admin') return sendJSON(res, 403, { error: 'Not permitted for your role' });
    const body = await readBody(req);
    const db = readDB();
    if (!body.username || !body.password || !body.name) {
      return sendJSON(res, 400, { error: 'Name, username, and password are required' });
    }
    if (db.users.some((u) => u.username === body.username)) {
      return sendJSON(res, 400, { error: 'Username already taken' });
    }
    const newUser = {
      id: nextId(db.users),
      name: body.name,
      username: body.username,
      password: hashPassword(body.password),
      role: body.role || 'owner',
    };
    db.users.push(newUser);
    writeDB(db);
    const { password, ...safeUser } = newUser;
    return sendJSON(res, 201, safeUser);
  }

  // ---------- AI-assisted endpoints ----------
  if (pathname === '/api/ai/draft-reply' && method === 'POST') {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const { messageId } = await readBody(req);
    const db = readDB();
    const msg = db.messages.find((m) => m.id === Number(messageId));
    if (!msg) return sendJSON(res, 404, { error: 'Message not found' });
    const property = db.properties.find((p) => p.id === msg.propertyId);
    const guest = db.guests.find((g) => g.id === msg.guestId);
    const booking = db.bookings.find((b) => b.guestId === msg.guestId && b.propertyId === msg.propertyId);
    try {
      const draftReply = await callClaude(
        'You are a friendly, professional short-term rental host assistant for Quisqueya Estates in the Dominican Republic. Write a warm, concise guest message reply (3-5 sentences). Do not invent details that were not given to you.',
        `Property: ${property ? property.name : 'Unknown'}\nGuest: ${guest ? guest.name : 'Unknown'}\nBooking dates: ${booking ? `${booking.checkIn} to ${booking.checkOut}` : 'N/A'}\nChannel: ${msg.channel}\nGuest's message:\n"""${msg.guestMessage}"""\n\nDraft a reply to send back to the guest.`
      );
      msg.draftReply = draftReply.trim();
      writeDB(db);
      return sendJSON(res, 200, msg);
    } catch (err) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return sendJSON(res, 503, { error: 'AI not configured. Add ANTHROPIC_API_KEY to the .env file to enable this.' });
      }
      return sendJSON(res, 502, { error: 'AI request failed: ' + err.message });
    }
  }

  if (pathname === '/api/ai/ask-owner' && method === 'POST') {
    if (user.role !== 'owner') return sendJSON(res, 403, { error: 'Not permitted for your role' });
    const { question } = await readBody(req);
    const db = readDB();
    const ownerPropertyIds = getOwnerPropertyIds(db, user);
    const context = {
      properties: db.properties.filter((p) => ownerPropertyIds.includes(p.id)),
      bookings: db.bookings.filter((b) => ownerPropertyIds.includes(b.propertyId)),
      transactions: db.transactions.filter((t) => ownerPropertyIds.includes(t.propertyId)),
      payouts: db.payouts.filter((po) => ownerPropertyIds.includes(po.propertyId)),
    };
    try {
      const answer = await callClaude(
        'You are a helpful assistant for a property owner using a vacation rental management dashboard. Answer questions using ONLY the JSON data provided below. Be concise and specific with numbers. If the data does not answer the question, say so plainly.',
        `Owner: ${user.name}\nData:\n${JSON.stringify(context)}\n\nQuestion: ${question}`
      );
      return sendJSON(res, 200, { answer: answer.trim() });
    } catch (err) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return sendJSON(res, 503, { error: 'AI not configured yet — ask your property manager to add an API key.' });
      }
      return sendJSON(res, 502, { error: 'AI request failed: ' + err.message });
    }
  }

  if (pathname === '/api/ai/categorize' && method === 'POST') {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const { description, type } = await readBody(req);
    try {
      const category = await callClaude(
        'You categorize short-term rental income/expense transactions. Reply with ONLY a short category label (1-3 words) and nothing else. Common categories: Booking, Cleaning, Maintenance, Utilities, Supplies, Commission, Taxes, Insurance, Repairs.',
        `Transaction type: ${type}\nDescription: ${description}\n\nCategory:`
      );
      return sendJSON(res, 200, { category: category.trim() });
    } catch (err) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return sendJSON(res, 503, { error: 'AI not configured. Add ANTHROPIC_API_KEY to the .env file to enable this.' });
      }
      return sendJSON(res, 502, { error: 'AI request failed: ' + err.message });
    }
  }

  if (pathname === '/api/ai/owner-statement' && method === 'POST') {
    const { propertyId } = await readBody(req);
    const db = readDB();
    const ownerPropertyIds = getOwnerPropertyIds(db, user);
    const pid = Number(propertyId);
    if (ownerPropertyIds && !ownerPropertyIds.includes(pid)) {
      return sendJSON(res, 403, { error: 'Not permitted for this property' });
    }
    if (!ownerPropertyIds && !['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const property = db.properties.find((p) => p.id === pid);
    if (!property) return sendJSON(res, 404, { error: 'Property not found' });
    const summary = computePropertySummary(db, property);
    const owner = db.users.find((u) => u.id === property.ownerId);
    try {
      const statement = await callClaude(
        'You write short, warm, professional monthly owner statements for a property management company. One short paragraph, then a clear numbers summary. No fluff, no invented details.',
        `Property: ${property.name}\nOwner: ${owner ? owner.name : 'Unknown'}\nIncome: ${fmtMoney(summary.income)}\nExpenses: ${fmtMoney(summary.expenses)}\nManagement Fee (${summary.commissionPercent}%): ${fmtMoney(summary.managementFee)}\nOwner Payout: ${fmtMoney(summary.ownerPayout)}\nAlready Paid Out: ${fmtMoney(summary.paidOut)}\nBalance Due: ${fmtMoney(summary.balanceDue)}\n\nWrite the statement.`
      );
      return sendJSON(res, 200, { statement: statement.trim() });
    } catch (err) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return sendJSON(res, 503, { error: 'AI not configured. Add ANTHROPIC_API_KEY to the .env file to enable this.' });
      }
      return sendJSON(res, 502, { error: 'AI request failed: ' + err.message });
    }
  }

  // ---------- prospects / leads (admin & manager only) ----------
  if (pathname === '/api/leads' && method === 'GET') {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const db = readDB();
    return sendJSON(res, 200, db.leads);
  }

  if (pathname === '/api/leads' && method === 'POST') {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const body = await readBody(req);
    const db = readDB();
    const lead = {
      id: nextId(db.leads),
      status: 'new',
      source: 'manual',
      outreachDraft: '',
      createdAt: new Date().toISOString(),
      ...body,
    };
    db.leads.push(lead);
    writeDB(db);
    return sendJSON(res, 201, lead);
  }

  const leadMatch = pathname.match(/^\/api\/leads\/(\d+)$/);
  if (leadMatch && (method === 'PUT' || method === 'DELETE')) {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const db = readDB();
    const id = Number(leadMatch[1]);
    const idx = db.leads.findIndex((l) => l.id === id);
    if (idx === -1) return sendJSON(res, 404, { error: 'Not found' });
    if (method === 'PUT') {
      const body = await readBody(req);
      db.leads[idx] = { ...db.leads[idx], ...body, id };
      writeDB(db);
      return sendJSON(res, 200, db.leads[idx]);
    }
    db.leads = db.leads.filter((l) => l.id !== id);
    writeDB(db);
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/ai/draft-outreach' && method === 'POST') {
    if (!['admin', 'manager'].includes(user.role)) {
      return sendJSON(res, 403, { error: 'Not permitted for your role' });
    }
    const { leadId } = await readBody(req);
    const db = readDB();
    const lead = db.leads.find((l) => l.id === Number(leadId));
    if (!lead) return sendJSON(res, 404, { error: 'Lead not found' });
    try {
      const draft = await callClaude(
        'You write short, warm, professional outreach and follow-up messages from a boutique Dominican Republic property management company (Quisqueya Estates) to prospective property owner clients. 4-6 sentences, no fluff, end with a clear low-pressure call to action.',
        `Prospect name: ${lead.name}\nProperty: ${lead.propertyName || 'Not specified'}\nProperty address: ${lead.propertyAddress || 'Not specified'}\nStatus: ${lead.status}\nNotes: ${lead.notes || 'None'}\n\nWrite an outreach/follow-up message to this prospect.`
      );
      lead.outreachDraft = draft.trim();
      writeDB(db);
      return sendJSON(res, 200, lead);
    } catch (err) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return sendJSON(res, 503, { error: 'AI not configured. Add ANTHROPIC_API_KEY to the .env file to enable this.' });
      }
      return sendJSON(res, 502, { error: 'AI request failed: ' + err.message });
    }
  }

  // ---------- generic CRUD ----------
  const match = pathname.match(/^\/api\/([a-zA-Z]+)(?:\/(\d+))?$/);
  if (match) {
    const [, resource, idStr] = match;
    const config = RESOURCES[resource];
    if (config) {
      const db = readDB();
      if (!db[resource]) return sendJSON(res, 404, { error: 'Unknown resource' });

      if (method === 'GET' && !idStr) {
        const ownerPropertyIds = getOwnerPropertyIds(db, user);
        let items = db[resource];
        if (ownerPropertyIds) {
          if (resource === 'properties') {
            items = items.filter((p) => ownerPropertyIds.includes(p.id));
          } else if (['bookings', 'transactions', 'cleaningTasks', 'payouts', 'messages'].includes(resource)) {
            items = items.filter((x) => ownerPropertyIds.includes(x.propertyId));
          } else if (resource === 'guests') {
            const guestIds = new Set(
              db.bookings.filter((b) => ownerPropertyIds.includes(b.propertyId)).map((b) => b.guestId)
            );
            items = items.filter((g) => guestIds.has(g.id));
          }
        }
        if (resource === 'properties') {
          items = items.map((p) => {
            const owner = db.users.find((u) => u.id === p.ownerId);
            return { ...p, ownerName: owner ? owner.name : null };
          });
        }
        return sendJSON(res, 200, items);
      }

      const canWrite = config.rolesWrite.includes(user.role);

      if (method === 'POST' && !idStr) {
        if (!canWrite) return sendJSON(res, 403, { error: 'Not permitted for your role' });
        const body = await readBody(req);
        const item = { id: nextId(db[resource]), ...body };
        db[resource].push(item);
        if (resource === 'bookings') maybeAutoScheduleCleaning(db, item);
        writeDB(db);
        return sendJSON(res, 201, item);
      }

      if (method === 'PUT' && idStr) {
        if (!canWrite) return sendJSON(res, 403, { error: 'Not permitted for your role' });
        const body = await readBody(req);
        const id = Number(idStr);
        const idx = db[resource].findIndex((x) => x.id === id);
        if (idx === -1) return sendJSON(res, 404, { error: 'Not found' });
        db[resource][idx] = { ...db[resource][idx], ...body, id };
        if (resource === 'bookings') maybeAutoScheduleCleaning(db, db[resource][idx]);
        writeDB(db);
        return sendJSON(res, 200, db[resource][idx]);
      }

      if (method === 'DELETE' && idStr) {
        if (!canWrite) return sendJSON(res, 403, { error: 'Not permitted for your role' });
        const id = Number(idStr);
        db[resource] = db[resource].filter((x) => x.id !== id);
        writeDB(db);
        return sendJSON(res, 200, { ok: true });
      }
    }
  }

  return sendJSON(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const { pathname } = url.parse(req.url);
  try {
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, req.method);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (err) {
    console.error(err);
    sendJSON(res, 500, { error: 'Server error' });
  }
});

// one-time migration: hash any plaintext passwords left over from before hashing was added
(function migratePasswords() {
  const db = readDB();
  let changed = false;
  for (const u of db.users) {
    if (!u.password.startsWith('scrypt:')) {
      u.password = hashPassword(u.password);
      changed = true;
    }
  }
  if (changed) {
    writeDB(db);
    console.log('Migrated plaintext passwords to hashed passwords.');
  }
})();

server.listen(PORT, () => {
  console.log(`DR Property Manager running at http://localhost:${PORT}`);
});
