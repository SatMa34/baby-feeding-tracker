const crypto = require('node:crypto');
const {
  computeDailySummary,
  formatLocalDate,
  formatLocalDateTime,
  VALID_TYPES,
  VALID_FEED_METHODS,
  VALID_SIDES,
  VALID_SUPPLEMENTS,
} = require('./db');
const { executeVoiceCommand, buildDuerosResponse } = require('./voice');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const TYPE_LABELS = {
  feed: '吃奶',
  pee: '小便',
  poop: '大便',
  temp: '体温',
  supplement: '营养补剂',
};

const FEED_METHOD_LABELS = {
  breast_direct: '母乳亲喂',
  breast_bottle: '母乳瓶喂',
  formula: '奶粉',
};

const SIDE_LABELS = {
  left: '左侧',
  right: '右侧',
  both: '双侧',
};

const SUPPLEMENT_LABELS = {
  ad: '维生素AD',
  d3: '维生素D3',
  probiotics: '益生菌',
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, statusCode, text, extraHeaders = {}) {
  const body = String(text ?? '');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readRawBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求内容过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').trim()));
    req.on('error', reject);
  });
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求内容过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('请求 JSON 格式无效'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(cookieHeader = '') {
  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function validateRecordPayload(body) {
  if (!body || typeof body !== 'object') {
    return { error: '请提供有效的记录数据' };
  }

  const type = String(body.type || '').trim();
  if (!VALID_TYPES.has(type)) {
    return { error: '记录类型无效，仅支持吃奶、小便、大便、体温、营养补剂' };
  }

  const recorded_at = body.recorded_at
    ? String(body.recorded_at).trim().slice(0, 16)
    : formatLocalDateTime();
  if (!DATETIME_RE.test(recorded_at)) {
    return { error: '记录时间格式无效，应为 YYYY-MM-DDTHH:mm' };
  }

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '';

  const normalized = {
    type,
    recorded_at,
    feed_method: null,
    amount_ml: null,
    duration_min: null,
    side: null,
    temperature: null,
    temp_site: null,
    diaper_detail: null,
    supplement_type: null,
    dosage: null,
    note,
  };

  if (type === 'feed') {
    const method = String(body.feed_method || '').trim();
    if (!VALID_FEED_METHODS.has(method)) {
      return { error: '请选择喂养方式（母乳亲喂 / 母乳瓶喂 / 奶粉）' };
    }
    normalized.feed_method = method;

    const hasAmount =
      body.amount_ml !== undefined && body.amount_ml !== null && String(body.amount_ml).trim() !== '';
    if (hasAmount) {
      const ml = Number(body.amount_ml);
      if (!Number.isFinite(ml) || ml < 0 || ml > 500) {
        return { error: '奶量应在 0 ~ 500 ml 之间' };
      }
      normalized.amount_ml = Math.round(ml);
    } else if (method === 'breast_bottle' || method === 'formula') {
      return { error: '母乳瓶喂和奶粉请填写奶量（ml）' };
    }

    const hasDuration =
      body.duration_min !== undefined &&
      body.duration_min !== null &&
      String(body.duration_min).trim() !== '';
    if (hasDuration) {
      const mins = Number(body.duration_min);
      if (!Number.isFinite(mins) || mins < 0 || mins > 180) {
        return { error: '亲喂时长应在 0 ~ 180 分钟之间' };
      }
      normalized.duration_min = Math.round(mins);
    }

    if (method === 'breast_direct' && body.side !== undefined && body.side !== null) {
      const side = String(body.side).trim();
      if (!VALID_SIDES.has(side)) {
        return { error: '亲喂侧别无效' };
      }
      normalized.side = side || null;
    }
  } else if (type === 'temp') {
    if (
      body.temperature === undefined ||
      body.temperature === null ||
      String(body.temperature).trim() === ''
    ) {
      return { error: '请输入体温数值' };
    }
    const temp = Number(body.temperature);
    if (!Number.isFinite(temp) || temp < 34.0 || temp > 43.0) {
      return { error: '体温数值应在 34.0 ~ 43.0 °C 之间' };
    }
    normalized.temperature = Math.round(temp * 10) / 10;
    normalized.temp_site =
      typeof body.temp_site === 'string' ? body.temp_site.trim().slice(0, 20) || null : null;
  } else if (type === 'pee' || type === 'poop') {
    normalized.diaper_detail =
      typeof body.diaper_detail === 'string' ? body.diaper_detail.trim().slice(0, 40) || null : null;
  } else if (type === 'supplement') {
    const sup = String(body.supplement_type || '').trim();
    if (!VALID_SUPPLEMENTS.has(sup)) {
      return { error: '请选择营养补剂类型（维生素AD / 维生素D3 / 益生菌）' };
    }
    normalized.supplement_type = sup;
    normalized.dosage =
      typeof body.dosage === 'string' ? body.dosage.trim().slice(0, 30) || null : null;
  }

  return { data: normalized };
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function recordsToCsv(records) {
  const header = [
    '日期',
    '时间',
    '类型',
    '喂养方式',
    '奶量(ml)',
    '亲喂时长(分钟)',
    '亲喂侧别',
    '体温(°C)',
    '测温部位',
    '大小便详情',
    '营养补剂',
    '补剂剂量',
    '备注',
  ];
  const lines = [header.join(',')];
  for (const r of records) {
    const [datePart = '', timePart = ''] = String(r.recorded_at || '').split('T');
    lines.push(
      [
        datePart,
        timePart,
        TYPE_LABELS[r.type] || r.type,
        r.feed_method ? FEED_METHOD_LABELS[r.feed_method] || r.feed_method : '',
        r.amount_ml ?? '',
        r.duration_min ?? '',
        r.side ? SIDE_LABELS[r.side] || r.side : '',
        r.temperature !== null && r.temperature !== undefined ? r.temperature.toFixed(1) : '',
        r.temp_site || '',
        r.diaper_detail || '',
        r.supplement_type ? SUPPLEMENT_LABELS[r.supplement_type] || r.supplement_type : '',
        r.dosage || '',
        r.note || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}

function createApiHandler({
  store,
  accessPin = '',
  voiceToken = '',
  getNetworkUrls = () => [],
  getBemfaStatus = () => ({ enabled: false, connected: false }),
}) {
  const normalizedPin = String(accessPin || '').trim();
  const normalizedVoiceToken = String(voiceToken || '').trim();
  const authSecret = crypto.randomBytes(24).toString('hex');

  function makeToken(pin) {
    return crypto.createHmac('sha256', authSecret).update(pin).digest('hex');
  }

  const expectedToken = normalizedPin ? makeToken(normalizedPin) : '';

  function isAuthenticated(req) {
    if (!normalizedPin) return true;
    const cookies = parseCookies(req.headers.cookie || '');
    const headerPin = req.headers['x-access-pin'];
    if (headerPin && String(headerPin).trim() === normalizedPin) return true;
    return Boolean(cookies.baby_auth && cookies.baby_auth === expectedToken);
  }

  function isVoiceAuthorized(req, urlObj) {
    const queryToken = String(urlObj.searchParams.get('token') || '').trim();
    const headerToken = String(req.headers['x-voice-token'] || '').trim();
    const provided = headerToken || queryToken;

    if (normalizedVoiceToken) {
      return provided === normalizedVoiceToken || isAuthenticated(req);
    }
    // 未单独设置 VOICE_TOKEN 时，支持网页已登录态或 ?pin=ACCESS_PIN
    if (normalizedPin) {
      const queryPin = String(urlObj.searchParams.get('pin') || '').trim();
      return isAuthenticated(req) || queryPin === normalizedPin;
    }
    return true;
  }

  return async function handleApi(req, res, urlObj) {
    const { pathname, searchParams } = urlObj;
    const method = req.method.toUpperCase();

    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        authRequired: Boolean(normalizedPin),
        authenticated: isAuthenticated(req),
        serverTime: formatLocalDateTime(),
        bemfa: getBemfaStatus(),
      });
    }

    // 百度小度 DuerOS 探活请求（官方 bot-sdk 要求 HEAD 返回 204）
    if (pathname === '/api/dueros' && method === 'HEAD') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 百度小度 DuerOS 技能 Webhook（无需网页 Cookie，可用 VOICE_TOKEN 鉴权）
    if (pathname === '/api/dueros' && method === 'POST') {
      if (!isVoiceAuthorized(req, urlObj)) {
        return sendJson(res, 401, buildDuerosResponse('语音接口密钥校验失败，请检查配置。', true));
      }
      try {
        const body = await readJsonBody(req);
        const reqObj = body && body.request ? body.request : {};
        const reqType = reqObj.type || '';
        const originalQuery =
          (reqObj.query && reqObj.query.original) ||
          body.text ||
          (Array.isArray(reqObj.intents) && reqObj.intents[0] && reqObj.intents[0].name) ||
          '';

        console.log(`[DuerOS] type=${reqType} query=${JSON.stringify(originalQuery)}`);

        if (reqType === 'LaunchRequest' || /^打开.*宝宝/.test(String(originalQuery).trim())) {
          const respPayload = buildDuerosResponse(
            '欢迎使用宝宝喂养记录。你可以直接说：宝宝拉屎了、宝宝尿尿了、喝了120毫升奶粉、体温36.7度、或吃了维生素AD。',
            false
          );
          return sendJson(res, 200, respPayload);
        }

        if (reqType === 'SessionEndedRequest') {
          return sendJson(res, 200, { status: 0, msg: null });
        }

        const result = executeVoiceCommand(store, originalQuery);
        return sendJson(res, 200, buildDuerosResponse(result.speech, true));
      } catch (err) {
        console.error('[DuerOS] error:', err);
        return sendJson(
          res,
          200,
          buildDuerosResponse(`记录失败：${err.message || '请稍后再试'}`, true)
        );
      }
    }

    // 通用中文一句话/语音快记接口（支持网页快记框、iPhone Siri 快捷指令等）
    if (pathname === '/api/voice' && method === 'POST') {
      if (!isVoiceAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: '请先登录或提供有效的语音访问密钥', authRequired: true });
      }
      try {
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        const result = executeVoiceCommand(store, text);
        return sendJson(res, result.ok ? 200 : 400, result);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message });
      }
    }

    // Apple Siri / iOS 快捷指令专用纯文本接口（免解析 JSON，直接返回 Siri 要朗读的话）
    if (pathname === '/api/siri' && (method === 'POST' || method === 'GET')) {
      if (!isVoiceAuthorized(req, urlObj)) {
        return sendText(res, 401, '语音密钥验证失败，请检查快捷指令里的链接。');
      }
      try {
        let text = String(searchParams.get('text') || '').trim();
        if (method === 'POST') {
          const raw = await readRawBody(req);
          if (raw) {
            if (raw.startsWith('{')) {
              try {
                const parsed = JSON.parse(raw);
                text = String(parsed.text || parsed.input || parsed.q || '').trim() || text;
              } catch {
                text = raw;
              }
            } else {
              text = raw;
            }
          }
        }
        const result = executeVoiceCommand(store, text);
        console.log(`[Siri] input="${text}" -> ok=${result.ok} speech="${result.speech}"`);
        return sendText(res, 200, result.speech);
      } catch (err) {
        return sendText(res, 200, `记录失败：${err.message}`);
      }
    }

    if (pathname === '/api/auth' && method === 'POST') {
      if (!normalizedPin) {
        return sendJson(res, 200, { ok: true, authenticated: true });
      }
      try {
        const body = await readJsonBody(req);
        const pin = String(body.pin || '').trim();
        if (pin !== normalizedPin) {
          return sendJson(res, 401, { error: '访问口令不正确，请重试' });
        }
        return sendJson(
          res,
          200,
          { ok: true, authenticated: true },
          {
            'Set-Cookie': `baby_auth=${encodeURIComponent(expectedToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
          }
        );
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message });
      }
    }

    if (!isAuthenticated(req)) {
      return sendJson(res, 401, { error: '请输入家庭访问口令', authRequired: true });
    }

    if (pathname === '/api/network-info' && method === 'GET') {
      return sendJson(res, 200, {
        urls: getNetworkUrls(),
      });
    }

    if (pathname === '/api/profile' && method === 'GET') {
      return sendJson(res, 200, store.getProfile());
    }

    if (pathname === '/api/profile' && method === 'PUT') {
      try {
        const body = await readJsonBody(req);
        const birthDate = typeof body.birth_date === 'string' ? body.birth_date.trim() : '';
        if (birthDate && !DATE_RE.test(birthDate)) {
          return sendJson(res, 400, { error: '出生日期格式无效，应为 YYYY-MM-DD' });
        }
        const profile = store.updateProfile({
          baby_name: typeof body.baby_name === 'string' ? body.baby_name.slice(0, 30) : undefined,
          birth_date: body.birth_date !== undefined ? birthDate : undefined,
        });
        return sendJson(res, 200, profile);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message });
      }
    }

    if (pathname === '/api/records' && method === 'GET') {
      const dateParam = searchParams.get('date');
      const typeParam = searchParams.get('type') || 'all';
      const date = dateParam && DATE_RE.test(dateParam) ? dateParam : formatLocalDate();

      if (typeParam !== 'all' && !VALID_TYPES.has(typeParam)) {
        return sendJson(res, 400, { error: '筛选类型无效' });
      }

      const allForDate = store.listRecords({ date });
      const records =
        typeParam === 'all' ? allForDate : allForDate.filter((r) => r.type === typeParam);
      const summary = computeDailySummary(allForDate);
      const latestFeed = store.getLatestByType('feed');
      const latestTemp = store.getLatestByType('temp');

      return sendJson(res, 200, {
        date,
        records,
        summary,
        latestFeed,
        latestTemp,
      });
    }

    if (pathname === '/api/records' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const { data, error } = validateRecordPayload(body);
        if (error) return sendJson(res, 400, { error });
        const created = store.createRecord(data);
        return sendJson(res, 201, { record: created });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message });
      }
    }

    const recordIdMatch = pathname.match(/^\/api\/records\/(\d+)$/);
    if (recordIdMatch) {
      const id = Number(recordIdMatch[1]);
      if (method === 'PUT') {
        try {
          const body = await readJsonBody(req);
          const { data, error } = validateRecordPayload(body);
          if (error) return sendJson(res, 400, { error });
          const updated = store.updateRecord(id, data);
          if (!updated) return sendJson(res, 404, { error: '未找到该条记录' });
          return sendJson(res, 200, { record: updated });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { error: err.message });
        }
      }
      if (method === 'DELETE') {
        const ok = store.deleteRecord(id);
        if (!ok) return sendJson(res, 404, { error: '未找到该条记录' });
        return sendJson(res, 200, { ok: true, id });
      }
    }

    if (pathname === '/api/stats' && method === 'GET') {
      const days = Number(searchParams.get('days')) || 7;
      const endDateParam = searchParams.get('endDate');
      const endDate =
        endDateParam && DATE_RE.test(endDateParam) ? endDateParam : formatLocalDate();
      const stats = store.getDailyStats({ days, endDate });
      return sendJson(res, 200, stats);
    }

    if (pathname === '/api/export' && method === 'GET') {
      const startDate = searchParams.get('startDate');
      const endDate = searchParams.get('endDate');
      const filter = {};
      if (startDate && DATE_RE.test(startDate)) filter.startDate = startDate;
      if (endDate && DATE_RE.test(endDate)) filter.endDate = endDate;

      const records = store.listRecords(filter);
      const csv = recordsToCsv(records);
      const filename = `baby-feeding-${formatLocalDate()}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }

    return sendJson(res, 404, { error: 'API 接口不存在' });
  };
}

module.exports = {
  createApiHandler,
  validateRecordPayload,
  recordsToCsv,
};
