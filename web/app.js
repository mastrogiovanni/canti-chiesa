// Canti in Chiesa — app di regia (PWA, nessuna dipendenza).

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $live = document.getElementById('live');

const TAG_COLORS = {
  adorazione: '#7a6a9c', agnello: '#b56d80', 'canto al vangelo': '#b4463c', gloria: '#c9862f',
  ingresso: '#3f6f94', natale: '#a13c3c', mariano: '#4f7fa8', finale: '#4c7256', offertorio: '#8a6a3f',
  inno: '#6a8f4c', vari: '#726c65', pace: '#4fa88f', santo: '#b3822e', comunione: '#c9a13a',
};
const FALLBACK = ['#7a6a9c', '#b56d80', '#b4463c', '#c9862f', '#3f6f94', '#4c7256', '#8a6a3f', '#6a8f4c', '#4fa88f'];
const tagColor = (t) => {
  if (TAG_COLORS[t]) return TAG_COLORS[t];
  let h = 0;
  for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK[h % FALLBACK.length];
};

const store = {
  songs: null,          // elenco sintetico
  songCache: new Map(), // id -> canto completo
  celebrations: null,
  state: null,          // stato del proiettore
  query: sessionStorage.getItem('q') || '',
  tag: sessionStorage.getItem('tag') || '',
};

// ----------------------------------------------------------------- utilità

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'html') el.innerHTML = v; // solo per icone SVG statiche
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICONS = {
  prev: '<path d="M15 18l-6-6 6-6"/>',
  next: '<path d="M9 18l6-6-6-6"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="M18 15l-6-6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  screen: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  skipNext: '<path d="M5 4l10 8-10 8zM19 5v14"/>',
  skipPrev: '<path d="M19 20L9 12l10-8zM5 19V5"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
};
const icon = (name, size = 20) => h('span', {
  style: 'display:inline-flex',
  html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`,
});

let toastTimer;
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

function mount(...children) {
  $app.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

const buzz = () => navigator.vibrate?.(8);
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const fmtDate = (d) => d ? new Date(d + 'T12:00').toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) : '';
const isRefrain = (label) => /^rit/i.test(label || '');

// ----------------------------------------------------------------- API

class AuthError extends Error {}

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (res.status === 401 && path !== '/api/login') throw new AuthError();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Errore ${res.status}`);
  return data;
}

async function control(body) {
  buzz();
  try {
    const s = await api('/api/control', { method: 'POST', body });
    applyState(s);
    return s;
  } catch (e) {
    handleError(e);
  }
}

function handleError(e) {
  if (e instanceof AuthError) return showLogin();
  toast(e.message || 'Errore di rete');
}

async function loadSongs(force = false) {
  if (!store.songs || force) store.songs = await api('/api/songs');
  return store.songs;
}
async function loadSong(id) {
  if (!store.songCache.has(id)) store.songCache.set(id, await api('/api/songs/' + encodeURIComponent(id)));
  return store.songCache.get(id);
}
async function loadCelebrations(force = false) {
  if (!store.celebrations || force) store.celebrations = await api('/api/celebrations');
  return store.celebrations;
}
const songTitle = (id) => store.songs?.find((s) => s.id === id)?.title || id;

// ----------------------------------------------------------------- stato live (long polling)

let polling = false;
async function pollState() {
  if (polling) return;
  polling = true;
  let since = 0;
  while (polling) {
    try {
      const s = await api('/api/state' + (since ? `?since=${since}` : ''));
      since = s.version;
      applyState(s);
      document.querySelector('.offline')?.remove();
    } catch (e) {
      if (e instanceof AuthError) { polling = false; return showLogin(); }
      if (!document.querySelector('.offline')) document.body.append(h('div', { class: 'offline' }, 'Proiettore non raggiungibile — riprovo…'));
      since = 0;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
document.addEventListener('visibilitychange', () => {
  // Al ritorno in primo piano il long-poll potrebbe essere stato sospeso: ripartire.
  if (document.visibilityState === 'visible' && store.state) {
    api('/api/state').then(applyState).catch(() => {});
  }
});

function applyState(s) {
  if (!s || (store.state && s.version < store.state.version)) return;
  store.state = s;
  renderLiveBar();
  const route = currentRoute();
  if (route.name === 'regia') renderRegia(true);
  if (route.name === 'canto') markLiveStanza();
  if (route.name === 'celebrazione') markLiveCelebration();
  $nav.querySelector('[data-tab="regia"]').classList.toggle('live', s.screen === 'lyrics');
}

// ----------------------------------------------------------------- accesso

function showLogin() {
  polling = false;
  $nav.hidden = true;
  $live.hidden = true;
  document.documentElement.style.setProperty('--live-h', '0px');
  const input = h('input', {
    class: 'field', type: 'password', inputmode: 'numeric', autocomplete: 'current-password',
    placeholder: '••••', 'aria-label': 'Codice di accesso', required: true,
  });
  const err = h('div', { class: 'error' });
  const btn = h('button', { class: 'btn gold big', type: 'submit' }, 'Entra');
  const form = h('form', {
    async onsubmit(ev) {
      ev.preventDefault();
      btn.disabled = true;
      err.textContent = '';
      try {
        await api('/api/login', { method: 'POST', body: { code: input.value } });
        start();
      } catch (e) {
        err.textContent = e.message;
        input.select();
      } finally { btn.disabled = false; }
    },
  },
    h('img', { class: 'glow', src: '/icons/icon-192.png', alt: '' }),
    h('div', { class: 'eyebrow' }, 'Canti in Chiesa'),
    h('h1', {}, 'Regia proiezione'),
    h('p', { class: 'muted' }, 'Inserisci il codice di accesso.'),
    input, err, btn,
  );
  mount(h('section', { class: 'login' }, form));
  input.focus();
}

// ----------------------------------------------------------------- router

function currentRoute() {
  const [name = 'canti', id] = location.hash.replace(/^#\/?/, '').split('/');
  return { name, id: id ? decodeURIComponent(id) : undefined };
}

async function route() {
  const r = currentRoute();
  const tab = { canto: 'canti', celebrazione: 'celebrazioni' }[r.name] || r.name;
  $nav.querySelectorAll('a').forEach((a) => a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  try {
    if (r.name === 'canto') await renderSong(r.id);
    else if (r.name === 'celebrazioni') await renderCelebrations();
    else if (r.name === 'celebrazione') await renderCelebration(r.id);
    else if (r.name === 'regia') await renderRegia();
    else await renderSongs();
  } catch (e) { handleError(e); }
  renderLiveBar();
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

// ----------------------------------------------------------------- vista: elenco canti

async function renderSongs() {
  const songs = await loadSongs();
  const tags = [...new Set(songs.flatMap((s) => s.tags))].sort((a, b) => a.localeCompare(b, 'it'));
  const list = h('ul', { class: 'list' });

  const draw = () => {
    const q = norm(store.query.trim());
    const words = q.split(/\s+/).filter(Boolean);
    const shown = songs.filter((s) => {
      if (store.tag && !s.tags.includes(store.tag)) return false;
      if (!words.length) return true;
      const hay = norm(`${s.title} ${s.author} ${s.text}`);
      return words.every((w) => hay.includes(w));
    });
    // Prima i canti il cui titolo corrisponde.
    if (q) shown.sort((a, b) => Number(!norm(a.title).includes(q)) - Number(!norm(b.title).includes(q)));
    list.replaceChildren(...shown.map(songItem));
    if (!shown.length) list.append(h('li', { class: 'empty' }, songs.length ? 'Nessun canto trovato.' : 'La cartella dei canti è vuota.'));
    count.textContent = `${shown.length} di ${songs.length} canti`;
  };

  const input = h('input', {
    class: 'field', type: 'search', placeholder: 'Cerca titolo o testo…', value: store.query, 'aria-label': 'Cerca',
    oninput(e) { store.query = e.target.value; sessionStorage.setItem('q', store.query); draw(); },
  });
  const chips = tags.length ? h('div', { class: 'chips' },
    ['', ...tags].map((t) => h('button', {
      class: 'chip', 'aria-pressed': String(store.tag === t),
      onclick(e) {
        store.tag = t; sessionStorage.setItem('tag', t);
        chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
        e.currentTarget.setAttribute('aria-pressed', 'true');
        draw();
      },
    }, t || 'Tutti'))) : null;
  const count = h('span', { class: 'muted small' });

  mount(
    h('div', { class: 'head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Canzoniere'), h('h1', {}, 'Canti'), count)),
    h('div', { class: 'search' }, icon('search'), input),
    chips, list,
  );
  draw();
}

function songItem(s) {
  return h('li', {}, h('a', { class: 'item', href: `#/canto/${encodeURIComponent(s.id)}` },
    h('div', { class: 'main' },
      h('div', { class: 'title' }, s.title),
      h('div', { class: 'sub' }, s.first),
    ),
    s.tags[0] ? h('span', { class: 'tag', style: `background:${tagColor(s.tags[0])}33;color:${tagColor(s.tags[0])}` }, s.tags[0]) : null,
  ));
}

// ----------------------------------------------------------------- vista: canto

function stanzaButton(st, i, onclick) {
  return h('button', { class: 'stanza' + (isRefrain(st.label) ? ' refrain' : ''), 'data-i': i, onclick },
    h('span', { class: 'n' }, isRefrain(st.label) ? 'R' : i + 1),
    st.label ? h('span', { class: 'label' }, st.label) : null,
    st.lines.map((l, j) => [j ? h('br') : null, l]),
  );
}

async function renderSong(id) {
  const [song] = await Promise.all([loadSong(id), loadSongs()]);
  const ctx = songContext(id);
  const project = (i) => control({ action: 'project', song: id, stanza: i, ...ctx });
  const isLive = () => store.state?.song?.id === id && store.state.screen === 'lyrics';

  mount(
    h('div', { class: 'head' },
      h('a', { class: 'btn icon', href: ctx.celebration ? `#/celebrazione/${ctx.celebration}` : '#/canti', 'aria-label': 'Indietro' }, icon('back')),
      h('div', {},
        h('h1', {}, song.title),
        h('div', { class: 'muted small' }, [song.author, `${song.stanzas.length} strofe`].filter(Boolean).join(' · ')),
      ),
      h('button', { class: 'btn icon soft', 'aria-label': 'Aggiungi a una celebrazione', title: 'Aggiungi a una celebrazione', onclick: () => addToCelebrationSheet(id) }, icon('plus')),
    ),
    h('p', { class: 'muted small' }, 'Tocca una strofa per proiettarla.'),
    h('div', { class: 'stanzas' }, song.stanzas.map((st, i) => stanzaButton(st, i, () => project(i)))),
    h('div', { class: 'dock glass' },
      h('button', { class: 'btn', 'aria-label': 'Strofa precedente', onclick: () => isLive() ? control({ action: 'prev' }) : project(0) }, icon('prev', 26)),
      h('button', { class: 'btn gold', id: 'dock-main', onclick: () => isLive() ? control({ action: 'screen', value: 'black' }) : project(store.state?.song?.id === id ? store.state.stanza : 0) }),
      h('button', { class: 'btn', 'aria-label': 'Strofa successiva', onclick: () => isLive() ? control({ action: 'next' }) : project(0) }, icon('next', 26)),
    ),
  );
  markLiveStanza();
}

// Se il canto è aperto da una celebrazione, il proiettore ricorda la posizione.
function songContext(id) {
  const from = sessionStorage.getItem('fromCelebration');
  const cel = store.celebrations?.find((c) => c.id === from);
  const pos = cel ? cel.songs.indexOf(id) : -1;
  return pos >= 0 ? { celebration: cel.id, position: pos } : {};
}

function markLiveStanza() {
  const s = store.state;
  const id = currentRoute().id;
  const live = s?.song?.id === id && s.screen === 'lyrics';
  document.querySelectorAll('.stanza').forEach((el) => {
    const on = live && Number(el.dataset.i) === s.stanza;
    if (on && !el.classList.contains('live')) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el.classList.toggle('live', on);
  });
  const main = document.getElementById('dock-main');
  if (main) {
    main.replaceChildren(live ? 'Nero' : h('span', { class: 'row' }, icon('play'), 'Proietta'));
    main.className = live ? 'btn' : 'btn gold';
  }
}

// ----------------------------------------------------------------- vista: celebrazioni

async function renderCelebrations() {
  const items = await loadCelebrations(true);
  const today = new Date().toISOString().slice(0, 10);
  const active = store.state?.celebration;
  mount(
    h('div', { class: 'head' },
      h('div', {}, h('div', { class: 'eyebrow' }, 'Scalette'), h('h1', {}, 'Celebrazioni')),
      h('button', { class: 'btn gold', onclick: () => celebrationSheet() }, icon('plus'), 'Nuova'),
    ),
    items.length ? h('ul', { class: 'list' }, items.map((c) => h('li', {}, h('a', {
      class: 'item' + (c.id === active ? ' active' : ''), href: `#/celebrazione/${c.id}`,
      style: c.date && c.date < today && c.id !== active ? 'opacity:.6' : '',
    },
      h('div', { class: 'main' },
        h('div', { class: 'title' }, c.name),
        h('div', { class: 'sub' }, [fmtDate(c.date), `${c.songs.length} canti`, c.id === active ? 'in corso' : ''].filter(Boolean).join(' · ')),
      ),
      icon('next'),
    )))) : h('div', { class: 'empty' }, 'Nessuna celebrazione. Creane una e aggiungi i canti nell’ordine in cui verranno cantati.'),
  );
}

function celebrationSheet(existing) {
  const name = h('input', { class: 'field', placeholder: 'Es. Messa domenica ore 11', value: existing?.name || '', required: true });
  const date = h('input', { class: 'field', type: 'date', value: existing?.date ?? new Date().toISOString().slice(0, 10) });
  const close = sheet(existing ? 'Modifica celebrazione' : 'Nuova celebrazione',
    h('form', {
      class: 'stanzas',
      async onsubmit(e) {
        e.preventDefault();
        try {
          const body = { name: name.value, date: date.value };
          const c = existing
            ? await api(`/api/celebrations/${existing.id}`, { method: 'PUT', body })
            : await api('/api/celebrations', { method: 'POST', body: { ...body, songs: [] } });
          close();
          store.celebrations = null;
          if (existing) route(); else location.hash = `#/celebrazione/${c.id}`;
        } catch (err) { handleError(err); }
      },
    },
      h('label', { class: 'small muted' }, 'Nome', name),
      h('label', { class: 'small muted' }, 'Data', date),
      h('button', { class: 'btn gold big', type: 'submit' }, existing ? 'Salva' : 'Crea'),
    ));
  name.focus();
}

async function saveCelebration(c, patch) {
  const updated = await api(`/api/celebrations/${c.id}`, { method: 'PUT', body: patch });
  Object.assign(c, updated);
  return c;
}

async function renderCelebration(id) {
  await loadSongs();
  const c = await api(`/api/celebrations/${id}`);
  const all = await loadCelebrations();
  const idx = all.findIndex((x) => x.id === id);
  if (idx >= 0) all[idx] = c; else all.push(c);
  sessionStorage.setItem('fromCelebration', id);

  const list = h('ul', { class: 'list', id: 'cel-list' });
  const move = async (i, d) => {
    const songs = [...c.songs];
    [songs[i], songs[i + d]] = [songs[i + d], songs[i]];
    await saveCelebration(c, { songs }).catch(handleError);
    draw();
  };
  const remove = async (i) => {
    const songs = c.songs.filter((_, j) => j !== i);
    await saveCelebration(c, { songs }).catch(handleError);
    draw();
  };
  const draw = () => {
    list.replaceChildren(...c.songs.map((sid, i) => h('li', { 'data-i': i }, h('div', { class: 'item' },
      h('span', { class: 'num' }, i + 1),
      h('a', { class: 'main', href: `#/canto/${encodeURIComponent(sid)}`, style: 'color:inherit;text-decoration:none' },
        h('div', { class: 'title' }, songTitle(sid)),
        h('div', { class: 'sub' }, store.songs.some((s) => s.id === sid) ? (store.songs.find((s) => s.id === sid).first) : 'File del canto non trovato'),
      ),
      h('button', { class: 'btn icon', 'aria-label': 'Sposta su', disabled: i === 0, onclick: () => move(i, -1) }, icon('up', 18)),
      h('button', { class: 'btn icon', 'aria-label': 'Sposta giù', disabled: i === c.songs.length - 1, onclick: () => move(i, 1) }, icon('down', 18)),
      h('button', { class: 'btn icon danger', 'aria-label': 'Rimuovi', onclick: () => remove(i) }, icon('x', 18)),
    ))));
    if (!c.songs.length) list.append(h('li', { class: 'empty' }, 'Ancora nessun canto. Aggiungili con il pulsante qui sotto.'));
    markLiveCelebration();
  };

  const startLive = async () => {
    if (!c.songs.length) return toast('Aggiungi almeno un canto');
    await control({ action: 'celebration', id: c.id });
    await control({ action: 'project', song: c.songs[0], stanza: 0, celebration: c.id, position: 0 });
    location.hash = '#/regia';
  };

  mount(
    h('div', { class: 'head' },
      h('a', { class: 'btn icon', href: '#/celebrazioni', 'aria-label': 'Indietro' }, icon('back')),
      h('div', {}, h('h1', {}, c.name), h('div', { class: 'muted small' }, fmtDate(c.date))),
      h('button', { class: 'btn icon', 'aria-label': 'Modifica', onclick: () => celebrationSheet(c) }, icon('edit')),
    ),
    h('div', { class: 'grid2', style: 'margin-bottom:16px' },
      h('button', { class: 'btn gold big', onclick: startLive }, icon('play'), 'Avvia'),
      h('button', { class: 'btn big', onclick: () => songPickerSheet(c, draw) }, icon('plus'), 'Aggiungi canti'),
    ),
    list,
    h('div', { class: 'row', style: 'margin-top:28px;justify-content:center' },
      h('button', {
        class: 'btn danger',
        async onclick() {
          if (!confirm(`Eliminare “${c.name}”?`)) return;
          await api(`/api/celebrations/${c.id}`, { method: 'DELETE' }).catch(handleError);
          store.celebrations = null;
          location.hash = '#/celebrazioni';
        },
      }, icon('trash', 18), 'Elimina celebrazione'),
    ),
  );
  draw();
}

function markLiveCelebration() {
  const s = store.state;
  const id = currentRoute().id;
  document.querySelectorAll('#cel-list > li').forEach((li) => {
    li.firstChild?.classList?.toggle('active', s?.celebration === id && Number(li.dataset.i) === s.position);
  });
}

function songPickerSheet(c, onChange) {
  let q = '';
  const list = h('ul', { class: 'list' });
  const draw = () => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    const shown = store.songs.filter((s) => words.every((w) => norm(`${s.title} ${s.text}`).includes(w))).slice(0, 80);
    list.replaceChildren(...shown.map((s) => {
      const n = c.songs.filter((x) => x === s.id).length;
      return h('li', {}, h('button', {
        class: 'item' + (n ? ' active' : ''),
        async onclick() {
          await saveCelebration(c, { songs: [...c.songs, s.id] }).catch(handleError);
          buzz();
          toast(`Aggiunto: ${s.title}`);
          draw(); onChange();
        },
      },
        h('div', { class: 'main' }, h('div', { class: 'title' }, s.title), h('div', { class: 'sub' }, s.first)),
        n ? h('span', { class: 'tag', style: 'background:var(--c-gold-soft);color:var(--c-gold)' }, `×${n}`) : icon('plus'),
      ));
    }));
  };
  const input = h('input', { class: 'field', type: 'search', placeholder: 'Cerca canto…', oninput: (e) => { q = e.target.value; draw(); } });
  sheet('Aggiungi canti', h('div', { style: 'margin-bottom:12px' }, input), h('div', { class: 'scroll' }, list));
  draw();
  input.focus();
}

async function addToCelebrationSheet(songId) {
  const items = await loadCelebrations(true);
  const song = store.songs.find((s) => s.id === songId);
  const close = sheet('Aggiungi a celebrazione', h('div', { class: 'scroll' }, h('ul', { class: 'list' },
    items.map((c) => h('li', {}, h('button', {
      class: 'item',
      async onclick() {
        await saveCelebration(c, { songs: [...c.songs, songId] }).catch(handleError);
        close();
        toast(`“${song?.title}” aggiunto a ${c.name}`);
      },
    }, h('div', { class: 'main' }, h('div', { class: 'title' }, c.name), h('div', { class: 'sub' }, `${fmtDate(c.date)} · ${c.songs.length} canti`)), icon('plus')))),
    h('li', {}, h('button', { class: 'item', onclick: () => { close(); celebrationSheet(); } },
      h('div', { class: 'main' }, h('div', { class: 'title', style: 'color:var(--c-gold)' }, '+ Nuova celebrazione')))),
  )));
}

function sheet(title, ...content) {
  const wrap = h('div', { class: 'sheet-wrap', onclick: (e) => e.target === wrap && close() });
  const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', esc);
  wrap.append(h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'head', style: 'align-items:center' },
      h('div', {}, h('h2', { style: 'margin:0' }, title)),
      h('button', { class: 'btn icon', 'aria-label': 'Chiudi', onclick: close }, icon('x')),
    ),
    ...content,
  ));
  document.body.append(wrap);
  return close;
}

// ----------------------------------------------------------------- vista: regia

let regiaCelebration = null;

async function renderRegia(fromState = false) {
  const s = store.state || await api('/api/state');
  if (!store.state) store.state = s;
  await loadSongs();
  if (s.celebration && regiaCelebration?.id !== s.celebration) {
    regiaCelebration = await api(`/api/celebrations/${s.celebration}`).catch(() => null);
  } else if (!s.celebration) regiaCelebration = null;
  if (fromState && currentRoute().name !== 'regia') return;

  const cel = regiaCelebration;
  const song = s.song;
  const st = s.current;
  const keepScroll = window.scrollY;

  const preview = h('div', { class: 'screen' + (s.screen !== 'lyrics' ? ' black' : '') },
    h('span', { class: 'badge' }, s.screen === 'lyrics' ? 'IN ONDA' : s.screen === 'black' ? 'NERO' : 'LOGO'),
    s.screen === 'lyrics' && st ? [
      s.settings.showTitle ? h('div', { class: 't' }, song.title) : null,
      h('div', { class: 'l', style: s.settings.uppercase ? 'text-transform:uppercase' : '' }, st.lines.map((l, j) => [j ? h('br') : null, l])),
      s.settings.showCounter ? h('div', { class: 'c' }, `${s.stanza + 1} / ${song.stanzas.length}`) : null,
    ] : s.screen === 'logo' ? h('div', { style: 'font-size:13px;letter-spacing:.2em;opacity:.8' }, `✦  ${s.parish.toUpperCase()}  ✦`) : null,
  );
  swipe(preview, () => control({ action: 'next' }), () => control({ action: 'prev' }));

  const screenSeg = h('div', { class: 'segment', role: 'group', 'aria-label': 'Schermo' },
    [['lyrics', 'Testo'], ['black', 'Nero'], ['logo', 'Logo']].map(([v, label]) => h('button', {
      'aria-pressed': String(s.screen === v), disabled: v === 'lyrics' && !song,
      onclick: () => control({ action: 'screen', value: v }),
    }, label)));

  const atStart = !song || s.stanza <= 0;
  const atEnd = !song || s.stanza >= song.stanzas.length - 1;
  const hasCel = cel && cel.songs.length;

  const nextSongTitle = hasCel && s.position < cel.songs.length - 1 ? songTitle(cel.songs[s.position + 1]) : '';

  const stanzaNav = h('div', { class: 'grid2' },
    h('button', { class: 'btn big', disabled: atStart, onclick: () => control({ action: 'prev' }) }, icon('prev', 26), 'Strofa'),
    atEnd && nextSongTitle
      ? h('button', { class: 'btn big gold', onclick: () => control({ action: 'nextSong' }).then(() => control({ action: 'stanza', index: 0 })) }, 'Canto succ.', icon('skipNext', 22))
      : h('button', { class: 'btn big gold', disabled: atEnd, onclick: () => control({ action: 'next' }) }, 'Strofa', icon('next', 26)),
  );

  const strip = hasCel ? h('div', { class: 'strip', id: 'strip' }, cel.songs.map((sid, i) => h('button', {
    class: i === s.position ? 'active' : '',
    onclick: () => control({ action: 'project', song: sid, stanza: 0, celebration: cel.id, position: i }),
  }, h('span', {}, `${i + 1}`), h('b', {}, songTitle(sid))))) : null;

  const settings = s.settings;
  const setting = (label, key) => h('div', { class: 'setting' }, h('span', {}, label),
    h('button', { class: 'btn' + (settings[key] ? ' on' : ''), 'aria-pressed': String(settings[key]), onclick: () => control({ action: 'settings', settings: { [key]: !settings[key] } }) }, settings[key] ? 'Sì' : 'No'));

  mount(
    h('div', { class: 'head' }, h('div', {},
      h('div', { class: 'eyebrow' }, cel ? cel.name : 'Proiettore'),
      h('h1', {}, song ? song.title : 'Nessun canto'),
      song ? h('div', { class: 'muted small' }, `Strofa ${s.stanza + 1} di ${song.stanzas.length}`, hasCel ? ` · canto ${s.position + 1} di ${cel.songs.length}` : '') : null,
    )),
    preview,
    h('div', { style: 'height:12px' }),
    screenSeg,
    h('div', { style: 'height:12px' }),
    song ? stanzaNav : h('a', { class: 'btn gold big', style: 'width:100%', href: '#/canti' }, 'Scegli un canto'),

    hasCel ? [
      h('h2', {}, 'Scaletta'),
      strip,
      h('div', { class: 'grid2', style: 'margin-top:6px' },
        h('button', { class: 'btn', disabled: s.position <= 0, onclick: () => control({ action: 'prevSong' }) }, icon('skipPrev', 18), 'Canto prec.'),
        h('button', { class: 'btn', disabled: s.position >= cel.songs.length - 1, onclick: () => control({ action: 'nextSong' }) }, 'Canto succ.', icon('skipNext', 18)),
      ),
      nextSongTitle ? h('p', { class: 'muted small' }, 'Dopo: ', h('b', {}, nextSongTitle)) : null,
    ] : null,

    song ? [
      h('h2', {}, 'Strofe'),
      h('div', { class: 'stanzas' }, song.stanzas.map((x, i) => {
        const b = stanzaButton(x, i, () => control({ action: 'stanza', index: i }));
        if (i === s.stanza && s.screen === 'lyrics') b.classList.add('live');
        return b;
      })),
    ] : null,

    h('h2', {}, 'Proiettore'),
    h('div', { class: 'panel' },
      h('div', { class: 'setting' }, h('span', {}, 'Dimensione testo'),
        h('div', { class: 'row' },
          h('button', { class: 'btn icon', 'aria-label': 'Riduci', onclick: () => control({ action: 'settings', settings: { scale: settings.scale - 0.1 } }) }, 'A−'),
          h('span', { style: 'min-width:3.2em;text-align:center' }, `${Math.round(settings.scale * 100)}%`),
          h('button', { class: 'btn icon', 'aria-label': 'Ingrandisci', onclick: () => control({ action: 'settings', settings: { scale: settings.scale + 0.1 } }) }, 'A+'),
        )),
      setting('Mostra titolo', 'showTitle'),
      setting('Numero strofa', 'showCounter'),
      setting('Tutto maiuscolo', 'uppercase'),
      s.hooks.display ? h('div', { class: 'setting' }, h('span', {}, 'Uscita video'),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: () => control({ action: 'display', on: true }).then(() => toast('Proiettore acceso')) }, 'Accendi'),
          h('button', { class: 'btn', onclick: () => control({ action: 'display', on: false }).then(() => toast('Proiettore spento')) }, 'Spegni'),
        )) : null,
      h('div', { class: 'setting' }, h('span', {}, 'Pagina di proiezione'),
        h('button', { class: 'btn', onclick: () => control({ action: 'reload' }).then(() => toast('Proiettore ricaricato')) }, 'Ricarica')),
      h('div', { class: 'setting' }, h('span', {}, 'Canti e app'),
        h('button', { class: 'btn', onclick: updateSheet }, 'Aggiornamenti')),
    ),
    h('div', { class: 'row', style: 'margin-top:16px' },
      song ? h('button', { class: 'btn', onclick: () => control({ action: 'stop' }) }, icon('stop', 18), 'Termina canto') : null,
      cel ? h('button', { class: 'btn', onclick: () => control({ action: 'celebration', id: null }) }, 'Chiudi scaletta') : null,
      h('button', { class: 'btn', onclick: logout }, 'Esci'),
    ),
    h('p', { class: 'muted small', style: 'margin-top:20px' }, 'Scorciatoie: ← → strofa · PagSu/PagGiù (telecomando) · N/P canto · B nero · L logo · T testo'),
  );

  if (fromState) window.scrollTo(0, keepScroll);
  document.querySelector('#strip .active')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

// ----------------------------------------------------------------- aggiornamenti (git pull sul Pi)

const commitLine = (c) => h('li', { class: 'item' }, h('div', { class: 'main' },
  h('div', { class: 'title' }, c.subject), h('div', { class: 'sub' }, `${fmtDate(c.date)} · ${c.commit}`)));

async function waitForServer() {
  // Il server si chiude e systemd lo riavvia: attendere che torni a rispondere.
  await new Promise((r) => setTimeout(r, 2500));
  for (let i = 0; i < 60; i++) {
    try {
      // URL sempre diverso: il service worker non può rispondere con una copia in cache.
      const res = await fetch(`/api/health?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) return true;
    } catch { /* non ancora pronto */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function updateSheet() {
  const body = h('div', { class: 'stanzas' });
  const status = (...msg) => body.replaceChildren(h('p', { class: 'muted' }, ...msg));
  sheet('Aggiornamenti', body);

  const install = async (pending) => {
    const msg = `Installare ${pending.length} aggiornament${pending.length === 1 ? 'o' : 'i'}?\n\n`
      + 'Se cambia il programma, il server si riavvia per qualche secondo e la proiezione torna al logo.';
    if (!confirm(msg)) return;
    status('Installazione in corso…');
    try {
      const r = await api('/api/update/apply', { method: 'POST' });
      if (!r.updated) return status('Nessun aggiornamento da installare.');
      if (r.deploy) toast('Cambiati anche i file di installazione: rieseguire deploy/install.sh sul Pi');
      if (r.restart) {
        status('Aggiornato. Riavvio del server…');
        if (!await waitForServer()) return status('Il server non risponde ancora: riprovare tra poco.');
      }
      // Svuota la cache del service worker, altrimenti la prima apertura mostra l'app vecchia.
      if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
      location.reload();
    } catch (e) {
      if (e instanceof AuthError) return handleError(e);
      status(e.message);
    }
  };

  status('Ricerca aggiornamenti…');
  try {
    const r = await api('/api/update/check', { method: 'POST' });
    const current = h('p', { class: 'muted small' }, `Versione installata: ${r.commit} del ${fmtDate(r.date)}`);
    if (!r.pending.length) return body.replaceChildren(h('p', {}, 'Tutto aggiornato.'), current);
    body.replaceChildren(
      h('p', {}, `${r.pending.length} aggiornament${r.pending.length === 1 ? 'o disponibile' : 'i disponibili'}:`),
      h('ul', { class: 'list scroll' }, r.pending.map(commitLine)),
      current,
      h('button', { class: 'btn gold big', onclick: () => install(r.pending) }, 'Installa'),
    );
  } catch (e) {
    if (e instanceof AuthError) return handleError(e);
    status(e.message);
  }
}

function swipe(el, onLeft, onRight) {
  let x0 = null, y0 = null;
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx < 0 ? onLeft : onRight)();
    x0 = null;
  });
  el.addEventListener('click', onLeft); // un tocco sull'anteprima = strofa successiva
}

async function logout() {
  if (!confirm('Uscire da questo dispositivo?')) return;
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  if ('caches' in window) (await caches.keys()).forEach((k) => caches.delete(k));
  location.reload();
}

// ----------------------------------------------------------------- barra "in onda"

function renderLiveBar() {
  const s = store.state;
  const show = s && s.song && currentRoute().name !== 'regia' && !$nav.hidden;
  $live.hidden = !show;
  document.documentElement.style.setProperty('--live-h', show ? '68px' : '0px');
  if (!show) return;
  const on = s.screen === 'lyrics';
  $live.replaceChildren(
    h('a', { class: 'info', href: '#/regia' },
      h('b', {}, (on ? '● ' : '') + s.song.title),
      h('span', {}, on ? `Strofa ${s.stanza + 1} di ${s.song.stanzas.length}` : s.screen === 'black' ? 'Schermo nero' : 'Logo'),
    ),
    h('button', { class: 'btn icon', 'aria-label': 'Strofa precedente', onclick: () => control({ action: 'prev' }) }, icon('prev')),
    h('button', { class: 'btn icon gold', 'aria-label': 'Strofa successiva', onclick: () => control({ action: 'next' }) }, icon('next')),
  );
  $live.querySelector('.info b').style.color = on ? 'var(--c-text)' : 'var(--c-text-dim)';
}

// ----------------------------------------------------------------- tastiera / telecomando

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea') || document.querySelector('.sheet-wrap') || $nav.hidden) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const map = {
    ArrowRight: { action: 'next' }, ArrowDown: { action: 'next' }, PageDown: { action: 'next' }, ' ': { action: 'next' },
    ArrowLeft: { action: 'prev' }, ArrowUp: { action: 'prev' }, PageUp: { action: 'prev' },
    n: { action: 'nextSong' }, p: { action: 'prevSong' },
    b: { action: 'screen', value: 'black' }, '.': { action: 'screen', value: 'black' },
    l: { action: 'screen', value: 'logo' }, t: { action: 'screen', value: 'lyrics' },
  };
  const cmd = map[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!cmd || !store.state?.song && !['screen'].includes(cmd.action)) return;
  // Le frecce su/giù scorrono la pagina tranne che in regia.
  if (['ArrowUp', 'ArrowDown', ' '].includes(e.key) && currentRoute().name !== 'regia') return;
  e.preventDefault();
  control(cmd);
});

// ----------------------------------------------------------------- avvio

async function start() {
  try {
    const me = await api('/api/me');
    document.getElementById('brand-name').textContent = me.parish;
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    // Offline: si prosegue con i dati in cache del service worker.
  }
  $nav.hidden = false;
  await route();
  pollState();
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Service worker non registrato', e));
}

start();
