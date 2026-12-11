const API_URL = 'https://api.alfa-tennis.ru';

const TOKEN_KEY = 'alfa_token';
// Вход в панель — тот же сайт, свой ключ (js/admin.js).
const ADMIN_TOKEN_KEY = 'alfa_admin_token';
// Обращение к localStorage может выбросить исключение — приватный режим,
// отключённое хранилище. Без обёртки это уронило бы всю страницу, хотя
// сетка никакого хранилища не требует.
const store = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* переживём */ } },
};

// blank — лист для ручки: те же группы, но без счёта, очков и мест.
const state = { id: null, t: null, blank: false };

function el(tag, cls) { const d = document.createElement(tag); if (cls) d.className = cls; return d; }
function txt(tag, cls, text) { const d = el(tag, cls); d.textContent = text; return d; }
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  return Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1];
}

function datesText(t) {
  return t.dateFrom === t.dateTo ? longDate(t.dateFrom) : longDate(t.dateFrom) + ' — ' + longDate(t.dateTo);
}

const STATUS = {
  signup: ['wait', 'идёт запись'],
  groups: ['ok', 'групповой этап'],
  playoff: ['ok', 'плей-офф'],
  finished: ['grey', 'завершён'],
};

const SCORING = { set1: 'один сет', set2: 'два сета', proset8: 'про-сет до 8' };

async function api(action, payload) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ action }, payload)),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || 'request-failed');
    err.code = body.error || 'request-failed';
    throw err;
  }
  return body;
}

// ---------- Отрисовка ----------

// В сетке и на листе — «Фамилия И.»: так пишут турнирные протоколы, и
// по фамилии человека ищут в таблице. Имя в данных — «Имя Фамилия».
// Прохожему сервер отдаёт уже сокращённое «Андрей Л.» — фамилию ему не
// показываем намеренно, такое имя не переворачиваем.
function surnameFirst(name) {
  // Пара — «Имя Фамилия / Имя Фамилия»: каждого по отдельности.
  if (String(name || '').indexOf(' / ') >= 0) return String(name).split(' / ').map(surnameFirst).join(' / ');
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2 || /^[^.]\.$/.test(parts[parts.length - 1])) return parts.join(' ');
  return parts.slice(1).join(' ') + ' ' + parts[0].charAt(0).toUpperCase() + '.';
}

// Один раз после загрузки: все места, где страница берёт имя, читают
// его из этих полей.
function shortenNames(t) {
  (t.participants || []).concat(t.waitlist || []).forEach(p => { p.name = surnameFirst(p.name); });
  (t.groups || []).forEach(g => g.table.forEach(row => { row.name = surnameFirst(row.name); }));
  (t.firstMatches || []).forEach(m => { m.aName = surnameFirst(m.aName); m.bName = surnameFirst(m.bName); });
  (t.podium || []).forEach(row => { row.name = surnameFirst(row.name); });
  return t;
}

// Имя в составе, где не сдавший взнос — красным. `unpaid` идёт по
// игрокам в порядке имён через « / »; не сошлось число — красным всё.
function unpaidName(p) {
  const owed = p.unpaid;
  if (!owed) return escapeHtml(p.name);
  const parts = String(p.name).split(' / ');
  const each = parts.length === owed.length ? parts : [p.name];
  return each.map((n, i) => (each.length === 1 || owed[i]
    ? '<span class="t-unpaid">' + escapeHtml(n) + '</span>' : escapeHtml(n))).join(' / ');
}

function participant(t, id) {
  return (t.participants || []).find(p => p.id === id) || null;
}
function nameOf(t, id) {
  const p = participant(t, id);
  return p ? p.name : '—';
}

function render() {
  const view = document.getElementById('view');
  view.innerHTML = '';
  const t = state.t;

  document.getElementById('heroTitle').textContent = t.title;
  document.title = t.title + ' — теннисный центр «Альфа»';
  // Пока плей-офф нет, на листе одни группы — книжным листом и крупно,
  // по группе в ряд. С сетками плей-офф лист альбомный, по две в ряд.
  document.body.classList.toggle('tall', !t.main && !t.consolation);
  document.body.classList.toggle('blank', state.blank);
  // Крупным шрифтом на книжный лист влезают четыре группы по три, а шесть
  // уже уезжали на второй лист (04.11.2026). Тогда — шапка в одну строку
  // и строки плотнее: лист на стенд должен быть один. Счёт в строках:
  // игроки плюс заголовок, шапка таблицы и отступ у каждой группы.
  const lines = (t.groups || []).reduce((n, g) => n + (g.table || []).length + 3, 0);
  document.body.classList.toggle('dense', lines > 26);

  const head = el('div', 'card');
  const st = STATUS[t.status] || ['grey', t.status];
  head.innerHTML = '<h2>' + escapeHtml(t.title)
    + ' <span class="pill ' + st[0] + '">' + escapeHtml(st[1]) + '</span></h2>'
    + '<div class="meta">' + escapeHtml(datesText(t))
    + ' · ' + escapeHtml(t.level)
    + ' · матч: ' + escapeHtml(SCORING[t.scoring.mode] || '')
    + (t.fee ? ' · взнос ' + t.fee + ' ₽' : '')
    + (t.kind === 'doubles' ? ' · пар: ' : ' · участников: ') + t.taken + '</div>'
    // Подробности — объявление целиком, до трёх тысяч знаков. Над сеткой
    // оно заслоняло бы саму сетку, а на печатный лист не нужно вовсе:
    // свёрнуто и в печать не идёт.
    + (t.note ? '<details class="t-note noprint"><summary>Условия турнира</summary>'
      + '<div class="meta">' + escapeHtml(t.note) + '</div></details>' : '')
    + '<div class="print-head">Теннисный центр «Альфа», Краснодар</div>';

  const acts = el('div', 'acts noprint');
  // Сетку открывают отдельной вкладкой и из панели, и с сайта, поэтому
  // возврат нужен явный: «назад» в истории тут может вести в пустоту.
  acts.appendChild(button('← Назад', 'btn sec', () => {
    if (history.length > 1) { history.back(); return; }
    // Открыта новой вкладкой — из панели так всегда, — и «назад» — это
    // та вкладка, что осталась позади: эту просто закрываем. Раньше здесь
    // открывалась главная сайта, и владелец из турнира попадал в сетку дня.
    window.close();
    // Не дал браузер — туда, откуда сетку открывают, и сразу на этот
    // турнир: вошедшему в панель — в панель, остальным — на сайт.
    setTimeout(() => {
      location.href = (store.get(ADMIN_TOKEN_KEY) ? 'admin.html' : 'index.html')
        + '?tournament=' + encodeURIComponent(t.id);
    }, 300);
  }));
  // Разложенное руками по итогам жеребьёвки в клубе церемонией не
  // показываем: мячи изображали бы жребий сервера, которого не было.
  if (t.drawnAt && !t.drawManual) {
    acts.appendChild(button('Показать жеребьёвку', 'btn sec', () => playCeremony(false)));
  }
  // Печать — дело клуба: лист вешают на стенд. Игроку кнопки ни к чему
  // (решение 08.10.2026), поэтому они видны только тому, кто вошёл в
  // панель в этом браузере — сетку оттуда и открывают. Это не защита:
  // Ctrl+P печатает страницу у любого, и прятать там нечего.
  if (store.get(ADMIN_TOKEN_KEY)) {
    acts.appendChild(button('На печать', 'btn sec', () => window.print()));
    // Пустой лист вешают на стенд и вписывают счёт ручкой. До плей-офф
    // это группы; когда он пошёл, группы уже сыграны и пустыми только
    // врали бы — тогда пустой лист у сеток (просьба организатора
    // 08.11.2026).
    const knockout = !!(t.main || t.consolation);
    if (t.drawnAt && t.status !== 'finished' && (knockout || (t.groups || []).length)) {
      acts.appendChild(button('Пустой лист на печать', 'btn sec', printBlank));
    }
  }
  head.appendChild(acts);
  if (t.drawnAt && t.drawManual) {
    head.appendChild(txt('div', 'meta', 'Группы составлены жеребьёвкой в клубе.'));
  }
  view.appendChild(head);

  // Итоги турнира — первым делом после шапки: за ними и приходят, когда
  // всё сыграно.
  if (t.podium && t.podium.length) {
    const board = el('div', 'card');
    board.innerHTML = '<h2>Итоги</h2>';
    const medals = ['🥇', '🥈', '🥉'];
    t.podium.forEach(row => {
      const line = el('div', 'match');
      line.innerHTML = '<div class="who"><span class="medal">' + medals[row.place - 1] + '</span> '
        + '<b>' + escapeHtml(row.name || nameOf(t, row.participantId)) + '</b></div>'
        + '<div class="score">' + row.place + ' место</div>';
      board.appendChild(line);
    });
    view.appendChild(board);
  }

  if (!t.drawnAt) {
    const wait = el('div', 'card');
    wait.innerHTML = '<h2>Состав <span class="tag">' + (t.kind === 'doubles' ? 'пар ' : '') + t.taken + ' из ' + t.maxParticipants + '</span></h2>';
    if (!t.participants.length) {
      wait.appendChild(txt('div', 'empty', 'Пока никто не записан.'));
    }
    t.participants.forEach(p => {
      const row = el('div', 'match');
      row.innerHTML = '<div class="who"><b>' + p.number + '.</b> ' + unpaidName(p)
        + (p.seeded ? ' <span class="pill ok">сеяный</span>' : '')
        + (p.mine ? ' <span class="pill me">это вы</span>' : '') + '</div>';
      wait.appendChild(row);
    });
    if (t.participants.some(p => p.unpaid)) {
      wait.appendChild(txt('div', 'empty','Красным — взнос ещё не оплачен.'));
    }
    wait.appendChild(txt('div', 'empty',
      'Жеребьёвки ещё не было — группы появятся здесь сразу после неё. '
      + 'Номер слева — ваш номер на мяче: по нему и следите за жеребьёвкой.'));
    view.appendChild(wait);
    return;
  }

  renderFirstMatches(view, t);
  // Пустой лист при идущем плей-офф — одни сетки: группы сыграны, и
  // пустыми они бы врали.
  const blankKnockout = state.blank && !!(t.main || t.consolation);
  // Обёртки ради печати: на листе группы встают по две в ряд. На экране
  // они ничего не меняют.
  const groups = el('div', 'sheet-groups');
  if (!blankKnockout) (t.groups || []).forEach(g => renderGroup(groups, t, g));
  view.appendChild(groups);
  if (!state.blank) renderEarly(view, t);
  // «АЛЬФА» и «БЕТА» — те же названия, что в объявлениях турнира: люди
  // ищут на странице именно их, а не «плей-офф с утешительной».
  // Каждая сетка — своим листом (просьба организатора 08.11.2026): вдвоём
  // на альбомном они выходили мелкими. Стыки — на листе АЛЬФА: из них в
  // неё и приходят.
  const sheets = [];
  const alpha = el('div', 'sheet-playoff');
  // На пустом листе сыгранные стыки ни к чему: их победители уже сидят в
  // АЛЬФА, а место на листе они отнимают.
  const playinOpen = t.playin && t.playin.rounds[0].matches.some(m => !m.winner);
  if (t.playin && (!state.blank || playinOpen)) {
    const pair = el('div', 'sheet-pair playin');
    const numbered = Object.assign({}, t.playin, { rounds: t.playin.rounds.map(r => Object.assign({}, r, {
      label: 'второе место против третьего из другой группы',
    })) });
    renderBracket(pair, t, numbered, 'СТЫКИ', false);
    pair.querySelectorAll('.slot').forEach((s, i) => s.setAttribute('data-n', String(i + 1)));
    alpha.appendChild(pair);
  }
  [[t.main, 'АЛЬФА', t.third, alpha], [t.consolation, 'БЕТА', t.consThird, null]].forEach(([b, title, third, box]) => {
    if (!b && !third) return;
    const sheet = box || el('div', 'sheet-playoff');
    const pair = el('div', 'sheet-pair');
    renderBracket(pair, t, b, title, true, !!third);
    renderThird(pair, t, third, 'Матч за третье место ' + title);
    sheet.appendChild(pair);
    sheet.setAttribute('data-title', title);
    if (sheets.indexOf(sheet) < 0) sheets.push(sheet);
  });
  if (!sheets.length && alpha.children.length) sheets.push(alpha);
  sheets.forEach(s => view.appendChild(s));
  splitPrintPages(view, t, groups, sheets, blankKnockout);
}

// ---------- Печать на листы ----------
//
// Сыграны группы и пошёл плей-офф — группы на книжном листе, каждая
// сетка на своём альбомном (просьбы организатора 07 и 08.11.2026), и на
// каждом всё максимально крупно: у стенда читают издалека.
//
// Листы — обёртки .print-page вокруг уже нарисованного. На экране они
// ничего не меняют. Масштаб подбирает fitPrint перед самой печатью.
function splitPrintPages(view, t, groups, sheets, blankKnockout) {
  const hasGroups = groups.children.length > 0;
  const rest = Array.from(view.children).filter(c => sheets.indexOf(c) < 0);
  if (!sheets.length) {
    const only = el('div', 'print-page page-groups');
    rest.forEach(c => only.appendChild(c));
    view.appendChild(only);
    return;
  }
  if (hasGroups) {
    const first = el('div', 'print-page page-groups');
    rest.forEach(c => first.appendChild(c));
    view.insertBefore(first, sheets[0]);
  } else if (blankKnockout) {
    // Шапка с кнопками на пустой лист сеток не идёт: название есть в
    // строке над каждой сеткой.
    rest.forEach(c => c.classList.add('noprint'));
  } else {
    // Сразу навылет, без групп: шапка — на первом листе сеток.
    rest.reverse().forEach(c => sheets[0].insertBefore(c, sheets[0].firstChild));
  }
  sheets.forEach((sheet, i) => {
    // У листа сеток своя строка с названием: без неё его не отличить от
    // сетки другого турнира, если листы разойдутся по стенду.
    if (hasGroups || blankKnockout || i > 0) {
      const tail = sheets.length > 1 ? sheet.getAttribute('data-title') : 'плей-офф';
      sheet.insertBefore(txt('div', 'print-title', t.title + ' · ' + tail), sheet.firstChild);
    }
    sheet.classList.add('print-page', 'page-playoff');
  });
}

// Печатная область A4 за вычетом полей из @page в css/tournament.css.
const PRINT_AREA_MM = { groups: [190, 277], playoff: [281, 194] };
const PX_PER_MM = 96 / 25.4;
// Запас на колонтитулы браузера и округления: лучше чуть меньше, чем
// хвост сетки на втором листе.
const PRINT_SAFETY = 0.96;

// Правило @media print из нашего листа стилей. На время печати его
// условие меняется на «всегда»: замерить, сколько займёт лист, можно только
// с печатными стилями, а до самой печати браузер их не применяет.
// Это правка через CSSOM — строгий CSP её не запрещает.
function printRule() {
  for (const sheet of Array.from(document.styleSheets)) {
    if (!sheet.href || sheet.href.indexOf('tournament.css') < 0) continue;
    let rules;
    try { rules = sheet.cssRules; } catch (e) { return null; }
    for (const r of Array.from(rules)) {
      if (r.media && /print/.test(r.media.mediaText)) return r;
    }
  }
  return null;
}

// Лист шириной W/z, увеличенный в z раз, занимает ровно ширину бумаги.
// Ищем наибольший z, при котором и высота влезает. Каждая раскладка
// (группы в один или два столбца, сетки рядом или друг под другом) —
// свой поиск, берём ту, что дала крупнее.
function fitPage(page, kind) {
  const [wMm, hMm] = PRINT_AREA_MM[kind];
  const W = wMm * PX_PER_MM * PRINT_SAFETY;
  const H = hMm * PX_PER_MM * PRINT_SAFETY;
  const layouts = kind === 'playoff' ? ['cols', 'stack'] : ['two', 'one'];
  const fits = (z) => {
    page.style.width = (W / z) + 'px';
    const box = page.getBoundingClientRect();
    return box.height * z <= H && page.scrollWidth <= W / z + 1;
  };
  let best = null;
  layouts.forEach((layout) => {
    page.setAttribute('data-layout', layout);
    page.style.zoom = '1';
    let lo = 0.3;
    let hi = 4;
    if (!fits(lo)) return;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid; else hi = mid;
    }
    if (!best || lo > best.z) best = { layout, z: lo };
  });
  if (!best) best = { layout: layouts[0], z: 0.3 };
  page.setAttribute('data-layout', best.layout);
  page.style.width = (W / best.z) + 'px';
  page.style.zoom = String(best.z);
}

// Само правило запоминаем: пока оно «всегда», по слову print его уже не
// найти, и страница осталась бы в печатном виде.
let printing = null;

function fitPrint() {
  const rule = printing || printRule();
  if (!rule) return;
  printing = rule;
  rule.media.mediaText = 'all';
  document.querySelectorAll('.print-page').forEach((page) => {
    fitPage(page, page.classList.contains('page-playoff') ? 'playoff' : 'groups');
  });
}

function unfitPrint() {
  if (printing) printing.media.mediaText = 'print';
  printing = null;
  document.querySelectorAll('.print-page').forEach((page) => {
    page.style.width = '';
    page.style.zoom = '';
    page.removeAttribute('data-layout');
  });
}

// И кнопка «На печать», и Ctrl+P проходят через beforeprint.
window.addEventListener('beforeprint', fitPrint);
window.addEventListener('afterprint', unfitPrint);

// Пустой лист рисуется заново и только на время печати: после диалога
// страница возвращается к счёту. Ctrl+P без кнопки печатает заполненный.
function printBlank() {
  state.blank = true;
  render();
  window.print();
}
window.addEventListener('afterprint', () => {
  if (!state.blank) return;
  state.blank = false;
  render();
});

function button(label, cls, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = cls; b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

// Группа — крестовина: строки и столбцы это одни и те же игроки, в
// клетке счёт их встречи. Так таблицу групп рисуют везде, к ней все
// привыкли, и она заметно компактнее списка пар: у кругового на
// шестнадцать человек список — это сто двадцать строк, а крестовина
// помещается на один экран.

// Первые матчи со временем — то, к чему люди и приезжают. Время есть
// только у них: дальше играют те, кто на месте и готов. Приходит сюда
// после рассылки владельца, до неё список пуст. На печатный лист не
// идёт: на стенде нужны сами сетки, и всё должно уместиться на один лист.
function renderFirstMatches(view, t) {
  const list = t.firstMatches || [];
  if (!list.some(m => m.time) || t.status === 'finished') return;
  const me = (t.participants || []).find(p => p.mine);
  const card = el('div', 'card noprint');
  card.innerHTML = '<h2>Первые матчи</h2>';
  const keys = [];
  list.forEach(m => { const k = m.group || ''; if (keys.indexOf(k) === -1) keys.push(k); });
  keys.forEach(k => {
    if (k) card.appendChild(txt('div', 'meta', 'Группа ' + k));
    list.filter(m => (m.group || '') === k).forEach(m => {
      const mine = me && (m.a === me.id || m.b === me.id);
      const row = el('div', 'match');
      row.innerHTML = '<div class="who">' + escapeHtml(m.aName || nameOf(t, m.a))
        + ' — ' + escapeHtml(m.bName || nameOf(t, m.b))
        + (mine ? ' <span class="pill me">это вы</span>' : '') + '</div>'
        + '<div class="score">' + escapeHtml(m.time || '—') + '</div>';
      card.appendChild(row);
    });
  });
  if (t.scheduleNote) card.appendChild(txt('div', 'empty', t.scheduleNote));
  view.appendChild(card);
}

function renderGroup(view, t, g) {
  const card = el('div', 'card');
  const left = g.matches.filter(m => !m.winner).length;
  // Пустой лист: имена и номера те же, а счёт, очки и места — пустые
  // клетки под ручку. Столбец «Место» на нём есть всегда: его тоже
  // вписывают руками.
  const blank = state.blank;
  card.innerHTML = '<h2>Группа ' + escapeHtml(g.key)
    + (blank ? '' : ' <span class="tag">' + (left ? 'не сыграно ' + left + ' из ' + g.matches.length
      : 'все матчи сыграны') + '</span>') + '</h2>';

  // Места — только когда группа доиграна: до того «место» по двум
  // сыгранным матчам из шести читалось как итог.
  const done = !left && !blank;
  // Строки стоят по месту в группе после жеребьёвки, а не по таблице:
  // номер строки и есть номер столбца, 1–4 по обеим осям, и он не
  // прыгает от матча к матчу. Номера записи (те, что на мячах) тут
  // путали — 3, 12, 15, 8 поперёк таблицы ничего не говорят.
  const rows = g.table.slice().sort((x, y) => slotOf(t, x) - slotOf(t, y));
  const members = rows.map(row => participant(t, row.participantId)).filter(Boolean);
  const annulled = new Set(g.table.filter(r => r.annulled).map(r => r.participantId));

  const scroll = el('div', 'scroll');
  const table = document.createElement('table');
  table.className = 'cross' + (t.kind === 'doubles' ? ' pairs' : '');

  let head = '<thead><tr><th class="n"></th><th class="who">Игрок</th>';
  members.forEach((p, i) => { head += '<th class="sc">' + (i + 1) + '</th>'; });
  head += '<th class="agg">Очки</th><th class="agg">Сеты</th><th class="agg">Геймы</th>'
    + (done || blank ? '<th class="pl">Место</th>' : '') + '</tr></thead>';
  table.innerHTML = head;

  const tbody = document.createElement('tbody');
  rows.forEach((row, i) => {
    const p = participant(t, row.participantId);
    const tr = document.createElement('tr');
    const cls = [];
    if (row.status === 'withdrawn') cls.push('off');
    // Куда ушёл из группы, решает сервер (exitMarks): до плей-офф — одни
    // первые места, после — по сетке, стыки отдельным цветом.
    else if (!blank && row.exit === 'alpha') cls.push('up');
    else if (!blank && row.exit === 'playin') cls.push('pi');
    if (p && p.mine) cls.push('mine');
    tr.className = cls.join(' ');

    let html = '<td class="n">' + (i + 1) + '</td>'
      + '<td class="who">' + escapeHtml(row.name)
      // Очки сезона сеяного — в скобках, как пишут в сетках: видно, за
      // что он сеяный.
      + (p && p.seedPoints ? ' <span class="seedpts">(' + p.seedPoints + ')</span>' : '')
      + (row.annulled ? ' <span class="sub">результаты аннулированы</span>' : '') + '</td>';
    members.forEach(op => {
      if (!p || op.id === p.id) { html += '<td class="sc self"></td>'; return; }
      // Матчи аннулированного в таблицу не идут — и в клетке их нет: рядом
      // с теми, что считаются, счёт читался бы как ещё один результат.
      const off = annulled.has(p.id) || annulled.has(op.id);
      if (blank) { html += '<td class="sc"></td>'; return; }
      html += '<td class="sc">' + (off ? '<span class="pend">—</span>' : crossCell(t, g, p.id, op.id)) + '</td>';
    });
    html += blank
      ? '<td class="pts"></td><td class="agg"></td><td class="agg"></td><td class="pl"></td>'
      : '<td class="pts"><b>' + row.points + '</b></td>'
        + '<td class="agg">' + row.setsWon + ':' + row.setsLost + ' ' + diffTag(row.setDiff) + '</td>'
        + '<td class="agg">' + row.gamesWon + ':' + row.gamesLost + ' ' + diffTag(row.gameDiff) + '</td>'
        + (done ? '<td class="pl">' + (row.place || '—') + '</td>' : '');
    tr.innerHTML = html;
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  scroll.appendChild(table);
  card.appendChild(scroll);

  const notes = [];
  const advance = t.format.groupCount > 0 ? t.format.advance : 0;
  const scheme = t.format.scheme || 'fill';
  if (advance && scheme === 'playin') {
    notes.push('Первое место — сразу в плей-офф, второе и третье играют стыки с другими группами.');
  } else if (advance) {
    notes.push((advance === 1 ? 'В плей-офф выходит победитель группы.'
      : 'В плей-офф выходят первые ' + advance + '.')
      + (scheme === 'byes' ? ' Лучшие из вышедших проходят первый круг без игры.' : ''));
  }
  notes.push('Места при равенстве очков: разница сетов, потом геймы, потом личная встреча.');
  // Иначе пустые клетки у половины группы выглядят как несыгранные матчи.
  if (annulled.size) {
    notes.push('Снявшийся не доиграл группу, и его матчи в таблицу не идут — '
      + 'иначе результат от него достался бы только части соперников.');
  }
  // Пояснения на стенде не нужны: лист должен уместить все сетки.
  card.appendChild(txt('div', 'empty noprint', notes.join(' ')));

  view.appendChild(card);
}

// Место в группе по жеребьёвке. Без него (не должно случаться) — в
// конец, в порядке таблицы: сортировка устойчивая.
function slotOf(t, row) {
  const p = participant(t, row.participantId);
  return p && Number.isInteger(p.slot) ? p.slot : 99;
}

// Разница со знаком: именно по ней решается место при равных очках,
// поэтому она подписана отдельно и цветом — плюс зелёный, минус красный.
function diffTag(d) {
  const v = Number(d) || 0;
  if (!v) return '<span class="diff zero">0</span>';
  return '<span class="diff ' + (v > 0 ? 'plus' : 'minus') + '">'
    + (v > 0 ? '+' : '−') + Math.abs(v) + '</span>';
}

// Клетка крестовины: счёт глазами того, чья это строка.
function crossCell(t, g, meId, rivalId) {
  const m = g.matches.find(x => (x.a === meId && x.b === rivalId) || (x.a === rivalId && x.b === meId));
  if (!m || !m.winner) return '<span class="pend">—</span>';
  const iAmA = m.a === meId;
  const won = (m.winner === 'a') === iAmA;
  if (m.walkover) return '<span class="' + (won ? 'w' : 'l') + '">' + (won ? '+' : '−') + '</span>';
  const sets = (m.sets || []).map(s => (iAmA ? s[0] + ':' + s[1] : s[1] + ':' + s[0])).join(' ');
  return '<span class="' + (won ? 'w' : 'l') + '">' + escapeHtml(sets) + '</span>';
}

// Матчи стыков и плей-офф, начатые до конца групп: сетки ещё нет, а пара
// уже известна наверняка. Когда группы доиграют, они встанут в сетку, и
// этот список исчезнет.
function renderEarly(view, t) {
  const list = t.early || [];
  if (!list.length) return;
  // На лист групп не идёт: масштаб листа подобран под таблицы, а через
  // несколько минут эти пары и так встанут в сетку.
  const card = el('div', 'card noprint');
  card.innerHTML = '<h2>Досрочно</h2>';
  list.forEach(m => {
    const row = el('div', 'match');
    const a = escapeHtml(nameOf(t, m.a));
    const b = escapeHtml(nameOf(t, m.b));
    const score = !m.winner ? '' : m.walkover ? 'без игры'
      : (m.sets || []).map(s => s[0] + ':' + s[1]).join(' ');
    row.innerHTML = '<div class="who">' + escapeHtml(m.label) + ': '
      + (m.winner === 'a' ? '<b>' + a + '</b>' : a) + ' — '
      + (m.winner === 'b' ? '<b>' + b + '</b>' : b)
      + (score ? ' <span class="pill ok">' + escapeHtml(score) + '</span>' : '') + '</div>';
    card.appendChild(row);
  });
  card.appendChild(txt('div', 'empty', 'Эти пары известны наверняка ещё до конца групп. '
    + 'Сетка соберётся, когда будет сыгран последний матч групп.'));
  view.appendChild(card);
}

// Матч за третье место — отдельной карточкой: он никуда не ведёт и в
// колонки сетки не встраивается.
function renderThird(view, t, m, title) {
  if (!m) return;
  const card = el('div', 'card');
  card.innerHTML = '<h2>' + escapeHtml(title) + '</h2>';
  // Клеткой с самого начала, а не строкой «играют проигравшие»: на листе
  // со стенда в неё вписывают имена и счёт так же, как в сетку. Первый
  // полуфинал садит проигравшего на «a», второй — на «b».
  const slot = bracketSlot(t, m, side => 'проигравший ' + (side === 'a' ? '1' : '2') + '-го полуфинала',
    { winner: '🥉' }, { a: false, b: false });
  slot.classList.add('third');
  card.appendChild(slot);
  view.appendChild(card);
}

// medals — у АЛЬФА и БЕТА; у стыков круг один, и «последний» там не финал.
// hasThird — есть ли матч за третье место. Нет (в сетке трое или владелец
// его отключил) — бронза у проигравшего настоящий полуфинал, как и в
// зачёте очков: при двух таких — у обоих.
function renderBracket(view, t, bracket, title, medals, hasThird) {
  if (!bracket) return;
  const card = el('div', 'card');
  card.innerHTML = '<h2>' + escapeHtml(title) + '</h2>';

  const box = el('div', 'bracket');
  const last = bracket.rounds.length - 1;
  bracket.rounds.forEach((r, i) => {
    const col = el('div', 'col');
    col.innerHTML = '<h3>' + escapeHtml(r.label) + '</h3>';
    // Матчи — отдельным блоком под подписью круга (08.11.2026): пока
    // подпись стояла среди матчей, свободное место делилось и на неё,
    // подписи сползали вниз, а матч следующего круга вставал не посередине
    // между своей парой. Так у всех колонок общий верх и общая высота.
    const body = el('div', 'col-body');
    // Финал раздаёт золото и серебро, как в «Итогах» наверху.
    const prize = !medals ? null : i === last ? FINAL_MEDALS : (i === last - 1 && !hasThird ? SEMI_MEDALS : null);
    r.matches.forEach(m => body.appendChild(bracketSlot(t, m, null, prize, i > 0 ? knownSides(bracket.rounds[i - 1], m) : null)));
    col.appendChild(body);
    box.appendChild(col);
  });
  card.appendChild(box);
  view.appendChild(card);
}

// Призёры — медалью рядом со счётом (просьба 04.11.2026), и в АЛЬФА, и
// в БЕТА: на листе со стенда сразу видно, кто что взял. Только после
// сыгранного матча — до него медаль ничья.
const FINAL_MEDALS = { winner: '🥇', loser: '🥈' };
// Проход в полуфинале — не поражение: без соперника бронзы нет.
const SEMI_MEDALS = { loser: '🥉', played: true };

// Пустой лист: кто сидит в клетке не по чужому счёту. Первый круг — по
// посеву, дальше — только пришедшие свободным проходом: пришедших
// победой на пустом листе нет, как нет и самого счёта.
function knownSides(prev, m) {
  const from = slot => {
    const f = prev.matches.find(x => x.slot === slot);
    return !!(f && f.winner && f.walkover && !f[f.winner === 'a' ? 'b' : 'a']);
  };
  return { a: from(m.slot * 2), b: from(m.slot * 2 + 1) };
}

// known — на пустом листе: какие стороны показывать (null — обе).
function bracketSlot(t, m, emptyLabel, medals, known) {
  const blank = state.blank;
  if (blank) {
    // Без счёта, победителей и медалей; имена — только известные заранее,
    // остальные клетки пустые — под ручку.
    const keep = known || { a: true, b: true };
    const bye = m.winner && m.walkover && (!m.a || !m.b);
    m = { slot: m.slot, a: keep.a ? m.a : null, b: keep.b ? m.b : null, bye: bye && (known == null) };
    emptyLabel = () => '';
    medals = null;
  }
  const slot = el('div', 'slot');
  [['a', m.a], ['b', m.b]].forEach(([side, id]) => {
    if (blank) {
      const line = el('div', 'side' + (id ? '' : ' empty'));
      const label = el('span');
      label.textContent = id ? (participant(t, id) || {}).name || '' : (m.bye ? '—' : '');
      line.appendChild(label);
      line.appendChild(el('span', 'score'));
      slot.appendChild(line);
      return;
    }
    const line = el('div', 'side' + (m.winner === side ? ' win' : '') + (id ? '' : ' empty'));
    const p = id ? participant(t, id) : null;
    const label = el('span');
    // Место под победителя стыка — без номера стыка (07.11.2026): после
    // последнего стыка победители пересаживаются ради разводки
    // одногруппников, и «победитель стыка 3» в этой клетке могло оказаться
    // неправдой — на распечатанном листе в том числе.
    const waits = !id && m[side === 'a' ? 'waitA' : 'waitB'] && t.playin
      ? t.playin.rounds[0].matches.find(x => x.feeds && x.feeds.slot === m.slot && x.feeds.side === side) : null;
    // Свободный проход: соперника не будет, «ждём» тут неправда.
    label.textContent = p ? p.name : (waits ? 'победитель стыка'
      : (m.winner && m.walkover ? '—' : (emptyLabel ? emptyLabel(side) : 'ждём соперника')));
    // Узкая колонка обрезает имя многоточием — целиком оно в подсказке.
    label.title = label.textContent;
    line.appendChild(label);
    const medal = m.winner && medals && id && !(medals.played && m.walkover)
      ? medals[m.winner === side ? 'winner' : 'loser'] : null;
    if (medal) line.appendChild(txt('span', 'prize', medal));
    // Свободный проход помечен классом: на телефоне вместо слова «проход»
    // встаёт галочка — слово съедало половину узкой колонки.
    const sc = el('span', 'score' + (m.winner && m.walkover && m.winner === side ? ' pass' : ''));
    if (m.winner) {
      sc.textContent = m.walkover
        ? (m.winner === side ? 'проход' : '')
        : (m.sets || []).map(s => s[side === 'a' ? 0 : 1]).join(' ');
    }
    line.appendChild(sc);
    slot.appendChild(line);
  });
  return slot;
}

// ============================================================
// Церемония жеребьёвки
// ============================================================
//
// Случайность здесь не рождается — она уже произошла на сервере и
// сохранена вместе с зерном. Страница только проигрывает готовый
// порядок: иначе «показать заново» выдавало бы каждый раз новую
// раскладку, и вся затея потеряла бы смысл.
//
// Синхронного показа у всех сразу нет: у функции один запрос на
// экземпляр и нет ни вебсокетов, ни опроса по таймеру. Поэтому
// церемония играет сама один раз у того, кто ещё не видел эту
// жеребьёвку, а остальным остаётся кнопка «Показать жеребьёвку» —
// её и нажимают на клубном экране.

const SEEN_PREFIX = 'alfa_draw_seen_';
const SOUND_KEY = 'alfa_draw_sound';

let ceremony = { running: false, skip: false };

function seenKey(t) { return SEEN_PREFIX + t.id + '_' + t.drawSeed; }

function soundOn() { return store.get(SOUND_KEY) === '1'; }

// Щелчок мяча синтезом, без звукового файла: ничего не догружается к
// началу церемонии, а короткий удар звучит одинаково у всех.
let audio = null;
function knock() {
  if (!soundOn()) return;
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    const now = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.09);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain); gain.connect(audio.destination);
    osc.start(now); osc.stop(now + 0.13);
  } catch (e) { /* звук — украшение, без него всё работает */ }
}

function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function reducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Куда какие ячейки: в турнире с группами — по группам, в сетке
// навылет — по местам в первом круге.
function ceremonyPots(t) {
  if (t.format.groupCount > 0) {
    const keys = [];
    (t.drawOrder || []).forEach(o => { if (keys.indexOf(o.group) < 0) keys.push(o.group); });
    keys.sort();
    return keys.map(key => ({
      key,
      title: 'Группа ' + key,
      slots: (t.drawOrder || []).filter(o => o.group === key).length,
    }));
  }
  return [{ key: null, title: 'Сетка', slots: (t.drawOrder || []).length }];
}

function buildStage(t) {
  document.getElementById('stageTitle').textContent = 'Жеребьёвка';
  document.getElementById('stageSub').textContent = t.title + ' · ' + datesText(t);
  document.getElementById('seedLine').textContent = 'зерно жеребьёвки: ' + (t.drawSeed || '');

  const pots = document.getElementById('pots');
  pots.innerHTML = '';
  const cells = new Map();
  ceremonyPots(t).forEach(pot => {
    const box = el('div', 'pot');
    box.innerHTML = '<h3>' + escapeHtml(pot.title) + '</h3>';
    for (let i = 0; i < pot.slots; i++) {
      const cell = el('div', 'cell');
      cell.appendChild(el('div', 'ball'));
      cell.appendChild(txt('span', '', '…'));
      box.appendChild(cell);
      cells.set((pot.key || '') + ':' + i, cell);
    }
    pots.appendChild(box);
  });

  // В барабан кладём всех записавшихся по номерам — это список
  // участников, а не очередь на вытягивание. Порядок, в котором их
  // разыграли, здесь не читается вовсе.
  //
  // Номер на мяче остаётся видным и после того, как имена погаснут:
  // следить за своим номером проще, чем выхватывать фамилию из
  // мелькающих, а кто под номером — на экране уже не написано.
  const drum = document.getElementById('drum');
  drum.classList.remove('blind');
  drum.innerHTML = '';
  const balls = new Map();
  (t.participants || [])
    .slice()
    .sort((a, b) => a.number - b.number)
    .forEach(p => {
      const chip = el('div', 'chip');
      const ball = el('div', 'ball');
      ball.appendChild(txt('span', 'num', String(p.number)));
      chip.appendChild(ball);
      chip.appendChild(txt('span', 'nm', p.name));
      drum.appendChild(chip);
      balls.set(p.id, chip);
    });

  return { cells, balls, drum };
}

function stageButtons(t, phase) {
  const acts = document.getElementById('stageActs');
  acts.innerHTML = '';
  if (phase === 'running') {
    acts.appendChild(button('Пропустить', 'btn sec', () => { ceremony.skip = true; }));
  } else {
    acts.appendChild(button('Показать заново', 'btn sec', () => playCeremony(false)));
    acts.appendChild(button('К сетке', 'btn', closeStage));
  }
  acts.appendChild(button(soundOn() ? 'Звук: включён' : 'Звук: выключен', 'btn sec', (e) => {
    store.set(SOUND_KEY, soundOn() ? '0' : '1');
    e.target.textContent = soundOn() ? 'Звук: включён' : 'Звук: выключен';
    if (soundOn()) knock();
  }));
}

function closeStage() {
  ceremony.skip = true;
  document.getElementById('stage').classList.remove('on');
  document.getElementById('stage').setAttribute('aria-hidden', 'true');
}

// Полёт мяча из барабана в ячейку. На мяче номер — по нему и следят за
// собой, — а имя появляется при посадке.
//
// Перебора имён в полёте нет намеренно: номер уже виден, то есть кого
// вытянули, известно с первой секунды. Мелькающие рядом с этим номером
// чужие фамилии — враньё, которое ничего не добавляет.
async function flyBall(t, from, to, finalName, number) {
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();

  const flier = el('div', 'flier');
  const ball = el('div', 'ball');
  // Номер виден с первой секунды, имя — нет. Свой номер каждый знает, и
  // вопрос «мой или не мой» решается раньше, чем проявится фамилия.
  if (number) ball.appendChild(txt('span', 'num', String(number)));
  flier.appendChild(ball);
  const label = txt('span', '', '');
  flier.appendChild(label);
  flier.style.left = a.left + 'px';
  flier.style.top = a.top + 'px';
  document.body.appendChild(flier);

  const dx = b.left - a.left + 6;
  const dy = b.top - a.top + 3;
  const fast = ceremony.skip || reducedMotion();
  const duration = fast ? 0 : 820;

  if (!fast) {
    flier.style.transition = 'transform ' + duration + 'ms cubic-bezier(.22,.7,.3,1)';
    // Кадр, чтобы браузер зафиксировал начальное положение до перехода.
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    flier.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
    await wait(duration - 140);
    label.textContent = finalName;
    await wait(140);
  }

  flier.remove();
}

async function playCeremony(auto) {
  const t = state.t;
  if (!t || !t.drawOrder || !t.drawOrder.length || ceremony.running) return;

  ceremony.running = true;
  ceremony.skip = false;
  const stage = document.getElementById('stage');
  stage.classList.add('on');
  stage.setAttribute('aria-hidden', 'false');
  stageButtons(t, 'running');

  const { cells, balls, drum } = buildStage(t);
  const slotIndex = new Map();
  const stageSub = document.getElementById('stageSub');
  const subText = stageSub.textContent;

  // Имена для перебора в полёте — только те, кого ещё не вытянули.

  // Сначала все записавшиеся видны списком, потом ссыпаются в барабан:
  // имена гаснут, остаются одинаковые мячи. Дальше по фамилиям в
  // барабане ничего не прочитать — этого и не хватало.
  if (!ceremony.skip) {
    stageSub.textContent = subText + ' · участников: ' + balls.size;
    await wait(reducedMotion() ? 700 : 1400);
    drum.classList.add('blind');
    if (!reducedMotion()) {
      drum.classList.add('rolling');
      await wait(900);
      drum.classList.remove('rolling');
    } else {
      await wait(400);
    }
    stageSub.textContent = subText;
  } else {
    drum.classList.add('blind');
  }

  try {
    for (const item of t.drawOrder) {
      const who = participant(t, item.participantId);
      const name = nameOf(t, item.participantId);
      const key = item.group || '';
      const idx = slotIndex.get(key) || 0;
      slotIndex.set(key, idx + 1);
      const cell = cells.get(key + ':' + idx);
      if (!cell) continue;

      // Улетает именно тот мяч, чей номер вытянули: в барабане они
      // стоят по номерам, а не по очереди розыгрыша, поэтому кто
      // следующий — по нему всё равно не угадать.
      const pick = balls.get(item.participantId) || null;

      if (!ceremony.skip && !reducedMotion()) {
        drum.classList.add('rolling');
        await wait(300);
        drum.classList.remove('rolling');
      } else if (!ceremony.skip) {
        // Барабан не трясём, но паузу перед выдачей оставляем: без неё
        // имена высыпаются подряд и читаются как список.
        await wait(180);
      }

      if (pick) pick.classList.add('gone');
      await flyBall(t, pick || drum, cell, name, who ? who.number : null);
      if (pick) pick.remove();

      cell.classList.add('filled', 'hit');
      if (who) cell.firstChild.appendChild(txt('span', 'num', String(who.number)));
      cell.lastChild.textContent = name;
      knock();
      // «Пропустить» — это мгновенно, и только оно. У того, кто просил
      // убрать движение, церемония остаётся церемонией: без полёта и
      // мельтешения имён, но имена появляются по одному, а не разом.
      // Иначе жеребьёвка для него превращается в готовую таблицу — то
      // есть ровно в то, от чего уходили.
      if (!ceremony.skip) await wait(reducedMotion() ? 520 : 260);
      cell.classList.remove('hit');
    }
  } finally {
    ceremony.running = false;
    stageButtons(t, 'done');
    store.set(seenKey(t), '1');
    void auto;
  }
}

// ---------- Запуск ----------

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeStage(); });

async function load() {
  const params = new URLSearchParams(location.search);
  state.id = params.get('t') || '';
  const view = document.getElementById('view');

  if (!state.id) {
    view.innerHTML = '<div class="card"><h2>Турнир не указан</h2>'
      + '<div class="empty">Ссылка на сетку выглядит так: tournament.html?t=…<br>'
      + 'Её выдаёт панель клуба и рассылает организатор.</div></div>';
    return;
  }

  try {
    // Токен необязателен: без него сетка видна всем, просто имена
    // сокращены до фамилии одной буквой, а свои строки не помечаются.
    // Вошедший только в панель — тоже свой: сетку открывают оттуда и с неё
    // печатают лист на стенд, и прятать там фамилии незачем (04.11.2026 —
    // у владельца без входа на сайт сетка выходила «Артём В.»). Вход на
    // сайт главнее: по нему помечаются свои строки.
    const token = store.get(TOKEN_KEY) || store.get(ADMIN_TOKEN_KEY) || undefined;
    const res = await api('tournamentCard', { id: state.id, token });
    state.t = shortenNames(res.tournament);
  } catch (e) {
    view.innerHTML = '<div class="card"><h2>'
      + (e.code === 'tournament-not-found' ? 'Такого турнира нет' : 'Не удалось загрузить')
      + '</h2><div class="empty">'
      + (e.code === 'tournament-not-found'
        ? 'Возможно, турнир удалили или ссылка устарела.'
        : 'Проверьте связь и обновите страницу.')
      + '</div></div>';
    return;
  }

  render();

  // Жеребьёвку показываем сама собой ровно один раз — тому, кто эту
  // раскладку ещё не видел. Дальше только по кнопке: повторный показ
  // при каждом заходе быстро превратился бы из праздника в помеху.
  if (state.t.drawnAt && !state.t.drawManual && !store.get(seenKey(state.t))) playCeremony(true);
}

load();
