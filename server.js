const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createStore } = require('./src/db');
const { createApiHandler } = require('./src/api');
const { createBemfaClient } = require('./src/bemfa');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getLanAddresses(port) {
  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push({
          name,
          ip: iface.address,
          url: `http://${iface.address}:${port}`,
        });
      }
    }
  }
  // Prefer common home Wi-Fi subnets (192.168.x.x) first
  urls.sort((a, b) => {
    const score = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
    return score(a.ip) - score(b.ip);
  });
  return urls;
}

function createServer({
  port = Number(process.env.PORT) || 3000,
  host = process.env.HOST || '0.0.0.0',
  dataDir = process.env.DATA_DIR || path.join(__dirname, 'data'),
  publicDir = path.join(__dirname, 'public'),
  accessPin = process.env.ACCESS_PIN || '',
  voiceToken = process.env.VOICE_TOKEN || '',
  bemfaUid = process.env.BEMFA_UID || '',
  bemfaHost = process.env.BEMFA_HOST || 'tcp.bemfa.com',
  bemfaPort = Number(process.env.BEMFA_PORT) || 8344,
  bemfaTopics = process.env.BEMFA_TOPICS
    ? process.env.BEMFA_TOPICS.split(',').map((s) => s.trim()).filter(Boolean)
    : null,
  bemfaApiBaseUrl = process.env.BEMFA_API_BASE_URL || 'https://apis.bemfa.com',
  bemfaAutoDiscover = null,
  bemfaDefaultMl = Number(process.env.BEMFA_DEFAULT_ML) || 100,
} = {}) {
  const store = createStore(dataDir);
  const bemfa = createBemfaClient({
    store,
    uid: bemfaUid,
    host: bemfaHost,
    port: bemfaPort,
    topics: bemfaTopics,
    apiBaseUrl: bemfaApiBaseUrl,
    autoDiscover: bemfaAutoDiscover,
    defaultMl: bemfaDefaultMl,
  });
  bemfa.start();

  const handleApi = createApiHandler({
    store,
    accessPin,
    voiceToken,
    getNetworkUrls: () => getLanAddresses(port),
    getBemfaStatus: () => bemfa.getStatus(),
  });

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, urlObj);
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const relPath = pathname === '/' ? '/index.html' : pathname;
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(publicDir, safePath);

      if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // Fallback to index.html for SPA paths
        const indexPath = path.join(publicDir, 'index.html');
        if (fs.existsSync(indexPath)) {
          res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
          fs.createReadStream(indexPath).pipe(res);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      console.error('Request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '服务器内部错误' }));
      }
    }
  });

  server.on('close', () => {
    bemfa.stop();
    store.close();
  });

  return { server, store, bemfa, port, host };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createServer({ port, host });

  server.listen(port, host, () => {
    const lanUrls = getLanAddresses(port);
    console.log('\n==================================================');
    console.log('  🍼 宝宝喂养记录后台已启动！');
    console.log('==================================================');
    console.log(`  电脑本机访问:  http://localhost:${port}`);
    if (lanUrls.length > 0) {
      console.log('  手机同一 Wi-Fi 访问链接:');
      for (const item of lanUrls) {
        console.log(`    -> ${item.url}  (${item.name})`);
      }
      const hasVpnSubnet = lanUrls.some((u) => u.ip.startsWith('10.'));
      if (hasVpnSubnet) {
        console.log('  ⚠️ 检测到可能连接着公司 VPN，手机访问前请先断开 VPN');
      }
    }
    if (process.env.ACCESS_PIN) {
      console.log('  🔒 已开启家庭访问口令保护 (ACCESS_PIN)');
    }
    console.log('  数据保存目录:  ./data');
    console.log('  按 Ctrl+C 停止服务');
    console.log('==================================================\n');
  });
}

module.exports = { createServer, getLanAddresses };
