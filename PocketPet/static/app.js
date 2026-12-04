(() => {
  "use strict";

  const STORAGE_KEY = "pocketpet_v2";
  const EXP_THRESHOLDS = [0, 75, 180, 330];
  const NAV_ITEMS = [
    { id: "overview", label: "總覽", icon: "layout-dashboard", fallback: "⌂" },
    { id: "entries", label: "收支明細", icon: "book-open", fallback: "▤" },
    { id: "backup", label: "資料備份", icon: "archive", fallback: "▣" },
  ];
  const CATEGORY_DEFAULTS = {
    income: ["薪資", "獎金", "其他收入"],
    advance: ["交通", "餐費", "代購", "其他代墊"],
  };

  const todayISO = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  };
  const monthISO = () => todayISO().slice(0, 7);
  const makeId = () => window.crypto?.randomUUID?.() || `e-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const formatMoney = (amount) => new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 }).format(Number(amount) || 0);
  const formatDate = (date) => {
    if (!date) return "";
    const [year, month, day] = date.split("-");
    return `${year}/${month}/${day}`;
  };
  const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
  const defaultPet = (species = "dog") => ({ species, name: species === "cat" ? "喵喵" : "汪汪", exp: 0, food: 0 });
  const blankData = () => ({
    version: 2,
    entries: [],
    monthlyTarget: 30000,
    hourlyRate: 220,
    categories: structuredClone(CATEGORY_DEFAULTS),
    templates: [],
    pet: null,
  });

  function normalizeEntry(entry) {
    const type = entry.type === "advance" || entry.kind === "advance" ? "advance" : "income";
    const rawStatus = entry.status || entry.state;
    const status = ["settled", "received", "completed", "done"].includes(rawStatus) ? "settled" : "pending";
    const amount = Number(entry.amount ?? entry.value ?? 0);
    return {
      id: String(entry.id || makeId()),
      type,
      category: String(entry.category || (type === "income" ? "薪資" : "其他代墊")),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(entry.date || "")) ? entry.date : todayISO(),
      amount: Number.isFinite(amount) && amount >= 0 ? amount : 0,
      note: String(entry.note || entry.description || ""),
      person: String(entry.person || entry.counterparty || ""),
      status,
      hours: Number(entry.hours) || 0,
      hourlyRate: Number(entry.hourlyRate) || 0,
    };
  }

  function normalizePet(pet) {
    if (!pet || typeof pet !== "object") return defaultPet();
    const species = pet.species === "cat" ? "cat" : "dog";
    return {
      species,
      name: String(pet.name || (species === "cat" ? "喵喵" : "汪汪")).trim().slice(0, 16) || (species === "cat" ? "喵喵" : "汪汪"),
      exp: Math.max(0, Math.floor(Number(pet.exp) || 0)),
      food: Math.max(0, Math.floor(Number(pet.food) || 0)),
    };
  }

  function normalizeData(raw, { missingPetDefaults = true } = {}) {
    const data = blankData();
    const source = raw && typeof raw === "object" ? raw : {};
    const sourceEntries = Array.isArray(source.entries) ? source.entries
      : Array.isArray(source.records) ? source.records
        : Array.isArray(source.transactions) ? source.transactions : [];
    data.entries = sourceEntries.map(normalizeEntry);
    const target = Number(source.monthlyTarget ?? source.target ?? data.monthlyTarget);
    data.monthlyTarget = Number.isFinite(target) && target >= 0 ? target : data.monthlyTarget;
    const hourlyRate = Number(source.hourlyRate ?? source.lastHourlyRate ?? data.hourlyRate);
    data.hourlyRate = Number.isFinite(hourlyRate) && hourlyRate > 0 ? hourlyRate : data.hourlyRate;
    for (const type of ["income", "advance"]) {
      const imported = Array.isArray(source.categories?.[type]) ? source.categories[type] : [];
      const derived = data.entries.filter((entry) => entry.type === type).map((entry) => entry.category);
      data.categories[type] = [...new Set([...CATEGORY_DEFAULTS[type], ...imported, ...derived].map(String).filter(Boolean))];
    }
    const templates = Array.isArray(source.templates) ? source.templates : [];
    data.templates = templates.filter((item) => item && typeof item === "object").map((item) => ({
      id: String(item.id || makeId()),
      name: String(item.name || item.title || item.category || "常用工作").slice(0, 30),
      category: String(item.category || "薪資"),
      hourlyRate: Math.max(0, Number(item.hourlyRate) || 0),
    }));
    data.pet = source.pet ? normalizePet(source.pet) : (missingPetDefaults ? defaultPet() : null);
    return data;
  }

  function readSavedData() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored ? normalizeData(JSON.parse(stored)) : blankData();
    } catch (error) {
      console.warn("Saved test data could not be read, starting with an empty test ledger.", error);
      return blankData();
    }
  }

  let data = readSavedData();
  let currentPage = "overview";
  let activeModalCleanup = null;
  let undoState = null;
  let moodText = "";
  let moodTimer = null;
  let petActionTimeout = null;
  let petActionInterval = null;
  let filters = { month: monthISO(), type: "all", status: "all", category: "all", query: "" };

  const pageContent = document.getElementById("page-content");
  const modalRoot = document.getElementById("modal-root");
  const toastRoot = document.getElementById("toast-root");

  function persist() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }

  function enhanceIcons(root = document) {
    try {
      if (window.lucide?.createIcons) window.lucide.createIcons({ attrs: { "stroke-width": 1.8 } });
    } catch (error) {
      console.debug("Lucide CDN unavailable, text icon fallbacks remain active.", error);
    }
  }

  function renderNavigation() {
    const itemMarkup = NAV_ITEMS.map((item) => `
      <button class="nav-link ${currentPage === item.id ? "active" : ""}" type="button" data-page="${item.id}" ${currentPage === item.id ? 'aria-current="page"' : ""}>
        <span class="nav-icon"><i data-lucide="${item.icon}">${item.fallback}</i></span><span>${item.label}</span>
      </button>`).join("");
    document.getElementById("side-nav").innerHTML = itemMarkup;
    document.getElementById("mobile-nav").innerHTML = itemMarkup;
    document.getElementById("page-title").textContent = NAV_ITEMS.find((item) => item.id === currentPage)?.label || "總覽";
    const date = new Date();
    document.getElementById("today-label").textContent = new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(date);
    enhanceIcons();
  }

  function getLevel(exp = data.pet?.exp || 0) {
    let level = 1;
    for (let index = 1; index < EXP_THRESHOLDS.length; index += 1) {
      if (exp >= EXP_THRESHOLDS[index]) level = index + 1;
    }
    const start = EXP_THRESHOLDS[level - 1];
    const next = EXP_THRESHOLDS[level] ?? start;
    const progress = level === 4 ? 100 : Math.min(100, Math.floor(((exp - start) / (next - start)) * 100));
    return { level, start, next, progress };
  }

  function daysOld(date) {
    const time = new Date(`${date}T00:00:00`).getTime();
    return Number.isFinite(time) ? Math.floor((new Date(`${todayISO()}T00:00:00`).getTime() - time) / 86400000) : 0;
  }

  function getDialogue() {
    if (moodText) return moodText;
    const overdueAdvance = data.entries.find((entry) => entry.type === "advance" && entry.status === "pending" && daysOld(entry.date) > 7);
    if (overdueAdvance) return data.pet?.species === "cat"
      ? "喵～有人還欠你代墊費捏，提醒對方一下，罐罐錢就回來了！"
      : "汪～有一筆代墊好幾天了，溫柔提醒對方一下吧！";
    const pendingIncome = data.entries.find((entry) => entry.type === "income" && entry.status === "pending");
    if (pendingIncome) return data.pet?.species === "cat"
      ? "喵～這筆薪資好像還沒確認，看看戶頭有沒有入帳吧。"
      : "汪～記得看看戶頭，確認薪水有沒有到喔。";
    const pendingCount = data.entries.filter((entry) => entry.status === "pending").length;
    if (data.entries.length > 0 && pendingCount === 0) return "帳目都對好了，今天的你也很棒，記得給自己一個小小的獎勵。";
    if (pendingCount === 0) return "慢慢記、慢慢來。今天也一起把錢包照顧好。";
    return "有空再確認就好，我會陪著你慢慢來。";
  }

  function petImageDog(level, name = data.pet?.name || "汪汪", isSleeping = !data.entries.some((entry) => entry.status === "pending")) {
    return '<div class="pet-avatar-box" data-level="' + level + '"><img src="/static/images/dog_idle.png" alt="' + escapeHTML(name) + '待機" class="pet-art pet-state-image pet-img-idle pet-breathe" decoding="async"><img src="/static/images/dog_wave.png" alt="' + escapeHTML(name) + '揮手" class="pet-art pet-state-image pet-img-wave pet-hop hidden" decoding="async"><img src="/static/images/dog_feed.png" alt="' + escapeHTML(name) + '餵食" class="pet-art pet-state-image pet-img-feed pet-munch hidden" decoding="async"><img src="/static/images/dog_jump.png" alt="' + escapeHTML(name) + '開心跳躍" class="pet-art pet-state-image pet-img-jump pet-jump hidden" decoding="async"><span class="pet-image-fallback" role="img" aria-label="小狗圖示">🐶</span></div>';
  }

  function petImageCat(level, name = data.pet?.name || "喵喵") {
    return `<div class="pet-avatar-box" data-level="${level}"><img src="/static/images/cat_idle.png" alt="${escapeHTML(name)}待機" class="pet-art pet-state-image pet-img-idle pet-breathe" decoding="async"><img src="/static/images/cat_wave.png" alt="${escapeHTML(name)}揮手" class="pet-art pet-state-image pet-img-wave pet-hop hidden" decoding="async"><img src="/static/images/cat_feed.png" alt="${escapeHTML(name)}餵食" class="pet-art pet-state-image pet-img-feed pet-munch hidden" decoding="async"><img src="/static/images/cat_jump.png" alt="${escapeHTML(name)}開心跳躍" class="pet-art pet-state-image pet-img-jump pet-jump hidden" decoding="async"><span class="pet-image-fallback" role="img" aria-label="小貓圖示">🐱</span></div>`;
  }
  function petCardMarkup() {
    const { level, next, progress } = getLevel();
    const pending = data.entries.filter((entry) => entry.status === "pending").length;
    const sleeping = pending === 0;
    const art = data.pet.species === "cat" ? petImageCat(level, data.pet.name) : petImageDog(level, data.pet.name, sleeping);
    const expCaption = level === 4 ? `${data.pet.exp} EXP · 已抵達最高階` : `${data.pet.exp} / ${next} EXP`;
    return `<section class="pet-card ${sleeping ? "is-idle" : ""}" aria-label="錢包守護萌寵">
      <button class="pet-edit" type="button" data-action="edit-pet" aria-label="更換夥伴或修改名字" title="更換夥伴或修改名字"><i data-lucide="settings-2">⚙</i></button>
      <div class="pet-copy">
        <div class="pet-topline"><span>錢包守護萌寵</span><span class="pet-level">Lv.${level}</span></div>
        <button class="pet-name" type="button" data-action="edit-pet-name" aria-label="修改寵物名字">${escapeHTML(data.pet.name)}</button>
        <p class="pet-dialogue" id="pet-dialogue">${escapeHTML(sleeping && !moodText && data.entries.length === 0 ? "耶～今天也安心地陪著你。" : getDialogue())}</p>
        <div class="exp-line"><span>${escapeHTML(expCaption)}</span><div class="progress-track" role="progressbar" aria-label="寵物經驗值" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><div class="progress-fill" style="width:${progress}%"></div></div></div>
        <div class="pet-actions"><button class="button button-primary feed-button" type="button" data-action="feed" ${data.pet.food < 1 ? "disabled" : ""}><i data-lucide="utensils">♥</i><span>餵食・剩餘 ${data.pet.food} 份</span></button>${data.pet.food < 1 ? '<span class="feed-hint">記一筆帳可獲得飼料</span>' : ""}</div>
      </div>
      <div class="pet-art-wrap" data-action="pet"><svg class="pet-heart" viewBox="0 0 26 24" aria-hidden="true" hidden><path d="M13 21C10 17 2 12 2 7c0-5 6-7 11-1 5-6 11-4 11 1 0 5-8 10-11 14Z" fill="#714A4D" stroke="#454547" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>${art}</div>
    </section>`;
  }

  function monthIncome(month = monthISO()) {
    return data.entries.filter((entry) => entry.type === "income" && entry.status === "settled" && entry.date.startsWith(month)).reduce((sum, entry) => sum + entry.amount, 0);
  }

  function summaryMarkup() {
    const incomeReceived = monthIncome();
    const pendingIncome = data.entries.filter((entry) => entry.type === "income" && entry.status === "pending");
    const pendingAdvance = data.entries.filter((entry) => entry.type === "advance" && entry.status === "pending");
    const pendingIncomeAmount = pendingIncome.reduce((sum, entry) => sum + entry.amount, 0);
    const pendingAdvanceAmount = pendingAdvance.reduce((sum, entry) => sum + entry.amount, 0);
    const progress = data.monthlyTarget > 0 ? Math.min(100, Math.round((incomeReceived / data.monthlyTarget) * 100)) : 0;
    return `<div class="summary-grid">
      <article class="summary-card"><div class="summary-top"><span>本月已實領</span><span class="summary-icon"><i data-lucide="wallet">$</i></span></div><p class="summary-value">$${formatMoney(incomeReceived)}</p><div class="summary-sub">${monthISO().replace("-", " 年 ")} 月收入</div></article>
      <article class="summary-card"><div class="summary-top"><span>待入帳薪資</span><span class="summary-icon"><i data-lucide="clock-3">◷</i></span></div><p class="summary-value">$${formatMoney(pendingIncomeAmount)}</p><div class="summary-sub pending-text">${pendingIncome.length} 筆待確認</div></article>
      <article class="summary-card"><div class="summary-top"><span>待收回代墊</span><span class="summary-icon"><i data-lucide="hand-coins">◇</i></span></div><p class="summary-value">$${formatMoney(pendingAdvanceAmount)}</p><div class="summary-sub pending-text">${pendingAdvance.length} 筆待收回</div></article>
    </div>
    <section class="target-card">
      <div class="target-header"><div><h2>本月收入目標</h2><p>一步一步累積，照自己的步調就好。</p></div><div class="target-value"><strong>$${formatMoney(data.monthlyTarget)}</strong><button class="icon-button" type="button" data-action="edit-target" aria-label="編輯月收入目標"><i data-lucide="pencil">✎</i></button></div></div>
      <div class="progress-track target-progress" role="progressbar" aria-label="本月收入目標進度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><div class="progress-fill" style="width:${progress}%"></div></div>
      <div class="target-caption"><span>$${formatMoney(incomeReceived)} 已達成</span><span>${progress}%</span></div>
    </section>`;
  }

  function pendingItemMarkup(entry) {
    const description = entry.type === "income" ? entry.category : `${entry.person ? `${entry.person}・` : ""}${entry.category}`;
    return `<article class="pending-item" data-entry-id="${escapeHTML(entry.id)}">
      <div class="entry-main"><span class="entry-avatar">${entry.type === "income" ? "↗" : "↙"}</span><div class="entry-title"><strong>${escapeHTML(description)}</strong><span>${formatDate(entry.date)}${entry.note ? ` ・ ${escapeHTML(entry.note)}` : ""}${entry.type === "advance" && daysOld(entry.date) > 7 ? ` ・ ${daysOld(entry.date)} 天` : ""}</span></div></div>
      <div class="entry-amount ${entry.type}">$${formatMoney(entry.amount)}</div>
      <button class="button button-soft button-small settle-button" type="button" data-action="settle" data-id="${escapeHTML(entry.id)}"><i data-lucide="check">✓</i><span>${entry.type === "income" ? "已入帳" : "已收回"}</span></button>
    </article>`;
  }

  function overviewMarkup() {
    if (!data.pet) return `<div class="empty-card"><span class="empty-emoji">🐾</span><strong>先認識你的守護萌寵</strong><p>選一位夥伴陪你一起記帳、慢慢成長。</p><button class="button button-primary" type="button" data-action="adopt">開始領養</button></div>`;
    const pending = data.entries.filter((entry) => entry.status === "pending").sort((a, b) => b.date.localeCompare(a.date));
    return `${petCardMarkup()}${summaryMarkup()}
      <section class="pending-section">
        <div class="section-heading"><div><h2>待確認清單</h2><p>確認薪資入帳或代墊收回，萌寵會獲得 30 EXP</p></div>${pending.length ? `<span class="pending-badge">${pending.length} 筆待辦</span>` : ""}</div>
        ${pending.length ? `<div class="pending-list">${pending.slice(0, 8).map(pendingItemMarkup).join("")}${pending.length > 8 ? `<div class="empty-card"><p>還有 ${pending.length - 8} 筆待確認項目</p><button class="button button-secondary button-small" type="button" data-page="entries">前往查看明細</button></div>` : ""}</div>` : `<div class="empty-card"><span class="empty-emoji">☁️</span><strong>目前沒有待確認項目</strong><p>帳目都整理得很好，${escapeHTML(data.pet.name)}正在安心打盹。</p><button class="button button-secondary button-small" type="button" data-page="entries">查看所有明細</button></div>`}
      </section>
      ${data.entries.length === 0 ? `<section class="empty-card"><span class="empty-emoji">🌱</span><strong>從一筆小小的紀錄開始</strong><p>你可以先新增記錄，或載入範例資料試用完整流程。</p><div class="button-row"><button class="button button-primary" type="button" data-action="new-entry">新增記錄</button><button class="button button-secondary" type="button" data-action="sample-data">載入範例資料</button></div></section>` : ""}`;
  }

  function visibleEntries() {
    const query = filters.query.trim().toLocaleLowerCase();
    return [...data.entries].filter((entry) => {
      if (filters.month && !entry.date.startsWith(filters.month)) return false;
      if (filters.type !== "all" && entry.type !== filters.type) return false;
      if (filters.status !== "all" && entry.status !== filters.status) return false;
      if (filters.category !== "all" && entry.category !== filters.category) return false;
      if (query && ![entry.category, entry.note, entry.person].join(" ").toLocaleLowerCase().includes(query)) return false;
      return true;
    }).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  }

  function entriesMarkup() {
    const categories = [...new Set(data.entries.map((entry) => entry.category))].sort((a, b) => a.localeCompare(b, "zh-Hant"));
    const shown = visibleEntries();
    return `<div class="section-heading"><div><h2>收支明細</h2><p>依月份、類型、狀態、分類或關鍵字整理帳目。</p></div><button class="button button-primary" type="button" data-action="new-entry"><i data-lucide="plus">＋</i><span>新增記錄</span></button></div>
      <section class="content-card">
        <div class="filter-grid">
          <div class="field"><label for="filter-month">月份</label><input id="filter-month" type="month" value="${escapeHTML(filters.month)}"></div>
          <div class="field"><label for="filter-type">類型</label><select id="filter-type"><option value="all">全部類型</option><option value="income" ${filters.type === "income" ? "selected" : ""}>薪資／進帳</option><option value="advance" ${filters.type === "advance" ? "selected" : ""}>代墊款項</option></select></div>
          <div class="field"><label for="filter-status">狀態</label><select id="filter-status"><option value="all">全部狀態</option><option value="pending" ${filters.status === "pending" ? "selected" : ""}>待確認</option><option value="settled" ${filters.status === "settled" ? "selected" : ""}>已核銷</option></select></div>
          <div class="field"><label for="filter-category">分類</label><select id="filter-category"><option value="all">全部分類</option>${categories.map((category) => `<option value="${escapeHTML(category)}" ${filters.category === category ? "selected" : ""}>${escapeHTML(category)}</option>`).join("")}</select></div>
          <div class="field search-filter"><label for="filter-query">關鍵字</label><input id="filter-query" type="search" value="${escapeHTML(filters.query)}" placeholder="搜尋備註、分類、對象"></div>
        </div>
        ${shown.length ? `<div class="record-table"><div class="record-row header"><span>項目</span><span>日期</span><span>金額</span><span>狀態</span><span></span></div>${shown.map((entry) => `<div class="record-row" data-entry-id="${escapeHTML(entry.id)}">
          <div class="record-description"><strong>${entry.type === "income" ? "↗" : "↙"} ${escapeHTML(entry.category)}${entry.person ? ` · ${escapeHTML(entry.person)}` : ""}</strong><span>${escapeHTML(entry.note || (entry.hours ? `${entry.hours} 小時 × $${formatMoney(entry.hourlyRate)}/時` : "沒有備註"))}</span></div>
          <span>${formatDate(entry.date)}</span><span class="entry-amount ${entry.type}">$${formatMoney(entry.amount)}</span><span><span class="status-pill ${entry.status}">${entry.status === "settled" ? "已核銷" : "待確認"}</span></span>
          <span class="record-actions"><button class="icon-button" type="button" data-action="edit-entry" data-id="${escapeHTML(entry.id)}" aria-label="編輯記錄"><i data-lucide="pencil">✎</i></button><button class="icon-button" type="button" data-action="delete-entry" data-id="${escapeHTML(entry.id)}" aria-label="刪除記錄"><i data-lucide="trash-2">⌫</i></button></span>
        </div>`).join("")}</div>` : `<div class="empty-card"><span class="empty-emoji">🪴</span><strong>${data.entries.length ? "沒有符合條件的紀錄" : "還沒有收支紀錄"}</strong><p>${data.entries.length ? "試著調整篩選條件，或清除關鍵字。" : "新增第一筆紀錄，開始整理你的收支。"}</p>${data.entries.length ? `<button class="button button-secondary button-small" type="button" data-action="clear-filters">清除篩選</button>` : `<button class="button button-primary button-small" type="button" data-action="new-entry">新增記錄</button>`}</div>`}
      </section>`;
  }

  function backupMarkup() {
    return `<div class="section-heading"><div><h2>資料備份與還原</h2><p>測試版帳本和正式版分開儲存，可隨時匯出或還原。</p></div></div>
      <div class="backup-grid">
        <section class="backup-card"><h2>匯出資料</h2><p>CSV 適合用試算表檢視，JSON 會保留所有帳目、常用工作與萌寵進度。</p><div class="button-row"><button class="button button-secondary" type="button" data-action="export-csv"><i data-lucide="file-spreadsheet">▤</i>匯出 CSV</button><button class="button button-primary" type="button" data-action="export-json"><i data-lucide="download">↓</i>下載 JSON 備份</button></div></section>
        <section class="backup-card"><h2>匯入 JSON 備份</h2><p>可合併新紀錄，或以備份內容完整取代目前測試資料。</p><div class="field"><label for="import-mode">還原方式</label><select id="import-mode"><option value="merge">合併匯入（保留現有資料）</option><option value="replace">覆蓋還原（取代目前資料）</option></select></div><div class="button-row" style="margin-top:12px"><button class="button button-secondary" type="button" data-action="choose-import"><i data-lucide="upload">↑</i>選擇 JSON 檔案</button></div><input id="import-file" class="file-input" type="file" accept="application/json,.json"></section>
        <section class="backup-card"><h2>常用工作模板</h2><p>快速帶入工作分類與時薪，也可以在新增薪資時儲存新模板。</p><div class="template-row">${data.templates.length ? data.templates.map((template) => `<span class="template-chip">${escapeHTML(template.name)} · $${formatMoney(template.hourlyRate)}/時</span>`).join("") : `<span class="summary-sub">目前沒有常用工作模板</span>`}</div></section>
        <section class="backup-card"><h2>測試資料狀態</h2><p>資料儲存在這個瀏覽器的 localStorage，儲存 key 為 <code>${STORAGE_KEY}</code>。</p><div class="summary-sub">${data.entries.length} 筆紀錄 · ${data.pet ? `萌寵 ${escapeHTML(data.pet.name)} Lv.${getLevel().level}` : "尚未領養萌寵"}</div></section>
        <section class="backup-card danger-zone"><h2>清空測試資料</h2><p>清除本測試版的所有紀錄、目標、模板與萌寵進度。此操作需要二次確認。</p><button class="button button-danger" type="button" data-action="clear-data"><i data-lucide="trash-2">⌫</i>清空測試資料</button></section>
      </div><div class="data-note">匯入舊版 JSON 時，若備份沒有萌寵欄位，系統會自動建立 Lv.1「汪汪」，既有紀錄仍會保留。</div>`;
  }

  function renderPage() {
    resetToIdle();
    renderNavigation();
    if (currentPage === "overview") pageContent.innerHTML = overviewMarkup();
    else if (currentPage === "entries") pageContent.innerHTML = entriesMarkup();
    else pageContent.innerHTML = backupMarkup();
    wirePetImageFallbacks(pageContent);
    enhanceIcons(pageContent);
  }

  function wirePetImageFallbacks(root) {
    root.querySelectorAll(".pet-avatar-box img").forEach((image) => {
      image.onerror = () => {
        image.onerror = null;
        image.closest(".pet-avatar-box")?.classList.add("pet-image-error");
      };
    });
  }

  function resetToIdle() {
    if (petActionTimeout) window.clearTimeout(petActionTimeout);
    if (petActionInterval) window.clearInterval(petActionInterval);
    petActionTimeout = null;
    petActionInterval = null;
    pageContent.querySelectorAll(".pet-art").forEach((art) => art.classList.remove("playful", "celebrate", "pet-jump"));
    const avatar = pageContent.querySelector(".pet-avatar-box");
    const idleImage = avatar?.querySelector(".pet-img-idle");
    const waveImage = avatar?.querySelector(".pet-img-wave");
    const feedImage = avatar?.querySelector(".pet-img-feed");
    const jumpImage = avatar?.querySelector(".pet-img-jump");
    idleImage?.classList.remove("hidden");
    idleImage?.classList.add("pet-breathe");
    waveImage?.classList.add("hidden");
    feedImage?.classList.add("hidden");
    jumpImage?.classList.add("hidden");
  }

  function triggerPetWave(duration = 1500) {
    resetToIdle();
    const avatar = pageContent.querySelector(".pet-avatar-box");
    const idleImage = avatar?.querySelector(".pet-img-idle");
    const waveImage = avatar?.querySelector(".pet-img-wave");
    if (!idleImage || !waveImage || avatar.classList.contains("pet-image-error")) return;
    let showWave = true;
    const toggleImages = () => {
      idleImage.classList.toggle("hidden", showWave);
      waveImage.classList.toggle("hidden", !showWave);
      showWave = !showWave;
    };
    toggleImages();
    petActionInterval = window.setInterval(toggleImages, 250);
    petActionTimeout = window.setTimeout(resetToIdle, duration);
  }

  function triggerPetFeed(duration = 2000) {
    resetToIdle();
    const avatar = pageContent.querySelector(".pet-avatar-box");
    const idleImage = avatar?.querySelector(".pet-img-idle");
    const feedImage = avatar?.querySelector(".pet-img-feed");
    if (!idleImage || !feedImage || avatar.classList.contains("pet-image-error")) return;
    idleImage.classList.add("hidden");
    avatar.querySelector(".pet-img-wave")?.classList.add("hidden");
    feedImage.classList.remove("hidden");
    navigator.vibrate?.([20, 50, 20]);
    petActionTimeout = window.setTimeout(resetToIdle, duration);
  }

  function triggerPetJump(duration = 1440) {
    resetToIdle();
    const avatar = pageContent.querySelector(".pet-avatar-box");
    if (avatar?.classList.contains("pet-image-error")) return;
    const idleImage = avatar?.querySelector(".pet-img-idle");
    const jumpImage = avatar?.querySelector(".pet-img-jump");
    const jumpTarget = jumpImage || pageContent.querySelector(".pet-card .pet-art");
    if (!jumpTarget) return;
    if (jumpImage) {
      idleImage?.classList.add("hidden");
      avatar.querySelector(".pet-img-wave")?.classList.add("hidden");
      avatar.querySelector(".pet-img-feed")?.classList.add("hidden");
      jumpImage.classList.remove("hidden");
    } else if (idleImage) {
      idleImage.classList.add("hidden");
    }
    void jumpTarget.getBoundingClientRect();
    jumpTarget.classList.add("pet-jump");
    petActionTimeout = window.setTimeout(resetToIdle, duration);
  }

  function showToast(message, { actionLabel = "", onAction = null, duration = 3000 } = {}) {
    const toast = document.createElement("div");
    toast.className = "toast";
    const text = document.createElement("span");
    text.textContent = message;
    toast.append(text);
    if (actionLabel && onAction) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = actionLabel;
      button.addEventListener("click", () => { onAction(); toast.remove(); });
      toast.append(button);
    }
    toastRoot.append(toast);
    window.setTimeout(() => toast.remove(), duration);
    return toast;
  }

  function showMood(message, celebrate = false, petAction = "wave") {
    moodText = message;
    window.clearTimeout(moodTimer);
    renderPage();
    const card = pageContent.querySelector(".pet-card");
    const art = card?.querySelector(".pet-art");
    if (art) {
      art.classList.remove("playful", "celebrate", "pet-jump");
      void art.getBoundingClientRect();
      makeHeart(card.querySelector(".pet-art-wrap"));
      if (petAction === "feed") triggerPetFeed();
      else if (petAction === "jump" || celebrate) {
        navigator.vibrate?.(15);
        triggerPetJump();
      } else {
        navigator.vibrate?.(15);
        if (card.querySelector(".pet-avatar-box")) triggerPetWave();
        else art.classList.add("playful");
      }
    }
    moodTimer = window.setTimeout(() => { moodText = ""; if (currentPage === "overview") renderPage(); }, 4500);
  }

  function makeHeart(container) {
    const heart = container?.querySelector(".pet-heart");
    if (!heart) return;
    heart.hidden = false;
    heart.style.left = `${45 + Math.random() * 30}%`;
    heart.style.top = `${24 + Math.random() * 25}%`;
    heart.style.animation = "none";
    void heart.getBoundingClientRect();
    heart.style.animation = "";
    window.setTimeout(() => { heart.hidden = true; }, 1150);
  }

  function setPage(page) {
    if (!NAV_ITEMS.some((item) => item.id === page)) return;
    currentPage = page;
    renderPage();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openModal(markup, { wide = false, onOpen = null } = {}) {
    closeModal();
    modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal-panel ${wide ? "wide" : ""}" role="dialog" aria-modal="true">${markup}</section></div>`;
    wirePetImageFallbacks(modalRoot);
    const backdrop = modalRoot.querySelector(".modal-backdrop");
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) closeModal(); });
    modalRoot.querySelector("[data-close-modal]")?.addEventListener("click", closeModal);
    const onKey = (event) => { if (event.key === "Escape") closeModal(); };
    document.addEventListener("keydown", onKey);
    activeModalCleanup = () => document.removeEventListener("keydown", onKey);
    onOpen?.();
    enhanceIcons(modalRoot);
    window.setTimeout(() => modalRoot.querySelector("input:not([type=hidden]), button")?.focus(), 0);
  }

  function closeModal() {
    activeModalCleanup?.();
    activeModalCleanup = null;
    modalRoot.innerHTML = "";
  }

  function adoptionModal({ canClose = false } = {}) {
    openModal(`<div class="modal-header"><div><h2>選一位小夥伴</h2><p>一起慢慢記帳，讓每一份努力都被看見。</p></div>${canClose ? '<button class="modal-close" type="button" data-close-modal aria-label="關閉">×</button>' : ""}</div>
      <div class="adoption-options"><button class="adoption-option" type="button" data-adopt="dog"><span class="adoption-art">${petImageDog(1, "汪汪", true)}</span><strong>小狗・汪汪</strong><span>圓耳垂垂的小狗</span></button><button class="adoption-option" type="button" data-adopt="cat"><span class="adoption-art">${petImageCat(1, "喵喵")}</span><strong>小貓・喵喵</strong><span>尖耳朵的小貓</span></button></div>
      <div class="field" style="margin-top:16px"><label for="pet-name-input">幫小夥伴取名字</label><input id="pet-name-input" maxlength="16" placeholder="汪汪" value="汪汪"></div>`, {
      onOpen: () => {
        const input = modalRoot.querySelector("#pet-name-input");
        let species = "dog";
        modalRoot.querySelectorAll("[data-adopt]").forEach((button) => button.addEventListener("click", () => {
          species = button.dataset.adopt;
          if (input.value === "汪汪" || input.value === "喵喵") input.value = species === "cat" ? "喵喵" : "汪汪";
          input.placeholder = species === "cat" ? "喵喵" : "汪汪";
          modalRoot.querySelectorAll("[data-adopt]").forEach((option) => option.style.borderColor = option === button ? "#A98CA6" : "");
          modalRoot.querySelector(".modal-header h2").textContent = species === "cat" ? "已選擇小貓" : "已選擇小狗";
          let confirm = modalRoot.querySelector("#confirm-adopt");
          if (!confirm) {
            confirm = document.createElement("button");
            confirm.id = "confirm-adopt";
            confirm.className = "button button-primary";
            confirm.type = "button";
            confirm.style.width = "100%";
            confirm.style.marginTop = "14px";
            modalRoot.querySelector(".modal-panel").append(confirm);
          }
          confirm.textContent = "開始一起生活";
          confirm.onclick = () => adoptPet(species, input.value);
        }));
      },
    });
  }

  function adoptPet(species, name) {
    data.pet = normalizePet({ ...defaultPet(species), name: name || (species === "cat" ? "喵喵" : "汪汪") });
    persist();
    closeModal();
    renderPage();
    showToast(`${data.pet.name}來陪你記錄辛苦賺的錢錢了！`);
  }

  function openPetEditor() {
    const pet = data.pet || defaultPet();
    openModal(`<div class="modal-header"><div><h2>更換夥伴或修改名字</h2><p>你的經驗值和飼料會一起保留。</p></div><button class="modal-close" type="button" data-close-modal aria-label="關閉">×</button></div>
      <div class="adoption-options"><button class="adoption-option ${pet.species === "dog" ? "selected" : ""}" type="button" data-species="dog"><span class="adoption-art">${petImageDog(getLevel().level, "汪汪", true)}</span><strong>小狗・汪汪</strong><span>圓耳垂垂的小狗</span></button><button class="adoption-option ${pet.species === "cat" ? "selected" : ""}" type="button" data-species="cat"><span class="adoption-art">${petImageCat(getLevel().level, "喵喵")}</span><strong>小貓・喵喵</strong><span>尖耳朵的小貓</span></button></div>
      <div class="field" style="margin-top:16px"><label for="edit-pet-name">夥伴名字</label><input id="edit-pet-name" maxlength="16" value="${escapeHTML(pet.name)}"></div>
      <div class="modal-footer"><span class="summary-sub">Lv.${getLevel(pet.exp).level} · ${pet.exp} EXP · ${pet.food} 份飼料</span><div class="modal-footer-right"><button class="button button-primary" type="button" data-action="save-pet">儲存變更</button></div></div>`, {
      onOpen: () => modalRoot.querySelectorAll("[data-species]").forEach((button) => button.addEventListener("click", () => {
        modalRoot.querySelectorAll("[data-species]").forEach((option) => option.style.borderColor = option === button ? "#A98CA6" : "");
        modalRoot.dataset.species = button.dataset.species;
      })),
    });
    modalRoot.dataset.species = pet.species;
  }

  function beginPetNameEdit() {
    const button = pageContent.querySelector(".pet-name");
    if (!button || !data.pet) return;
    const input = document.createElement("input");
    input.className = "pet-name-input";
    input.type = "text";
    input.maxLength = 16;
    input.value = data.pet.name;
    input.setAttribute("aria-label", "寵物名字");
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      const name = input.value.trim();
      if (save && name) {
        data.pet.name = name;
        persist();
      }
      const nameButton = document.createElement("button");
      nameButton.className = "pet-name";
      nameButton.type = "button";
      nameButton.dataset.action = "edit-pet-name";
      nameButton.setAttribute("aria-label", "修改寵物名字");
      nameButton.textContent = data.pet.name;
      input.replaceWith(nameButton);
      if (save && name) showToast("寵物名字已更新");
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); finish(true); }
      else if (event.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    button.replaceWith(input);
    input.focus();
    input.select();
  }

  function editTargetModal() {
    openModal(`<div class="modal-header"><div><h2>設定月收入目標</h2><p>目標可以隨時調整，進度只作為溫柔參考。</p></div><button class="modal-close" type="button" data-close-modal aria-label="關閉">×</button></div>
      <form id="target-form"><div class="field"><label for="target-amount">每月目標金額</label><input id="target-amount" type="number" min="0" step="1000" value="${data.monthlyTarget}" required></div><div class="modal-footer"><span></span><div class="modal-footer-right"><button class="button button-secondary" type="button" data-close-modal>取消</button><button class="button button-primary" type="submit">儲存目標</button></div></div></form>`, {
      onOpen: () => modalRoot.querySelector("#target-form").addEventListener("submit", (event) => {
        event.preventDefault();
        data.monthlyTarget = Math.max(0, Number(modalRoot.querySelector("#target-amount").value) || 0);
        persist(); closeModal(); renderPage(); showToast("月收入目標已更新");
      }),
    });
  }

  function formCategoryOptions(type) {
    const history = [...new Set([...data.categories[type], ...data.entries.filter((entry) => entry.type === type).map((entry) => entry.category)])];
    return `<datalist id="category-options">${history.map((category) => `<option value="${escapeHTML(category)}">`).join("")}</datalist>`;
  }

  function openEntryForm(entry = null) {
    const isEdit = Boolean(entry);
    const current = entry || { type: "income", category: "薪資", date: todayISO(), amount: "", note: "", person: "", status: "pending", hours: 0, hourlyRate: data.hourlyRate };
    const templates = data.templates;
    const recentCategory = data.categories[current.type]?.[0] || (current.type === "income" ? "薪資" : "其他代墊");
    const category = current.category || recentCategory;
    const modalMarkup = `<div class="modal-header"><div><h2>${isEdit ? "編輯記錄" : "新增收支記錄"}</h2><p>每新增一筆記錄，萌寵會收到 1 份飼料。</p></div><button class="modal-close" type="button" data-close-modal aria-label="關閉">×</button></div>
      <form id="entry-form">
        <div class="field full" style="margin-bottom:14px"><span class="field-label">記錄類型</span><div class="segmented"><button type="button" class="${current.type === "income" ? "active" : ""}" data-type="income">薪資／進帳</button><button type="button" class="${current.type === "advance" ? "active" : ""}" data-type="advance">代墊款項</button></div><input id="entry-type" type="hidden" value="${current.type}"></div>
        ${!isEdit && templates.length ? `<div class="field full" id="work-template-list" style="margin-bottom:14px"><span class="field-label">常用工作</span><div class="template-row">${templates.map((template) => `<button class="template-chip" type="button" data-template="${escapeHTML(template.id)}">${escapeHTML(template.name)} · $${formatMoney(template.hourlyRate)}/時</button>`).join("")}</div></div>` : ""}
        <div class="form-grid">
          <div class="field"><label for="entry-category">分類</label><input id="entry-category" list="category-options" maxlength="30" value="${escapeHTML(category)}" placeholder="例如：薪資" required>${formCategoryOptions(current.type)}</div>
          <div class="field"><label for="entry-date">日期</label><input id="entry-date" type="date" value="${escapeHTML(current.date)}" required></div>
          ${current.type === "income" ? `<div class="field full" id="salary-mode-field"><span class="field-label">金額輸入方式</span><div class="segmented"><button type="button" data-mode="direct" class="${current.hours ? "" : "active"}">直接輸入金額</button><button type="button" data-mode="calculated" class="${current.hours ? "active" : ""}">時數 × 時薪</button></div><input id="amount-mode" type="hidden" value="${current.hours ? "calculated" : "direct"}"></div>
            <div class="field ${current.hours ? "" : "full"}" id="direct-amount-field" style="${current.hours ? "display:none" : ""}"><label for="entry-amount">金額</label><input id="entry-amount" type="number" min="0" step="1" value="${escapeHTML(current.amount)}" placeholder="輸入金額" ${current.hours ? "" : "required"}></div>
            <div class="field ${current.hours ? "" : "full"}" id="calculation-field" style="${current.hours ? "" : "display:none"}"><label>工時與時薪</label><div class="form-grid" style="grid-template-columns:1fr 1fr;gap:8px"><div class="field"><label class="summary-sub" for="entry-hours">工作時數</label><input id="entry-hours" type="number" min="0.25" step="0.25" value="${current.hours || 1}"><div class="quick-hours">${[1, 2, 3, 4, 8].map((hours) => `<button class="hour-chip ${Number(current.hours) === hours ? "selected" : ""}" type="button" data-hours="${hours}">${hours} 小時</button>`).join("")}</div></div><div class="field"><label class="summary-sub" for="entry-rate">時薪</label><input id="entry-rate" type="number" min="0" step="1" value="${current.hourlyRate || data.hourlyRate}"></div></div><div class="calculated-amount" id="calculated-amount">預估金額 $${formatMoney((Number(current.hours) || 1) * (Number(current.hourlyRate) || data.hourlyRate))}</div></div>` : `<div class="field"><label for="entry-amount">代墊金額</label><input id="entry-amount" type="number" min="0" step="1" value="${escapeHTML(current.amount)}" placeholder="輸入金額" required></div><div class="field"><label for="entry-person">代墊對象</label><input id="entry-person" maxlength="40" value="${escapeHTML(current.person)}" placeholder="例如：同學名字"></div>`}
          <div class="field full"><label for="entry-note">備註（選填）</label><textarea id="entry-note" maxlength="240" placeholder="補充記錄內容">${escapeHTML(current.note)}</textarea></div>
          ${!isEdit && current.type === "income" ? `<div class="field full" id="work-template-name-field"><label for="template-name">儲存為常用工作（選填）</label><div style="display:flex;gap:8px"><input id="template-name" maxlength="30" placeholder="例如：咖啡店晚班"><button class="button button-secondary button-small" id="save-template" type="button">儲存工作模板</button></div></div>` : ""}
          ${isEdit ? `<div class="field full"><span class="field-label">目前狀態</span><div><span class="status-pill ${current.status}">${current.status === "settled" ? "已核銷" : "待確認"}</span><span class="summary-sub">　可在總覽待確認清單核銷</span></div></div>` : ""}
        </div>
        <div class="modal-footer"><span class="summary-sub">${isEdit ? "修改記錄不會變更飼料數量" : "新記錄 +1 份飼料"}</span><div class="modal-footer-right"><button class="button button-secondary" type="button" data-close-modal>取消</button><button class="button button-primary" type="submit">${isEdit ? "儲存修改" : "新增記錄"}</button></div></div>
      </form>`;

    openModal(modalMarkup, {
      wide: true,
      onOpen: () => {
        const form = modalRoot.querySelector("#entry-form");
        const typeInput = modalRoot.querySelector("#entry-type");
        const setType = (type) => {
          typeInput.value = type;
          const activeButton = modalRoot.querySelector(`[data-type="${type}"]`);
          modalRoot.querySelectorAll("[data-type]").forEach((button) => button.classList.toggle("active", button === activeButton));
          const templatesField = modalRoot.querySelector("#work-template-list");
          const templateNameField = modalRoot.querySelector("#work-template-name-field");
          if (templatesField) templatesField.hidden = type !== "income";
          if (templateNameField) templateNameField.hidden = type !== "income";
          modalRoot.querySelector("#entry-category").value = type === "income" ? "薪資" : "其他代墊";
          modalRoot.querySelector("#entry-person")?.closest(".field")?.remove();
          modalRoot.querySelector("#entry-amount")?.closest(".field")?.remove();
          modalRoot.querySelector("#salary-mode-field")?.remove();
          modalRoot.querySelector("#calculation-field")?.remove();
          const dateField = modalRoot.querySelector("#entry-date").closest(".field");
          const fragment = document.createElement("div");
          fragment.className = "field";
          if (type === "advance") {
            fragment.innerHTML = `<label for="entry-amount">代墊金額</label><input id="entry-amount" type="number" min="0" step="1" placeholder="輸入金額" required>`;
            const person = document.createElement("div"); person.className = "field"; person.innerHTML = '<label for="entry-person">代墊對象</label><input id="entry-person" maxlength="40" placeholder="例如：同學名字">';
            dateField.after(fragment); fragment.after(person);
          } else {
            fragment.className = "field full"; fragment.id = "salary-mode-field"; fragment.innerHTML = `<span class="field-label">金額輸入方式</span><div class="segmented"><button type="button" data-mode="direct" class="active">直接輸入金額</button><button type="button" data-mode="calculated">時數 × 時薪</button></div><input id="amount-mode" type="hidden" value="direct">`;
            dateField.after(fragment);
            const amountField = document.createElement("div"); amountField.className = "field full"; amountField.id = "direct-amount-field"; amountField.innerHTML = '<label for="entry-amount">金額</label><input id="entry-amount" type="number" min="0" step="1" placeholder="輸入金額" required>';
            fragment.after(amountField);
            const calculation = document.createElement("div"); calculation.className = "field full"; calculation.id = "calculation-field"; calculation.style.display = "none"; calculation.innerHTML = `<label>工時與時薪</label><div class="form-grid" style="grid-template-columns:1fr 1fr;gap:8px"><div class="field"><label class="summary-sub" for="entry-hours">工作時數</label><input id="entry-hours" type="number" min="0.25" step="0.25" value="1"><div class="quick-hours">${[1,2,3,4,8].map((hours) => `<button class="hour-chip" type="button" data-hours="${hours}">${hours} 小時</button>`).join("")}</div></div><div class="field"><label class="summary-sub" for="entry-rate">時薪</label><input id="entry-rate" type="number" min="0" step="1" value="${data.hourlyRate}"></div></div><div class="calculated-amount" id="calculated-amount">預估金額 $${formatMoney(data.hourlyRate)}</div>`;
            amountField.after(calculation);
          }
          const newCategory = modalRoot.querySelector("#entry-category");
          newCategory.value = type === "income" ? "薪資" : "其他代墊";
          const datalist = modalRoot.querySelector("#category-options");
          datalist.innerHTML = [...new Set([...data.categories[type], ...data.entries.filter((entry) => entry.type === type).map((entry) => entry.category)])].map((item) => `<option value="${escapeHTML(item)}">`).join("");
          wireFormControls();
        };
        const wireFormControls = () => {
          modalRoot.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => {
            const chosen = button.dataset.mode;
            const amountMode = modalRoot.querySelector("#amount-mode");
            if (!amountMode) return;
            amountMode.value = chosen;
            modalRoot.querySelectorAll("[data-mode]").forEach((item) => item.classList.toggle("active", item === button));
            modalRoot.querySelector("#direct-amount-field").style.display = chosen === "direct" ? "" : "none";
            modalRoot.querySelector("#calculation-field").style.display = chosen === "calculated" ? "" : "none";
            modalRoot.querySelector("#entry-amount").required = chosen === "direct";
            updateCalculatedAmount();
          }));
          modalRoot.querySelectorAll("[data-hours]").forEach((button) => button.addEventListener("click", () => {
            modalRoot.querySelector("#entry-hours").value = button.dataset.hours;
            modalRoot.querySelectorAll("[data-hours]").forEach((item) => item.classList.toggle("selected", item === button));
            updateCalculatedAmount();
          }));
          modalRoot.querySelector("#entry-hours")?.addEventListener("input", updateCalculatedAmount);
          modalRoot.querySelector("#entry-rate")?.addEventListener("input", updateCalculatedAmount);
        };
        const updateCalculatedAmount = () => {
          const hours = Number(modalRoot.querySelector("#entry-hours")?.value) || 0;
          const rate = Number(modalRoot.querySelector("#entry-rate")?.value) || 0;
          const calculated = hours * rate;
          const output = modalRoot.querySelector("#calculated-amount");
          if (output) output.textContent = `預估金額 $${formatMoney(calculated)}`;
        };
        modalRoot.querySelectorAll("[data-type]").forEach((button) => button.addEventListener("click", () => {
          if (!isEdit && typeInput.value !== button.dataset.type) setType(button.dataset.type);
        }));
        wireFormControls();
        modalRoot.querySelectorAll("[data-template]").forEach((button) => button.addEventListener("click", () => {
          const template = templates.find((item) => item.id === button.dataset.template);
          if (!template) return;
          modalRoot.querySelector("#entry-category").value = template.category;
          const rate = modalRoot.querySelector("#entry-rate");
          if (rate && template.hourlyRate) rate.value = template.hourlyRate;
          if (rate) {
            modalRoot.querySelector('[data-mode="calculated"]')?.click();
            updateCalculatedAmount();
          }
          showToast(`已帶入「${template.name}」工作模板`);
        }));
        modalRoot.querySelector("#save-template")?.addEventListener("click", () => {
          const nameField = modalRoot.querySelector("#template-name");
          const name = nameField.value.trim();
          if (!name) { nameField.focus(); showToast("請先輸入工作名稱"); return; }
          const categoryValue = modalRoot.querySelector("#entry-category").value.trim() || "薪資";
          const rate = Number(modalRoot.querySelector("#entry-rate")?.value || data.hourlyRate);
          const existing = data.templates.find((item) => item.name === name);
          const template = { id: existing?.id || makeId(), name, category: categoryValue, hourlyRate: rate };
          if (existing) Object.assign(existing, template); else data.templates.push(template);
          persist();
          nameField.value = "";
          showToast(`已儲存「${name}」工作模板`);
        });
        if (isEdit && current.type === "income" && current.hours) updateCalculatedAmount();
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const type = typeInput.value;
          const modeValue = modalRoot.querySelector("#amount-mode")?.value;
          const hours = type === "income" && modeValue === "calculated" ? Number(modalRoot.querySelector("#entry-hours").value) : 0;
          const hourlyRate = type === "income" && modeValue === "calculated" ? Number(modalRoot.querySelector("#entry-rate").value) : 0;
          const amount = type === "income" && modeValue === "calculated" ? hours * hourlyRate : Number(modalRoot.querySelector("#entry-amount").value);
          if (!Number.isFinite(amount) || amount < 0 || (modeValue === "calculated" && (!hours || !hourlyRate))) {
            showToast("請確認金額、工時與時薪資料"); return;
          }
          const categoryValue = modalRoot.querySelector("#entry-category").value.trim();
          if (!categoryValue) { modalRoot.querySelector("#entry-category").focus(); return; }
          const updated = {
            id: entry?.id || makeId(), type, category: categoryValue,
            date: modalRoot.querySelector("#entry-date").value,
            amount: Math.round(amount), note: modalRoot.querySelector("#entry-note").value.trim(),
            person: type === "advance" ? modalRoot.querySelector("#entry-person")?.value.trim() || "" : "",
            status: entry?.status || "pending", hours, hourlyRate,
          };
          const duplicate = data.entries.findIndex((item) => item.id === updated.id);
          if (duplicate >= 0) data.entries[duplicate] = updated;
          else data.entries.push(updated);
          data.categories[type] = [...new Set([...(data.categories[type] || []), categoryValue])];
          if (hourlyRate > 0) data.hourlyRate = hourlyRate;
          if (!isEdit && data.pet) data.pet.food += 1;
          persist(); closeModal(); renderPage();
          if (!isEdit) showToast(`記錄已新增，${data.pet?.name || "萌寵"}收到 1 份飼料`);
          else showToast("記錄已更新");
        });
      },
    });
  }

  function settleEntry(id) {
    const entry = data.entries.find((item) => item.id === id);
    if (!entry || entry.status !== "pending") return;
    entry.status = "settled";
    if (data.pet) data.pet.exp += 30;
    persist();
    if (undoState?.timer) window.clearTimeout(undoState.timer);
    const action = { entryId: id, exp: data.pet ? 30 : 0 };
    const toast = showToast("已核銷完成，萌寵獲得 +30 EXP", { actionLabel: "復原", duration: 4000, onAction: () => undoSettlement(action) });
    action.timer = window.setTimeout(() => { if (undoState === action) undoState = null; }, 4000);
    undoState = action;
    renderPage();
    showMood("做得好！謝謝你把帳款確認好，我又長大一點了～", true, "jump");
    if (toast) toast.setAttribute("role", "status");
  }

  function undoSettlement(action) {
    const entry = data.entries.find((item) => item.id === action.entryId);
    if (!entry || entry.status !== "settled") { undoState = null; return; }
    entry.status = "pending";
    if (data.pet && action.exp) data.pet.exp = Math.max(0, data.pet.exp - action.exp);
    if (action.timer) window.clearTimeout(action.timer);
    undoState = null;
    persist(); renderPage(); showToast("已復原核銷，帳目與萌寵經驗已同步調整");
  }

  function feedPet() {
    if (!data.pet || data.pet.food < 1) return;
    data.pet.food -= 1;
    data.pet.exp += 15;
    persist();
    showMood(`${data.pet.name}開心地吃掉飼料，謝謝你的照顧！`, getLevel().level === 4, "feed");
  }

  function confirmDelete(id) {
    const entry = data.entries.find((item) => item.id === id);
    if (!entry || !window.confirm(`確定刪除「${entry.category}」這筆記錄嗎？`)) return;
    data.entries = data.entries.filter((item) => item.id !== id);
    persist(); renderPage(); showToast("記錄已刪除");
  }

  function loadSampleData() {
    if (data.entries.length && !window.confirm("目前已有記錄。仍要加入範例資料嗎？")) return;
    const sample = [
      { type: "income", category: "咖啡店薪資", date: todayISO(), amount: 5280, note: "本月排班薪資", person: "", status: "pending", hours: 24, hourlyRate: 220 },
      { type: "advance", category: "聚餐代墊", date: shiftDate(-10), amount: 860, note: "週末聚餐分帳", person: "小安", status: "pending", hours: 0, hourlyRate: 0 },
      { type: "income", category: "家教薪資", date: shiftDate(-4), amount: 1600, note: "數學家教 2 次", person: "", status: "settled", hours: 4, hourlyRate: 400 },
      { type: "advance", category: "影印費", date: shiftDate(-2), amount: 125, note: "課堂講義影印", person: "課堂同學", status: "pending", hours: 0, hourlyRate: 0 },
      { type: "income", category: "咖啡店薪資", date: shiftDate(-12), amount: 3520, note: "週末班薪資", person: "", status: "settled", hours: 16, hourlyRate: 220 },
    ].map((entry) => ({ id: makeId(), ...entry }));
    data.entries.push(...sample);
    for (const entry of sample) data.categories[entry.type] = [...new Set([...data.categories[entry.type], entry.category])];
    if (data.pet) data.pet.food += sample.length;
    data.templates.push({ id: makeId(), name: "咖啡店晚班", category: "咖啡店薪資", hourlyRate: 220 }, { id: makeId(), name: "數學家教", category: "家教薪資", hourlyRate: 400 });
    persist(); renderPage(); showToast("已加入 5 筆範例資料和 2 個工作模板");
  }

  function shiftDate(offset) {
    const date = new Date(`${todayISO()}T12:00:00`);
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function downloadBlob(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = filename; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportJSON() {
    const backup = { ...data, exportedAt: new Date().toISOString(), storageKey: STORAGE_KEY };
    downloadBlob(JSON.stringify(backup, null, 2), `肉球帳本PocketPet備份_${todayISO()}.json`, "application/json;charset=utf-8");
    showToast("JSON 備份已下載，包含萌寵進度");
  }

  function exportCSV() {
    const rows = [["日期", "類型", "分類", "金額", "備註", "代墊對象", "狀態", "工時", "時薪"]];
    for (const entry of data.entries) rows.push([entry.date, entry.type === "income" ? "薪資／進帳" : "代墊款項", entry.category, entry.amount, entry.note, entry.person, entry.status === "settled" ? "已核銷" : "待確認", entry.hours || "", entry.hourlyRate || ""]);
    const csv = rows.map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    downloadBlob(`\uFEFF${csv}`, `肉球帳本PocketPet明細_${todayISO()}.csv`, "text/csv;charset=utf-8");
    showToast("UTF-8 BOM CSV 已下載");
  }

  function mergeImport(imported) {
    const normalized = normalizeData(imported, { missingPetDefaults: false });
    const existing = new Map(data.entries.map((entry) => [entry.id, entry]));
    for (const entry of normalized.entries) {
      if (!existing.has(entry.id)) data.entries.push(entry);
    }
    for (const type of ["income", "advance"]) data.categories[type] = [...new Set([...data.categories[type], ...normalized.categories[type]])];
    for (const template of normalized.templates) if (!data.templates.some((item) => item.id === template.id || item.name === template.name)) data.templates.push(template);
    if (imported.pet) data.pet = normalized.pet;
    else if (!data.pet) data.pet = defaultPet();
    if (imported.monthlyTarget != null) data.monthlyTarget = normalized.monthlyTarget;
    if (imported.hourlyRate != null) data.hourlyRate = normalized.hourlyRate;
  }

  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => showToast("讀取檔案失敗，請再試一次");
    reader.onload = () => {
      let imported;
      try {
        imported = JSON.parse(String(reader.result));
        if (!imported || typeof imported !== "object" || (!Array.isArray(imported.entries) && !Array.isArray(imported.records) && !Array.isArray(imported.transactions))) throw new Error("Not a recognized backup");
      } catch {
        showToast("這個 JSON 備份格式無法辨識"); return;
      }
      const mode = document.getElementById("import-mode")?.value || "merge";
      if (mode === "replace" && !window.confirm("覆蓋還原會取代目前所有測試資料。要繼續嗎？")) return;
      if (mode === "replace") data = normalizeData(imported);
      else mergeImport(imported);
      persist(); renderPage();
      showToast(mode === "replace" ? "資料已覆蓋還原" : "資料已合併匯入");
      document.getElementById("import-file")?.setAttribute("value", "");
    };
    reader.readAsText(file, "UTF-8");
  }

  function clearAllData() {
    if (!window.confirm("確定要清空測試版的所有帳目與萌寵進度嗎？")) return;
    if (!window.confirm("最後確認一次：清空後無法復原，請確認已下載需要的備份。")) return;
    data = blankData();
    localStorage.removeItem(STORAGE_KEY);
    currentPage = "overview";
    renderPage();
    adoptionModal();
    showToast("測試資料已清空");
  }

  function clearFilters() {
    filters = { month: "", type: "all", status: "all", category: "all", query: "" };
    renderPage();
  }

  document.addEventListener("click", (event) => {
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) { setPage(pageButton.dataset.page); return; }
    const actionButton = event.target.closest("[data-action]");
    if (!actionButton) return;
    const action = actionButton.dataset.action;
    if (action === "new-entry") openEntryForm();
    else if (action === "edit-entry") openEntryForm(data.entries.find((entry) => entry.id === actionButton.dataset.id));
    else if (action === "delete-entry") confirmDelete(actionButton.dataset.id);
    else if (action === "settle") settleEntry(actionButton.dataset.id);
    else if (action === "feed") feedPet();
    else if (action === "pet") showMood(getDialogue(), getLevel().level === 4);
    else if (action === "edit-pet-name") beginPetNameEdit();
    else if (action === "edit-pet") openPetEditor();
    else if (action === "edit-target") editTargetModal();
    else if (action === "adopt") adoptionModal();
    else if (action === "sample-data") loadSampleData();
    else if (action === "export-json") exportJSON();
    else if (action === "export-csv") exportCSV();
    else if (action === "choose-import") document.getElementById("import-file")?.click();
    else if (action === "clear-data") clearAllData();
    else if (action === "clear-filters") clearFilters();
    else if (action === "save-pet") {
      const selectedSpecies = modalRoot.dataset.species || data.pet?.species || "dog";
      const name = modalRoot.querySelector("#edit-pet-name").value;
      data.pet = { ...data.pet, species: selectedSpecies, name: name.trim() || (selectedSpecies === "cat" ? "喵喵" : "汪汪") };
      persist(); closeModal(); renderPage(); showToast("夥伴資料已更新");
    }
  });

  document.getElementById("add-entry").addEventListener("click", () => openEntryForm());
  document.getElementById("export-shortcut").addEventListener("click", () => { setPage("backup"); });

  document.addEventListener("change", (event) => {
    const target = event.target;
    if (target.id === "filter-month") { filters.month = target.value; renderPage(); }
    else if (target.id === "filter-type") { filters.type = target.value; filters.category = "all"; renderPage(); }
    else if (target.id === "filter-status") { filters.status = target.value; renderPage(); }
    else if (target.id === "filter-category") { filters.category = target.value; renderPage(); }
    else if (target.id === "import-file") handleImportFile(target.files?.[0]);
  });

  document.addEventListener("input", (event) => {
    if (event.target.id === "filter-query") {
      filters.query = event.target.value;
      const position = event.target.selectionStart;
      renderPage();
      const next = document.getElementById("filter-query");
      next?.focus(); next?.setSelectionRange(position, position);
    }
  });

  let swipeStart = null;
  document.addEventListener("touchstart", (event) => {
    const item = event.target.closest(".pending-item");
    if (!item || !event.touches[0]) return;
    swipeStart = { id: item.dataset.entryId, x: event.touches[0].clientX, y: event.touches[0].clientY };
  }, { passive: true });
  document.addEventListener("touchend", (event) => {
    if (!swipeStart || !event.changedTouches[0]) return;
    const dx = event.changedTouches[0].clientX - swipeStart.x;
    const dy = event.changedTouches[0].clientY - swipeStart.y;
    if (dx > 75 && Math.abs(dy) < 55) settleEntry(swipeStart.id);
    swipeStart = null;
  }, { passive: true });

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch((error) => console.info("Offline cache registration unavailable.", error)));
  }

  renderPage();
  if (!data.pet) adoptionModal();
})();
