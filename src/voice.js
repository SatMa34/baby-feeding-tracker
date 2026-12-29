const { formatLocalDate, formatLocalDateTime, computeDailySummary } = require('./db');

const CN_DIGITS = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  俩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseChineseInt(str) {
  if (!str) return NaN;
  if (/^\d+$/.test(str)) return Number(str);

  let total = 0;
  let current = 0;
  let hasDigit = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch in CN_DIGITS) {
      current = CN_DIGITS[ch];
      hasDigit = true;
    } else if (ch === '十') {
      total += (current === 0 && !hasDigit ? 1 : current) * 10;
      current = 0;
      hasDigit = true;
    } else if (ch === '百') {
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
      hasDigit = true;
    } else {
      return NaN;
    }
  }
  total += current;
  return hasDigit ? total : NaN;
}

function normalizeChineseNumbers(input) {
  // 先处理带小数点的中文数字（如 三十六点七 -> 36.7）
  let text = String(input || '').replace(
    /([零〇一二两三四五六七八九十百]+)点([零〇一二三四五六七八九]+)/g,
    (_, intPart, decPart) => {
      const iVal = parseChineseInt(intPart);
      if (Number.isNaN(iVal)) return _;
      const dDigits = [...decPart]
        .map((c) => (c in CN_DIGITS ? String(CN_DIGITS[c]) : c))
        .join('');
      return `${iVal}.${dDigits}`;
    }
  );

  // 再处理纯中文整数（如 一百二十 -> 120，十五 -> 15，九十 -> 90）
  text = text.replace(/[零〇一二两三四五六七八九十百]+/g, (match) => {
    // 跳过“一下”“一点”“一次”等非数量常见词
    if (match === '一') return '1';
    const val = parseChineseInt(match);
    return Number.isNaN(val) ? match : String(val);
  });

  return text;
}

function extractRecordedAt(text, now = new Date()) {
  // 相对时间：10分钟前 / 半小时前 / 1小时前
  const minAgo = text.match(/(\d+)\s*分钟前/);
  if (minAgo) {
    return formatLocalDateTime(new Date(now.getTime() - Number(minAgo[1]) * 60000));
  }
  if (/半小时前|半个小时前/.test(text)) {
    return formatLocalDateTime(new Date(now.getTime() - 30 * 60000));
  }
  const hourAgo = text.match(/(\d+)\s*(?:个)?小时前/);
  if (hourAgo) {
    return formatLocalDateTime(new Date(now.getTime() - Number(hourAgo[1]) * 3600000));
  }

  // 当天具体时间：上午9点半 / 下午3点20 / 15点10分 / 15:20
  const explicit = text.match(/(凌晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})\s*(?:点|:|：)\s*(半|\d{1,2})?\s*分?/);
  if (explicit) {
    const period = explicit[1] || '';
    let hour = Number(explicit[2]);
    let minute = 0;
    if (explicit[3] === '半') minute = 30;
    else if (explicit[3]) minute = Number(explicit[3]);

    if ((period === '下午' || period === '晚上') && hour >= 1 && hour <= 11) {
      hour += 12;
    } else if (period === '中午' && hour >= 1 && hour <= 10) {
      hour += 12;
    } else if (period === '凌晨' && hour === 12) {
      hour = 0;
    }

    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
      return formatLocalDateTime(dt);
    }
  }

  return formatLocalDateTime(now);
}

function getTempStatusLabel(temp) {
  if (temp < 36.0) return '偏低';
  if (temp <= 37.3) return '正常';
  if (temp <= 38.0) return '低热，注意观察';
  return '发热，请密切关注并及时就医';
}

/**
 * 解析一句中文语音/文本指令
 * 返回：
 *   - { action: 'query', queryType: 'last_feed' | 'daily_summary' }
 *   - { action: 'record', payload: {...} }
 *   - { action: 'unknown', message: '...' }
 */
function parseVoiceText(rawText, now = new Date()) {
  const original = String(rawText || '').trim();
  if (!original) {
    return {
      action: 'unknown',
      message: '没有听清楚，你可以说：宝宝拉屎了、尿尿了、喝了120毫升奶粉、体温36.7度、或吃了维生素AD。',
    };
  }

  const text = normalizeChineseNumbers(original);
  const lower = text.toLowerCase();

  // 1. 查询类语音
  if (/上次.*(吃|喝|喂).{0,2}奶|多久没(吃|喝|喂)|距离上次|什么时候(吃|喝|喂).{0,2}奶/.test(text)) {
    return { action: 'query', queryType: 'last_feed' };
  }
  if (/(今天|今日).*(多少奶|喝了多少|吃了多少|喂了多少|汇总|总结|情况|几次|怎么样)/.test(text)) {
    return { action: 'query', queryType: 'daily_summary' };
  }

  const recorded_at = extractRecordedAt(text, now);

  // 2. 营养补剂：维生素AD / 维生素D3 / 益生菌
  const isProbiotics = /益生菌/.test(text);
  const isD3 = /维生素\s*d\s*3|维\s*d\s*3|\bd\s*3\b|维\s*d|\bvd\b/i.test(lower);
  const isAD = /维生素\s*a\s*d|维\s*a\s*d|\ba\s*d\b|伊可新/i.test(lower);

  if (isProbiotics || isD3 || isAD) {
    const supplement_type = isProbiotics ? 'probiotics' : isD3 ? 'd3' : 'ad';
    const dosageMatch = text.match(/(半|\d+)\s*(粒|颗|滴|袋|包|ml|毫升)/i);
    let dosage = null;
    if (dosageMatch) {
      dosage = `${dosageMatch[1]}${dosageMatch[2]}`;
    } else if (supplement_type === 'probiotics') {
      dosage = '5滴';
    } else {
      dosage = '1粒';
    }
    return {
      action: 'record',
      payload: {
        type: 'supplement',
        recorded_at,
        supplement_type,
        dosage,
        note: '',
      },
    };
  }

  // 3. 体温记录
  const hasTempKeyword = /体温|量温|测温|发烧|耳温|腋温|额温/.test(text);
  const tempNumMatch = text.match(/(3[4-9]|4[0-3])(?:\.(\d))?\s*(?:度|℃|°c|c)?/i);
  if (hasTempKeyword || (tempNumMatch && /度|℃|°c/i.test(text))) {
    if (!tempNumMatch) {
      return {
        action: 'unknown',
        message: '请说出具体体温数值，比如：宝宝体温36.7度。',
      };
    }
    const temperature = Number(`${tempNumMatch[1]}${tempNumMatch[2] ? '.' + tempNumMatch[2] : ''}`);
    let temp_site = null;
    if (/耳温/.test(text)) temp_site = '耳温';
    else if (/腋温|腋下/.test(text)) temp_site = '腋温';
    else if (/额温|额头/.test(text)) temp_site = '额温';

    return {
      action: 'record',
      payload: {
        type: 'temp',
        recorded_at,
        temperature,
        temp_site,
        note: '',
      },
    };
  }

  // 4. 大便记录
  if (/拉屎|大便|拉臭|臭臭|粑粑|便便|拉稀|拉肚子|拉大便/.test(text)) {
    let diaper_detail = '金黄糊状';
    if (/奶瓣/.test(text)) diaper_detail = '带奶瓣';
    else if (/偏稀|拉稀|拉肚子|很稀|水样/.test(text)) diaper_detail = '偏稀';
    else if (/偏干|干|便秘|硬/.test(text)) diaper_detail = '偏干';
    else if (/偏绿|绿色|发绿/.test(text)) diaper_detail = '偏绿';
    else if (!/金黄|糊状/.test(text)) diaper_detail = null;

    return {
      action: 'record',
      payload: {
        type: 'poop',
        recorded_at,
        diaper_detail,
        note: '',
      },
    };
  }

  // 5. 小便记录
  if (/尿尿|小便|嘘嘘|拉尿|撒尿|尿了|尿布湿|尿不湿|换尿布/.test(text)) {
    let diaper_detail = '中';
    if (/尿量多|很多|好多|满|大泡/.test(text)) diaper_detail = '多';
    else if (/尿量少|一点|少/.test(text)) diaper_detail = '少';

    return {
      action: 'record',
      payload: {
        type: 'pee',
        recorded_at,
        diaper_detail,
        note: '',
      },
    };
  }

  // 6. 吃奶记录（母乳亲喂 / 母乳瓶喂 / 奶粉）
  const bareDrinkMatch = text.match(/(?:喝了|喂了|吃了|喝|喂)\s*(\d{2,3})(?!\s*(?:分钟|分|点|小时|度|℃|粒|颗|滴|袋|包))/);
  const hasFeedKeyword =
    /吃奶|喝奶|喂奶|奶粉|配方奶|母乳|亲喂|瓶喂|毫升|ml/i.test(text) ||
    (bareDrinkMatch && Number(bareDrinkMatch[1]) >= 20 && Number(bareDrinkMatch[1]) <= 350);
  if (hasFeedKeyword) {
    let feed_method = 'formula';
    if (/母乳瓶喂|瓶喂母乳|瓶喂|吸出.*母乳|挤.*母乳/.test(text)) {
      feed_method = 'breast_bottle';
    } else if (/亲喂|母乳/.test(text) && !/瓶/.test(text)) {
      feed_method = 'breast_direct';
    } else if (/奶粉|配方奶/.test(text)) {
      feed_method = 'formula';
    }

    const mlMatch =
      text.match(/(\d{1,3})\s*(?:毫升|ml|mL)/i) ||
      text.match(/(?:喝了|吃了|喂了|奶量|喝|喂)\s*(\d{2,3})(?!\s*(?:分钟|分|点|小时|度|℃|粒|颗|滴|袋|包))/);
    const amount_ml = mlMatch ? Number(mlMatch[1]) : null;

    const durMatch = text.match(/(\d{1,3})\s*(?:分钟|分)(?!钟?前)/);
    const duration_min = durMatch ? Number(durMatch[1]) : null;

    let side = null;
    if (/双侧|两边/.test(text)) side = 'both';
    else if (/左侧|左边/.test(text)) side = 'left';
    else if (/右侧|右边/.test(text)) side = 'right';

    if ((feed_method === 'formula' || feed_method === 'breast_bottle') && amount_ml === null) {
      return {
        action: 'unknown',
        message: '请说出喝了多少毫升，比如：宝宝喝了100毫升奶粉，或母乳瓶喂90毫升。',
      };
    }

    return {
      action: 'record',
      payload: {
        type: 'feed',
        recorded_at,
        feed_method,
        amount_ml,
        duration_min,
        side,
        note: '',
      },
    };
  }

  return {
    action: 'unknown',
    message: '暂时没识别出记录内容，你可以说：宝宝拉屎了、宝宝尿尿了、喝了120毫升奶粉、体温36.7度、或吃了维生素AD。',
  };
}

function hasExplicitTime(text) {
  return /(\d+)\s*分钟前|半个?小时前|(\d+)\s*(?:个)?小时前|(?:凌晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}\s*(?:点|:|：)/.test(
    normalizeChineseNumbers(text)
  );
}

function formatShortRecordLabel(created) {
  if (created.type === 'poop') {
    return `大便一次${created.diaper_detail ? `（${created.diaper_detail}）` : ''}`;
  }
  if (created.type === 'pee') {
    return '小便一次';
  }
  if (created.type === 'temp') {
    return `体温${Number(created.temperature).toFixed(1)}度（${getTempStatusLabel(created.temperature)}）`;
  }
  if (created.type === 'supplement') {
    const names = { ad: '维生素AD', d3: '维生素D3', probiotics: '益生菌' };
    return `${names[created.supplement_type] || '营养补剂'}${created.dosage || ''}`;
  }
  if (created.type === 'feed') {
    const methodMap = { breast_direct: '母乳亲喂', breast_bottle: '母乳瓶喂', formula: '奶粉' };
    const m = methodMap[created.feed_method] || '吃奶';
    const qty = created.amount_ml ? `${created.amount_ml}毫升` : created.duration_min ? `${created.duration_min}分钟` : '';
    return `${m}${qty}`;
  }
  return '记录一条';
}

function executeVoiceCommand(store, rawText, now = new Date()) {
  const original = String(rawText || '').trim();

  // 支持一句话连续说多件事（如“刚才喝了95毫升奶粉，还拉屎了，顺便吃了AD”）
  const clauses = original
    .split(/[，,。；;、\n]+|然后|顺便|还有|而且|并且|同时|以及/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (clauses.length >= 2) {
    const sharedTime = extractRecordedAt(normalizeChineseNumbers(original), now);
    const multiPayloads = [];
    for (const clause of clauses) {
      const p = parseVoiceText(clause, now);
      if (p.action === 'record') {
        multiPayloads.push({
          ...p.payload,
          recorded_at: hasExplicitTime(clause) ? p.payload.recorded_at : sharedTime,
        });
      }
    }
    if (multiPayloads.length >= 2) {
      const createdList = multiPayloads.map((payload) => store.createRecord(payload));
      const labels = createdList.map(formatShortRecordLabel);
      return {
        ok: true,
        action: 'record',
        record: createdList[0],
        records: createdList,
        speech: `好的，已记录${createdList.length}条：${labels.join('、')}。`,
      };
    }
  }

  const parsed = parseVoiceText(original, now);

  if (parsed.action === 'unknown') {
    return { ok: false, action: 'unknown', speech: parsed.message };
  }

  if (parsed.action === 'query') {
    if (parsed.queryType === 'last_feed') {
      const latest = store.getLatestByType('feed');
      if (!latest) {
        return { ok: true, action: 'query', speech: '目前还没有宝宝的吃奶记录。' };
      }
      const timeStr = String(latest.recorded_at || '').slice(11, 16);
      const methodMap = { breast_direct: '母乳亲喂', breast_bottle: '母乳瓶喂', formula: '奶粉' };
      const method = methodMap[latest.feed_method] || '吃奶';
      const detail = latest.amount_ml ? `${latest.amount_ml}毫升` : latest.duration_min ? `${latest.duration_min}分钟` : '';
      return {
        ok: true,
        action: 'query',
        speech: `宝宝上次是在${timeStr}进行的${method}${detail}。`,
      };
    }

    const today = formatLocalDate(now);
    const list = store.listRecords({ date: today });
    const s = computeDailySummary(list);
    const sup = s.supplements || {};
    const supNames = [];
    if (sup.ad) supNames.push('维生素AD');
    if (sup.d3) supNames.push('维生素D3');
    if (sup.probiotics) supNames.push('益生菌');
    const supText = supNames.length ? `已吃${supNames.join('和')}` : '暂未记录补剂';
    const tempText = s.latest_temp ? `，最新体温${Number(s.latest_temp.temperature).toFixed(1)}度` : '';

    return {
      ok: true,
      action: 'query',
      speech: `宝宝今天共吃奶${s.feed_count}次，总奶量${s.total_milk_ml}毫升；小便${s.pee_count}次，大便${s.poop_count}次；${supText}${tempText}。`,
    };
  }

  const created = store.createRecord(parsed.payload);
  const datePart = String(created.recorded_at).slice(0, 10);
  const timeStr = String(created.recorded_at).slice(11, 16);
  const todaySummary = computeDailySummary(store.listRecords({ date: datePart }));

  let speech = '';
  if (created.type === 'poop') {
    speech = `好的，已记录${timeStr}宝宝大便一次${created.diaper_detail ? `（${created.diaper_detail}）` : ''}。今天共大便${todaySummary.poop_count}次。`;
  } else if (created.type === 'pee') {
    speech = `好的，已记录${timeStr}宝宝小便一次。今天共小便${todaySummary.pee_count}次。`;
  } else if (created.type === 'temp') {
    const st = getTempStatusLabel(created.temperature);
    speech = `好的，已记录${timeStr}宝宝体温${Number(created.temperature).toFixed(1)}度，状态${st}。`;
  } else if (created.type === 'supplement') {
    const names = { ad: '维生素AD', d3: '维生素D3', probiotics: '益生菌' };
    const name = names[created.supplement_type] || '营养补剂';
    speech = `好的，已打卡${timeStr}喂服${name}${created.dosage ? created.dosage : ''}。`;
  } else if (created.type === 'feed') {
    const methodMap = { breast_direct: '母乳亲喂', breast_bottle: '母乳瓶喂', formula: '奶粉' };
    const m = methodMap[created.feed_method] || '吃奶';
    const qty = created.amount_ml ? `${created.amount_ml}毫升` : created.duration_min ? `${created.duration_min}分钟` : '';
    speech = `好的，已记录${timeStr}${m}${qty}。今天累计吃奶${todaySummary.feed_count}次，总奶量${todaySummary.total_milk_ml}毫升。`;
  }

  return {
    ok: true,
    action: 'record',
    record: created,
    speech,
  };
}

/**
 * 构建百度小度 DuerOS v2.0 标准响应格式（完全对齐官方 bot-sdk-node.js Response.js）
 */
function buildDuerosResponse(speechText, shouldEndSession = true) {
  const text = String(speechText || '');
  const end = Boolean(shouldEndSession);
  return {
    version: '2.0',
    context: {},
    session: { attributes: {} },
    response: {
      directives: [],
      shouldEndSession: end,
      card: text ? { type: 'txt', content: text } : null,
      outputSpeech: text
        ? {
            type: 'PlainText',
            text,
          }
        : null,
      reprompt: end
        ? null
        : {
            outputSpeech: {
              type: 'PlainText',
              text: '你可以说宝宝拉屎了、宝宝尿尿了、或者喝了100毫升奶粉。',
            },
          },
      needDetermine: false,
      expectSpeech: !end,
      fallBack: false,
    },
  };
}

module.exports = {
  parseVoiceText,
  executeVoiceCommand,
  buildDuerosResponse,
  normalizeChineseNumbers,
};
