import { steamCall } from './steam.js';
import { buildUpload, preventResize, sniffType, sha1Hex, uploadName } from './storage.js';
import { t } from './i18n.js';

const $ = id => document.getElementById(id);
const CHAT_URL = 'https://steamcommunity.com/chat';
const PAUSE_BETWEEN_FILES_MS = 1500;
const BIG_FILE = 8 * 1024 * 1024;
const MAX_FILE = 50 * 1024 * 1024;

for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
document.documentElement.lang = navigator.language || 'en';

const state = { items: [], chatTab: null, ready: false, running: false, stopRequested: false };

// ---------- Steam Chat connection ----------
async function findChatTab() {
  const tabs = await chrome.tabs.query({ url: CHAT_URL + '*' });
  return tabs.find(tab => tab.status === 'complete') || tabs[0] || null;
}

async function runSteam(op, args = {}) {
  if (!state.chatTab) return { error: 'not_ready' };
  try {
    const [result] = await chrome.scripting.executeScript({ target: { tabId: state.chatTab.id }, world: 'MAIN', func: steamCall, args: [op, args] });
    return result?.result ?? { error: 'failed' };
  } catch {
    return { error: 'not_ready' };
  }
}

function showStatus(kind, text) {
  $('statusDot').className = 'dot' + (kind === 'ok' ? ' ok' : kind === 'bad' ? ' bad' : '');
  $('statusText').textContent = text;
  $('openChat').hidden = kind !== 'bad';
  $('loginHint').hidden = kind === 'ok';
}

async function refreshStatus() {
  if (state.running) return;
  state.chatTab = await findChatTab();
  if (!state.chatTab) { state.ready = false; showStatus('bad', t('statusNoTab')); }
  else {
    const r = await runSteam('status');
    state.ready = r.ready === true;
    showStatus(state.ready ? 'ok' : 'wait', state.ready ? t('statusReady') : t('statusWaiting'));
  }
  updateButtons();
}

$('openChat').addEventListener('click', async () => {
  await chrome.tabs.create({ url: CHAT_URL, active: false });
  showStatus('wait', t('statusWaiting'));
});
setInterval(() => { if (!state.ready) refreshStatus(); }, 3000);
refreshStatus();

// ---------- choosing files ----------
const naturalOrder = (a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' });

async function addFiles(fileList) {
  for (const file of fileList) {
    if (state.items.some(item => item.file.name === file.name && item.file.size === file.size)) continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniffType(bytes);
    const item = { file, bytes, type, width: 0, height: 0, preview: '', title: '', titleEdited: false, state: 'waiting', id: '', message: '' };
    if (!type) { item.state = 'skipped'; item.message = t('errNotImage'); }
    else if (bytes.length > MAX_FILE) { item.state = 'skipped'; item.message = t('errTooBig', { mb: (bytes.length / 1048576).toFixed(1) }); }
    else {
      item.preview = URL.createObjectURL(new Blob([bytes], { type: 'image/' + (type === 'jpg' ? 'jpeg' : type) }));
      try { const bmp = await createImageBitmap(new Blob([bytes])); item.width = bmp.width; item.height = bmp.height; bmp.close(); } catch { /* size unknown */ }
    }
    state.items.push(item);
  }
  state.items.sort(naturalOrder);
  applyTemplate();
  render();
}

$('files').addEventListener('change', event => { addFiles([...event.target.files]); event.target.value = ''; });
const drop = $('drop');
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('over'); addFiles(event.dataTransfer.files); });
$('clear').addEventListener('click', () => {
  if (state.running) return;
  for (const item of state.items) if (item.preview) URL.revokeObjectURL(item.preview);
  state.items = [];
  render();
});

// ---------- titles ----------
const baseName = name => name.replace(/\.[^.]+$/, '');
function applyTemplate() {
  const template = $('template').value || '{name}';
  state.items.forEach((item, index) => {
    if (!item.titleEdited) item.title = template.replaceAll('{name}', baseName(item.file.name)).replaceAll('{n}', String(index + 1)).slice(0, 128);
  });
}
$('template').addEventListener('input', () => { applyTemplate(); render(); });

// ---------- table ----------
function render() {
  const rows = $('rows');
  rows.replaceChildren();
  $('table').hidden = state.items.length === 0;
  state.items.forEach((item, index) => {
    const tr = document.createElement('tr');
    const cell = (content, className) => { const td = document.createElement('td'); if (className) td.className = className; if (content instanceof Node) td.append(content); else td.textContent = content ?? ''; tr.append(td); return td; };
    cell(String(index + 1));
    if (item.preview) { const img = document.createElement('img'); img.src = item.preview; img.alt = ''; cell(img); } else cell('');
    cell(item.file.name);
    const size = cell(item.width ? item.width + '×' + item.height : '');
    if (item.width && (item.width < 110 || item.width > 140)) { const w = document.createElement('div'); w.className = 'warn'; w.textContent = t('warnWidth', { w: item.width }); size.append(w); }
    const bytesCell = cell((item.bytes.length / 1024 / 1024).toFixed(2) + ' MB');
    if (item.state !== 'skipped' && item.bytes.length > BIG_FILE) { const w = document.createElement('div'); w.className = 'warn'; w.textContent = t('warnBig', { mb: (item.bytes.length / 1048576).toFixed(1) }); bytesCell.append(w); }
    const input = document.createElement('input');
    input.value = item.title;
    input.maxLength = 128;
    input.disabled = state.running || item.state === 'done' || item.state === 'skipped';
    input.addEventListener('input', () => { item.title = input.value; item.titleEdited = true; });
    cell(input);
    const status = cell('', 'state-' + item.state);
    if (item.state === 'done' && item.id) {
      const a = document.createElement('a');
      a.href = 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + item.id;
      a.target = '_blank'; a.rel = 'noopener';
      a.textContent = t('done') + ' · ' + item.id;
      status.append(a);
    } else {
      status.textContent = t(item.state) + (item.message ? ' · ' + item.message : '');
    }
    rows.append(tr);
  });
  const ids = state.items.filter(item => item.state === 'done').map(item => item.id);
  $('results').hidden = ids.length === 0;
  $('ids').value = ids.join('\n');
  updateButtons();
}

function updateButtons() {
  const pending = state.items.some(item => item.state === 'waiting' || item.state === 'failed');
  $('start').disabled = state.running || !state.ready || !$('rights').checked || !pending;
  $('start').hidden = state.running;
  $('stop').hidden = !state.running;
  $('clear').disabled = state.running;
  $('template').disabled = state.running;
  $('fix').disabled = state.running;
  $('visibility').disabled = state.running;
}
$('rights').addEventListener('change', updateButtons);

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('ids').value);
  $('copy').textContent = t('copied');
  setTimeout(() => { $('copy').textContent = t('copyIds'); }, 1500);
});

// ---------- uploading ----------
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const failMessage = r => (r.error === 'not_ready' ? t('errNotReady') : r.error === 'timeout' ? t('errTimeout') : t('errEresult', { code: r.eresult ?? r.error ?? '?' }));

async function uploadOne(item, options) {
  const { bytes } = options.fix ? preventResize(item.bytes, item.type) : { bytes: item.bytes };
  const sha = await sha1Hex(bytes);
  const name = uploadName(item.type);

  const begin = await runSteam('begin', { size: bytes.length, sha, name });
  if (begin.error || begin.eresult !== 1) throw new Error(failMessage(begin));

  let request;
  try { request = buildUpload(begin); } catch {
    await runSteam('commit', { sha, name, ok: false });
    throw new Error(t('errStorage'));
  }

  let stored = false, code = 0;
  try {
    const response = await fetch(request.url, { method: 'PUT', headers: request.headers, body: new Blob([bytes]), credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
    code = response.status;
    stored = response.ok;
  } catch { stored = false; }

  const commit = await runSteam('commit', { sha, name, ok: stored });
  if (!stored) throw new Error(t('errPut', { code: code || '—' }));
  if (commit.error || !commit.committed) throw new Error(failMessage(commit));

  const title = (item.title || baseName(item.file.name)).trim().slice(0, 128) || baseName(item.file.name);
  const publish = await runSteam('publish', { name, title, visibility: options.visibility });
  if (publish.needsAgreement) { $('agreement').hidden = false; const e = new Error(t('errAgreement')); e.stopAll = true; throw e; }
  if (publish.error || publish.eresult !== 1 || !publish.id) throw new Error(failMessage(publish));
  return publish.id;
}

$('start').addEventListener('click', async () => {
  if (state.running) return;
  await refreshStatus();
  if (!state.ready) return;
  state.running = true;
  state.stopRequested = false;
  const options = { fix: $('fix').checked, visibility: Number($('visibility').value) };
  render();
  for (const item of state.items) {
    if (state.stopRequested) break;
    if (item.state !== 'waiting' && item.state !== 'failed') continue;
    item.state = 'working'; item.message = ''; render();
    try {
      item.id = await uploadOne(item, options);
      item.state = 'done';
    } catch (e) {
      item.state = 'failed';
      item.message = e.message;
      if (e.stopAll) state.stopRequested = true;
    }
    render();
    if (!state.stopRequested) await sleep(PAUSE_BETWEEN_FILES_MS);
  }
  state.running = false;
  render();
});
$('stop').addEventListener('click', () => { state.stopRequested = true; });
