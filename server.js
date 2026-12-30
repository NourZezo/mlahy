// سيرفر لعبة بفلوس وهمية فقط: مفيش إيداع ولا سحب.
// التشغيل: ADMIN_KEY="كلمة-سر-طويلة" node server.js   (Node 18 أو أحدث)
const http = require('http'), fs = require('fs'), crypto = require('crypto');
const DB = process.env.DB_FILE || 'data.json';
const users = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB, 'utf8')) : {};
const sessions = new Map(), rounds = new Map(), hits = new Map();

const save = () => { fs.writeFileSync(DB + '.tmp', JSON.stringify(users)); fs.renameSync(DB + '.tmp', DB); };
const fail = (msg, code = 400) => { throw Object.assign(new Error(msg), { code }); };
const hash = (pass, salt) => crypto.scryptSync(pass, salt, 32).toString('hex');
const rand = n => crypto.randomInt(n);
const BAD = [1, 1, 1, 1, 2, 2, 3, 4];
const appleMult = n => Math.floor(85 * BAD.slice(0, n).reduce((m, k) => m * 5 / (5 - k), 1)) / 100;
const planeNow = r => Math.floor(Math.exp((Date.now() - r.start) / 1000 * 0.14) * 100) / 100;

function take(u, bet) {
  if (!Number.isInteger(bet) || bet < 10) fail('أقل رهان 10');
  if (bet > u.balance) fail('الرصيد مش كفاية');
  u.balance -= bet;
}
const pay = (u, amount) => { u.balance += Math.floor(amount); };

function auth(body, isNew) {
  const name = String(body.name || '').trim(), pass = String(body.pass || '');
  if (!/^[\p{L}\p{N}_]{3,20}$/u.test(name) || pass.length < 8 || pass.length > 100)
    fail('الاسم من 3 لـ20 حرف، وكلمة السر 8 على الأقل');
  const key = 'u:' + name.toLowerCase();
  if (isNew) {
    if (users[key]) fail('الاسم مستخدم');
    const salt = crypto.randomBytes(16).toString('hex');
    users[key] = { name, salt, pass: hash(pass, salt), balance: 1000 };
    save();
  } else if (!users[key] || !crypto.timingSafeEqual(
      Buffer.from(users[key].pass, 'hex'), Buffer.from(hash(pass, users[key].salt), 'hex')))
    fail('بيانات غلط', 401);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, key);
  return { token, balance: users[key].balance };
}

const routes = {
  '/dice': (u, b) => {
    const odds = { low: 2.04, seven: 5.1, high: 2.04 };
    if (!Object.hasOwn(odds, b.pick)) fail('اختيار غلط');
    take(u, b.bet);
    const d = [1 + rand(6), 1 + rand(6)], s = d[0] + d[1];
    const result = s < 7 ? 'low' : s === 7 ? 'seven' : 'high';
    if (result === b.pick) pay(u, b.bet * odds[b.pick]);
    return { dice: d, won: result === b.pick };
  },
  // نقطة الانفجار بتفضل في السيرفر لحد ما الجولة تخلص
  '/plane/start': (u, b, key) => {
    const old = rounds.get('p' + key);
    if (old && planeNow(old) < old.end) fail('فيه جولة شغالة');
    take(u, b.bet);
    const end = Math.max(1, Math.floor(95 / (1 - rand(1e9) / 1e9)) / 100);
    rounds.set('p' + key, { bet: b.bet, end, start: Date.now() });
    return {};
  },
  '/plane/status': (u, b, key) => {
    const r = rounds.get('p' + key) || fail('مفيش جولة');
    const m = planeNow(r);
    if (m < r.end) return { multiplier: m, crashed: false };
    rounds.delete('p' + key);
    return { multiplier: r.end, crashed: true };
  },
  '/plane/cashout': (u, b, key) => {
    const r = rounds.get('p' + key) || fail('مفيش جولة');
    const m = planeNow(r);
    rounds.delete('p' + key);
    if (m >= r.end) return { won: false, crashedAt: r.end };
    pay(u, r.bet * m);
    return { won: true, multiplier: m, crashedAt: r.end };
  },
  '/apple/start': (u, b, key) => {
    const old = rounds.get('a' + key);
    if (old) return { row: old.row, multiplier: appleMult(old.row) };
    take(u, b.bet);
    const bad = BAD.map(k => { const c = [0, 1, 2, 3, 4]; return Array.from({ length: k }, () => c.splice(rand(c.length), 1)[0]); });
    rounds.set('a' + key, { bet: b.bet, row: 0, bad });
    return { row: 0 };
  },
  '/apple/pick': (u, b, key) => {
    const r = rounds.get('a' + key) || fail('مفيش جولة');
    if (![0, 1, 2, 3, 4].includes(b.cell)) fail('خانة غلط');
    const lost = r.bad[r.row].includes(b.cell);
    if (!lost) r.row++;
    if (lost || r.row === 8) {
      rounds.delete('a' + key);
      if (!lost) pay(u, r.bet * appleMult(8));
      return { lost, over: true, board: r.bad };
    }
    return { lost, over: false, row: r.row, multiplier: appleMult(r.row) };
  },
  '/apple/cashout': (u, b, key) => {
    const r = rounds.get('a' + key);
    if (!r || !r.row) fail('مفيش حاجة تتسحب');
    rounds.delete('a' + key);
    pay(u, r.bet * appleMult(r.row));
    return { board: r.bad };
  },
  '/leaderboard': () => ({ top: Object.values(users).sort((a, b) => b.balance - a.balance).slice(0, 50).map(x => ({ name: x.name, balance: x.balance })) }),
  '/me': () => ({})
};

http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(__dirname + '/index.html'));
  }
  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > 2000) req.destroy(); });
  req.on('end', () => {
    try {
      if (req.method !== 'POST') fail('POST فقط', 405);
      const body = JSON.parse(raw || '{}') || {};
      const login = req.url === '/login' || req.url === '/register';
      // حد للطلبات: لكل حساب، وحد عام لمحاولات الدخول
      const limit = (id, max) => {
        const now = Date.now(), h = hits.get(id);
        if (!h || now - h.t > 60000) hits.set(id, { t: now, n: 1 });
        else if (++h.n > max) fail('طلبات كتير، استنى دقيقة', 429);
      };
      if (login) { limit('auth', 100); limit('n:' + String(body.name).toLowerCase(), 8); }
      else limit('t:' + req.headers['x-token'], 600);
      if (login) return send(200, auth(body, req.url === '/register'));
      // المالك بس: حذف لاعب غشاش
      if (req.url === '/admin/delete') {
        if (!process.env.ADMIN_KEY || req.headers['x-admin-key'] !== process.env.ADMIN_KEY) fail('ممنوع', 403);
        delete users['u:' + String(body.name).toLowerCase()]; save();
        return send(200, {});
      }
      const key = sessions.get(req.headers['x-token']);
      const u = users[key] || fail('سجل دخول', 401);
      if (!Object.hasOwn(routes, req.url)) fail('مش موجود', 404);
      const out = routes[req.url](u, body, key);
      save();
      send(200, { ...out, balance: u.balance });
    } catch (e) {
      send(Number.isInteger(e.code) ? e.code : 500, { error: Number.isInteger(e.code) ? e.message : 'خطأ' });
    }
  });
}).listen(process.env.PORT || 3000);
