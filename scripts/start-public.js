const { spawn } = require('node:child_process');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const port = Number(process.env.PORT) || 3000;

let serverProc = null;
let tunnelProc = null;
let exiting = false;

async function isBackendAlreadyRunning() {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`);
    if (!resp.ok) return false;
    const data = await resp.json();
    return Boolean(data && data.ok);
  } catch {
    return false;
  }
}

function startTunnel() {
  if (exiting) return;
  console.log('\n正在建立公网 HTTPS 穿透隧道（localhost.run，不关 VPN 也可用）...');

  tunnelProc = spawn(
    'ssh',
    [
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=NUL',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'ExitOnForwardFailure=yes',
      '-T',
      '-R',
      `80:127.0.0.1:${port}`,
      'nokey@localhost.run',
    ],
    { cwd: rootDir, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let lastUrl = '';

  const handleOutput = (chunk) => {
    const text = chunk.toString('utf8');
    const match = text.match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
    if (match && match[0] !== lastUrl) {
      lastUrl = match[0];
      console.log('\n==================================================');
      console.log('  🌐 公网 HTTPS 访问链接已就绪（手机 4G/5G/Wi-Fi 均可直接打开）：');
      console.log(`  👉  ${lastUrl}`);
      if (process.env.ACCESS_PIN) {
        console.log(`  🔒 访问口令: ${process.env.ACCESS_PIN}`);
      } else {
        console.log('  💡 提示：如需加访问口令，可在 start-public.bat 里取消 ACCESS_PIN 注释');
      }
      console.log('  ⚠️ 请保持本窗口开启；关闭后手机将无法访问');
      console.log('==================================================\n');
    }
  };

  tunnelProc.stdout.on('data', handleOutput);
  tunnelProc.stderr.on('data', handleOutput);

  tunnelProc.on('exit', () => {
    if (!exiting) {
      console.log('公网隧道断开，3 秒后自动重连...');
      setTimeout(startTunnel, 3000);
    }
  });
}

async function main() {
  const alreadyUp = await isBackendAlreadyRunning();
  if (alreadyUp) {
    console.log(`检测到本地后台已在 http://127.0.0.1:${port} 运行，直接复用该服务...`);
    startTunnel();
    return;
  }

  serverProc = spawn(process.execPath, ['--no-warnings', path.join(rootDir, 'server.js')], {
    cwd: rootDir,
    env: { ...process.env, PORT: String(port) },
    stdio: 'inherit',
  });

  serverProc.on('exit', (code) => {
    if (!exiting) {
      console.error(`后台服务已退出 (code=${code})`);
      shutdown();
    }
  });

  setTimeout(startTunnel, 800);
}

function shutdown() {
  exiting = true;
  if (tunnelProc && !tunnelProc.killed) tunnelProc.kill();
  if (serverProc && !serverProc.killed) serverProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main();
