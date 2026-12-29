(() => {
  const FEED_LABELS = {
    breast_direct: '母乳亲喂',
    breast_bottle: '母乳瓶喂',
    formula: '奶粉',
  };

  const SIDE_LABELS = {
    left: '左侧',
    right: '右侧',
    both: '双侧',
  };

  const SUPPLEMENT_META = {
    ad: { label: '维生素AD', short: 'AD', icon: '💊', defaultDosage: '1粒' },
    d3: { label: '维生素D3', short: 'D3', icon: '☀️', defaultDosage: '1粒' },
    probiotics: { label: '益生菌', short: '益生菌', icon: '🦠', defaultDosage: '5滴' },
  };

  const TYPE_META = {
    feed: { title: '记录吃奶', editTitle: '编辑吃奶记录', icon: '🍼', badgeClass: 'badge-feed' },
    pee: { title: '记录小便', editTitle: '编辑小便记录', icon: '💧', badgeClass: 'badge-pee' },
    poop: { title: '记录大便', editTitle: '编辑大便记录', icon: '💩', badgeClass: 'badge-poop' },
    temp: { title: '记录体温', editTitle: '编辑体温记录', icon: '🌡️', badgeClass: 'badge-temp' },
    supplement: {
      title: '记录营养补剂',
      editTitle: '编辑补剂记录',
      icon: '💊',
      badgeClass: 'badge-supp',
    },
  };

  const NOTE_SUGGESTIONS = {
    feed: ['拍嗝顺利', '轻微吐奶', '吃着睡着了', '状态很好'],
    pee: ['尿布较满', '刚换尿布'],
    poop: ['量较多', '量较少', '精神很好'],
    temp: ['熟睡测量', '醒着测量', '物理降温后'],
    supplement: ['随奶喂服', '直接滴服', '温水冲服', '吐出少许'],
  };

  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const state = {
    selectedDate: getTodayStr(),
    activeTab: 'timeline',
    activeFilter: 'all',
    profile: { baby_name: '小宝贝', birth_date: '' },
    records: [],
    summary: null,
    latestFeed: null,
    latestTemp: null,
    stats: null,
    form: {
      feedMethod: localStorage.getItem('lastFeedMethod') || 'formula',
      side: '',
      peeDetail: '中',
      poopDetail: '',
      tempSite: localStorage.getItem('lastTempSite') || '耳温',
      supplementType: 'ad',
    },
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function getTodayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatDateTimeInput(date = new Date()) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(
      date.getHours()
    )}:${pad2(date.getMinutes())}`;
  }

  function addDays(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }

  function parseLocalDateTime(str) {
    if (!str) return null;
    const [datePart, timePart] = str.split('T');
    if (!datePart || !timePart) return null;
    const [y, m, d] = datePart.split('-').map(Number);
    const [hh, mm] = timePart.split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm, 0, 0);
  }

  function getTempStatus(temp) {
    if (temp === null || temp === undefined || Number.isNaN(Number(temp))) {
      return { text: '--', cls: 'temp-normal' };
    }
    const t = Number(temp);
    if (t < 36.0) return { text: '偏低', cls: 'temp-cool' };
    if (t <= 37.3) return { text: '正常', cls: 'temp-normal' };
    if (t <= 38.0) return { text: '低热', cls: 'temp-low' };
    return { text: '发热', cls: 'temp-high' };
  }

  function escapeHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  async function apiFetch(url, options = {}) {
    const resp = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401 && data.authRequired) {
      $('authGate').classList.remove('hidden');
      throw new Error(data.error || '请先输入访问口令');
    }
    if (!resp.ok) {
      throw new Error(data.error || data.speech || `请求失败 (${resp.status})`);
    }
    return data;
  }

  // 主题模式（支持夜间护眼）
  function initTheme() {
    const saved = localStorage.getItem('babyTheme');
    if (saved === 'dark') {
      document.body.classList.add('dark');
      $('themeToggleBtn').textContent = '☀️';
    }
    $('themeToggleBtn').addEventListener('click', () => {
      const isDark = document.body.classList.toggle('dark');
      localStorage.setItem('babyTheme', isDark ? 'dark' : 'light');
      $('themeToggleBtn').textContent = isDark ? '☀️' : '🌙';
    });
  }

  // 宝宝月龄计算
  function formatBabyAge(birthDateStr) {
    if (!birthDateStr) return '2月龄 · 点击设置生日';
    const [by, bm, bd] = birthDateStr.split('-').map(Number);
    const today = new Date();
    const ty = today.getFullYear();
    const tm = today.getMonth() + 1;
    const td = today.getDate();

    let months = (ty - by) * 12 + (tm - bm);
    let days = td - bd;
    if (days < 0) {
      months -= 1;
      const prevMonthDays = new Date(ty, tm - 1, 0).getDate();
      days += prevMonthDays;
    }
    if (months < 0) return '点击修改出生日期';
    if (months === 0) return `出生第 ${Math.max(days, 1)} 天`;
    if (months >= 12) {
      const years = Math.floor(months / 12);
      const remM = months % 12;
      return `${years}岁${remM ? remM + '个月' : ''}${days ? days + '天' : ''}`;
    }
    return `${months}个月${days ? days + '天' : ''}`;
  }

  function renderProfile() {
    $('babyNameDisplay').textContent = state.profile.baby_name || '小宝贝';
    $('babyAgeDisplay').textContent = formatBabyAge(state.profile.birth_date);
  }

  // 顶部「距上次吃奶」计时器
  function renderLastFeedBanner() {
    const feed = state.latestFeed;
    if (!feed) {
      $('sinceLastFeed').textContent = '暂无吃奶记录';
      $('lastFeedDetail').textContent = '点击右上角或下方按钮开始记录宝宝的第一顿奶';
      return;
    }

    const dt = parseLocalDateTime(feed.recorded_at);
    const diffMs = Date.now() - (dt ? dt.getTime() : Date.now());
    const diffMin = Math.max(0, Math.floor(diffMs / 60000));
    const hours = Math.floor(diffMin / 60);
    const mins = diffMin % 60;

    if (diffMin < 1) {
      $('sinceLastFeed').textContent = '刚刚吃过';
    } else if (hours === 0) {
      $('sinceLastFeed').textContent = `${mins} 分钟前`;
    } else {
      $('sinceLastFeed').textContent = `${hours}小时 ${mins}分前`;
    }

    const timePart = (feed.recorded_at || '').slice(11, 16);
    const datePart = (feed.recorded_at || '').slice(0, 10);
    const dayTag = datePart === getTodayStr() ? '今天' : datePart.slice(5);
    const methodLabel = FEED_LABELS[feed.feed_method] || '吃奶';
    const pieces = [`上次: ${dayTag} ${timePart}`, methodLabel];
    if (feed.amount_ml !== null && feed.amount_ml !== undefined) {
      pieces.push(`${feed.amount_ml} ml`);
    }
    if (feed.duration_min) {
      pieces.push(`${feed.duration_min} 分钟`);
    }
    if (feed.side && SIDE_LABELS[feed.side]) {
      pieces.push(SIDE_LABELS[feed.side]);
    }
    $('lastFeedDetail').textContent = pieces.join(' · ');
  }

  // 日期显示
  function renderDateNav() {
    const today = getTodayStr();
    const yesterday = addDays(today, -1);
    const [y, m, d] = state.selectedDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const weekday = WEEKDAYS[dt.getDay()];

    let prefix = '';
    if (state.selectedDate === today) prefix = '今天 · ';
    else if (state.selectedDate === yesterday) prefix = '昨天 · ';

    $('dateDisplayText').textContent = `${prefix}${m}月${d}日 ${weekday}`;
    $('dateInput').value = state.selectedDate;
    $('todayBtn').classList.toggle('hidden', state.selectedDate === today);
  }

  // 当日统计卡片
  function renderSummary() {
    const s = state.summary;
    if (!s) return;

    $('sumMilkMl').textContent = s.total_milk_ml || 0;

    const bd = s.feed_breakdown;
    const parts = [];
    if (bd.breast_direct.count) parts.push(`亲喂${bd.breast_direct.count}`);
    if (bd.breast_bottle.count) parts.push(`瓶喂${bd.breast_bottle.count}`);
    if (bd.formula.count) parts.push(`奶粉${bd.formula.count}`);
    $('sumFeedSub').textContent = parts.length
      ? `共 ${s.feed_count} 次（${parts.join(' ')}）`
      : `共 ${s.feed_count} 次`;

    $('sumPeeCount').textContent = s.pee_count;
    $('sumPoopCount').textContent = s.poop_count;

    if (s.latest_temp) {
      const tVal = Number(s.latest_temp.temperature).toFixed(1);
      const st = getTempStatus(tVal);
      $('sumTempVal').innerHTML = `${tVal}<span class="stat-unit">°C</span>`;
      const maxStr =
        s.temp_count > 1 && s.max_temp !== null ? ` · 最高 ${Number(s.max_temp).toFixed(1)}°C` : '';
      $('sumTempSub').innerHTML = `<span class="temp-pill ${st.cls}">${st.text}</span>${maxStr}`;
    } else {
      $('sumTempVal').textContent = '--';
      $('sumTempSub').textContent = '当日未测';
    }

    // 更新营养补剂打卡条（维生素AD / 维生素D3 / 益生菌）
    const sup = s.supplements || { ad: 0, d3: 0, probiotics: 0, latest_by_type: {} };
    const supCards = [
      { key: 'ad', cardId: 'suppCardAd', statusId: 'suppStatusAd' },
      { key: 'd3', cardId: 'suppCardD3', statusId: 'suppStatusD3' },
      { key: 'probiotics', cardId: 'suppCardProbiotics', statusId: 'suppStatusProbiotics' },
    ];
    for (const item of supCards) {
      const count = sup[item.key] || 0;
      const latest = sup.latest_by_type?.[item.key];
      const cardEl = $(item.cardId);
      const statusEl = $(item.statusId);
      cardEl.classList.toggle('done', count > 0);
      if (count > 0 && latest) {
        const timeStr = String(latest.recorded_at || '').slice(11, 16);
        statusEl.textContent = count > 1 ? `✓ 已喂${count}次 · ${timeStr}` : `✓ ${timeStr} 已喂`;
      } else {
        statusEl.textContent = '+ 点击记录';
      }
    }
  }

  // 每日明细列表
  function renderRecordList() {
    const listEl = $('recordList');
    const items =
      state.activeFilter === 'all'
        ? state.records
        : state.records.filter((r) => r.type === state.activeFilter);

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">📝</div>
          <div>这一天还没有${state.activeFilter === 'all' ? '' : '该类'}记录</div>
        </div>
      `;
      return;
    }

    listEl.innerHTML = items
      .map((r) => {
        const meta = TYPE_META[r.type] || TYPE_META.feed;
        const timeStr = (r.recorded_at || '').slice(11, 16);
        let title = '';
        const pills = [];

        if (r.type === 'feed') {
          const methodName = FEED_LABELS[r.feed_method] || '吃奶';
          title = methodName;
          if (r.amount_ml !== null && r.amount_ml !== undefined) {
            title += ` ${r.amount_ml} ml`;
          }
          if (r.duration_min) pills.push(`${r.duration_min}分钟`);
          if (r.side && SIDE_LABELS[r.side]) pills.push(SIDE_LABELS[r.side]);
        } else if (r.type === 'pee') {
          title = '小便';
          if (r.diaper_detail) pills.push(`尿量：${r.diaper_detail}`);
        } else if (r.type === 'poop') {
          title = '大便';
          if (r.diaper_detail) pills.push(r.diaper_detail);
        } else if (r.type === 'temp') {
          const tStr = Number(r.temperature).toFixed(1);
          const st = getTempStatus(tStr);
          title = `体温 ${tStr}°C`;
          pills.push({ text: st.text, cls: `temp-pill ${st.cls}` });
          if (r.temp_site) pills.push(r.temp_site);
        } else if (r.type === 'supplement') {
          const sMeta = SUPPLEMENT_META[r.supplement_type] || { label: '营养补剂', icon: '💊' };
          title = sMeta.label;
          if (r.dosage) pills.push(r.dosage);
        }

        const badgeIcon =
          r.type === 'supplement' && SUPPLEMENT_META[r.supplement_type]
            ? SUPPLEMENT_META[r.supplement_type].icon
            : meta.icon;

        const pillHtml = pills
          .map((p) =>
            typeof p === 'string'
              ? `<span class="record-pill">${escapeHtml(p)}</span>`
              : `<span class="${p.cls}">${escapeHtml(p.text)}</span>`
          )
          .join('');

        const noteHtml = r.note ? `<div class="record-note">${escapeHtml(r.note)}</div>` : '';

        return `
          <div class="record-item" data-record-id="${r.id}">
            <div class="record-time-col">
              <div class="record-time">${escapeHtml(timeStr)}</div>
            </div>
            <div class="record-badge ${meta.badgeClass}">${badgeIcon}</div>
            <div class="record-main">
              <div class="record-title-row">
                <span class="record-title">${escapeHtml(title)}</span>
                ${pillHtml}
              </div>
              ${noteHtml}
            </div>
            <div class="record-edit-hint">›</div>
          </div>
        `;
      })
      .join('');
  }

  // 近7天趋势渲染
  function renderStats() {
    if (!state.stats) return;
    const { series, startDate, endDate } = state.stats;
    $('statsRangeLabel').textContent = `${startDate.slice(5)} ~ ${endDate.slice(5)}`;

    const maxMilk = Math.max(...series.map((d) => d.total_milk_ml || 0), 100);
    $('milkChart').innerHTML = series
      .map((d) => {
        const pct = d.total_milk_ml ? Math.max(Math.round((d.total_milk_ml / maxMilk) * 100), 6) : 0;
        const label = d.date === getTodayStr() ? '今天' : d.date.slice(5).replace('-', '/');
        return `
          <div class="chart-col">
            <div class="chart-val">${d.total_milk_ml || 0}</div>
            <div class="chart-bar-track">
              <div class="chart-bar-fill" style="height: ${pct}%"></div>
            </div>
            <div class="chart-label">${label}</div>
          </div>
        `;
      })
      .join('');

    const reversed = [...series].reverse();
    $('statsTableWrap').innerHTML = reversed
      .map((d) => {
        const dateLabel = d.date === getTodayStr() ? '今天' : d.date.slice(5);
        const tempTxt =
          d.max_temp !== null
            ? `🌡️ ${Number(d.min_temp).toFixed(1)}~${Number(d.max_temp).toFixed(1)}°C`
            : '🌡️ 未测';
        const sup = d.supplements || {};
        const supTags = [];
        if (sup.ad) supTags.push('AD');
        if (sup.d3) supTags.push('D3');
        if (sup.probiotics) supTags.push('益生菌');
        const supTxt = supTags.length ? `<span>💊 ${supTags.join('/')}</span>` : '';
        return `
          <div class="stats-day-row" data-jump-date="${d.date}">
            <div class="stats-day-date">${dateLabel}</div>
            <div class="stats-day-metrics">
              <span>🍼 ${d.feed_count}次</span>
              <span>💧 ${d.pee_count}次</span>
              <span>💩 ${d.poop_count}次</span>
              <span>${tempTxt}</span>
              ${supTxt}
            </div>
            <div class="stats-day-milk">${d.total_milk_ml} ml</div>
          </div>
        `;
      })
      .join('');
  }

  // 加载当日数据
  async function loadDayData() {
    renderDateNav();
    const data = await apiFetch(`/api/records?date=${encodeURIComponent(state.selectedDate)}`);
    state.records = data.records || [];
    state.summary = data.summary || null;
    state.latestFeed = data.latestFeed || null;
    state.latestTemp = data.latestTemp || null;
    renderLastFeedBanner();
    renderSummary();
    renderRecordList();
  }

  async function loadStatsData() {
    const data = await apiFetch(
      `/api/stats?days=7&endDate=${encodeURIComponent(state.selectedDate)}`
    );
    state.stats = data;
    renderStats();
  }

  async function loadProfile() {
    state.profile = await apiFetch('/api/profile');
    renderProfile();
  }

  // 生成每日喂养日报文本（方便发微信）
  function buildDailyReportText() {
    const s = state.summary;
    const name = state.profile.baby_name || '宝宝';
    if (!s) return '';

    const bd = s.feed_breakdown;
    const feedBreakdownParts = [];
    if (bd.breast_direct.count) {
      feedBreakdownParts.push(
        `母乳亲喂 ${bd.breast_direct.count} 次${bd.breast_direct.ml ? `(${bd.breast_direct.ml}ml)` : ''}`
      );
    }
    if (bd.breast_bottle.count) {
      feedBreakdownParts.push(`母乳瓶喂 ${bd.breast_bottle.count} 次(${bd.breast_bottle.ml}ml)`);
    }
    if (bd.formula.count) {
      feedBreakdownParts.push(`奶粉 ${bd.formula.count} 次(${bd.formula.ml}ml)`);
    }

    const lines = [
      `【${name} 喂养日报 ${state.selectedDate}】`,
      `🍼 吃奶：共 ${s.feed_count} 次，总奶量 ${s.total_milk_ml}ml${
        feedBreakdownParts.length ? `（${feedBreakdownParts.join('、')}）` : ''
      }`,
      `💧 小便：${s.pee_count} 次`,
      `💩 大便：${s.poop_count} 次`,
    ];

    if (s.latest_temp) {
      const st = getTempStatus(s.latest_temp.temperature);
      lines.push(
        `🌡️ 体温：最新 ${Number(s.latest_temp.temperature).toFixed(1)}°C（${st.text}）${
          s.temp_count > 1 ? `，最高 ${Number(s.max_temp).toFixed(1)}°C` : ''
        }`
      );
    } else {
      lines.push('🌡️ 体温：当日未测');
    }

    const sup = s.supplements || {};
    const supReportParts = [];
    if (sup.ad) supReportParts.push(`维生素AD ${sup.ad}次`);
    if (sup.d3) supReportParts.push(`维生素D3 ${sup.d3}次`);
    if (sup.probiotics) supReportParts.push(`益生菌 ${sup.probiotics}次`);
    lines.push(`💊 营养补剂：${supReportParts.length ? supReportParts.join('、') : '当日未记录'}`);

    if (state.records.length > 0) {
      lines.push('--- 当日明细 ---');
      const chronological = [...state.records].reverse();
      for (const r of chronological) {
        const t = (r.recorded_at || '').slice(11, 16);
        let detail = '';
        if (r.type === 'feed') {
          detail = `🍼 ${FEED_LABELS[r.feed_method] || '吃奶'}`;
          if (r.amount_ml !== null && r.amount_ml !== undefined) detail += ` ${r.amount_ml}ml`;
          if (r.duration_min) detail += ` ${r.duration_min}分钟`;
          if (r.side && SIDE_LABELS[r.side]) detail += `(${SIDE_LABELS[r.side]})`;
        } else if (r.type === 'pee') {
          detail = `💧 小便${r.diaper_detail ? `(${r.diaper_detail})` : ''}`;
        } else if (r.type === 'poop') {
          detail = `💩 大便${r.diaper_detail ? `(${r.diaper_detail})` : ''}`;
        } else if (r.type === 'temp') {
          detail = `🌡️ 体温 ${Number(r.temperature).toFixed(1)}°C${
            r.temp_site ? `(${r.temp_site})` : ''
          }`;
        } else if (r.type === 'supplement') {
          const sMeta = SUPPLEMENT_META[r.supplement_type] || { label: '营养补剂', icon: '💊' };
          detail = `${sMeta.icon} ${sMeta.label}${r.dosage ? ` ${r.dosage}` : ''}`;
        }
        if (r.note) detail += ` - ${r.note}`;
        lines.push(`${t} ${detail}`);
      }
    }

    return lines.join('\n');
  }

  async function copyText(text, successMsg = '已复制到剪贴板') {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch {
      showToast('复制失败，请手动长按复制');
    }
  }

  // ========== 弹窗表单逻辑 ==========
  function updateFeedMethodUI(method) {
    state.form.feedMethod = method;
    document.querySelectorAll('#feedMethodGroup .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.method === method);
    });
    const isDirect = method === 'breast_direct';
    $('directBreastWrap').classList.toggle('hidden', !isDirect);
    $('amountFieldLabel').textContent = isDirect ? '估计奶量 (ml，选填)' : '奶量 (ml)';
    $('amountMlInput').required = !isDirect;
  }

  function updateSideUI(side) {
    state.form.side = side;
    document.querySelectorAll('#sideGroup .seg-btn-sm').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.side === side);
    });
  }

  function updatePeeDetailUI(val) {
    state.form.peeDetail = val;
    document.querySelectorAll('#peeDetailGroup .seg-btn-sm').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.diaper === val);
    });
  }

  function updatePoopDetailUI(val) {
    state.form.poopDetail = val;
    document.querySelectorAll('#poopDetailGroup .chip-select').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.poop === val);
    });
  }

  function updateTempSiteUI(site) {
    state.form.tempSite = site;
    document.querySelectorAll('#tempSiteGroup .seg-btn-sm').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.site === site);
    });
  }

  function updateSupplementTypeUI(supp, updateDefaultDosage = false) {
    state.form.supplementType = supp;
    document.querySelectorAll('#supplementTypeGroup .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.supp === supp);
    });
    if (updateDefaultDosage) {
      const saved = localStorage.getItem(`lastDosage_${supp}`);
      $('dosageInput').value = saved || SUPPLEMENT_META[supp]?.defaultDosage || '1粒';
    }
  }

  function updateTempPreview() {
    const val = $('tempInput').value;
    const badge = $('tempStatusPreview');
    if (!val) {
      badge.textContent = '请输入';
      badge.className = 'temp-pill temp-normal';
      return;
    }
    const st = getTempStatus(val);
    badge.textContent = st.text;
    badge.className = `temp-pill ${st.cls}`;
  }

  function renderNoteChips(type) {
    const list = NOTE_SUGGESTIONS[type] || [];
    $('noteQuickChips').innerHTML = list
      .map((txt) => `<button type="button" class="chip" data-append-note="${txt}">${txt}</button>`)
      .join('');
  }

  function openRecordModal(type, existingRecord = null, preset = {}) {
    const meta = TYPE_META[type] || TYPE_META.feed;
    $('modalTitle').textContent = existingRecord ? meta.editTitle : meta.title;
    $('editingId').value = existingRecord ? String(existingRecord.id) : '';
    $('recordType').value = type;
    $('formError').classList.add('hidden');
    $('deleteRecordBtn').classList.toggle('hidden', !existingRecord);

    // 显示对应的字段区块
    $('feedFields').classList.toggle('hidden', type !== 'feed');
    $('peeFields').classList.toggle('hidden', type !== 'pee');
    $('poopFields').classList.toggle('hidden', type !== 'poop');
    $('tempFields').classList.toggle('hidden', type !== 'temp');
    $('supplementFields').classList.toggle('hidden', type !== 'supplement');

    // 默认时间：如果正在看今天则用当前时间，如果正在补录历史日期则用该日期 + 当前时分
    if (existingRecord) {
      $('recordedAtInput').value = existingRecord.recorded_at;
    } else {
      const now = new Date();
      const baseTime = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
      $('recordedAtInput').value = `${state.selectedDate}T${baseTime}`;
    }

    $('noteInput').value = existingRecord?.note || '';
    renderNoteChips(type);

    if (type === 'feed') {
      const defaultMethod = existingRecord?.feed_method || state.form.feedMethod || 'formula';
      updateFeedMethodUI(defaultMethod);
      const lastAmount = localStorage.getItem('lastMilkMl') || '100';
      if (existingRecord) {
        $('amountMlInput').value =
          existingRecord.amount_ml !== null && existingRecord.amount_ml !== undefined
            ? existingRecord.amount_ml
            : '';
        $('durationMinInput').value = existingRecord.duration_min ?? '';
        updateSideUI(existingRecord.side || '');
      } else {
        $('amountMlInput').value = defaultMethod === 'breast_direct' ? '' : lastAmount;
        $('durationMinInput').value = defaultMethod === 'breast_direct' ? '15' : '';
        updateSideUI('');
      }
    } else if (type === 'pee') {
      $('amountMlInput').required = false;
      updatePeeDetailUI(existingRecord ? existingRecord.diaper_detail || '' : '中');
    } else if (type === 'poop') {
      $('amountMlInput').required = false;
      updatePoopDetailUI(existingRecord ? existingRecord.diaper_detail || '' : '金黄糊状');
    } else if (type === 'temp') {
      $('amountMlInput').required = false;
      $('tempInput').value =
        existingRecord && existingRecord.temperature !== null
          ? Number(existingRecord.temperature).toFixed(1)
          : '36.6';
      updateTempSiteUI(existingRecord?.temp_site || state.form.tempSite || '耳温');
      updateTempPreview();
    } else if (type === 'supplement') {
      $('amountMlInput').required = false;
      const suppType = existingRecord?.supplement_type || preset.supplementType || 'ad';
      updateSupplementTypeUI(suppType, !existingRecord);
      if (existingRecord) {
        $('dosageInput').value = existingRecord.dosage || '';
      }
    }

    $('recordModal').classList.remove('hidden');
  }

  function closeRecordModal() {
    $('recordModal').classList.add('hidden');
  }

  async function handleRecordSubmit(e) {
    e.preventDefault();
    const errEl = $('formError');
    errEl.classList.add('hidden');

    const id = $('editingId').value;
    const type = $('recordType').value;
    const recorded_at = $('recordedAtInput').value;
    const note = $('noteInput').value.trim();

    const payload = { type, recorded_at, note };

    if (type === 'feed') {
      payload.feed_method = state.form.feedMethod;
      const mlRaw = $('amountMlInput').value.trim();
      if (mlRaw !== '') payload.amount_ml = Number(mlRaw);
      if (payload.feed_method === 'breast_direct') {
        const durRaw = $('durationMinInput').value.trim();
        if (durRaw !== '') payload.duration_min = Number(durRaw);
        if (state.form.side) payload.side = state.form.side;
      }
      localStorage.setItem('lastFeedMethod', payload.feed_method);
      if (payload.amount_ml) localStorage.setItem('lastMilkMl', String(payload.amount_ml));
    } else if (type === 'pee') {
      payload.diaper_detail = state.form.peeDetail || null;
    } else if (type === 'poop') {
      payload.diaper_detail = state.form.poopDetail || null;
    } else if (type === 'temp') {
      payload.temperature = $('tempInput').value.trim();
      payload.temp_site = state.form.tempSite || null;
      if (payload.temp_site) localStorage.setItem('lastTempSite', payload.temp_site);
    } else if (type === 'supplement') {
      payload.supplement_type = state.form.supplementType;
      payload.dosage = $('dosageInput').value.trim() || null;
      if (payload.dosage) {
        localStorage.setItem(`lastDosage_${payload.supplement_type}`, payload.dosage);
      }
    }

    const saveBtn = $('saveRecordBtn');
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中...';

    try {
      if (id) {
        await apiFetch(`/api/records/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast('记录已更新');
      } else {
        await apiFetch('/api/records', { method: 'POST', body: JSON.stringify(payload) });
        showToast('记录已保存');
      }

      // 如果记录的日期与当前视图不同，跳转到该日期
      const recDate = String(recorded_at).slice(0, 10);
      if (recDate && recDate !== state.selectedDate) {
        state.selectedDate = recDate;
      }

      closeRecordModal();
      await loadDayData();
      if (state.activeTab === 'stats') {
        await loadStatsData();
      }
    } catch (err) {
      errEl.textContent = err.message || '保存失败';
      errEl.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存记录';
    }
  }

  async function handleRecordDelete() {
    const id = $('editingId').value;
    if (!id) return;
    if (!window.confirm('确定要删除这条记录吗？')) return;
    try {
      await apiFetch(`/api/records/${id}`, { method: 'DELETE' });
      closeRecordModal();
      showToast('已删除');
      await loadDayData();
      if (state.activeTab === 'stats') {
        await loadStatsData();
      }
    } catch (err) {
      showToast(err.message || '删除失败');
    }
  }

  async function openToolsModal() {
    $('toolsModal').classList.remove('hidden');
    const wrap = $('networkLinks');
    const currentOrigin = window.location.origin;

    const links = [{ label: '当前访问链接', url: currentOrigin }];
    try {
      const info = await apiFetch('/api/network-info');
      for (const item of info.urls || []) {
        if (item.url !== currentOrigin) {
          links.push({ label: `局域网 (${item.name})`, url: item.url });
        }
      }
    } catch {
      // ignore
    }

    wrap.innerHTML = links
      .map(
        (l) => `
        <div class="link-item">
          <div>
            <div style="font-size:11px;color:var(--text-muted);margin-bottom:2px;">${escapeHtml(l.label)}</div>
            <div class="link-url">${escapeHtml(l.url)}</div>
          </div>
          <button type="button" class="copy-mini-btn" data-copy-url="${escapeHtml(l.url)}">复制</button>
        </div>
      `
      )
      .join('');
  }

  // ========== 事件绑定 ==========
  function bindEvents() {
    // 四大快捷按钮 + Hero 按钮 + 营养补剂打卡按钮
    document.querySelectorAll('[data-open-type]').forEach((btn) => {
      btn.addEventListener('click', () => openRecordModal(btn.dataset.openType));
    });
    document.querySelectorAll('[data-open-supp]').forEach((btn) => {
      btn.addEventListener('click', () =>
        openRecordModal('supplement', null, { supplementType: btn.dataset.openSupp })
      );
    });
    $('quickFeedFromHero').addEventListener('click', () => openRecordModal('feed'));

    // 一句话快记（支持手机键盘语音听写 & 模拟小度语音指令）
    $('voiceQuickForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('voiceQuickInput');
      const text = input.value.trim();
      if (!text) return;
      const btn = $('voiceQuickBtn');
      btn.disabled = true;
      try {
        const res = await apiFetch('/api/voice', {
          method: 'POST',
          body: JSON.stringify({ text }),
        });
        input.value = '';
        showToast(res.speech || '已记录');
        if (res.record && res.record.recorded_at) {
          const recDate = String(res.record.recorded_at).slice(0, 10);
          if (recDate && recDate !== state.selectedDate) {
            state.selectedDate = recDate;
          }
        }
        await loadDayData();
        if (state.activeTab === 'stats') await loadStatsData();
      } catch (err) {
        showToast(err.message || '未识别，请换一种说法');
      } finally {
        btn.disabled = false;
      }
    });

    // 日期切换
    $('prevDayBtn').addEventListener('click', async () => {
      state.selectedDate = addDays(state.selectedDate, -1);
      await loadDayData();
      if (state.activeTab === 'stats') await loadStatsData();
    });
    $('nextDayBtn').addEventListener('click', async () => {
      state.selectedDate = addDays(state.selectedDate, 1);
      await loadDayData();
      if (state.activeTab === 'stats') await loadStatsData();
    });
    $('todayBtn').addEventListener('click', async () => {
      state.selectedDate = getTodayStr();
      await loadDayData();
      if (state.activeTab === 'stats') await loadStatsData();
    });
    $('dateInput').addEventListener('change', async (e) => {
      if (e.target.value) {
        state.selectedDate = e.target.value;
        await loadDayData();
        if (state.activeTab === 'stats') await loadStatsData();
      }
    });

    // 视图切换 Tabs
    document.querySelectorAll('.view-tab').forEach((tab) => {
      tab.addEventListener('click', async () => {
        const target = tab.dataset.tab;
        state.activeTab = target;
        document.querySelectorAll('.view-tab').forEach((t) => t.classList.toggle('active', t === tab));
        $('timelineView').classList.toggle('hidden', target !== 'timeline');
        $('statsView').classList.toggle('hidden', target !== 'stats');
        if (target === 'stats') {
          await loadStatsData();
        }
      });
    });

    // 类型筛选
    document.querySelectorAll('.filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.activeFilter = pill.dataset.filter;
        document
          .querySelectorAll('.filter-pill')
          .forEach((p) => p.classList.toggle('active', p === pill));
        renderRecordList();
      });
    });

    // 点击时间轴某条记录 -> 编辑
    $('recordList').addEventListener('click', (e) => {
      const card = e.target.closest('.record-item');
      if (!card) return;
      const id = Number(card.dataset.recordId);
      const record = state.records.find((r) => r.id === id);
      if (record) openRecordModal(record.type, record);
    });

    // 点击近7天某一行 -> 跳转到当天明细
    $('statsTableWrap').addEventListener('click', async (e) => {
      const row = e.target.closest('[data-jump-date]');
      if (!row) return;
      state.selectedDate = row.dataset.jumpDate;
      state.activeTab = 'timeline';
      document.querySelectorAll('.view-tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.tab === 'timeline');
      });
      $('timelineView').classList.remove('hidden');
      $('statsView').classList.add('hidden');
      await loadDayData();
    });

    // 复制今日日报
    $('copyReportBtn').addEventListener('click', () => {
      copyText(buildDailyReportText(), '当日喂养日报已复制，可直接发微信');
    });
    $('toolsCopyReportBtn').addEventListener('click', () => {
      copyText(buildDailyReportText(), '当日喂养日报已复制，可直接发微信');
    });

    // 表单内部控件
    $('closeRecordModal').addEventListener('click', closeRecordModal);
    $('recordModal').addEventListener('click', (e) => {
      if (e.target === $('recordModal')) closeRecordModal();
    });
    $('recordForm').addEventListener('submit', handleRecordSubmit);
    $('deleteRecordBtn').addEventListener('click', handleRecordDelete);

    // 快捷时间偏移
    document.querySelectorAll('[data-time-offset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const offsetMin = Number(btn.dataset.timeOffset);
        const dt = new Date(Date.now() + offsetMin * 60000);
        $('recordedAtInput').value = formatDateTimeInput(dt);
      });
    });

    // 喂养方式切换
    document.querySelectorAll('#feedMethodGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const method = btn.dataset.method;
        updateFeedMethodUI(method);
        if (method !== 'breast_direct' && !$('amountMlInput').value) {
          $('amountMlInput').value = localStorage.getItem('lastMilkMl') || '100';
        }
      });
    });

    // 亲喂侧别（支持再次点击取消）
    document.querySelectorAll('#sideGroup .seg-btn-sm').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.side;
        updateSideUI(state.form.side === val ? '' : val);
      });
    });

    // 小便尿量
    document.querySelectorAll('#peeDetailGroup .seg-btn-sm').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.diaper;
        updatePeeDetailUI(state.form.peeDetail === val ? '' : val);
      });
    });

    // 大便性状
    document.querySelectorAll('#poopDetailGroup .chip-select').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.poop;
        updatePoopDetailUI(state.form.poopDetail === val ? '' : val);
      });
    });

    // 测温部位
    document.querySelectorAll('#tempSiteGroup .seg-btn-sm').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.site;
        updateTempSiteUI(state.form.tempSite === val ? '' : val);
      });
    });

    // 营养补剂类型切换
    document.querySelectorAll('#supplementTypeGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const isEditing = Boolean($('editingId').value);
        updateSupplementTypeUI(btn.dataset.supp, !isEditing);
      });
    });

    // 步进按钮 (-10/+10, -0.1/+0.1)
    document.querySelectorAll('[data-step-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $(btn.dataset.stepTarget);
        const step = Number(btn.dataset.step);
        const cur = Number(input.value || (input.id === 'tempInput' ? 36.6 : 0));
        const next = Math.round((cur + step) * 10) / 10;
        const min = Number(input.min || 0);
        const max = Number(input.max || 999);
        const clamped = Math.min(Math.max(next, min), max);
        input.value = input.id === 'tempInput' ? clamped.toFixed(1) : String(Math.round(clamped));
        if (input.id === 'tempInput') updateTempPreview();
      });
    });

    // 快捷预设按钮
    document.querySelectorAll('[data-set-input]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $(btn.dataset.setInput);
        input.value = btn.dataset.val;
        if (input.id === 'tempInput') updateTempPreview();
      });
    });

    $('tempInput').addEventListener('input', updateTempPreview);

    // 备注快捷词
    $('noteQuickChips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-append-note]');
      if (!chip) return;
      const phrase = chip.dataset.appendNote;
      const cur = $('noteInput').value.trim();
      $('noteInput').value = cur ? `${cur}，${phrase}` : phrase;
    });

    // 宝宝信息设置抽屉
    $('profileBtn').addEventListener('click', () => {
      $('babyNameInput').value = state.profile.baby_name || '';
      $('birthDateInput').value = state.profile.birth_date || '';
      $('profileModal').classList.remove('hidden');
    });
    $('closeProfileModal').addEventListener('click', () => $('profileModal').classList.add('hidden'));
    $('profileModal').addEventListener('click', (e) => {
      if (e.target === $('profileModal')) $('profileModal').classList.add('hidden');
    });
    $('profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        state.profile = await apiFetch('/api/profile', {
          method: 'PUT',
          body: JSON.stringify({
            baby_name: $('babyNameInput').value.trim(),
            birth_date: $('birthDateInput').value.trim(),
          }),
        });
        renderProfile();
        $('profileModal').classList.add('hidden');
        showToast('宝宝信息已更新');
      } catch (err) {
        showToast(err.message || '保存失败');
      }
    });

    // 工具与手机连接抽屉
    $('toolsBtn').addEventListener('click', openToolsModal);
    $('closeToolsModal').addEventListener('click', () => $('toolsModal').classList.add('hidden'));
    $('toolsModal').addEventListener('click', (e) => {
      if (e.target === $('toolsModal')) $('toolsModal').classList.add('hidden');
    });
    $('networkLinks').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy-url]');
      if (btn) copyText(btn.dataset.copyUrl, '链接已复制');
    });

    // 口令表单
    $('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('authError').classList.add('hidden');
      try {
        await apiFetch('/api/auth', {
          method: 'POST',
          body: JSON.stringify({ pin: $('authPinInput').value }),
        });
        $('authGate').classList.add('hidden');
        await bootstrapAppData();
      } catch (err) {
        $('authError').textContent = err.message || '口令不正确';
        $('authError').classList.remove('hidden');
      }
    });

    // 切回页面自动刷新（多台手机协同记录实时同步）
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && $('authGate').classList.contains('hidden')) {
        loadDayData().catch(() => {});
      }
    });

    // 每 30 秒刷新一次「距上次吃奶」计时显示
    setInterval(renderLastFeedBanner, 30000);
  }

  async function bootstrapAppData() {
    await Promise.all([loadProfile(), loadDayData()]);
  }

  async function init() {
    initTheme();
    bindEvents();
    try {
      const health = await apiFetch('/api/health');
      if (health.authRequired && !health.authenticated) {
        $('authGate').classList.remove('hidden');
        return;
      }
      await bootstrapAppData();
    } catch (err) {
      showToast(err.message || '连接后台失败');
    }
  }

  init();
})();
