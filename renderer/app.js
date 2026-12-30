const webview = document.getElementById("fb-webview");
const urlBar = document.getElementById("url-bar");
const kwInput = document.getElementById("kw-input");
const tableWrap = document.getElementById("table-wrap");

const state = {
  isScanning: false,
  stopRequested: false,
  speedKey: "balanced",
  groupId: "",
  groupName: "Facebook Group",
  selectedPills: new Set(), // các từ khóa pill đang được chọn (điều kiện AND)
  batches: [], // [{ id, name, groupName, createdAt, posts: [...] }]
  activeBatchId: null,
  postsMap: new Map(), // của đợt đang mở
  seenContentHashes: new Set(),
  autoScrollTable: true
};

const SPEEDS = {
  safe: { min: 1500, max: 2200, label: "An toàn" },
  balanced: { min: 850, max: 1350, label: "Cân bằng" },
  fast: { min: 450, max: 800, label: "Nhanh" }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function logLine(msg) {
  const el = document.getElementById("log-box");
  const t = new Date().toTimeString().slice(0, 8);
  el.textContent += `[${t}] ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}

function simpleHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function normalizeForPhraseMatch(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[-_./\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function removeVietnameseTones(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function matchesExactPhrase(postText, phrase) {
  const normPhrase = normalizeForPhraseMatch(phrase);
  if (!normPhrase) return true;
  const normText = normalizeForPhraseMatch(postText);
  if (normText.includes(normPhrase)) return true;
  return removeVietnameseTones(normText).includes(removeVietnameseTones(normPhrase));
}

function makeContentFingerprint(text) {
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return `${cleaned.length}:${simpleHash(cleaned)}:${simpleHash(cleaned.slice(0, 160))}`;
}

// ====== PILL BUTTON CHỌN TỪ KHÓA (AND) ======
function parseKeywordsList() {
  const raw = kwInput.value || "";
  return Array.from(
    new Set(
      raw
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

function getSelectedKeywords() {
  const all = parseKeywordsList();
  const chosen = all.filter((k) => state.selectedPills.has(k));
  return chosen;
}

function renderKeywordPills() {
  const list = parseKeywordsList();
  const container = document.getElementById("kw-pills");
  if (!container) return;

  // Giữ lại các pill cũ vẫn còn trong danh sách; nếu mới chỉ có 1 từ khóa và chưa chọn gì thì tự chọn luôn
  for (const k of Array.from(state.selectedPills)) {
    if (!list.includes(k)) state.selectedPills.delete(k);
  }
  if (list.length === 1 && state.selectedPills.size === 0) {
    state.selectedPills.add(list[0]);
  }

  if (list.length === 0) {
    container.innerHTML = `<span class="pill-empty">Gõ từ khóa ở ô trên để hiện các nút chọn nhanh...</span>`;
    return;
  }

  container.innerHTML = list
    .map((kw) => {
      const active = state.selectedPills.has(kw);
      return `<button class="kw-pill-btn ${active ? "selected" : ""}" data-kw="${escHtml(kw)}">${active ? "✓ " : ""}${escHtml(kw)}</button>`;
    })
    .join("");

  container.querySelectorAll(".kw-pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kw = btn.getAttribute("data-kw");
      if (state.selectedPills.has(kw)) state.selectedPills.delete(kw);
      else state.selectedPills.add(kw);
      renderKeywordPills();
    });
  });
}

// ====== QUẢN LÝ CACHE THEO TỪNG ĐỢT (ĐỢT 1, ĐỢT 2, ĐỢT 3...) ======
function getActiveBatch() {
  return state.batches.find((b) => b.id === state.activeBatchId) || null;
}

function syncActiveBatchFromMemory() {
  const b = getActiveBatch();
  if (!b) return;
  b.posts = Array.from(state.postsMap.values());
  b.groupName = state.groupName || b.groupName;
}

async function persistBatchesToDisk() {
  syncActiveBatchFromMemory();
  try {
    await window.fbApp.saveBatchesCache({
      activeBatchId: state.activeBatchId,
      keywordsText: kwInput.value,
      selectedPills: Array.from(state.selectedPills),
      batches: state.batches
    });
  } catch {
    // Bỏ qua lỗi ghi nhẹ
  }
}

function loadBatchIntoMemory(batchId) {
  syncActiveBatchFromMemory();
  const target = state.batches.find((b) => b.id === batchId);
  if (!target) return;
  state.activeBatchId = target.id;
  state.postsMap = new Map();
  state.seenContentHashes = new Set();
  for (const p of target.posts || []) {
    state.postsMap.set(p.key, p);
    const fp = p.contentFp || makeContentFingerprint(p.text);
    if (fp) state.seenContentHashes.add(fp);
  }
  renderBatchesBar();
  renderTable(false);
  setStatusUI();
}

function createNewBatch(switchToIt = true) {
  syncActiveBatchFromMemory();
  const nextNum = state.batches.reduce((mx, b) => Math.max(mx, b.num || 0), 0) + 1;
  const newBatch = {
    id: `batch_${Date.now()}_${nextNum}`,
    num: nextNum,
    name: `Đợt ${nextNum}`,
    groupName: state.groupName,
    createdAt: new Date().toLocaleString("vi-VN"),
    posts: []
  };
  state.batches.push(newBatch);
  if (switchToIt) {
    loadBatchIntoMemory(newBatch.id);
    logLine(`Đã tạo ${newBatch.name} (dữ liệu các Đợt cũ vẫn được giữ nguyên).`);
  }
  persistBatchesToDisk();
}

function deleteBatch(batchId) {
  if (state.batches.length <= 1) {
    state.postsMap.clear();
    state.seenContentHashes.clear();
    syncActiveBatchFromMemory();
    renderBatchesBar();
    renderTable(false);
    setStatusUI();
    persistBatchesToDisk();
    return;
  }
  state.batches = state.batches.filter((b) => b.id !== batchId);
  if (state.activeBatchId === batchId) {
    loadBatchIntoMemory(state.batches[state.batches.length - 1].id);
  } else {
    renderBatchesBar();
  }
  persistBatchesToDisk();
}

function renderBatchesBar() {
  const el = document.getElementById("batches-list");
  if (!el) return;
  syncActiveBatchFromMemory();

  el.innerHTML = state.batches
    .map(
      (b) => `
    <div class="batch-tab ${b.id === state.activeBatchId ? "active" : ""}" data-batch-id="${escHtml(b.id)}">
      <span>${escHtml(b.name)} (${(b.posts || []).length})</span>
      <span class="batch-del" data-del-id="${escHtml(b.id)}" title="Xóa ${escHtml(b.name)}">✕</span>
    </div>`
    )
    .join("");

  el.querySelectorAll(".batch-tab").forEach((tab) => {
    tab.addEventListener("click", (e) => {
      if (e.target.classList.contains("batch-del")) return;
      if (state.isScanning) {
        logLine("Hãy bấm Dừng trước khi chuyển Đợt.");
        return;
      }
      loadBatchIntoMemory(tab.getAttribute("data-batch-id"));
    });
  });

  el.querySelectorAll(".batch-del").forEach((del) => {
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.isScanning) return;
      deleteBatch(del.getAttribute("data-del-id"));
    });
  });
}

// ====== CẬP NHẬT UI & BẢNG (TỰ CUỘN XUỐNG DƯỚI THEO BÀI MỚI) ======
function setStatusUI() {
  const badge = document.getElementById("status-badge");
  badge.classList.toggle("running", state.isScanning);
  badge.innerHTML = state.isScanning
    ? `<span class="dot"></span> Đang quét liên tục...`
    : `<span class="dot"></span> Sẵn sàng`;

  document.getElementById("btn-start-scan").disabled = state.isScanning;
  document.getElementById("btn-scan-selected").disabled = state.isScanning;
  document.getElementById("btn-stop-scan").disabled = !state.isScanning;
  const hasData = state.postsMap.size > 0;
  document.getElementById("btn-export-csv").disabled = state.isScanning || !hasData;
  document.getElementById("btn-export-md").disabled = state.isScanning || !hasData;
}

function renderTable(scrollToBottomIfAuto = true) {
  const tbody = document.getElementById("results-tbody");
  const filter = (document.getElementById("table-filter").value || "").toLowerCase().trim();
  const all = Array.from(state.postsMap.values());
  const withPhone = all.filter((p) => p.phones.length > 0).length;

  document.getElementById("stat-total").textContent = String(all.length);
  document.getElementById("stat-phone").textContent = String(withPhone);
  renderBatchesBar();

  const rows = filter
    ? all.filter((p) =>
        `${(p.keywords || []).join(" ")} ${p.title} ${p.text} ${p.author} ${p.phones.join(" ")} ${p.postUrl}`.toLowerCase().includes(filter)
      )
    : all;

  if (rows.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">Chưa có bài viết nào trong đợt này.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map(
      (p, idx) => `
    <tr>
      <td><b>${idx + 1}</b></td>
      <td><span class="pill" style="font-size:10px;display:inline-block;max-width:94px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml((p.keywords || []).join(" + "))}">${escHtml((p.keywords || []).join(" + ") || "-")}</span></td>
      <td>
        ${
          p.postUrl
            ? `<a class="link-btn" data-open-url="${escHtml(p.postUrl)}" title="${escHtml(p.postUrl)}">${escHtml(p.postUrl.replace(/^https?:\/\/(www\.)?facebook\.com/, "fb.com").slice(0, 30))}...</a>`
            : `<span style="color:#94a3b8;">(Chưa có link)</span>`
        }
      </td>
      <td>
        <div class="post-title">${escHtml(p.title)}</div>
        <div class="post-snippet">${escHtml(p.text)}</div>
      </td>
      <td><b>${escHtml(p.author)}</b>${p.time ? `<br/><span style="color:#64748b;font-size:11px;">${escHtml(p.time)}</span>` : ""}</td>
      <td style="color:#0f766e;font-weight:700;">${escHtml(p.phones.join(", ") || "-")}</td>
    </tr>`
    )
    .join("");

  tbody.querySelectorAll("a[data-open-url]").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const target = a.getAttribute("data-open-url");
      if (target) webview.loadURL(target);
    });
  });

  // Tự động trôi bảng xuống bài mới nhất khi đang quét
  if (scrollToBottomIfAuto && state.autoScrollTable && tableWrap) {
    tableWrap.scrollTop = tableWrap.scrollHeight;
  }
}

// ====== SCRIPT TRÍCH XUẤT BÊN TRONG WEBVIEW FACEBOOK ======
const INJECT_EXTRACT_SCRIPT = `
(() => {
  const clean = (s) => (s || "").replace(/\\u200B/g, "").replace(/\\r\\n/g, "\\n").trim();

  const url = new URL(window.location.href);
  const gm = url.pathname.match(/\\/groups\\/([^/?#]+)/i);
  const groupId = gm ? gm[1] : "";
  const qParam = url.searchParams.get("q") || "";
  let groupName = "";

  if (url.pathname.includes("/search")) {
    const spans = Array.from(document.querySelectorAll("span, div")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.left < 360 && r.top < 240 && r.height > 12 && r.height < 90;
    });
    for (const el of spans) {
      const m = clean(el.innerText).match(/^trong\\s+(.{3,120})$/i);
      if (m) { groupName = m[1].trim(); break; }
    }
  }
  if (!groupName) {
    const h1 = Array.from(document.querySelectorAll("h1")).find((h) => {
      const t = clean(h.innerText);
      return t && !/^(facebook|thông báo|notifications|tìm kiếm|kết quả tìm kiếm|search results)$/i.test(t);
    });
    groupName = h1 ? clean(h1.innerText) : document.title.replace(/^\\(\\d+\\)\\s*/, "").replace(/\\s*\\|\\s*Facebook$/i, "").trim();
  }

  const isGoodCard = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 280 && r.height >= 90 && clean(el.innerText).length >= 15;
  };

  let cards = [];
  const feed = document.querySelector("div[role='main'] div[role='feed'], div[role='feed']");
  if (feed) cards = Array.from(feed.children).filter(isGoodCard);
  if (cards.length === 0) {
    cards = Array.from(document.querySelectorAll("div[role='main'] div[role='article'], div[role='main'] div[aria-posinset], div[role='article']"))
      .filter((el) => isGoodCard(el) && !el.parentElement?.closest("div[role='article']"));
  }
  if (cards.length === 0) {
    const main = document.querySelector("div[role='main']") || document.body;
    const msgBlocks = Array.from(main.querySelectorAll("div[data-ad-preview='message'], div[data-ad-comet-preview='message'], div[data-ad-rendering-role='story_message']"));
    const set = new Set();
    for (const mb of msgBlocks) {
      let p = mb.parentElement, best = null;
      while (p && p !== main && p !== document.body) {
        const r = p.getBoundingClientRect();
        if (r.width >= 350 && r.width <= 950 && r.height >= 140 && r.height <= 3000) {
          best = p;
          if (/(thích|bình luận|chia sẻ|like|comment)/i.test(p.innerText || "")) break;
        }
        p = p.parentElement;
      }
      if (best) set.add(best);
    }
    cards = Array.from(set);
  }

  let expandedCount = 0;
  for (const art of cards) {
    const btns = art.querySelectorAll("div[role='button'], span[role='button'], a[role='button'], span, div");
    for (const b of btns) {
      if (b.dataset.fbAppExp || b.children.length > 1) continue;
      if (/^(xem thêm|see more|\\.\\.\\.\\s*xem thêm|\\.\\.\\.\\s*see more)$/i.test(clean(b.textContent))) {
        b.dataset.fbAppExp = "1";
        try { b.click(); expandedCount += 1; } catch {}
      }
    }
  }

  const cleanUrl = (raw) => {
    try {
      const u = new URL(raw, window.location.origin);
      const keep = ["multi_permalinks", "story_fbid", "id", "fbid"];
      const np = new URLSearchParams();
      for (const k of keep) if (u.searchParams.has(k)) np.set(k, u.searchParams.get(k));
      const qs = np.toString();
      return u.origin + u.pathname + (qs ? "?" + qs : "");
    } catch { return raw || ""; }
  };

  const isValidTimeLabel = (lbl) => {
    if (!lbl || lbl.length > 48) return false;
    if (/(có thể là hình ảnh|không có mô tả ảnh|may be an image|no photo description|mở phim trong)/i.test(lbl)) return false;
    return /(\\d+\\s*(phút|giờ|ngày|tuần|tháng|năm|m|h|d|w)\\b|tháng\\s*\\d+|lúc\\s*\\d{1,2}:\\d{2}|hôm qua|vừa xong|yesterday|just now)/i.test(lbl);
  };

  const posts = [];
  for (const art of cards) {
    let author = "";
    const aEl = art.querySelector("h2 a, h3 a, h4 a, strong a, a[role='link'] strong, span strong") || art.querySelector("h2 span, h3 span, h4 span");
    if (aEl) author = clean(aEl.textContent);

    let postUrl = "";
    let time = "";
    const allAnchors = Array.from(art.querySelectorAll("a[href]"));
    for (const a of allAnchors) {
      const lbl = clean(a.getAttribute("aria-label") || a.textContent);
      if (isValidTimeLabel(lbl) && !/\\/user\\//i.test(a.href)) {
        time = lbl;
        try {
          a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
          a.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        } catch {}
      }
    }

    for (const a of allAnchors) {
      const href = a.getAttribute("href") || "";
      if (/\\/posts\\/|\\/permalink\\/|multi_permalinks=|story_fbid=|fbid=|pfbid|\\/videos\\/|\\/reel\\/|\\/commerce\\/listing\\//i.test(href)) {
        postUrl = cleanUrl(a.href);
        if (!time) {
          const lbl = clean(a.getAttribute("aria-label") || a.textContent);
          if (isValidTimeLabel(lbl)) time = lbl;
        }
        break;
      }
    }
    if (!postUrl) {
      for (const a of allAnchors) {
        const href = a.getAttribute("href") || "";
        const lbl = clean(a.getAttribute("aria-label") || a.textContent);
        if (href && href !== "#" && !href.startsWith("javascript:") && /\\/groups\\//i.test(href) && !/\\/user\\//i.test(href) && isValidTimeLabel(lbl)) {
          postUrl = cleanUrl(a.href);
          break;
        }
      }
    }

    let text = "";
    const msgBox = art.querySelector("div[data-ad-preview='message'], div[data-ad-comet-preview='message'], div[data-ad-rendering-role='story_message']");
    if (msgBox) {
      text = clean(msgBox.innerText);
    } else {
      const lines = [];
      for (const n of art.querySelectorAll("div[dir='auto'], span[dir='auto']")) {
        if (n.closest("form") || n.closest("ul")) continue;
        const t = clean(n.innerText);
        if (!t || t.length < 4) continue;
        if (/^(thích|bình luận|chia sẻ|like|comment|share|xem thêm|see more|phù hợp nhất|tất cả cảm xúc|bình luận dưới tên)/i.test(t)) continue;
        if (author && t === author) continue;
        if (!lines.some((u) => u.includes(t) || t.includes(u))) lines.push(t);
      }
      text = lines.join("\\n");
    }

    if (!text || text.length < 8) continue;

    const firstLine = text.split("\\n").map((s) => s.trim()).find((s) => s.length >= 4) || text;
    const title = firstLine.length > 110 ? firstLine.slice(0, 107) + "..." : firstLine;

    const phones = Array.from(new Set((text.match(/(?:\\+84|0)(?:\\d[\\s.-]?){8,10}\\d/g) || []).map((p) => p.replace(/[\\s.-]+/g, ""))))
      .filter((p) => p.length >= 9 && p.length <= 12);
    const emails = Array.from(new Set(text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}/g) || []));

    posts.push({ author: author || "Không rõ", time, title, text, postUrl, phones, emails });
  }

  return {
    groupId,
    groupName,
    qParam,
    expandedCount,
    scrollHeight: document.documentElement.scrollHeight,
    posts
  };
})();
`;

function mergeExtractedPosts(res, requiredPills = []) {
  if (!res) return { added: 0, skipped: 0, dupContent: 0 };
  if (res.groupId) {
    state.groupId = res.groupId;
    document.getElementById("group-pill").textContent = `NHÓM: ${res.groupId}`;
  }
  if (res.groupName) {
    state.groupName = res.groupName;
    document.getElementById("group-title").textContent = res.groupName;
  }

  const exactAllEnabled = document.getElementById("chk-exact-phrase")?.checked !== false;
  const dedupContentEnabled = document.getElementById("chk-dedup-content")?.checked !== false;
  const activePills = requiredPills.length > 0 ? requiredPills : getSelectedKeywords();

  let added = 0;
  let skipped = 0;
  let dupContent = 0;

  for (const p of res.posts || []) {
    // ĐIỀU KIỆN AND: Bài viết PHẢI chứa TẤT CẢ các từ khóa pill đang chọn!
    if (exactAllEnabled && activePills.length > 0) {
      const fullContent = `${p.title}\n${p.text}`;
      const hasAll = activePills.every((ph) => matchesExactPhrase(fullContent, ph));
      if (!hasAll) {
        skipped += 1;
        continue;
      }
    }

    const kwLabels = activePills.length > 0 ? [...activePills] : [res.qParam || "(Trang này)"];
    const key = p.postUrl ? `url:${p.postUrl}` : `h:${simpleHash(`${p.author}|${p.text.slice(0, 180)}`)}`;
    const contentFp = makeContentFingerprint(p.text);

    if (!state.postsMap.has(key)) {
      if (dedupContentEnabled && contentFp && state.seenContentHashes.has(contentFp)) {
        dupContent += 1;
        continue;
      }
      if (contentFp) state.seenContentHashes.add(contentFp);
      state.postsMap.set(key, { key, contentFp, keywords: kwLabels, ...p });
      added += 1;
    } else {
      const old = state.postsMap.get(key);
      if (p.text.length > old.text.length) {
        old.text = p.text;
        old.title = p.title;
        old.phones = p.phones;
        old.emails = p.emails;
        if (contentFp) {
          old.contentFp = contentFp;
          state.seenContentHashes.add(contentFp);
        }
      }
      if (!old.postUrl && p.postUrl) old.postUrl = p.postUrl;
    }
  }

  if (added > 0) {
    renderTable(true);
  }
  return { added, skipped, dupContent };
}

async function waitForWebviewLoad(timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      webview.removeEventListener("did-stop-loading", finish);
      resolve();
    };
    webview.addEventListener("did-stop-loading", finish);
    setTimeout(finish, timeoutMs);
  });
}

async function scanLoopUntilStopped(requiredPills = []) {
  let round = 0;
  let lastPersistCount = state.postsMap.size;

  while (!state.stopRequested) {
    round += 1;
    try {
      const before = state.postsMap.size;
      const res1 = await webview.executeJavaScript(INJECT_EXTRACT_SCRIPT, true);
      const prevHeight = res1?.scrollHeight || 0;
      const m1 = mergeExtractedPosts(res1, requiredPills);
      let added = m1.added;
      let skipped = m1.skipped;
      let dupContent = m1.dupContent;

      if (res1 && res1.expandedCount > 0) {
        await sleep(420);
        const resExp = await webview.executeJavaScript(INJECT_EXTRACT_SCRIPT, true);
        const mExp = mergeExtractedPosts(resExp, requiredPills);
        added += mExp.added;
        skipped += mExp.skipped;
        dupContent += mExp.dupContent;
      }

      const stepY = randInt(950, 1450);
      await webview.executeJavaScript(
        `window.scrollBy({ top: ${stepY}, behavior: "smooth" });
         window.dispatchEvent(new WheelEvent("wheel", { deltaY: ${stepY}, bubbles: true }));`,
        true
      );

      const sp = SPEEDS[state.speedKey] || SPEEDS.balanced;
      await sleep(randInt(sp.min, sp.max));

      const res2 = await webview.executeJavaScript(INJECT_EXTRACT_SCRIPT, true);
      const m2 = mergeExtractedPosts(res2, requiredPills);
      added += m2.added;
      skipped += m2.skipped;
      dupContent += m2.dupContent;

      const after = state.postsMap.size;
      const heightChanged = (res2?.scrollHeight || 0) !== prevHeight;

      if (after === before && added === 0 && !heightChanged) {
        await webview.executeJavaScript(
          `window.scrollBy({ top: -350, behavior: "auto" });
           setTimeout(() => {
             window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
             window.dispatchEvent(new WheelEvent("wheel", { deltaY: 1200, bubbles: true }));
           }, 200);`,
          true
        );
        if (round % 3 === 0) {
          logLine(`Nhịp #${round} | Tiếp tục kéo sâu tìm bài khớp [${requiredPills.join(" + ") || "tất cả"}]...`);
        }
        await sleep(850);
      } else {
        const extra = [
          skipped ? `lọc ${skipped} thiếu từ` : "",
          dupContent ? `bỏ ${dupContent} trùng ND` : ""
        ].filter(Boolean).join(", ");
        logLine(`Nhịp #${round} | +${after - before} bài${extra ? ` (${extra})` : ""} | Tổng đợt này: ${after}`);
      }

      if (after - lastPersistCount >= 5) {
        lastPersistCount = after;
        await persistBatchesToDisk();
      }
    } catch (err) {
      logLine(`Lỗi nhịp #${round}: ${err.message} — tự thử tiếp...`);
      await sleep(900);
    }
  }
}

async function startScanSelectedPills(navigateFirst = true) {
  const chosen = getSelectedKeywords();
  if (navigateFirst) {
    if (chosen.length === 0) {
      logLine("Hãy gõ từ khóa ở ô trên rồi bấm chọn ít nhất 1 Pill từ khóa trước!");
      return;
    }
    const curUrl = webview.getURL() || urlBar.value;
    const m = curUrl.match(/\/groups\/([^/?#]+)/i);
    const gid = m ? m[1] : state.groupId;
    if (!gid) {
      logLine("Hãy mở 1 hội nhóm Facebook bên khung trái trước.");
      return;
    }
    const combinedQuery = chosen.join(" ");
    const target = `https://www.facebook.com/groups/${gid}/search/?q=${encodeURIComponent(combinedQuery)}`;
    logLine(`Mở tìm kiếm kết hợp [${chosen.join(" + ")}] trong nhóm...`);
    state.isScanning = true;
    state.stopRequested = false;
    state.autoScrollTable = true;
    setStatusUI();

    webview.loadURL(target);
    await waitForWebviewLoad(15000);
    await sleep(2200);
  } else {
    state.isScanning = true;
    state.stopRequested = false;
    state.autoScrollTable = true;
    setStatusUI();
  }

  logLine(`Đang quét liên tục (${getActiveBatch()?.name || "Đợt 1"}) — điều kiện phải chứa đủ: [${chosen.join(" + ") || "không lọc"}]. Chỉ dừng khi bạn bấm Dừng!`);
  await scanLoopUntilStopped(chosen);

  state.isScanning = false;
  await persistBatchesToDisk();
  setStatusUI();
  renderBatchesBar();
  logLine(`ĐÃ DỪNG! Đã tự lưu cache ${getActiveBatch()?.name} (${state.postsMap.size} bài).`);
}

// ====== XUẤT FILE ======
function escapeCsv(v) {
  const s = String(v ?? "").replace(/\r?\n/g, " ");
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sanitizeFileName(s) {
  return (s || "fb_group").replace(/[<>:"/\\|?*\x00-\x1F]/g, " ").replace(/\s+/g, "_").trim().slice(0, 55);
}

async function exportCsv(postsArray, labelName) {
  const headers = ["STT", "Đợt", "Từ khóa", "Link FB", "Tiêu đề", "Người đăng", "Thời gian", "SĐT", "Email", "Nội dung đầy đủ"];
  const lines = [headers.map(escapeCsv).join(",")];
  postsArray.forEach((p, i) => {
    lines.push(
      [i + 1, p._batchName || getActiveBatch()?.name || "Đợt 1", (p.keywords || []).join(" + "), p.postUrl, p.title, p.author, p.time, p.phones.join(" | "), p.emails.join(" | "), p.text]
        .map(escapeCsv)
        .join(",")
    );
  });

  const defaultName = `${sanitizeFileName(state.groupName)}_${sanitizeFileName(labelName)}.csv`;
  const res = await window.fbApp.saveExportFile({
    defaultName,
    content: "\uFEFF" + lines.join("\r\n"),
    filters: [{ name: "Excel CSV", extensions: ["csv"] }]
  });
  if (res.ok) logLine(`Đã lưu Excel (CSV): ${res.filePath}`);
}

async function exportMarkdownForAI() {
  const posts = Array.from(state.postsMap.values());
  const batchName = getActiveBatch()?.name || "Đợt 1";
  const chosen = getSelectedKeywords();
  const lines = [
    `# Dữ liệu bài viết nhóm Facebook: ${state.groupName} (${batchName})`,
    ``,
    `- **Bộ từ khóa (AND):** ${chosen.join(" + ") || "(Tất cả)"}`,
    `- **Tổng số bài:** ${posts.length}`,
    `- **Thời điểm xuất:** ${new Date().toLocaleString("vi-VN")}`,
    ``,
    `## Bảng mục lục nhanh (STT | Từ khóa | Tiêu đề | Link FB)`,
    `| STT | Từ khóa | Tiêu đề | Người đăng | SĐT | Link FB |`,
    `| --- | --- | --- | --- | --- | --- |`
  ];

  posts.forEach((p, i) => {
    lines.push(`| ${i + 1} | ${(p.keywords || []).join(" + ").replace(/\|/g, " ")} | ${p.title.replace(/\|/g, " ")} | ${p.author.replace(/\|/g, " ")} | ${p.phones.join(", ") || "-"} | ${p.postUrl || "-"} |`);
  });

  lines.push(``, `---`, ``, `## Chi tiết đầy đủ từng bài viết (để AI đọc & lọc chính xác)`);
  posts.forEach((p, i) => {
    lines.push(``, `### Bài ${i + 1}: ${p.title}`);
    lines.push(`- **Từ khóa khớp:** ${(p.keywords || []).join(" + ")}`);
    lines.push(`- **Link FB:** ${p.postUrl || "(Không có)"}`);
    lines.push(`- **Người đăng:** ${p.author}${p.time ? ` (${p.time})` : ""}`);
    if (p.phones.length > 0) lines.push(`- **SĐT:** ${p.phones.join(", ")}`);
    if (p.emails.length > 0) lines.push(`- **Email:** ${p.emails.join(", ")}`);
    lines.push(``, p.text, ``, `---`);
  });

  const defaultName = `${sanitizeFileName(state.groupName)}_${sanitizeFileName(batchName)}_AI.md`;
  const res = await window.fbApp.saveExportFile({
    defaultName,
    content: lines.join("\n"),
    filters: [{ name: "Markdown cho AI", extensions: ["md"] }]
  });
  if (res.ok) logLine(`Đã lưu Markdown AI: ${res.filePath}`);
}

async function exportAllBatchesCsv() {
  syncActiveBatchFromMemory();
  const merged = [];
  const seenKeys = new Set();
  const seenFps = new Set();
  for (const b of state.batches) {
    for (const p of b.posts || []) {
      const fp = p.contentFp || makeContentFingerprint(p.text);
      if (seenKeys.has(p.key) || (fp && seenFps.has(fp))) continue;
      seenKeys.add(p.key);
      if (fp) seenFps.add(fp);
      merged.push({ ...p, _batchName: b.name });
    }
  }
  if (merged.length === 0) {
    logLine("Chưa có bài viết nào trong các Đợt để gộp.");
    return;
  }
  await exportCsv(merged, `GOP_${state.batches.length}_DOT`);
}

// ====== KHỞI TẠO & GẮN SỰ KIỆN ======
async function initApp() {
  const cached = await window.fbApp.loadBatchesCache();
  if (cached?.ok && cached.data && Array.isArray(cached.data.batches) && cached.data.batches.length > 0) {
    state.batches = cached.data.batches;
    if (cached.data.keywordsText) kwInput.value = cached.data.keywordsText;
    if (Array.isArray(cached.data.selectedPills)) {
      state.selectedPills = new Set(cached.data.selectedPills);
    }
    const targetId = state.batches.some((b) => b.id === cached.data.activeBatchId)
      ? cached.data.activeBatchId
      : state.batches[0].id;
    loadBatchIntoMemory(targetId);
    logLine(`Đã khôi phục cache: ${state.batches.length} Đợt dữ liệu từ ổ E:.`);
  } else {
    createNewBatch(true);
  }
  renderKeywordPills();
  setStatusUI();
}

webview.addEventListener("did-navigate", (e) => {
  urlBar.value = e.url;
  const m = e.url.match(/\/groups\/([^/?#]+)/i);
  if (m) {
    state.groupId = m[1];
    document.getElementById("group-pill").textContent = `NHÓM: ${m[1]}`;
  }
});

webview.addEventListener("did-navigate-in-page", (e) => {
  urlBar.value = e.url;
  const m = e.url.match(/\/groups\/([^/?#]+)/i);
  if (m) {
    state.groupId = m[1];
    document.getElementById("group-pill").textContent = `NHÓM: ${m[1]}`;
  }
});

kwInput.addEventListener("input", () => {
  renderKeywordPills();
  persistBatchesToDisk();
});

document.getElementById("btn-pill-all").addEventListener("click", () => {
  parseKeywordsList().forEach((k) => state.selectedPills.add(k));
  renderKeywordPills();
  persistBatchesToDisk();
});

document.getElementById("btn-pill-none").addEventListener("click", () => {
  state.selectedPills.clear();
  renderKeywordPills();
  persistBatchesToDisk();
});

document.getElementById("btn-back").addEventListener("click", () => webview.goBack());
document.getElementById("btn-fwd").addEventListener("click", () => webview.goForward());
document.getElementById("btn-reload").addEventListener("click", () => webview.reload());
document.getElementById("btn-home-fb").addEventListener("click", () => webview.loadURL("https://www.facebook.com/groups/feed/"));

const goToUrl = () => {
  let u = urlBar.value.trim();
  if (!u) return;
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  webview.loadURL(u);
};
document.getElementById("btn-go").addEventListener("click", goToUrl);
urlBar.addEventListener("keydown", (e) => { if (e.key === "Enter") goToUrl(); });

document.getElementById("btn-search-group").addEventListener("click", () => {
  const chosen = getSelectedKeywords();
  const curUrl = webview.getURL() || urlBar.value;
  const m = curUrl.match(/\/groups\/([^/?#]+)/i);
  const gid = m ? m[1] : state.groupId;
  if (!gid) {
    logLine("Hãy mở 1 hội nhóm Facebook bên khung trái trước.");
    return;
  }
  if (chosen.length === 0) {
    logLine("Hãy bấm chọn ít nhất 1 Pill từ khóa trước.");
    return;
  }
  const target = `https://www.facebook.com/groups/${gid}/search/?q=${encodeURIComponent(chosen.join(" "))}`;
  logLine(`Mở tìm kiếm: [${chosen.join(" + ")}]`);
  webview.loadURL(target);
});

document.querySelectorAll("#speed-seg .seg-btn").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll("#speed-seg .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    state.speedKey = b.getAttribute("data-speed") || "balanced";
  });
});

document.getElementById("btn-scan-selected").addEventListener("click", () => startScanSelectedPills(true));
document.getElementById("btn-start-scan").addEventListener("click", () => startScanSelectedPills(false));
document.getElementById("btn-stop-scan").addEventListener("click", () => {
  state.stopRequested = true;
  logLine("Đang dừng quét và lưu cache...");
});

document.getElementById("btn-new-batch").addEventListener("click", () => {
  if (state.isScanning) {
    logLine("Hãy bấm Dừng trước khi tạo Đợt mới.");
    return;
  }
  createNewBatch(true);
});

document.getElementById("btn-clear").addEventListener("click", () => {
  if (state.isScanning) return;
  state.postsMap.clear();
  state.seenContentHashes.clear();
  renderTable(false);
  setStatusUI();
  persistBatchesToDisk();
  logLine(`Đã xóa dữ liệu của ${getActiveBatch()?.name || "Đợt hiện tại"}.`);
});

// Nút bấm 1 phát Lên đầu & Xuống cuối bảng + tự phát hiện người dùng cuộn tay
document.getElementById("btn-scroll-top").addEventListener("click", () => {
  state.autoScrollTable = false;
  tableWrap.scrollTo({ top: 0, behavior: "smooth" });
});

document.getElementById("btn-scroll-bottom").addEventListener("click", () => {
  state.autoScrollTable = true;
  tableWrap.scrollTo({ top: tableWrap.scrollHeight, behavior: "smooth" });
});

tableWrap.addEventListener("scroll", () => {
  const nearBottom = tableWrap.scrollHeight - tableWrap.scrollTop - tableWrap.clientHeight < 60;
  state.autoScrollTable = nearBottom;
});

document.getElementById("table-filter").addEventListener("input", () => renderTable(false));
document.getElementById("btn-export-csv").addEventListener("click", () => exportCsv(Array.from(state.postsMap.values()), getActiveBatch()?.name || "Dot_1"));
document.getElementById("btn-export-md").addEventListener("click", exportMarkdownForAI);
document.getElementById("btn-export-all-batches").addEventListener("click", exportAllBatchesCsv);
document.getElementById("btn-open-folder").addEventListener("click", () => window.fbApp.openOutputFolder());

initApp();

// ============================================================================
// ==================== CHẾ ĐỘ 2: QUÉT TRANG CÁ NHÂN (AI) ====================
// ============================================================================
const profTableWrap = document.getElementById("prof-table-wrap");

const profileState = {
  isScanning: false,
  stopRequested: false,
  speedKey: "balanced",
  autoScroll: true,
  profileName: "",
  profileUrl: "",
  bio: "",
  introItems: [],
  postsMap: new Map(), // key -> { key, time, text, title, postUrl, imageUrls, videoUrls, stats }
  allImageUrls: new Set(),
  allVideoUrls: new Set(),
  lastExportDir: ""
};

// Chuyển qua lại giữa 2 chế độ Hội Nhóm / Trang Cá Nhân
document.querySelectorAll(".mode-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (state.isScanning || profileState.isScanning) {
      logLine("Hãy bấm Dừng trước khi chuyển chế độ.");
      return;
    }
    document.querySelectorAll(".mode-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const mode = tab.getAttribute("data-mode");
    document.getElementById("pane-group")?.classList.toggle("active", mode === "group");
    document.getElementById("pane-profile")?.classList.toggle("active", mode === "profile");
  });
});

document.querySelectorAll("#prof-speed-seg .seg-btn").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll("#prof-speed-seg .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    profileState.speedKey = b.getAttribute("data-speed") || "balanced";
  });
});

const INJECT_PROFILE_EXTRACT_SCRIPT = `
(() => {
  const clean = (s) => (s || "").replace(/\\u200B/g, "").replace(/\\r\\n/g, "\\n").trim();

  // 1. Thông tin trang cá nhân (Tên, URL, Tiểu sử, Giới thiệu)
  const profileUrl = window.location.href.split("?")[0] + (window.location.search.includes("id=") ? "?" + new URLSearchParams(window.location.search).toString() : "");
  let profileName = "";
  const h1s = Array.from(document.querySelectorAll("h1"));
  for (const h1 of h1s) {
    const t = clean(h1.innerText);
    if (t && t.length > 1 && !/^(facebook|thông báo|notifications)$/i.test(t)) {
      profileName = t.split("\\n")[0].trim();
      break;
    }
  }
  if (!profileName) {
    profileName = document.title.replace(/^\\(\\d+\\)\\s*/, "").replace(/\\s*\\|\\s*Facebook$/i, "").trim();
  }

  // Lấy mục Giới thiệu (Intro / Bio) ở cột trái trang cá nhân
  const introItems = [];
  const introKeywords = /(sống tại|đến từ|làm việc tại|từng làm việc|học tại|từng học|người theo dõi|có .* người theo dõi|tham gia vào|độc thân|đã kết hôn|hẹn hò|lives in|from |works at|studied at|followed by)/i;
  const spans = Array.from(document.querySelectorAll("div[role='main'] span, div[role='main'] li"));
  for (const sp of spans) {
    if (sp.children.length > 3) continue;
    const r = sp.getBoundingClientRect();
    if (r.top > 1200 || r.width < 80) continue;
    const txt = clean(sp.innerText);
    if (txt && txt.length >= 6 && txt.length <= 160 && introKeywords.test(txt)) {
      if (!introItems.some((x) => x.includes(txt) || txt.includes(x))) {
        introItems.push(txt);
      }
    }
  }

  // 2. Lấy các bài viết trên tường cá nhân (3 tầng)
  const isGoodCard = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 300 && r.height >= 100 && clean(el.innerText).length >= 10;
  };

  let cards = [];
  const feed = document.querySelector("div[role='main'] div[role='feed'], div[role='feed']");
  if (feed) cards = Array.from(feed.children).filter(isGoodCard);
  if (cards.length === 0) {
    cards = Array.from(document.querySelectorAll("div[role='main'] div[role='article'], div[role='main'] div[aria-posinset]"))
      .filter((el) => isGoodCard(el) && !el.parentElement?.closest("div[role='article']"));
  }
  if (cards.length === 0) {
    const main = document.querySelector("div[role='main']") || document.body;
    const msgBlocks = Array.from(main.querySelectorAll("div[data-ad-preview='message'], div[data-ad-comet-preview='message'], div[data-ad-rendering-role='story_message']"));
    const set = new Set();
    for (const mb of msgBlocks) {
      let p = mb.parentElement, best = null;
      while (p && p !== main && p !== document.body) {
        const r = p.getBoundingClientRect();
        if (r.width >= 350 && r.width <= 950 && r.height >= 140 && r.height <= 3200) {
          best = p;
          if (/(thích|bình luận|chia sẻ|like|comment)/i.test(p.innerText || "")) break;
        }
        p = p.parentElement;
      }
      if (best) set.add(best);
    }
    cards = Array.from(set);
  }

  // 3. Tự bấm nút "Xem thêm" / "See more"
  let expandedCount = 0;
  for (const art of cards) {
    const btns = art.querySelectorAll("div[role='button'], span[role='button'], a[role='button'], span, div");
    for (const b of btns) {
      if (b.dataset.fbProfExp || b.children.length > 1) continue;
      if (/^(xem thêm|see more|\\.\\.\\.\\s*xem thêm|\\.\\.\\.\\s*see more)$/i.test(clean(b.textContent))) {
        b.dataset.fbProfExp = "1";
        try { b.click(); expandedCount += 1; } catch {}
      }
    }
  }

  const cleanUrl = (raw) => {
    try {
      const u = new URL(raw, window.location.origin);
      const keep = ["story_fbid", "id", "fbid", "v"];
      const np = new URLSearchParams();
      for (const k of keep) if (u.searchParams.has(k)) np.set(k, u.searchParams.get(k));
      const qs = np.toString();
      return u.origin + u.pathname + (qs ? "?" + qs : "");
    } catch { return raw || ""; }
  };

  const isValidTimeLabel = (lbl) => {
    if (!lbl || lbl.length > 48) return false;
    if (/(có thể là hình ảnh|không có mô tả ảnh|may be an image|no photo description)/i.test(lbl)) return false;
    return /(\\d+\\s*(phút|giờ|ngày|tuần|tháng|năm|m|h|d|w)\\b|tháng\\s*\\d+|lúc\\s*\\d{1,2}:\\d{2}|hôm qua|vừa xong|yesterday|just now)/i.test(lbl);
  };

  const posts = [];
  for (const art of cards) {
    let postUrl = "";
    let time = "";
    const allAnchors = Array.from(art.querySelectorAll("a[href]"));

    for (const a of allAnchors) {
      const lbl = clean(a.getAttribute("aria-label") || a.textContent);
      if (isValidTimeLabel(lbl)) {
        time = lbl;
        try {
          a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
          a.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        } catch {}
      }
    }

    const videoUrls = [];
    for (const a of allAnchors) {
      const href = a.getAttribute("href") || "";
      if (/\\/videos\\/|\\/reel\\/|\\/watch\\//i.test(href)) {
        const vu = cleanUrl(a.href);
        if (vu && !videoUrls.includes(vu)) videoUrls.push(vu);
      }
      if (!postUrl && /\\/posts\\/|\\/permalink\\/|story_fbid=|fbid=|pfbid|\\/videos\\/|\\/reel\\/|\\/photo/i.test(href)) {
        postUrl = cleanUrl(a.href);
      }
    }

    // Lấy nội dung text bài viết
    let text = "";
    const msgBox = art.querySelector("div[data-ad-preview='message'], div[data-ad-comet-preview='message'], div[data-ad-rendering-role='story_message']");
    if (msgBox) {
      text = clean(msgBox.innerText);
    } else {
      const lines = [];
      for (const n of art.querySelectorAll("div[dir='auto'], span[dir='auto']")) {
        if (n.closest("form") || n.closest("ul")) continue;
        const t = clean(n.innerText);
        if (!t || t.length < 4) continue;
        if (/^(thích|bình luận|chia sẻ|like|comment|share|xem thêm|see more|phù hợp nhất|tất cả cảm xúc|bình luận dưới tên)/i.test(t)) continue;
        if (profileName && t === profileName) continue;
        if (!lines.some((u) => u.includes(t) || t.includes(u))) lines.push(t);
      }
      text = lines.join("\\n");
    }

    // Lấy tất cả ảnh nội dung thật (bỏ qua avatar nhỏ, emoji, icon)
    const imageUrls = [];
    const imageAlts = [];
    for (const img of art.querySelectorAll("img")) {
      const src = img.currentSrc || img.src || "";
      if (!src || !/^https?:\\/\\//i.test(src)) continue;
      if (/(emoji\\.php|rsrc\\.php|static\\.xx\\.fbcdn\\.net\\/images\\/emoji)/i.test(src)) continue;
      const r = img.getBoundingClientRect();
      const w = Math.max(img.naturalWidth || 0, r.width || 0);
      const h = Math.max(img.naturalHeight || 0, r.height || 0);
      if (w < 110 || h < 110) continue; // lọc avatar & icon
      if (!imageUrls.includes(src)) {
        imageUrls.push(src);
        const alt = clean(img.getAttribute("alt"));
        if (alt && !/^(không có mô tả ảnh|no photo description)/i.test(alt)) {
          imageAlts.push(alt);
        }
      }
    }

    // Kiểm tra có thẻ video inline không
    const hasVideoTag = !!art.querySelector("video");
    if (hasVideoTag && videoUrls.length === 0 && postUrl) {
      videoUrls.push(postUrl);
    }

    if (!text && imageUrls.length === 0 && videoUrls.length === 0) continue;

    const firstLine = (text || imageAlts[0] || (videoUrls.length ? "[Bài đăng Video/Reel]" : "[Bài đăng Hình ảnh]"))
      .split("\\n").map((s) => s.trim()).find((s) => s.length >= 2) || "[Bài đăng]";
    const title = firstLine.length > 100 ? firstLine.slice(0, 97) + "..." : firstLine;

    posts.push({
      time,
      title,
      text,
      postUrl,
      imageUrls,
      imageAlts,
      videoUrls
    });
  }

  return {
    profileName,
    profileUrl,
    introItems,
    expandedCount,
    scrollHeight: document.documentElement.scrollHeight,
    posts
  };
})();
`;

function setProfileUIState() {
  const badge = document.getElementById("status-badge");
  badge.classList.toggle("running", profileState.isScanning);
  badge.innerHTML = profileState.isScanning
    ? `<span class="dot"></span> Đang quét trang cá nhân...`
    : `<span class="dot"></span> Sẵn sàng`;

  document.getElementById("btn-prof-start").disabled = profileState.isScanning;
  document.getElementById("btn-prof-stop").disabled = !profileState.isScanning;
  document.getElementById("btn-prof-export").disabled = profileState.isScanning || profileState.postsMap.size === 0;
}

function renderProfileTable(scrollBottom = true) {
  const tbody = document.getElementById("prof-tbody");
  const posts = Array.from(profileState.postsMap.values());

  document.getElementById("prof-stat-posts").textContent = String(posts.length);
  document.getElementById("prof-stat-imgs").textContent = String(profileState.allImageUrls.size);
  document.getElementById("prof-stat-vids").textContent = String(profileState.allVideoUrls.size);
  document.getElementById("btn-prof-export").disabled = profileState.isScanning || posts.length === 0;

  if (posts.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">Chưa có bài đăng nào. Mở 1 trang cá nhân Facebook bên trái rồi bấm <b>▶ Quét trang cá nhân</b>.</td></tr>`;
    return;
  }

  tbody.innerHTML = posts
    .map(
      (p, i) => `
    <tr>
      <td><b>${i + 1}</b></td>
      <td style="font-size:11.5px;color:#475569;">${escHtml(p.time || "-")}</td>
      <td>
        <div class="post-title">${escHtml(p.title)}</div>
        <div class="post-snippet">${escHtml(p.text || p.imageAlts.join(" | ") || "")}</div>
      </td>
      <td>
        ${p.imageUrls.length > 0 ? `<span class="media-tag media-tag-img">🖼 ${p.imageUrls.length} ảnh</span>` : ""}
        ${p.videoUrls.length > 0 ? `<span class="media-tag media-tag-vid">🎬 ${p.videoUrls.length} video</span>` : ""}
        ${p.imageUrls.length === 0 && p.videoUrls.length === 0 ? `<span style="color:#94a3b8;">Văn bản</span>` : ""}
      </td>
      <td>
        ${
          p.postUrl
            ? `<a class="link-btn" data-prof-url="${escHtml(p.postUrl)}">${escHtml(p.postUrl.replace(/^https?:\/\/(www\.)?facebook\.com/, "fb.com").slice(0, 26))}...</a>`
            : `<span style="color:#94a3b8;">-</span>`
        }
      </td>
    </tr>`
    )
    .join("");

  tbody.querySelectorAll("a[data-prof-url]").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      webview.loadURL(a.getAttribute("data-prof-url"));
    });
  });

  if (scrollBottom && profileState.autoScroll && profTableWrap) {
    profTableWrap.scrollTop = profTableWrap.scrollHeight;
  }
}

function mergeProfileResult(res) {
  if (!res) return 0;
  if (res.profileName) {
    profileState.profileName = res.profileName;
    profileState.profileUrl = res.profileUrl || webview.getURL();
    document.getElementById("prof-name").textContent = res.profileName;
  }
  if (Array.isArray(res.introItems) && res.introItems.length > 0) {
    for (const item of res.introItems) {
      if (!profileState.introItems.includes(item)) profileState.introItems.push(item);
    }
    document.getElementById("prof-intro-box").textContent = profileState.introItems.join(" • ");
  }

  let added = 0;
  for (const p of res.posts || []) {
    const key = p.postUrl
      ? `url:${p.postUrl}`
      : `h:${simpleHash(`${p.time}|${p.text.slice(0, 180)}|${p.imageUrls[0] || ""}`)}`;

    for (const img of p.imageUrls || []) profileState.allImageUrls.add(img);
    for (const vid of p.videoUrls || []) profileState.allVideoUrls.add(vid);

    if (!profileState.postsMap.has(key)) {
      profileState.postsMap.set(key, { key, ...p });
      added += 1;
    } else {
      const old = profileState.postsMap.get(key);
      if ((p.text || "").length > (old.text || "").length) {
        old.text = p.text;
        old.title = p.title;
      }
      if ((p.imageUrls || []).length > (old.imageUrls || []).length) old.imageUrls = p.imageUrls;
      if ((p.videoUrls || []).length > (old.videoUrls || []).length) old.videoUrls = p.videoUrls;
      if (!old.postUrl && p.postUrl) old.postUrl = p.postUrl;
    }
  }
  if (added > 0) renderProfileTable(true);
  return added;
}

async function detectCurrentProfile() {
  try {
    const res = await webview.executeJavaScript(INJECT_PROFILE_EXTRACT_SCRIPT, true);
    if (res?.profileName) {
      profileState.profileName = res.profileName;
      profileState.profileUrl = res.profileUrl;
      document.getElementById("prof-name").textContent = res.profileName;
    }
    if (res?.introItems?.length) {
      profileState.introItems = Array.from(new Set([...profileState.introItems, ...res.introItems]));
      document.getElementById("prof-intro-box").textContent = profileState.introItems.join(" • ");
    }
    logLine(`Đã nhận diện trang cá nhân: ${profileState.profileName || "(Chưa rõ)"}`);
  } catch (err) {
    logLine(`Không đọc được trang cá nhân: ${err.message}`);
  }
}

async function startProfileScan() {
  profileState.isScanning = true;
  profileState.stopRequested = false;
  profileState.autoScroll = true;
  setProfileUIState();
  logLine(`Bắt đầu quét Trang Cá Nhân (${SPEEDS[profileState.speedKey].label}). Chỉ dừng khi bạn bấm Dừng!`);

  let round = 0;
  while (!profileState.stopRequested) {
    round += 1;
    try {
      const before = profileState.postsMap.size;
      const res1 = await webview.executeJavaScript(INJECT_PROFILE_EXTRACT_SCRIPT, true);
      const prevH = res1?.scrollHeight || 0;
      let added = mergeProfileResult(res1);

      if (res1 && res1.expandedCount > 0) {
        await sleep(420);
        const resExp = await webview.executeJavaScript(INJECT_PROFILE_EXTRACT_SCRIPT, true);
        added += mergeProfileResult(resExp);
      }

      const stepY = randInt(950, 1450);
      await webview.executeJavaScript(
        `window.scrollBy({ top: ${stepY}, behavior: "smooth" });
         window.dispatchEvent(new WheelEvent("wheel", { deltaY: ${stepY}, bubbles: true }));`,
        true
      );

      const sp = SPEEDS[profileState.speedKey] || SPEEDS.balanced;
      await sleep(randInt(sp.min, sp.max));

      const res2 = await webview.executeJavaScript(INJECT_PROFILE_EXTRACT_SCRIPT, true);
      added += mergeProfileResult(res2);

      const after = profileState.postsMap.size;
      if (after === before && added === 0 && (res2?.scrollHeight || 0) === prevH) {
        await webview.executeJavaScript(
          `window.scrollBy({ top: -350, behavior: "auto" });
           setTimeout(() => {
             window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
             window.dispatchEvent(new WheelEvent("wheel", { deltaY: 1200, bubbles: true }));
           }, 200);`,
          true
        );
        if (round % 3 === 0) {
          logLine(`Trang cá nhân #${round} | Đang kéo sâu chờ Facebook tải thêm bài...`);
        }
        await sleep(900);
      } else {
        logLine(`Trang cá nhân #${round} | +${after - before} bài | Tổng: ${after} bài, ${profileState.allImageUrls.size} ảnh, ${profileState.allVideoUrls.size} video`);
      }
    } catch (err) {
      logLine(`Lỗi quét trang cá nhân #${round}: ${err.message}`);
      await sleep(900);
    }
  }

  profileState.isScanning = false;
  setProfileUIState();
  logLine(`ĐÃ DỪNG QUÉT TRANG CÁ NHÂN! Tổng: ${profileState.postsMap.size} bài, ${profileState.allImageUrls.size} ảnh, ${profileState.allVideoUrls.size} video.`);
}

async function exportProfileDossierBundle() {
  const posts = Array.from(profileState.postsMap.values());
  if (posts.length === 0) return;

  const downloadImages = document.getElementById("chk-prof-download-img")?.checked !== false;
  const safeName = sanitizeFileName(profileState.profileName || "Khach_Hang");
  const dateStr = new Date().toISOString().slice(0, 10);
  const folderName = `HO_SO_${safeName}_${dateStr}`;

  // Ánh xạ mỗi URL ảnh thành file IMG_0001.jpg ...
  const urlToFile = new Map();
  const imageTasks = [];
  let imgIdx = 0;

  const mappedPosts = posts.map((p) => {
    const savedImages = [];
    for (const u of p.imageUrls || []) {
      if (!urlToFile.has(u)) {
        imgIdx += 1;
        const fname = `IMG_${String(imgIdx).padStart(4, "0")}.jpg`;
        urlToFile.set(u, fname);
        if (downloadImages) imageTasks.push({ url: u, fileName: fname });
      }
      savedImages.push(`images/${urlToFile.get(u)}`);
    }
    return { ...p, savedImages };
  });

  // Tạo file Markdown tối ưu sẵn Prompt cho AI Agent phân tích khách hàng
  const mdLines = [
    `# HỒ SƠ PHÂN TÍCH KHÁCH HÀNG (AI AGENT READY): ${profileState.profileName}`,
    ``,
    `> **HƯỚNG DẪN CHO AI AGENT (PROMPT TỰ ĐỘNG):**`,
    `> Dựa trên toàn bộ tiểu sử, bài đăng, mô tả hình ảnh và video bên dưới của khách hàng **${profileState.profileName}**, hãy phân tích nhanh và trả về báo cáo có cấu trúc gồm:`,
    `> 1. **Chân dung khách hàng:** Nghề nghiệp/lĩnh vực, nơi sinh sống, độ tuổi ước đoán, phong cách sống.`,
    `> 2. **Sở thích & Mối quan tâm nổi bật:** Các chủ đề họ hay đăng, chia sẻ hoặc thảo luận.`,
    `> 3. **Nỗi đau (Pain Points) & Nhu cầu mua hàng tiềm ẩn:** Họ đang cần gì, hay phàn nàn hoặc tìm mua sản phẩm/dịch vụ nào?`,
    `> 4. **Đánh giá tiềm năng & Mức chi tiêu dự kiến:** Thấp / Trung bình / Cao kèm dẫn chứng từ bài đăng.`,
    `> 5. **Gợi ý kịch bản tiếp cận & Chào hàng cá nhân hóa:** Mở lời thế nào cho tự nhiên, chạm đúng điểm quan tâm nhất.`,
    ``,
    `---`,
    ``,
    `## 1. Thông tin tổng quan trang cá nhân`,
    `- **Tên hiển thị:** ${profileState.profileName}`,
    `- **Link Facebook:** ${profileState.profileUrl}`,
    `- **Thời điểm quét:** ${new Date().toLocaleString("vi-VN")}`,
    `- **Tổng dữ liệu thu thập:** ${mappedPosts.length} bài viết · ${imgIdx} hình ảnh · ${profileState.allVideoUrls.size} video/reel`,
    ``
  ];

  if (profileState.introItems.length > 0) {
    mdLines.push(`### Giới thiệu & Tiểu sử công khai`);
    profileState.introItems.forEach((it) => mdLines.push(`- ${it}`));
    mdLines.push(``);
  }

  mdLines.push(`---`, ``, `## 2. Toàn bộ bài đăng, hình ảnh & video (mới nhất → cũ hơn)`);
  mappedPosts.forEach((p, idx) => {
    mdLines.push(``, `### Bài ${idx + 1}${p.time ? ` — ${p.time}` : ""}`);
    if (p.postUrl) mdLines.push(`- **Link bài viết:** ${p.postUrl}`);
    if (p.savedImages.length > 0) {
      mdLines.push(`- **Hình ảnh đính kèm (${p.savedImages.length}):** ${p.savedImages.map((f) => `\`${f}\``).join(", ")}`);
    }
    if (p.imageAlts && p.imageAlts.length > 0) {
      mdLines.push(`- **Mô tả nội dung ảnh (AI Alt):** ${p.imageAlts.join(" | ")}`);
    }
    if (p.videoUrls && p.videoUrls.length > 0) {
      mdLines.push(`- **Video / Reel:** ${p.videoUrls.join(" , ")}`);
    }
    if (p.text) {
      mdLines.push(``, p.text);
    }
    mdLines.push(``, `---`);
  });

  const jsonContent = JSON.stringify(
    {
      profileName: profileState.profileName,
      profileUrl: profileState.profileUrl,
      introItems: profileState.introItems,
      exportedAt: new Date().toLocaleString("vi-VN"),
      totalPosts: mappedPosts.length,
      totalImages: imgIdx,
      totalVideos: profileState.allVideoUrls.size,
      posts: mappedPosts
    },
    null,
    2
  );

  const btnExport = document.getElementById("btn-prof-export");
  btnExport.disabled = true;
  logLine(`Đang xuất Hồ Sơ AI vào thư mục "${folderName}"${downloadImages ? ` và tải ${imageTasks.length} ảnh...` : "..."}`);

  const res = await window.fbApp.exportProfileBundle({
    folderName,
    mdFilename: `HO_SO_AI_${safeName}.md`,
    mdContent: mdLines.join("\n"),
    jsonContent,
    imageTasks
  });

  btnExport.disabled = false;
  if (res.ok) {
    profileState.lastExportDir = res.bundleDir;
    logLine(`XUẤT HỒ SƠ AI THÀNH CÔNG! Thư mục: ${res.bundleDir} (Ảnh tải thành công: ${res.okCount}, lỗi: ${res.failCount})`);
    window.fbApp.openOutputFolder(res.bundleDir);
  } else {
    logLine(`Lỗi xuất hồ sơ: ${res.error}`);
  }
}

window.fbApp.onProfileExportProgress((p) => {
  if (p.done % 8 === 0 || p.done === p.total) {
    logLine(`Tải ảnh hồ sơ: ${p.done}/${p.total} (thành công: ${p.okCount}, lỗi: ${p.failCount})`);
  }
});

document.getElementById("btn-prof-detect").addEventListener("click", detectCurrentProfile);
document.getElementById("btn-prof-start").addEventListener("click", startProfileScan);
document.getElementById("btn-prof-stop").addEventListener("click", () => {
  profileState.stopRequested = true;
  logLine("Đang dừng quét trang cá nhân...");
});
document.getElementById("btn-prof-clear").addEventListener("click", () => {
  if (profileState.isScanning) return;
  profileState.postsMap.clear();
  profileState.allImageUrls.clear();
  profileState.allVideoUrls.clear();
  profileState.introItems = [];
  document.getElementById("prof-intro-box").textContent = "Tiểu sử & Giới thiệu sẽ tự động trích xuất khi bạn quét trang cá nhân...";
  renderProfileTable(false);
  setProfileUIState();
});
document.getElementById("btn-prof-export").addEventListener("click", exportProfileDossierBundle);
document.getElementById("btn-prof-open-folder").addEventListener("click", () =>
  window.fbApp.openOutputFolder(profileState.lastExportDir || undefined)
);
document.getElementById("btn-prof-top").addEventListener("click", () => {
  profileState.autoScroll = false;
  profTableWrap.scrollTo({ top: 0, behavior: "smooth" });
});
document.getElementById("btn-prof-bottom").addEventListener("click", () => {
  profileState.autoScroll = true;
  profTableWrap.scrollTo({ top: profTableWrap.scrollHeight, behavior: "smooth" });
});
profTableWrap.addEventListener("scroll", () => {
  profileState.autoScroll = profTableWrap.scrollHeight - profTableWrap.scrollTop - profTableWrap.clientHeight < 60;
});

// ============================================================================
// ==================== CẬP NHẬT TỪ XA QUA GITHUB RELEASES ====================
// ============================================================================
let latestUpdateInfo = null;

async function runUpdateCheck(silentIfNoRepo = false, overrideRepo = undefined) {
  const statusEl = document.getElementById("modal-update-status");
  const btnModalApply = document.getElementById("btn-modal-apply");
  if (!silentIfNoRepo && statusEl) statusEl.textContent = "Đang kiểm tra bản mới trên GitHub Releases...";

  const res = await window.fbApp.checkUpdate(overrideRepo);
  if (!res.ok) {
    if (res.notConfigured && silentIfNoRepo) return;
    if (statusEl) statusEl.textContent = `Chưa kiểm tra được: ${res.error}`;
    if (btnModalApply) btnModalApply.style.display = "none";
    return;
  }

  latestUpdateInfo = res;
  if (res.hasUpdate) {
    const sizeMb = res.asarSize ? ` (${(res.asarSize / 1024 / 1024).toFixed(1)} MB)` : "";
    const msg = `Có bản cập nhật mới v${res.latestVersion}${sizeMb}!${res.releaseNotes ? `\n\nGhi chú:\n${res.releaseNotes}` : ""}`;
    if (statusEl) statusEl.textContent = msg;
    if (btnModalApply) btnModalApply.style.display = "inline-flex";

    document.getElementById("btn-open-updater")?.classList.add("has-update");
    document.getElementById("update-banner-text").textContent = `🚀 Có phiên bản mới v${res.latestVersion}${sizeMb} — cập nhật nhanh 3 giây, giữ nguyên đăng nhập Facebook!`;
    document.getElementById("update-banner").style.display = "flex";
  } else {
    if (statusEl) statusEl.textContent = `Bạn đang dùng phiên bản mới nhất (v${res.currentVersion}).`;
    if (btnModalApply) btnModalApply.style.display = "none";
  }
}

async function applyPendingUpdate() {
  if (!latestUpdateInfo) return;
  const statusEl = document.getElementById("modal-update-status");
  const bannerTxt = document.getElementById("update-banner-text");
  if (statusEl) statusEl.textContent = "Đang tải bản cập nhật...";
  if (bannerTxt) bannerTxt.textContent = "Đang tải bản cập nhật...";

  const res = await window.fbApp.applyUpdate({
    asarUrl: latestUpdateInfo.asarUrl,
    fallbackDownloadUrl: latestUpdateInfo.fallbackDownloadUrl
  });

  if (!res.ok) {
    if (statusEl) statusEl.textContent = `Lỗi cập nhật: ${res.error}`;
    logLine(`Lỗi cập nhật: ${res.error}`);
  } else if (res.relaunching) {
    if (statusEl) statusEl.textContent = "Đã tải xong! App đang tự khởi động lại sang bản mới...";
  }
}

window.fbApp.onUpdateProgress(({ percent }) => {
  const statusEl = document.getElementById("modal-update-status");
  const bannerTxt = document.getElementById("update-banner-text");
  if (statusEl) statusEl.textContent = `Đang tải bản cập nhật... ${percent}%`;
  if (bannerTxt) bannerTxt.textContent = `Đang tải bản cập nhật... ${percent}%`;
});

async function initUpdater() {
  const meta = await window.fbApp.getAppMeta();
  document.getElementById("app-ver-tag").textContent = `v${meta.version}`;
  document.getElementById("modal-cur-ver").textContent = `v${meta.version}`;
  document.getElementById("input-github-repo").value = meta.githubRepo || "";
  if (meta.autoCheckOnStartup && meta.githubRepo) {
    setTimeout(() => runUpdateCheck(true), 2500);
  }
}

document.getElementById("btn-open-updater").addEventListener("click", () => {
  document.getElementById("update-modal").style.display = "flex";
});
document.getElementById("btn-modal-close").addEventListener("click", () => {
  document.getElementById("update-modal").style.display = "none";
});
document.getElementById("btn-modal-check").addEventListener("click", async () => {
  const repo = document.getElementById("input-github-repo").value.trim();
  await window.fbApp.saveUpdateConfig({ githubRepo: repo, autoCheckOnStartup: true });
  await runUpdateCheck(false, repo);
});
document.getElementById("btn-modal-apply").addEventListener("click", applyPendingUpdate);
document.getElementById("btn-banner-apply").addEventListener("click", applyPendingUpdate);
document.getElementById("btn-banner-close").addEventListener("click", () => {
  document.getElementById("update-banner").style.display = "none";
});

initUpdater();
