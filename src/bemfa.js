const net = require('node:net');
const { formatLocalDateTime } = require('./db');

const DEFAULT_TOPIC_SPECS = {
  poop006: {
    label: '大便',
    buildPayload: () => ({ type: 'poop', diaper_detail: null, note: '小度语音(巴法云)' }),
  },
  pee006: {
    label: '小便',
    buildPayload: () => ({ type: 'pee', diaper_detail: '中', note: '小度语音(巴法云)' }),
  },
  ad006: {
    label: '维生素AD',
    buildPayload: () => ({
      type: 'supplement',
      supplement_type: 'ad',
      dosage: '1粒',
      note: '小度语音(巴法云)',
    }),
  },
  d3006: {
    label: '维生素D3',
    buildPayload: () => ({
      type: 'supplement',
      supplement_type: 'd3',
      dosage: '1粒',
      note: '小度语音(巴法云)',
    }),
  },
  probiotics006: {
    label: '益生菌',
    buildPayload: () => ({
      type: 'supplement',
      supplement_type: 'probiotics',
      dosage: '5滴',
      note: '小度语音(巴法云)',
    }),
  },
  breast006: {
    label: '母乳亲喂',
    buildPayload: () => ({
      type: 'feed',
      feed_method: 'breast_direct',
      note: '小度语音(巴法云)',
    }),
  },
  bottle006: {
    label: '母乳瓶喂',
    buildPayload: ({ defaultMl, numericVal }) => ({
      type: 'feed',
      feed_method: 'breast_bottle',
      amount_ml: numericVal || defaultMl,
      note: '小度语音(巴法云)',
    }),
  },
  formula006: {
    label: '奶粉',
    buildPayload: ({ defaultMl, numericVal }) => ({
      type: 'feed',
      feed_method: 'formula',
      amount_ml: numericVal || defaultMl,
      note: '小度语音(巴法云)',
    }),
  },
};

function parseKvLine(line) {
  const result = {};
  for (const pair of String(line || '').split('&')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

/**
 * 解析巴法云下发的控制消息，判断是否为“触发/打开”动作
 * 兼容：
 *   - 传统字符串：on / on#120 / ON
 *   - 新版小度 JSON：{"on":true} / {"on":true,"brightness":90}
 */
function parseBemfaTrigger(rawMsg) {
  const msg = String(rawMsg || '').trim();
  if (!msg) return { triggered: false, numericVal: null };

  // JSON 格式
  if (msg.startsWith('{')) {
    try {
      const obj = JSON.parse(msg);
      const isOn = obj.on === true || obj.on === 'true' || obj.on === 1;
      const num =
        typeof obj.brightness === 'number'
          ? obj.brightness
          : typeof obj.amount === 'number'
            ? obj.amount
            : null;
      return { triggered: isOn, numericVal: num };
    } catch {
      return { triggered: false, numericVal: null };
    }
  }

  // 文本格式：on / on#100
  const lower = msg.toLowerCase();
  if (lower === 'on' || lower.startsWith('on#')) {
    const parts = lower.split('#');
    const num = parts[1] && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null;
    return { triggered: true, numericVal: num };
  }

  return { triggered: false, numericVal: null };
}

function createBemfaClient({
  store,
  uid = '',
  host = 'bemfa.com',
  port = 8344,
  topics = null,
  defaultMl = 100,
  heartbeatMs = 30000,
  reconnectMs = 5000,
  dedupeMs = 5000,
} = {}) {
  const cleanUid = String(uid || '').trim();
  const topicList = Array.isArray(topics) && topics.length
    ? topics.map((t) => String(t).trim()).filter(Boolean)
    : Object.keys(DEFAULT_TOPIC_SPECS);

  const state = {
    enabled: Boolean(cleanUid),
    connected: false,
    host,
    port,
    topics: topicList,
    lastEventAt: null,
  };

  if (!cleanUid) {
    return {
      start() {},
      stop() {},
      getStatus: () => ({ ...state }),
    };
  }

  let socket = null;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let stopped = false;
  let buffer = '';
  const lastTriggerByTopic = new Map();

  function clearTimers() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function handleLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    const kv = parseKvLine(line);

    if (kv.cmd === '1') {
      if (kv.res === '1') {
        console.log('[Bemfa] 主题订阅确认成功');
      }
      return;
    }
    if (kv.cmd === '0') {
      return; // 心跳响应
    }

    if (kv.cmd === '2' && kv.topic && kv.msg !== undefined) {
      const topic = kv.topic.split('/')[0];
      const spec = DEFAULT_TOPIC_SPECS[topic];
      if (!spec) {
        console.log(`[Bemfa] 收到未配置主题消息: topic=${topic} msg=${kv.msg}`);
        return;
      }

      const { triggered, numericVal } = parseBemfaTrigger(kv.msg);
      if (!triggered) {
        return;
      }

      const nowMs = Date.now();
      const prevMs = lastTriggerByTopic.get(topic) || 0;
      if (nowMs - prevMs < dedupeMs) {
        console.log(`[Bemfa] 忽略 ${dedupeMs}ms 内重复触发: ${topic}`);
        return;
      }
      lastTriggerByTopic.set(topic, nowMs);

      const basePayload = spec.buildPayload({
        defaultMl: Number(defaultMl) || 100,
        numericVal,
      });
      const record = store.createRecord({
        recorded_at: formatLocalDateTime(),
        ...basePayload,
      });
      state.lastEventAt = new Date().toISOString();
      console.log(`[Bemfa] 小度语音入库成功: ${spec.label} (topic=${topic}, id=${record.id})`);

      // 延迟 1.5 秒用 /up 静默把云端开关复位为 off，方便下一次语音直接再次触发
      setTimeout(() => {
        if (socket && !socket.destroyed && state.connected) {
          socket.write(`cmd=2&uid=${cleanUid}&topic=${topic}/up&msg=off\r\n`);
        }
      }, 1500);
    }
  }

  function connect() {
    if (stopped) return;
    clearTimers();

    socket = net.createConnection({ host, port });
    socket.setEncoding('utf8');

    socket.on('connect', () => {
      state.connected = true;
      buffer = '';
      console.log(`[Bemfa] 已连接到 ${host}:${port}，正在订阅 ${topicList.length} 个主题...`);

      // 逐个订阅主题，即使控制台只建了其中几个主题，已建的主题也能独立订阅成功
      for (const topic of topicList) {
        socket.write(`cmd=1&uid=${cleanUid}&topic=${topic}\r\n`);
      }

      heartbeatTimer = setInterval(() => {
        if (socket && !socket.destroyed) {
          socket.write('ping\r\n');
        }
      }, heartbeatMs);
    });

    socket.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });

    socket.on('error', (err) => {
      console.error(`[Bemfa] 连接错误: ${err.message}`);
    });

    socket.on('close', () => {
      state.connected = false;
      clearTimers();
      if (!stopped) {
        console.log(`[Bemfa] 连接断开，${Math.round(reconnectMs / 1000)} 秒后重连...`);
        reconnectTimer = setTimeout(connect, reconnectMs);
      }
    });
  }

  return {
    start() {
      stopped = false;
      connect();
    },
    stop() {
      stopped = true;
      clearTimers();
      if (socket && !socket.destroyed) {
        socket.destroy();
      }
      state.connected = false;
    },
    getStatus: () => ({ ...state }),
  };
}

module.exports = {
  createBemfaClient,
  parseBemfaTrigger,
  parseKvLine,
  DEFAULT_TOPIC_SPECS,
};
