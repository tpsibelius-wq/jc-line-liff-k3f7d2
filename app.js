// 沼津JC 公式LINE の画面（参加者・管理者）。設定は config.js、見た目は styles.css
var LIFF_ID = (window.JC_CONFIG || {}).LIFF_ID || "";
var API = (window.JC_CONFIG || {}).API || "";

var TOKEN = "", STATE = null, TARGET = "", MODE = "user", VIEW = "", A_IMG = "", A_RATIO = "", COPY_FROM = "";
var DBG = {};
function $(id){ return document.getElementById(id); }
var TOAST_T = null;
// 操作の結果は右下（スマホは下）に数秒出す。読み込み中などの途中経過（末尾「…」）は出さない
function toast(t){
  var box = $("toast"); if (!box){ box = document.createElement("div"); box.id = "toast"; document.body.appendChild(box); }
  box.textContent = t; box.classList.add("on");
  clearTimeout(TOAST_T); TOAST_T = setTimeout(function(){ box.classList.remove("on"); }, 4000);
}
function say(t){ $("msg").textContent = t; if (MODE === "admin" && t && !/…$/.test(t) && !/^こんにちは/.test(t)) toast(t); }
function showDbg(extra){ var d = $("dbg"); if (!d || !/[?&]dbg=1/.test(location.search)) return; /* 開発時だけ（?dbg=1） */ d.textContent = "mode=" + MODE + (extra ? " / " + extra : "") + (DBG.state ? " / state=" + DBG.state : ""); }
window.onerror = function(m, src, line){ say("エラー: " + m + " (line " + line + ")"); };
window.addEventListener("unhandledrejection", function(ev){ say("Promiseエラー: " + (ev.reason && ev.reason.message ? ev.reason.message : ev.reason)); });

// 利用者の書き込み（Worker が即時に受け付け、裏で GAS へ渡す）。二重実行防止の合言葉もこの一覧で付ける
var USER_WRITES = ["liff_apply", "liff_cancel"];

function newIdem(){
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function api(action, payload, directGas){
  return READY.then(function(){
  var body = Object.assign({ action: action, token: TOKEN }, payload || {});
  // 二重実行防止の合言葉（Worker 経由でも GAS 直接でも同じ値。サーバーが6時間おぼえる）
  var isWrite = USER_WRITES.indexOf(action) >= 0 || (action.indexOf("liff_admin_") === 0 && action !== "liff_admin_bootstrap");
  if (isWrite && !body.idem) body.idem = newIdem();
  var send = function(url){
    return fetch(url, { method: "POST", body: JSON.stringify(body) })
      .catch(function(){ throw new Error("通信に失敗しました。電波の良い場所でもう一度お試しください"); })
      .then(function(r){ return r.json().catch(function(){ throw new Error("サーバーからの応答を受信できませんでした。少し待ってからもう一度お試しください"); }); });
  };
  // 利用者の書き込みと管理操作はWorkerが即時に受け付け、裏でGASへ渡す（配信などの結果はトークに届く）。Workerが使えないときと、Workerが管理者と判定しなかったとき（管理者登録の直後など、Workerの一覧への反映が済んでいない場合がある）はGASへ直接（管理者の判定はGASが行う）
  var viaWorker = !!WORKER && (USER_WRITES.indexOf(action) >= 0 || (action.indexOf("liff_admin_") === 0 && action !== "liff_admin_bootstrap" && action !== "liff_admin_ops" && action !== "liff_admin_delete_event")); // 運用とイベントの削除は GAS に直接
  var p = viaWorker && !directGas
    ? send(WORKER).then(function(j){ if (j && j.error && /no snapshot|worker|管理者権限がありません/.test(j.error)) throw new Error("worker"); return j; }).catch(function(){ return send(API); })
    : send(API);
  return p.then(function(j){
      if (j && j.error){
        // 本人確認トークンの期限切れ → 操作を退避してログインし直し、再読込後に自動で続きを実行
        if (String(j.error).indexOf("本人確認に失敗") >= 0 && !sessionStorage.getItem("relogin")){
          try { sessionStorage.setItem("relogin", "1"); sessionStorage.setItem("pending", JSON.stringify({ action: action, payload: payload || {}, mode: MODE })); } catch (e) {}
          say("時間が経過したため、本人確認を再実行します…");
          try { liff.logout(); } catch (e) {}
          liff.login({ redirectUri: location.href });
          return new Promise(function(){});
        }
        throw new Error(j.error);
      }
      cacheSave(j);
      return j;
    });
  });
}

// ---- 前回の画面をスマホ内に保存し、次回は開いた瞬間に表示（最新は裏で取り直して差し替える）----
// 保存するのは参加者の自分の画面だけ。管理者の画面（申込者の個人情報）は端末に保存せず、毎回サーバーの権限確認を待って描く。
// 共用の端末で別のLINE利用者が開いたときに前の人の内容を見せないよう、キーに本人の userId（ハッシュ）を入れる
var UID = ""; // liff.getDecodedIDToken().sub のハッシュ。本人確認が済むまで空
function uidHash(s){ var h = 5381, v = String(s); for (var i = 0; i < v.length; i++) h = ((h * 33) ^ v.charCodeAt(i)) >>> 0; return h.toString(36); }
function cacheKey(mode){ return "jc_state_" + mode + "_" + UID; }
function cacheSave(st){
  try {
    if (!st || !st.events || st.publicOnly) return;
    var mode = st.admins ? "admin" : (st.myApplies ? "user" : "");
    if (mode !== "user" || !UID) return;
    var copy = Object.assign({}, st); delete copy.done; delete copy.message; delete copy.serverMs; delete copy.pending;
    var key = cacheKey(mode);
    // 共用の端末に前の利用者の写しを残さない（自分の分だけにする）
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var k = localStorage.key(i);
      if (k && k.indexOf("jc_state_user_") === 0 && k !== key) localStorage.removeItem(k);
    }
    localStorage.setItem(key, JSON.stringify({ t: Date.now(), st: copy }));
  } catch (e) {}
}
function cacheLoad(mode){
  if (mode !== "user" || !UID) return null;
  try {
    var raw = localStorage.getItem(cacheKey(mode)); if (!raw) return null;
    var o = JSON.parse(raw);
    if (!o || !o.st || Date.now() - o.t > 24 * 3600 * 1000) return null;
    return o.st;
  } catch (e) { return null; }
}
// 旧版が端末に残した管理者の画面・利用者ごとに分かれていない写しを消す（一度きりの後始末）
try { localStorage.removeItem("jc_state_admin"); localStorage.removeItem("jc_state_user"); } catch (e) {}

// ---- 計測（画面下の薄い文字に出す）----
var TM = {};
function showTiming(st){
  var s = function(ms){ return (ms / 1000).toFixed(1) + "秒"; };
  showDbg("読込 " + s(TM.sdk || 0) + " / 初期化 " + s((TM.init || 0) - (TM.sdk || 0)) + " / 本人確認〜表示 " + s((TM.boot || 0) - (TM.init || 0))
    + (st && st.serverMs ? "（うちサーバー処理 " + s(st.serverMs) + "）" : "") + (st && st.fromEdge ? "（Cloudflare経由）" : "") + (FROM_CACHE ? " / 前回の画面を先に表示" : "") + (FROM_PUBLIC ? " / 案内を先に表示" : ""));
}
var FROM_CACHE = false;
var FROM_PUBLIC = false; // 公開写しで先に案内を出した
var FRESH = false;       // 本人分の最新データを表示済み
// 本人確認が済むまでAPI呼び出しを待たせる（前回画面のボタンを早く押しても大丈夫なように）
var READY_RESOLVE; var READY = new Promise(function(r){ READY_RESOLVE = r; });

// 再ログイン後に、退避しておいた操作を続きから実行
function resumePending(){
  var raw = null;
  try { raw = sessionStorage.getItem("pending"); sessionStorage.removeItem("pending"); } catch (e) {}
  if (!raw) return false;
  var p = null;
  try { p = JSON.parse(raw); } catch (e) { return false; }
  if (!p || !p.action) return false;
  say("続きを実行しています…");
  if (p.mode === "admin"){
    MODE = "admin"; $("hdr_t").textContent = "沼津JC 管理画面"; $("user_ui").style.display = "none";
    api(p.action, p.payload, p.action === "liff_admin_add_apply").then(renderAdmin).catch(function(e){ say("エラー: " + e.message); });
  } else {
    api(p.action, p.payload).then(function(st){ render(st); if (st && st.done) showDone(st); }).catch(function(e){ say("エラー: " + e.message); });
  }
  return true;
}

function parseParams(){
  var out = { ev: "", p: "", v: "" };
  try {
    var raw = location.search || "";
    var m = raw.match(/[?&]liff\.state=([^&]*)/);
    var st = m ? decodeURIComponent(m[1]) : "";
    var pick = function(src, key){ var mm = String(src).match(new RegExp("(?:^|[?&/])" + key + "=([^&]*)")); return mm ? decodeURIComponent(mm[1]) : ""; };
    out.ev = pick(raw, "ev") || pick(st, "ev");
    out.p = pick(raw, "p") || pick(st, "p");
    out.v = pick(raw, "v") || pick(st, "v");
    DBG.state = st.slice(0, 80);
  } catch (e) { DBG.err = String(e); }
  return out;
}

function jpDate(ymd){
  if (!ymd) return "";
  var m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return (d.getMonth() + 1) + "月" + d.getDate() + "日（" + "日月火水木金土".charAt(d.getDay()) + "）";
}

function el(tag, cls, text){ var x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; }

function fillSelect(id, list, val){
  var s = $(id);
  if (s.options.length > 1) { if (val) s.value = val; return; }
  list.forEach(function(v){ var o = document.createElement("option"); o.value = v; o.textContent = v; s.appendChild(o); });
  if (val) s.value = val;
}

// ---- 起動データの高速経路（Cloudflare Workers）。3秒で返らない／エラーならGASへ切り替える ----
function fastBootstrap(action){
  if (!WORKER) return api(action);
  var ctrl = ("AbortController" in window) ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, 3000) : null;
  return READY.then(function(){
    return fetch(WORKER, { method: "POST", body: JSON.stringify({ action: action, token: TOKEN }), signal: ctrl ? ctrl.signal : undefined })
      .then(function(r){ return r.json(); })
      .then(function(j){
        if (!j || j.error) throw new Error((j && j.error) || "worker");
        if (j.snapshotAt && Date.now() - new Date(j.snapshotAt).getTime() > 90 * 60 * 1000) throw new Error("stale"); // 写しの更新が止まっていたらGASから
        // 書いた直後は写しの読み出しが最大60秒古いことがある → 手元の方が新しければ手元を使い、30秒後にもう一度取る
        var loc = cacheLoad(MODE); var mine = loc && (loc.snapshotAt || loc.at); var theirs = j.snapshotAt || j.at;
        if (mine && theirs && new Date(theirs).getTime() < new Date(mine).getTime()){
          setTimeout(function(){ fastBootstrap(action).then(function(st){ if (MODE === "admin") renderAdmin(st); else render(st); }).catch(function(){}); }, 30000);
          return loc;
        }
        cacheSave(j); return j;
      });
  }).catch(function(){ return api(action); }).then(function(j){ if (timer) clearTimeout(timer); return j; });
}

function boot(){
  TM.sdk = performance.now();
  if (typeof liff === "undefined"){ say("画面の読み込みに失敗しました。通信環境を確認して、開き直してください"); return; }
  // 個人情報を含む前回の画面は、誰のものか分かってから（本人確認のあとで）出す。それまでは個人情報のない案内だけを先に出す
  var prm0 = parseParams();
  TARGET = prm0.ev; MODE = prm0.p === "admin" ? "admin" : "user"; VIEW = prm0.v || "";
  say("読み込み中…");
  if (MODE === "user" && PUBLIC_PROMISE){
    PUBLIC_PROMISE.then(function(j){
      if (!j || !j.events || FRESH || STATE) return;
      FROM_PUBLIC = true;
      render(j);
      say("イベント案内を表示しました。本人確認中…");
    });
  }
  liff.init({ liffId: LIFF_ID }).then(function(){
    TM.init = performance.now();
    if (!liff.isLoggedIn()){ say("LINEログインへ移動します…"); liff.login({ redirectUri: location.href }); return; }
    TOKEN = liff.getIDToken();
    if (!TOKEN){ say("本人確認に失敗しました。開き直してください"); return; }
    try { var dec = liff.getDecodedIDToken(); UID = dec && dec.sub ? uidHash(dec.sub) : ""; } catch (e) { UID = ""; }
    READY_RESOLVE();
    var prm = parseParams();
    TARGET = prm.ev || TARGET; MODE = prm.p === "admin" ? "admin" : "user";
    showDbg();
    try { sessionStorage.removeItem("relogin"); } catch (e) {}
    if (resumePending()) return;
    // 参加者の画面だけ、本人のキャッシュを先に表示する（管理者の画面はサーバーが管理権限を確かめてから）
    var cached = MODE === "user" ? cacheLoad("user") : null;
    if (cached){ FROM_CACHE = true; render(cached); say("前回の内容を表示しています。最新の情報を確認中…"); }
    else say("本人確認中…");
    var done = function(fn){ return function(st){ TM.boot = performance.now(); FRESH = true; fn(st); showTiming(st); }; };
    if (MODE === "admin"){
      $("hdr_t").textContent = "沼津JC 管理画面";
      $("user_ui").style.display = "none";
      fastBootstrap("liff_admin_bootstrap").then(done(renderAdmin)).catch(bootFail);
    } else {
      fastBootstrap("liff_bootstrap").then(done(render)).catch(bootFail);
    }
  }).catch(function(e){ say("画面の読み込みに失敗しました: " + (e && e.message ? e.message : e)); });
}

// 読み込みに失敗したとき: 原因（オフラインか）を言い、押して再読み込みできるボタンを出す。電波が戻ったら自動で読み直す
function bootFail(e){
  say(navigator.onLine === false ? "通信できません（オフライン）。電波の良い場所でもう一度お試しください" : "エラー: " + (e && e.message ? e.message : e));
  var b = document.createElement("button"); b.className = "join"; b.textContent = "再読み込み"; b.onclick = function(){ location.reload(); };
  $("msg").appendChild(b);
  // 権限の確認ができなかったときは管理画面を閉じる（管理者の内容は端末に保存していない）
  if (MODE === "admin"){ $("admin_ui").classList.remove("shown"); }
}
window.addEventListener("online", function(){ if (!FRESH) location.reload(); });

// textarea は内容に合わせて高さを変える（PC で案内文や文面の全文が見えるように。上限は画面の6割）
function autosizeTA(ta){
  if (!ta || ta.tagName !== "TEXTAREA") return;
  ta.style.height = "auto";
  var h = Math.min(ta.scrollHeight + 2, Math.round(window.innerHeight * 0.6));
  var min = parseInt(getComputedStyle(ta).minHeight, 10) || 72;
  ta.style.height = Math.max(h, min) + "px";
}
function autosizeAll(){ Array.prototype.forEach.call(document.querySelectorAll("textarea"), autosizeTA); }
document.addEventListener("input", function(ev){ autosizeTA(ev.target); });

// イベントの削除（申込の記録も消える。テスト以外は「受付中」を外して残すのが基本）
function adminDeleteEvent(){
  if (eventBusy()) return;
  var n = $("a_ev").value; if (!n) return;
  var cur = curEvent(n); var cnt = cur ? Number(cur.count || (cur.applicants || []).length || 0) : 0;
  if (!confirm("イベント「" + n + "」を削除します。" + (cnt ? "申込 " + cnt + " 件の記録も削除されます。" : "") + "削除後は復元できません。よろしいですか？")) return;
  if (cnt && !confirm("削除を実行しますか？（開催済みのイベントは、削除せずに「受付中」のチェックを外して保存することを推奨します）")) return;
  $("ev_del").disabled = true;
  say("削除中…");
  api("liff_admin_delete_event", { ev: n, force: true }).then(function(st){ $("ev_del").disabled = false; $("a_ev").value = ""; clearForm(); eventDirty = false; setEventPage("list"); renderAdmin(st); say(st.message || "削除しました"); })
    .catch(function(e){ $("ev_del").disabled = false; say("エラー: " + e.message); });
}

/* ---------- 参加者モード ---------- */

function switchToAdmin(){
  MODE = "admin";
  $("user_ui").style.display = "none";
  $("hdr_t").textContent = "沼津JC 管理画面";
  say("管理画面を読み込み中…");
  fastBootstrap("liff_admin_bootstrap").then(renderAdmin).catch(bootFail);
}

// イベントを友だちに転送（LINE内なら送り先を選ぶ画面、外のブラウザなら LINE の共有URL）
// トークと申込画面の共通文面。長い場合は項目単位で短くし、文の途中で切らない。
function invitationText_(name, date, time, place, fee, addUrl) {
  var prefix = "よかったら、一緒に参加しませんか？\n\n";
  var when = [date, time].filter(Boolean).join(" ");
  var detail = [name, when, place && "会場　" + place, fee && "参加費　" + fee].filter(Boolean);
  var end = "\n\n沼津JC公式LINEの友だち追加はこちら\n" + addUrl
    + "\n追加済みの方はメニューの「イベントを見る・申し込む」へ";
  var fits = function (msg) { return ("https://line.me/R/share?text=" + encodeURIComponent(msg)).length <= 1000; };
  var text = prefix + detail.join("\n") + end;
  if (fits(text)) return text;
  end = "\n\n沼津JC公式LINEを友だち追加\n" + addUrl + "\n申込はメニューの「イベントを見る・申し込む」から";
  detail = [name, when, place, fee].filter(Boolean);
  while (detail.length) {
    text = prefix + detail.join("\n") + end;
    if (fits(text)) return text;
    detail.pop();
  }
  return prefix + "沼津JCのイベント" + end;
}

function shareEvent(e){
  var text = invitationText_(e.name, e.date, e.time, e.place, e.fee, (window.JC_CONFIG || {}).ADD_URL || "https://line.me/R/ti/p/@829ipabd");
  if (window.liff && liff.isApiAvailable && liff.isApiAvailable("shareTargetPicker")) liff.shareTargetPicker([{ type: "text", text: text }]).catch(function(){});
  else window.open("https://line.me/R/share?text=" + encodeURIComponent(text), "_blank");
}

function addFlyer(card,e){
  var strip = el("div","flyer-scroll"), tabs = el("div","flyer-tabs");
  [e.img,e.backImg].forEach(function(url,i){
    if (!url) return;
    var link = el("a"), im = el("img"), label = i ? "裏面" : "表面";
    link.href = url; link.target = "_blank"; link.rel = "noopener";
    im.alt = e.name+" チラシ"+label; im.loading = "lazy"; im.decoding = "async";
    if (!i && e.ratio) im.style.aspectRatio = e.ratio.replace(":", " / ");
    im.src = url; link.appendChild(im); strip.appendChild(link);
    if (e.backImg){
      var btn = el("button","",label);
      btn.setAttribute("aria-pressed",String(!i));
      btn.onclick = function(){ strip.scrollTo({left:i*strip.clientWidth,behavior:"smooth"}); };
      tabs.appendChild(btn);
    }
  });
  if (e.backImg) strip.onscroll = function(){
    var back = strip.scrollLeft > strip.clientWidth/2;
    tabs.children[0].setAttribute("aria-pressed",String(!back));
    tabs.children[1].setAttribute("aria-pressed",String(back));
  };
  tabs.appendChild(el("span","","タップで拡大"));
  card.appendChild(strip); card.appendChild(tabs);
}

function render(st){
  STATE = st;
  $("user_ui").style.display = "block";
  $("adminlink").style.display = st.isAdmin ? "block" : "none";
  showDbg("me=" + (st.me || "?") + " admin=" + (st.isAdmin ? "yes" : "no"));
  say("こんにちは、" + (st.user.name || "ゲスト") + "さん");
  var ev = $("events"); ev.innerHTML = "";
  if (!st.events.length) ev.appendChild(el("div", "hist", "現在、申込受付中のイベントはありません。"));
  st.events.forEach(function(e){
    var c = el("div", "card");
    if (e.img) addFlyer(c,e);
    var b = el("div", "cb");
    b.appendChild(el("div", "t", e.name));
    b.appendChild(el("div", "m", "日時: " + e.date + " " + e.time));
    b.appendChild(el("div", "m", "場所: " + e.place));
    if (e.fee) b.appendChild(el("div", "m", "参加費: " + e.fee));
    b.appendChild(el("div", "m", e.desc));
    if (e.mapUrl){ var a = el("a", "mapbtn", "地図を開く"); a.href = e.mapUrl; a.target = "_blank"; a.rel = "noopener"; b.appendChild(a); }
    if (e.open){ var shb = el("a", "mapbtn", "友だちを誘う"); shb.href = "#"; if (e.mapUrl) shb.style.marginLeft = "14px"; shb.onclick = function(ev){ ev.preventDefault(); shareEvent(e); }; b.appendChild(shb); }
    if (e.applied){
      b.appendChild(el("span", "chip ok", "申込済み"));
      if (e.calUrl){ var ca = el("a", "mapbtn", "カレンダーに追加"); ca.href = e.calUrl; ca.target = "_blank"; ca.rel = "noopener"; b.appendChild(ca); }
      b.appendChild(document.createElement("br"));
      var ed = el("button", "cancel", "内容を変更する"); ed.style.marginRight = "16px";
      ed.onclick = function(){ openForm(e, true); };
      b.appendChild(ed);
      var cx = el("button", "cancel", "キャンセルする");
      cx.onclick = function(){
        if (confirm(e.name + " の申込をキャンセルしますか？")) api("liff_cancel", { ev: e.name }).then(render).catch(function(er){ say("エラー: " + er.message); });
      };
      b.appendChild(cx);
    } else if (!e.open){
      b.appendChild(el("span", "chip ng", "受付終了"));
    } else {
      var bt = el("button", "join", "参加する" + (e.deadline ? "（締切" + e.deadline + "）" : ""));
      bt.onclick = function(){ openForm(e); };
      b.appendChild(bt);
    }
    c.appendChild(b); ev.appendChild(c);
  });
  var pf0 = st.prefill || {}; // 申込歴がない人は空
  $("f_name").value = pf0.name || $("f_name").value;
  $("f_company").value = pf0.company || $("f_company").value;
  $("f_contact").value = pf0.contact || $("f_contact").value;
  $("f_shokai").value = pf0.shokai || $("f_shokai").value;
  $("formbox").style.display = "none";
  $("done").style.display = "none";
  var tgt = STATE.events.filter(function(e){ return e.name === TARGET && e.open && !e.applied; })[0];
  if (tgt) openForm(tgt);
  TARGET = "";
}

function openForm(e, edit){
  var f = $("formbox");
  f.dataset.ev = e.name;
  $("ftitle").textContent = e.name + (edit ? " の申込内容を変更" : " への参加申込");
  $("ffee").textContent = (e.fee ? "参加費: " + e.fee + "　" : "") + "日時: " + e.date + " " + e.time;
  var pf = STATE.prefill || {};
  var my = edit && STATE.myApplies ? STATE.myApplies[e.name] : null;
  var src = my || pf;
  $("f_name").value = pf.name || $("f_name").value;
  $("f_company").value = src.company || "";
  $("f_contact").value = src.contact || "";
  $("f_shokai").value = src.shokai || "";
  $("f_dohan_count").value = String(src.dohanCount || 0);
  // 画面から外した項目（業種・きっかけ・同伴者名・メモ）は、前回の値を変えずに送る（変更の申込で空にしない）
  FORM_KEEP = { gyoshu: src.gyoshu || "", kikkake: src.kikkake || "", dohan: src.dohan || "", memo: my ? (my.memo || "") : "" };
  $("f_doui").checked = !!edit;
  f.style.display = "block";
  f.scrollIntoView({ behavior: "smooth" });
}

var FORM_KEEP = {};

function sendApply(){
  var d = { name: $("f_name").value, company: $("f_company").value, gyoshu: FORM_KEEP.gyoshu || "", contact: $("f_contact").value,
        kikkake: FORM_KEEP.kikkake || "", shokai: $("f_shokai").value,
        dohanCount: $("f_dohan_count").value, dohan: Number($("f_dohan_count").value) > 0 ? (FORM_KEEP.dohan || "") : "", memo: FORM_KEEP.memo || "", doui: $("f_doui").checked };
  if (!String(d.name || "").trim()){ alert("お名前を入力してください"); return; }
  if (!String(d.contact || "").trim()){ alert("連絡先を入力してください"); return; }
  var ct = String(d.contact).trim();
  var looksOk = ct.replace(/\D/g, "").length >= 10 || ct.indexOf("@") > 0;
  if (!looksOk && !confirm("連絡先「" + ct + "」は、電話番号またはメールアドレスの形式ではありません。入力した内容で送信しますか？")) return;
  if (!d.doui){ alert("同意のチェックをお願いします"); return; }
  $("send").disabled = true;
  say("送信中…");
  api("liff_apply", { ev: $("formbox").dataset.ev, data: d }).then(function(st){
    $("send").disabled = false;
    render(st);
    showDone(st);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }).catch(function(e){ $("send").disabled = false; say("エラー: " + e.message); });
}

function showDone(st){
  var dn = st.done;
  if (!dn) return;
  var e = STATE.events.filter(function(x){ return x.name === dn.event; })[0];
  var my = STATE.myApplies ? STATE.myApplies[dn.event] : null;
  // pending＝Cloudflare が受付を預かった段階（台帳への確定はこのあと）。確定していないものを「完了」と書かない
  var pend = !!st.pending;
  $("done_title").textContent = pend ? (dn.isUpdate ? "変更を受け付けました" : "申込を受け付けました") : (dn.isUpdate ? "申込内容を変更しました" : "申込が完了しました");
  var lines = ["【" + dn.event + "】"];
  if (e){ lines.push("日時: " + e.date + " " + e.time, "場所: " + e.place); if (e.fee) lines.push("参加費: " + e.fee); }
  if (my && my.dohanCount > 0) lines.push("同伴: " + my.dohanCount + "名" + (my.dohan ? "（" + my.dohan + "）" : ""));
  lines.push("", pend
    ? "申込の登録が完了すると、確認のメッセージがLINEのトークに届きます（通常は数秒）。届かない場合は、申込画面を開き直して、イベントに「申込済み」と表示されているか確認するか、トーク画面からお問い合わせください。変更・キャンセルは申込画面で手続きできます。"
    : "確認のメッセージが、まもなくLINEのトークに届きます。変更・キャンセルは申込画面で手続きできます。");
  $("done_body").textContent = lines.join("\n");
  var cal = $("done_cal");
  if (e && e.calUrl){ cal.href = e.calUrl; cal.style.display = "inline-block"; } else { cal.style.display = "none"; }
  $("done").style.display = "block";
  say("こんにちは、" + (st.user.name || "ゲスト") + "さん");
}

// ---- イベント当日の道具（受付名簿の印刷・申込QR）----
function escHtml(v){ return String(v == null ? "" : v).replace(/[&<>"]/g, function(ch){ return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; }); }
function logoImg(){ return "<img src='" + new URL("assets/jci-numazu-v2.png", location.href).href + "' style='height:50px;float:left;margin:0 12px 6px 0'>"; }
function openPrintWindow(html){
  var w = window.open("", "_blank");
  if (!w){ alert("印刷用の画面を開けませんでした。PCのブラウザで開いてください"); return null; }
  w.document.open(); w.document.write(html); w.document.close();
  return w;
}
// 受付名簿: 氏名・会社・同伴・連絡先・メモとチェック欄。キャンセルは載せない。氏名順
function printRoster(){
  var e = curEvent($("a_ev").value); if (!e) return;
  var rows = (e.applicants || []).filter(function(a){ return a.taio !== "キャンセル"; }).slice().sort(function(a, b){ return String(a.name).localeCompare(String(b.name), "ja"); });
  var people = rows.reduce(function(n, a){ return n + 1 + (Number(a.dohanCount) || 0); }, 0);
  var html = "<!doctype html><html lang='ja'><head><meta charset='utf-8'><title>受付名簿 " + escHtml(e.name) + "</title>"
    + "<style>body{font-family:sans-serif;margin:14mm 12mm;color:#222}h1{font-size:18px;margin:0 0 4px}.m{color:#555;font-size:13px;margin-bottom:10px}table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #999;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eee}td.c{width:34px;text-align:center;font-size:16px}@media print{button{display:none}}</style></head><body>"
    + "<button onclick='window.print()' style='float:right'>印刷</button>" + logoImg() + "<h1>受付名簿　" + escHtml(e.name) + "</h1>"
    + "<div class='m'>" + escHtml((e.date || "") + " " + (e.time || "")) + (e.place ? "　" + escHtml(e.place) : "") + "　申込 " + rows.length + "件・" + people + "名</div>"
    + "<table><tr><th>受付</th><th>氏名</th><th>会社</th><th>同伴</th><th>連絡先</th><th>メモ</th></tr>"
    + rows.map(function(a){ return "<tr><td class='c'>☐</td><td>" + escHtml(a.name) + "</td><td>" + escHtml(a.company || "") + "</td><td>" + (a.dohanCount ? escHtml(a.dohanCount + "名" + (a.dohan ? " " + a.dohan : "")) : "") + "</td><td>" + escHtml(a.contact || "") + "</td><td>" + escHtml((a.manual ? "代理申込 " : "") + (a.memo || "")) + "</td></tr>"; }).join("")
    + "</table><div class='m' style='margin-top:10px'>印刷 " + new Date().toLocaleString("ja-JP") + "　個人情報を含むため、使用後は回収して処分してください</div></body></html>";
  openPrintWindow(html);
}
// 申込QR: そのイベントの申込画面に直接飛ぶ LIFF URL（卓上POP・受付での飛び込み用）
// QR（中央に余白込みの沼津JCロゴ。誤り訂正は H。ロゴが読めなければ素のQRのまま）
function brandQr(parent, text, size){
  var holder = el("div", ""); holder.style.display = "inline-block"; parent.appendChild(holder);
  new QRCode(holder, { text: text, width: size, height: size, correctLevel: QRCode.CorrectLevel.H });
  var qc = holder.querySelector("canvas");
  if (!qc) return holder; // canvas が使えない環境は素のQR（表描画）のまま
  var out = document.createElement("img"); out.width = size; out.height = size; out.alt = "QR";
  try { out.src = qc.toDataURL("image/png"); } catch (e) { return holder; }
  // qrcodejs 自身の img/canvas は外す（あとから非同期に src を差し替えに来ても、こちらの画像には影響しない）
  Array.prototype.slice.call(holder.querySelectorAll("img, canvas")).forEach(function(n){ holder.removeChild(n); });
  holder.appendChild(out);
  var em = new Image();
  em.onload = function(){
    try {
      var c = document.createElement("canvas"); c.width = size; c.height = size; var g = c.getContext("2d");
      g.drawImage(qc, 0, 0, size, size);
      var ew = Math.round(size * 0.26), eh = Math.round(ew * em.height / em.width);
      g.drawImage(em, Math.round((size - ew) / 2), Math.round((size - eh) / 2), ew, eh);
      out.src = c.toDataURL("image/png");
    } catch (e) { /* 失敗しても素のQRのまま */ }
  };
  em.src = "assets/jci-numazu-v2.png";
  return holder;
}
function showEventQr(){
  var n = $("a_ev").value; if (!n) return;
  var box = $("ev_qr"); box.style.display = "block"; box.innerHTML = "";
  var url = "https://liff.line.me/" + LIFF_ID + "?ev=" + encodeURIComponent(n);
  var draw = function(){
    var holder = brandQr(box, url, 220);
    box.appendChild(el("div", "hint", "「" + n + "」の申込画面を開くQR。読み取った人には、友だち追加のあとに申込画面が表示されます。長押しまたは右クリックで画像を保存できます"));
    var pb = el("button", "b_sub", "QRを印刷（A4・1枚）");
    pb.onclick = function(){
      var img = holder.querySelector("img") || holder.querySelector("canvas");
      var src = img ? (img.src || (img.toDataURL && img.toDataURL())) : "";
      if (!src) return;
      var w = openPrintWindow("<!doctype html><html lang='ja'><head><meta charset='utf-8'><title>" + escHtml(n) + "</title></head><body style='text-align:center;font-family:sans-serif;padding:40px'>"
        + "<div style='margin-bottom:14px'><img src='" + new URL("assets/jci-numazu-v2.png", location.href).href + "' style='height:80px'></div><h1 style='font-size:28px;margin:0 0 8px'>" + escHtml(n) + "</h1><p style='font-size:18px;margin:0 0 24px'>LINEで読み取って参加申込</p><img src='" + src + "' style='width:80mm;height:80mm'>"
        + "<p style='color:#555;margin-top:24px'>沼津青年会議所 組織拡大委員会</p></body></html>");
      if (w) setTimeout(function(){ try { w.print(); } catch (e) {} }, 400);
    };
    box.appendChild(pb);
  };
  if (window.QRCode) return draw();
  var s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"; s.integrity = "sha384-3zSEDfvllQohrq0PHL1fOXJuC/jSOO34H46t6UQfobFOmxE5BpjjaIJY5F2/bMnU"; s.crossOrigin = "anonymous";
  s.onload = draw; s.onerror = function(){ box.textContent = "QRの表示に失敗しました。通信環境を確認して、開き直してください"; };
  document.head.appendChild(s);
}

function myName(){ return (STATE && ((STATE.me && STATE.me.name) || (STATE.user && STATE.user.name))) || ""; }
// 代理申込の「確認した委員の氏名」の入力候補（管理者の表示名。自由入力もできる）
function fillDatalist(names){ var d = $("admin_names"); if (!d) return; d.innerHTML = ""; (names || []).forEach(function(n){ var o = document.createElement("option"); o.value = n; d.appendChild(o); }); }
function copyText(text, what){
  var done = function(){ alert(what + "をコピーしました"); };
  var fallback = function(){ prompt(what + "をコピーしてください", text); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
  else fallback();
}

// ---- 画面の切替（メニューの各ボタンは別々の画面として開く。タブで行き来できる） ----
var VIEW_CUR = "";
var KEEP_SCROLL = false;
function showView(v){
  var changed = VIEW_CUR !== v;
  VIEW_CUR = v;
  var secs = document.querySelectorAll("#admin_ui section.vw");
  for (var i = 0; i < secs.length; i++) secs[i].classList.toggle("on", secs[i].getAttribute("data-v") === v);
  var tabs = document.querySelectorAll("#tabs .tab");
  for (var j = 0; j < tabs.length; j++) tabs[j].classList.toggle("on", tabs[j].getAttribute("data-v") === v);
  if (changed && !KEEP_SCROLL) window.scrollTo({ top: 0 });
  KEEP_SCROLL = false;
}

// 一覧・編集・受付を切り替える。同じイベント内では再読込せず、入力途中の内容を維持する。
var eventDirty = false;
$("event_view").addEventListener("input", function(ev){
  if ($("ev_form").contains(ev.target)) eventDirty = true;
});
function setEventPage(page){
  $("event_view").dataset.page = page;
  $("event_switch").hidden = !$("a_ev").value;
  $("event_switch").textContent = page === "edit" ? "申込・出欠" : "編集・配信";
  $("rename_note").hidden = !$("a_ev").value;
  if (page !== "list") setTimeout(autosizeAll,0);
  window.scrollTo(0,0);
}
function rosterDraft(){
  return $("a_msg").value.trim() || $("manual_form").querySelector("input:checked") ||
    Array.from($("manual_form").querySelectorAll("input:not([type=checkbox]),select")).some(function(box){
      return box.tagName === "SELECT" ? box.selectedIndex > 0 : (box.id !== "m_consent_by" && box.value.trim());
    });
}
function eventBusy(){
  if (flyerBusy){ say("画像の読み込み中です。完了後に操作してください。"); return true; }
  if (!$("a_save").disabled && !$("m_send").disabled && !$("a_send").disabled && !$("ev_del").disabled) return false;
  say("処理中です。完了後に操作してください。");
  return true;
}
function switchEventPage(){
  if (eventBusy()) return;
  setEventPage($("event_view").dataset.page === "edit" ? "roster" : "edit");
}
function eventList(){
  if (eventBusy()) return;
  if ((eventDirty || rosterDraft()) && !confirm("入力中の内容を破棄して一覧に戻りますか？")) return;
  $("a_ev").value = "";
  clearForm();
  eventDirty = false;
  renderEventTable(STATE);
  setEventPage("list");
}
function openEventPage(name,page){
  $("a_ev").value = name;
  if (name && !$("a_ev").value) return;
  $("apl_q").value = $("a_msg").value = "";
  $("manual_form").open = $("contact_form").open = false;
  $("manual_form").querySelectorAll("input,select").forEach(function(box){
    if (box.type === "checkbox") box.checked = false;
    else if (box.tagName === "SELECT") box.selectedIndex = 0;
    else box.value = "";
  });
  $("ev_qr").style.display = "none";
  $("a_more").open = false;
  $("import_box").open = true;
  setEventPage(page);
  adminLoad();
  $("schedule_box").open = !!$("a_sched").value;
  eventDirty = false;
}
function renderEventTable(st){
  var box = $("ev_table"); box.innerHTML = "";
  var evs = sortedEvents(visibleEvents(st));
  if (!evs.length){ box.appendChild(el("p","hint","表示するイベントはありません。")); return; }
  evs.forEach(function(e){
    var card = el("article","event-row");
    var info = el("div","event-info");
    var open = !e.past && e.active && e.open;
    var status = e.past || !e.active ? "終了" : open ? "受付中" : "受付終了";
    info.appendChild(el("span",open ? "chip ok" : "chip ng",status));
    info.appendChild(el("span","event-day",e.date || "日程未定"));
    info.appendChild(el("h3","",e.name));
    var delivery = e.scheduleAt ? "配信予約 " + e.scheduleAt.replace("T"," ") : e.broadcastAt ? "配信済" : "未配信";
    info.appendChild(el("div","hint","申込 "+(e.people || e.count || 0)+"名"+(e.cap ? " / 定員 "+e.cap+"名" : "")+"　"+delivery));
    card.appendChild(info);
    var actions = el("div","event-actions");
    [["roster","申込・出欠"],["edit","編集・配信"]].forEach(function(item){
      var b = el("button",item[0] === "roster" ? "primary-action" : "b_sub",item[1]);
      b.type = "button";
      b.onclick = function(){ openEventPage(e.name,item[0]); };
      actions.appendChild(b);
    });
    card.appendChild(actions);
    box.appendChild(card);
  });
}

// 開催から3か月より前のイベントは一覧から隠す（チェックで表示）
function visibleEvents(st){
  var showOld = $("a_showold") && $("a_showold").checked;
  var d = new Date(); d.setDate(d.getDate() - 90);
  var cut = d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  return (st.events || []).filter(function(e){ return showOld || !e.past || !e.date || e.date >= cut; });
}
// 写しを介さずGASから取り直す（シートを直接直した直後用）
function refreshAdmin(){
  say("更新中…");
  api("liff_admin_bootstrap", { refresh: true }).then(renderAdmin).catch(function(e){ say("エラー: " + e.message); });
}

function showInvite(){
  if (!confirm("管理者の招待コードを発行しますか？\n6桁・24時間有効・1回限り")) return;
  var out = $("ad_out"); out.style.display = "block"; out.textContent = "発行中…";
  api("liff_admin_ops", { op: "invite" }).then(function(j){ out.textContent = j.text || ""; }).catch(function(e){ out.textContent = "エラー: " + e.message; });
}
// ---- 管理者（一覧・毎朝のまとめの受け取り・自分の登録の解除） ----
function myAdmin(st){ var me = (st && st.me) || {}; return (st && st.admins || []).filter(function(a){ return me.tail && a.tail === me.tail; })[0] || null; }
function renderAdmins(st){
  var box = $("a_admins"); if (!box) return; box.innerHTML = "";
  var mine = myAdmin(st);
  (st.admins || []).forEach(function(a){
    var row = el("div", "apl");
    row.appendChild(el("div", "nm", a.name + (a === mine ? "（自分）" : "")));
    row.appendChild(el("span", a.digest ? "tag att" : "tag abs", a.digest ? "通知あり" : "通知停止中"));
    box.appendChild(row);
  });
  $("a_targets").textContent = st.targetsText || "";
  // 自分の行が見つからないとき（更新前のサーバー）は、受け取りの状態が分からないためボタンを表示しない
  $("ad_digest").style.display = mine ? "" : "none";
  $("ad_digest").textContent = mine && !mine.digest ? "通知を再開" : "通知を停止";
}
function toggleDigest(){
  var mine = myAdmin(STATE); if (!mine) return;
  if (!mine.digest){
    say("更新中…");
    api("liff_admin_ops", { op: "digest_on" }).then(renderAdmin).catch(function(e){ say("エラー: " + e.message); });
    return;
  }
  if (!confirm("毎朝のまとめと【重要】通知の受信を停止しますか？")) return;
  say("更新中…");
  api("liff_admin_ops", { op: "digest_off" }).then(renderAdmin).catch(function(e){ say("エラー: " + e.message); });
}
function leaveAdmin(){
  if (!confirm("自分の管理者登録を解除しますか？\n解除後は管理画面を利用できません。メニューは友だち用に切り替わります。")) return;
  say("更新中…");
  api("liff_admin_ops", { op: "admin_leave" }).then(function(j){
    alert(j.message || "");
    if (window.liff && liff.isInClient && liff.isInClient()) liff.closeWindow();
    else location.href = location.origin + location.pathname;
  }).catch(function(e){ say("エラー: " + e.message); });
}
// ---- 文面（3つの群・その場で編集・見本つき） ----
var TEXT_TITLE = {
  "友だち追加": "友だち追加のあいさつ",
  "委員会へ連絡": "「委員会へ連絡」への返答", "自由文の返答": "自動応答に該当しないメッセージへの返答",
  "申込確認の結び": "申込確認の末尾", "キャンセル確認": "キャンセル確認", "前日リマインド": "前日リマインド（申込者宛て）",
  "定型_御礼": "御礼", "定型_変更連絡": "変更連絡", "定型_アンケート": "アンケートのお願い", "定型_当日案内": "当日のご案内"
};
var TEXT_DESC = {
  "友だち追加": "友だち追加時に送信します。受付中のイベントがあれば、案内カードが続きます。",
  "委員会へ連絡": "キーワード「委員会へ連絡」を受信すると返信する",
  "自由文の返答": "自動応答に該当しないメッセージへの返答。メッセージはLINE公式アカウントのチャットで確認して返信する",
  "申込確認の結び": "申込確認メッセージの末尾の文", "キャンセル確認": "キャンセル時に本人に送信される", "前日リマインド": "開催前日の朝に申込者に送信される。{info}は日時と場所",
  "定型_御礼": "手動送信と、参加者への翌朝の自動送信で使用します。", "定型_変更連絡": "申込者への連絡の「変更連絡」の定型文", "定型_アンケート": "申込者への連絡の「アンケートのお願い」の定型文", "定型_当日案内": "申込者への連絡の「当日のご案内」の定型文",
  "話を聞いてみたい": "友だちから「話を聞いてみたい」を受信したときの返信。管理者に【重要】の通知が届く（同じ人から6時間以内の2回目を除く）", "JCとは": "キーワードを受信すると返信する", "問い合わせ": "キーワードを受信すると返信する"
};
var SCENE_KEYS = ["友だち追加", "委員会へ連絡", "自由文の返答", "申込確認の結び", "キャンセル確認", "前日リマインド", "話を聞いてみたい"];
var RETIRED_TEXTS = ["即応", "紹介文", "会員グループ添え書き", "入会歓迎"]; // 2026-12-14 に廃止した文面。配信前の写しに行があっても一覧に表示しない
var PLACEHOLDERS = [["{name}", "宛先の氏名"], ["{event}", "イベント名"], ["{date}", "開催日"], ["{time}", "時間"], ["{place}", "場所"], ["{fee}", "参加費"], ["{map}", "地図"], ["{liff}", "申込画面のURL"], ["{info}", "日時と場所"]];
var OPEN_TEXT_KEY = null;
function textByKey(key){ return (STATE && STATE.texts || []).filter(function(t){ return t.key === key; })[0]; }
function textGroup(t){ if (t.key.indexOf("定型_") === 0) return "preset"; if (SCENE_KEYS.indexOf(t.key) >= 0) return "scene"; return "auto"; }
function sampleCtx(){
  return { name: "山田太郎", event: "10月交流会", date: "10月15日（木）", time: "19:00〜21:00", place: "沼津市内の会場", fee: "3,000円", map: "https://maps.app.goo.gl/xxxx", liff: "https://liff.line.me/…（申込画面）", info: "日時: 10月15日（木） 19:00〜21:00\n場所: 沼津市内の会場" };
}
function renderTexts(st){
  var box = $("a_texts"); if (!box) return; box.innerHTML = "";
  var list = (st.texts || []).filter(function(t){ return RETIRED_TEXTS.indexOf(t.key) < 0; });
  var groups = [["auto", "自動応答（キーワードを受信すると返信する）"], ["scene", "場面ごとの文面（自動で送信される）"], ["preset", "申込者への連絡の定型文（ボタンで挿入）"]];
  groups.forEach(function(g){
    var items = list.filter(function(t){ return textGroup(t) === g[0]; });
    if (!items.length && g[0] !== "auto") return;
    var grp = el("div", "panel tx-grp");
    grp.appendChild(el("div", "t", g[1]));
    if (!items.length) grp.appendChild(el("div", "hint", "登録されていません"));
    items.forEach(function(t){
      var row = el("div", "tx-row" + (OPEN_TEXT_KEY === t.key ? " on" : "")); row.onclick = function(){ openText(t.key); };
      var head = el("div", "tx-head");
      var title = TEXT_TITLE[t.key] || t.key;
      head.appendChild(el("span", "tx-name", title));
      if (g[0] === "auto" && title !== t.key) head.appendChild(el("span", "tag", "「" + t.key + "」に応答"));
      if (g[0] === "auto" && !t.enabled) head.appendChild(el("span", "tag abs", "停止中"));
      if (g[0] === "auto" && t.notify) head.appendChild(el("span", "tag man", "まとめに記録"));
      if (/委員会で確認して入力/.test(t.text)) head.appendChild(el("span", "tag cxl", "仮の本文・未掲載"));
      head.appendChild(el("span", "tx-arrow", OPEN_TEXT_KEY === t.key ? "▾" : "›"));
      row.appendChild(head);
      row.appendChild(el("div", "tx-body", t.text.replace(/\n+/g, " ／ ")));
      grp.appendChild(row);
      if (OPEN_TEXT_KEY === t.key) grp.appendChild(textEditor(t));
    });
    box.appendChild(grp);
  });
  if (OPEN_TEXT_KEY === "") box.appendChild(textEditor(null));
}
function textEditor(t){
  var isNew = !t;
  var wrap = el("div", "sub"); wrap.id = "text_editor";
  wrap.appendChild(el("div", "t", isNew ? "自動応答を追加" : (TEXT_TITLE[t.key] || t.key)));
  if (!isNew && TEXT_DESC[t.key]) wrap.appendChild(el("div", "hint", TEXT_DESC[t.key]));
  if (isNew){ wrap.appendChild(el("label", "", "キーワード（完全一致）")); var k = document.createElement("input"); k.id = "t_key"; k.placeholder = "例: 会費"; wrap.appendChild(k); }
  wrap.appendChild(el("label", "", "本文"));
  var ta = document.createElement("textarea"); ta.id = "t_text"; ta.rows = 9; ta.value = isNew ? "" : t.text; ta.style.fontSize = "14px"; setTimeout(function(){ autosizeTA(ta); }, 0); ta.style.lineHeight = "1.5";
  ta.oninput = function(){ updateTextPreview(); };
  wrap.appendChild(ta);
  var chips = el("div", "apl"); chips.style.flexWrap = "wrap"; chips.style.marginTop = "6px";
  chips.appendChild(el("small", "", "差し込み項目: "));
  PLACEHOLDERS.forEach(function(p){ var b = el("button", "", p[1]); b.title = p[0]; b.style.fontSize = "11px"; b.onclick = function(){ insertAtCursor(ta, p[0]); }; chips.appendChild(b); });
  wrap.appendChild(chips);
  wrap.appendChild(el("div", "hint", "送信プレビュー（サンプルデータ）"));
  var pv = el("div", ""); pv.id = "t_preview"; pv.style.cssText = "white-space:pre-wrap;background:#f3f6f9;border-radius:8px;padding:10px;font-size:14px;margin:4px 0 8px";
  wrap.appendChild(pv);
  var group = isNew ? "auto" : textGroup(t);
  if (group === "auto"){
    var l1 = el("label", ""); l1.style.fontWeight = "normal"; var c1 = document.createElement("input"); c1.type = "checkbox"; c1.id = "t_enabled"; c1.style.width = "auto"; c1.checked = isNew ? true : t.enabled; l1.appendChild(c1); l1.appendChild(document.createTextNode(" キーワードを受信したら自動で返信する")); wrap.appendChild(l1);
    var l2 = el("label", ""); l2.style.fontWeight = "normal"; var c2 = document.createElement("input"); c2.type = "checkbox"; c2.id = "t_notify"; c2.style.width = "auto"; c2.checked = isNew ? false : t.notify; l2.appendChild(c2); l2.appendChild(document.createTextNode(" 受信を記録し、翌朝のまとめに表示する")); wrap.appendChild(l2);
  }
  var btns = el("div", ""); btns.style.cssText = "display:flex;gap:8px;margin-top:8px;flex-wrap:wrap";
  var mk = function(label, fn, style){ var b = el("button", "", label); b.onclick = fn; b.style.cssText = "flex:1;" + (style || ""); btns.appendChild(b); };
  mk("保存", function(){ saveText(isNew ? "" : t.key); }, "background:var(--blue);color:#fff");
  mk("自分にテスト送信", function(){ testText(isNew ? "" : t.key); });
  if (group === "auto" && !isNew) mk("削除", function(){ deleteText(t.key); }, "background:#999;color:#fff");
  mk("閉じる", function(){ OPEN_TEXT_KEY = null; renderTexts(STATE); });
  wrap.appendChild(btns);
  setTimeout(updateTextPreview, 0);
  return wrap;
}
// イベントの表示例（updatePreview）とは別の関数。同じ名前にすると、後から定義した関数だけが呼ばれる
function updateTextPreview(){ var ta = $("t_text"), pv = $("t_preview"); if (ta && pv) pv.textContent = fillTplClient(ta.value, sampleCtx()) || "（本文が未入力です）"; }
function insertAtCursor(ta, text){
  var s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + text.length; ta.focus(); updateTextPreview();
}
function openText(key){
  OPEN_TEXT_KEY = key;
  renderTexts(STATE);
  var ed = $("text_editor"); if (ed) setTimeout(function(){ ed.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, 50);
}
function textData(op, key){
  var t = key ? textByKey(key) : null;
  var isNew = !t;
  return { op: op, key: isNew ? ($("t_key") ? $("t_key").value.trim() : "") : t.key, text: $("t_text").value,
           enabled: $("t_enabled") ? $("t_enabled").checked : (t ? t.enabled : false), notify: $("t_notify") ? $("t_notify").checked : (t ? t.notify : false) };
}
function saveText(key){
  var d = textData("set", key);
  if (!d.key){ alert("キーワードを入力してください"); return; }
  if (!d.text.trim()){ alert("本文を入力してください"); return; }
  KEEP_SCROLL = true; say("保存中…");
  api("liff_admin_text", { data: d }).then(function(st){ OPEN_TEXT_KEY = d.key; renderAdmin(st); }).catch(function(e){ say("エラー: " + e.message); });
}
function testText(key){
  var d = textData("test", key);
  if (!d.text.trim()){ alert("本文を入力してください"); return; }
  KEEP_SCROLL = true; say("送信中…");
  var text = d.text;
  api("liff_admin_text", { data: d }).then(function(st){ renderAdmin(st); var ta = $("t_text"); if (ta) { ta.value = text; updateTextPreview(); } }).catch(function(e){ say("エラー: " + e.message); });
}
function deleteText(key){
  if (!confirm("「" + key + "」を削除しますか？")) return;
  KEEP_SCROLL = true;
  api("liff_admin_text", { data: { op: "delete", key: key } }).then(function(st){ OPEN_TEXT_KEY = null; renderAdmin(st); }).catch(function(e){ say("エラー: " + e.message); });
}
function rebuildMenus(){
  if (!confirm("友だち用と管理者用のメニューを再作成しますか？\n所要時間は約1分です。")) return;
  say("再作成中…");
  api("liff_admin_menus", {}).then(renderAdmin).catch(function(e){ say("エラー: " + e.message); });
}
// 差し込み（クライアント側。定型文の挿入用）
function fillTplClient(text, ctx){
  var t = String(text || "");
  Object.keys(ctx || {}).forEach(function(k){ t = t.split("{" + k + "}").join(ctx[k] == null ? "" : String(ctx[k])); });
  return t.split("\n").filter(function(l){ return !/^[^:：]{1,12}[:：]\s*$/.test(l); }).join("\n");
}

document.addEventListener("keydown", function(ev){
  if (MODE === "admin" && /^[1-3]$/.test(ev.key) && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !/INPUT|TEXTAREA|SELECT/.test(ev.target && ev.target.tagName || "")){
    showView(["event", "texts", "help"][Number(ev.key) - 1]);
  }
  if (ev.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(ev.target && ev.target.tagName || "")){ var q = document.querySelector("section.vw.on input[id$='_q']"); if (q){ ev.preventDefault(); q.focus(); } }
});
window.addEventListener("resize", function(){ placePreview(); });
// 配信カードのプレビュー: PC では右の列（申込者の上）、スマホではフォームの中（保存ボタンの上）
function placePreview(){
  var pv = $("pv_wrap"), right = $("ev_right"), form = $("ev_form"); if (!pv || !right || !form) return;
  if (window.innerWidth >= 900){ if (pv.parentNode !== right) right.insertBefore(pv, right.firstChild); pv.style.marginTop = "0"; }
  else if (pv.parentNode !== form){ form.insertBefore(pv, $("schedule_note")); pv.style.marginTop = "16px"; }
}

// PCで開きっぱなしでも最新に: 5分ごと（タブが見えているときだけ）。文面の編集中は次の機会に
var AUTO_REFRESH_MS = 5 * 60 * 1000;
function autoRefresh(){
  if (MODE !== "admin" || !STATE || document.hidden) return;
  if (OPEN_TEXT_KEY !== null) return;
  if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
  KEEP_SCROLL = true;
  fastBootstrap("liff_admin_bootstrap").then(function(st){ renderAdmin(st); say("最終更新（" + new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) + "）"); }).catch(function(){});
}
setInterval(autoRefresh, AUTO_REFRESH_MS);
document.addEventListener("visibilitychange", function(){ if (!document.hidden && MODE === "admin" && STATE) autoRefresh(); });

function closeLiff(){
  try { liff.closeWindow(); } catch (e) { $("done").style.display = "none"; }
}

/* ---------- 管理者モード ---------- */

var flyerBusy = false, backImage = "";
function setSide(back, url){
  var img = $(back ? "a_backprev" : "a_prev");
  var remove = $(back ? "a_rmback" : "a_rmimg");
  if (url) img.src = url; else img.removeAttribute("src");
  img.hidden = !url;
  remove.parentElement.hidden = !url;
  remove.checked = false;
}
function loadFlyer(e){
  A_IMG = A_RATIO = backImage = "";
  setSide(false, e && e.img);
  setSide(true, e && e.backImg);
  $("flyer_status").textContent = "";
}
function sideUrl(back){
  var img = $(back ? "a_backprev" : "a_prev");
  return img.hidden || $(back ? "a_rmback" : "a_rmimg").checked ? "" : img.src;
}
function jpeg(canvas){
  for (var quality of [0.9,0.8,0.68]){
    var url = canvas.toDataURL("image/jpeg",quality);
    if (url.startsWith("data:image/jpeg;") && url.length < 2796100) return url;
  }
  throw new Error("画像を縮小してから選択してください。");
}
async function readPicture(file){
  var im = new Image(), src = URL.createObjectURL(file);
  try {
    im.src = src;
    await im.decode();
    var scale = Math.min(1,1400/im.width,2200/im.height);
    var c = document.createElement("canvas");
    c.width = Math.max(1,Math.round(im.width*scale));
    c.height = Math.max(1,Math.round(im.height*scale));
    var ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0,0,c.width,c.height);
    ctx.drawImage(im,0,0,c.width,c.height);
    return { url:jpeg(c), ratio:c.width+":"+c.height };
  } finally { URL.revokeObjectURL(src); }
}
async function readFlyerPdf(file){
  var root = new URL("assets/pdfjs-6.5.438/",document.baseURI).href;
  var lib = await import(root+"pdf.min.mjs");
  lib.GlobalWorkerOptions.workerSrc = root+"pdf.worker.min.mjs";
  var task = lib.getDocument({data:await file.arrayBuffer(), cMapUrl:root+"cmaps/", cMapPacked:true,
    standardFontDataUrl:root+"standard_fonts/", wasmUrl:root+"wasm/", isEvalSupported:false, stopAtErrors:true});
  try {
    var doc = await task.promise, pages = [];
    if (doc.numPages > 2) throw new Error("PDFは2ページまでです。表面と裏面だけのPDFを選択してください。");
    for (var n=1;n<=doc.numPages;n++){
      $("flyer_status").textContent = "PDFを変換中（"+n+" / "+doc.numPages+"）";
      var page = await doc.getPage(n), v = page.getViewport({scale:1});
      var view = page.getViewport({scale:Math.min(1400/v.width,2200/v.height)});
      var c = document.createElement("canvas");
      c.width = Math.ceil(view.width); c.height = Math.ceil(view.height);
      await page.render({canvasContext:c.getContext("2d"),viewport:view}).promise;
      pages.push({url:jpeg(c),ratio:c.width+":"+c.height});
      c.width = c.height = 0;
      page.cleanup();
    }
    return pages;
  } finally { await task.destroy(); }
}
async function selectFlyer(ev){
  var input = ev.target, file = input.files[0], pdf = input.id === "a_pdf";
  if (!file || flyerBusy || eventBusy()) return;
  input.value = "";
  flyerBusy = $("flyer_files").disabled = true;
  var status = $("flyer_status");
  status.textContent = "読み込み中…";
  try {
    var pages = pdf ? await readFlyerPdf(file) : [await readPicture(file)];
    if (input.id !== "a_back"){
      A_IMG = pages[0].url; A_RATIO = pages[0].ratio;
      setSide(false,A_IMG);
    }
    if (pdf || input.id === "a_back"){
      backImage = pdf ? (pages[1] ? pages[1].url : "") : pages[0].url;
      setSide(true,backImage);
      $("a_rmback").checked = !backImage;
    }
    eventDirty = true;
    updatePreview();
    status.textContent = pdf ? (pages.length===2 ? "表面と裏面を取り込みました。" : "表面のみ取り込みました。保存すると裏面は残りません。") : "";
  } catch(err){
    status.textContent = /^(PDFは2ページ|画像を縮小)/.test(err.message) ? err.message :
      (pdf ? "PDFを読み込めません。パスワードのないPDF、または画像を選択してください。" : "画像を読み込めません。別の画像を選択してください。");
  } finally { flyerBusy = $("flyer_files").disabled = false; }
}
["a_img","a_back","a_pdf"].forEach(function(id){ $(id).addEventListener("change",selectFlyer); });

// 案内文の取り込み。外部に送信せず、読み切れない行は案内文に残す。
function parseEventText(text, today){
  var fields = {}, notes = [], rest = [], dates = [], times = [], limits = [];
  var dayPattern = /(?:(20\d{2})\s*[年./-]\s*)?(\d{1,2})\s*[月/]\s*(\d{1,2})(?!\d)\s*日?(?:\s*\(([日月火水木金土])(?:曜(?:日)?)?(?:・祝)?\))?/g;
  var clockPattern = /(?:午前|午後)?\s*\d{1,2}(?::\d{2}|時(?:半|\d{1,2}分)?)/g;
  function pad(v){ return String(v).padStart(2,"0"); }
  function day(m, ref, deadline){
    var year = Number(m[1] || ref.slice(0,4)), md = pad(m[2])+"-"+pad(m[3]);
    if (!m[1] && md !== ref.slice(5)){
      if (deadline && md > ref.slice(5)) year--;
      if (!deadline && md < ref.slice(5)) year++;
    }
    var iso = year+"-"+md, dt = new Date(iso+"T00:00:00Z");
    if (!isFinite(dt) || dt.toISOString().slice(0,10) !== iso || (m[4] && "日月火水木金土"[dt.getUTCDay()] !== m[4])) return "";
    return iso;
  }
  function clock(v){
    var m = v.trim().match(/^(午前|午後)?\s*(\d+)(?:時|:)(半|\d+)?/);
    var h = Number(m[2]), min = m[3] === "半" ? 30 : Number(m[3] || 0);
    if (h>23 || min>59 || (m[1] && h>12)) return "";
    if (m[1]) h = h%12 + (m[1] === "午後" ? 12 : 0);
    return pad(h)+":"+pad(min);
  }
  var labels = {イベント名:"name",タイトル:"name",名称:"name",会場:"place",場所:"place",開催場所:"place",参加費:"fee",会費:"fee",料金:"fee",定員:"cap",募集人数:"cap",地図:"map",地図URL:"map",アクセス:"map"};
  text.trim().replace(/([^\s])[ \t　]+(?=(?:会場|場所|会費|参加費|定員|申込締切|時間|日時)[：:])/g,"$1\n").split(/\r?\n/).forEach(function(raw,i){
    var line = raw.trim().replace(/^[\s#*・●■◆▶📍📅🗓🕐⏰💰👥🎉📝📌🕒🕖🏢💴👤🗺⏳🔸🔹️]+/u,"").replace(/^[-+]\s+/,"").replace(/\*\*/g,"").replace(/^【([^】]+)】\s*/,"$1 ").trim();
    if (!line && raw.trim()) return;
    var s = line.normalize("NFKC");
    var labeled = line.match(/^(イベント名|タイトル|名称|開催場所|会場|場所|参加費|会費|料金|定員|募集人数|地図URL|地図|アクセス)(?:\s*[:：]\s*|\s+)(.+)$/);
    if (labeled){
      var key = labels[labeled[1]], value = labeled[2].trim();
      if (key === "cap"){
        var cap = value.normalize("NFKC").match(/^(?:先着|最大)?\s*([1-9]\d*)\s*(?:人|名)?(?:様)?$/);
        value = cap ? cap[1] : "";
      }
      if (key === "map" && !/^https:\/\/(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|maps\.google\.(?:com|co\.jp)\/|(?:www\.)?google\.(?:com|co\.jp)\/maps)[^\s]*$/.test(value)) value = "";
      if (value && !fields[key]) { fields[key] = value; return; }
      rest.push(raw); return;
    }
    if (/^https:\/\/(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|maps\.google\.(?:com|co\.jp)\/|(?:www\.)?google\.(?:com|co\.jp)\/maps)\S+$/.test(line) && !fields.map){
      fields.map = line; return;
    }
    if (/https?:|^(?:予約配信|配信|申込開始|申し込み開始)/.test(s)){ rest.push(raw); return; }
    s = s.replace(/(20\d\d)[.-](\d{1,2})[.-](\d{1,2})/g,"$1年$2月$3日");
    var ds = Array.from(s.matchAll(dayPattern)).filter(function(m){ return !m.index || !/[\d./-]/.test(s[m.index-1]); });
    if (/締[め切]|〆|申(?:し)?込(?:み)?(?:期限|期日|.*まで)/.test(s)){
      ds.forEach(function(m){ limits.push(m); });
      if (ds.length !== 1 || s.match(clockPattern) || /開催|日時/.test(s)) rest.push(raw);
      if (s.match(clockPattern)) notes.push("締切は日付単位です。時刻の指定は案内文に残しました。");
      return;
    }
    var detail = /^(?:開催日時|開催日|日時|日程|日付|開催時間|時間|開始時刻|時間帯)\s*[:：]?\s*/;
    if (/^(?:開場|受付|集合|住所)/.test(s)) { rest.push(raw); return; }
    var timed = s.replace(/\([^)]*(?:受付|開場|集合)[^)]*\)/g,"").replace(/(?:受付|開場|集合).*$/,"");
    var ts = timed.match(clockPattern) || [];
    if (ds.length || ts.length || detail.test(s)){
      ds.forEach(function(m){ dates.push(m); });
      if (ts.length){
        var vals = ts.map(clock);
        times.push(vals.length <= 2 && vals.every(Boolean) && (vals.length === 1 || (vals[0]<vals[1] && /[~〜\-–—]|から/.test(timed.replace(dayPattern,"")))) ? vals.join("〜") : "");
      }
      var extra = s.replace(detail,"").replace(dayPattern,"").replace(clockPattern,"").replace(/から|まで|[\s~〜\-–—:]/g,"");
      if (extra || ds.length>1 || ts.length>2 || (!ds.length && !ts.length)) rest.push(raw);
      return;
    }
    if (i === 0 && line && line.length <= 60 && !/[。!?！？]$/.test(line) && !/^(?:こんにちは|皆さま|皆様|お知らせ|ご案内|案内文|=)/.test(line)){
      fields.name = line; return;
    }
    rest.push(raw);
  });
  if (dates.length === 1) fields.date = day(dates[0],today,false);
  if (times.length === 1) fields.time = times[0];
  if (limits.length === 1 && (fields.date || limits[0][1])) fields.deadline = day(limits[0],fields.date || today,true);
  if (fields.deadline && fields.date && (fields.deadline>fields.date || fields.deadline<today)) fields.deadline = "";
  if (dates.length && !fields.date) notes.push("開催日が複数あるか、日付・曜日が合いません。");
  if (fields.date && !dates[0][1]) notes.push("開催年を自動設定しました。年をご確認ください。");
  if (fields.date && fields.date<today) notes.push("開催日が過去の日付です。");
  if (times.length && !fields.time) notes.push("開催時間を確認してください。");
  if (limits.length && !fields.deadline) notes.push("締切日を確認してください。");
  fields.desc = rest.join("\n").trim();
  return { fields: fields, notes: notes };
}

function importEvent(){
  var input = $("import_text"), note = $("import_note");
  if (!input.value.trim()){ note.textContent = "案内文を貼り付けてください。"; input.focus(); return; }
  var result = parseEventText(input.value, new Date(Date.now()+9*3600000).toISOString().slice(0,10));
  var names = { name:"イベント名", date:"開催日", time:"時間", place:"会場", deadline:"締切日", cap:"定員", fee:"参加費", map:"地図", desc:"案内文" };
  var filled = [], missing = [], skipped = [];
  Object.keys(names).forEach(function(k){
    var box = $("a_"+k), value = result.fields[k];
    if (value && /^\s*=/.test(value)){ result.notes.push(names[k]+"の先頭に「=」があるため取り込めません。"); value = ""; }
    if (value && box.value && box.value !== value) skipped.push(names[k]);
    if (!box.value && value){ box.value = value; filled.push(names[k]); }
    if (!box.value && ["name","date","time","place"].includes(k)) missing.push(names[k]);
  });
  var lines = [filled.length ? "反映済み　"+filled.join("・") : "反映対象なし"];
  if (skipped.length) lines.push("入力済み（変更なし）　"+skipped.join("・"));
  if (missing.length) lines.push("空欄　"+missing.join("・"));
  if (!$("a_deadline").value) lines.push("申込締切日　未設定");
  note.textContent = lines.concat(result.notes, "保存前に内容をご確認ください。").join("\n");
  autosizeTA($("a_desc")); updatePreview();
  note.scrollIntoView({block:"start",behavior:"smooth"});
}

// 開催日を入れたら締切日を2日前で自動提案（締切が空欄のときだけ）
$("a_date").addEventListener("change", function(){
  if ($("a_deadline").value) return;
  var m = $("a_date").value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return;
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 2);
  var pad = function(n){ return (n < 10 ? "0" : "") + n; };
  $("a_deadline").value = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  updatePreview();
});

function curEvent(name){ return STATE && STATE.events ? (STATE.events.filter(function(e){ return e.name === name; })[0] || null) : null; }

function updateScheduleLabels(){
  var scheduled = $("a_sched").value;
  $("a_save").textContent = scheduled ? "保存・配信予約" : "保存";
  $("schedule_note").hidden = !scheduled;
  $("schedule_note").textContent = scheduled ? "全員配信の予約　" + scheduled.replace("T"," ") + "（テスト送信でも予約を保存します）" : "";
}
$("a_sched").addEventListener("input", updateScheduleLabels);

function updatePreview(){
  updateScheduleLabels();
  var name = $("a_name").value.trim();
  $("pv_name").textContent = name || "（イベント名）";
  $("pv_date").textContent = "日時: " + jpDate($("a_date").value) + " " + $("a_time").value;
  $("pv_place").textContent = "場所: " + $("a_place").value;
  var fee = $("a_fee").value.trim();
  $("pv_fee").style.display = fee ? "block" : "none"; $("pv_fee").textContent = "参加費: " + fee;
  var cap = Number($("a_cap").value);
  var cur = curEvent(name);
  var cnt = cur ? cur.count : 0;
  $("pv_rem").style.display = cap > 0 ? "block" : "none"; $("pv_rem").textContent = "定員: " + cap + "名";
  $("pv_desc").textContent = $("a_desc").value;
  var dl = $("a_deadline").value;
  $("pv_btn").textContent = "参加する" + (dl ? "（締切" + jpDate(dl) + "）" : "");
  $("pv_map").style.display = /^https?:\/\//.test($("a_map").value.trim()) ? "block" : "none";
  var back = sideUrl(true);
  $("pv_back").hidden = !back;
  if (back) $("pv_back").src = back; else $("pv_back").removeAttribute("src");
  var src = sideUrl(false) || "assets/jci-banner-v2.png";
  if (src){ $("pv_img").src = src; $("pv_img").style.display = "block"; } else { $("pv_img").style.display = "none"; }
}
["a_name","a_date","a_time","a_place","a_desc","a_deadline","a_fee","a_map","a_cap"].forEach(function(id){ $(id).addEventListener("input", updatePreview); });

// 受付中→予約あり→受付終了→終了・停止 の順に並べる
function sortedEvents(evs){
  var rank = function(e){ if (e.past || !e.active) return 3; if (e.open) return 0; if (e.scheduleAt) return 1; return 2; };
  return evs.slice().sort(function(a, b){ var r = rank(a) - rank(b); if (r) return r; return (a.date || "").localeCompare(b.date || ""); });
}

function healthMessage(h, stale){
  var time = Date.parse(h.at);
  var at = isFinite(time) ? new Date(time + 9*3600000).toISOString().slice(0,16).replace("T"," ").replace(/-/g,"/") + "（日本時間）" : "不明";
  var title = !h.reachable ? "サーバー接続エラー" : stale ? "自動点検の更新なし" : "自動点検　要確認";
  var details = (h.warnings || []).slice(0,5).map(function(w){
    if (/LINE からの受信（最終/.test(w) && /24時間以上/.test(w)){
      return w.replace(/^【要確認】\s*/,"").split("（24時間以上")[0] + "\n24時間以上受信していません。公式LINEに「点検」と送信し、返信の有無を確認してください。";
    }
    return w;
  });
  return [title, "点検日時　"+at].concat(details,"解消しない場合は、この画面を保守担当に共有してください。").join("\n");
}

function renderAdmin(st){
  var keepY = window.scrollY;
  STATE = st;
  placePreview();
  // 外形監視（Cloudflare の定期実行が GAS の点検を叩いた結果）。問題があるときだけ上に出す
  var hb = $("health_banner"), h = st.health;
  if (hb){
    var stale = !!(h && h.at && Date.now() - new Date(h.at).getTime() > 36 * 3600 * 1000);
    if (h && (!h.reachable || !h.ok || stale)){
      hb.style.display = "block";
      hb.textContent = healthMessage(h, stale);
    } else hb.style.display = "none";
  }
  document.body.classList.add("admin");
  document.title = "管理画面 - 沼津JC公式LINE";

  $("user_ui").style.display = "none";
  $("admin_ui").classList.add("shown");
  showDbg("admin panel rendered");
  if (st.message){ say(st.message); } else { $("msg").textContent = "管理者　" + (myName() || "ログイン中"); }
  var s = $("a_ev");
  var cur = s.value;
  s.innerHTML = "<option value=''>（新規作成）</option>";
  sortedEvents(visibleEvents(st)).forEach(function(e){
    var o = document.createElement("option");
    o.value = e.name;
    var state = (e.past || !e.active) ? "終了" : (e.open ? "受付中" : "受付終了");
    var extra = (e.broadcastAt ? "・配信済" + e.broadcastAt : "") + (e.scheduleAt ? "・予約" + e.scheduleAt.replace("T", " ") : "");
    o.textContent = (state === "終了" ? "（終了）" : "") + e.name + "（申込" + e.count + (e.cap ? "/" + e.cap : "") + "・" + state + extra + "）";
    s.appendChild(o);
  });
  if (cur && !Array.from(s.options).some(function(o){ return o.value === cur; }) && curEvent(cur)){
    s.add(new Option(cur,cur));
  }
  if (cur) s.value = cur;
  if (cur && !s.value){ setEventPage("list"); say("対象のイベントが見つかりません。一覧を確認してください。"); }
  $("event_switch").hidden = !s.value;
  $("rename_note").hidden = !s.value;
  fillSelect("m_kikkake", st.keiroList || [], "");
  fillDatalist((st.admins || []).map(function(a){ return a.name; }).filter(function(n){ return n && n !== "（表示名不明）"; }));
  var q = st.quota || {};
  $("ev_quota").textContent = "今月の配信通数: " + (q.used === null || q.used === undefined ? "取得不可" : q.used + (q.limit ? "／" + q.limit : "")) + (q.limit && q.used >= q.limit * 0.8 ? "（上限に近いため、有料プランへの切替を検討）" : "");
  $("worker_banner").style.display = st.worker ? "block" : "none"; $("worker_banner").textContent = st.worker || "";
  $("a_sheet").href = st.sheetUrl;
  $("pc_url").textContent = location.href.replace(/[?#].*$/, "").replace(/[^\/]*$/, "") + "admin.html";
  renderEventTable(st);
  $("import_box").hidden = !!$("a_ev").value || !!COPY_FROM;
  renderAdmins(st);
  renderTexts(st);
  renderApplicants();
  if (!VIEW_CUR){
    VIEW_CUR = { event: "event", texts: "texts", help: "help" }[VIEW] || "event"; // 廃止したタブの指定（古いメニューの ?v=cases など）はイベント
  }
  showView(VIEW_CUR);
  if (keepY) setTimeout(function(){ window.scrollTo({ top: keepY }); }, 0);
  updatePreview();
  $("ev_copy").style.display = $("a_ev").value ? "inline-block" : "none";
  var evd = $("ev_del"); if (evd) evd.style.display = $("a_ev").value ? "inline-block" : "none";
}

// 選択中のイベントの状況（申込・配信・締切前の案内・御礼・当日の件数）を1行で
function renderEvStatus(e){
  var box = $("ev_status"); if (!box) return;
  box.style.display = e ? "block" : "none";
  box.textContent = e ? "申込 " + e.count + "件" + (e.cap ? "（定員 " + e.cap + "名）" : "") + (e.broadcastAt ? "／配信済 " + e.broadcastAt : "／未配信") + (e.deadlineRemind ? "／締切前の案内 " + e.deadlineRemindAt : "") + (e.thanksSent ? "／御礼 " + e.thanksSent : "") + (e.dayStats ? "／当日: QR読み取り " + e.dayStats.reads + "・友だち追加 " + e.dayStats.adds + "・申込 " + e.dayStats.applies : "") : "";
}
function renderApplicants(){
  var n = $("a_ev").value;
  var e = curEvent(n);
  renderEvStatus(e);
  var panel = $("apl_panel");
  if (!e){ panel.style.display = "none"; return; }
  panel.style.display = "block";
  $("apl_title").textContent = e.name;
  var list = $("apl_list"); list.innerHTML = "";
  var cnt = { att: 0, abs: 0, cxl: 0, none: 0 };
  e.applicants.forEach(function(a){ if (a.taio === "参加") cnt.att++; else if (a.taio === "欠席") cnt.abs++; else if (a.taio === "キャンセル") cnt.cxl++; else cnt.none++; });
  $("apl_stats").textContent = "申込 " + e.count + "件（" + (e.people || e.count) + "名）　参加 " + cnt.att + "・欠席 " + cnt.abs + "・未記録 " + cnt.none + (cnt.cxl ? "・キャンセル " + cnt.cxl : "");
  if (!e.applicants.length){ list.appendChild(el("div", "hint", "申込はありません")); return; }
  var q = ($("apl_q").value || "").trim().toLowerCase();
  var shown = e.applicants.filter(function(a){ return !q || (a.name + " " + (a.company || "")).toLowerCase().indexOf(q) >= 0; });
  if (!shown.length){ list.appendChild(el("div", "hint", "該当なし")); return; }
  shown.forEach(function(a){
    var row = el("div", "apl");
    var nm = el("div", "nm");
    nm.appendChild(el("div", "", a.name + (a.company ? "（" + a.company + "）" : "") + (a.dohanCount ? " 同伴" + a.dohanCount + "名" + (a.dohan ? "(" + a.dohan + ")" : "") : "")));
    nm.appendChild(el("small", "", (a.contact || "") + (a.kikkake ? "・" + a.kikkake : "") + (a.hasLine ? "" : "・LINE未紐付")));
    row.appendChild(nm);
    if (a.manual) row.appendChild(el("span", "tag man", "代理"));
    if (a.taio === "キャンセル"){
      row.appendChild(el("span", "tag cxl", "キャンセル"));
    } else {
      if (a.taio === "参加") row.appendChild(el("span", "tag att", "参加"));
      else if (a.taio === "欠席") row.appendChild(el("span", "tag abs", "欠席"));
      var bAtt = el("button", "b_att", "参加"); bAtt.onclick = function(){ setAttend(e.name, a.row, "参加", a); };
      var bAbs = el("button", "b_abs", "欠席"); bAbs.onclick = function(){ setAttend(e.name, a.row, "欠席", a); };
      row.appendChild(bAtt); row.appendChild(bAbs);
      if (a.taio){ var bClr = el("button", "b_clr", "取消"); bClr.onclick = function(){ setAttend(e.name, a.row, "", a); }; row.appendChild(bClr); }
    }
    list.appendChild(row);
  });
}

function setAttend(ev, row, status, a){
  if (!(row > 0)){ alert("登録処理中です。数秒後にもう一度お試しください"); return; }
  say("記録中…");
  // 行番号だけでなく、その人の名前・LINE_userId も渡す（写しが古くて行がずれていても別人に付かない）
  api("liff_admin_attend", { ev: ev, row: row, status: status, key: a ? { name: a.name || "", uid: a.uid || "" } : {} }).then(renderAdmin).catch(function(e){ say("エラー: " + e.message); });
}

function insertTpl(kind){
  var n = $("a_ev").value;
  var e = curEvent(n);
  var when = e ? jpDate(e.date) + " " + e.time : "";
  var keys = { thanks: "定型_御礼", change: "定型_変更連絡", survey: "定型_アンケート", remind: "定型_当日案内" };
  var t = textByKey(keys[kind]);
  var ctx = { event: e ? e.name : "イベント", date: e ? jpDate(e.date) : "", time: e ? e.time : "", place: e ? e.place : "", fee: e ? e.fee : "", map: e ? e.mapUrl : "" };
  $("a_msg").value = t ? fillTplClient(t.text, ctx) : "";
  $("a_msg").focus();
}

function adminMessage(){
  var n = $("a_ev").value;
  var text = $("a_msg").value.trim();
  if (!n){ alert("先にイベントを選択してください"); return; }
  if (!text){ alert("本文を入力してください"); return; }
  var e = curEvent(n);
  var cnt = e ? e.applicants.filter(function(a){ return a.hasLine && a.taio !== "キャンセル" && a.taio !== "欠席"; }).length : 0;
  if (!confirm("「" + n + "」の申込者" + cnt + "名にLINEで送信しますか？")) return;
  $("a_send").disabled = true;
  say("送信中…");
  api("liff_admin_message", { ev: n, text: text }).then(function(st){ $("a_send").disabled = false; $("a_msg").value = ""; renderAdmin(st); })
    .catch(function(e){ $("a_send").disabled = false; say("エラー: " + e.message); });
}

// 代理申込の二重登録の防止: 送信中はボタンを無効にする。応答を受信できなかった後に同じ内容で再度送信するときは、同じ合言葉（idem）を使う（1回目が登録済みなら、GAS は2回目を登録しない）。
// 「例外として受け付ける」のチェックは内容の比較に含めない（1回目の登録で満席になると、2回目は定員超過の案内が表示され、チェックして再度送信することになるため）
var M_SENT = { sig: "", idem: "" };
function adminAddApply(){
  var n = $("a_ev").value;
  if (!n){ alert("先にイベントを選択してください"); return; }
  var d = { name: $("m_name").value.trim(), company: $("m_company").value, contact: $("m_contact").value,
            dohan: $("m_dohan").value, dohanCount: $("m_dohan_count").value, kikkake: $("m_kikkake").value, shokai: $("m_shokai").value, memo: $("m_memo").value,
            consent: $("m_consent").checked, consentBy: $("m_consent_by").value.trim(), force: $("m_force").checked };
  if (!d.name){ alert("氏名を入力してください"); return; }
  if (!d.consent){ alert("本人に説明し、口頭で同意を確認した項目にチェックしてください"); $("m_consent").focus(); return; }
  if (!d.consentBy){ alert("確認した委員の氏名を入力してください"); $("m_consent_by").focus(); return; }
  var sig = JSON.stringify([n, Object.assign({}, d, { force: false })]);
  // 再送時は Worker の人数を増やさず、GAS が操作IDで登録済みか判定する。
  var retry = M_SENT.sig === sig;
  if (!retry) M_SENT = { sig: sig, idem: newIdem() };
  $("m_send").disabled = true;
  say("追加中…");
  api("liff_admin_add_apply", { ev: n, data: d, idem: M_SENT.idem }, retry).then(function(st){
    $("m_send").disabled = false; M_SENT = { sig: "", idem: "" };
    ["m_name","m_company","m_contact","m_dohan","m_shokai","m_memo"].forEach(function(id){ $(id).value = ""; });
    $("m_kikkake").value = ""; $("m_dohan_count").value = "0";
    $("m_consent").checked = false; $("m_force").checked = false;
    renderAdmin(st);
  }).catch(function(e){ $("m_send").disabled = false; say("エラー: " + e.message); });
}

function clearForm(){
  $("import_text").value = ""; $("import_note").textContent = "";
  $("import_box").hidden = !!$("a_ev").value;
  ["a_name","a_date","a_time","a_place","a_desc","a_deadline","a_cap","a_fee","a_map","a_sched"].forEach(function(id){ $(id).value = ""; });
  $("a_active").checked = true; $("a_dlremind").checked = false; $("a_thanks").checked = true;
  COPY_FROM = ""; loadFlyer(null);
}

function adminLoad(){
  setTimeout(autosizeAll, 0); // 読み込んだ案内文の長さに欄を合わせる
  var n = $("a_ev").value;
  clearForm();
  $("ev_copy").style.display = n ? "inline-block" : "none";
  $("ev_editing").textContent = n ? n : "新規登録";
  var evd2 = $("ev_del"); if (evd2) evd2.style.display = n ? "inline-block" : "none";
  if (!n){ renderApplicants(); updatePreview(); return; }
  var e = curEvent(n);
  if (!e) return;
  $("a_name").value = e.name; $("a_date").value = e.date; $("a_time").value = e.time;
  $("a_place").value = e.place; $("a_desc").value = e.desc; $("a_deadline").value = e.deadline;
  $("a_cap").value = e.cap; $("a_fee").value = e.fee; $("a_map").value = e.mapUrl; $("a_sched").value = e.scheduleAt || "";
  $("a_active").checked = e.active; $("a_dlremind").checked = !!e.deadlineRemind; $("a_thanks").checked = (e.thanksAuto !== false);
  loadFlyer(e);
  renderApplicants();
  updatePreview();

}

// 複製: 読込中のイベントを元に新規作成（日付・締切・予約・配信情報は空にする。画像は引き継ぐ）
function adminCopy(){
  var n = $("a_ev").value;
  var e = curEvent(n);
  if (!e) return;
  if (eventBusy()) return;
  if ((eventDirty || rosterDraft()) && !confirm("入力中の変更を破棄し、保存済みの内容を複製しますか？")) return;
  eventDirty = true;
  $("event_switch").hidden = $("rename_note").hidden = true;
  COPY_FROM = e.name;
  $("a_ev").value = "";
  $("ev_copy").style.display = "none";
  $("ev_editing").textContent = "「" + e.name + "」を複製中（新規のイベントとして保存されます）";
  $("a_name").value = e.name + "（コピー）";
  $("a_time").value = e.time; $("a_place").value = e.place; $("a_desc").value = e.desc;
  $("a_cap").value = e.cap; $("a_fee").value = e.fee; $("a_map").value = e.mapUrl;
  $("a_date").value = ""; $("a_deadline").value = ""; $("a_sched").value = ""; $("a_dlremind").checked = false; $("a_thanks").checked = true; $("a_active").checked = true;
  loadFlyer(e);
  renderApplicants();
  updatePreview();
  say("画像を含めて複製しました。イベント名と開催日を変更してください。");
  $("a_name").focus();
}

// LINE の画像メッセージ用。表裏の片方だけを選び直したときは保存済み画像も使用する。
async function linePreview(url){
  var img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  var scale = Math.min(0.8, 640 / Math.max(img.naturalWidth,img.naturalHeight));
  var c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  c.getContext("2d").drawImage(img,0,0,c.width,c.height);
  return c.toDataURL("image/jpeg",0.8);
}

async function adminSave(mode){
  if (eventBusy()) return;
  var d = { name: $("a_name").value.trim(), date: $("a_date").value, time: $("a_time").value,
            place: $("a_place").value, desc: $("a_desc").value, deadline: $("a_deadline").value,
            cap: $("a_cap").value, fee: $("a_fee").value.trim(), mapUrl: $("a_map").value.trim(),
            scheduleAt: $("a_sched").value || "", active: $("a_active").checked,
            deadlineRemind: $("a_dlremind").checked, thanksAuto: $("a_thanks").checked,
            imageBase64: $("a_rmimg").checked ? "" : A_IMG, imageRatio: A_RATIO, removeImage: $("a_rmimg").checked, copyImageFrom: COPY_FROM,
            backImageBase64: $("a_rmback").checked ? "" : backImage, removeBackImage: $("a_rmback").checked,
            origName: $("a_ev").value || "" }; // 読み込んだイベントの元の名前（変えたときは申込も追随する）
  if (sideUrl(true) && !sideUrl(false)){ alert("表面を登録するか、裏面も削除してください"); return; }
  if (!d.name){ alert("イベント名は必須です"); return; }
  if (d.mapUrl && !/^https:\/\//.test(d.mapUrl)){ alert("地図URLには、https:// から始まるリンクを入力してください"); return; }
  var cur = curEvent(d.name);
  if (!$("a_ev").value && cur && !confirm("同じ名前のイベント「" + d.name + "」が既にあります。上書きしますか？")) return;
  if (mode === "all"){
    var warn = "「" + d.name + "」を保存して、友だち全員に今すぐ配信しますか？";
    if (cur && cur.broadcastAt) warn = cur.broadcastAt + " に配信済みです。「" + d.name + "」を保存して、友だち全員に再配信しますか？";
    if (!confirm(warn + (d.scheduleAt ? "\n即時配信すると予約は解除されます。" : ""))) return;
  }
  var btns = ["a_save","a_test","a_savebc"];
  btns.forEach(function(id){ $(id).disabled = true; });
  say(mode === "all" ? "保存して全員に配信中…" : mode === "test" ? "保存してテスト送信中…" : "保存中…");
  if (sideUrl(true) && (d.imageBase64 || d.backImageBase64)){
    $("flyer_files").disabled = true;
    try {
      var frontUrl = sideUrl(false), backUrl = sideUrl(true);
      d.frontPreviewBase64 = await linePreview(frontUrl);
      d.backPreviewBase64 = await linePreview(backUrl);
    } catch(err){
      btns.forEach(function(id){ $(id).disabled = false; });
      say("チラシを読み込めません。表面と裏面を選び直してください。");
      return;
    } finally { $("flyer_files").disabled = false; }
  }
  api("liff_admin_save", { data: d, broadcast: mode }).then(function(st){
    btns.forEach(function(id){ $(id).disabled = false; });
    COPY_FROM = ""; loadFlyer((st.events || []).find(function(e){ return e.name === d.name; }));
    updatePreview();
    if ((st.events || []).some(function(e){ return e.name === d.name; })){
      if (!Array.from($("a_ev").options).some(function(o){ return o.value === d.name; })) $("a_ev").add(new Option(d.name,d.name));
      $("a_ev").value = d.name;
      $("ev_editing").textContent = d.name;
    }
    eventDirty = false;
    renderAdmin(st);
    $("ev_copy").style.display = "inline-block";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }).catch(function(e){ btns.forEach(function(id){ $(id).disabled = false; }); say("エラー: " + e.message); });
}

boot();
