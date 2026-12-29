const net = require('node:net');
const { formatLocalDateTime } = require('./db');

/**
 * 把 002 灯泡亮度值 / 控制数值换算为奶量（ml）：
 *   - 1 ~ 25   → 乘以 10（支持 110~250ml，例如 12→120ml、15→150ml、18→180ml；6→60ml、9→90ml）
 *   - 26 ~ 100 → 直接按毫升记（例如 60→60ml、80→80ml、90→90ml、100→100ml）
 *   - > 100    → 直接按毫升记（兼容控制台直接发送 on#120）
 *   - 无数值    → 使用默认奶量 defaultMl
 */
function resolveMilkMl(numericVal, defaultMl = 100) {
  const n = Number(numericVal);
  if (!Number.isFinite(n) || n <= 0) {
    return Number(defaultMl) || 100;
  }
  const rounded = Math.round(n);
  if (rounded <= 25) {
    return rounded * 10;
  }
  return Math.min(rounded, 500);
}

const ACTION_SPECS = {
  poop: {
    defaultTopic: 'poop006',
    label: '大便',
    exactAliases: ['poop', 'poop006'],
    keywords: ['大便', '拉屎', '便便', '拉臭臭', '臭臭'],
    buildPayload: () => ({ type: 'poop', diaper_detail: null, note: '小度语音(巴法云)' }),
  },
  pee: {
    defaultTopic: 'pee006',
    label: '小便',
    exactAliases: ['pee', 'pee006'],
    keywords: ['小便', '尿尿', '嘘嘘', '拉尿'],
    buildPayload: () => ({ type: 'pee', diaper_detail: '中', note: '小度语音(巴法云)' }),
  },
  ad: {
    defaultTopic: 'ad006',
    label: '维生素AD',
    exactAliases: ['ad', 'ad006'],
    keywords: ['维生素ad', '维ad', '吃ad', '伊可新'],
    buildPayload: () => ({
      type: 'supplement',
      supplement_type: 'ad',
      dosage: '1粒',
      note: '小度语音(巴法云)',
    }),
  },
  d3: {
    defaultTopic: 'd3006',
    label: '维生素D3',
    exactAliases: ['d3', 'd3006'],
    keywords: ['维生素d3', '维d3', '维生素d', '吃d3'],
    buildPayload: () => ({
      type: 'supplement',
      supplement_type: 'd3',
      dosage: '1粒',
      note: '小度语音(巴法云)',
    }),
  },
  probiotics: {
    defaultTopic: 'probiotics006',
    label: '益生菌',
    exactAliases: ['probiotics', 'probiotics006', 'probiotic', 'probiotic006'],
    keywords: ['益生菌', '吃益生菌'],
    buildPayload: () => ({
      type: 'supplement',
      supplement_type: 'probiotics',
      dosage: '5滴',
      note: '小度语音(巴法云)',
    }),
  },
  breast: {
    defaultTopic: 'breast006',
    label: '母乳亲喂',
    exactAliases: ['breast', 'breast006', 'breast_direct'],
    keywords: ['亲喂', '母乳亲喂'],
    buildPayload: () => ({
      type: 'feed',
      feed_method: 'breast_direct',
      note: '小度语音(巴法云)',
    }),
  },
  bottle: {
    defaultTopic: 'bottle006',
    label: '母乳瓶喂',
    exactAliases: ['bottle', 'bottle006', 'bottle002', 'breast_bottle'],
    keywords: ['瓶喂', '母乳瓶喂'],
    buildPayload: ({ defaultMl, numericVal }) => ({
      type: 'feed',
      feed_method: 'breast_bottle',
      amount_ml: resolveMilkMl(numericVal, defaultMl),
      note: '小度语音(巴法云)',
    }),
  },
  formula: {
    defaultTopic: 'formula006',
    label: '奶粉',
    exactAliases: ['formula', 'formula006', 'formula002'],
    keywords: ['奶粉', '配方奶', '喝奶粉'],
    buildPayload: ({ defaultMl, numericVal }) => ({
      type: 'feed',
      feed_method: 'formula',
      amount_ml: resolveMilkMl(numericVal, defaultMl),
      note: '小度语音(巴法云)',
    }),
  },
};

// 兼容旧导出名
const DEFAULT_TOPIC_SPECS = Object.fromEntries(
  Object.values(ACTION_SPECS).map((spec) => [spec.defaultTopic, spec])
);

function resolveActionKey(text) {
  const raw = String(text || '').trim().toLowerCase();
  if (!raw) return null;

  // 1. 精确匹配英文别名（如 poop006 / poop / ad006 / d3006）
  for (const [key, spec] of Object.entries(ACTION_SPECS)) {
    if (spec.exactAliases.includes(raw)) {
      return key;
    }
  }

  // 2. 去掉常见后缀（如 006 / 002 / 开关 / 灯泡）再精确匹配
  const stripped = raw.replace(/(006|002|009|开关|设备|灯泡|灯)$/g, '').trim();
  for (const [key, spec] of Object.entries(ACTION_SPECS)) {
    if (spec.exactAliases.includes(stripped)) {
      return key;
    }
  }

  // 3. 中文 / 长关键词包含匹配（例如昵称叫「宝宝拉屎」「宝宝喝奶粉」「吃维生素AD」）
  for (const [key, spec] of Object.entries(ACTION_SPECS)) {
    if (spec.keywords.some((kw) => raw.includes(kw))) {
      return key;
    }
  }

  return null;
}

/**
 * 解析手动配置的 BEMFA_TOPICS，支持三种写法：
 *   - action=topicId   例如 poop=515uSlfAG006,pee=Zi7vxDSCP006
 *   - topicId:action   例如 515uSlfAG006:poop,Zi7vxDSCP006:pee
 *   - plain topic      例如 poop006,pee006
 */
function parseTopicEntries(entries) {
  const map = new Map();
  if (!Array.isArray(entries)) return map;

  for (const rawEntry of entries) {
    const item = String(rawEntry || '').trim();
    if (!item) continue;

    if (item.includes('=')) {
      const idx = item.indexOf('=');
      const left = item.slice(0, idx).trim();
      const right = item.slice(idx + 1).trim();
      const leftAction = resolveActionKey(left);
      const rightAction = resolveActionKey(right);
      if (leftAction && right) {
        map.set(right, leftAction);
      } else if (rightAction && left) {
        map.set(left, rightAction);
      }
      continue;
    }

    if (item.includes(':')) {
      const idx = item.indexOf(':');
      const left = item.slice(0, idx).trim();
      const right = item.slice(idx + 1).trim();
      const leftAction = resolveActionKey(left);
      const rightAction = resolveActionKey(right);
      if (rightAction && left) {
        map.set(left, rightAction);
      } else if (leftAction && right) {
        map.set(right, leftAction);
      }
      continue;
    }

    const action = resolveActionKey(item);
    if (action) {
      map.set(item, action);
    }
  }
  return map;
}

/**
 * 自动调用巴法云官方 OpenAPI 拉取账号下全部 TCP 主题及其昵称，
 * 自动适配新版巴法云随机生成主题 ID（如 515uSlfAG006，昵称 poop006）的情况。
 * 巴法云协议类型：type=3 为 TCP 协议设备（type=1 是 MQTT，type=7 是 TCP V2）。
 */
async function discoverTopicsFromBemfa(uid, apiBaseUrl = 'https://apis.bemfa.com') {
  const base = apiBaseUrl.replace(/\/$/, '');
  const encodedUid = encodeURIComponent(uid);
  const endpoints = [
    `${base}/vb/api/v2/allTopic?openID=${encodedUid}&type=3`,
    `${base}/va/alltopic?uid=${encodedUid}&type=3`,
    `${base}/vb/api/v2/allTopic?openID=${encodedUid}&type=7`,
  ];

  let lastErr = null;
  for (const url of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const json = await res.json();
      if (!json || !Array.isArray(json.data) || json.data.length === 0) {
        lastErr = new Error(json?.message || json?.msg || 'empty data');
        continue;
      }

      const map = new Map();
      for (const item of json.data) {
        const topic = String(item.topic || '').trim();
        const name = String(item.name || item.nickname || item.title || '').trim();
        if (!topic) continue;
        const action = resolveActionKey(topic) || resolveActionKey(name);
        if (action) {
          map.set(topic, action);
        }
      }
      if (map.size > 0) {
        return map;
      }
      lastErr = new Error(`拉取到 ${json.data.length} 个主题，但昵称未匹配已知动作`);
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastErr) {
    throw lastErr;
  }
  return new Map();
}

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
 *   - 传统开关字符串：on / ON
 *   - 002 灯泡亮度字符串：on#80 / on#12 / on#90#255 / 80
 *   - 新版小度 JSON：{"on":true} / {"on":true,"brightness":80} / {"brightness":12}
 */
function parseBemfaTrigger(rawMsg) {
  const msg = String(rawMsg || '').trim();
  if (!msg) return { triggered: false, numericVal: null };

  // JSON 格式
  if (msg.startsWith('{')) {
    try {
      const obj = JSON.parse(msg);
      const isExplicitOff = obj.on === false || obj.on === 'false' || obj.on === 0;
      if (isExplicitOff) {
        return { triggered: false, numericVal: null };
      }
      const isOn = obj.on === true || obj.on === 'true' || obj.on === 1;
      const rawNum =
        obj.brightness !== undefined
          ? Number(obj.brightness)
          : obj.bri !== undefined
            ? Number(obj.bri)
            : obj.amount !== undefined
              ? Number(obj.amount)
              : obj.level !== undefined
                ? Number(obj.level)
                : null;
      const num = Number.isFinite(rawNum) && rawNum > 0 ? rawNum : null;
      // 兼容仅发 {"brightness": 80}（不带 on 字段）的调光指令
      if (isOn || num !== null) {
        return { triggered: true, numericVal: num };
      }
      return { triggered: false, numericVal: null };
    } catch {
      return { triggered: false, numericVal: null };
    }
  }

  // 文本格式：on / on#80 / on#80#255 / 纯正整数 80
  const lower = msg.toLowerCase();
  if (lower === 'on' || lower.startsWith('on#')) {
    const parts = lower.split('#');
    const num = parts[1] && /^\d+$/.test(parts[1]) && Number(parts[1]) > 0 ? Number(parts[1]) : null;
    return { triggered: true, numericVal: num };
  }
  if (/^\d+$/.test(lower)) {
    const num = Number(lower);
    if (num > 0) {
      return { triggered: true, numericVal: num };
    }
  }

  return { triggered: false, numericVal: null };
}

function createBemfaClient({
  store,
  uid = '',
  host = 'tcp.bemfa.com',
  port = 8344,
  topics = null,
  apiBaseUrl = 'https://apis.bemfa.com',
  autoDiscover = null,
  defaultMl = 100,
  heartbeatMs = 30000,
  reconnectMs = 5000,
  dedupeMs = 5000,
} = {}) {
  const cleanUid = String(uid || '').trim();
  const explicitMap = parseTopicEntries(topics);
  const fallbackMap = new Map(
    Object.entries(ACTION_SPECS).map(([actionKey, spec]) => [spec.defaultTopic, actionKey])
  );
  let activeTopicMap = explicitMap.size > 0 ? explicitMap : new Map(fallbackMap);

  // 默认：未手动指定 BEMFA_TOPICS 且连接的是真实巴法云域名时，自动拉取主题列表
  const isLocalHost = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const shouldAutoDiscover =
    autoDiscover !== null ? Boolean(autoDiscover) : explicitMap.size === 0 && !isLocalHost;

  const state = {
    enabled: Boolean(cleanUid),
    connected: false,
    subscribed: false,
    discovered: false,
    host,
    port,
    topics: [...activeTopicMap.keys()],
    topicMap: Object.fromEntries(
      [...activeTopicMap.entries()].map(([t, actionKey]) => [t, ACTION_SPECS[actionKey].label])
    ),
    lastEventAt: null,
    lastError: null,
  };

  function syncStateTopics() {
    state.topics = [...activeTopicMap.keys()];
    state.topicMap = Object.fromEntries(
      [...activeTopicMap.entries()].map(([t, actionKey]) => [t, ACTION_SPECS[actionKey].label])
    );
  }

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
        state.subscribed = true;
        state.lastError = null;
        console.log(`[Bemfa] 主题订阅确认成功 (${activeTopicMap.size} 个主题)`);
      } else {
        state.subscribed = false;
        state.lastError = `订阅失败: ${line}`;
        console.error(`[Bemfa] 主题订阅失败: ${line}`);
      }
      return;
    }
    if (kv.cmd === '0') {
      return; // 心跳响应
    }

    if (kv.cmd === '2' && kv.topic && kv.msg !== undefined) {
      const topic = kv.topic.split('/')[0];
      const actionKey = activeTopicMap.get(topic) || resolveActionKey(topic);
      const spec = actionKey ? ACTION_SPECS[actionKey] : null;
      if (!spec) {
        console.log(`[Bemfa] 收到未配置主题消息: topic=${topic} msg=${kv.msg}`);
        return;
      }

      const { triggered, numericVal } = parseBemfaTrigger(kv.msg);
      if (!triggered) {
        return;
      }

      const nowMs = Date.now();
      const prev = lastTriggerByTopic.get(topic);
      const basePayload = spec.buildPayload({
        defaultMl: Number(defaultMl) || 100,
        numericVal,
      });

      if (prev && nowMs - prev.time < dedupeMs) {
        // 如果小度紧接着发了第二条带精确亮度的消息（如先 on 再 on#12），直接更新刚刚那条记录的奶量
        if (!prev.hasExplicitAmount && numericVal !== null && basePayload.amount_ml) {
          store.updateRecord(prev.recordId, {
            recorded_at: prev.recordedAt,
            ...basePayload,
          });
          prev.hasExplicitAmount = true;
          state.lastEventAt = new Date().toISOString();
          console.log(
            `[Bemfa] 更新精确奶量: ${spec.label} ${basePayload.amount_ml}ml (topic=${topic}, id=${prev.recordId})`
          );
          return;
        }
        console.log(`[Bemfa] 忽略 ${dedupeMs}ms 内重复触发: ${topic}`);
        return;
      }

      const recordedAt = formatLocalDateTime();
      const record = store.createRecord({
        recorded_at: recordedAt,
        ...basePayload,
      });
      lastTriggerByTopic.set(topic, {
        time: nowMs,
        recordId: record.id,
        recordedAt,
        hasExplicitAmount: numericVal !== null,
      });
      state.lastEventAt = new Date().toISOString();
      const extra = basePayload.amount_ml ? ` ${basePayload.amount_ml}ml` : '';
      console.log(`[Bemfa] 小度语音入库成功: ${spec.label}${extra} (topic=${topic}, id=${record.id})`);

      // 延迟 1.5 秒用 /up 静默复位云端状态：
      //   - 002 灯泡保持“已开灯”(on#1)，避免小度因灯处于关闭状态而拒绝直接调亮度
      //   - 006 开关复位为 off，方便下一次语音“打开”直接再次触发
      const resetMsg = topic.endsWith('002') ? 'on#1' : 'off';
      setTimeout(() => {
        if (socket && !socket.destroyed && state.connected) {
          socket.write(`cmd=2&uid=${cleanUid}&topic=${topic}/up&msg=${resetMsg}\r\n`);
        }
      }, 1500);
    }
  }

  async function refreshTopicsIfNeeded() {
    if (!shouldAutoDiscover) return;
    try {
      const discovered = await discoverTopicsFromBemfa(cleanUid, apiBaseUrl);
      if (discovered.size > 0) {
        activeTopicMap = discovered;
        state.discovered = true;
        state.lastError = null;
        syncStateTopics();
        console.log(
          `[Bemfa] 已自动识别 ${discovered.size} 个巴法云设备:`,
          JSON.stringify(state.topicMap)
        );
      } else {
        console.log('[Bemfa] 自动拉取未匹配到已知昵称，回退使用默认主题名');
      }
    } catch (err) {
      state.lastError = `自动拉取主题失败: ${err.message}`;
      console.error(`[Bemfa] 自动拉取主题列表失败，将使用默认主题: ${err.message}`);
    }
  }

  async function connect() {
    if (stopped) return;
    clearTimers();

    await refreshTopicsIfNeeded();
    if (stopped) return;

    const topicList = [...activeTopicMap.keys()];
    socket = net.createConnection({ host, port });
    socket.setEncoding('utf8');

    socket.on('connect', () => {
      state.connected = true;
      state.subscribed = false;
      buffer = '';
      console.log(`[Bemfa] 已连接到 ${host}:${port}，正在订阅 ${topicList.length} 个主题...`);

      // 巴法云官方多主题订阅协议：逗号拼接订阅，每条 cmd=1 最多 8 个主题
      for (let i = 0; i < topicList.length; i += 8) {
        const batch = topicList.slice(i, i + 8);
        socket.write(`cmd=1&uid=${cleanUid}&topic=${batch.join(',')}\r\n`);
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
      state.lastError = err.message;
      console.error(`[Bemfa] 连接错误: ${err.message}`);
    });

    socket.on('close', () => {
      state.connected = false;
      state.subscribed = false;
      clearTimers();
      if (!stopped) {
        console.log(`[Bemfa] 连接断开，${Math.round(reconnectMs / 1000)} 秒后重连...`);
        reconnectTimer = setTimeout(() => {
          connect();
        }, reconnectMs);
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
      state.subscribed = false;
    },
    getStatus: () => ({ ...state }),
  };
}

module.exports = {
  createBemfaClient,
  discoverTopicsFromBemfa,
  parseTopicEntries,
  resolveActionKey,
  resolveMilkMl,
  parseBemfaTrigger,
  parseKvLine,
  ACTION_SPECS,
  DEFAULT_TOPIC_SPECS,
};
