/* الإذاعات العربية — نواة التطبيق المشتركة (ويندوز، تطبيق الويب، أندرويد)
 * المحرّك: إذا وفّر النظام مشغّلاً أصلياً (window.NativeRadio في أندرويد) يُستخدم،
 * وإلا يُستخدم عنصر <audio> مع إعادة الاتصال التلقائية. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const audio = $('audio');
const LS = {
  get(k, d){ try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
// تطبيق الويب على https: المتصفح يمنع روابط http. في أندرويد يشغّلها المشغّل الأصلي فلا قيد.
// تطبيق ويندوز يسمح بروابط http رغم أن واجهته على https محلي.
const SECURE_PAGE = location.protocol === 'https:' && !window.NativeRadio && !window.radioHost;
// ويندوز: روابط http تمر عبر الممر الداخلي للتطبيق (انظر main.js) لأن الواجهة على https
const viaHost = u => window.radioHost && /^http:/i.test(u || '') ? '/__stream?u=' + encodeURIComponent(u) : u;
const state = {
  all: [], list: [], view: 'all', cat: 'all', country: 'all', q: '',
  favs: new Set(LS.get('ar.favs', [])), recent: LS.get('ar.recent', []),
  current: null, playing: false, sleepAt: 0, sleepTimer: null,
  mode: 'radio', radio: [], tv: [], tvRecent: LS.get('ar.tvrecent', []), tvCurrent: null
};
const recentOf = () => state.mode === 'tv' ? state.tvRecent : state.recent;

// ---------------------------------------------------------------- أدوات
const norm = s => (s || '').toString().toLowerCase()
  .replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();
const esc = s => (s ?? '').toString().replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hue = s => { let h = 0; for (const c of s || '') h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
function logoHTML(st, id = ''){
  const letter = esc((st.n || '?').trim().charAt(0).toUpperCase());
  const idAttr = id ? ` id="${id}"` : '';
  const bg = `style="background:hsl(${hue(st.n)} 45% 38%)"`;
  if (!st.l || (SECURE_PAGE && st.l.startsWith('http:'))) return `<div class="logo"${idAttr} ${bg}>${letter}</div>`;
  return `<div class="logo"${idAttr} ${bg}><img loading="lazy" src="${esc(viaHost(st.l))}" alt="" referrerpolicy="no-referrer"
    onerror="this.parentNode.textContent='${letter}'"></div>`;
}
function flagHTML(code){
  if (code === 'INT') return '<span aria-hidden="true">🌐</span>';
  if (!/^[A-Z]{2}$/.test(code || '')) return '';
  const c = code.toLowerCase();
  return `<img class="flag" src="https://flagcdn.com/w40/${c}.png" alt="" loading="lazy" onerror="this.remove()">`;
}
function toast(msg, ms = 2400){
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------------------------------------------------------- البيانات
async function loadTV(){
  try {
    const r = await fetch('tv.json');
    const ch = (await r.json()).channels;
    ch.forEach(s => s._q = norm(`${s.n} ${s.cn} ${s.kn}`));
    state.tv = ch;
  } catch { state.tv = []; }
  $('modes').hidden = !state.tv.length;
}
async function loadStations(){
  const r = await fetch('stations.json');
  const data = await r.json();
  let st = data.stations;
  if (SECURE_PAGE){
    // صفحة آمنة: نُبقي روابط https فقط، والمحطة التي لا تملك أياً منها تُخفى
    st = st.map(s => ({ ...s, u: s.u.filter(u => u.startsWith('https:')) })).filter(s => s.u.length);
  }
  st.forEach(s => s._q = norm(`${s.n} ${s.cn} ${s.kn}`));
  state.radio = st;
  await loadTV();
  setMode(LS.get('ar.mode', 'radio') === 'tv' && state.tv.length ? 'tv' : 'radio');
  const last = LS.get('ar.last', null);
  const lastSt = last && st.find(s => s.id === last);
  if (lastSt) showNowPlaying(lastSt);
}

// ---------------------------------------------------------------- راديو / تلفزيون
function setMode(m){
  state.mode = m; LS.set('ar.mode', m);
  state.all = m === 'tv' ? state.tv : state.radio;
  state.cat = 'all'; state.country = 'all';
  [...$('modes').children].forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  $('count').textContent = m === 'tv' ? `${state.tv.length} قناة` : `${state.radio.length} محطة`;
  $('q').placeholder = m === 'tv' ? 'ابحث باسم القناة أو الدولة…' : 'ابحث باسم المحطة أو الدولة…';
  $('recentTab').textContent = m === 'tv' ? '🕘 شاهدت مؤخراً' : '🕘 استمعت مؤخراً';
  document.body.dataset.mode = m;
  buildFilters(); render();
}
$('modes').onclick = e => { const b = e.target.closest('button'); if (b && b.dataset.mode !== state.mode) setMode(b.dataset.mode); };

// ---------------------------------------------------------------- الفلاتر والعرض
function counts(key, label){
  const m = new Map();
  for (const s of state.all){ const e = m.get(s[key]) || { k: s[key], label: s[label], n: 0 }; e.n++; m.set(s[key], e); }
  return [...m.values()].sort((a, b) => (b.k === 'INT') - (a.k === 'INT') || b.n - a.n);
}
function chip(group, value, label, n, pre = ''){
  const on = state[group] === value ? ' on' : '';
  return `<button class="chip${on}" data-g="${group}" data-v="${esc(value)}">${pre}${esc(label)}${n != null ? `<b>${n}</b>` : ''}</button>`;
}
function buildFilters(){
  $('cats').innerHTML = chip('cat', 'all', 'كل التصنيفات') + counts('k', 'kn').map(c => chip('cat', c.k, c.label, c.n)).join('');
  $('countries').innerHTML = chip('country', 'all', 'كل الدول') + counts('c', 'cn').map(c => chip('country', c.k, c.label, c.n, flagHTML(c.k))).join('');
  const cur = state.all.find(s => s.c === state.country);
  $('countryLabel').innerHTML = state.country === 'all' ? '🌍 كل الدول' : `${flagHTML(state.country)} ${esc(cur?.cn || '')}`;
}
document.addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  state[c.dataset.g] = c.dataset.v;
  if (c.dataset.g === 'country') $('countries').classList.remove('open');
  buildFilters(); render();
});
$('countryToggle').onclick = () => {
  const open = $('countries').classList.toggle('open');
  $('countryToggle').setAttribute('aria-expanded', open);
};
$('tabs').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  state.view = b.dataset.view;
  [...$('tabs').children].forEach(x => x.classList.toggle('on', x === b));
  render();
};
let qT; $('q').oninput = e => { clearTimeout(qT); qT = setTimeout(() => { state.q = norm(e.target.value); render(); }, 120); };

function filtered(){
  let src = state.all;
  if (state.view === 'fav') src = src.filter(s => state.favs.has(s.id));
  if (state.view === 'recent') src = recentOf().map(id => state.all.find(s => s.id === id)).filter(Boolean);
  return src.filter(s =>
    (state.cat === 'all' || s.k === state.cat) &&
    (state.country === 'all' || s.c === state.country) &&
    (!state.q || s._q.includes(state.q)));
}
function render(){
  state.list = filtered();
  const tv = state.mode === 'tv';
  const cur = tv ? state.tvCurrent?.id : state.current?.id;
  const live = tv ? !!state.tvCurrent : state.playing;
  $('grid').innerHTML = state.list.map(s => `
    <button class="card${s.id === cur ? ' playing' + (live ? ' live' : '') : ''}" data-id="${esc(s.id)}">
      ${logoHTML(s)}
      <div class="meta"><div class="name">${esc(s.n)}${state.favs.has(s.id) ? '<span class="star">★</span>' : ''}</div>
        <div class="sub">${esc(s.cn)} · ${esc(s.kn)}</div></div>
      <span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
    </button>`).join('');
  const empty = $('empty');
  empty.hidden = state.list.length > 0;
  if (!state.list.length){
    const what = tv ? 'قنوات' : 'محطات';
    empty.textContent = state.view === 'fav' ? `لا توجد ${what} مفضلة بعد. شغّل واحدة واضغط ☆ لإضافتها.`
      : state.view === 'recent' ? (tv ? 'لم تشاهد أي قناة بعد.' : 'لم تستمع لأي محطة بعد.') : 'لا توجد نتائج مطابقة.';
  }
}
$('grid').addEventListener('click', e => {
  const card = e.target.closest('.card'); if (!card) return;
  const st = state.all.find(s => s.id === card.dataset.id);
  if (state.mode === 'tv'){
    if (state.tvCurrent?.id !== st.id) startTV(st);
    $('tv').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }
  if (state.current?.id === st.id && state.playing) engine.stop(); else startStation(st);
});

// ---------------------------------------------------------------- حالة المشغّل (مشتركة بين المحرّكات)
function setStatus(kind, text){
  const el = $('npStatus'); el.className = 'status ' + (kind || ''); el.querySelector('span').textContent = text;
  const live = kind === 'live';
  if (live !== state.playingLive){ state.playingLive = live; }
  document.querySelectorAll('.card.playing').forEach(c => c.classList.toggle('live', live));
}
function setPlaying(on){
  state.playing = on;
  $('playBtn').textContent = on ? '⏸' : '▶';
  if (!on) document.querySelectorAll('.card.playing').forEach(c => c.classList.remove('live'));
}
function showNowPlaying(st){
  state.current = st;
  $('player').hidden = false;
  $('npName').textContent = st.n;
  $('npLogo').outerHTML = logoHTML(st, 'npLogo');
  updateFavBtn();
}
function startStation(st){
  closeTV();
  showNowPlaying(st);
  state.recent = [st.id, ...state.recent.filter(id => id !== st.id)].slice(0, 20);
  LS.set('ar.recent', state.recent); LS.set('ar.last', st.id);
  engine.play(st);
  render();
}
function step(d){
  const list = state.list.length ? state.list : state.all;
  const i = list.findIndex(s => s.id === state.current?.id);
  startStation(list[(i + d + list.length) % list.length]);
}
$('playBtn').onclick = () => state.playing ? engine.stop() : state.current && startStation(state.current);
$('nextBtn').onclick = () => step(1);
$('prevBtn').onclick = () => step(-1);
function updateFavBtn(){
  const on = state.current && state.favs.has(state.current.id);
  $('favBtn').textContent = on ? '★' : '☆'; $('favBtn').classList.toggle('on', !!on);
  const tvOn = state.tvCurrent && state.favs.has(state.tvCurrent.id);
  $('tvFav').textContent = tvOn ? '★' : '☆'; $('tvFav').classList.toggle('on', !!tvOn);
}
function toggleFav(id){
  if (!id) return;
  if (state.favs.has(id)){ state.favs.delete(id); toast('أُزيلت من المفضلة'); }
  else { state.favs.add(id); toast('أُضيفت إلى المفضلة ★'); }
  LS.set('ar.favs', [...state.favs]); updateFavBtn(); render();
}
$('favBtn').onclick = () => toggleFav(state.current?.id);
$('tvFav').onclick = () => toggleFav(state.tvCurrent?.id);

// ================================================================ التلفزيون (بث YouTube الرسمي للقناة)
// نعرض البث المباشر الحالي للقناة عبر مشغّل YouTube الرسمي؛ إن غيّرت القناة رابط بثها يتبعها تلقائياً.
let ytReady = null, ytPlayer = null;
function loadYT(){
  if (ytReady) return ytReady;
  ytReady = new Promise((res, rej) => {
    if (window.YT?.Player) return res();
    window.onYouTubeIframeAPIReady = res;
    const sc = document.createElement('script');
    sc.src = 'https://www.youtube.com/iframe_api';
    sc.onerror = () => { ytReady = null; rej(); };
    document.head.appendChild(sc);
  });
  return ytReady;
}
function tvMessage(text, ch){
  $('tvMsgText').textContent = text;
  $('tvMsgLink').href = `https://www.youtube.com/channel/${ch.id}/live`;
  $('tvMsg').hidden = false;
}
function destroyPlayer(){
  try { ytPlayer?.destroy(); } catch {}
  ytPlayer = null;
  if (!$('ytplayer')){ const d = document.createElement('div'); d.id = 'ytplayer'; $('tv').querySelector('.tv-frame').prepend(d); }
}
function startTV(ch){
  if (state.playing) engine.stop();                       // لا نشغّل الراديو والتلفزيون معاً
  state.tvCurrent = ch;
  state.tvRecent = [ch.id, ...state.tvRecent.filter(id => id !== ch.id)].slice(0, 20);
  LS.set('ar.tvrecent', state.tvRecent);
  $('tv').hidden = false; $('tvMsg').hidden = true;
  $('tvName').textContent = ch.n;
  $('tvSub').textContent = `${ch.cn} · ${ch.kn}`;
  $('tvLogo').outerHTML = logoHTML(ch, 'tvLogo');
  $('tvYT').href = `https://www.youtube.com/channel/${ch.id}/live`;
  updateFavBtn(); render();
  destroyPlayer();
  if (!ch.e){ tvMessage('هذه القناة لا تسمح بعرض بثها خارج YouTube.', ch); return; }
  loadYT().then(() => {
    if (state.tvCurrent !== ch) return;
    ytPlayer = new YT.Player('ytplayer', {
      width: '100%', height: '100%',
      videoId: 'live_stream',
      playerVars: { channel: ch.id, autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1, hl: 'ar' },
      events: {
        onReady: e => { try { e.target.playVideo(); } catch {} },
        onError: e => {
          const blocked = [101, 150, 152, 153].includes(e.data);
          tvMessage(blocked ? 'تعذّر عرض بث هذه القناة داخل التطبيق.' : 'القناة لا تبث مباشرة الآن، أو تعذّر الاتصال.', ch);
        }
      }
    });
  }).catch(() => tvMessage('تعذّر الاتصال بـ YouTube. تحقق من الإنترنت.', ch));
}
function closeTV(){
  if (!state.tvCurrent) return;
  destroyPlayer();
  state.tvCurrent = null; $('tv').hidden = true;
  if (state.mode === 'tv') render();
}
$('tvClose').onclick = closeTV;

// ---------------------------------------------------------------- مؤقت النوم
$('sleepBtn').onclick = () => $('sleepSheet').hidden = false;
$('sleepSheet').onclick = e => {
  const b = e.target.closest('button[data-min]');
  if (b || e.target === $('sleepSheet')) $('sleepSheet').hidden = true;
  if (!b) return;
  const min = +b.dataset.min;
  engine.sleep?.(min);            // أندرويد: المؤقت يعمل في الخدمة الأصلية حتى والشاشة مقفلة
  clearInterval(state.sleepTimer);
  state.sleepAt = min ? Date.now() + min * 60000 : 0;
  updateSleep();
  if (min){ state.sleepTimer = setInterval(updateSleep, 15000); toast(`سيتوقف التشغيل بعد ${b.textContent}`); }
  else toast('أُلغي المؤقت');
};
function updateSleep(){
  const left = state.sleepAt - Date.now();
  if (state.sleepAt && left <= 0){
    clearInterval(state.sleepTimer); state.sleepAt = 0; engine.stop(); toast('أُوقف التشغيل بالمؤقت');
  }
  $('sleepLabel').textContent = state.sleepAt ? `${Math.ceil(left / 60000)} د` : 'مؤقت';
  $('sleepBtn').classList.toggle('on', !!state.sleepAt);
}

// ================================================================ جدولة التشغيل
// كل جدول: { id, stationId, start:'03:00', end:'04:00', daily, date:'YYYY-MM-DD' للمرة الواحدة, fired }
// أندرويد: المنبّه الأصلي يشغّل ويوقف حتى والتطبيق مغلق. ويندوز والويب: هذا المجدول يفحص كل 10 ثوانٍ.
state.schedules = LS.get('ar.schedules', []);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function atTime(base, hhmm){ const [h, m] = hhmm.split(':').map(Number); const d = new Date(base); d.setHours(h, m, 0, 0); return d; }
// نافذة التشغيل الحالية أو القادمة لجدول ما: [بداية، نهاية]. النهاية قبل البداية تعني أنها بعد منتصف الليل.
function windowOf(s, now = new Date()){
  const span = base => { const st = atTime(base, s.start), en = atTime(base, s.end); if (en <= st) en.setDate(en.getDate() + 1); return [st, en]; };
  if (!s.daily) return span(new Date(s.date + 'T00:00:00'));
  for (const off of [-1, 0, 1]){ const b = new Date(now); b.setDate(b.getDate() + off); const w = span(b); if (now < w[1]) return w; }
}
function nextOneTimeDate(start){ const now = new Date(), t = atTime(now, start); if (t <= now) t.setDate(t.getDate() + 1); return ymd(t); }
function stationById(id){ return state.radio.find(s => s.id === id); }
function fmt12(hhmm){ const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'ص' : 'م'}`; }

function saveSchedules(){
  LS.set('ar.schedules', state.schedules);
  syncNativeSchedules();
  window.radioHost?.setKeepAlive?.(state.schedules.length > 0);   // ويندوز: يبقى في شريط المهام
  renderSchedules();
}
function syncNativeSchedules(){
  if (!window.NativeRadio?.setSchedules) return;
  const list = state.schedules.map(s => { const st = stationById(s.stationId); return st && {
    id: s.id, start: s.start, end: s.end, daily: !!s.daily, date: s.date || '',
    station: { id: st.id, name: st.n, subtitle: `${st.cn} · ${st.kn}`, urls: st.u, logo: st.l || '', hls: !!st.h } }; }).filter(Boolean);
  window.NativeRadio.setSchedules(JSON.stringify(list));
}
function renderSchedules(){
  const n = state.schedules.length;
  $('schedLabel').textContent = n ? `${n}` : 'جدولة';
  $('schedBtn').classList.toggle('on', n > 0);
  $('schedListTitle').hidden = !n;
  $('schedList').innerHTML = state.schedules.map(s => {
    const st = stationById(s.stationId);
    const when = s.daily ? 'كل يوم' : `مرة واحدة · ${s.date}`;
    return `<div class="sched-item"><div class="m"><div><b>${esc(st ? st.n : 'محطة غير متوفرة')}</b></div>
      <small><span class="t">${fmt12(s.start)} ← ${fmt12(s.end)}</span> · ${when}</small></div>
      <button data-del="${esc(s.id)}" aria-label="حذف">✕</button></div>`;
  }).join('');
}
function openSchedule(){
  const st = state.current;
  if (!st){ toast('اختر محطة أولاً ثم اضغط ⏰'); return; }
  $('schedStation').textContent = st.n;
  $('schedHint').textContent = window.NativeRadio
    ? 'تعمل الجدولة حتى والتطبيق مغلق والشاشة مقفلة، وتبقى بعد إعادة تشغيل الجوال.'
    : window.radioHost
      ? 'عند إغلاق النافذة يبقى التطبيق في شريط المهام (بجانب الساعة) ليعمل في الوقت المحدد. يجب ألا يكون الكمبيوتر في وضع السكون.'
      : 'في الآيفون والمتصفح: تعمل الجدولة فقط والتطبيق مفتوح على الشاشة. للتشغيل والجهاز مقفل استخدم نسخة أندرويد أو ويندوز.';
  renderSchedules();
  $('schedSheet').hidden = false;
}
$('schedBtn').onclick = openSchedule;
$('schedSheet').onclick = e => { if (e.target === $('schedSheet')) $('schedSheet').hidden = true; };
$('schedSave').onclick = () => {
  const st = state.current, start = $('schedStart').value, end = $('schedEnd').value, daily = $('schedDaily').checked;
  if (!st || !start || !end){ toast('حدّد وقت البدء والانتهاء'); return; }
  if (start === end){ toast('وقت الانتهاء يجب أن يختلف عن وقت البدء'); return; }
  const s = { id: 's' + Date.now().toString(36), stationId: st.id, start, end, daily, date: daily ? null : nextOneTimeDate(start) };
  state.schedules.push(s); saveSchedules();
  const [ws] = windowOf(s);
  toast(`سيبدأ تشغيل «${st.n}» ${ws.toDateString() === new Date().toDateString() ? 'اليوم' : 'غداً'} الساعة ${fmt12(start)}`, 3500);
  if (window.NativeRadio) scheduleTick();          // إن كانت النافذة الآن، ابدأ فوراً
};
$('schedList').onclick = e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  state.schedules = state.schedules.filter(s => s.id !== b.dataset.del); saveSchedules(); toast('حُذفت الجدولة');
};
function scheduleTick(){
  const now = new Date(); let changed = false;
  for (const s of [...state.schedules]){
    const st = stationById(s.stationId); if (!st) continue;
    const [ws, we] = windowOf(s, now), key = ws.toISOString();
    if (now >= ws && now < we && s.fired !== key){                 // بداية النافذة
      s.fired = key; s.active = true; s.endAt = we.toISOString(); changed = true;   // نحفظ نهاية هذه النافذة بعينها
      startStation(st); toast(`⏰ بدأ التشغيل المجدول: ${st.n}`, 4000);
    } else if (s.active && now >= new Date(s.endAt || we)){         // نهاية النافذة التي بدأت
      s.active = false; changed = true;
      if (state.current?.id === st.id){ engine.stop(); setStatus('', 'متوقف — انتهى وقت الجدولة'); toast('⏰ انتهى وقت التشغيل المجدول', 4000); }
      if (!s.daily) state.schedules = state.schedules.filter(x => x !== s);
    } else if (!s.daily && !s.active && now >= we){                 // مرة واحدة فات وقتها
      state.schedules = state.schedules.filter(x => x !== s); changed = true;
    }
  }
  if (changed) saveSchedules();
}

// ================================================================ محرّك الويب (<audio>)
// عند قفل الشاشة أو تصغير النافذة قد ينقطع الاتصال لحظياً؛ ما دام المستخدم لم يضغط إيقاف نعيد الاتصال.
const webEngine = (() => {
  const MAX_RETRIES = 40;
  const s = { st: null, idx: 0, attempt: 0, want: false, liveOnce: false, retries: 0,
              hls: null, timer: null, retryTimer: null, lastTime: -1, stuckSince: 0 };
  const hasMS = 'mediaSession' in navigator;
  const msState = v => { if (hasMS) try { navigator.mediaSession.playbackState = v; } catch {} };
  function cleanup(){
    clearTimeout(s.timer); clearTimeout(s.retryTimer);
    if (s.hls){ s.hls.destroy(); s.hls = null; }
    audio.removeAttribute('src'); audio.load();
  }
  function load(st, idx, reconnect){
    cleanup();
    if (!reconnect){ s.liveOnce = false; s.retries = 0; }
    s.st = st; s.idx = idx; s.want = true;
    const attempt = ++s.attempt, url = st.u[idx];
    setPlaying(true);
    if (!reconnect) setStatus('load', idx ? `تجربة رابط احتياطي ${idx}…` : 'جارٍ الاتصال…');
    const isHls = st.h || /\.m3u8(\?|$)/i.test(url);
    if (isHls && !audio.canPlayType('application/vnd.apple.mpegurl') && window.Hls?.isSupported()){
      s.hls = new Hls({ enableWorker: true, manifestLoadingMaxRetry: 4, levelLoadingMaxRetry: 4,
        xhrSetup: (xhr, u) => { if (viaHost(u) !== u) xhr.open('GET', viaHost(u), true); } });
      s.hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) fail(attempt); });
      s.hls.loadSource(url); s.hls.attachMedia(audio);
    } else audio.src = viaHost(url);
    audio.play().catch(err => { if (err.name !== 'AbortError') fail(attempt); });
    s.timer = setTimeout(() => { if (audio.readyState < 3) fail(attempt); }, 15000);
    s.lastTime = -1; s.stuckSince = Date.now();
    if (hasMS && !reconnect){
      const art = st.l && !(SECURE_PAGE && st.l.startsWith('http:')) ? [{ src: st.l, sizes: '512x512' }]
                : [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }];
      navigator.mediaSession.metadata = new MediaMetadata({ title: st.n, artist: `${st.cn} · ${st.kn}`, album: 'الإذاعات العربية', artwork: art });
    }
    msState('playing');
  }
  function fail(attempt){
    if (!s.st || !s.want || attempt !== s.attempt) return;
    if (s.liveOnce){ reconnect(); return; }
    if (s.idx + 1 < s.st.u.length){ load(s.st, s.idx + 1, false); return; }
    giveUp('تعذّر تشغيل هذه المحطة حالياً');
  }
  function reconnect(){
    if (s.retries >= MAX_RETRIES){ giveUp('انقطع البث ولم تنجح إعادة الاتصال'); return; }
    s.attempt++;
    const n = ++s.retries, delay = Math.min(1000 * 2 ** Math.min(n - 1, 4), 15000);
    const idx = (s.idx + (n > 2 ? 1 : 0)) % s.st.u.length;
    clearTimeout(s.timer); clearTimeout(s.retryTimer);
    setStatus('load', `انقطع الاتصال — إعادة الاتصال (${n})…`);
    s.retryTimer = setTimeout(() => s.want && load(s.st, idx, true), delay);
  }
  function giveUp(msg){ cleanup(); s.want = false; setPlaying(false); setStatus('err', msg); msState('paused'); }
  function stop(){ s.want = false; s.attempt++; cleanup(); setPlaying(false); setStatus('', 'متوقف'); msState('paused'); }

  audio.addEventListener('playing', () => {
    clearTimeout(s.timer); s.liveOnce = true; s.retries = 0; s.stuckSince = Date.now();
    setStatus('live', 'يبث الآن'); msState('playing');
  });
  audio.addEventListener('waiting', () => s.want && setStatus('load', 'جارٍ التحميل…'));
  audio.addEventListener('error', () => { if (audio.getAttribute('src')) fail(s.attempt); });
  audio.addEventListener('ended', () => fail(s.attempt));
  audio.addEventListener('pause', () => {
    if (s.want && audio.getAttribute('src')) setTimeout(() => {
      if (s.want && audio.paused) audio.play().catch(() => reconnect());
    }, 1500);
  });
  setInterval(() => {
    if (!s.want || !s.liveOnce || (s.retryTimer && s.retries)) return;
    if (audio.currentTime !== s.lastTime){ s.lastTime = audio.currentTime; s.stuckSince = Date.now(); return; }
    if (Date.now() - s.stuckSince > 12000){ s.stuckSince = Date.now(); fail(s.attempt); }
  }, 3000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && s.want && audio.paused && s.st) load(s.st, s.idx, true);
  });
  window.addEventListener('online', () => { if (s.want && s.st) load(s.st, s.idx, true); });
  if (hasMS){
    const h = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch {} };
    h('play', () => state.current && startStation(state.current));
    h('pause', stop); h('stop', stop);
    h('nexttrack', () => step(1)); h('previoustrack', () => step(-1));
  }
  audio.volume = LS.get('ar.vol', 0.8);
  return { play: st => load(st, 0, false), stop, setVolume: v => { audio.volume = v; } };
})();

// ================================================================ المحرّك الأصلي (أندرويد)
// تطبيق أندرويد يحقن window.NativeRadio: التشغيل يتم في خدمة أصلية تعمل والشاشة مقفلة،
// مع إشعار وأزرار شاشة القفل. نرسل له القائمة المعروضة كاملة ليتنقّل بين المحطات حتى والتطبيق مغلق.
const nativeEngine = window.NativeRadio && (() => {
  window.onNativeRadio = (ev, text, id) => {
    if (id && id !== state.current?.id){
      const st = state.all.find(s => s.id === id);
      if (st){ showNowPlaying(st); state.recent = [id, ...state.recent.filter(x => x !== id)].slice(0, 20);
               LS.set('ar.recent', state.recent); LS.set('ar.last', id); render(); }
    }
    if (ev === 'playing'){ setPlaying(true); setStatus('live', 'يبث الآن'); }
    else if (ev === 'loading'){ setPlaying(true); setStatus('load', text || 'جارٍ الاتصال…'); }
    else if (ev === 'stopped'){ setPlaying(false); setStatus('', 'متوقف'); }
    else if (ev === 'error'){ setPlaying(false); setStatus('err', text || 'تعذّر تشغيل هذه المحطة حالياً'); }
    else if (ev === 'sleepdone'){ state.sleepAt = 0; clearInterval(state.sleepTimer); updateSleep(); }
  };
  const item = s => ({ id: s.id, name: s.n, subtitle: `${s.cn} · ${s.kn}`, urls: s.u, logo: s.l || '', hls: !!s.h });
  return {
    play: st => {
      setPlaying(true); setStatus('load', 'جارٍ الاتصال…');
      let queue = state.list.some(s => s.id === st.id) ? state.list : [st];
      let index = queue.findIndex(s => s.id === st.id);
      if (queue.length > 300){ const from = Math.max(0, index - 150); queue = queue.slice(from, from + 300); index -= from; }
      window.NativeRadio.play(JSON.stringify({ queue: queue.map(item), index }));
    },
    stop: () => window.NativeRadio.stop(),
    setVolume: v => window.NativeRadio.setVolume(v),
    sleep: min => window.NativeRadio.sleep(min)
  };
})();

const engine = nativeEngine || webEngine;
$('vol').value = LS.get('ar.vol', 0.8);
$('vol').oninput = e => { engine.setVolume(+e.target.value); LS.set('ar.vol', +e.target.value); };

// اختصارات لوحة المفاتيح (ويندوز)
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || state.mode === 'tv') return;
  if (e.code === 'Space'){ e.preventDefault(); $('playBtn').click(); }
  else if (e.key === 'ArrowLeft') step(1);
  else if (e.key === 'ArrowRight') step(-1);
  else if (e.key === '/' || (e.ctrlKey && e.key === 'f')){ e.preventDefault(); $('q').focus(); }
});

// تطبيق الويب: العمل دون اتصال للواجهة نفسها
if ('serviceWorker' in navigator && !window.NativeRadio && !window.radioHost && (SECURE_PAGE || location.hostname === 'localhost')){
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

loadStations().then(() => {
  // أندرويد: المنبّه الأصلي يتولى الجدولة (يعمل والتطبيق مغلق). غيره: نفحص هنا كل 10 ثوانٍ.
  const now = new Date();                       // جداول المرة الواحدة التي فات وقتها
  state.schedules = state.schedules.filter(s => s.daily || now < windowOf(s, now)[1]);
  saveSchedules();
  if (!window.NativeRadio){ scheduleTick(); setInterval(scheduleTick, 10000); }
}).catch(() => toast('تعذّر تحميل قائمة المحطات', 5000));
})();
