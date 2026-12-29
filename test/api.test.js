const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function startTestServer(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-log-test-'));
  const { server } = createServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: tmpDir,
    ...options,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('full feeding/pee/poop/temp CRUD, summary, 7-day stats, and CSV export', async () => {
  const ctx = await startTestServer();
  try {
    // 1. Health check
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.authRequired, false);

    // 2. Profile update
    const profRes = await fetch(`${ctx.baseUrl}/api/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baby_name: '小团子', birth_date: '2026-10-20' }),
    });
    assert.equal(profRes.status, 200);
    const prof = await profRes.json();
    assert.equal(prof.baby_name, '小团子');
    assert.equal(prof.birth_date, '2026-10-20');

    // 3. Create 3 feeding methods + pee + poop + temp
    const payloads = [
      {
        type: 'feed',
        recorded_at: '2026-12-26T08:00',
        feed_method: 'breast_direct',
        duration_min: 15,
        side: 'left',
        note: '吃得很香',
      },
      {
        type: 'feed',
        recorded_at: '2026-12-26T11:30',
        feed_method: 'breast_bottle',
        amount_ml: 90,
      },
      {
        type: 'feed',
        recorded_at: '2026-12-26T15:00',
        feed_method: 'formula',
        amount_ml: 110,
        note: '拍嗝顺利',
      },
      {
        type: 'pee',
        recorded_at: '2026-12-26T09:15',
        diaper_detail: '多',
      },
      {
        type: 'poop',
        recorded_at: '2026-12-26T12:10',
        diaper_detail: '金黄糊状',
      },
      {
        type: 'temp',
        recorded_at: '2026-12-26T16:00',
        temperature: 36.7,
        temp_site: '耳温',
      },
      {
        type: 'supplement',
        recorded_at: '2026-12-26T09:30',
        supplement_type: 'ad',
        dosage: '1粒',
      },
      {
        type: 'supplement',
        recorded_at: '2026-12-26T10:00',
        supplement_type: 'd3',
        dosage: '1滴',
      },
      {
        type: 'supplement',
        recorded_at: '2026-12-26T14:00',
        supplement_type: 'probiotics',
        dosage: '5滴',
        note: '随奶喂服',
      },
    ];

    const createdIds = [];
    for (const p of payloads) {
      const r = await fetch(`${ctx.baseUrl}/api/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(p),
      });
      assert.equal(r.status, 201, `failed for ${JSON.stringify(p)}`);
      const body = await r.json();
      createdIds.push(body.record.id);
    }

    // 4. Validation: formula without amount_ml and supplement without valid type should fail
    const badFeed = await fetch(`${ctx.baseUrl}/api/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'feed',
        recorded_at: '2026-12-26T17:00',
        feed_method: 'formula',
      }),
    });
    assert.equal(badFeed.status, 400);

    const badSupp = await fetch(`${ctx.baseUrl}/api/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'supplement',
        recorded_at: '2026-12-26T17:00',
        supplement_type: 'unknown',
      }),
    });
    assert.equal(badSupp.status, 400);

    // 5. Query date records and verify summary
    const listRes = await fetch(`${ctx.baseUrl}/api/records?date=2026-12-26`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.records.length, 9);
    assert.equal(listData.summary.feed_count, 3);
    assert.equal(listData.summary.total_milk_ml, 200);
    assert.equal(listData.summary.feed_breakdown.breast_direct.count, 1);
    assert.equal(listData.summary.feed_breakdown.breast_bottle.ml, 90);
    assert.equal(listData.summary.feed_breakdown.formula.ml, 110);
    assert.equal(listData.summary.pee_count, 1);
    assert.equal(listData.summary.poop_count, 1);
    assert.equal(listData.summary.latest_temp.temperature, 36.7);
    assert.equal(listData.summary.supplements.count, 3);
    assert.equal(listData.summary.supplements.ad, 1);
    assert.equal(listData.summary.supplements.d3, 1);
    assert.equal(listData.summary.supplements.probiotics, 1);
    assert.equal(listData.latestFeed.feed_method, 'formula');

    // 6. Update a record
    const updateRes = await fetch(`${ctx.baseUrl}/api/records/${createdIds[2]}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'feed',
        recorded_at: '2026-12-26T15:00',
        feed_method: 'formula',
        amount_ml: 120,
      }),
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.record.amount_ml, 120);

    // 7. 7-day stats
    const statsRes = await fetch(`${ctx.baseUrl}/api/stats?days=7&endDate=2026-12-26`);
    assert.equal(statsRes.status, 200);
    const stats = await statsRes.json();
    assert.equal(stats.series.length, 7);
    const todayStat = stats.series[6];
    assert.equal(todayStat.date, '2026-12-26');
    assert.equal(todayStat.total_milk_ml, 210);

    // 8. Export CSV
    const csvRes = await fetch(`${ctx.baseUrl}/api/export?startDate=2026-12-26&endDate=2026-12-26`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /母乳亲喂/);
    assert.match(csvText, /母乳瓶喂/);
    assert.match(csvText, /奶粉/);
    assert.match(csvText, /36\.7/);
    assert.match(csvText, /维生素AD/);
    assert.match(csvText, /维生素D3/);
    assert.match(csvText, /益生菌/);

    // 9. Delete a record
    const delRes = await fetch(`${ctx.baseUrl}/api/records/${createdIds[0]}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
  } finally {
    await ctx.close();
  }
});

test('PIN protection enforces auth when ACCESS_PIN is configured', async () => {
  const ctx = await startTestServer({ accessPin: '2580' });
  try {
    const blocked = await fetch(`${ctx.baseUrl}/api/records?date=2026-12-26`);
    assert.equal(blocked.status, 401);

    const wrongPin = await fetch(`${ctx.baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    assert.equal(wrongPin.status, 401);

    const rightPin = await fetch(`${ctx.baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '2580' }),
    });
    assert.equal(rightPin.status, 200);
    const cookie = rightPin.headers.get('set-cookie').split(';')[0];

    const allowed = await fetch(`${ctx.baseUrl}/api/records?date=2026-12-26`, {
      headers: { Cookie: cookie },
    });
    assert.equal(allowed.status, 200);
  } finally {
    await ctx.close();
  }
});

test('SQLite v1 database automatically migrates to support supplements without data loss', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-log-migrate-'));
  const dbPath = path.join(tmpDir, 'baby-log.db');

  // Seed legacy v1 table with old CHECK constraint
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK(type IN ('feed', 'pee', 'poop', 'temp')),
      recorded_at TEXT NOT NULL,
      feed_method TEXT,
      amount_ml INTEGER,
      duration_min INTEGER,
      side TEXT,
      temperature REAL,
      temp_site TEXT,
      diaper_detail TEXT,
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO records (type, recorded_at, feed_method, amount_ml, note, created_at, updated_at)
    VALUES ('feed', '2026-12-26T07:00', 'formula', 100, '旧记录', '2026-12-26T07:00:00Z', '2026-12-26T07:00:00Z');
  `);
  legacyDb.close();

  const { server } = createServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const addRes = await fetch(`${baseUrl}/api/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'supplement',
        recorded_at: '2026-12-26T09:00',
        supplement_type: 'ad',
        dosage: '1粒',
      }),
    });
    assert.equal(addRes.status, 201);

    const listRes = await fetch(`${baseUrl}/api/records?date=2026-12-26`);
    const data = await listRes.json();
    assert.equal(data.records.length, 2);
    assert.equal(data.summary.total_milk_ml, 100);
    assert.equal(data.summary.supplements.ad, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('voice parsing (/api/voice) and Baidu Xiaodu DuerOS webhook (/api/dueros)', async () => {
  const ctx = await startTestServer({ accessPin: '2580', voiceToken: 'xiaodu-secret' });
  try {
    // 1. Unauthorized DuerOS request should return 401 with DuerOS structure
    const unauth = await fetch(`${ctx.baseUrl}/api/dueros`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request: { type: 'LaunchRequest' } }),
    });
    assert.equal(unauth.status, 401);

    // 2. DuerOS LaunchRequest with token
    const launch = await fetch(`${ctx.baseUrl}/api/dueros?token=xiaodu-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request: { type: 'LaunchRequest' } }),
    });
    assert.equal(launch.status, 200);
    const launchBody = await launch.json();
    assert.equal(launchBody.version, '2.0');
    assert.equal(launchBody.response.shouldEndSession, false);
    assert.match(launchBody.response.outputSpeech.text, /欢迎使用宝宝喂养记录/);

    // 3. DuerOS natural-language recordings: poop, pee, formula (Chinese numbers), breast_bottle, temp, supplements
    const duerosPhrases = [
      '宝宝拉屎了',
      '宝宝尿尿了',
      '宝宝喝了一百二十毫升奶粉',
      '母乳瓶喂九十毫升',
      '宝宝体温三十六点七度',
      '宝宝吃了维生素AD',
      '宝宝吃了维生素D3',
      '宝宝吃了五滴益生菌',
    ];
    for (const phrase of duerosPhrases) {
      const r = await fetch(`${ctx.baseUrl}/api/dueros?token=xiaodu-secret`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request: {
            type: 'IntentRequest',
            query: { original: phrase },
          },
        }),
      });
      assert.equal(r.status, 200, `failed phrase: ${phrase}`);
      const b = await r.json();
      assert.match(b.response.outputSpeech.text, /好的，已/, `unexpected speech for ${phrase}: ${b.response.outputSpeech.text}`);
    }

    // 4. Voice query via /api/voice
    const queryRes = await fetch(`${ctx.baseUrl}/api/voice?token=xiaodu-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '宝宝今天喝了多少奶' }),
    });
    assert.equal(queryRes.status, 200);
    const queryData = await queryRes.json();
    assert.match(queryData.speech, /总奶量210毫升/);
    assert.match(queryData.speech, /小便1次/);
    assert.match(queryData.speech, /大便1次/);
    assert.match(queryData.speech, /维生素AD/);
    assert.match(queryData.speech, /36\.7度/);
  } finally {
    await ctx.close();
  }
});

test('Bemfa TCP client records Xiaodu smart-home triggers (text + JSON) and resets switch', async () => {
  const receivedLines = [];
  let clientSock = null;

  const mockBemfa = net.createServer((sock) => {
    clientSock = sock;
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        receivedLines.push(line);
        if (line.startsWith('cmd=1&')) {
          sock.write('cmd=1&res=1\r\n');
        }
      }
    });
  });

  await new Promise((resolve) => mockBemfa.listen(0, '127.0.0.1', resolve));
  const mockPort = mockBemfa.address().port;

  const ctx = await startTestServer({
    bemfaUid: 'test-uid-123',
    bemfaHost: '127.0.0.1',
    bemfaPort: mockPort,
    bemfaTopics: ['poop006', 'pee006', 'ad006', 'formula006'],
    bemfaDefaultMl: 110,
  });

  try {
    // Wait for TCP connection & subscriptions
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(clientSock, 'Bemfa client should have connected');
    assert.ok(
      receivedLines.some(
        (l) => l === 'cmd=1&uid=test-uid-123&topic=poop006,pee006,ad006,formula006'
      )
    );

    // Health endpoint reports bemfa connected & subscribed
    const health = await (await fetch(`${ctx.baseUrl}/api/health`)).json();
    assert.equal(health.bemfa.enabled, true);
    assert.equal(health.bemfa.connected, true);
    assert.equal(health.bemfa.subscribed, true);

    // Trigger poop (text msg=on), duplicate poop (should dedupe), pee (JSON {"on":true}), ad, formula
    clientSock.write('cmd=2&uid=test-uid-123&topic=poop006&msg=on\r\n');
    clientSock.write('cmd=2&uid=test-uid-123&topic=poop006&msg=on\r\n');
    clientSock.write('cmd=2&uid=test-uid-123&topic=pee006&msg={"on":true}\r\n');
    clientSock.write('cmd=2&uid=test-uid-123&topic=ad006&msg={"on":true}\r\n');
    clientSock.write('cmd=2&uid=test-uid-123&topic=formula006&msg=on\r\n');
    clientSock.write('cmd=2&uid=test-uid-123&topic=pee006&msg={"on":false}\r\n');

    await new Promise((r) => setTimeout(r, 150));

    const data = await (await fetch(`${ctx.baseUrl}/api/records`)).json();
    assert.equal(data.summary.poop_count, 1);
    assert.equal(data.summary.pee_count, 1);
    assert.equal(data.summary.supplements.ad, 1);
    assert.equal(data.summary.feed_count, 1);
    assert.equal(data.summary.total_milk_ml, 110);
  } finally {
    await ctx.close();
    await new Promise((resolve) => mockBemfa.close(resolve));
  }
});

test('Bemfa client auto-discovers random topic IDs by device nickname via alltopic API', async () => {
  const receivedLines = [];
  let clientSock = null;

  const mockApi = http.createServer((req, res) => {
    if (req.url.startsWith('/vb/api/v2/allTopic') && req.url.includes('type=3')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 0,
          message: 'OK',
          data: [
            { topic: '515uSlfAG006', name: 'poop006' },
            { topic: 'Zi7vxDSCP006', name: 'pee006' },
            { topic: 'fXXVYxzA2006', name: '宝宝喝奶粉' },
          ],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const mockBemfa = net.createServer((sock) => {
    clientSock = sock;
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        receivedLines.push(line);
        if (line.startsWith('cmd=1&')) {
          sock.write('cmd=1&res=1\r\n');
        }
      }
    });
  });

  await new Promise((resolve) => mockApi.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => mockBemfa.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${mockApi.address().port}`;
  const tcpPort = mockBemfa.address().port;

  const ctx = await startTestServer({
    bemfaUid: 'auto-uid',
    bemfaHost: '127.0.0.1',
    bemfaPort: tcpPort,
    bemfaApiBaseUrl: apiUrl,
    bemfaAutoDiscover: true,
    bemfaDefaultMl: 120,
  });

  try {
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(clientSock, 'Bemfa client should connect after auto-discovery');
    assert.ok(
      receivedLines.some(
        (l) => l === 'cmd=1&uid=auto-uid&topic=515uSlfAG006,Zi7vxDSCP006,fXXVYxzA2006'
      )
    );

    const health = await (await fetch(`${ctx.baseUrl}/api/health`)).json();
    assert.equal(health.bemfa.discovered, true);
    assert.equal(health.bemfa.subscribed, true);
    assert.equal(health.bemfa.topicMap['515uSlfAG006'], '大便');
    assert.equal(health.bemfa.topicMap['fXXVYxzA2006'], '奶粉');

    clientSock.write('cmd=2&uid=auto-uid&topic=515uSlfAG006&msg=on\r\n');
    clientSock.write('cmd=2&uid=auto-uid&topic=fXXVYxzA2006&msg={"on":true}\r\n');
    await new Promise((r) => setTimeout(r, 150));

    const data = await (await fetch(`${ctx.baseUrl}/api/records`)).json();
    assert.equal(data.summary.poop_count, 1);
    assert.equal(data.summary.feed_count, 1);
    assert.equal(data.summary.total_milk_ml, 120);
  } finally {
    await ctx.close();
    await new Promise((resolve) => mockBemfa.close(resolve));
    await new Promise((resolve) => mockApi.close(resolve));
  }
});

test('Bemfa 002 light brightness maps accurately to milk ml (26-100 direct, 1-25 x10) and updates split on+brightness triggers', async () => {
  let clientSock = null;
  const mockBemfa = net.createServer((sock) => {
    clientSock = sock;
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      if (chunk.includes('cmd=1&')) {
        sock.write('cmd=1&res=1\r\n');
      }
    });
  });

  await new Promise((resolve) => mockBemfa.listen(0, '127.0.0.1', resolve));
  const tcpPort = mockBemfa.address().port;

  const ctx = await startTestServer({
    bemfaUid: 'light-uid',
    bemfaHost: '127.0.0.1',
    bemfaPort: tcpPort,
    bemfaTopics: ['formula002', 'bottle002'],
    bemfaDefaultMl: 100,
  });

  try {
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(clientSock);

    // 1. Direct brightness 80 -> 80ml on bottle002; off with brightness ignored
    clientSock.write('cmd=2&uid=light-uid&topic=bottle002&msg=on#80\r\n');
    clientSock.write('cmd=2&uid=light-uid&topic=bottle002&msg={"on":false,"brightness":90}\r\n');

    // 2. Split trigger on formula002: first "on" (default 100ml), then 50ms later {"brightness":15} -> updates same record to 150ml!
    clientSock.write('cmd=2&uid=light-uid&topic=formula002&msg=on\r\n');
    await new Promise((r) => setTimeout(r, 50));
    clientSock.write('cmd=2&uid=light-uid&topic=formula002&msg={"brightness":15}\r\n');

    await new Promise((r) => setTimeout(r, 150));

    const data = await (await fetch(`${ctx.baseUrl}/api/records`)).json();
    assert.equal(data.summary.feed_count, 2);
    assert.equal(data.summary.total_milk_ml, 230); // 80 + 150
    const amounts = data.records.map((r) => r.amount_ml).sort((a, b) => a - b);
    assert.deepEqual(amounts, [80, 150]);
  } finally {
    await ctx.close();
    await new Promise((resolve) => mockBemfa.close(resolve));
  }
});

test('Apple Siri (/api/siri) supports plain text, multi-record sentences, and voice queries', async () => {
  const ctx = await startTestServer({ accessPin: '2580', voiceToken: 'siri-secret' });
  try {
    const unauth = await fetch(`${ctx.baseUrl}/api/siri`, {
      method: 'POST',
      body: '宝宝拉屎了',
    });
    assert.equal(unauth.status, 401);

    // 1. Multi-record in a single natural sentence (JSON body)
    const multiRes = await fetch(`${ctx.baseUrl}/api/siri?token=siri-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '刚才喝了95毫升奶粉，还拉屎了，顺便吃了一粒维生素AD' }),
    });
    assert.equal(multiRes.status, 200);
    assert.match(multiRes.headers.get('content-type'), /text\/plain/);
    const multiSpeech = await multiRes.text();
    assert.match(multiSpeech, /已记录3条/);
    assert.match(multiSpeech, /奶粉95毫升/);
    assert.match(multiSpeech, /大便一次/);
    assert.match(multiSpeech, /维生素AD/);

    // 2. Casual short phrase via raw plain-text POST ("喝了110")
    const shortRes = await fetch(`${ctx.baseUrl}/api/siri?token=siri-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: '喝了110',
    });
    assert.equal(shortRes.status, 200);
    const shortSpeech = await shortRes.text();
    assert.match(shortSpeech, /奶粉110毫升/);

    // 3. GET query ("今天喝了多少奶")
    const queryRes = await fetch(
      `${ctx.baseUrl}/api/siri?token=siri-secret&text=${encodeURIComponent('今天喝了多少奶')}`
    );
    assert.equal(queryRes.status, 200);
    const querySpeech = await queryRes.text();
    assert.match(querySpeech, /总奶量205毫升/);
    assert.match(querySpeech, /大便1次/);
    assert.match(querySpeech, /维生素AD/);
  } finally {
    await ctx.close();
  }
});
