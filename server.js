require('dotenv').config();
const express = require('express');
const path = require('path');
const bodyParser = require('body-parser');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');
const nodemailer = require('nodemailer');

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure data directory exists
const fs = require('fs');
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir);
}

// Database setup
const databaseUrl = process.env.DATABASE_URL;
let pool = null;
async function initDb() {
  if (!databaseUrl || typeof databaseUrl !== 'string' || (!databaseUrl.startsWith('postgres://') && !databaseUrl.startsWith('postgresql://'))) {
    throw new Error('DATABASE_URL ausente ou inválida. Defina DATABASE_URL no .env com a string de conexão do Neon.');
  }
  pool = new Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false } });
  await pool.query(`CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    name TEXT,
    answers TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'em_analise',
    created_at TEXT NOT NULL,
    decision_reason TEXT,
    decision_at TEXT
  )`);
}

// Load questions
const questionsPath = path.join(dataDir, 'questions.json');
function loadQuestions() {
  if (!fs.existsSync(questionsPath)) {
    const defaultQuestions = [
      { id: 'q1', text: 'Qual é seu nome dentro do servidor?' },
      { id: 'q2', text: 'Qual é seu Discord (com #)?' },
      { id: 'q3', text: 'Idade e disponibilidade diária (horas)?' },
      { id: 'q4', text: 'Experiência anterior como Staff em RP? Descreva.' },
      { id: 'q5', text: 'Por que deseja fazer parte da Staff?' },
      { id: 'q6', text: 'Como lida com conflitos entre jogadores?' },
      { id: 'q7', text: 'Conhecimento das regras do servidor? Cite exemplos.' },
      { id: 'q8', text: 'Cenário: abuso de mecânica. Como você agiria?' },
      { id: 'q9', text: 'Cenário: denúncia sem provas. Como proceder?' },
      { id: 'q10', text: 'Disponibilidade em finais de semana?' },
      { id: 'q11', text: 'Ferramentas que domina (ex.: logs, mod menus)?' },
      { id: 'q12', text: 'Conte-nos algo que o destaque positivamente.' },
      { id: 'q13', text: 'E-mail para contato e status da candidatura.' }
    ];
    fs.writeFileSync(questionsPath, JSON.stringify(defaultQuestions, null, 2));
  }
  const raw = fs.readFileSync(questionsPath, 'utf-8');
  return JSON.parse(raw);
}
let questions = loadQuestions();

// Templating and static
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(cookieParser());
app.use(session({
  name: 'editalstaff.sid',
  secret: process.env.SESSION_SECRET || 'editalstaff-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    sameSite: 'lax',
    secure: false,
    httpOnly: true,
    maxAge: 1000 * 60 * 60 * 6
  }
}));

// Mailer
let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: false,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

// Helpers
function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.redirect('/admin/login');
}

function getStatusLabel(status) {
  switch (status) {
    case 'aprovada':
      return 'Aprovada';
    case 'recusada':
      return 'Recusada';
    case 'pre_aprovado':
      return 'Pré-aprovado';
    default:
      return 'Em análise';
  }
}

function getAdminPassword() {
  const raw = typeof process.env.ADMIN_PASSWORD === 'string' ? process.env.ADMIN_PASSWORD : '';
  const trimmed = raw.trim();
  const unquoted = trimmed.replace(/^"|"$/g, '').replace(/^'|'$/g, '');
  return unquoted.length > 0 ? unquoted : 'NextTiete#2011';
}

// Routes
app.get('/', async (req, res) => {
  const hasApplication = !!req.cookies.application_id;
  if (hasApplication) {
    const { rows } = await pool.query('SELECT status, decision_reason, decision_at, created_at FROM applications WHERE id = $1', [req.cookies.application_id]);
    const row = rows[0];
    if (row) {
      const status = row.status;
      const percent = status === 'aprovada' ? 100 : status === 'recusada' ? 100 : status === 'pre_aprovado' ? 75 : status === 'em_analise' ? 50 : 25;
      let cooldownMinutesLeft = 0;
      if (status === 'recusada') {
        const baseTime = new Date((row.decision_at || row.created_at) || new Date()).getTime();
        const allowAt = baseTime + (30 * 60 * 1000);
        const diffMs = allowAt - Date.now();
        cooldownMinutesLeft = diffMs > 0 ? Math.ceil(diffMs / 60000) : 0;
      }
      return res.render('home', { hasApplication, statusInfo: getStatusLabel(status), status, percent, decision_reason: row.decision_reason, cooldownMinutesLeft });
    }
    return res.render('home', { hasApplication: false, statusInfo: null, status: null, percent: 0, decision_reason: null, cooldownMinutesLeft: 0 });
  } else {
    res.render('home', { hasApplication, statusInfo: null, status: null, percent: 0, decision_reason: null, cooldownMinutesLeft: 0 });
  }
});

app.get('/form', async (req, res) => {
  if (req.cookies.application_id) {
    const { rows } = await pool.query('SELECT status, decision_at, created_at FROM applications WHERE id = $1', [req.cookies.application_id]);
    const row = rows[0];
    if (row && row.status === 'recusada') {
      const baseTime = (row.decision_at || row.created_at) ? new Date(row.decision_at || row.created_at).getTime() : 0;
      const allowAt = baseTime + (30 * 60 * 1000);
      if (!baseTime || Date.now() >= allowAt) {
        return res.render('form', { questions });
      }
      return res.redirect('/status?wait=1');
    }
    if (!row) {
      return res.render('form', { questions });
    }
    return res.redirect('/status');
  }
  res.render('form', { questions });
});

app.post('/submit', async (req, res) => {
  const id = uuidv4();
  const created_at = new Date().toISOString();
  const name = req.body['q1'] || '';
  const email = req.body['q13'] || '';
  const answers = {};
  questions.forEach(q => {
    answers[q.id] = req.body[q.id] || '';
  });
  const { rows: countRows } = await pool.query('SELECT COUNT(*)::int AS c FROM applications WHERE email = $1', [email]);
  const count = (countRows && countRows[0] && countRows[0].c) ? countRows[0].c : 0;
  if (count >= 3) {
    return res.status(200).render('form', { questions, error: 'Você excedeu o limite de 3 inscrições permitidas. Não é possível prosseguir com novas inscrições.' });
  }
  const result = await pool.query('INSERT INTO applications (id, email, name, answers, status, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [id, email, name, JSON.stringify(answers), 'em_analise', created_at]).catch(e => e);
  if (result instanceof Error) {
    return res.status(500).send('Erro ao salvar inscrição.');
  }
  res.cookie('application_id', id, { httpOnly: true, maxAge: 1000 * 60 * 60 * 24 * 60 });
  res.cookie('application_email', email, { httpOnly: true, maxAge: 1000 * 60 * 60 * 24 * 60 });
  if (transporter && process.env.NOTIFY_EMAIL) {
    const mailOptions = {
      from: process.env.SMTP_USER,
      to: process.env.NOTIFY_EMAIL,
      subject: `Nova candidatura de Staff: ${name}`,
      text: `ID: ${id}\nNome: ${name}\nEmail: ${email}\nEnviada em: ${created_at}\n\nRespostas:\n${Object.entries(answers).map(([k,v]) => `${k}: ${v}`).join('\n')}`,
    };
    transporter.sendMail(mailOptions).catch(() => {});
  }
  res.redirect('/status');
});

app.get('/status', async (req, res) => {
  const appId = req.cookies.application_id || null;
  const email = req.cookies.application_email || null;
  if (!appId && !email) {
    return res.render('status', { statusLabel: null, status: null, percent: 0, decision_reason: null, notFound: false, email: null, cooldownMinutesLeft: 0 });
  }
  if (appId) {
    const { rows } = await pool.query('SELECT status, decision_reason, decision_at, created_at FROM applications WHERE id = $1', [appId]);
    const row = rows[0];
    if (row) {
      const status = row.status;
      const percent = status === 'aprovada' ? 100 : status === 'recusada' ? 100 : status === 'pre_aprovado' ? 75 : status === 'em_analise' ? 50 : 25;
      let cooldownMinutesLeft = 0;
      if (status === 'recusada') {
        const baseTime = new Date(row.decision_at || row.created_at).getTime();
        const allowAt = baseTime + (30 * 60 * 1000);
        const diffMs = allowAt - Date.now();
        cooldownMinutesLeft = diffMs > 0 ? Math.ceil(diffMs / 60000) : 0;
      }
      return res.render('status', { statusLabel: getStatusLabel(status), status, percent, decision_reason: row.decision_reason, notFound: false, email, cooldownMinutesLeft });
    }
    return res.render('status', { statusLabel: null, status: null, percent: 0, decision_reason: null, notFound: true, email, cooldownMinutesLeft: 0 });
  } else {
    const { rows } = await pool.query('SELECT status, decision_reason, decision_at, created_at FROM applications WHERE email = $1 ORDER BY created_at DESC LIMIT 1', [email]);
    const row = rows[0];
    if (row) {
      const status = row.status;
      const percent = status === 'aprovada' ? 100 : status === 'recusada' ? 100 : status === 'pre_aprovado' ? 75 : status === 'em_analise' ? 50 : 25;
      let cooldownMinutesLeft = 0;
      if (status === 'recusada') {
        const baseTime = new Date(row.decision_at || row.created_at).getTime();
        const allowAt = baseTime + (30 * 60 * 1000);
        const diffMs = allowAt - Date.now();
        cooldownMinutesLeft = diffMs > 0 ? Math.ceil(diffMs / 60000) : 0;
      }
      return res.render('status', { statusLabel: getStatusLabel(status), status, percent, decision_reason: row.decision_reason, notFound: false, email, cooldownMinutesLeft });
    }
    return res.render('status', { statusLabel: null, status: null, percent: 0, decision_reason: null, notFound: true, email, cooldownMinutesLeft: 0 });
  }
});

// Admin
app.get('/admin/login', (req, res) => {
  res.render('admin_login', { error: null });
});

app.post('/admin/login', (req, res) => {
  const input = String(req.body && req.body.password ? req.body.password : '').trim();
  const adminPass = getAdminPassword();
  console.log(`[admin-login] try len=${input.length} eq=${input === adminPass}`);
  if (input && (input === adminPass)) {
    return req.session.regenerate(() => {
      req.session.isAdmin = true;
      res.redirect('/admin');
    });
  }
  return res.render('admin_login', { error: 'Senha incorreta.' });
});

app.get('/admin/login/info', (req, res) => {
  const adminPass = getAdminPassword();
  res.json({ configured: !!adminPass, length: adminPass ? adminPass.length : 0 });
});

app.get('/admin/login/check', (req, res) => {
  const adminPass = getAdminPassword();
  res.type('text/plain').send(String(adminPass === 'admin0981125'));
});

app.get('/admin/logout', requireAdmin, (req, res) => {
  req.session.destroy(() => {
    res.redirect('/');
  });
});

app.get('/admin', requireAdmin, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM applications ORDER BY created_at DESC');
  res.render('admin', { applications: rows || [], query: req.query || {}, questions });
});

app.get('/db/version', requireAdmin, async (req, res) => {
  const { rows } = await pool.query('SELECT version()');
  const row = rows[0];
  res.type('text/plain').send(row && row.version ? row.version : 'unknown');
});

app.get('/db/ping', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT 1 as ok');
    const ok = rows && rows[0] && rows[0].ok === 1;
    res.json({ ok });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e && e.message ? e.message : e) });
  }
});

app.post('/admin/application/:id/approve', requireAdmin, async (req, res) => {
  await pool.query('UPDATE applications SET status = $1 WHERE id = $2', ['aprovada', req.params.id]);
  res.redirect('/admin');
});

// Pré-aprovar candidatura
app.post('/admin/application/:id/preapprove', requireAdmin, async (req, res) => {
  await pool.query('UPDATE applications SET status = $1 WHERE id = $2', ['pre_aprovado', req.params.id]);
  res.redirect('/admin');
});

app.post('/admin/application/:id/reject', requireAdmin, async (req, res) => {
  const reason = (req.body.reason || '').trim();
  if (!reason) {
    return res.redirect('/admin');
  }
  const decidedAt = new Date().toISOString();
  await pool.query('UPDATE applications SET status = $1, decision_reason = $2, decision_at = $3 WHERE id = $4', ['recusada', reason, decidedAt, req.params.id]);
  res.redirect('/admin');
});

// Reset de candidaturas (limpar todas)
app.post('/admin/applications/reset', requireAdmin, async (req, res) => {
  await pool.query('DELETE FROM applications');
  res.redirect('/admin?reset=1');
});

// Alias da rota em português para evitar 404 ao usar o botão traduzido
app.post('/admin/aplicativos/reiniciar', requireAdmin, async (req, res) => {
  await pool.query('DELETE FROM applications');
  res.redirect('/admin?reset=1');
});

// Edit questions
app.get('/admin/questions', requireAdmin, (req, res) => {
  res.render('admin_questions', { questions });
});

app.post('/admin/questions', requireAdmin, (req, res) => {
  const updated = [];
  Object.keys(req.body).forEach((key) => {
    if (key.startsWith('q_')) {
      const id = key.replace('q_', '');
      updated.push({ id, text: req.body[key] });
    }
  });
  if (updated.length > 0) {
    questions = updated;
    fs.writeFileSync(questionsPath, JSON.stringify(questions, null, 2));
  }
  res.redirect('/admin/questions');
});

// Start server
initDb().then(() => {
  app.listen(PORT, () => {
    const passLen = (getAdminPassword() || '').length;
    console.log(`Servidor iniciado em http://localhost:${PORT}`);
    console.log(`Admin password length: ${passLen}`);
  });
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
// Permitir candidato limpar cookies e reenviar
app.get('/retry', async (req, res) => {
  const appId = req.cookies.application_id || null;
  if (!appId) {
    res.clearCookie('application_id');
    res.clearCookie('application_email');
    return res.redirect('/form');
  }
  const { rows } = await pool.query('SELECT status, decision_at, created_at FROM applications WHERE id = $1', [appId]);
  const row = rows[0];
  if (row && row.status === 'recusada') {
    const baseTime = new Date(row.decision_at || row.created_at).getTime();
    const allowAt = baseTime + (30 * 60 * 1000);
    if (Date.now() >= allowAt) {
      res.clearCookie('application_id');
      res.clearCookie('application_email');
      return res.redirect('/form');
    }
    return res.redirect('/status?wait=1');
  }
  return res.redirect('/status');
});

// Endpoint JSON para atualização em tempo quase real do status
app.get('/status.json', async (req, res) => {
  const appId = req.cookies.application_id || null;
  const email = req.cookies.application_email || null;
  const send = (row) => {
    if (!row) return res.json({ status: null, statusLabel: null, stageIdx: null, percent: 0, cooldownMinutesLeft: 0 });
    const status = row.status;
    const stageIdx = (status === 'aprovada' || status === 'recusada') ? 3 : (status === 'pre_aprovado' ? 2 : (status === 'em_analise' ? 1 : 0));
    const percent = status === 'aprovada' ? 100 : status === 'recusada' ? 100 : status === 'pre_aprovado' ? 75 : status === 'em_analise' ? 50 : 25;
    let cooldownMinutesLeft = 0;
    if (status === 'recusada') {
      const baseTime = new Date(row.decision_at || row.created_at).getTime();
      const allowAt = baseTime + (30 * 60 * 1000);
      const diffMs = allowAt - Date.now();
      cooldownMinutesLeft = diffMs > 0 ? Math.ceil(diffMs / 60000) : 0;
    }
    res.json({ status, statusLabel: getStatusLabel(status), stageIdx, percent, cooldownMinutesLeft });
  };
  if (appId) {
    const { rows } = await pool.query('SELECT status, decision_reason, decision_at, created_at FROM applications WHERE id = $1', [appId]);
    const row = rows[0];
    return send(row);
  } else if (email) {
    const { rows } = await pool.query('SELECT status, decision_reason, decision_at, created_at FROM applications WHERE email = $1 ORDER BY created_at DESC LIMIT 1', [email]);
    const row = rows[0];
    return send(row);
  } else {
    return send(null);
  }
});

app.get('/clear', (req, res) => {
  if (req.session) {
    req.session.destroy(() => {});
  }
  res.clearCookie('editalstaff.sid');
  res.clearCookie('application_id');
  res.clearCookie('application_email');
  res.redirect('/');
});