// ============================================================
// Панель администратора.
//
// Данные приходят из Cloud Function. Права проверяет сервер по роли в
// карточке клиента — страница только прячет то, чего всё равно не
// разрешат: подделанный интерфейс ничего не даёт.
//
// db здесь — не база, а слепок того, что показано на экране. Каждое
// действие уходит на сервер, после чего слепок перечитывается: держать
// локальную копию в согласии с чужими изменениями дороже, чем перечитать
// день целиком.
// ============================================================

// Пустая строка — вызовы пойдут на тот же адрес, откуда открыта
// страница. Боевой адрес функции подставляется при развёртывании.
const API_URL = 'https://api.alfa-tennis.ru';

const TOKEN_KEY = 'alfa_admin_token';

let token = null;
try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { token = null; }

function setToken(value) {
  token = value;
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch (e) { /* приватный режим — переживём одну сессию */ }
}

// Действия, которые ничего не меняют. Их можно молча повторить, и только
// им можно ставить короткий срок ожидания: зависший запрос лучше бросить
// и переспросить, чем держать человека перед «Загружаем…».
//
// Списка «что менять нельзя» здесь нет намеренно: повторить запись —
// это вторая бронь на то же время, и такое должен решать человек.
const READ_ONLY = new Set([
  // `me` сюда забыли при прошлой правке, и он один во всей панели шёл
  // без повтора и с двадцатипятисекундным сроком — а стоит он первым,
  // до всего остального.
  'me',
  'adminBootstrap', 'adminDay', 'adminWeek', 'adminReview', 'adminStats',
  'adminSettings', 'adminLedger', 'adminOpenPlayWeek', 'listClients', 'adminCheckSchedule',
  'listStaff', 'listEvents', 'listCatalog', 'listRequests', 'listNews',
  'health', 'getConfig',
]);

// Сколько ждём ответа. Чтение — девять секунд: дольше этого висит только
// сломанное соединение с хранилищем, и переспросить дешевле, чем ждать.
// Запись ждём почти до конца серверного таймаута: там повтор опасен, и
// оборвать запрос, который вот-вот пройдёт, хуже, чем подождать.
// Первая попытка короткая: соединение до облака с части сетей просто не
// устанавливается — замер 01.09.2026 поймал такое примерно в каждом
// двадцатом случае, и операционная система молчит о нём двадцать одну
// секунду. Ждать их бессмысленно, зависшее соединение не оживает.
// Успешное чтение укладывается в секунду, так что пять — уже с запасом.
const READ_TIMEOUT_MS = 5000;
const READ_RETRY_TIMEOUT_MS = 9000;
const WRITE_TIMEOUT_MS = 25000;

async function fetchOnce(action, payload, ms) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try {
    return await fetch(API_URL || '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ action, token }, payload || {})),
      signal: ctrl ? ctrl.signal : undefined,
    });
  } finally { if (timer) clearTimeout(timer); }
}

// Ошибку сервера превращаем в исключение с кодом: вызывающий код решает,
// показать её человеку или обработать молча.
async function api(action, payload) {
  const readOnly = READ_ONLY.has(action);
  const attempts = readOnly ? 2 : 1;

  let res = null, lastError = null;
  for (let i = 0; i < attempts; i++) {
    if (i) await new Promise(r => setTimeout(r, 400));
    try {
      res = await fetchOnce(action, payload,
        readOnly ? (i ? READ_RETRY_TIMEOUT_MS : READ_TIMEOUT_MS) : WRITE_TIMEOUT_MS);
    } catch (e) {
      // Оборвали по времени или сеть не ответила вовсе.
      lastError = e; res = null; continue;
    }
    // 5xx — «сервер не смог», такое повторяют. 4xx повторять бессмысленно.
    if (res.status >= 500 && i + 1 < attempts) { lastError = new Error('server-' + res.status); res = null; continue; }
    break;
  }
  if (!res) {
    const err = new Error('server-unavailable');
    err.code = lastError && lastError.name === 'AbortError' ? 'timeout' : 'server-unavailable';
    throw err;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || 'request-failed');
    err.code = body.error || 'request-failed';
    err.data = body;
    throw err;
  }
  return body;
}

const ERRORS = {
  'invalid-schedule': 'Проверьте дни, интервалы и привязку к клиенту.',
  'schedule-stale': 'Расписание изменилось. Обновите список перед повторной правкой.',
  'schedule-order-stale': 'Список карточек уже изменился. Обновите вкладку и расставьте карточки заново.',
  'schedule-started': 'Сегодня это занятие уже началось. Выберите дату начала с завтрашнего дня.',
  'no-occurrence': 'В выбранном периоде нет такого дня недели. Измените даты.',
  'forbidden': 'Не хватает прав. Войдите под учётной записью администратора.',
  'unauthorized': 'Нужно войти заново.',
  'token-revoked': 'Нужно войти заново.',
  'bad-credentials': 'Неверный телефон или пароль.',
  'too-many-attempts': 'Слишком много попыток. Попробуйте через 15 минут.',
  'temp-password-expired': 'Временный пароль просрочен — попросите владельца сбросить его ещё раз.',
  'password-too-short': 'Пароль должен быть не короче 6 символов.',
  'password-too-long': 'Слишком длинный пароль.',
  'password-too-simple': 'Такой пароль подбирается сразу. Не подряд идущие символы и не одна буква.',
  'password-is-phone': 'Пароль не может быть номером телефона.',
  'slot-taken': 'Это время уже занято.',
  'leaves-gap': 'Останутся пустые полчаса — такое время записывается только отметкой «Исключение».',
  'night-closed': 'Запись на ночь уже закрыта, итог разослан — записать можно только отметкой «Сторож предупреждён».',
  'duration-too-long': 'Слишком долгая бронь — больше потолка в настройках. Запишите двумя бронями.',
  'repack-stale': 'Пока окно было открыто, расписание изменилось — перекладка больше не подходит. Откройте запись заново.',
  'invalid-repack': 'Перекладка не подходит к выбранному корту — откройте запись заново.',
  'not-pending': 'Заявка уже обработана.',
  'pending-expired': 'Заявка просрочена — корт вернулся в общий доступ.',
  'not-started': 'Игра ещё не началась — неявки пока нет.',
  'too-old': 'Слишком давно: отметить неявку уже нельзя.',
  'already-cancelled': 'Бронь уже отменена.',
  'paid-by-pass': 'Эта бронь закрыта абонементом — часы за неё уже списаны.',
  'already-paid': 'Бронь уже оплачена полностью — доплачивать нечего.',
  'split-over': 'Частей больше, чем осталось оплатить — возможно, часть уже отметили с другого устройства. Откройте заново.',
  'split-short': 'Частей меньше, чем осталось оплатить — допишите или нажмите «Записать частично».',
  'invalid-parts': 'Суммы — целыми рублями, без минусов.',
  'already-started': 'Игра уже началась — у неё можно поменять только окончание.',
  'resize-started-group': 'У начавшейся брони с переходом окончание двигается только внутри последнего отрезка.',
  'openplay-duration': 'У открытой тренировки длительность здесь не меняется.',
  'invalid-points': 'Очки — целое число от нуля.',
  'no-table': 'У турнира не выбраны пол или категория — зачёта у него нет.',
  'tournament-not-found': 'Турнир не найден — возможно, его только что удалили.',
  'booking-not-found': 'Бронь не найдена — возможно, её только что изменили.',
  'client-not-found': 'Клиент не найден.',
  'not-mergeable': 'В эту карточку уже входили (есть пароль или Telegram) — объединять и удалять можно только карточку «с улицы».',
  'same-client': 'Выберите другую карточку — это та же самая.',
  'merge-conflict': 'Оба записаны в одно и то же — сначала снимите одну из двух записей.',
  'unknown-reference': 'Карточка упоминается там, где перенос её не ждёт, — объединение остановлено, ничего не изменено. Напишите разработчику.',
  'client-has-traces': 'За карточкой есть брони, записи или абонемент — её не удалить. Объедините её с настоящей карточкой человека.',
  'outside-hours': 'Время выходит за часы работы центра.',
  'invalid-name': 'Укажите имя и фамилию.',
  'invalid-first-name': 'Проверьте имя: русскими буквами, от двух, без цифр и значков.',
  'invalid-last-name': 'Проверьте фамилию: русскими буквами, от двух, без цифр и значков — или оставьте пустой.',
  'staff-protected': 'Карточку сотрудника может менять только владелец.',
  'invalid-phone': 'Проверьте номер телефона.',
  'no-seats': 'Мест нет — сначала освободите место или добавьте его в «Изменить состав».',
  'not-single': 'Свести можно только двух одиночек — у кого-то из них уже есть пара.',
  'partner-already-in': 'Этот человек уже записан на тренировку — сам или в паре.',
  'singles-no-partner': 'Тренировка одиночная — парой не записать. Нужна пара — смените формат в «Изменить состав».',
  'has-results': 'У этих игроков уже внесён счёт — пару менять нельзя, таблица бы поехала.',
  'not-pair': 'Это не пара.',
  'same-signup': 'Выберите двух разных людей.',
  'not-signed': 'Этого человека в составе уже нет — обновите страницу.',
  'invalid-size': 'Размер состава вне пределов: от 4 до 24 участников (у пар — от 8 до 48 человек).',
  'too-many-groups': 'Групп больше, чем людей на них хватит, — уменьшите число групп.',
  'group-too-big': 'Группа выходит больше 16 — добавьте групп.',
  'advance-too-big': 'Из группы выходит столько же, сколько в ней играет, — уменьшите число групп или выходящих.',
  'scheme-unfit': 'Стыкам нужно хотя бы две группы и по трое в каждой — выберите другой выход.',
  'early-conflict': 'Это поменяет пару досрочного матча, у которого уже есть счёт. Сначала сотрите его счёт:',
  'early-locked': 'Досрочные матчи уже идут — схему выхода не поменять: пары считались под неё.',
  'early-unknown': 'Эта пара больше не известна наверняка — обновите страницу.',
  'early-exists': 'Этот матч уже начат досрочно.',
  'early-scored': 'У матча уже есть счёт — сначала сотрите его.',
  'too-early': 'Рано: в группах ещё много несыгранных матчей.',
  'groups-finished': 'Группы уже доиграны — запустите плей-офф.',
  'kind-locked':'Записавшиеся уже есть — одиночный турнир парным не сделать (и наоборот). Заведите новый.',
  'needs-partner': 'Он ищет пару — в состав встаёт только пара. Сведите его с кем-то кнопкой «Свести в пару».',
  'not-seeking': 'Сводить можно только двоих из «ищут пару».',
  'mixed-same-gender': 'В миксте пара — мужчина и женщина.',
  'invalid-gender': 'В миксте отметьте пол игрока.',
  'invalid-pair': 'В пару входят двое.',
  'same-player': 'Один и тот же человек дважды — выберите партнёра.',
  'already-signed': 'Этот человек уже записан на эту тренировку — в этот или во второй состав.',
  'client-blocked':'Клиент заблокирован — запись не прошла. Если его простили, сначала разблокируйте во вкладке «Клиенты».',
  'invalid-chat': 'Бот не состоит в этой группе — выберите чат из списка заново.',
  'no-telegram-target': 'Турнир не публикуется в Telegram — выберите группу в «Изменить».',
  'invalid-duration': 'Длительность не по шагу сетки.',
  'invalid-time': 'Время не по шагу сетки.',
  'invalid-pairs': 'В первом круге каждый может стоять только раз — проверьте пары.',
  'group-started': 'В группе уже есть счёт — пары первого круга не поменять. Обновите страницу.',
  'not-movable': 'Такую бронь перенести нельзя.',
  'staff-reset-owner-only': 'Пароль администратору или владельцу может сбросить только владелец.',
  'owner-only': 'Это может только владелец центра.',
  'reason-required': 'Напишите причину — она останется в карточке клиента.',
  'invalid-rating': 'Рейтинг — от 0 до 5 с шагом в половину балла.',
  'invalid-role': 'Такой роли нет.',
  'own-role': 'Снять роль с самого себя нельзя — центр останется без владельца.',
  'not-admin': 'Полные права даются только администратору.',
  'no-results': 'Публиковать нечего: счёт ещё не внесён.',
  'no-target': 'Не выбрана тема в группе: выберите её в «Изменить состав» и попробуйте снова.',
  'render': 'Картинка не нарисовалась — попробуйте ещё раз; если повторится, напишите разработчику.',
  'telegram-failed': 'Telegram не принял картинку.',
  'owner-role-immutable': 'Роль владельца через панель не меняется.',
  'client-not-verified': 'Сначала подтвердите клиента: администратором становится только проверенный.',
  'invalid-date': 'Проверьте дату.',
  'invalid-title': 'Укажите название — хотя бы две буквы.',
  // Настройки, закрытия кортов и постоянные брони
  'invalid-setting': 'Проверьте значение — оно вне допустимых пределов.',
  'invalid-patch': 'Настройки не сохранились. Обновите страницу и попробуйте ещё раз.',
  'hours-not-aligned': 'Длина рабочего дня должна делиться на шаг сетки — 30 минут.',
  'hours-too-short': 'Рабочий день короче минимальной брони.',
  'invalid-weekday': 'Выберите день недели.',
  'invalid-court': 'Выберите корт.',
  'invalid-reason': 'Напишите причину закрытия.',
  'courts-not-requested': 'У турнира не выбрано «занять корты» — поправьте карточку.',
  'invalid-time-range': 'Окончание игр должно быть позже начала.',
  'timeout': 'Сервер не ответил вовремя. Нажмите «Обновить» — обычно со второго раза проходит.',
  'server-unavailable': 'Сервер не отвечает. Проверьте интернет и нажмите «Обновить».',
  'date-in-past': 'Эта дата уже прошла.',
  'target-in-past': 'Переносить в прошедшее время нельзя.',
  'already-started': 'Эта бронь уже началась — переносить её поздно. Отметьте неявку или отмените.',
  'rivals-exist': 'На одном из окон висят два состава — сначала распустите лишний.',
  'roster-not-found': 'Этого состава больше нет — обновите страницу.',
  'already-decided': 'Состав уже определился — второй завести некуда.',
  'series-not-found': 'Постоянная бронь не найдена — возможно, её только что изменили.',
  'series-clash': 'В это время на корте уже стоит другая постоянная бронь.',
  'series-started': 'Эта бронь уже проводилась — её можно завершить, но не удалить.',
  'not-an-occurrence': 'В этот день занятия нет.',
  'occurrence-finished': 'Это занятие уже прошло — менять его поздно.',
  'invalid-coaching': 'Выберите вид тренировки из списка.',
  'not-coaching': 'Это не тренировка с тренером — вид у неё не поменять.',
  'bad-color': 'Такого цвета в палитре нет — выберите из списка.',
  'exception-not-found': 'Закрытие не найдено — возможно, его только что сняли.',
  'invalid-rule': 'Проверьте скидочное окно: часы и цену.',
  'rule-outside-hours': 'Окно выходит за часы работы центра.',
  'invalid-month': 'Этот месяц ещё не наступил.',
  'reminders-order': 'Второе напоминание должно приходить позже первого.',
  'court-not-found': 'Корт не найден — обновите страницу.',
  'invalid-hours': 'Часы — только получасами: 0,5, 1, 1,5 и так далее.',
  'pass-not-found': 'Абонемент не найден — возможно, его только что изменили.',
  'pass-empty': 'На этом абонементе уже ничего не осталось.',
  'invalid-category': 'Выберите категорию участников.',
  'event-not-found': 'Турнир не найден — возможно, его только что удалили.',
  'item-not-found': 'Позиция не найдена — возможно, её только что удалили.',
  'news-not-found': 'Новость не найдена — возможно, её только что удалили.',
  'invalid-price': 'Проверьте цену: целое число рублей или пусто.',
  'invalid-options': 'Проверьте варианты цены.',
  'invalid-question': 'В уточняющем вопросе не больше четырёх ответов.',
  'invalid-photo': 'Это не похоже на фотографию.',
  'unsupported-photo-type': 'Подойдёт JPEG, PNG или WebP.',
  'photo-too-large': 'Фотография слишком большая даже после сжатия.',
  'news-too-long': 'Слишком длинно — в новости до 1500 знаков.',
  'news-empty': 'Нужен текст или фотография.',
  'news-not-editable': 'Новость из группы правится в самом Telegram.',
  'reprice-stale': 'Пока список был открыт, цены поменялись. Нажмите «Пересчитать» заново — список обновится.',
  'already-drawn': 'Жеребьёвка уже проведена. Чтобы разложить заново, сначала сбросьте её.',
  'too-few': 'Для жеребьёвки нужно хотя бы четверо участников.',
  'no-groups': 'У этого турнира нет групп — раскладывать вручную некуда.',
  'manual-incomplete': 'Разложены не все участники — или состав только что изменился. Обновите страницу.',
  'manual-bad-group': 'Группы должны идти подряд с A, без пропусков.',
  'manual-small': 'В каждой группе должно быть хотя бы двое.',
  'not-finished': 'Турнир ещё не доигран.',
  'already-counted': 'Турнир уже завершён. Обновите карточку.',
  'finish-pending': 'Идёт запись итогов. Обновите карточку через минуту.',
  'confirm-levels': 'Обновите страницу и подтвердите игровые уровни при завершении.',
  'carry-closed': 'Перенос очков доступен только за 2026 год.',
  'already-applied': 'Уровни по этим итогам уже пересчитаны.',
  // Импорт «Корзин игроков». Чаще всего сюда приносят соседний файл
  // клуба — таблицу «Рейтинг 2026 …»: тоже .xlsx, но корзин в нём нет.
  'no-players': 'В файле не нашлось корзин. Нужен файл «Корзины игроков» — где колонки это уровни '
    + '(6,0 … 2,0), а под ними фамилии. Таблица «Рейтинг 2026 …» сюда не подходит.',
  'no-sheets': 'В файле нет ни одного листа с данными.',
  'invalid-file': 'Файл не прочитался. Попробуйте выбрать его ещё раз.',
  'file-too-big': 'Файл слишком большой для «Корзин игроков» — похоже, выбран не тот файл.',
  'not-singles': 'Пары и микст на игровой уровень не влияют.',
};

function errorText(code) {
  return ERRORS[code] || 'Что-то пошло не так. Попробуйте ещё раз.';
}

// Действие с обработкой ошибок и обновлением экрана — чтобы не повторять
// try/catch в каждой кнопке.
async function act(fn, okText) {
  try {
    const result = await fn();
    await reload();
    if (okText) toast(okText);
    return result;
  } catch (e) {
    if (e.code === 'unauthorized' || e.code === 'token-revoked') return logout();
    // detail — уточнение от сервера, например чья карточка нашлась по
    // номеру: вписанное в форму имя могло быть другим.
    const detail = e.data && e.data.detail ? ' ' + e.data.detail : '';
    toast(errorText(e.code) + detail, detail ? 7000 : 4000);
    return null;
  }
}

// ---------- Время ----------

const TZ = '+03:00';

function timeToMinutes(t) {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(String(t));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
function minutesToTime(m) {
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}
// Клубные сутки уходят за полночь: зимой корт работает до часу, и внутри
// такое время живёт как «24:30» — иначе «00:30» сортировалось бы в начало
// дня. Показываем настоящие часы, храним и сравниваем прежние.
function fmtTime(t) {
  const min = timeToMinutes(t);
  if (!Number.isFinite(min)) return String(t == null ? '' : t);
  return minutesToTime(min >= 1440 ? min - 1440 : min);
}
function fmtRange(from, to) { return fmtTime(from) + '–' + fmtTime(to); }
// День клуба, а не календаря. Если корт работает до часу ночи, то в
// полпервого администратор открывает панель, чтобы посмотреть на текущую
// игру, — и должен увидеть вчерашний день, в котором она и лежит, а не
// пустой новый.
function todayIso() {
  const local = new Date(Date.now() + 3 * 3600 * 1000);
  const calendar = local.toISOString().slice(0, 10);
  const close = db && db.config ? timeToMinutes(db.config.closeTime) : NaN;
  if (!Number.isFinite(close) || close <= 1440) return calendar;
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return minutes < close - 1440 ? addDays(calendar, -1) : calendar;
}
function addDays(dateIso, n) {
  const d = new Date(dateIso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(dateIso) { return new Date(dateIso + 'T00:00:00Z').getUTCDay(); }
// Ночное время внутри — «24:30», «25:00», и `new Date` такое не
// разбирает: выходил NaN, а NaN не меньше «сейчас». Ночные клетки
// прошедших дней оставались «будущими» — белыми и кликабельными.
function stamp(dateIso, time) {
  const min = timeToMinutes(time);
  if (min >= 1440) return new Date(addDays(dateIso, 1) + 'T' + minutesToTime(min - 1440) + ':00' + TZ).getTime();
  return new Date(dateIso + 'T' + time + ':00' + TZ).getTime();
}
function isPast(dateIso, time) { return stamp(dateIso, time) < Date.now(); }

const MONTHS = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
// Родительный падеж хорош внутри даты («3 сентября»), но заголовку и
// выбору месяца нужен именительный.
const MONTHS_NOM = ['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
function monthLabel(month) {
  const [y, m] = String(month).split('-').map(Number);
  return (MONTHS_NOM[m - 1] || month) + ' ' + y;
}
const MON_SHORT = ['янв','фев','мар','апр','мая','июн','июл','авг','сен','окт','ноя','дек'];
const WD_FULL = ['воскресенье','понедельник','вторник','среда','четверг','пятница','суббота'];
// «Каждый пятница» — так писать нельзя, а склеивать род на лету дороже,
// чем выписать семь строк один раз.
const WD_EVERY = ['каждое воскресенье','каждый понедельник','каждый вторник','каждую среду',
  'каждый четверг','каждую пятницу','каждую субботу'];
function everyWeekday(i, capital) {
  const s = WD_EVERY[i] || '';
  return capital ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
const WD_SHORT = ['вс','пн','вт','ср','чт','пт','сб'];
// Понедельник первым: так думает человек, а не Date.getUTCDay().
const WD_ORDER = [1, 2, 3, 4, 5, 6, 0];

// Дни недели серии. В файле лежит либо список, либо старый одиночный
// день — читаем и то и другое, чтобы серии, заведённые раньше, не
// требовали правки файла.
function seriesDays(s) {
  if (s && Array.isArray(s.weekdays) && s.weekdays.length) return s.weekdays;
  return s && s.weekday != null ? [s.weekday] : [];
}

// Подпись расписания серии. Один день — «каждый вторник», несколько —
// «по вторникам и четвергам»: писать «каждый вторник, каждый четверг»
// длинно, а список сокращений («вт, чт») у карточки читается хуже, чем
// фраза.
const WD_BY = ['воскресеньям','понедельникам','вторникам','средам','четвергам','пятницам','субботам'];
function seriesSchedule(s, capital) {
  const days = seriesDays(s).slice().sort((a, b) => WD_ORDER.indexOf(a) - WD_ORDER.indexOf(b));
  if (days.length === 1) return everyWeekday(days[0], capital);
  const names = days.map(d => WD_BY[d]);
  const last = names.pop();
  const text = 'по ' + (names.length ? names.join(', ') + ' и ' + last : last);
  return capital ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function longDate(dateIso) {
  const d = new Date(dateIso + 'T00:00:00Z');
  let s = d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ', ' + WD_FULL[d.getUTCDay()];
  if (dateIso === todayIso()) s += ' · сегодня';
  else if (dateIso === addDays(todayIso(), 1)) s += ' · завтра';
  return s;
}
function shortDate(dateIso) {
  const d = new Date(dateIso + 'T00:00:00Z');
  return d.getUTCDate() + ' ' + MON_SHORT[d.getUTCMonth()];
}
// Подпись колонки дня в ленте: «пн, 1 сен». Сегодня и завтра называем
// словами — в потоке из семи одинаковых колонок глаз ищет именно их.
function shortDayLabel(dateIso) {
  if (dateIso === todayIso()) return 'Сегодня';
  if (dateIso === addDays(todayIso(), 1)) return 'Завтра';
  const d = new Date(dateIso + 'T00:00:00Z');
  return WD_SHORT[d.getUTCDay()] + ', ' + shortDate(dateIso);
}
function money(v) { return Math.round(v).toLocaleString('ru-RU') + ' ₽'; }

// Способы оплаты на месте. Один список на обе кнопочные строки — в
// карточке брони и в «Не оплачено»: разойдись они, одна из них однажды
// потеряла бы новый способ. Терминал и QR — один способ: оба идут на
// расчётный счёт, и вечером сверяются одинаково.
const PAY_VIA = [
  ['cash', 'наличными'],
  ['transfer', 'переводом'],
  ['terminal', 'терминалом / QR'],
];
function payViaLabel(via) {
  const found = PAY_VIA.find(x => x[0] === via);
  return found ? found[1] : 'наличными';
}
// Что закроет абонемент и что всё-таки взять на месте. Одна строка на
// карточку брони и на «Не оплачено». Прокат — всегда деньгами:
// абонемент только про корт.
function passCoverText(cover) {
  const h = n => String(n).replace('.', ',') + ' ч';
  let s = 'Спишется с абонемента: ' + h(cover.hours) + ' (на абонементе ' + h(cover.left) + ').';
  if (cover.due > 0) {
    const why = [];
    if (cover.short > 0) why.push('не хватает ' + h(cover.short));
    if (cover.extras > 0) why.push('прокат');
    s += ' Взять на месте ' + money(cover.due) + (why.length ? ' — ' + why.join(' и ') : '') + '.';
  }
  return s;
}
function hoursText(min) { return (Math.round(min / 60 * 10) / 10).toString().replace('.', ',') + ' ч'; }
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtPhone(p) {
  const d = String(p).replace(/\D/g, '').slice(-10);
  return d.length === 10 ? '+7 ' + d.slice(0,3) + ' ' + d.slice(3,6) + '-' + d.slice(6,8) + '-' + d.slice(8) : p;
}

// Кнопка «Позвонить»: ссылка tel:, на телефоне она сразу открывает
// набор номера. Нужна там, где решение принимают после звонка, — новый
// клиент без Telegram и длинная бронь на подтверждение: переписывать
// номер с экрана руками на бегу — верный способ ошибиться цифрой.
// Номер в карточках хранится по-разному (10 цифр или с +7), поэтому
// берём последние десять.
function callButton(phone) {
  const d = String(phone || '').replace(/\D/g, '').slice(-10);
  if (d.length !== 10) return null;
  const a = document.createElement('a');
  a.className = 'btn sm sec';
  a.href = 'tel:+7' + d;
  a.textContent = 'Позвонить';
  return a;
}

// Маска ввода. Администратор записывает людей на бегу и с чужих слов —
// номер должен складываться сам, как бы его ни начали набирать.
function formatPhoneInput(raw) {
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return '';
  // Вставили полный номер за подставленное «+7 ». Цифр больше одиннадцати
  // набрать нельзя (maxLength), так что это только вставка. Без этого
  // «+77011234567» терял последнюю цифру и выглядел чужим номером 770…
  if (digits.length > 11 && /^7[78]/.test(digits)) digits = digits.slice(1);
  if (digits[0] === '8') digits = '7' + digits.slice(1);
  if (digits[0] !== '7') digits = '7' + digits;
  digits = digits.slice(0, 11);

  const rest = digits.slice(1);
  let out = '+7';
  if (rest.length) out += ' ' + rest.slice(0, 3);
  if (rest.length > 3) out += ' ' + rest.slice(3, 6);
  if (rest.length > 6) out += '-' + rest.slice(6, 8);
  if (rest.length > 8) out += '-' + rest.slice(8, 10);
  return out;
}

function attachPhoneMask(input) {
  input.type = 'tel';
  input.inputMode = 'tel';
  input.maxLength = 16;
  input.placeholder = '+7 918 000-00-00';
  input.addEventListener('focus', () => { if (!input.value) input.value = '+7 '; });
  input.addEventListener('input', () => { input.value = formatPhoneInput(input.value); });
  input.addEventListener('blur', () => { if (input.value === '+7' || input.value === '+7 ') input.value = ''; });
}

// ============================================================
// Данные с сервера
// ============================================================
//
// db — слепок того, что сейчас показано. Собирается из трёх запросов:
// день, клиенты и список ожидающих решения. Перечитывается целиком
// после любого действия: держать локальную копию в согласии с чужими
// правками дороже, чем сходить на сервер ещё раз.

let db = null;
let me = null;

// Права владельца в панели: сам владелец и администратор с полными
// правами. Экран сотрудников и их карточки — по-прежнему только по роли
// владельца (сервер проверяет то же самое, кнопки здесь — для вида).
function ownerRights() {
  return !!(me && (me.role === 'owner' || me.fullAccess === true));
}

function staffLabel(c) {
  if (!c) return '';
  if (c.role === 'owner') return 'владелец';
  return c.fullAccess ? 'администратор · полные права' : 'администратор';
}

// Форма клиента, к которой привыкли экраны панели. Сервер отдаёт больше:
// рейтинг, счётчики, признак предоплаты — их кладём рядом, ничего не теряя.
function mapClient(c) {
  return {
    id: c.id,
    name: c.name,
    firstName: c.firstName || '',
    lastName: c.lastName || '',
    phone: c.phone,
    // Дойдёт ли уведомление — любым мессенджером.
    tg: !!c.hasTelegram,
    // Привязки по отдельности: по ним владельцу предлагается выбор канала.
    hasTg: !!c.hasTg,
    hasMax: !!c.hasMax,
    notifyVia: c.notifyVia || '',
    awaitingGroup: !!c.awaitingGroup,
    createdByAdmin: !!c.createdByAdmin,
    mergeable: !!c.mergeable,
    twins: c.twins || [],
    mergedFrom: c.mergedFrom || [],
    status: c.status,
    role: c.role || 'client',
    rating: c.rating,
    noShowCount: c.noShowCount || 0,
    lateCancelCount: c.lateCancelCount || 0,
    completedCount: c.completedCount || 0,
    needsPrepay: !!c.needsPrepay,
    // Игровой уровень из «Корзин игроков». Это НЕ рейтинг: рейтинг у нас
    // про дисциплину, а NTRP — про то, с кем человеку интересно играть.
    ntrp: c.ntrp == null ? null : c.ntrp,
    ratingEdits: c.ratingEdits || [],
    nameEdits: c.nameEdits || [],
    notes: c.notes || '',
    createdAt: (c.createdAt || '').slice(0, 10),
    lastLoginAt: c.lastLoginAt || null,
    pass: c.pass || { hours: 0, passes: 0, expiresAt: null },
    passes: c.passes || [],
  };
}

// Настройки сервера под имена, которыми пользуются экраны. Перевод
// нужен ровно здесь: дальше по коду живёт одно название.
function mapConfig(booking) {
  return {
    openTime: booking.openTime,
    closeTime: booking.closeTime,
    slotStep: booking.slotStep,
    minBookingMinutes: booking.minBookingMinutes,
    // Старый сервер полей не присылает — тогда прежние 6 и 10 часов.
    maxBookingMinutes: booking.maxBookingMinutes || 360,
    adminMaxBookingMinutes: booking.adminMaxBookingMinutes || 600,
    approvalFromMinutes: booking.approvalFromMinutes,
    cancelDeadlineHours: booking.cancelDeadlineHours,
    cancelGraceMinutes: booking.cancelGraceMinutes,
    maxActiveBookingsPerClient: booking.maxActiveBookingsPerClient,
    allowCourtSwitch: booking.allowCourtSwitch,
    maxSwitches: booking.maxSwitches,
    packCourts: booking.packCourts,
    avoidGaps: booking.avoidGaps === true,
    gapOpenHours: booking.gapOpenHours == null ? 12 : booking.gapOpenHours,
    // Смена и срок записи на ночь. Старый сервер их не присылает — тогда
    // ночи нет, и панель о ней молчит.
    staffFrom: booking.staffFrom || null,
    staffTo: booking.staffTo || null,
    nightCutoff: booking.nightCutoff || null,
    horizonDays: booking.horizonDays,
    minLeadMinutes: booking.minLeadMinutes,
    pricePerHour: 0, // подставляется из getConfig ниже
  };
}

// Всё для текущей вкладки — одним запросом.
//
// Раньше здесь стоял Promise.all из четырнадцати вызовов, и это было
// прямой причиной того, что вкладка «Афиша и новости» открывалась по
// три-четыре секунды: у функции один запрос на экземпляр, прогрев
// держит тёплым один контейнер, а восемь параллельных запросов
// поднимают восемь. Что нужно этой вкладке, решает сервер — он же
// зовёт те же самые действия, копий обработчиков не появилось.
async function loadAll() {
  const b = await api('adminBootstrap', {
    tab: state.tab,
    date: state.date,
    query: state.clientQuery,
    month: state.statsMonth || undefined,
    span: state.tab === 'day' ? state.span : undefined,
    // Открытый турнир приезжает той же склейкой. Круговой на
    // шестнадцать человек — сто двадцать матчей, поэтому просим его
    // только когда он и правда открыт.
    tournamentId: state.tab === 'tournaments' ? (state.tournamentId || undefined) : undefined,
    season: state.tab === 'tournaments' ? (state.season || undefined) : undefined,
  });

  // Имена оставлены прежними: ниже полторы сотни строк, которые ими
  // пользуются, и переименование ради переименования их бы переписало.
  const pub = b.config, day = b.day, clients = b.clients, review = b.review;
  const itemRequests = b.requests, health = b.health, staff = b.staff;
  const events = b.events, catalog = b.catalog, posts = b.news;
  const sessions = b.openplay, monthly = b.stats, chats = b.settings, ledger = b.ledger;

  const config = mapConfig(day.config);
  config.pricePerHour = pub.config.pricing.pricePerHour;
  // Цены тренировок с тренером: по ним форма записи считает сумму.
  config.coachIndividualPerHour = pub.config.pricing.coachIndividualPerHour;
  config.coachSplitPerHour = pub.config.pricing.coachSplitPerHour;
  // Пороги рейтинга — чтобы карточка клиента объясняла, до чего человеку
  // подниматься, а не просто показывала красную метку.
  config.rating = pub.config.rating || {};
  // Скидочные окна редактируются на вкладке настроек и показываются в
  // статистике — берём их из публичных настроек, других тарифов нет.
  config.rules = pub.config.pricing.rules || [];
  // Инвентарь напрокат — для формы записи. Без него администратору некуда
  // было вписать ракетки, и они уезжали в имя клиента.
  config.inventory = pub.config.pricing.inventory || [];
  // Окно ленты «Что нового» — настройка панели, наружу её не отдаём,
  // поэтому приезжает она вместе с самой лентой, а не в публичных
  // настройках.
  config.recentWindowHours = review.recentWindowHours;

  const bookings = {};
  bookings[day.date] = day.items.map(b => Object.assign({}, b, { date: day.date }));

  // Недельная лента кладёт брони соседних дней в тот же слепок: постоянные
  // брони и закрытия к дню не привязаны и уже приехали, поэтому dayBlocks
  // рисует любой из этих дней без дополнительных чтений.
  if (b.week && b.week.days) {
    Object.keys(b.week.days).forEach(date => { bookings[date] = b.week.days[date]; });
  }

  // Заявки и незакрытые дни лежат в других днях — их брони тоже кладём
  // в слепок, иначе вкладка «Заявки» не покажет ни времени, ни корта.
  [].concat(review.pending, review.played).forEach(b => {
    if (!bookings[b.date]) bookings[b.date] = [];
    if (!bookings[b.date].some(x => x.id === b.id)) bookings[b.date].push(b);
  });

  db = {
    config,
    club: pub.config.club,
    // С какого дня прочитана неделя. Отдельно от dayDate: лента может
    // остаться от прошлого дня, и рисовать её как свежую нельзя.
    weekFrom: b.week ? b.week.from : null,
    // Какой день реально прочитан: в слепок броней попадают и чужие дни
    // (заявки со вкладки «Заявки»), и по одному наличию ключа судить о
    // том, что день загружен, нельзя.
    dayDate: day.date,
    courts: day.courts,
    allCourts: day.allCourts || day.courts,
    clients: clients.clients.map(mapClient),
    requests: itemRequests,
    health,
    staff: staff ? staff.staff : null,
    events: events || null,
    catalog: catalog || null,
    news: posts || null,
    openplay: sessions || null,
    tournaments: b.tournaments || null,
    tourPoints: b.tourPoints || null,
    tournamentReserves: b.tournamentReserves || null,
    tournament: (b.tournament && b.tournament.tournament) || null,
    // Очки сезона по зачёту этого турнира: сумма и отдельно перенесённое
    // рукой. По ним же идёт сеяние, поэтому едут вместе с карточкой.
    tournamentPoints: (b.tournament && b.tournament.points) || null,
    courtsBlocked: !!(b.tournament && b.tournament.courtsBlocked),
    monthly: monthly || null,
    chats: chats || null,
    ledger: ledger || null,
    waitlist: day.waitlist || [],
    // Очередь по всем дням — только на вкладке «Заявки». На остальных
    // приезжает та же очередь, но по открытому дню (waitlist выше).
    waiting: b.waiting || null,
    // Неоплаченные сыгранные брони — та же вкладка «Заявки».
    unpaid: b.unpaid || null,
    // Кто играет ночью без администратора — тоже «Заявки».
    night: (b.night && b.night.night) || null,
    series: day.series || [],
    scheduleOrder: day.scheduleOrder || [],
    seriesColors: day.seriesColors || [],
    exceptions: day.exceptions || [],
    bookings,
    review,
  };
}

let reloading = false;

async function reload() {
  reloading = true;
  try {
    await loadAll();
    state.loadedAt = Date.now();
    render();
  } finally { reloading = false; }
}

// Хватает ли слепку данных, чтобы нарисовать вкладку дня.
//
// Лента недели приезжает только когда её попросили, а просит её лишь
// загрузка с уже открытой вкладкой дня. Уход в настройки или каталог
// перечитывает панель без ленты и теряет её — и возврат на «День»
// рисовал «Загружаем неделю…», не запрашивая ничего. Навсегда, до
// нажатия «Обновить».
function dayDataMissing() {
  if (db.dayDate !== state.date) return true;
  return state.span === 'week' && db.weekFrom !== state.date;
}

// Экран «Загружаем…» обязан чинить себя сам: сюда можно прийти любым
// путём, и перечислять их по одному — значит однажды снова забыть.
// Отметка держит от повтора: один запрос на пару «дата + режим», иначе
// неудачный ответ превратился бы в бесконечный круг.
let autoLoadKey = null;

function ensureDayData() {
  const key = state.date + ':' + state.span;
  if (reloading || autoLoadKey === key) return;
  autoLoadKey = key;
  reload().then(() => {
    // Данные пришли — отметку снимаем, чтобы страховка работала и
    // в следующий раз. Не пришли — отметка остаётся и держит панель
    // от бесконечного круга запросов.
    if (!dayDataMissing()) autoLoadKey = null;
  }).catch(() => { autoLoadKey = null; toast('Не удалось загрузить'); });
}

// Панель читает день один раз за заход, а открытой её держат весь день.
// За это время сетка расходится с тем, что видят клиенты: бронь пришла
// с сайта, а на экране пусто. Возврат к вкладке — повод перечитать.
//
// Не чаще раза в минуту и не поверх открытой карточки: у функции один
// запрос на экземпляр, а перерисовка под руками закрыла бы форму,
// которую администратор уже заполняет.
const STALE_MS = 60000;
let refreshing = false;

async function refreshIfStale() {
  if (!db || refreshing) return;
  if (Date.now() - state.loadedAt < STALE_MS) return;
  if (document.getElementById('backdrop').classList.contains('show')) return;
  refreshing = true;
  try { await reload(); } catch (e) { /* молча: это фон, а не действие человека */ }
  finally { refreshing = false; }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfStale(); });
window.addEventListener('focus', refreshIfStale);

// ---------- Вход и выход ----------

function showLogin(message) {
  document.getElementById('app').hidden = true;
  document.getElementById('login').hidden = false;
  document.getElementById('newPassCard').hidden = true;
  document.getElementById('loginCard').hidden = false;
  if (message) {
    const note = document.getElementById('loginNote');
    note.textContent = message;
    note.style.color = 'var(--bad, #c0392b)';
  }
}

function logout() {
  setToken(null);
  me = null;
  db = null;
  showLogin('Нужно войти заново.');
}

async function enter(client) {
  // Роль проверяет и сервер — он просто не ответит на админские запросы.
  // Здесь отказ нужен, чтобы человек увидел причину, а не пустой экран.
  if (client.role !== 'admin' && client.role !== 'owner') {
    setToken(null);
    showLogin('Эта учётная запись не имеет доступа к панели.');
    return;
  }
  // Пароль выдан при сбросе — в панель только после своего. Иначе
  // временный молча становится постоянным, а через сутки перестаёт
  // пускать, и сотрудник снова идёт к владельцу.
  if (client.mustChangePassword) {
    document.getElementById('app').hidden = true;
    document.getElementById('login').hidden = false;
    document.getElementById('loginCard').hidden = true;
    document.getElementById('newPassCard').hidden = false;
    document.getElementById('newPassWho').textContent = client.name;
    document.getElementById('newPass').focus();
    return;
  }
  me = client;
  document.getElementById('login').hidden = true;
  document.getElementById('app').hidden = false;
  document.getElementById('whoBadge').textContent =
    client.name + ' · ' + staffLabel(client);
  await reload();
}

async function doLogin() {
  const phone = document.getElementById('loginPhone').value;
  const password = document.getElementById('loginPass').value;
  if (!phone || !password) { toast('Введите телефон и пароль'); return; }

  const button = document.getElementById('loginBtn');
  button.disabled = true;
  try {
    const res = await api('login', { phone, password });
    setToken(res.token);
    document.getElementById('loginPass').value = '';
    // Показанный пароль прячем обратно: после выхода форма не должна
    // встречать следующего открытым полем.
    if (document.getElementById('loginPass').type === 'text') document.getElementById('loginPassEye').click();
    await enter(res.client);
  } catch (e) {
    showLogin(errorText(e.code));
  } finally {
    button.disabled = false;
  }
}

// Текущий пароль не передаём: при отметке о временном сервер его не
// спрашивает, а набирать временный второй раз подряд незачем.
async function saveNewPassword() {
  const input = document.getElementById('newPass');
  const button = document.getElementById('newPassBtn');
  button.disabled = true;
  try {
    const res = await api('updateProfile', { password: input.value });
    setToken(res.token);
    input.value = '';
    if (input.type === 'text') document.getElementById('newPassEye').click();
    toast('Пароль сохранён');
    await enter(res.client);
  } catch (e) {
    toast(errorText(e.code), 3600);
  } finally {
    button.disabled = false;
  }
}


// ---------- Выборки ----------

function clientById(id) { return db.clients.find(c => c.id === id) || null; }

function seriesOn(dateIso) {
  const wd = weekday(dateIso);
  return db.series.filter(s => s.active && seriesDays(s).indexOf(wd) !== -1
    && (!s.from || dateIso >= s.from) && (!s.to || dateIso <= s.to)
    && s.skipDates.indexOf(dateIso) === -1);
}

// Всё, что занимает корты в этот день: брони, занятия постоянных
// клиентов и закрытия. Постоянные разворачиваются на лету — в базе
// лежит правило, а не тысяча записей.
// Разовая правка занятия: «в этот понедельник до 13, а не до 14».
// Хранится в самой серии списком moves — сервер считает занятость так же,
// и сетка обязана спрашивать эту функцию, а не поля start/end.
function seriesMoveOn(s, dateIso) {
  return (Array.isArray(s && s.moves) ? s.moves : []).find(m => m && m.date === dateIso) || null;
}

function seriesSlotOn(s, dateIso) {
  const move = seriesMoveOn(s, dateIso);
  return {
    start: move ? move.start : s.start,
    end: move ? move.end : s.end,
    courtId: move && move.courtId != null ? move.courtId : s.courtId,
    moved: !!move,
  };
}

// Резерв под турниры уступает турниру: есть турнирное закрытие на эту
// дату и этот корт, пересекающееся по времени, — занятия резерва в
// сетке нет. Зеркало reserveYields из backend/slots.js: там по этому же
// правилу считается занятость для сайта, и разойтись они не имеют права.
function reserveYields(s, slot, dateIso) {
  if (!s || !s.forTournaments || !slot) return false;
  const from = timeToMinutes(slot.start), to = timeToMinutes(slot.end);
  return (db.exceptions || []).some(x => x && x.tournamentId && x.date === dateIso
    && (x.courtId == null || x.courtId === slot.courtId)
    && from < timeToMinutes(x.end) && timeToMinutes(x.start) < to);
}

// Открытой тренировке резерв уступает только её время — зеркало
// reservePieces из backend/slots.js. Остаток дня держится за резервом,
// пока владелец сам не снимет занятие.
function reservePieces(s, slot, dateIso, items) {
  const whole = [{ start: slot.start, end: slot.end }];
  if (!s || !s.forTournaments) return whole;
  const taken = (items || [])
    .filter(b => (b.openPlay || b.source === 'openplay') && b.courtId === slot.courtId
      && b.status !== 'cancelled')
    .map(b => [timeToMinutes(b.start), timeToMinutes(b.end)])
    .sort((a, b) => a[0] - b[0]);
  if (!taken.length) return whole;
  const pieces = [];
  let cursor = timeToMinutes(slot.start);
  const end = timeToMinutes(slot.end);
  taken.forEach(([from, to]) => {
    if (to <= cursor || from >= end) return;
    if (from > cursor) pieces.push([cursor, from]);
    cursor = Math.max(cursor, to);
  });
  if (cursor < end) pieces.push([cursor, end]);
  return pieces.map(([a, b]) => ({ start: minutesToTime(a), end: minutesToTime(b) }));
}

function seriesColorOf(seriesId) {
  const s = seriesId ? db.series.find(x => x.id === seriesId) : null;
  return s && s.color ? s.color : null;
}

// Сетка получает сырой блок брони, а не карточку из вкладки
// «Тренировки»: та читается только на своей вкладке и здесь её нет.
// Поэтому места и имена считаем сами, из signups.
// Сыгранная бронь, за которую никто не нажал «оплатил». Считается по
// тем же правилам, что и список на вкладке «Заявки»: постоянные брони
// и открытые тренировки сюда не попадают — по ним платят иначе.
function unpaidDebt(b, dateIso) {
  if (!b || b.kind === 'closed' || b.kind === 'series' || b.seriesId) return false;
  if (b.openPlay || b.source === 'openplay') return false;
  if (b.status !== 'confirmed') return false;
  if (b.passSpentAt) return false;
  // Оплаченная — долг, только если после отметки подорожала.
  if (b.paidAt && bookingDue(b, dateIso) <= 0) return false;
  // Закроет абонемент — ночью, через двое суток после игры. Звать
  // человека к кассе за неё не надо.
  if (b.byPass) return false;
  return isPast(dateIso || b.date, b.end);
}

// Сколько по брони осталось заплатить — зеркало paymentDue на сервере.
// Бронь продлили после отметки «оплачено» — разница и есть доплата;
// отрицательное — переплата. Сумма по всем частям брони с переходом.
function bookingDue(b, dateIso) {
  const bk = b.booking || b;
  const date = dateIso || bk.date;
  const mates = bk.groupId ? (db.bookings[date] || []).filter(x => x.groupId === bk.groupId) : [];
  const parts = mates.length ? mates : [bk];
  const total = parts.reduce((s, x) => s + (x.price || 0) + (x.extrasTotal || 0), 0);
  if (!bk.paidAt) return total;
  if (bk.paidSum == null) return 0;
  const extra = (Array.isArray(bk.paidExtra) ? bk.paidExtra : []).reduce((s, x) => s + (x.sum || 0), 0);
  return total - bk.paidSum - extra;
}

function seatsTakenRaw(op) {
  return ((op && op.signups) || []).reduce((n, s) => n + (Number(s.seats) || 1), 0);
}

function signupNames(op) {
  return ((op && op.signups) || [])
    .map(s => s.name + (s.partnerName ? ' + ' + s.partnerName : ''))
    .join(', ');
}

function dayBlocks(dateIso) {
  const items = (db.bookings[dateIso] || []).filter(b => b.status !== 'cancelled');
  const out = items.map(b => Object.assign({
    // Открытая тренировка отличается от чужой брони раньше статуса:
    // на неё ещё идёт набор, и в сетке это должно быть видно.
    kind: b.status === 'pending' ? 'pending'
      : (b.openPlay ? 'openplay' : (b.seriesId ? 'series' : b.status)),
    booking: b,
    color: seriesColorOf(b.seriesId),
  }, b));

  const materialized = items.filter(b => b.seriesId).map(b => b.seriesId);
  seriesOn(dateIso).forEach(s => {
    if (materialized.indexOf(s.id) !== -1) return;
    const cl = clientById(s.clientId);
    const slot = seriesSlotOn(s, dateIso);
    if (reserveYields(s, slot, dateIso)) return;
    reservePieces(s, slot, dateIso, items).forEach(p => out.push({
      kind: 'series', seriesId: s.id, color: s.color || null,
      courtId: slot.courtId, start: p.start, end: p.end, moved: slot.moved,
      clientName: s.title, clientPhone: cl ? cl.phone : '', clientId: s.clientId,
      price: Math.round((timeToMinutes(p.end) - timeToMinutes(p.start)) / 60 * db.config.pricePerHour),
      status: 'confirmed', series: s, date: dateIso,
    }));
  });

  db.exceptions.filter(x => x.date === dateIso).forEach(x => {
    (x.courtId == null ? db.courts.map(c => c.id) : [x.courtId]).forEach(courtId => {
      out.push({ kind: 'closed', courtId, start: x.start, end: x.end, clientName: x.reason, exception: x, date: dateIso });
    });
  });

  return out.sort((a, b) => timeToMinutes(a.start) - timeToMinutes(b.start));
}

function pendingBookings() {
  const out = [];
  Object.keys(db.bookings).forEach(date => {
    db.bookings[date].forEach(b => { if (b.status === 'pending') out.push(b); });
  });
  return out.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}
function pendingClients() { return db.clients.filter(c => c.status === 'pending'); }
function requestCount() {
  const items = db.requests ? db.requests.open : 0;
  // Неоплаченные — тоже «требует решения»: пока бронь не закрыта
  // деньгами или неявкой, день не досчитан.
  //
  // Список за всё окно приезжает в каждой склейке: пока он был только на
  // вкладке «Заявки», значок до захода считал долги за двое суток и
  // прыгал 4 → 5 → 4. Свежие из `review.played` — запас на случай, если
  // эта часть склейки не пришла: значок не должен молчать совсем.
  const debts = db.unpaid ? db.unpaid.unpaid.length
    : ((db.review && db.review.played) || []).filter(b => unpaidDebt(b, b.date)).length;
  return pendingBookings().length + pendingClients().length + items + debts;
}

// ============================================================
// Каркас
// ============================================================

// Сколько дней в ленте. Семь — рабочая неделя клуба целиком: на звонок
// «когда есть корт» отвечают именно в этих пределах.
const WEEK_DAYS = 7;
const SPAN_KEY = 'alfa_admin_span';

let savedSpan = null;
try { savedSpan = localStorage.getItem(SPAN_KEY); } catch (e) { savedSpan = null; }

const state = {
  tab: 'day', date: todayIso(), clientQuery: '', clientSort: 'default', loadedAt: 0, focusSession: null,
  // Какой турнир открыт на вкладке «Турниры». Пусто — показан перечень.
  tournamentId: null,
  // Зачёт очков: по каждой таблице — раскрыта ли целиком и что в поиске.
  pointsView: {},
  // Какой зачёт показан — их за сезон до двенадцати, на экране один.
  pointsTable: null,
  // День или неделя в сетке. Запоминаем: у стойки режим выбирают один
  // раз и работают в нём всю смену.
  span: savedSpan === 'week' ? 'week' : 'day',
};

// «Назад» со страницы сетки ведёт сюда с ?tournament=…, когда закрыть её
// вкладку браузер не дал: открываем сразу этот турнир, а не сетку дня.
try {
  const askedTournament = new URLSearchParams(location.search).get('tournament');
  if (askedTournament && /^t_[a-z0-9]{1,40}$/i.test(askedTournament)) {
    state.tab = 'tournaments';
    state.tournamentId = askedTournament;
  }
  // Из адреса убираем: иначе обновление страницы через час снова
  // выбросило бы смену из сетки дня в этот турнир.
  if (askedTournament) history.replaceState(null, '', location.pathname);
  // Браузер может вернуть панель из памяти, без загрузки, — тогда
  // турнир и так на экране, а метку из адреса убираем здесь.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && /[?&]tournament=/.test(location.search)) history.replaceState(null, '', location.pathname);
  });
} catch (e) { /* без разбора адреса панель откроется как обычно */ }

const store = {
  set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* переживём одну смену */ } },
};

// Статистика — вкладка владельца: это деньги клуба, а не рабочий
// инструмент смены. Администратору она не показывается вовсе, а не
// показывается пустой.
const TABS = [
  { id: 'day', label: 'День' },
  { id: 'openplay', label: 'Тренировки' },
  { id: 'tournaments', label: 'Турниры' },
  { id: 'requests', label: 'Заявки' },
  { id: 'clients', label: 'Клиенты' },
  { id: 'series', label: 'Постоянные' },
  { id: 'events', label: 'Афиша и новости' },
  { id: 'catalog', label: 'Каталог' },
  { id: 'stats', label: 'Статистика', ownerOnly: true },
  { id: 'settings', label: 'Настройки' },
];

function visibleTabs() {
  const owner = ownerRights();
  return TABS.filter(t => !t.ownerOnly || owner);
}

// Разделы, которым нужны свои данные. Читаются при первом заходе на
// вкладку, а не при каждом обновлении панели: экраны редкие, а лишний
// запрос платят все.
const LAZY = { settings: 'staff', events: 'events', catalog: 'catalog', openplay: 'openplay', stats: 'monthly', tournaments: 'tournaments', requests: 'waiting' };

// Высоту вкладок меряем, а не записываем числом: под ними паркуется
// шапка сетки дня.
function syncNavHeight() {
  const nav = document.querySelector('.tabs');
  const h = nav ? Math.round(nav.getBoundingClientRect().height) : 0;
  document.documentElement.style.setProperty('--nav-h', h + 'px');
}
window.addEventListener('resize', syncNavHeight);

function renderTabs() {
  const wrap = document.getElementById('tabs');
  wrap.innerHTML = '';
  visibleTabs().forEach(t => {
    const b = document.createElement('button');
    b.className = 'tab' + (state.tab === t.id ? ' on' : '');
    b.textContent = t.label;
    if (t.id === 'requests' && requestCount() > 0) {
      const c = document.createElement('span');
      c.className = 'cnt';
      c.textContent = requestCount();
      b.appendChild(c);
    }
    b.addEventListener('click', () => {
      state.tab = t.id;
      render();
      // Данные этого раздела ещё не читали — дочитываем и перерисовываем.
      // Экран до этого показывает «Загружаем», а не пустоту, которую
      // легко принять за «здесь ничего нет».
      //
      // Вкладки дня здесь нет намеренно: её нехватку замечает и
      // добирает сама отрисовка (ensureDayData), и второй запрос отсюда
      // был бы ровно тем лишним вызовом, которого проект избегает.
      if (LAZY[t.id] && !db[LAZY[t.id]]) {
        reload().catch(() => toast('Не удалось загрузить раздел'));
      }
    });
    wrap.appendChild(b);
  });
  syncNavHeight();
}

// Наверх прокручиваем только при смене раздела. Внутри раздела render()
// вызывается после каждого действия — подтвердил бронь, отметил неявку, —
// и уезжающая страница делает работу администратора невыносимой:
// он каждый раз заново ищет то место, где был.
let lastTab = null;

function render() {
  const tabChanged = lastTab !== state.tab;
  const y = window.scrollY;

  renderTabs();
  const view = document.getElementById('view');
  view.innerHTML = '';
  renderHealthNotice(view);
  ({ day: renderDay, openplay: renderOpenPlay, requests: renderRequests,
     clients: renderClients, series: renderSeries, events: renderEvents,
     catalog: renderCatalog, stats: renderStats, settings: renderSettings,
     tournaments: renderTournaments }[state.tab])(view);

  lastTab = state.tab;
  window.scrollTo({ top: tabChanged ? 0 : y });
  // Переход из сетки к конкретному окну прокручивает сам — и делает это
  // после общей прокрутки, иначе она увезла бы экран обратно наверх.
  focusSessionRow();
}

// Тревога о молчащем боте. Показывается на всех вкладках, потому что
// поломка эта молчаливая: бот перестаёт слать напоминания, а панель
// выглядит совершенно исправной.
//
// В Telegram такую тревогу отправить нельзя — это ровно тот канал,
// о поломке которого надо сообщить. Поэтому она здесь, на глазах.
function renderHealthNotice(view) {
  if (!db.health || db.health.ok) return;

  const t = db.health.telegram || {};
  const how = t.minutesSinceOk == null
    ? 'Опроса Telegram ещё не было.'
    : 'Telegram не отвечает ' + minutesText(t.minutesSinceOk) + '.';

  const box = el('div', 'alarm');
  box.innerHTML = '<b>Бот молчит.</b> ' + escapeHtml(how)
    + ' Напоминания клиентам и уведомления администраторам сейчас не уходят.'
    + '<div class="t2">Панель и запись на сайте при этом работают: сломан только канал до Telegram. '
    + (t.knownIps > 1
      ? 'Сервер уже перебрал ' + t.knownIps + ' известных адреса.'
      : 'Запасных адресов в списке нет.')
    + (t.lastError ? ' Последняя ошибка: ' + escapeHtml(String(t.lastError)) : '')
    + '</div>';
  view.appendChild(box);
}

function minutesText(m) {
  if (m < 60) return m + ' мин';
  const h = Math.floor(m / 60);
  return h + ' ч ' + (m % 60) + ' мин';
}

// ============================================================
// Вкладка: День
// ============================================================

// Прыжок на далёкий день. Стрелками до позапрошлой недели идти двадцать
// нажатий, и каждое читает день с сервера — а вопрос обычно один:
// «что было в ту субботу».
//
// Календарь взят браузерный, а не нарисованный: свой пришлось бы учить
// месяцам, високосным годам и клавиатуре, а этот у человека уже знаком
// по всем остальным сайтам. `showPicker` есть не везде, поэтому input
// остаётся кликабельным и сам по себе.
function datePicker(date, goto) {
  const wrap = el('label', 'daypick');
  wrap.title = 'Выбрать день в календаре';
  const input = document.createElement('input');
  input.type = 'date';
  input.value = date;
  // Год назад и год вперёд: дальше в прошлом данных нет вовсе, а дальше
  // в будущем нет и броней — горизонт записи короче.
  input.min = addDays(todayIso(), -365);
  input.max = addDays(todayIso(), 365);
  input.addEventListener('change', () => { if (input.value) goto(input.value); });
  wrap.appendChild(input);
  wrap.appendChild(txt('span', 'daypick-icon', '📅'));
  wrap.addEventListener('click', (e) => {
    if (e.target === input) return;
    if (typeof input.showPicker === 'function') { e.preventDefault(); input.showPicker(); }
  });
  return wrap;
}

function renderDay(view) {
  const date = state.date;

  // Соседний день надо прочитать, а не только перерисовать: брони лежат
  // в файле своего дня, и в слепке их нет. Раньше листание меняло дату и
  // рисовало сетку из того, что случайно оказалось загружено — заявок из
  // других дней и серий. Занятый корт при этом выглядел свободным.
  const goto = (iso) => { state.date = iso; render(); reload().catch(() => toast('Не удалось загрузить день')); };

  const week = state.span === 'week';
  const step = week ? WEEK_DAYS : 1;

  const nav = el('div', 'daynav');
  nav.appendChild(btn('‹', 'nav-btn', () => goto(addDays(date, -step))));
  nav.appendChild(btn('›', 'nav-btn', () => goto(addDays(date, step))));
  nav.appendChild(datePicker(date, goto));
  const d = el('div', 'date');
  // В неделе — коротко и без «· сегодня»: в заголовке диапазона такая
  // приписка читается как часть второй даты.
  d.textContent = week
    ? shortDate(date) + ' — ' + shortDate(addDays(date, WEEK_DAYS - 1))
    : longDate(date);
  nav.appendChild(d);
  if (date !== todayIso()) nav.appendChild(btn('Сегодня', 'btn sec sm', () => goto(todayIso())));

  // Переключатель дня и недели. Неделя нужна ровно в одном сценарии, зато
  // ежедневном: звонят и спрашивают, когда есть корт, — и листать по дню
  // с чтением каждого с сервера дольше, чем говорит человек в трубке.
  const spanBox = el('div', 'span-toggle');
  [['day', 'День'], ['week', 'Неделя']].forEach(([id, label]) => {
    const b = btn(label, 'nav-btn' + (state.span === id ? ' on' : ''), () => {
      if (state.span === id) return;
      state.span = id;
      store.set(SPAN_KEY, id);
      render();
      reload().catch(() => toast('Не удалось загрузить'));
    });
    spanBox.appendChild(b);
  });
  nav.appendChild(spanBox);
  // Печать — только у недели: лист на стойку дублирует ровно её, а день
  // и так виден целиком на экране у того, кто за стойкой.
  if (week) {
    const shown = [];
    for (let i = 0; i < WEEK_DAYS; i++) shown.push(addDays(date, i));
    nav.appendChild(btn('Распечатать', 'btn sec sm', () => openWeekPrint(shown)));
  }
  view.appendChild(nav);

  // Пока день не прочитан, сетку не показываем вовсе: пустой корт,
  // который на самом деле занят, — худшее, что панель может сказать
  // администратору, стоящему у стойки с телефоном в руке.
  if (dayDataMissing()) {
    view.appendChild(txt('div', 'empty', week ? 'Загружаем неделю…' : 'Загружаем день…'));
    ensureDayData();
    return;
  }

  if (week) {
    const dates = [];
    for (let i = 0; i < WEEK_DAYS; i++) dates.push(addDays(date, i));

    const card = el('div', 'card');
    card.style.padding = '0';
    card.className = 'card week-card';
    card.appendChild(buildWeekGrid(dates));
    view.appendChild(card);

    view.appendChild(txt('div', 'empty',
      'Лента листается вбок. Клетка и бронь работают так же, как в дне, и бронь так же '
      + 'перетаскивается — но только внутри своего дня. Лист ожидания и итоги показываются в режиме дня.'));
    return;
  }

  const blocks = dayBlocks(date);
  const sold = blocks.filter(b => b.kind !== 'closed')
    .reduce((s, b) => s + (timeToMinutes(b.end) - timeToMinutes(b.start)), 0);
  // Выручка дня — вместе с прокатом: это те же деньги в той же кассе.
  const revenue = blocks.filter(b => b.kind !== 'closed' && b.status !== 'noshow')
    .reduce((s, b) => s + (b.price || 0) + (b.extrasTotal || 0), 0);
  const capacity = db.courts.length * (timeToMinutes(db.config.closeTime) - timeToMinutes(db.config.openTime));

  const stat = el('div', 'daystat');
  stat.innerHTML = 'Занято <b>' + hoursText(sold) + '</b> из ' + hoursText(capacity)
    + ' &nbsp;·&nbsp; Загрузка <b>' + Math.round(sold / capacity * 100) + '%</b>'
    + ' &nbsp;·&nbsp; На сумму <b>' + money(revenue) + '</b>';
  view.appendChild(stat);

  const card = el('div', 'card');
  card.style.padding = '0';
  // clip, а не hidden: `hidden` сделал бы карточку своей областью
  // прокрутки, и липкая шапка сетки встала бы ниже своей строки,
  // навсегда накрыв первые полчаса дня.
  card.style.overflow = 'clip';
  card.appendChild(buildDayGrid(date, blocks));
  view.appendChild(card);

  const hint = el('div', 'empty');
  hint.textContent = 'Нажмите на свободную клетку, чтобы записать клиента, или на бронь — чтобы изменить её. '
    + 'Бронь можно перетащить мышью на другое время или корт; с телефона — задержать палец на ней и вести.';
  view.appendChild(hint);

  renderWaiting(view, date);
}

// Кто ждёт время в этот день. Бот напишет им сам, когда что-то
// освободится, но администратор с телефоном в руке всё равно быстрее —
// и человеку приятнее услышать голос, чем получить рассылку.
function renderWaiting(view, date) {
  const list = db.waitlist || [];
  if (!list.length) return;

  const card = el('div', 'card');
  card.innerHTML = '<h2>Ждут это время <span class="sub">лист ожидания</span></h2>';

  list.slice()
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .forEach(w => {
      const it = el('div', 'item');
      const need = hoursText(w.durationMinutes);
      it.innerHTML = '<div class="t1">' + escapeHtml(w.clientName)
        + (w.notifiedAt ? ' <span class="pill grey">уже предлагали</span>' : '')
        + (w.hasTelegram ? '' : ' <span class="pill wait">без мессенджера</span>') + '</div>'
        + '<div class="t2">' + escapeHtml(need + ' в промежутке ' + fmtRange(w.start, w.end)
          + ' · ' + (w.courtId == null ? 'любой корт' : courtName(w.courtId))
          + (w.clientPhone ? ' · ' + fmtPhone(w.clientPhone) : '')) + '</div>';
      card.appendChild(it);
    });

  card.appendChild(txt('div', 'empty',
    'Когда время освобождается, бот пишет им первым — и только через полчаса объявление '
    + 'уходит в чат центра.'));
  view.appendChild(card);
}

// ============================================================
// Перетаскивание броней по сетке
// ============================================================
//
// Диалог «Перенести» никуда не делся — он остаётся для тех, кому удобнее
// выбрать время списком, и для случаев, когда цель не видна на экране.
// Но обычный перенос — это «сдвинуть на полчаса» или «переставить на
// соседний корт», и списком он занимает четыре действия вместо одного.
//
// Двигаются только настоящие брони: у постоянной нет своей записи в дне
// (она разворачивается на лету), у закрытия и тренировки перенос значит
// не то же самое — там своя карточка и свои уведомления.
function isMovable(b) {
  return !!b.booking && !b.openPlay && !b.seriesId && !b.exception
    && b.status !== 'cancelled' && b.status !== 'noshow'
    // Начавшуюся бронь не двигаем: игра уже идёт или прошла, и перенос
    // переписал бы прожитый день. Открыть карточку и отметить неявку
    // по-прежнему можно — блок остаётся нажимаемым, теряется только
    // перетаскивание. Сервер отвечает тем же отказом: страница проверок
    // не заменяет.
    && !isPast(b.date, b.start);
}

// Порог, после которого нажатие превращается в перенос. Мышь трогается
// с места сразу, палец — только после удержания: иначе любая попытка
// прокрутить сетку пальцем по броне уносила бы её с собой.
const DRAG_SLOP = 5;
const TOUCH_HOLD_MS = 400;

let drag = null;

// Блокировать прокрутку во время переноса пальцем приходится здесь:
// touch-action на самом блоке отнял бы прокрутку и у обычного касания,
// а её на плотном дне не отнимешь — сетка длиннее экрана.
document.addEventListener('touchmove', (e) => {
  if (drag && drag.active) e.preventDefault();
}, { passive: false });

// Верх первой строки берём у ячейки времени, а не у низа шапки кортов:
// шапка липкая и при прокрутке стоит на месте, а строки уезжают под неё.
// Прежний отсчёт от шапки сбивался ровно на прокрученное — бронь
// «прыгала» тем дальше, чем ниже пролистан день.
function dragGeometry(grid) {
  const rect = grid.getBoundingClientRect();
  const timeCol = grid.querySelector('.g-time');
  const timeRect = timeCol ? timeCol.getBoundingClientRect() : null;
  const firstRowTop = timeRect ? timeRect.top : rect.top;
  const timeW = timeRect ? timeRect.width : 58;
  const rowH = timeRect ? timeRect.height : 32;
  return { rect, firstRowTop, timeW, rowH };
}

// Куда указывает палец: номер колонки (день × корт) и строка сетки.
// Считаем арифметикой, а не поиском элемента под курсором: под самим
// блоком клеток нет, и elementFromPoint вернул бы его самого.
function dragTarget(evt, ctx) {
  const g = dragGeometry(ctx.grid);
  const colW = (g.rect.width - g.timeW) / (ctx.dates.length * db.courts.length);
  const col = Math.floor((evt.clientX - g.rect.left - g.timeW) / colW);
  // Минус строка, за которую взяли блок: схватили двухчасовую бронь за
  // низ — она и едет низом под пальцем, а не прыгает верхом к курсору.
  const row = Math.floor((evt.clientY - g.firstRowTop) / g.rowH) - (ctx.grabRow || 0);
  if (col < 0 || col >= ctx.dates.length * db.courts.length) return null;

  const dayIdx = Math.floor(col / db.courts.length);
  const courtIdx = col % db.courts.length;
  const open = timeToMinutes(db.config.openTime);
  const rows = (timeToMinutes(db.config.closeTime) - open) / db.config.slotStep;
  const clamped = Math.max(0, Math.min(rows - ctx.spanRows, row));

  return {
    date: ctx.dates[dayIdx],
    courtId: db.courts[courtIdx].id,
    start: minutesToTime(open + clamped * db.config.slotStep),
    row: clamped,
    col,
  };
}

function startDrag(evt, block, b, ctx) {
  drag.active = true;
  block.classList.add('dragging');

  const ghost = el('div', 'blk drag-ghost');
  ghost.textContent = fmtRange(b.start, b.end);
  ctx.grid.appendChild(ghost);
  drag.ghost = ghost;
  drag.block = block;
  moveGhost(evt, b, ctx);
}

function moveGhost(evt, b, ctx) {
  const t = dragTarget(evt, ctx);
  if (!t) return;
  drag.target = t;

  const courtIdx = db.courts.findIndex(c => c.id === t.courtId);
  const dayIdx = ctx.dates.indexOf(t.date);
  const headRows = ctx.dates.length > 1 ? 3 : 2;
  drag.ghost.style.gridArea = (t.row + headRows) + ' / '
    + (2 + dayIdx * db.courts.length + courtIdx) + ' / span ' + ctx.spanRows;
  // Перенос между днями невозможен: бронь лежит в файле своего дня, и
  // записать два файла разом атомарно нельзя. Показываем это заранее,
  // а не отказом после отпускания.
  const wrongDay = t.date !== b.date;
  const inPast = isPast(t.date, t.start);
  drag.ghost.classList.toggle('bad', wrongDay || inPast);
  drag.ghost.textContent = wrongDay ? 'только внутри дня'
    : (inPast ? 'это время прошло'
      : fmtTime(t.start) + ' · ' + courtName(t.courtId));
}

// Корт выбрал сам клиент — фильтром на сайте или попросив по телефону.
// У постоянной брони отметка живёт в серии.
const LOCK_MARK = '📌';

// Исключение: администратор записал время, которое клиентам система
// сейчас не даёт, — рядом остались пустые полчаса. Это допустимо лишь в
// редких случаях, поэтому отметка видна в сетке и карточке с именем и
// временем: если исключения станут правилом, владелец это увидит.
// Знак — ⚠, а не 🕳: «дыра» в Windows рисуется чёрной чёрточкой, и в
// мелкой клетке сетки её принимали бы за соринку.
const GAP_MARK = '⚠';
function gapExceptionOf(b) { return (b.booking || b).gapException || null; }
function gapExceptionLine(b) {
  const x = gapExceptionOf(b);
  if (!x) return '';
  return '<div class="t2">' + GAP_MARK + ' Записано исключением: остались пустыми '
    + escapeHtml((x.gaps || []).map(g => courtName(g.courtId) + ' ' + fmtRange(g.start, g.end)).join(', '))
    + ' · ' + escapeHtml((x.byName || 'администратор') + ', ' + shortDateTime(x.at)) + '</div>';
}
// Ночь после срока записи: итог ночи уже разослан, и эту бронь
// администратор записал, сам предупредив сторожа. Отметка — чтобы было
// видно, кто и когда: сторож о ней знает только с его слов.
const NIGHT_MARK = '🌙';
function nightExceptionOf(b) { return (b.booking || b).nightException || null; }
function nightExceptionLine(b) {
  const x = nightExceptionOf(b);
  if (!x) return '';
  return '<div class="t2">' + NIGHT_MARK + ' Записано после срока записи на ночь, сторож предупреждён · '
    + escapeHtml((x.byName || 'администратор') + ', ' + shortDateTime(x.at)) + '</div>';
}
function courtLocked(b) {
  const bk = b.booking || b;
  return !!(bk.courtLocked || (b.series && b.series.courtLocked));
}

// Перенос на другой корт брони, чей корт выбрал клиент, — не запрет, а
// вопрос: администратор мог договориться с ним по телефону. Но спросить
// надо до переноса, а не после — иначе человек придёт на свой корт и
// упрётся в чужую игру.
function confirmCourtChange(b, toCourtId, go) {
  if (!courtLocked(b) || toCourtId === b.courtId) return go();
  const body = el('div');
  body.innerHTML = '<h3>' + LOCK_MARK + ' Корт выбран клиентом</h3>'
    + '<div class="m-sub">' + escapeHtml((b.clientName || '') + ' · ' + fmtRange(b.start, b.end)) + '</div>';
  body.appendChild(txt('div', 'empty', 'Клиент просил именно «' + courtName(b.courtId) + '». '
    + 'Переносите на «' + courtName(toCourtId) + '», только если он согласен'
    + (b.clientPhone ? ' — телефон ' + fmtPhone(b.clientPhone) : '') + '. Сам он об этом не узнает.'));
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Перенести всё равно', 'btn danger', () => { closeModal(); go(); }));
  acts.appendChild(btn('Не переносить', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Перенос администратором. Время, которое оставит пустые полчаса, пока
// до игры далеко, сервер без отметки «исключение» не примет — тогда
// спрашиваем, и только согласие шлёт перенос второй раз. Позже срока окно
// разрешено, но о нём всё равно говорим: пока клиент рядом, можно
// сдвинуть ещё на полчаса.
async function moveAndWarn(payload, okText) {
  let res;
  try {
    res = await api('adminMoveBooking', payload);
  } catch (e) {
    if (e.code === 'leaves-gap' && !payload.gapException) {
      confirmGapException((e.data && e.data.gaps) || [],
        () => moveAndWarn(Object.assign({}, payload, { gapException: true }), okText));
      return;
    }
    if (e.code === 'night-closed' && !payload.nightException) {
      confirmNightException(() => moveAndWarn(Object.assign({}, payload, { nightException: true }), okText));
      return;
    }
    if (e.code === 'unauthorized' || e.code === 'token-revoked') { logout(); return; }
    toast(errorText(e.code), 4000);
    return;
  }
  await reload();
  const gaps = res.gaps || [];
  // Оплаченная бронь подорожала или подешевела — сказать сразу, пока
  // клиент у стойки: доплату берут сейчас, а не ищут потом в списке.
  // Ночная бронь после срока — сторож ждёт её по итогу ночи.
  const tail = (res.due > 0 ? '. Бронь уже оплачена — доплатить ' + money(res.due)
    : res.due < 0 ? '. Бронь уже оплачена — переплата ' + money(-res.due) : '')
    + (res.nightNotice ? '. ' + NIGHT_MARK + ' Итог ночи уже разослан — предупредите сторожа' : '');
  if (!gaps.length) { toast(okText + tail, tail ? 6000 : undefined); return; }
  toast(okText + tail + '. ' + GAP_MARK + ' Осталось пустым: '
    + gaps.map(g => courtName(g.courtId) + ' ' + fmtRange(g.start, g.end)).join(', ')
    + ' — это время никто не сможет забронировать.', 7000);
}

function confirmGapException(gaps, go) {
  const body = el('div');
  body.innerHTML = '<h3>' + GAP_MARK + ' Останутся пустые полчаса</h3>'
    + '<div class="m-sub">' + escapeHtml(gaps.map(g => courtName(g.courtId) + ' ' + fmtRange(g.start, g.end)).join(', '))
    + '</div>';
  body.appendChild(txt('div', 'empty', 'Клиентам система это время сейчас не даёт: полчаса рядом никто не сможет '
    + 'забронировать. Переносите сюда только в исключительном случае — в брони останется отметка '
    + GAP_MARK + ' с вашим именем и временем.'));
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Перенести как исключение', 'btn danger', () => { closeModal(); go(); }));
  acts.appendChild(btn('Не переносить', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Перенос на ночное время после срока записи: итог ночи уже разослан, и
// сторож об этой брони не знает. Переносить — только предупредив его.
function confirmNightException(go) {
  const body = el('div');
  body.innerHTML = '<h3>' + NIGHT_MARK + ' Запись на эту ночь уже закрыта</h3>';
  body.appendChild(txt('div', 'empty', 'Итог ночи разослан, и сторож ждёт только тех, кто в нём. Клиентам сайт '
    + 'это время уже не даёт. Переносите, только предупредив сторожа, — в брони останется отметка '
    + NIGHT_MARK + ' с вашим именем и временем.'));
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Сторож предупреждён — перенести', 'btn danger', () => { closeModal(); go(); }));
  acts.appendChild(btn('Не переносить', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

function endDrag(b, ctx) {
  const t = drag && drag.target;
  const moved = drag && drag.active;
  if (drag) {
    if (drag.ghost) drag.ghost.remove();
    if (drag.block) drag.block.classList.remove('dragging');
    clearTimeout(drag.holdTimer);
  }
  drag = null;
  if (!moved || !t) return false;

  if (t.date !== b.date) { toast('Перенести можно только внутри дня'); return true; }
  if (isPast(t.date, t.start)) { toast('Это время уже прошло'); return true; }
  if (t.courtId === b.courtId && t.start === b.start) return true;

  confirmCourtChange(b, t.courtId, () => moveAndWarn({
    date: b.date,
    bookingId: (b.booking || b).id,
    start: t.start,
    courtId: t.courtId,
    exactCourt: true,
  }, 'Бронь перенесена на ' + fmtTime(t.start) + ', ' + courtName(t.courtId)));
  return true;
}

// Вешается на каждый блок сетки — и дневной, и недельной.
function makeDraggable(block, b, ctx) {
  if (!isMovable(b)) return;
  block.classList.add('movable');

  block.addEventListener('pointerdown', (evt) => {
    if (evt.button != null && evt.button !== 0) return;
    const span = (timeToMinutes(b.end) - timeToMinutes(b.start)) / db.config.slotStep;
    // Какой по счёту строкой блока его взяли — от его же верха.
    const rowH = dragGeometry(ctx.grid).rowH;
    const grabRow = Math.max(0, Math.min(span - 1,
      Math.floor((evt.clientY - block.getBoundingClientRect().top) / rowH)));
    drag = {
      id: (b.booking || b).id, x: evt.clientX, y: evt.clientY,
      active: false, touch: evt.pointerType === 'touch',
      ctx: Object.assign({ spanRows: span, grabRow }, ctx),
    };
    // Захват указателя нужен, чтобы события шли в блок, даже когда палец
    // ушёл на соседний корт. Не во всех браузерах он доступен, и без
    // него перенос всё равно работает — просто чувствительнее к выходу
    // за границы.
    try { block.setPointerCapture(evt.pointerId); } catch (e) { /* обойдёмся */ }

    if (drag.touch) {
      drag.holdTimer = setTimeout(() => {
        if (drag) {
          startDrag(evt, block, b, drag.ctx);
          if (navigator.vibrate) navigator.vibrate(10);
        }
      }, TOUCH_HOLD_MS);
    }
  });

  block.addEventListener('pointermove', (evt) => {
    if (!drag || drag.id !== (b.booking || b).id) return;
    const far = Math.abs(evt.clientX - drag.x) > DRAG_SLOP || Math.abs(evt.clientY - drag.y) > DRAG_SLOP;

    // Палец уехал раньше, чем сработало удержание, — это прокрутка, а не
    // перенос: отпускаем блок и не мешаем.
    if (drag.touch && !drag.active) {
      if (far) { clearTimeout(drag.holdTimer); drag = null; }
      return;
    }
    if (!drag.active) {
      if (!far) return;
      startDrag(evt, block, b, drag.ctx);
    }
    moveGhost(evt, b, drag.ctx);
  });

  block.addEventListener('pointerup', () => {
    if (!drag || drag.id !== (b.booking || b).id) return;
    // Перенос состоялся — значит это не клик, и карточку открывать не
    // надо. Флаг снимает обработчик ниже, он же гасит само событие.
    if (endDrag(b, drag.ctx)) block.dataset.justDragged = '1';
  });
  block.addEventListener('pointercancel', () => { if (drag) endDrag(b, drag.ctx); });

  block.addEventListener('click', (evt) => {
    if (block.dataset.justDragged !== '1') return;
    block.dataset.justDragged = '';
    evt.stopImmediatePropagation();
    evt.preventDefault();
  }, true);
}

// Неделя целиком: колонки — день × корт, прокрутка вбок внутри карточки.
// Своя прокрутка, а не страничная, нужна ради липких шапки и колонки
// времени: без них, уехав на четверг, администратор видит «Корт 1» и не
// знает, чей это четверг.
// ---------- Печать недели ----------
//
// Лист на стойку дублирует экранную неделю: при молчащем интернете или
// севшем телефоне администратор смотрит в бумагу. Поэтому это та же
// сетка, что на экране, — тем же buildWeekGrid, а не отдельная вёрстка:
// вторая вёрстка однажды разошлась бы с экраном в мелочи, а спорить,
// где правда, у стойки некогда. Мелкие брони остаются без подписи, как и
// на экране.
//
// Выбранные дни целиком ложатся на один лист A4 альбомом. Данные — те,
// что неделя уже загрузила: отдельного запроса нет.

// Сколько дней влезает на лист: больше семи колонок-пар сетка на A4
// не читается.
const PRINT_MAX_DAYS = 7;

// Выбор дней — отрезком в мини-календаре: нажали первый день, нажали
// последний. Прежние кнопки-дни по одному заказчик забраковал: неясно,
// что выбрано, и нельзя взять дни через границу недели — «со среды по
// вторник» кнопками показанной недели не собрать.
function openWeekPrint(dates) {
  // Понедельник той недели, что на экране, — от него считаются быстрые
  // кнопки: «будни» — это пн–пт, а не пять дней от открытой даты.
  const monday = addDays(dates[0], -((weekday(dates[0]) + 6) % 7));
  const range = { from: dates[0], to: dates[dates.length - 1], waitingEnd: false };
  let month = dates[0].slice(0, 7);

  const body = el('div');
  body.innerHTML = '<h3>Распечатать график</h3>'
    + '<div class="m-sub">Нажмите первый день и последний — до ' + PRINT_MAX_DAYS
    + ' дней подряд. Всё выбранное ляжет на один лист A4 так же, как видно на экране.</div>';

  const quick = el('div', 'acts');
  const preset = (a, b) => { range.from = a; range.to = b; range.waitingEnd = false; month = a.slice(0, 7); paint(); };
  quick.appendChild(btn('Эта неделя', 'btn sm sec', () => preset(monday, addDays(monday, 6))));
  quick.appendChild(btn('Будни', 'btn sm sec', () => preset(monday, addDays(monday, 4))));
  quick.appendChild(btn('Выходные', 'btn sm sec', () => preset(addDays(monday, 5), addDays(monday, 6))));
  body.appendChild(quick);

  const cal = el('div', 'mcal');
  body.appendChild(cal);
  const summary = el('div', 'mcal-sum');
  body.appendChild(summary);

  const span = () => Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400000) + 1;

  const pick = (d) => {
    if (!range.waitingEnd) {
      range.from = d; range.to = d; range.waitingEnd = true;
    } else {
      let a = range.from, b = d;
      if (b < a) { const t = a; a = b; b = t; }
      // Длиннее семи дней не принимаем, а обрезаем от первого нажатия:
      // отказ с сообщением заставил бы кликать заново, хотя намерение
      // понятно — «с этого дня и дальше».
      if (Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1 > PRINT_MAX_DAYS) {
        if (d < range.from) { a = addDays(range.from, -(PRINT_MAX_DAYS - 1)); b = range.from; }
        else { a = range.from; b = addDays(range.from, PRINT_MAX_DAYS - 1); }
        toast('Не больше ' + PRINT_MAX_DAYS + ' дней на лист — взял первые семь');
      }
      range.from = a; range.to = b; range.waitingEnd = false;
    }
    paint();
  };

  function paint() {
    cal.innerHTML = '';
    const [y, m] = month.split('-').map(Number);
    const head = el('div', 'mcal-head');
    const shift = (delta) => {
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      month = d.toISOString().slice(0, 7);
      paint();
    };
    head.appendChild(btn('‹', 'nav-btn', () => shift(-1)));
    head.appendChild(txt('div', 'mcal-title', MONTHS_NOM[m - 1] + ' ' + y));
    head.appendChild(btn('›', 'nav-btn', () => shift(1)));
    cal.appendChild(head);

    const gridBox = el('div', 'mcal-grid');
    WD_ORDER.forEach(i => gridBox.appendChild(txt('div', 'mcal-wd', WD_SHORT[i])));
    const first = month + '-01';
    const lead = (weekday(first) + 6) % 7;
    const start = addDays(first, -lead);
    for (let i = 0; i < 42; i++) {
      const d = addDays(start, i);
      if (i >= 35 && d.slice(0, 7) !== month) break;
      const inRange = d >= range.from && d <= range.to;
      const cls = 'mcal-day'
        + (d.slice(0, 7) !== month ? ' out' : '')
        + (inRange ? ' in' : '')
        + (d === range.from || d === range.to ? ' edge' : '')
        + (d === todayIso() ? ' today' : '');
      const b = btn(String(Number(d.slice(8))), cls, () => pick(d));
      gridBox.appendChild(b);
    }
    cal.appendChild(gridBox);

    summary.textContent = range.waitingEnd
      ? 'Начало — ' + WD_SHORT[weekday(range.from)] + ', ' + shortDate(range.from) + '. Теперь нажмите последний день.'
      : 'Выбрано: ' + WD_SHORT[weekday(range.from)] + ', ' + shortDate(range.from)
        + (span() > 1 ? ' — ' + WD_SHORT[weekday(range.to)] + ', ' + shortDate(range.to) : '')
        + ' · ' + span() + ' ' + (span() === 1 ? 'день' : span() < 5 ? 'дня' : 'дней');
  }
  paint();

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Печать', 'btn', async () => {
    const chosen = [];
    for (let i = 0; i < span(); i++) chosen.push(addDays(range.from, i));
    closeModal();
    // Брони выбранных дней читаем заново одним запросом: отрезок мог
    // выйти за открытую неделю, а у тех дней в панели броней нет вовсе —
    // пустая клетка на бумаге выглядела бы свободным кортом. Заодно лист
    // печатается со свежими данными, а не с тем, что загружено час назад.
    try {
      const fresh = await api('adminWeek', { from: chosen[0], days: chosen.length });
      Object.keys(fresh.days || {}).forEach(d => { db.bookings[d] = fresh.days[d]; });
    } catch (e) {
      toast('Не удалось прочитать брони этих дней — лист не напечатан', 5000);
      return;
    }
    printWeek(chosen);
  }));
  body.appendChild(acts);
  showModal(body);
}

// Альбом недели снимается по `afterprint`, но не каждый браузер его
// присылает, если окно печати закрыли. Лист тренировки перед печатью
// убирает остаток сам — иначе он вышел бы альбомом.
//
// Правило вставляется в собственный лист панели, а не отдельным тегом:
// политика безопасности запрещает встроенные стили, а правка листа через
// CSSOM под запрет не попадает.
let printOrientationRule = null;

function pageSheet() {
  return [...document.styleSheets].find(s => s.href && /\/css\/admin\.css(\?|$)/.test(s.href)) || null;
}

function dropPrintOrientation() {
  const sheet = pageSheet();
  if (sheet && printOrientationRule) {
    const i = [...sheet.cssRules].indexOf(printOrientationRule);
    if (i >= 0) sheet.deleteRule(i);
  }
  printOrientationRule = null;
}

function printWeek(dates) {
  const grid = buildWeekGrid(dates);
  const cfg = db.config;
  const rows = (timeToMinutes(cfg.closeTime) - timeToMinutes(cfg.openTime)) / cfg.slotStep;
  // Высота строки считается от их числа: часы у клуба сезонные, и лист
  // обязан влезть и в летние 22 часа, и в зимние. 165 мм — высота A4
  // альбомом без полей, шапки листа и двух строк заголовков сетки.
  grid.style.gridTemplateRows = 'auto auto repeat(' + rows + ', ' + (165 / rows).toFixed(2) + 'mm)';
  // На экране колонка не уже 74 пикселей и лента листается вбок; на
  // бумаге листать некуда — колонки делят ширину поровну.
  grid.style.gridTemplateColumns = '9mm repeat(' + dates.length * db.courts.length + ', minmax(0, 1fr))';
  // «Сегодня» и «Завтра» в шапке верны только в день печати, а лист
  // висит у стойки неделю — на бумаге день недели и число.
  grid.querySelectorAll('.g-day:not(.corner)').forEach((h, i) => {
    h.textContent = WD_SHORT[weekday(dates[i])] + ', ' + shortDate(dates[i]);
    h.classList.remove('today');
  });

  const range = dates.length === 1 ? longDate(dates[0])
    : shortDate(dates[0]) + ' — ' + shortDate(dates[dates.length - 1]);
  const area = document.getElementById('printArea');
  area.innerHTML = '';
  const sheet = el('div', 'pr-week');
  sheet.innerHTML = '<div class="pr-head"><h2>График кортов · ' + escapeHtml(range) + '</h2>'
    // Время печати на листе обязательно: бумага устаревает с первой же
    // новой бронью, и у стойки надо понимать, насколько ей верить.
    + '<div class="pr-sub">Напечатано ' + escapeHtml(shortDateTime(new Date().toISOString()))
    + '. Брони после этого момента здесь не видны.</div></div>';
  sheet.appendChild(grid);
  area.appendChild(sheet);

  setPrintLandscape();
  window.print();
}

// Альбом — только на время этой печати. Раньше стояла именованная
// страница (`@page week-sheet`), но браузер начинает такую с нового
// листа: первый, обычный книжный, выходил пустым, и в окне печати
// значилось «Книжная».
function setPrintLandscape() {
  dropPrintOrientation();
  const css = pageSheet();
  if (css) {
    const i = css.insertRule('@page { size: A4 landscape; margin: 8mm; }', css.cssRules.length);
    printOrientationRule = css.cssRules[i];
  }
  window.addEventListener('afterprint', dropPrintOrientation, { once: true });
}

function buildWeekGrid(dates) {
  const cfg = db.config;
  const step = cfg.slotStep;
  const open = timeToMinutes(cfg.openTime);
  const close = timeToMinutes(cfg.closeTime);
  const rows = (close - open) / step;
  const courts = db.courts;

  const grid = el('div', 'grid week');
  grid.style.gridTemplateColumns = '52px repeat(' + dates.length * courts.length + ', minmax(74px, 1fr))';
  grid.style.gridTemplateRows = 'auto auto repeat(' + rows + ', 26px)';

  const corner = el('div', 'g-day corner'); corner.style.gridArea = '1 / 1'; grid.appendChild(corner);
  const corner2 = el('div', 'g-head corner'); corner2.style.gridArea = '2 / 1'; grid.appendChild(corner2);

  dates.forEach((date, di) => {
    const head = el('div', 'g-day' + (date === todayIso() ? ' today' : ''));
    head.style.gridArea = '1 / ' + (2 + di * courts.length) + ' / span 1 / span ' + courts.length;
    head.textContent = shortDayLabel(date);
    grid.appendChild(head);

    courts.forEach((c, ci) => {
      const h = el('div', 'g-head' + (di > 0 && ci === 0 ? ' day-edge' : ''));
      h.style.gridArea = '2 / ' + (2 + di * courts.length + ci);
      h.textContent = c.name;
      grid.appendChild(h);
    });
  });

  for (let r = 0; r < rows; r++) {
    const min = open + r * step;
    const t = el('div', 'g-time' + (min % 60 === 0 ? ' hour' : ''));
    t.style.gridArea = (r + 3) + ' / 1';
    t.textContent = min % 60 === 0 ? fmtTime(minutesToTime(min)) : '';
    grid.appendChild(t);
  }

  dates.forEach((date, di) => {
    const blocks = dayBlocks(date);
    const taken = {};
    courts.forEach(c => { taken[c.id] = new Array(rows).fill(false); });

    blocks.forEach(b => {
      const from = Math.max(0, (timeToMinutes(b.start) - open) / step);
      const to = Math.min(rows, (timeToMinutes(b.end) - open) / step);
      const colIdx = courts.findIndex(c => c.id === b.courtId);
      if (colIdx === -1 || to <= from) return;
      for (let r = from; r < to; r++) taken[b.courtId][r] = true;

      const div = el('div', 'blk ' + b.kind + (b.kind === 'series' && b.color ? ' c-' + b.color : '')
        + (di > 0 && colIdx === 0 ? ' day-edge' : ''));
      div.style.gridArea = (from + 3) + ' / ' + (2 + di * courts.length + colIdx) + ' / span ' + (to - from);
      // В недельной клетке помещается одна строка: время занимает её
      // целиком, а имя дописывается только у окон от полутора часов.
      div.innerHTML = '<div class="b-t">' + escapeHtml(fmtRange(b.start, b.end))
        + (unpaidDebt(b, date) ? ' <b>₽</b>' : '') + (courtLocked(b) ? ' ' + LOCK_MARK : '')
        + (gapExceptionOf(b) ? ' ' + GAP_MARK : '') + (nightExceptionOf(b) ? ' ' + NIGHT_MARK : '') + '</div>'
        + ((to - from) >= 3 ? '<div class="b-n">' + escapeHtml(b.clientName) + '</div>' : '');
      div.title = fmtRange(b.start, b.end) + ' · ' + b.clientName
        + (courtLocked(b) ? ' · корт выбран клиентом' : '')
        + (gapExceptionOf(b) ? ' · исключение: рядом пустые полчаса' : '')
        + (nightExceptionOf(b) ? ' · записано после срока записи на ночь' : '');
      div.addEventListener('click', () => openBlock(b));
      makeDraggable(div, b, { grid, dates });
      grid.appendChild(div);
    });

    courts.forEach((c, colIdx) => {
      for (let r = 0; r < rows; r++) {
        if (taken[c.id][r]) continue;
        const min = open + r * step;
        const past = isPast(date, minutesToTime(min));
        const cell = el('div', 'g-free' + (past ? ' past' : '') + (di > 0 && colIdx === 0 ? ' day-edge' : ''));
        cell.style.gridArea = (r + 3) + ' / ' + (2 + di * courts.length + colIdx);
        if (!past) cell.addEventListener('click', () => openNewBooking(date, c.id, minutesToTime(min)));
        grid.appendChild(cell);
      }
    });
  });

  return grid;
}

function buildDayGrid(date, blocks) {
  const cfg = db.config;
  const step = cfg.slotStep;
  const open = timeToMinutes(cfg.openTime);
  const close = timeToMinutes(cfg.closeTime);
  const rows = (close - open) / step;

  const grid = el('div', 'grid');
  grid.style.gridTemplateColumns = '58px repeat(' + db.courts.length + ', minmax(0, 1fr))';
  grid.style.gridTemplateRows = 'auto repeat(' + rows + ', 32px)';

  const corner = el('div', 'g-head'); corner.style.gridArea = '1 / 1'; grid.appendChild(corner);
  db.courts.forEach((c, i) => {
    const h = el('div', 'g-head');
    h.style.gridArea = '1 / ' + (i + 2);
    h.textContent = c.name;
    grid.appendChild(h);
  });

  for (let r = 0; r < rows; r++) {
    const min = open + r * step;
    const t = el('div', 'g-time' + (min % 60 === 0 ? ' hour' : ''));
    t.style.gridArea = (r + 2) + ' / 1';
    t.textContent = min % 60 === 0 ? fmtTime(minutesToTime(min)) : '';
    grid.appendChild(t);
  }

  // Занятые клетки помечаем, чтобы не рисовать под блоками кликабельный фон
  const taken = {};
  db.courts.forEach(c => { taken[c.id] = new Array(rows).fill(false); });

  blocks.forEach(b => {
    const from = Math.max(0, (timeToMinutes(b.start) - open) / step);
    const to = Math.min(rows, (timeToMinutes(b.end) - open) / step);
    const colIdx = db.courts.findIndex(c => c.id === b.courtId);
    if (colIdx === -1 || to <= from) return;
    for (let r = from; r < to; r++) taken[b.courtId][r] = true;

    const div = el('div', 'blk ' + b.kind + (b.kind === 'series' && b.color ? ' c-' + b.color : ''));
    div.style.gridArea = (from + 2) + ' / ' + (colIdx + 2) + ' / span ' + (to - from);
    // Тренировка со штатным тренером помечена в сетке своим значком:
    // цена у неё другая, и у стойки это надо видеть, не открывая бронь.
    const label = b.kind === 'closed' ? '🔒 '
      : (b.kind === 'series' ? '↻ ' : (b.kind === 'pending' ? '⏳ ' : (b.kind === 'openplay' ? '👥 '
        : (b.coaching ? '🏅 ' : ''))));
    div.innerHTML = '<div class="b-t">' + escapeHtml(fmtRange(b.start, b.end))
      // Сыгранная бронь без отметки об оплате — долг: видно прямо в
      // сетке, не открывая карточку. Своя отметка, а не цвет: цвета
      // в сетке уже заняты постоянными бронями.
      + (unpaidDebt(b, date) ? ' <b>₽</b>' : '') + '</div>'
      + '<div class="b-n">' + label + escapeHtml(b.clientName) + (b.groupId ? ' ⇄' : '')
      + (courtLocked(b) ? ' ' + LOCK_MARK : '')
      + (gapExceptionOf(b) ? ' ' + GAP_MARK : '')
      + (nightExceptionOf(b) ? ' ' + NIGHT_MARK : '')
      + (b.kind === 'openplay' && b.openPlay
        ? ' · ' + seatsTakenRaw(b.openPlay) + '/' + b.openPlay.seats
          // Второй состав — со своим названием и своим счётом. Раньше в
          // клетке стоял только первый, и было не видно, что на это
          // время набираются две группы.
          + (b.openPlay.alt ? ' / ' + escapeHtml(b.openPlay.alt.title)
            + ' · ' + seatsTakenRaw(b.openPlay.alt) + '/' + b.openPlay.alt.seats : '')
        : '')
      + '</div>'
      // Имена — только когда окно занимает от полутора часов: в клетке
      // на две строки они вытесняют время и название.
      + (b.kind === 'openplay' && b.openPlay && (to - from) >= 3 && signupNames(b.openPlay)
        ? '<div class="b-x">' + escapeHtml(signupNames(b.openPlay)) + '</div>' : '');
    div.title = [
      courtLocked(b) ? 'Корт выбран клиентом — на соседний без его согласия не переносить' : '',
      gapExceptionOf(b) ? 'Записано исключением: рядом остались пустые полчаса' : '',
      nightExceptionOf(b) ? 'Записано после срока записи на ночь, сторож предупреждён' : '',
    ].filter(Boolean).join('. ');
    div.addEventListener('click', () => openBlock(b));
    makeDraggable(div, b, { grid, dates: [date] });
    grid.appendChild(div);
  });

  db.courts.forEach((c, colIdx) => {
    for (let r = 0; r < rows; r++) {
      if (taken[c.id][r]) continue;
      const min = open + r * step;
      const past = isPast(date, minutesToTime(min));
      const cell = el('div', 'g-free' + (past ? ' past' : ''));
      cell.style.gridArea = (r + 2) + ' / ' + (colIdx + 2);
      if (!past) cell.addEventListener('click', () => openNewBooking(date, c.id, minutesToTime(min)));
      grid.appendChild(cell);
    }
  });

  return grid;
}

// ============================================================
// Карточки: бронь и новая запись
// ============================================================

function openBlock(b) {
  // Закрытие под турнир правится только в карточке турнира: иначе время
  // турнира и время закрытия разъедутся, и не понять, какое настоящее.
  if (b.kind === 'closed' && b.exception && b.exception.tournamentId) {
    state.tab = 'tournaments';
    state.tournamentId = b.exception.tournamentId;
    closeModal();
    reload().catch(() => toast('Не удалось открыть турнир'));
    return null;
  }
  if (b.kind === 'closed') return openException(b.exception);
  if (b.kind === 'series' && !b.booking) return openSeriesOccurrence(b);
  // По тренировке из сетки открываем её состав, а не карточку брони:
  // «клиент» у неё это подпись, звонить там некому.
  if (b.openPlay) return openSessionFromGrid(b);
  openBooking(b.booking || b);
}

function openBooking(b) {
  const finished = isPast(b.date, b.end);
  const body = el('div');
  body.innerHTML = '<h3>' + escapeHtml(fmtRange(b.start, b.end)) + '</h3>'
    + '<div class="m-sub">' + escapeHtml(courtName(b.courtId) + ' · ' + longDate(b.date)) + '</div>';

  // Итог с прокатом, а не только цена корта: администратор называет
  // сумму на стойке, и складывать её в уме он не должен.
  const extras = Array.isArray(b.extras) ? b.extras : [];
  const total = (b.price || 0) + (b.extrasTotal || 0);

  const info = el('div', 'item');
  info.innerHTML = '<div class="t1">' + escapeHtml(b.clientName)
    + (b.coaching ? ' <span class="pill ok">' + escapeHtml(b.coaching.name) + '</span>' : '') + '</div>'
    + '<div class="t2">' + escapeHtml(fmtPhone(b.clientPhone)) + ' · <b>' + money(total) + '</b>'
    + (b.coaching ? ' <span class="pill grey">' + money(b.coaching.pricePerHour) + '/час с кортом</span>' : '')
    + (extras.length ? ' <span class="pill grey">корт ' + money(b.price) + '</span>' : '')
    + ' · ' + statusPill(b.status)
    + (b.groupId ? ' <span class="pill grey">с переходом</span>' : '')
    + (b.courtLocked ? ' <span class="pill wait">' + LOCK_MARK + ' корт выбран клиентом</span>' : '')
    + (b.prepayRequired ? ' <span class="pill bad">предоплата</span>' : '')
    + (b.gapException ? ' <span class="pill wait">' + GAP_MARK + ' исключение</span>' : '')
    + (b.nightException ? ' <span class="pill wait">' + NIGHT_MARK + ' после срока</span>' : '') + '</div>'
    + gapExceptionLine(b)
    + nightExceptionLine(b)
    + (extras.length ? '<div class="t2">🎾 ' + escapeHtml(extras.map(x => x.name + ' ×' + x.qty).join(', '))
      + ' · ' + money(b.extrasTotal) + '</div>' : '')
    + (b.comment ? '<div class="t2">💬 ' + escapeHtml(b.comment) + '</div>' : '')
    + playersLine(b);
  body.appendChild(info);

  if (b.groupId) {
    const mates = groupMates(b);
    const n = el('div', 'empty');
    n.textContent = 'Бронь собрана из двух кортов: ' + mates.map(m => courtName(m.courtId) + ' ' + fmtRange(m.start, m.end)).join(', ')
      + '. Отмена снимает обе части.';
    body.appendChild(n);
  }

  // Поле служит причиной отказа или отмены — она уходит на сервер вместе
  // с действием и остаётся в записи для разбора спорных ситуаций.
  const note = el('label', 'field');
  note.innerHTML = '<span>Причина отмены или отказа</span>';
  const ta = document.createElement('textarea');
  ta.rows = 2; ta.value = '';
  ta.placeholder = 'необязательно';
  note.appendChild(ta);
  body.appendChild(note);

  // Рейтинг клиента — то, ради чего админ и открывает бронь перед
  // звонком: видно не только «2,5», но и из чего оно сложилось.
  if (b.client) {
    const r = el('div', 'empty');
    const parts = [];
    if (b.client.noShowCount) parts.push('неявок ' + b.client.noShowCount);
    if (b.client.lateCancelCount) parts.push('поздних отмен ' + b.client.lateCancelCount);
    if (b.client.completedCount) parts.push('сыграно ' + b.client.completedCount);
    r.textContent = 'Рейтинг ' + String(b.client.rating).replace('.', ',')
      + (parts.length ? ' · ' + parts.join(', ') : '')
      + (b.client.needsPrepay
        ? ' · нужна предоплата'
          + (db.config.rating && db.config.rating.prepayClearAt != null
            ? ' до рейтинга ' + Number(db.config.rating.prepayClearAt).toFixed(1).replace('.', ',') : '')
        : '');
    body.appendChild(r);
  }
  if (b.clientNote) {
    const n = el('div', 'empty');
    n.textContent = 'Заметка: ' + b.clientNote;
    body.appendChild(n);
  }
  if (b.expired) {
    const n = el('div', 'empty');
    n.textContent = 'Заявка просрочена — корт уже вернулся в общий доступ. Подтвердить нельзя.';
    body.appendChild(n);
  }

  // Деньги. Онлайн-кассы нет, платят на месте — значит, единственный
  // след платежа это отметка администратора, и она обязана говорить,
  // кто и когда её поставил: спор «я платил» разбирают по ней.
  if (b.status !== 'cancelled') {
    const payLine = el('div', 'empty');
    if (b.passSpentAt) {
      payLine.textContent = 'Оплачено абонементом — часы списаны ' + shortDateTime(b.passSpentAt) + '.';
    } else if (b.paidAt && b.paidSplit) {
      // Раздельная: за бронь платили несколько человек, каждый своим
      // способом и в своё время. Части — списком, у каждой кто отметил.
      const due = bookingDue(b);
      const parts = [{ via: b.paidVia, sum: b.paidSum, at: b.paidAt, by: b.paidBy }]
        .concat(Array.isArray(b.paidExtra) ? b.paidExtra : []);
      payLine.textContent = 'Оплачено частями: ' + parts.map(p => {
        const by = clientById(p.by);
        return payViaLabel(p.via) + ' ' + money(p.sum) + ' · ' + shortDateTime(p.at)
          + (by ? ' · отметил ' + by.name : '');
      }).join('; ')
        + (due > 0 ? '. Осталось ' + money(due) + ' — бронь висит в «Не оплачено».'
          : due < 0 ? '. Бронь подешевела после оплаты — переплата ' + money(-due) + ': верните или зачтите.' : '.');
    } else if (b.paidAt) {
      const who = clientById(b.paidBy);
      const due = bookingDue(b);
      // Каждая часть оплаты — отдельной строкой со своим способом: вечером
      // кассу сверяют по способам, и «наличными 1800 + переводом 900»
      // не должно слипнуться в одно «оплачено».
      payLine.textContent = 'Оплачено ' + payViaLabel(b.paidVia)
        + (b.paidSum != null ? ' ' + money(b.paidSum) : '')
        + ' · ' + shortDateTime(b.paidAt) + (who ? ' · отметил ' + who.name : '')
        + (Array.isArray(b.paidExtra) ? b.paidExtra : []).map(x => {
          const by = clientById(x.by);
          return '. Доплата ' + payViaLabel(x.via) + ' ' + money(x.sum) + ' · ' + shortDateTime(x.at)
            + (by ? ' · отметил ' + by.name : '');
        }).join('')
        + (due > 0 ? '. Бронь подорожала после оплаты — доплатить ' + money(due) + '.'
          : due < 0 ? '. Бронь подешевела после оплаты — переплата ' + money(-due) + ': верните или зачтите.' : '');
    } else if (b.byPass) {
      payLine.textContent = '🎫 ' + passCoverText(b.byPass)
        + ' Часы спишутся сами после игры — отмечать оплату не нужно.';
    } else {
      payLine.textContent = finished ? 'Оплата не отмечена — бронь висит в списке «Не оплачено».'
        : 'Оплата не отмечена. Отметить можно и заранее — если человек заплатил вперёд.';
    }
    body.appendChild(payLine);

    const pay = el('div', 'acts');
    if (!b.passSpentAt && !b.paidAt) {
      const payButtons = (into) => {
        PAY_VIA.forEach(([via, label]) => {
          into.appendChild(btn('Оплатил ' + label, 'btn sm', () => {
            closeModal();
            act(() => api('adminSetPaid', { date: b.date, bookingId: b.id, via }), 'Отмечено: ' + label);
          }));
        });
        into.appendChild(btn('Разделить оплату', 'btn sm sec', () => openSplitPay(b, bookingDue(b), () => openBooking(b))));
      };
      if (b.byPass) {
        // Человек может сберечь часы и заплатить деньгами. Тогда отметка
        // оплаты, и ночное задание эту игру не тронет. Кнопки спрятаны за
        // одним нажатием: по привычке жать «наличными» здесь нельзя —
        // это и была ошибка, отменявшая списание. Раскрытые — с
        // объяснением и дорогой назад: без него администратор смотрит на
        // кнопки и гадает, надо ли их жать.
        const alt = btn('Клиент платит деньгами, а не абонементом', 'btn sm sec', () => {
          pay.innerHTML = '';
          pay.appendChild(txt('div', 'empty',
            'Только если клиент сам просит заплатить деньгами. Отметите оплату — часы с '
            + 'абонемента за эту игру не спишутся. Обычно ничего нажимать не нужно.'));
          const row = el('div', 'acts');
          payButtons(row);
          row.appendChild(btn('Отмена', 'btn sm sec', () => {
            pay.innerHTML = '';
            pay.appendChild(alt);
          }));
          pay.appendChild(row);
        });
        pay.appendChild(alt);
      } else {
        payButtons(pay);
      }
    } else if (b.paidAt) {
      // Доплата — теми же тремя кнопками: сервер видит, что бронь уже
      // оплачена, и кладёт отметку рядом с первой, на сумму разницы.
      const due = bookingDue(b);
      if (due > 0) {
        PAY_VIA.forEach(([via, label]) => {
          pay.appendChild(btn('Доплатил ' + label, 'btn sm', () => {
            closeModal();
            act(() => api('adminSetPaid', { date: b.date, bookingId: b.id, via }),
              'Доплата ' + money(due) + ' отмечена: ' + label);
          }));
        });
        // Остаток тоже бывает на двоих: «я наличными, он переводом».
        pay.appendChild(btn('Разделить остаток', 'btn sm sec', () => openSplitPay(b, due, () => openBooking(b))));
      }
      // Снимает отметку любой администратор, а не только владелец: на
      // стойке легко промахнуться, а звонок владельцу из-за каждого
      // случайного нажатия — плохая цена за след.
      pay.appendChild(btn('Снять отметку об оплате', 'btn sm sec', () => {
        closeModal();
        act(() => api('adminSetPaid', { date: b.date, bookingId: b.id, paid: false }), 'Отметка снята');
      }));
    }
    if (pay.children.length) body.appendChild(pay);
  }

  const acts = el('div', 'm-acts');

  if (b.status === 'pending') {
    if (!b.expired) {
      acts.appendChild(btn('Подтвердить', 'btn', () => {
        closeModal();
        act(() => api('adminApproveBooking', { date: b.date, bookingId: b.id }), 'Бронь подтверждена');
      }));
    }
    acts.appendChild(btn('Отклонить', 'btn danger', () => {
      closeModal();
      act(() => api('adminRejectBooking', { date: b.date, bookingId: b.id, reason: ta.value }), 'Заявка отклонена');
    }));
  } else if (finished) {
    // Отметку можно переставить, а не только поставить: администратор
    // жмёт эти кнопки на бегу, промахнуться легко. Возврат рейтинга при
    // перестановке считает сервер — здесь только две кнопки.
    const marked = b.status === 'noshow';
    acts.appendChild(btn(marked ? 'Всё-таки пришли' : 'Пришли',
      'btn' + (marked ? ' sec' : ''), () => {
        closeModal();
        if (!marked) { toast('Бронь и так считается состоявшейся'); return; }
        act(() => api('adminUndoNoShow', { date: b.date, bookingId: b.id }), 'Отметка снята, рейтинг возвращён');
      }));
    acts.appendChild(btn(marked ? '✓ Не пришли' : 'Не пришли',
      'btn' + (marked ? ' danger' : ' sec'), () => {
        closeModal();
        if (marked) return;
        act(() => api('adminMarkNoShow', { date: b.date, bookingId: b.id }), 'Отмечена неявка, рейтинг снижен');
      }));
    // «Доиграли лишние полчаса» записывают и после игры — пока часы
    // абонемента за неё не списаны.
    if (!marked && !b.passSpentAt) acts.appendChild(btn('Изменить окончание', 'btn sec', () => openMove(b)));
  } else {
    acts.appendChild(btn('Изменить', 'btn sec', () => openMove(b)));
    acts.appendChild(btn('Отменить бронь', 'btn danger', () => {
      closeModal();
      // Ночная бронь после срока: сторож ждёт её по итогу ночи, и сказать
      // ему об отмене может только тот, кто её снял.
      act(() => api('adminCancelBooking', { date: b.date, bookingId: b.id, reason: ta.value })).then(res => {
        if (!res) return;
        if (res.nightNotice) toast('Бронь отменена. ' + NIGHT_MARK + ' Итог ночи уже разослан — предупредите сторожа', 6000);
        else toast('Бронь отменена');
      });
    }));
  }

  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);

  showModal(body);
}

// Кого клиент позвал в бронь — только для напоминаний, но у стойки
// полезно знать, сколько людей придёт и кто они. Список лежит в первой
// записи группы, а открыть могли вторую.
function playersLine(b) {
  const lead = b.groupId
    ? groupMates(b).slice().sort((x, y) => timeToMinutes(x.start) - timeToMinutes(y.start))[0] || b
    : b;
  const list = Array.isArray(lead.players) ? lead.players : [];
  if (!list.length) return '';
  return '<div class="t2">👥 Позвал(а): ' + escapeHtml(list.map(p => p.name).join(', ')) + '</div>';
}

function groupMates(b) {
  return (db.bookings[b.date] || []).filter(x => x.groupId && x.groupId === b.groupId);
}

// Изменить бронь: время, корт и длительность. Длительность — от получаса:
// минимальная бронь — правило сайта, а здесь продлевают «не успевают
// доиграть» и записывают разминку перед турниром. Раньше длительность не
// менялась вовсе, и всё это было отменой и новой записью.
//
// У начавшейся игры меняется только окончание: сыгранное не переписываем,
// корт посреди игры не меняем. Переноса на другую дату нет: это запись в
// два файла сразу, а атомарной такая пара быть не может.
function openMove(b) {
  const step = db.config.slotStep;
  const parts = (b.groupId ? groupMates(b) : [b]).slice()
    .sort((x, y) => timeToMinutes(x.start) - timeToMinutes(y.start));
  const first = parts[0];
  const last = parts[parts.length - 1];
  const dur0 = timeToMinutes(last.end) - timeToMinutes(first.start);
  const started = isPast(b.date, first.start);

  const body = el('div');
  body.innerHTML = '<h3>' + (started && !first.coaching ? 'Изменить окончание' : 'Изменить бронь') + '</h3><div class="m-sub">'
    + escapeHtml(b.clientName + ' · сейчас ' + fmtRange(first.start, last.end)) + '</div>';

  let selCourt = null;
  let selTime = null;
  if (!started) {
    const wrap = el('div', 'grid2');
    const fCourt = el('label', 'field'); fCourt.innerHTML = '<span>Корт</span>';
    selCourt = document.createElement('select');
    db.courts.forEach(c => selCourt.appendChild(opt(c.id, c.name)));
    selCourt.value = b.courtId; fCourt.appendChild(selCourt);

    const fTime = el('label', 'field'); fTime.innerHTML = '<span>Начало</span>';
    selTime = document.createElement('select');
    // Значение — клубное время («24:30»), подпись — человеческая.
    startTimes().forEach(t => selTime.appendChild(opt(t, fmtTime(t))));
    selTime.value = first.start; fTime.appendChild(selTime);

    wrap.appendChild(fCourt); wrap.appendChild(fTime);
    body.appendChild(wrap);
  }

  // Вид тренировки с тренером — сплит стал индивидуальной, когда второй
  // не пришёл (28.11.2026). Цена — по нынешней ставке из настроек.
  let selKind = null;
  if (first.coaching) {
    const fKind = el('label', 'field'); fKind.innerHTML = '<span>Тренировка</span>';
    selKind = document.createElement('select');
    selKind.appendChild(opt('individual', 'Индивидуальная · ' + money(db.config.coachIndividualPerHour) + '/час'));
    selKind.appendChild(opt('split', 'Сплит · ' + money(db.config.coachSplitPerHour) + '/час'));
    selKind.value = first.coaching.kind;
    fKind.appendChild(selKind); body.appendChild(fKind);
  }

  // Длительность — с часом окончания в подписи: у стойки думают «до
  // скольки», а не «сколько».
  const fDur = el('label', 'field'); fDur.innerHTML = '<span>Длительность</span>';
  const selDur = document.createElement('select');
  fDur.appendChild(selDur); body.appendChild(fDur);
  // У начавшейся брони с переходом сыгранный отрезок на другом корте не
  // трогаем: конец можно двигать только внутри последнего отрезка и дальше.
  const minDur = started && parts.length > 1
    ? timeToMinutes(last.start) - timeToMinutes(first.start) + step : step;
  function fillDurations() {
    const start = selTime ? selTime.value : first.start;
    const keep = Number(selDur.value) || dur0;
    const max = Math.min(db.config.adminMaxBookingMinutes, timeToMinutes(db.config.closeTime) - timeToMinutes(start));
    selDur.innerHTML = '';
    for (let m = minDur; m <= max; m += step) {
      selDur.appendChild(opt(m, hoursText(m) + ' · до ' + fmtTime(minutesToTime(timeToMinutes(start) + m))));
    }
    selDur.value = String(keep);
    if (!selDur.value && selDur.options.length) selDur.selectedIndex = selDur.options.length - 1;
  }
  fillDurations();
  if (selTime) selTime.addEventListener('change', fillDurations);

  const hint = el('div', 'empty');
  hint.textContent = (started
    ? 'Игра уже началась — меняется только окончание' + (selKind ? ' и вид тренировки' : '')
      + ', начало и корт прежние. '
    : 'Внутри дня. На другую дату — отмените и запишите заново. ')
    + 'Цена пересчитается; если бронь уже оплачена и стала дороже — появится доплата. '
    + 'Освободившееся время уйдёт в очередь ожидания.';
  body.appendChild(hint);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Сохранить', 'btn', () => {
    const toCourt = selCourt ? Number(selCourt.value) : first.courtId;
    const payload = {
      date: b.date, bookingId: first.id,
      start: selTime ? selTime.value : first.start,
      courtId: toCourt, exactCourt: true,
      durationMinutes: Number(selDur.value),
    };
    if (selKind) payload.coachingKind = selKind.value;
    closeModal();
    const go = () => moveAndWarn(payload, started && Number(selDur.value) !== dur0 ? 'Окончание изменено' : 'Сохранено');
    if (started) go();
    else confirmCourtChange(b, toCourt, go);
  }));
  acts.appendChild(btn('Назад', 'btn sec', () => openBooking(b)));
  body.appendChild(acts);

  showModal(body);
}

function openNewBooking(date, courtId, start) {
  const body = el('div');
  body.innerHTML = '<h3>Записать на корт</h3><div class="m-sub">'
    + escapeHtml(courtName(courtId) + ' · ' + longDate(date) + ' · с ' + fmtTime(start)) + '</div>';

  const fDur = el('label', 'field'); fDur.innerHTML = '<span>Длительность</span>';
  const selDur = document.createElement('select');
  // До потолка администратора, а не до четырёх часов, как раньше: сайт
  // долгую бронь не принимает и отправляет её сюда, по звонку. Дольше
  // закрытия список не тянем — такую всё равно не записать.
  const durMax = Math.min(db.config.adminMaxBookingMinutes,
    timeToMinutes(db.config.closeTime) - timeToMinutes(start));
  // От получаса, а не от минимальной брони сайта: разминка перед
  // турниром и продление «не успели доиграть» — полчаса.
  for (let m = db.config.slotStep; m <= durMax; m += db.config.slotStep) {
    selDur.appendChild(opt(m, hoursText(m)));
  }
  // Ни одна длительность до закрытия не влезает — оставляем минимальную,
  // и кнопка скажет «не помещается», а не отправит пустое.
  if (!selDur.options.length) selDur.appendChild(opt(db.config.minBookingMinutes, hoursText(db.config.minBookingMinutes)));
  selDur.value = '60';
  if (!selDur.value) selDur.selectedIndex = 0;
  fDur.appendChild(selDur); body.appendChild(fDur);

  // Поиск, а не список всех клиентов: в выпадающем списке на три сотни
  // человек нужного не найти, а однофамильцев в нём не различить вовсе.
  // Ищет сервер — и по имени, и по цифрам телефона.
  const guest = el('div');
  const who = clientPicker(body, null, {
    label: 'Клиент',
    placeholder: 'Имя или телефон — пусто значит «с улицы»',
    onChange: (id) => { guest.hidden = !!id; },
    // Никого не нашли — значит, человек новый, и набранное в поиске
    // пригодится ниже: номер в «Телефон», имя в «Имя». Иначе его
    // приходилось набирать второй раз. Чужой ввод не затираем.
    onEmpty: (query) => {
      const letters = /[a-zа-яё]/i.test(query);
      if (letters) {
        if (names.typed() && names.typed() !== autoFilled.name) return '';
        names.fill(query);
        autoFilled.name = names.typed();
        return 'Никого не нашлось — имя перенесено ниже, добавьте телефон';
      }
      if (inpPhone.value.trim() && inpPhone.value !== autoFilled.phone) return '';
      inpPhone.value = formatPhoneInput(query);
      autoFilled.phone = inpPhone.value;
      return 'Никого не нашлось — номер перенесён ниже, впишите имя';
    },
  });
  const autoFilled = { name: '', phone: '' };

  const names = nameFieldsInto(guest, '', '');
  const fPhone = el('label', 'field'); fPhone.innerHTML = '<span>Телефон</span>';
  const inpPhone = document.createElement('input');
  attachPhoneMask(inpPhone);
  fPhone.appendChild(inpPhone);
  guest.appendChild(fPhone);
  body.appendChild(guest);

  // Тренировка со штатным тренером. Цена у неё за час и уже вместе с
  // кортом, поэтому аренду она не дополняет, а заменяет. Заводится
  // только отсюда: тренер должен быть в центре в это время, и решает это
  // администратор, а не сетка на сайте.
  const fCoach = el('label', 'field'); fCoach.innerHTML = '<span>С тренером</span>';
  const selCoach = document.createElement('select');
  selCoach.appendChild(opt('', 'Нет — обычная аренда корта'));
  selCoach.appendChild(opt('individual', 'Индивидуальная · ' + money(db.config.coachIndividualPerHour) + '/час'));
  selCoach.appendChild(opt('split', 'Сплит · ' + money(db.config.coachSplitPerHour) + '/час'));
  fCoach.appendChild(selCoach); body.appendChild(fCoach);

  // Инвентарь напрокат — тот же, что клиент берёт на сайте. Сумму
  // пересчитает сервер по своим ценам, здесь только прикидка.
  const inventory = db.config.inventory || [];
  const invSel = {};
  if (inventory.length) {
    const inv = el('div', 'inv-row');
    inventory.forEach(item => {
      const f = el('label', 'field');
      f.appendChild(txt('span', '', item.name + ' · ' + money(item.pricePerHour) + '/час'));
      const s = document.createElement('select');
      for (let q = 0; q <= item.max; q++) s.appendChild(opt(q, q ? String(q) : 'не нужно'));
      s.addEventListener('change', () => updPrice());
      invSel[item.id] = s;
      f.appendChild(s);
      inv.appendChild(f);
    });
    body.appendChild(inv);
  }
  const extrasPicked = () => inventory
    .map(item => ({ item, qty: Number(invSel[item.id].value) }))
    .filter(x => x.qty > 0);

  const fComment = el('label', 'field'); fComment.innerHTML = '<span>Комментарий к брони</span>';
  const inpComment = document.createElement('input');
  inpComment.maxLength = 500;
  inpComment.placeholder = 'необязательно — всё, чему нет своего поля';
  fComment.appendChild(inpComment); body.appendChild(fComment);

  const price = el('div', 'empty');
  const rateNow = () => (selCoach.value === 'individual' ? db.config.coachIndividualPerHour
    : selCoach.value === 'split' ? db.config.coachSplitPerHour
      : db.config.pricePerHour);
  function updPrice() {
    const hours = Number(selDur.value) / 60;
    const court = hours * rateNow();
    const extras = extrasPicked().reduce((s, x) => s + Math.round(x.qty * hours * x.item.pricePerHour), 0);
    price.textContent = 'К оплате: ' + money(court + extras)
      + (extras ? ' · из них аренда ' + money(extras) : '')
      + (selCoach.value ? ' · тренировка вместе с кортом' : '');
  }
  selDur.addEventListener('change', updPrice);
  selCoach.addEventListener('change', updPrice);
  updPrice();
  body.appendChild(price);

  // По умолчанию запись идёт как у клиента на сайте: с корта, по
  // которому нажали, а не помещается — с переходом на соседний. Раньше
  // панель всегда слала «только этот корт», и время, которое клиент
  // занимал с переходом сам, администратору отвечало «занято».
  const exact = { on: false };
  body.appendChild(check('Только ' + courtName(courtId), false, v => { exact.on = v; refreshPlan(); },
    'Клиент просит именно этот корт. Переходов не будет, отметка видна в сетке, '
    + 'и такую бронь не предложат переложить на соседний.'));

  // Прикидка сервера: ляжет ли бронь на один корт и можно ли убрать
  // переход, переставив одну чужую бронь. Считает сервер — занятость
  // серий и закрытий повторять здесь незачем.
  const planBox = el('div');
  body.appendChild(planBox);
  const repackPick = { option: null, on: false };
  const gapPick = { needed: false, on: false };
  const nightPick = { needed: false, on: false };
  let planFits = true;
  let planSeq = 0;

  function refreshPlan() {
    const dur = Number(selDur.value);
    const seq = ++planSeq;
    planBox.innerHTML = '';
    repackPick.option = null; repackPick.on = false;
    gapPick.needed = false; gapPick.on = false;
    nightPick.needed = false; nightPick.on = false;
    planFits = true;
    if (timeToMinutes(start) + dur > timeToMinutes(db.config.closeTime)) return;
    planBox.appendChild(txt('div', 'empty', 'Проверяю корты…'));
    api('adminCreateBooking', {
      date, start, durationMinutes: dur, courtId, exactCourt: exact.on, preview: true,
    }).then(res => {
      if (seq !== planSeq) return;
      planBox.innerHTML = '';
      const plan = res.plan;
      planFits = !!plan;
      if (plan && plan.switches === 0) {
        planBox.appendChild(txt('div', 'empty', 'Всё время на корте «' + courtName(plan.segments[0].courtId) + '».'
          // Нажали на один корт, а бронь встаёт на другой — без причины
          // это выглядит ошибкой панели.
          + (res.courtSwapped ? ' На «' + courtName(courtId) + '» после неё остались бы пустые полчаса. '
            + 'Клиенту нужен именно «' + courtName(courtId) + '» — отметьте «Только ' + courtName(courtId) + '».' : '')));
      } else if (plan) {
        const sw = plan.segments[1];
        const warn = el('div', 'item');
        warn.innerHTML = '<div class="t1">⇄ С переходом в ' + escapeHtml(fmtTime(sw.start)) + '</div>'
          + '<div class="t2">' + escapeHtml(plan.segments.map(s => courtName(s.courtId) + ' '
            + fmtRange(s.start, s.end)).join(', ')) + '. Предупредите клиента.</div>';
        planBox.appendChild(warn);
      } else {
        planBox.appendChild(txt('div', 'empty', exact.on
          ? 'На этом корте время занято. Снимите отметку — может, поместится с переходом.'
          : 'Не помещается ни на один корт, даже с переходом.'));
      }

      // Пустые полчаса: говорим сейчас, пока клиент на линии, и сразу —
      // что предложить взамен. Раньше срока клиентам система такое время
      // не даёт, и администратору — только осознанным исключением:
      // клиенту говорят «система не позволяет», а галочка — для редкого
      // случая, когда иначе нельзя.
      if (plan && res.gaps && res.gaps.length) {
        const warn = el('div', 'item');
        const alt = res.cleanStarts || [];
        const where = res.gaps.map(g => courtName(g.courtId) + ' ' + fmtRange(g.start, g.end)).join(', ');
        const offer = alt.length ? ' Без окна — с ' + alt.map(fmtTime).join(' или с ') + '.' : '';
        warn.innerHTML = '<div class="t1">' + GAP_MARK + ' Останется пустым: ' + escapeHtml(where) + '</div>'
          + '<div class="t2">' + escapeHtml(res.gapBlocked
            ? 'Клиентам система это время сейчас не даёт' + (res.opensAt ? ' — откроется ' + shortDateTime(res.opensAt) : '')
              + '. Так и скажите: «система не позволяет записать на это время».' + offer
            : (res.gapUnavoidable
              ? 'Здесь окна не избежать: свободного на полчаса больше, чем нужно. Записать можно.'
              : 'До игры меньше ' + hoursText((db.config.gapOpenHours || 0) * 60)
                + ' — такое время уже открыто для всех.') + offer) + '</div>';
        planBox.appendChild(warn);
        if (res.gapBlocked) {
          gapPick.needed = true;
          planBox.appendChild(check('Исключение — записать с пустыми полчаса', false, v => { gapPick.on = v; },
            'Только в исключительном случае. В брони останется отметка ' + GAP_MARK + ' с вашим именем и временем.'));
        }
      }

      // Ночь после срока: итог уже у смены и владельца, и сторож ждёт
      // только тех, кто в нём. Записать можно — но сначала позвонить ему.
      if (res.nightClosed) {
        nightPick.needed = true;
        const warn = el('div', 'item');
        warn.innerHTML = '<div class="t1">' + NIGHT_MARK + ' Запись на эту ночь уже закрыта</div>'
          + '<div class="t2">' + escapeHtml('Итог ночи разослан, и сторож ждёт только тех, кто в нём. Клиентам сайт '
            + 'это время уже не даёт. Записываете — предупредите сторожа сами.') + '</div>';
        planBox.appendChild(warn);
        planBox.appendChild(check('Сторож предупреждён', false, v => { nightPick.on = v; },
          'В брони останется отметка ' + NIGHT_MARK + ' с вашим именем и временем.'));
      }

      const rp = res.repack;
      if (!rp) return;
      repackPick.option = rp;
      const m = rp.move;
      const whom = m.kind === 'series' ? '«' + m.title + '» (постоянная, только на этот день)' : m.title;
      planBox.appendChild(check(plan ? 'Убрать переход' : 'Освободить место перекладкой', false,
        v => { repackPick.on = v; },
        'Переставить ' + whom + ' ' + fmtRange(m.start, m.end) + ' с корта «' + courtName(m.fromCourtId)
        + '» на «' + courtName(m.toCourtId) + '» — время то же. Тогда новая бронь целиком встанет на «'
        + courtName(rp.courtId) + '». '
        + (m.notifies ? 'Клиенту придёт сообщение в Telegram.'
          : (m.phone ? 'Telegram у клиента нет — позвоните: ' + fmtPhone(m.phone) + '.' : 'Клиента в системе нет — предупредите сами.'))));
    }).catch(() => {
      if (seq !== planSeq) return;
      planBox.innerHTML = '';
    });
  }
  selDur.addEventListener('change', refreshPlan);
  refreshPlan();

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Записать', 'btn', () => {
    const dur = Number(selDur.value);
    const end = minutesToTime(timeToMinutes(start) + dur);
    if (timeToMinutes(end) > timeToMinutes(db.config.closeTime)) return toast('Не помещается до закрытия');
    if (!who.id && !names.first.value.trim()) return toast('Найдите клиента или впишите имя');
    const useRepack = repackPick.on && repackPick.option;
    if (!planFits && !useRepack) {
      return toast(repackPick.option ? 'Без перекладки не помещается — отметьте её или выберите другое время'
        : 'Это время занято', 3600);
    }
    // Перекладка двигает соседей, и окно после неё другое — сервер его
    // там не проверяет, поэтому и галочку не требуем.
    if (gapPick.needed && !gapPick.on && !useRepack) {
      return toast('Система не даёт это время — останутся пустые полчаса. Предложите соседнее '
        + 'или отметьте «Исключение», если иначе нельзя.', 5000);
    }
    if (nightPick.needed && !nightPick.on) {
      return toast(NIGHT_MARK + ' Запись на ночь закрыта: сначала предупредите сторожа и отметьте '
        + '«Сторож предупреждён».', 5000);
    }

    // Занятость корта проверяет сервер ещё раз, уже на свежих данных:
    // между открытием окна и нажатием кнопки время могли занять.
    closeModal();
    // Записанный «с улицы» получает карточку: совпал телефон — берётся
    // существующая, не совпал — заводится новая. Говорим об этом вслух,
    // иначе база растёт молча.
    act(() => api('adminCreateBooking', {
      date, start, durationMinutes: dur, courtId, exactCourt: exact.on,
      repack: useRepack ? { courtId: useRepack.courtId, move: useRepack.move } : undefined,
      gapException: gapPick.on || undefined,
      nightException: nightPick.on || undefined,
      coaching: selCoach.value || undefined,
      extras: extrasPicked().map(x => ({ id: x.item.id, qty: x.qty })),
      comment: inpComment.value.trim() || undefined,
      clientId: who.id || undefined,
      clientFirstName: who.id ? undefined : names.first.value.trim(),
      clientLastName: who.id ? undefined : names.last.value.trim(),
      clientPhone: who.id ? undefined : inpPhone.value.trim(),
    })).then(res => {
      if (!res) return;
      toast(res.clientCreated
        ? 'Записано · заведена карточка: ' + res.clientName
        : (who.id ? 'Записано' : 'Записано · клиент найден: ' + res.clientName), 3200);
      // Номер совпал с уже заведённой учёткой, в которую с сайта ни разу
      // не входили. Обычно это тот же человек, но бывает и застолблённый
      // чужой номер — сверьте с тем, кто перед вами, и при сомнении
      // скажите владельцу.
      if (res.existingUnconfirmed) {
        toast('⚠️ На этот номер уже есть неподтверждённая регистрация с сайта. '
          + 'Если это не тот же человек — скажите владельцу.', 7000);
      }
    });
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);

  showModal(body);
}

function conflicts(date, courtId, start, end, exceptId) {
  return dayBlocks(date).some(b => {
    if (b.courtId !== courtId) return false;
    if (exceptId && b.booking && b.booking.id === exceptId) return false;
    return timeToMinutes(start) < timeToMinutes(b.end) && timeToMinutes(b.start) < timeToMinutes(end);
  });
}

function startTimes() {
  const out = [];
  for (let m = timeToMinutes(db.config.openTime); m < timeToMinutes(db.config.closeTime); m += db.config.slotStep) {
    out.push(minutesToTime(m));
  }
  return out;
}

function openSeriesOccurrence(b) {
  const s = b.series;
  const body = el('div');
  body.innerHTML = '<h3>' + escapeHtml(fmtRange(b.start, b.end)) + '</h3>'
    + '<div class="m-sub">' + escapeHtml(courtName(b.courtId) + ' · ' + longDate(b.date)) + '</div>';

  const info = el('div', 'item');
  info.innerHTML = '<div class="t1">↻ ' + escapeHtml(s.title)
    + (b.moved ? ' <span class="pill wait">поправлено на этот раз</span>' : '')
    + (s.courtLocked ? ' <span class="pill wait">' + LOCK_MARK + ' корт выбран клиентом</span>' : '') + '</div>'
    + '<div class="t2">Постоянная бронь, ' + seriesSchedule(s) + ', обычно '
    + escapeHtml(fmtRange(s.start, s.end) + ' · ' + courtName(s.courtId)) + '. '
    + escapeHtml(fmtPhone((clientById(s.clientId) || {}).phone || '')) + '</div>';
  body.appendChild(info);

  const acts = el('div', 'm-acts');
  // Разовая правка — то, чего не хватало больше всего: группа уехала на
  // соревнования, тренер отпустил на час раньше, время сдвинули на один
  // вечер. Раньше на это была только отмена всей серии.
  acts.appendChild(btn('Изменить это занятие', 'btn', () => openSeriesOccurrenceMove(b)));
  if (b.moved) {
    acts.appendChild(btn('Вернуть обычное время', 'btn sec', () => {
      closeModal();
      act(() => api('adminMoveSeriesOccurrence', { seriesId: s.id, date: b.date, reset: true }),
        'Занятие вернулось к обычному времени');
    }));
  }
  // Снятое занятие освобождает время, которого в сетке обычно не бывает,
  // — и уходит объявлением: сначала тем, кто стоит в очереди, потом в
  // чат центра.
  acts.appendChild(btn('Снять это занятие', 'btn danger', () => {
    closeModal();
    act(() => api('adminSkipSeries', { seriesId: s.id, date: b.date }),
      'Занятие снято, время свободно — объявление уйдёт в чат');
  }));
  acts.appendChild(btn('Записать вместо них', 'btn sec', async () => {
    closeModal();
    const done = await act(() => api('adminSkipSeries', { seriesId: s.id, date: b.date }));
    // Форму открываем только если занятие правда снято: иначе человек
    // заполнил бы бронь на всё ещё занятый корт.
    if (done) openNewBooking(b.date, b.courtId, b.start);
  }));
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Правка одного занятия. Форма та же, что у постоянной брони, но без
// дней недели и дат: меняется ровно эта дата, остальные недели стоят
// как стояли.
function openSeriesOccurrenceMove(b) {
  const s = b.series;
  const body = el('div');
  body.innerHTML = '<h3>Изменить это занятие</h3>'
    + '<div class="m-sub">' + escapeHtml('↻ ' + s.title + ' · ' + longDate(b.date)) + '</div>';

  const court = document.createElement('select');
  db.courts.forEach(c => court.appendChild(opt(String(c.id), c.name)));
  court.value = String(b.courtId);
  wrapField(body, 'Корт', court);

  const start = document.createElement('select');
  startTimes().forEach(t => start.appendChild(opt(t, fmtTime(t))));
  start.value = b.start;
  wrapField(body, 'Начало', start);

  const end = document.createElement('select');
  wrapField(body, 'Окончание', end);
  const fillEnds = (want) => {
    const from = timeToMinutes(start.value) + db.config.slotStep;
    const close = timeToMinutes(db.config.closeTime);
    const keep = want || end.value;
    end.innerHTML = '';
    for (let m = from; m <= close; m += db.config.slotStep) {
      end.appendChild(opt(minutesToTime(m), fmtTime(minutesToTime(m))));
    }
    end.value = keep && timeToMinutes(keep) >= from ? keep
      : minutesToTime(Math.min(from + 60 - db.config.slotStep, close));
  };
  fillEnds(b.end);
  start.addEventListener('change', () => fillEnds());

  body.appendChild(txt('div', 'empty', 'Меняется только это занятие — остальные недели остаются как были. '
    + 'Освободившееся время уйдёт тем, кто стоит в очереди, а потом объявлением в чат центра.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Сохранить', 'btn', () => {
    const toCourt = Number(court.value);
    closeModal();
    confirmCourtChange(b, toCourt, () => act(() => api('adminMoveSeriesOccurrence', {
      seriesId: s.id, date: b.date,
      start: start.value, end: end.value, courtId: toCourt,
    }), 'Занятие изменено'));
  }));
  acts.appendChild(btn('Назад', 'btn sec', () => openSeriesOccurrence(b)));
  body.appendChild(acts);
  showModal(body);
}

function openException(x) {
  const body = el('div');
  body.innerHTML = '<h3>Корт закрыт</h3><div class="m-sub">'
    + escapeHtml(fmtRange(x.start, x.end) + ' · ' + longDate(x.date)) + '</div>'
    + '<div class="item"><div class="t1">' + escapeHtml(x.reason) + '</div></div>';
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Снять закрытие', 'btn danger', () => {
    closeModal();
    act(() => api('adminDeleteException', { id: x.id }), 'Корт снова доступен');
  }));
  acts.appendChild(btn('Изменить', 'btn sec', () => { closeModal(); openExceptionForm(x); }));
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// ============================================================
// Вкладка: Заявки
// ============================================================

// Брони с переходом, у которых переход убирается перекладкой одной чужой
// брони на соседний корт в то же время. Само ничего не перекладывается:
// у переставляемой брони есть живой клиент, и решает администратор.
// Пустой список карточку не рисует — это подсказка, а не работа смены.
function renderRepacks() {
  const list = (db.review && db.review.repacks) || [];
  if (!list.length) return null;
  const card = el('div', 'card');
  card.innerHTML = '<h2>Можно убрать переход <span class="sub">переставив одну бронь на соседний корт</span></h2>';
  list.forEach(x => {
    const m = x.move;
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">⇄ ' + escapeHtml(x.clientName) + ' · ' + escapeHtml(fmtRange(x.start, x.end))
      + ' · ' + escapeHtml(longDate(x.date)) + '</div>'
      + '<div class="t2">Сейчас: ' + escapeHtml(x.segments.map(s => courtName(s.courtId) + ' ' + fmtRange(s.start, s.end)).join(', '))
      + '. Станет: всё время «' + escapeHtml(courtName(x.courtId)) + '».</div>'
      + '<div class="t2">Для этого ' + (m.kind === 'series' ? 'занятие постоянной брони «' + escapeHtml(m.title) + '» (только на этот день)'
        : 'бронь «' + escapeHtml(m.title) + '»') + ' ' + escapeHtml(fmtRange(m.start, m.end))
      + ' переедет с «' + escapeHtml(courtName(m.fromCourtId)) + '» на «' + escapeHtml(courtName(m.toCourtId)) + '», время то же. '
      + (m.notifies ? 'Ему придёт сообщение в Telegram.'
        : '<b>У него нет Telegram — позвоните' + (m.phone ? ' ' + escapeHtml(fmtPhone(m.phone)) : '') + '.</b>') + '</div>';
    const acts = el('div', 'acts');
    acts.appendChild(btn('Переложить', 'btn sm', () =>
      act(() => api('adminRepack', { date: x.date, groupId: x.groupId, courtId: x.courtId, move: m }),
        'Переход убран')));
    const call = m.notifies ? null : callButton(m.phone);
    if (call) acts.appendChild(call);
    acts.appendChild(btn('Открыть день', 'btn sm sec', () => {
      state.date = x.date; state.tab = 'day'; reload();
    }));
    it.appendChild(acts);
    card.appendChild(it);
  });
  card.appendChild(txt('div', 'empty', 'Брони с ' + LOCK_MARK + ' — где корт выбрал клиент — сюда не попадают.'));
  return card;
}

function renderRequests(view) {
  const bookings = pendingBookings();
  const clients = pendingClients();
  const items = db.requests ? db.requests.requests : [];
  const openItems = items.filter(r => r.status === 'new');

  const c1 = el('div', 'card');
  c1.innerHTML = '<h2>Брони на подтверждение <span class="sub">от '
    + hoursText(db.config.approvalFromMinutes) + ' и длиннее</span></h2>';
  if (!bookings.length) c1.appendChild(txt('div', 'empty', 'Ничего не ждёт решения.'));
  bookings.forEach(b => {
    const it = el('div', 'item hl');
    it.innerHTML = '<div class="t1">' + escapeHtml(b.clientName) + ' · ' + escapeHtml(fmtRange(b.start, b.end))
      + (b.expired ? ' <span class="pill grey">просрочена</span>' : '') + '</div>'
      + '<div class="t2">' + escapeHtml(courtName(b.courtId) + ' · ' + longDate(b.date)) + ' · '
      + hoursText(timeToMinutes(b.end) - timeToMinutes(b.start)) + ' · ' + money(b.price)
      + ' · ' + escapeHtml(fmtPhone(b.clientPhone)) + '</div>'
      + (b.expired ? '<div class="t2">Корт уже вернулся в общий доступ — подтвердить нельзя.</div>' : '');
    const acts = el('div', 'acts');
    const call = callButton(b.clientPhone);
    if (call) acts.appendChild(call);
    // Заявка могла протухнуть, пока админ смотрел на список: кнопку
    // «Подтвердить» на отпущенный корт не показываем вовсе.
    if (!b.expired) {
      acts.appendChild(btn('Подтвердить', 'btn sm', () =>
        act(() => api('adminApproveBooking', { date: b.date, bookingId: b.id }), 'Бронь подтверждена')));
    }
    acts.appendChild(btn('Отклонить', 'btn sm danger', () =>
      act(() => api('adminRejectBooking', { date: b.date, bookingId: b.id }), 'Заявка отклонена')));
    acts.appendChild(btn('Открыть день', 'btn sm sec', () => {
      state.date = b.date; state.tab = 'day'; reload();
    }));
    it.appendChild(acts);
    c1.appendChild(it);
  });
  view.appendChild(c1);

  const nightCard = renderNight();
  if (nightCard) view.appendChild(nightCard);

  view.appendChild(renderUnpaid());

  const repackCard = renderRepacks();
  if (repackCard) view.appendChild(repackCard);

  view.appendChild(renderWaitingQueue());

  view.appendChild(renderRecentFeed());

  const c2 = el('div', 'card');
  c2.innerHTML = '<h2>Новые клиенты <span class="sub">подтвердите, если знаете человека</span></h2>';
  if (!clients.length) c2.appendChild(txt('div', 'empty', 'Новых заявок нет.'));
  clients.forEach(cl => {
    const it = el('div', 'item hl');
    it.innerHTML = '<div class="t1">' + escapeHtml(cl.name) + '</div>'
      + '<div class="t2">' + escapeHtml(fmtPhone(cl.phone)) + ' · '
      + (cl.tg ? 'телефон подтверждён Telegram' : '<b>без мессенджера</b> — напоминания не дойдут')
      // Почему человек здесь оказался. Без этой строки владелец
      // подтверждает вслепую: «не состоит в группе» — как раз то, ради
      // чего проверка и заводилась.
      + (cl.awaitingGroup ? ' · <b>не состоит в группе центра</b>' : '') + '</div>';
    // Зарегистрировался тот, кого раньше записали «с улицы» на другой
    // номер, — заметить двойника лучше сейчас, а не через неделю.
    const walkIns = (cl.twins || []).filter(t => t.mergeable);
    walkIns.forEach(t => it.appendChild(txt('div', 't3 twin-line', 'Возможно, это он: заведён «с улицы» '
      + (t.createdAt ? isoDmy(t.createdAt) + ' ' : '') + 'как ' + t.name + ', ' + fmtPhone(t.phone))));
    const acts = el('div', 'acts');
    const call = callButton(cl.phone);
    if (call) acts.appendChild(call);
    walkIns.forEach(t => acts.appendChild(btn('Объединить с «с улицы»', 'btn sm sec', () => openMergeForm(t, cl))));
    acts.appendChild(btn('Подтвердить', 'btn sm', () =>
      act(() => api('verifyClient', { clientId: cl.id }), 'Клиент может бронировать')));
    acts.appendChild(btn('Отклонить', 'btn sm danger', () =>
      act(() => api('blockClient', { clientId: cl.id }), 'Заявка отклонена')));
    it.appendChild(acts);
    c2.appendChild(it);
  });
  view.appendChild(c2);

  // Заявки с витрины. Они же приходят администраторам в Telegram, но
  // сообщение уезжает вверх за полдня — здесь заявка лежит, пока её не
  // закроют.
  const c3 = el('div', 'card');
  c3.innerHTML = '<h2>Заявки с витрины <span class="sub">товары, услуги и брони дольше '
    + escapeHtml(hoursText(db.config.maxBookingMinutes)) + '</span></h2>';
  if (!db.requests) {
    c3.appendChild(txt('div', 'empty', 'Загружаем…'));
  } else if (!items.length) {
    c3.appendChild(txt('div', 'empty', 'Заявок не было.'));
  }

  items.slice(0, openItems.length ? undefined : 10).forEach(r => {
    const it = el('div', 'item' + (r.status === 'new' ? ' hl' : ''));
    // Долгая бронь корт не держит — это просьба собрать время, и видно
    // это должно быть до звонка, а не по ходу разговора.
    const longBooking = r.itemId === 'long-booking';
    it.innerHTML = '<div class="t1">' + (longBooking ? '📅 ' : '') + escapeHtml(r.itemName)
      + (r.optionName ? ' · ' + escapeHtml(r.optionName) : '')
      + (r.answer ? ' · ' + escapeHtml(r.questionName + ': ' + r.answer) : '')
      + (r.status === 'new' ? '' : ' <span class="pill grey">закрыта</span>') + '</div>'
      + '<div class="t2">' + escapeHtml(r.name) + ' · ' + escapeHtml(fmtPhone(r.phone))
      + ' · ' + escapeHtml(shortDateTime(r.createdAt))
      + (r.fromClient ? '' : ' · не заходил в учётку') + '</div>'
      + (r.comment ? '<div class="t2">«' + escapeHtml(r.comment) + '»</div>' : '')
      + (longBooking && r.status === 'new'
        ? '<div class="t2">Корт ещё не забронирован — перезвоните клиенту и забронируйте время в сетке.</div>' : '');

    if (r.status === 'new') {
      const acts = el('div', 'acts');
      const call = callButton(r.phone);
      if (call) acts.appendChild(call);
      acts.appendChild(btn('Ответил', 'btn sm', () =>
        act(() => api('closeRequest', { id: r.id }), 'Заявка закрыта')));
      it.appendChild(acts);
    }

    c3.appendChild(it);
  });
  view.appendChild(c3);
}

// Ночь без администратора — кто играет после конца смены и до её начала
// утром. В срок записи тот же список уходит администраторам и владельцу в
// Telegram (backend/night.js), а здесь он виден и раньше срока — кто уже
// записан, — и тогда, когда Telegram молчит. Сторож в программу не
// смотрит: предупреждает его смена.
function renderNight() {
  const n = db.night;
  if (!n) return null;
  const card = el('div', 'card');
  card.innerHTML = '<h2>' + NIGHT_MARK + ' Ночь <span class="sub">' + escapeHtml(longDate(n.night))
    + ' · без администратора ' + escapeHtml(fmtRange(n.staffTo, n.staffFrom)) + '</span></h2>';
  card.appendChild(txt('div', 'empty', n.closed
    ? 'Запись на ночь закрыта' + (n.sentAt ? ', итог разослан в Telegram ' + shortDateTime(n.sentAt) : '')
      + '. Сторожа предупреждает смена.'
    : 'Запись на ночь с сайта открыта до ' + fmtTime(n.nightCutoff || db.config.nightCutoff)
      + '. Тогда же итог уйдёт администраторам и владельцу в Telegram.'));

  const part = (title, rows) => {
    card.appendChild(txt('div', 't1', title));
    if (!rows.length) { card.appendChild(txt('div', 'empty', 'Никого.')); return; }
    rows.forEach(e => {
      const it = el('div', 'item');
      it.innerHTML = '<div class="t1">' + escapeHtml(fmtRange(e.start, e.end)) + ' · '
        + escapeHtml(e.courts.map(courtName).join(e.together ? ', ' : ' → ')) + '</div>'
        + '<div class="t2">' + (e.series ? '↻ ' : '') + escapeHtml(e.who)
        + (e.phone ? ' · ' + escapeHtml(fmtPhone(e.phone)) : '')
        + (e.pending ? ' · <span class="pill wait">ждёт подтверждения</span>' : '')
        + (e.night ? ' · ' + NIGHT_MARK + ' записано после срока' : '')
        + (e.before ? ' · началась до ' + escapeHtml(fmtTime(n.staffTo)) : '') + '</div>';
      card.appendChild(it);
    });
  };
  if (n.parts.evening) part('Вечер, после ' + fmtTime(n.staffTo), n.evening);
  if (n.parts.morning) part('Утро, до ' + fmtTime(n.staffFrom) + ' · ' + longDate(addDays(n.night, 1)), n.morning);
  return card;
}

// Раздельная оплата: бронь одна, а платят за неё несколько человек —
// кто наличными, кто переводом, кто терминалом. Суммы по способам — в
// три поля, внизу живой счёт «внесено из». «Подтвердить» — только когда
// сошлось с остатком. Меньше — отдельной кнопкой «Записать частично»:
// один заплатил до игры, второй после, третий переведёт вечером, и
// остаток висит в «Не оплачено», пока его не добьют. Больше — никогда:
// перебор у стойки возвращают сразу, а не записывают.
//
// back — куда вернуться по «Назад» (карточка брони); null — просто закрыть.
function openSplitPay(b, due, back) {
  const body = el('div');
  body.innerHTML = '<h3>Раздельная оплата</h3>'
    + '<div class="m-sub">' + escapeHtml((b.clientName || '') + ' · ' + longDate(b.date) + ' · '
      + fmtRange(b.start, b.end) + ' · осталось оплатить ' + money(due)) + '</div>'
    + '<div class="empty">Впишите, сколько принято каждым способом. Двое платят наличными — '
    + 'сложите в одно поле. Не все заплатили сейчас — «Записать частично», остаток '
    + 'добьёте позже.</div>';

  const inputs = {};
  const read = () => PAY_VIA.map(([via]) => ({ via, sum: Math.round(Number(inputs[via].value) || 0) }));
  const got = () => read().reduce((s, p) => s + Math.max(0, p.sum), 0);

  PAY_VIA.forEach(([via, label]) => {
    const row = el('div', 'split-row');
    row.appendChild(txt('span', '', label.charAt(0).toUpperCase() + label.slice(1)));
    const inp = document.createElement('input');
    inp.type = 'number'; inp.inputMode = 'numeric'; inp.min = '0'; inp.step = '50'; inp.placeholder = '0';
    inp.addEventListener('input', update);
    inputs[via] = inp;
    row.appendChild(inp);
    // «Остаток сюда»: трое заплатили наличными, последний — переводом.
    // Считать в уме у стойки — первый источник ошибки в кассе.
    row.appendChild(btn('остаток', 'btn sm sec', () => {
      const others = got() - Math.max(0, Number(inp.value) || 0);
      inp.value = String(Math.max(0, due - others));
      update();
    }));
    body.appendChild(row);
  });

  const counter = el('div', 'split-sum');
  body.appendChild(counter);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn(back ? 'Назад' : 'Отмена', 'btn sec', () => (back ? back() : closeModal())));
  const partialBtn = btn('Записать частично', 'btn sec', () => send(true));
  const confirmBtn = btn('Подтвердить', 'btn', () => send(false));
  acts.appendChild(partialBtn);
  acts.appendChild(confirmBtn);
  body.appendChild(acts);

  function update() {
    const sum = got();
    const left = due - sum;
    const bad = left < 0 || read().some(p => p.sum < 0);
    counter.className = 'split-sum' + (bad ? ' bad' : left === 0 ? ' ok' : '');
    counter.textContent = 'Внесено ' + money(sum) + ' из ' + money(due)
      + (bad ? (left < 0 ? ' · лишние ' + money(-left) + ' — проверьте суммы' : ' · сумма с минусом')
        : left === 0 ? ' · сошлось ✓' : ' · осталось ' + money(left));
    confirmBtn.disabled = bad || left !== 0;
    partialBtn.disabled = bad || sum <= 0 || left <= 0;
  }
  update();

  function send(partial) {
    const parts = read().filter(p => p.sum > 0);
    const sum = got();
    closeModal();
    act(() => api('adminSetPaid', { date: b.date, bookingId: b.id, parts, partial: partial || undefined }),
      partial ? 'Записано ' + money(sum) + ', осталось ' + money(due - sum)
        : 'Оплата отмечена частями: ' + parts.map(p => payViaLabel(p.via) + ' ' + money(p.sum)).join(', '));
  }

  showModal(body);
  setTimeout(() => inputs[PAY_VIA[0][0]].focus(), 50);
}

// Неоплаченные брони — рабочая очередь смены.
//
// Онлайн-кассы у центра нет: платят на месте, наличными или переводом,
// и единственный след платежа — нажатие администратора. Поэтому
// сыгранная бронь висит здесь, пока её не закроют деньгами или
// неявкой; иначе «кто-то ушёл не заплатив» выясняется через месяц по
// статистике, когда спрашивать уже некого.
//
// Постоянных броней тут нет намеренно: отдельных записей на каждую
// неделю у них не появляется, и платят по ним помесячно. Открытых
// тренировок тоже — там платят участники по отдельности.
function renderUnpaid() {
  const card = el('div', 'card');
  // Окно пишем в заголовке: оно живёт в настройках бакета, и видно
  // сразу, какое действует на самом деле.
  card.innerHTML = '<h2>Не оплачено <span class="sub">сыгранные брони без отметки или с доплатой'
    + (db.unpaid ? ' за ' + plural(db.unpaid.windowDays, 'день', 'дня', 'дней') : '') + '</span></h2>';

  if (!db.unpaid) {
    card.appendChild(txt('div', 'empty', 'Загружаем…'));
    return card;
  }

  const rows = db.unpaid.unpaid || [];
  if (!rows.length) {
    card.appendChild(txt('div', 'empty',
      'Долгов нет — все сыгранные брони закрыты за последние '
      + plural(db.unpaid.windowDays, 'день', 'дня', 'дней') + '.'));
    renderByPass(card);
    return card;
  }

  card.appendChild(txt('div', 'empty',
    'Всего ' + plural(rows.length, 'бронь', 'брони', 'броней') + ' на ' + money(db.unpaid.total)
    + '. Оплату отмечает тот, кто её принял, — видно, кто и когда нажал.'));

  rows.forEach(b => {
    const stale = b.date < addDays(todayIso(), -1);
    // Доплата: бронь продлили после отметки «оплачено». Без строки «уже
    // оплачено» сумма доплаты читалась бы как вся цена брони.
    const topUp = b.paidBefore != null;
    const it = el('div', 'item' + (stale ? ' hl' : ''));
    it.innerHTML = '<div class="t1">' + escapeHtml(b.clientName) + ' · <b>' + money(b.sum) + '</b>'
      + (topUp ? ' <span class="pill wait">' + (b.partial ? 'остаток' : 'доплата') + '</span>' : '')
      + (b.coaching ? ' <span class="pill ok">' + escapeHtml(b.coaching.name) + '</span>' : '')
      + '</div>'
      + '<div class="t2">' + escapeHtml(longDate(b.date) + ' · ' + fmtRange(b.start, b.end)
        + ' · ' + courtName(b.courtId))
      + (b.clientPhone ? ' · ' + escapeHtml(fmtPhone(b.clientPhone)) : '') + '</div>'
      + (topUp ? '<div class="t2">Уже оплачено ' + escapeHtml(money(b.paidBefore))
        + (b.partial ? ' частями — осталось взять с тех, кто ещё не заплатил.</div>'
          : ' — бронь продлили после отметки, осталось взять разницу.</div>') : '');

    const acts = el('div', 'acts');
    PAY_VIA.forEach(([via, label]) => {
      acts.appendChild(btn(label.charAt(0).toUpperCase() + label.slice(1), 'btn sm', () => act(
        () => api('adminSetPaid', { date: b.date, bookingId: b.id, via }),
        (topUp ? 'Доплата отмечена: ' : 'Отмечено: ') + label)));
    });
    acts.appendChild(btn('Разделить', 'btn sm sec', () => openSplitPay(b, b.sum, null)));
    // Не пришёл — тоже закрытие долга, только другое: денег нет и
    // не будет, а рейтинг за это снимается. У доплаты человек заведомо
    // был — он уже платил.
    if (!topUp) {
      acts.appendChild(btn('Не пришли', 'btn sm sec', () => act(
        () => api('adminMarkNoShow', { date: b.date, bookingId: b.id }), 'Отмечена неявка, рейтинг снижен')));
    }
    acts.appendChild(btn('Открыть день', 'btn sm sec', () => {
      state.date = b.date; state.tab = 'day'; reload();
    }));
    it.appendChild(acts);
    card.appendChild(it);
  });

  renderByPass(card);
  return card;
}

// Сыгранные по абонементу — в той же карточке, но не долгом: денег с
// человека не берут, в значок они не идут. Показываем ради неявки — её
// отмечают здесь, пока ночное задание не списало часы.
function renderByPass(card) {
  const rows = (db.unpaid && db.unpaid.byPass) || [];
  if (!rows.length) return;

  card.appendChild(txt('div', 't1', 'Спишутся с абонемента'));
  card.appendChild(txt('div', 'empty',
    'Это не долг: часы снимутся сами через '
    + plural((db.review && db.review.settleDelayDays) || 2, 'день', 'дня', 'дней')
    + ' после игры. Если человек не пришёл — отметьте, тогда часы не спишутся.'));

  rows.forEach(b => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(b.clientName)
      + ' <span class="pill grey">абонемент</span></div>'
      + '<div class="t2">' + escapeHtml(longDate(b.date) + ' · ' + fmtRange(b.start, b.end)
        + ' · ' + courtName(b.courtId))
      + (b.clientPhone ? ' · ' + escapeHtml(fmtPhone(b.clientPhone)) : '') + '</div>'
      + '<div class="t2">' + escapeHtml(passCoverText(b.byPass)) + '</div>';

    const acts = el('div', 'acts');
    acts.appendChild(btn('Не пришли', 'btn sm sec', () => act(
      () => api('adminMarkNoShow', { date: b.date, bookingId: b.id }), 'Отмечена неявка, рейтинг снижен')));
    acts.appendChild(btn('Открыть день', 'btn sm sec', () => {
      state.date = b.date; state.tab = 'day'; reload();
    }));
    it.appendChild(acts);
    card.appendChild(it);
  });
}

// Очередь ожидания — заявки на уже занятое время.
//
// На вкладке дня она тоже есть, но только по открытому дню: чтобы
// увидеть всех ждущих, приходилось листать неделю день за днём. А это
// несостоявшиеся продажи: время нередко можно освободить руками —
// подвинуть чью-то бронь, снять занятие постоянной, — и решает это
// администратор, а не бот, который просто ждёт, когда освободится само.
function renderWaitingQueue() {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Ждут занятое время <span class="sub">очередь на освободившееся</span></h2>';

  const rows = (db.waiting && db.waiting.waiting) || [];
  if (!db.waiting) {
    card.appendChild(txt('div', 'empty', 'Загружаем…'));
    return card;
  }
  if (!rows.length) {
    card.appendChild(txt('div', 'empty', 'Очереди нет — всё, что просили, доступно.'));
    return card;
  }

  rows.forEach(w => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(w.clientName)
      + ' · ' + escapeHtml(hoursText(w.durationMinutes) + ' в промежутке ' + fmtRange(w.start, w.end))
      + (w.notifiedAt ? ' <span class="pill grey">уже предлагали</span>' : '')
      + (w.hasTelegram ? '' : ' <span class="pill wait">без мессенджера</span>') + '</div>'
      + '<div class="t2">' + escapeHtml(longDate(w.date))
      + ' · ' + escapeHtml(w.courtId == null ? 'любой корт' : courtName(w.courtId))
      + (w.clientPhone ? ' · ' + escapeHtml(fmtPhone(w.clientPhone)) : '') + '</div>';

    const acts = el('div', 'acts');
    acts.appendChild(btn('Открыть день', 'btn sm sec', () => {
      state.date = w.date; state.tab = 'day'; reload();
    }));
    it.appendChild(acts);
    card.appendChild(it);
  });

  card.appendChild(txt('div', 'empty',
    'Когда время освобождается, бот пишет этим людям первым — и только через полчаса '
    + 'объявление уходит в чат центра. Освободить время можно и руками: перенести чужую '
    + 'бронь или снять занятие постоянной в сетке дня.'));
  return card;
}

// Лента «Что нового»: записались, перенесли, отменили. Обычная бронь на
// час нигде в панели не всплывает — она просто ложится в сетку своего
// дня, — и единственным сигналом о ней остаётся сообщение бота. Ляжет
// Telegram, и смена пройдёт вслепую: здесь она видна и без него.
//
// Действий у строк нет, кроме «открыть день»: это хроника, а не список
// дел. По той же причине лента не идёт в счётчик на вкладке — он значит
// «требует решения» и перестал бы обнуляться.
const RECENT_EVENTS = {
  created: { label: 'запись', cls: 'ok' },
  moved: { label: 'перенос', cls: 'wait' },
  cancelled: { label: 'отмена', cls: 'bad' },
};

const RECENT_SOURCES = {
  web: 'с сайта', bot: 'из бота', admin: 'завёл администратор', openplay: 'тренировка',
};

function renderRecentFeed() {
  const card = el('div', 'card');
  const hours = db.config.recentWindowHours;
  const items = (db.review && db.review.recent) || [];

  card.innerHTML = '<h2>Что нового <span class="sub">записи, переносы и отмены за '
    + hoursText((hours || 12) * 60) + '</span></h2>';

  if (!items.length) {
    card.appendChild(txt('div', 'empty', 'За это время ничего не менялось.'));
    return card;
  }

  const list = el('div', 'scroller');
  items.forEach(b => {
    const ev = RECENT_EVENTS[b.event] || RECENT_EVENTS.created;
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(b.clientName || 'Бронь')
      + ' <span class="pill ' + ev.cls + '">' + ev.label + '</span></div>'
      + '<div class="t2">' + escapeHtml(courtName(b.courtId) + ' · ' + longDate(b.date)
        + ' · ' + fmtRange(b.start, b.end))
      + (Number.isFinite(b.price) ? ' · ' + escapeHtml(money(b.price)) : '') + '</div>'
      + '<div class="t2">' + escapeHtml(shortDateTime(b.eventAt))
      + (RECENT_SOURCES[b.source] ? ' · ' + escapeHtml(RECENT_SOURCES[b.source]) : '')
      + (b.clientPhone ? ' · ' + escapeHtml(fmtPhone(b.clientPhone)) : '')
      + '</div>';

    const acts = el('div', 'acts');
    acts.appendChild(btn('Открыть день', 'btn sm sec', () => {
      state.date = b.date; state.tab = 'day'; reload();
    }));
    it.appendChild(acts);
    list.appendChild(it);
  });
  card.appendChild(list);
  return card;
}

function shortDateTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleString('ru-RU', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow',
  });
}

// ============================================================
// Вкладка: Клиенты
// ============================================================

// Порядки списка клиентов. Каждый — про свой вопрос администратора:
// «кого проверить», «кому нельзя без предоплаты», «кто новенький»,
// «кому не дойдёт напоминание».
//
// По умолчанию оставлен серверный порядок (ждущие проверки сверху, потом
// имя): это единственное, что требует действия прямо сейчас, и терять
// его при каждом заходе не стоит.
const CLIENT_SORTS = [
  { id: 'default', label: 'сначала ждущие проверки' },
  { id: 'name', label: 'по фамилии, А→Я' },
  { id: 'rating-asc', label: 'рейтинг: сначала низкий' },
  { id: 'rating-desc', label: 'рейтинг: сначала высокий' },
  { id: 'ntrp-desc', label: 'игровой уровень: сначала сильные' },
  { id: 'ntrp-asc', label: 'игровой уровень: сначала слабые' },
  { id: 'new', label: 'сначала новые' },
  { id: 'old', label: 'сначала давние' },
  { id: 'no-tg', label: 'сначала без Telegram' },
  { id: 'games', label: 'сначала кто больше играл' },
  // Не порядок, а отбор: уровень проставляют по списку, и тем, у кого он
  // уже есть, в этом списке делать нечего.
  { id: 'no-ntrp', label: 'только без игрового уровня' },
  // Тоже отбор: имя с фамилией разделили, когда клиентов было уже много,
  // и у старых карточек фамилии отдельно нет. Кого администратор знает —
  // поправит по этому списку, остальных спросят при входе.
  { id: 'no-last', label: 'только без фамилии' },
];

function sortedClients() {
  const list = db.clients.slice();
  // По фамилии, а где её нет отдельно — по тому, что записано.
  const sortKey = c => (c.lastName ? c.lastName + ' ' + c.firstName : c.name);
  const byName = (a, b) => sortKey(a).localeCompare(sortKey(b), 'ru');
  // Уровень известен не у всех, и «не знаем» — это не ноль: такие
  // карточки уезжают в конец при любой сортировке по NTRP, иначе они
  // притворяются самыми слабыми игроками клуба.
  const byNtrp = dir => (a, b) => {
    if ((a.ntrp == null) !== (b.ntrp == null)) return a.ntrp == null ? 1 : -1;
    if (a.ntrp == null) return byName(a, b);
    return (a.ntrp - b.ntrp) * dir || byName(a, b);
  };
  const at = c => Date.parse(c.createdAt || '') || 0;

  switch (state.clientSort) {
    case 'name': return list.sort(byName);
    case 'rating-asc': return list.sort((a, b) => a.rating - b.rating || byName(a, b));
    case 'rating-desc': return list.sort((a, b) => b.rating - a.rating || byName(a, b));
    case 'ntrp-desc': return list.sort(byNtrp(-1));
    case 'ntrp-asc': return list.sort(byNtrp(1));
    case 'new': return list.sort((a, b) => at(b) - at(a) || byName(a, b));
    case 'old': return list.sort((a, b) => at(a) - at(b) || byName(a, b));
    case 'no-tg': return list.sort((a, b) => (a.tg === b.tg) ? byName(a, b) : (a.tg ? 1 : -1));
    case 'games': return list.sort((a, b) => b.completedCount - a.completedCount || byName(a, b));
    case 'no-ntrp': return list.filter(c => c.ntrp == null).sort(byName);
    case 'no-last': return list.filter(c => !c.lastName).sort(byName);
    // Порядок сервера: ждущие проверки сверху, дальше по имени.
    default: return list;
  }
}

function renderClients(view) {
  // Игровой уровень правит только владелец: он решает допуск к турниру
  // и посев. Администратору поле не показываем — сервер его всё равно
  // не примет.
  const owner = ownerRights();
  const shown = sortedClients();
  const card = el('div', 'card');
  card.innerHTML = '<h2>Клиенты <span class="sub">' + db.clients.length
    + (state.clientQuery ? ' по запросу' : ' человек')
    + (shown.length !== db.clients.length ? ', показано ' + shown.length : '') + '</span></h2>';

  const search = document.createElement('input');
  search.placeholder = 'Поиск по имени или телефону';
  search.value = state.clientQuery;
  search.style.cssText = 'width:100%;border:1px solid var(--line);border-radius:9px;padding:9px 11px;margin-bottom:10px';
  // Ищет сервер: список клиентов целиком в браузер не тянем, а ждать
  // ответа на каждую букву незачем — отправляем, когда человек замолчал.
  let searchTimer = null;
  search.addEventListener('input', () => {
    state.clientQuery = search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { reload().then(() => {
      const again = document.querySelector('#view input');
      if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
    }); }, 350);
  });
  card.appendChild(search);

  const addRow = el('div', 'acts');
  addRow.appendChild(btn('+ Новый клиент', 'btn sm', openNewClient));
  card.appendChild(addRow);

  // Порядок списка. Сортируем уже полученный список, а не переспрашиваем
  // сервер: список за один запрос и так в руках, а лишний вызов у нас
  // стоит холодного старта (см. «один запрос на экземпляр»).
  const fSort = el('label', 'field');
  fSort.innerHTML = '<span>Порядок</span>';
  const selSort = document.createElement('select');
  CLIENT_SORTS.forEach(o => selSort.appendChild(opt(o.id, o.label)));
  selSort.value = state.clientSort;
  selSort.addEventListener('change', () => { state.clientSort = selSort.value; render(); });
  fSort.appendChild(selSort);
  card.appendChild(fSort);

  // Загрузка «Корзин игроков». Кнопка живёт здесь, а не в настройках:
  // уровень — свойство клиента, и смотреть на результат импорта надо
  // там же, где потом будешь его править руками. Только владелец: весь
  // путь правки уровня за ним.
  if (owner) {
    const imp = el('div', 'acts');
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.xlsx';
    file.style.display = 'none';
    file.addEventListener('change', () => {
      const chosen = file.files && file.files[0];
      if (!chosen) return;
      const reader = new FileReader();
      reader.onload = () => { file.value = ''; parseNtrpFile(reader.result); };
      reader.onerror = () => toast('Не удалось прочитать файл');
      reader.readAsDataURL(chosen);
    });
    imp.appendChild(file);
    imp.appendChild(btn('Загрузить «Корзины игроков»', 'btn sm sec', () => file.click()));
    card.appendChild(imp);
  }

  const list = el('div');
  card.appendChild(list);
  view.appendChild(card);

  if (!shown.length) {
    list.appendChild(txt('div', 'empty', db.clients.length
      ? 'Под этот отбор никто не подходит.' : 'Никого не нашлось.'));
    return;
  }

  shown.forEach(c => {
    const it = el('div', 'item');
    const flags = [];
    flags.push(c.status === 'verified' ? '<span class="pill ok">проверенный</span>'
      : c.status === 'pending' ? '<span class="pill wait">ждёт проверки</span>'
      : '<span class="pill bad">заблокирован</span>');
    if (c.role === 'admin' || c.role === 'owner') {
      flags.push('<span class="pill grey">' + (c.role === 'owner' ? 'владелец' : 'администратор') + '</span>');
    }
    if (!c.tg) flags.push('<span class="pill grey">без мессенджера</span>');
    // Заведён при записи с улицы, сам не регистрировался. Отличать
    // важно: у зарегистрировавшегося без Telegram напоминания не дошли,
    // а этот их и не ждал — и войти в свою учётку пока не может.
    if (c.createdByAdmin) flags.push('<span class="pill grey">с улицы</span>');
    // Фамилии отдельно нет — человека спросят при входе, а знаете его
    // сейчас — поправьте сами кнопкой «Поправить имя».
    if (!c.lastName) flags.push('<span class="pill grey">без фамилии</span>');
    // Метка есть — рядом сразу видно, до какого рейтинга человеку
    // подниматься. Иначе у стойки не ответить на «а когда снимется».
    if (c.needsPrepay) {
      const clearAt = db.config.rating ? db.config.rating.prepayClearAt : null;
      flags.push('<span class="pill bad">только предоплата'
        + (clearAt != null ? ', до ' + Number(clearAt).toFixed(1).replace('.', ',') : '') + '</span>');
    }

    const counters = [];
    if (c.noShowCount) counters.push('неявок ' + c.noShowCount);
    if (c.lateCancelCount) counters.push('поздних отмен ' + c.lateCancelCount);
    counters.push('сыграно ' + c.completedCount);

    it.innerHTML = '<div class="t1">' + escapeHtml(c.name) + ' ' + flags.join(' ') + '</div>'
      + '<div class="t2">' + escapeHtml(fmtPhone(c.phone))
      + ' · рейтинг <b>' + String(c.rating).replace('.', ',') + '</b>'
      + ' · ' + counters.join(' · ')
      // Дата регистрации нужна не сама по себе, а рядом с порядком
      // «сначала новые»: иначе непонятно, почему список выстроился так.
      + (c.createdAt ? ' · с ' + escapeHtml(c.createdAt.slice(8, 10) + '.'
        + c.createdAt.slice(5, 7) + '.' + c.createdAt.slice(0, 4)) : '') + '</div>';

    // Откуда взялось число, если его правили руками. Без этой строки у
    // стойки не объяснить пятёрку у человека с двумя неявками.
    const lastEdit = c.ratingEdits[c.ratingEdits.length - 1];
    if (lastEdit) {
      // shortDate ждёт «ГГГГ-ММ-ДД», а здесь полная метка времени.
      it.appendChild(txt('div', 't3', 'Рейтинг правил владелец '
        + shortDateTime(lastEdit.at) + ': ' + ratingText(lastEdit.from) + ' → ' + ratingText(lastEdit.to)
        + (lastEdit.reason ? ' · ' + lastEdit.reason : '')));
    }

    // Имя правили — под каким человек записан в прошлых турнирных
    // таблицах, из этой строки и видно. Правят и сам человек, и смена,
    // поэтому называем, кто именно.
    const nameEdits = c.nameEdits || [];
    const lastRename = nameEdits[nameEdits.length - 1];
    if (lastRename) {
      const by = lastRename.by === c.id ? null : clientById(lastRename.by);
      it.appendChild(txt('div', 't3', 'Имя правил'
        + (lastRename.by === c.id ? ' сам клиент' : by ? ' ' + by.name : '') + ' ' + shortDateTime(lastRename.at)
        + ': ' + lastRename.from + ' → ' + lastRename.to));
    }

    // Двойник по имени и фамилии. Номер у них разный — иначе карточка
    // одна, — поэтому сама система их не сводит, а подсказывает.
    c.twins.forEach(t => {
      it.appendChild(txt('div', 't3 twin-line', 'Похоже, это тот же человек: ' + t.name + ', '
        + fmtPhone(t.phone) + (t.mergeable ? ' (заведён «с улицы»)' : '')
        + (t.createdAt ? ', с ' + isoDmy(t.createdAt) : '')));
    });
    const lastMerge = c.mergedFrom[c.mergedFrom.length - 1];
    if (lastMerge) {
      const by = clientById(lastMerge.by);
      it.appendChild(txt('div', 't3', 'Объединена с карточкой «с улицы» ' + lastMerge.name + ', '
        + fmtPhone(lastMerge.phone) + ' · ' + shortDateTime(lastMerge.at) + (by ? ' · ' + by.name : '')));
    }

    if (owner) it.appendChild(ntrpField(c));
    it.appendChild(passField(c));

    const note = document.createElement('textarea');
    note.rows = 2; note.value = c.notes; note.placeholder = 'Заметка для себя';
    note.style.cssText = 'width:100%;margin-top:8px;border:1px solid var(--line);border-radius:9px;padding:8px';
    note.addEventListener('change', () => {
      act(() => api('setClientNote', { clientId: c.id, note: note.value }), 'Заметка сохранена');
    });
    it.appendChild(note);

    const acts = el('div', 'acts');
    // История посещений — первое, о чём спрашивают у стойки: «когда он у
    // нас был последний раз». Считается из файлов дней по нажатию, а не
    // возится в каждом списке клиентов.
    acts.appendChild(btn('Посещения', 'btn sm sec', () => openClientVisits(c, null)));
    if (c.status === 'pending') {
      acts.appendChild(btn('Подтвердить', 'btn sm', () =>
        act(() => api('verifyClient', { clientId: c.id }), 'Клиент подтверждён')));
    }
    // Владельца заблокировать нельзя — сервер откажет (shared-ops.js), и
    // кнопки у его карточки быть не должно вовсе: одно случайное нажатие
    // на своей же строке выглядит как «сейчас закрою себе вход».
    if (c.status === 'blocked') {
      acts.appendChild(btn('Разблокировать', 'btn sm sec', () =>
        act(() => api('unblockClient', { clientId: c.id }), 'Разблокирован')));
    } else if (c.role !== 'owner') {
      acts.appendChild(btn('Заблокировать', 'btn sm danger', () =>
        act(() => api('blockClient', { clientId: c.id }), 'Заблокирован')));
    }
    // Пароль клиенту сбрасывает любой администратор — это ежедневная
    // работа. Сотруднику пароль меняет только владелец, поэтому у таких
    // карточек кнопки нет: сервер всё равно откажет.
    if (c.role === 'client' || (me && me.role === 'owner')) {
      acts.appendChild(btn('Сбросить пароль', 'btn sm sec', () => resetPassword(c)));
    }
    // Рейтинг правит только владелец: это чужая репутация, а не рабочая
    // мелочь ресепшена. Сервер откажет и администратору, но кнопки у
    // него быть не должно вовсе.
    if (ownerRights()) {
      acts.appendChild(btn('Поправить рейтинг', 'btn sm sec', () => openRatingForm(c)));
      // Канал уведомлений — только когда привязаны оба мессенджера:
      // при одном выбирать не из чего, а кнопка бы висела.
      if (c.hasTg && c.hasMax) {
        acts.appendChild(btn('Канал: ' + channelLabel(c.notifyVia), 'btn sm sec',
          () => openChannelForm(c)));
      }
    }
    // Имя и фамилию узнаёт у стойки смена — правит любой администратор.
    // Карточки сотрудников — только владелец, как и их пароли.
    if (c.role === 'client' || (me && (me.role === 'owner' || me.id === c.id))) {
      acts.appendChild(btn('Поправить имя', 'btn sm sec', () => openNameForm(c)));
    }
    // Двойники. Растворить можно только карточку, в которую не входили, —
    // поэтому кнопки у неё, а у настоящей только «забрать её сюда».
    if (c.mergeable) {
      const twin = c.twins.find(t => !t.mergeable) || null;
      acts.appendChild(btn('Объединить…', 'btn sm sec', () => openMergeForm(c, twin)));
      acts.appendChild(btn('Удалить', 'btn sm danger', () => confirmDelete(
        'Удалить карточку?', c.name + ' · ' + fmtPhone(c.phone),
        'Удалить можно только пустую карточку — без броней, записей и абонементов. '
          + 'Если за ней что-то есть, сервер откажет: тогда объедините её с настоящей. Отменить удаление нельзя.',
        () => act(() => api('adminDeleteClient', { clientId: c.id }), 'Карточка удалена'))));
    } else {
      c.twins.filter(t => t.mergeable).forEach(t => {
        acts.appendChild(btn('Забрать сюда «' + t.name + ', ' + fmtPhone(t.phone) + '»', 'btn sm sec',
          () => openMergeForm(t, c)));
      });
    }
    it.appendChild(acts);

    list.appendChild(it);
  });
}

// Абонемент в карточке клиента. Продаёт любой сотрудник — деньги
// принимают на ресепшене, и ждать владельца клиенту незачем. Сжигает
// остаток только владелец: это уже не приём денег, а их списание.
function passField(c) {
  const wrap = el('div');
  const left = c.pass.hours;

  const line = el('div', 't2');
  line.style.marginTop = '6px';
  line.innerHTML = left
    ? 'Абонемент: <b>' + hoursNum(left) + ' ч</b>'
      + (c.pass.expiresAt ? ' · ближайшее сгорание ' + shortDate(c.pass.expiresAt) : ' · бессрочно')
    : 'Абонемента нет';
  wrap.appendChild(line);

  const acts = el('div', 'acts');
  acts.appendChild(btn(left ? 'Продлить' : 'Продать абонемент', 'btn sm sec', () => openPassForm(c)));

  // Журнал по одному человеку. Сервер умел отдавать его с самого начала,
  // но в панели посмотреть «когда куплен и что списано» можно было только
  // общим списком за месяц на вкладке статистики — а спрашивают об этом
  // у стойки, глядя в карточку.
  if (ownerRights()) {
    acts.appendChild(btn('История', 'btn sm sec', () => openPassHistory(c, null)));
    c.passes.filter(p => p.hoursLeft > 0).forEach(p => {
      acts.appendChild(btn('Сжечь ' + hoursNum(p.hoursLeft) + ' ч', 'btn sm danger', () => openBurnPass(c, p)));
    });
  }
  wrap.appendChild(acts);

  return wrap;
}

// Чем кончился визит — теми же словами, что и в остальной панели.
const VISIT_STATUS = {
  confirmed: { label: 'сыграна', cls: 'ok' },
  done: { label: 'сыграна', cls: 'ok' },
  noshow: { label: 'не пришёл', cls: 'bad' },
  cancelled: { label: 'отменена', cls: 'grey' },
  pending: { label: 'ждёт подтверждения', cls: 'wait' },
  expired: { label: 'не подтвердили вовремя', cls: 'grey' },
};

// История посещений одного человека. Месяц за раз — как журнал
// абонемента: играют в одном месяце, а спрашивают об этом в другом.
function openClientVisits(c, month) {
  const body = el('div');
  body.innerHTML = '<h3>Посещения</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + fmtPhone(c.phone)
      + ' · всего сыграно ' + c.completedCount) + '</div>';

  const list = el('div');
  list.appendChild(txt('div', 'empty', 'Считаем по дням…'));
  body.appendChild(list);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);

  api('adminClientVisits', month ? { clientId: c.id, month } : { clientId: c.id })
    .then(r => {
      list.innerHTML = '';

      const sel = document.createElement('select');
      (r.months || []).forEach(m => sel.appendChild(opt(m, monthLabel(m))));
      sel.value = r.month;
      sel.addEventListener('change', () => openClientVisits(c, sel.value));
      const f = el('label', 'field'); f.innerHTML = '<span>Месяц</span>';
      f.appendChild(sel);
      list.appendChild(f);

      const t = r.totals || {};
      list.appendChild(txt('div', 't2', 'За месяц: сыграно ' + (t.played || 0)
        + ' · ' + hoursText(t.minutes || 0)
        + ' · ' + money(t.sum || 0)
        + (t.cancelled ? ' · отмен ' + t.cancelled : '')
        + (t.noShow ? ' · неявок ' + t.noShow : '')));

      if (!r.visits.length) {
        list.appendChild(txt('div', 'empty', 'В этом месяце визитов не было.'));
        return;
      }

      const table = document.createElement('table');
      table.className = 'tbl';
      table.innerHTML = '<tr><th>Когда</th><th>Время</th><th>Корт</th><th>Чем кончилось</th><th>Сумма</th></tr>';
      r.visits.forEach(v => {
        // Открытый месяц содержит и будущее — занятия постоянной брони
        // видны на месяц вперёд. Подписывать их «сыграна» нельзя: игра
        // ещё не состоялась, и в итоги месяца она не считается.
        const st = !isPast(v.date, v.end) && (v.status === 'confirmed' || v.status === 'done')
          ? { label: 'предстоит', cls: 'wait' }
          : (VISIT_STATUS[v.status] || { label: v.status, cls: 'grey' });
        const courts = [...new Set(v.courts)].map(courtName).join(' → ');
        const tr = document.createElement('tr');
        tr.innerHTML = '<td>' + escapeHtml(shortDate(v.date) + ', ' + WD_SHORT[weekday(v.date)]) + '</td>'
          + '<td>' + escapeHtml(fmtRange(v.start, v.end)) + '</td>'
          + '<td>' + escapeHtml(courts) + '</td>'
          + '<td><span class="pill ' + st.cls + '">' + st.label + '</span>'
          + (v.cancelledLate ? ' <span class="pill bad">поздно</span>' : '')
          + (v.kind === 'series' ? ' <span class="pill grey">↻ ' + escapeHtml(v.title || 'постоянная') + '</span>' : '')
          + (v.coaching ? ' <span class="pill ok">' + escapeHtml(v.coaching.name) + '</span>' : '')
          + '</td>'
          + '<td>' + escapeHtml(money(v.total || 0))
          // Платил ли — то, ради чего историю чаще всего и открывают.
          // У занятия постоянной брони отметки нет и быть не может: по
          // ним платят помесячно, а не за игру.
          + (v.kind === 'series' ? ''
            : (v.passSpentAt ? ' <span class="pill ok">абонемент</span>'
              : (v.paidAt && v.due > 0 ? ' <span class="pill bad">' + (v.paidSplit ? 'остаток ' : 'доплата ')
                + escapeHtml(money(v.due)) + '</span>'
              : v.paidAt ? ' <span class="pill ok">оплачено</span>'
                : (isPast(v.date, v.end) && v.status === 'confirmed'
                  ? ' <span class="pill bad">не оплачено</span>' : ''))))
          + '</td>';
        table.appendChild(tr);
      });
      list.appendChild(table);

      list.appendChild(txt('div', 'empty',
        'Считается по броням этого клиента и занятиям его постоянных броней. '
        + 'Сумма — начисленная стоимость; отметка «оплачено» стоит там, где деньги приняли '
        + 'и нажали кнопку. По постоянным броням отметок нет: за них платят помесячно.'));
    })
    .catch(() => {
      list.innerHTML = '';
      list.appendChild(txt('div', 'empty', 'Не удалось собрать историю.'));
    });
}

// Что за операция — одними словами и в журнале месяца, и в карточке.
const PASS_KIND = { purchase: 'продан', spend: 'списано за игру', burn: 'сожжён остаток' };

function openPassHistory(c, month) {
  const body = el('div');
  body.innerHTML = '<h3>Абонемент: история</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + fmtPhone(c.phone)
      + ' · ' + (c.pass.hours ? 'остаток ' + hoursNum(c.pass.hours) + ' ч' : 'остатка нет')) + '</div>';

  const list = el('div');
  list.appendChild(txt('div', 'empty', 'Загружаем журнал…'));
  body.appendChild(list);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);

  api('adminLedger', month ? { clientId: c.id, month } : { clientId: c.id })
    .then(r => {
      list.innerHTML = '';

      // Месяцы переключаются прямо в окне: абонемент покупают в одном
      // месяце, а спрашивают о нём в другом.
      if ((r.months || []).length > 1) {
        const sel = document.createElement('select');
        r.months.forEach(m => sel.appendChild(opt(m, monthLabel(m))));
        sel.value = r.month;
        sel.addEventListener('change', () => openPassHistory(c, sel.value));
        const f = el('label', 'field'); f.innerHTML = '<span>Месяц</span>';
        f.appendChild(sel);
        list.appendChild(f);
      }

      if (!r.entries.length) {
        list.appendChild(txt('div', 'empty', 'В этом месяце операций по абонементу не было.'));
        return;
      }

      const table = document.createElement('table');
      table.className = 'tbl';
      table.innerHTML = '<tr><th>Когда</th><th>Что</th><th>Часы</th><th>Сумма</th></tr>';
      r.entries.forEach(e => {
        const tr = document.createElement('tr');
        tr.innerHTML = '<td>' + escapeHtml(shortDateTime(e.at)) + '</td>'
          + '<td>' + escapeHtml((PASS_KIND[e.kind] || e.kind)
            + (e.date ? ' · игра ' + shortDate(e.date) : '')
            + (e.note ? ' · ' + e.note : '')) + '</td>'
          + '<td>' + escapeHtml(hoursNum(e.hours) + ' ч') + '</td>'
          + '<td>' + escapeHtml(money2(e.sum)) + '</td>';
        table.appendChild(tr);
      });
      list.appendChild(table);
    })
    .catch(() => {
      list.innerHTML = '';
      list.appendChild(txt('div', 'empty', 'Не удалось прочитать журнал.'));
    });
}

function openPassForm(c) {
  const body = el('div');
  body.innerHTML = '<h3>Абонемент</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + fmtPhone(c.phone)) + '</div>';

  const hours = document.createElement('input');
  hours.type = 'number'; hours.step = '0.5'; hours.min = '0.5'; hours.value = '10';
  wrapField(body, 'Часов', hours);

  const price = document.createElement('input');
  price.type = 'number'; price.value = db.config.pricePerHour;
  wrapField(body, 'Цена часа в этом абонементе, ₽', price);

  const sum = el('div', 't2');
  const recount = () => {
    const total = Math.round(Number(hours.value) * Number(price.value)) || 0;
    sum.textContent = 'К оплате: ' + money(total)
      + (Number(price.value) < db.config.pricePerHour
        ? ' · выгода ' + money(Math.round((db.config.pricePerHour - Number(price.value)) * Number(hours.value)))
        : '');
  };
  hours.addEventListener('input', recount);
  price.addEventListener('input', recount);
  recount();
  body.appendChild(sum);

  const until = document.createElement('input');
  until.type = 'date';
  wrapField(body, 'Действует до — пусто значит бессрочно', until);

  const note = document.createElement('input');
  note.placeholder = 'Например: оплатил переводом';
  wrapField(body, 'Заметка — необязательно', note);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Записать', 'btn', () => {
    closeModal();
    act(() => api('adminAddPass', {
      clientId: c.id,
      hours: Number(hours.value),
      pricePerHour: Number(price.value),
      validUntil: until.value || null,
      note: note.value,
    }), 'Абонемент записан');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => hours.focus(), 50);
}

function openBurnPass(c, p) {
  const body = el('div');
  body.innerHTML = '<h3>Сжечь остаток абонемента</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + hoursNum(p.hoursLeft) + ' ч из '
      + hoursNum(p.hours) + ' по ' + money(p.pricePerHour)) + '</div>'
    + '<div class="empty">Часы исчезнут, но запись о покупке и причина останутся в журнале операций. '
    + 'Вернуть их можно только новой продажей.</div>';

  const reason = document.createElement('input');
  reason.placeholder = 'Например: вышел срок, договорились с клиентом';
  wrapField(body, 'Причина', reason);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сжечь', 'btn danger', () => {
    if (reason.value.trim().length < 3) { toast('Напишите причину'); return; }
    closeModal();
    act(() => api('adminBurnPass', { clientId: c.id, passId: p.id, reason: reason.value }),
      'Остаток сожжён');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => reason.focus(), 50);
}

// Правка рейтинга. Форс-мажор система распознать не умеет: перелом за
// час до игры стоит тех же −0,5, что и «передумал». Разбирает человек.
//
// Значение выбирается, а не только «вернуть 5»: прощают и частично —
// снять одну отмену, оставив две неявки. Счётчики штрафов остаются как
// были, их эта кнопка не трогает.
function openRatingForm(c) {
  const body = el('div');
  body.innerHTML = '<h3>Поправить рейтинг</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · сейчас ' + ratingText(c.rating)) + '</div>'
    + '<div class="empty">Счётчики неявок и поздних отмен останутся как есть — '
    + 'они история, а не наказание. Правка и причина сохранятся в карточке.</div>';

  const max = 5;
  let picked = max;

  const field = el('label', 'field');
  field.innerHTML = '<span>Новое значение</span>';
  const chips = el('div', 'chips');
  for (let v = max; v >= 0; v -= 0.5) {
    const value = v;
    const c1 = btn(ratingText(value) + (value === max ? ' · чисто' : ''),
      'chip' + (value === picked ? ' on' : ''), () => {
        picked = value;
        Array.prototype.forEach.call(chips.children, n => n.classList.remove('on'));
        c1.classList.add('on');
      });
    chips.appendChild(c1);
  }
  field.appendChild(chips);
  body.appendChild(field);

  const reason = document.createElement('input');
  reason.placeholder = 'Например: сломал руку, отменил честно';
  wrapField(body, 'Причина', reason);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => {
    if (reason.value.trim().length < 3) { toast('Напишите причину'); return; }
    closeModal();
    act(() => api('adminSetRating', { clientId: c.id, rating: picked, reason: reason.value }),
      'Рейтинг изменён');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => reason.focus(), 50);
}

// Имя и фамилия нового человека в формах панели. Фамилия необязательна:
// у стойки её часто не знают — тогда её спросят у самого человека, когда
// он войдёт на сайт.
function nameFieldsInto(into, first, last) {
  const make = (label, value, placeholder) => {
    const inp = document.createElement('input');
    inp.value = value || '';
    inp.placeholder = placeholder;
    inp.maxLength = 30;
    wrapField(into, label, inp);
    return inp;
  };
  const f = make('Имя', first, 'Имя человека — не заметки');
  const l = make('Фамилия — если знаете', last, 'не знаете — спросим при входе');
  return {
    first: f,
    last: l,
    typed: () => (f.value.trim() + ' ' + l.value.trim()).trim(),
    // «Иван Петров» из строки поиска — сразу по двум полям.
    fill(text) {
      const words = String(text || '').trim().split(/\s+/).filter(Boolean);
      f.value = words[0] || '';
      l.value = words.slice(1).join(' ');
    },
  };
}

// Карточка без записи на время: человек позвонил узнать, купил
// абонемент, его переносят из бумажного журнала. Раньше завести такого
// можно было только бронью или записью на турнир.
//
// После сохранения список сужается до его номера — и новая карточка, и
// уже существующая (сервер двойника не заводит) сразу перед глазами.
function openNewClient() {
  const body = el('div');
  body.innerHTML = '<h3>Новый клиент</h3>'
    + '<div class="m-sub">Карточка без записи на время. Номер уже есть в базе — '
    + 'второй карточки не будет, покажем существующую.</div>';

  const names = nameFieldsInto(body, '', '');
  const phone = document.createElement('input');
  attachPhoneMask(phone);
  wrapField(body, 'Телефон', phone);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Завести', 'btn', () => {
    if (names.first.value.trim().length < 2) { toast('Укажите имя'); return; }
    if (phone.value.replace(/\D/g, '').length < 10) { toast('Проверьте номер телефона'); return; }
    closeModal();
    act(async () => {
      const res = await api('adminCreateClient', {
        firstName: names.first.value.trim(), lastName: names.last.value.trim(), phone: phone.value.trim(),
      });
      state.clientQuery = res.client.phone.replace(/\D/g, '').slice(-10);
      return res;
    }).then(res => {
      if (!res) return;
      toast(res.created ? 'Карточка заведена: ' + res.client.name
        : 'Этот номер уже есть: ' + res.client.name + ' — показываю его карточку', 4500);
    });
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => names.first.focus(), 50);
}

// Заготовка формы правки: разложенное — как есть, иначе первое слово в
// имя, остальное в фамилию. «Клиент» и «Гость» — заглушки, которые
// ставили, не спросив человека: их предлагать нечего.
function nameGuess(c) {
  if (c.firstName) return { first: c.firstName, last: c.lastName || '' };
  const name = String(c.name || '').trim();
  if (!name || /^(клиент|гость|client|guest)\b/i.test(name)) return { first: '', last: '' };
  const words = name.split(/\s+/);
  return { first: words[0], last: words.slice(1).join(' ') };
}

// Правка имени. Нужна не «на всякий случай»: имя стоит подписью в
// турнирных таблицах и в зачёте очков, а заводят карточки по-разному —
// «Иванов Д.», «Дмитрий Иванов», «иванов дмитрий». В зачёте это три
// разных человека, и свести их можно только приведя карточки к одному
// виду. След правки остаётся: кто, когда, из чего.
function channelLabel(v) {
  return v === 'tg' ? 'Telegram' : v === 'max' ? 'MAX' : 'как у всех';
}

// Каким мессенджером писать этому человеку, когда привязаны оба.
//
// Нужно это не клиентам, а владельцу: у него привязан Telegram, и без
// такой настройки он не проверит, доходят ли сообщения в MAX, не
// переключив канал всему клубу разом.
function openChannelForm(c) {
  const body = el('div');
  body.innerHTML = '<h3>Куда писать</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + fmtPhone(c.phone)) + '</div>'
    + '<div class="empty">У этого человека привязаны оба мессенджера. '
    + '«Как у всех» — по общему порядку каналов из настроек. Остальные два — '
    + 'жёстко, мимо порядка.</div>';

  const sel = document.createElement('select');
  [['', 'Как у всех'], ['tg', 'Только Telegram'], ['max', 'Только MAX']]
    .forEach(([v, label]) => sel.appendChild(opt(v, label)));
  sel.value = c.notifyVia || '';
  wrapField(body, 'Канал уведомлений', sel);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => {
    closeModal();
    act(() => api('adminSetNotifyVia', { clientId: c.id, channel: sel.value }),
      'Канал: ' + channelLabel(sel.value));
  }));
  body.appendChild(acts);
  showModal(body);
}

function openNameForm(c) {
  const body = el('div');
  body.innerHTML = '<h3>Поправить имя</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + fmtPhone(c.phone)) + '</div>'
    + '<div class="empty">Записывается как «Имя Фамилия». По имени человек ищется '
    + 'в списке, оно же стоит в турнирных таблицах и в зачёте очков — разнобой там '
    + 'превращает одного игрока в трёх. Фамилию не знаете — оставьте пустой, '
    + 'человека спросят при входе.</div>';

  const guess = nameGuess(c);
  const names = nameFieldsInto(body, guess.first, guess.last);

  // Старые карточки записаны как попало, и «Иванов Дмитрий» разложится
  // наоборот. Поменять местами — одно нажатие, а не перепечатывать оба.
  const swap = el('div', 'acts');
  swap.appendChild(btn('⇄ Поменять местами', 'btn sm sec', () => {
    const f = names.first.value;
    names.first.value = names.last.value;
    names.last.value = f;
  }));
  body.appendChild(swap);

  // Прежние варианты — чтобы было видно, что имя уже правили, и не
  // ходить по кругу.
  (c.nameEdits || []).slice(-3).reverse().forEach(e => {
    body.appendChild(txt('div', 't3', shortDateTime(e.at) + ': ' + e.from + ' → ' + e.to));
  });

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => {
    if (names.first.value.trim().length < 2) { toast('Укажите имя'); return; }
    closeModal();
    act(() => api('adminRenameClient', {
      clientId: c.id, firstName: names.first.value, lastName: names.last.value,
    }), 'Имя изменено');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => {
    const target = guess.first && !guess.last ? names.last : names.first;
    target.focus();
    target.setSelectionRange(target.value.length, target.value.length);
  }, 50);
}

function isoDmy(iso) {
  const s = String(iso || '');
  return s.length >= 10 ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : s;
}

// Объединение двойников. `source` — карточка «с улицы» (её растворяем),
// `preset` — настоящая, если двойник уже известен по имени. Перед
// кнопкой сервер считает, что переедет: администратор видит это до
// нажатия, а не узнаёт после — отменить объединение нельзя.
function openMergeForm(source, preset) {
  const body = el('div');
  body.innerHTML = '<h3>Объединить карточки</h3>'
    + '<div class="m-sub">' + escapeHtml(source.name + ' · ' + fmtPhone(source.phone)) + ' · «с улицы»</div>'
    + '<div class="empty">Всё с этой карточки — брони, записи на тренировки и турниры, постоянные брони, '
    + 'абонементы, неявки и сыгранные игры — переедет в настоящую карточку человека, а эта исчезнет. '
    + 'Имя, телефон, вход и Telegram останутся от настоящей. Отменить нельзя.</div>';

  const result = el('div');
  let ready = null;
  const go = btn('Объединить', 'btn', () => {
    if (!ready) return;
    const targetId = ready;
    closeModal();
    act(() => api('adminMergeClients', { sourceId: source.id, targetId }), 'Карточки объединены');
  });
  go.disabled = true;

  // Выбор сменили, пока считалась прежняя прикидка, — её ответ не нужен.
  let seq = 0;
  const showPreview = async (targetId) => {
    const mine = ++seq;
    ready = null;
    go.disabled = true;
    result.innerHTML = '';
    if (!targetId) return;
    if (targetId === source.id) { result.appendChild(txt('div', 'merge-stop', errorText('same-client'))); return; }
    result.appendChild(txt('div', 'empty', 'Считаю, что переедет…'));
    let res;
    try { res = await api('adminMergePreview', { sourceId: source.id, targetId }); }
    catch (e) {
      if (mine !== seq) return;
      result.innerHTML = '';
      result.appendChild(txt('div', 'merge-stop', errorText(e.code)));
      return;
    }
    if (mine !== seq) return;
    result.innerHTML = '';

    const f = res.found;
    const lines = [];
    if (f.upcoming) lines.push('предстоящие брони: ' + f.upcoming);
    if (f.past) lines.push('прошедшие брони: ' + f.past);
    if (f.invited) lines.push('позван в чужую бронь: ' + f.invited);
    if (f.openPlay) lines.push('записи на тренировки: ' + f.openPlay);
    if (f.series) lines.push('постоянные брони: ' + f.series);
    if (f.waitlist) lines.push('лист ожидания: ' + f.waitlist);
    if (f.tournaments.length) {
      lines.push('турниры: ' + f.tournaments.map(t => '«' + t.title + '»').join(', '));
    }
    if (f.points) lines.push('строки в зачёте очков: ' + f.points);
    if (f.passes) lines.push('абонементы: ' + f.passes + (f.passHours ? ', осталось ' + String(f.passHours).replace('.', ',') + ' ч' : ''));
    if (f.ledger) lines.push('строки журнала абонементов: ' + f.ledger);
    if (f.requests) lines.push('заявки с витрины: ' + f.requests);

    result.appendChild(txt('div', 't1', 'В карточку ' + res.target.name + ', ' + fmtPhone(res.target.phone) + ' переедет:'));
    const ul = el('ul', 'merge-found');
    (lines.length ? lines : ['ничего, кроме самой карточки']).forEach(s => ul.appendChild(txt('li', '', s)));
    result.appendChild(ul);

    const lv = res.level || {};
    if (lv.source != null && lv.target != null && lv.source !== lv.target) {
      result.appendChild(txt('div', 'empty', 'Игровой уровень: остаётся ' + String(lv.target).replace('.', ',')
        + ' настоящей карточки (у «с улицы» было ' + String(lv.source).replace('.', ',') + ').'));
    } else if (lv.source != null && lv.target == null) {
      result.appendChild(txt('div', 'empty', 'Игровой уровень ' + String(lv.source).replace('.', ',')
        + ' переедет с карточки «с улицы».'));
    }

    if (res.conflicts.length) {
      res.conflicts.forEach(c => result.appendChild(txt('div', 'merge-stop', c.kind === 'tournament'
        ? 'Оба записаны в турнир «' + c.title + '» — сначала снимите одну из двух записей в составе турнира.'
        : 'Оба записаны на тренировку «' + c.title + '» ' + (c.date ? isoDmy(c.date) : '')
          + ' — сначала снимите одну из двух записей.')));
      return;
    }
    if (res.blocked) { result.appendChild(txt('div', 'merge-stop', errorText('unknown-reference'))); return; }
    ready = targetId;
    go.disabled = false;
  };

  const picker = clientPicker(body, preset ? preset.id : null, {
    label: 'Настоящая карточка человека',
    placeholder: 'Имя или телефон',
    initialLabel: preset ? preset.name + ' · ' + fmtPhone(preset.phone) : '',
    onChange: (id) => { showPreview(id); },
  });
  body.appendChild(result);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(go);
  body.appendChild(acts);

  showModal(body);
  if (picker.id) showPreview(picker.id);
}

// Временный пароль показываем один раз и крупно: админ диктует его или
// отправляет клиенту, второй раз этот пароль не узнать.
async function resetPassword(c) {
  try {
    const res = await api('resetPassword', { clientId: c.id });
    const body = el('div');
    body.innerHTML = '<h3>Временный пароль</h3>'
      + '<div class="m-sub">' + escapeHtml(c.name + ' · ' + fmtPhone(res.phone)) + '</div>'
      + '<div class="item temp-pass">'
      + '<b>' + escapeHtml(res.temporaryPassword) + '</b></div>'
      + '<div class="empty">Действует ' + res.validHours + ' ч. При первом входе клиент задаст свой пароль. '
      + 'Все прежние входы отключены.</div>';
    const acts = el('div', 'm-acts');
    acts.appendChild(btn('Скопировать', 'btn sec', () => {
      navigator.clipboard.writeText(res.temporaryPassword)
        .then(() => toast('Скопировано')).catch(() => toast('Не удалось скопировать'));
    }));
    acts.appendChild(btn('Готово', 'btn', closeModal));
    body.appendChild(acts);
    showModal(body);
  } catch (e) {
    toast(errorText(e.code), 4000);
  }
}

// ============================================================
// Вкладка: Постоянные брони
// ============================================================

function scheduleRefs(rows) { return rows.map(({ id, revision }) => ({ id, revision })); }
function periodLabel(s) { return 'с ' + shortDate(s.from) + (s.to ? ' по ' + shortDate(s.to) : ' · бессрочно'); }
function cardKey(s) { return (s.scheduleId || s.id) + (s.to && s.to < todayIso() || s.active === false ? '/past' : ''); }
function groupedSchedules(list) {
  const groups = new Map();
  list.forEach(s => {
    const key = cardKey(s);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });
  return groups;
}
function activeSchedules() {
  const today = todayIso();
  return [...groupedSchedules(db.series.filter(s => s.active !== false && (!s.to || s.to >= today))).values()];
}
function scheduleTitle(rows) {
  return [...new Set(rows.map(s => s.title))].join(' / ');
}

function openScheduleOrder(groups) {
  const before = db.scheduleOrder;
  const body = el('div', 'order-editor');
  const list = el('div', 'order-list');
  const actions = el('div', 'm-acts');
  const cancel = btn('Отмена', 'btn sec', closeModal);
  const save = btn('Сохранить порядок', 'btn', async () => {
    save.disabled = cancel.disabled = list.inert = true;
    const result = await act(() => api('adminScheduleOrder', { before, order: ids() }), 'Порядок сохранён');
    if (result && body.isConnected) closeModal();
    save.disabled = cancel.disabled = list.inert = false;
  });
  save.disabled = true;
  actions.append(cancel, save);
  body.append(txt('h3', '', 'Порядок карточек'),
    txt('div', 'm-sub', 'Все действующие карточки без фильтров. Перетащите за точки или нажмите стрелку. Порядок общий для всех администраторов.'),
    list, actions);

  const ids = () => Array.from(list.children, row => row.dataset.id);
  function update() {
    const order = ids();
    save.disabled = order.every((id, i) => id === before[i]);
    Array.from(list.children).forEach((row, i) => {
      row.querySelector('.order-number').textContent = i + 1;
      const [top, up, down] = row.querySelectorAll('button');
      top.disabled = up.disabled = i === 0;
      down.disabled = i === order.length - 1;
    });
  }
  function move(row, to) {
    const button = document.activeElement;
    if (to === 'top') list.prepend(row);
    else if (to === 'up') row.previousElementSibling.before(row);
    else row.nextElementSibling.after(row);
    update();
    if (row.contains(button)) (button.disabled ? row.querySelector('button:enabled') : button).focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }
  before.forEach(id => {
    const rows = groups.get(id);
    const row = el('div', 'order-row');
    row.dataset.id = id;
    const grip = el('div', 'order-grip');
    grip.title = 'Перетащить карточку';
    const name = scheduleTitle(rows);
    const info = el('div', 'order-info');
    const slots = rows.flatMap(s => seriesDays(s).map(day => ({ day, s }))).sort(byWeekTime);
    const days = [...new Set(slots.map(x => WD_SHORT[x.day]))].join(', ');
    const times = new Set(rows.map(s => fmtRange(s.start, s.end)));
    const summary = txt('div', '', days + (times.size === 1 ? ' ' + [...times][0]
      : ' · ' + plural(slots.length, 'занятие', 'занятия', 'занятий')));
    summary.title = slots.map(({ day, s }) => WD_SHORT[day] + ' ' + fmtRange(s.start, s.end)
      + ' · ' + courtName(s.courtId)).join('\n');
    info.append(txt('b', '', name), summary);
    row.append(grip, el('span', 'order-number'), info);
    for (const [to, icon, label] of [['top', '⤒', 'На первое место'], ['up', '↑', 'Выше'], ['down', '↓', 'Ниже']]) {
      const b = btn(icon, 'btn sec', () => move(row, to));
      b.title = label;
      b.setAttribute('aria-label', label + ' — ' + name);
      row.appendChild(b);
    }
    list.appendChild(row);
  });
  update();
  enableOrderDrag(list, update);
  showModal(body);
}

function enableOrderDrag(list, update) {
  let drag, frame;
  // Захват на списке переживает перестановку самой строки. Прокрутка
  // пальцем за заголовок остаётся обычной, тянуть можно только за точки.
  list.addEventListener('pointerdown', e => {
    if (drag || !e.isPrimary || e.button !== 0 || !e.target.closest('.order-grip')) return;
    e.preventDefault();
    const row = e.target.closest('.order-row');
    drag = { row, next: row.nextElementSibling, id: e.pointerId, y: e.clientY, startY: e.clientY, shift: 0,
      offset: e.clientY - row.getBoundingClientRect().top };
    list.setPointerCapture(e.pointerId);
    row.classList.add('dragging');
    frame = requestAnimationFrame(position);
  });
  list.addEventListener('pointermove', e => {
    if (drag && drag.id === e.pointerId) drag.y = e.clientY;
  });
  function position() {
    const { row, y, offset } = drag;
    if (!list.getClientRects().length) return finish(true);
    frame = requestAnimationFrame(position);
    if (drag.lastY == null && Math.abs(y - drag.startY) < 4) return;
    const box = list.getBoundingClientRect();
    const scroll = list.scrollTop;
    if (y < box.top + 36) list.scrollTop -= Math.min(14, (box.top + 36 - y) / 3);
    else if (y > box.bottom - 36) list.scrollTop += Math.min(14, (y - box.bottom + 36) / 3);
    if (drag.lastY === y && list.scrollTop === scroll) return;
    drag.lastY = y;
    const height = row.getBoundingClientRect().height;
    const top = Math.max(box.top, Math.min(box.bottom - height, y - offset));
    // Как только край захваченной карточки проходит середину соседней,
    // освобождаем место. Так крайние позиции доступны и у границ списка.
    let edge = top;
    const next = Array.from(list.children).find(other => {
      if (other === row) { edge = top + height; return false; }
      const rect = other.getBoundingClientRect();
      return edge < rect.top + rect.height / 2;
    }) || null;
    if (row.nextElementSibling !== next) {
      list.insertBefore(row, next);
      update();
    }
    drag.shift += top - row.getBoundingClientRect().top;
    row.style.transform = 'translateY(' + drag.shift + 'px)';
  }
  function finish(cancel) {
    cancelAnimationFrame(frame);
    const { row, next } = drag;
    drag = null;
    if (cancel) list.insertBefore(row, next);
    row.style.transform = '';
    row.classList.remove('dragging');
    update();
  }
  list.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return;
    cancelAnimationFrame(frame);
    drag.y = e.clientY;
    position();
    if (drag) finish(false);
  });
  list.addEventListener('lostpointercapture', e => {
    if (drag && drag.id === e.pointerId) finish(true);
  });
}

function byWeekTime(a, b) {
  return WD_ORDER.indexOf(a.day) - WD_ORDER.indexOf(b.day) || a.s.start.localeCompare(b.s.start);
}
function sameTitle(a, b) {
  const norm = x => x.toLowerCase().trim().replace(/\s+/g, ' ');
  return norm(a) === norm(b);
}
function canJoin(a, b) {
  return cardKey(a[0]) !== cardKey(b[0]) && (a[0].clientId || null) === (b[0].clientId || null)
    && !!a[0].forTournaments === !!b[0].forTournaments;
}
function scheduleSummary(rows) {
  return rows.map(s => s.title + ' · ' + seriesDays(s).map(d => WD_SHORT[d]).join(', ')
    + ' ' + fmtRange(s.start, s.end) + ' · ' + courtName(s.courtId)).join(' / ');
}
function openJoinSchedules(rows) {
  const body = el('div');
  body.append(txt('h3', '', 'Объединить расписания'), txt('p', '', scheduleSummary(rows)),
    txt('div', 'm-sub', 'Выберите карточки с той же привязкой к клиенту. Время, корты, сроки, отмены и переносы сохранятся.'));
  const selected = new Set();
  const confirm = btn('Продолжить', 'btn', () => {
    const sources = [...rows, ...[...selected].flat()];
    const review = el('div');
    review.appendChild(txt('h3', '', 'Объединить в одну карточку?'));
    sources.forEach(s => review.appendChild(txt('div', 'item', scheduleSummary([s]) + ' · ' + periodLabel(s))));
    const acts = el('div', 'm-acts');
    acts.append(btn('Назад', 'btn sec', () => showModal(body)), btn('Подтвердить объединение', 'btn', async () => {
      if (await act(() => api('adminMergeSchedule', { sources: scheduleRefs(sources), confirm: true }),
        'Расписания объединены')) closeModal();
    }));
    review.appendChild(acts);
    showModal(review);
  });
  confirm.disabled = true;
  const match = g => g.some(s => rows.some(x => sameTitle(s.title, x.title)));
  activeSchedules().filter(g => canJoin(rows, g)).sort((a, b) => Number(match(b)) - Number(match(a))).forEach(g => {
    body.appendChild(check(scheduleSummary(g), false, checked => {
      if (checked) selected.add(g); else selected.delete(g);
      confirm.disabled = !selected.size;
    }, (match(g) ? 'Совпадает название · ' : '') + g.map(periodLabel).join(', ')));
  });
  const acts = el('div', 'm-acts');
  acts.append(btn('Отмена', 'btn sec', closeModal), confirm);
  body.appendChild(acts);
  showModal(body);
}

function renderSeries(view) {
  const today = todayIso();
  const all = db.series.slice();
  const active = all.filter(s => !(!!(s.to && s.to < today) || s.active === false));
  const endedCount = groupedSchedules(all).size - groupedSchedules(active).size;

  // Фильтры чисто страничные: серии уже пришли в склейке целиком, и
  // ходить за ними на сервер ради выбора дня незачем.
  const query = (state.seriesQuery || '').trim().toLowerCase();
  const digits = query.replace(/\D/g, '');
  const visible = (state.seriesEnded ? all : active).filter(s => {
    if (state.seriesDay != null && seriesDays(s).indexOf(state.seriesDay) === -1) return false;
    // День и цвет складываются, а не заменяют друг друга: «все синие по
    // вторникам» — обычный вопрос владельца, а «все синие» и «все
    // вторники» по отдельности он задаёт не реже.
    if (state.seriesColor && (s.color || 'grass') !== state.seriesColor) return false;
    if (!query) return true;
    if ((s.title || '').toLowerCase().indexOf(query) !== -1) return true;
    const cl = clientById(s.clientId);
    if (!cl) return false;
    if (cl.name.toLowerCase().indexOf(query) !== -1) return true;
    return !!digits && String(cl.phone).indexOf(digits) !== -1;
  });

  const card = el('div', 'card');
  card.innerHTML = '<h2>Постоянные брони <span class="sub">повторяются каждую неделю</span></h2>';
  const toolbar = el('div', 'acts weekly-toolbar');
  toolbar.append(btn('По тренерам', 'btn sm' + (state.byDay ? ' sec' : ''), () => { state.byDay = false; render(); }),
    btn('По дням недели', 'btn sm' + (state.byDay ? '' : ' sec'), () => { state.byDay = true; render(); }));
  const activeGroups = groupedSchedules(active);
  if (!state.byDay && db.scheduleOrder.length > 1) {
    toolbar.appendChild(btn('Изменить порядок', 'btn sm sec', () => {
      if (db.scheduleOrder.length !== activeGroups.size || db.scheduleOrder.some(id => !activeGroups.has(id))) {
        return toast(errorText('schedule-order-stale'), 5000);
      }
      openScheduleOrder(activeGroups);
    }));
  }
  toolbar.appendChild(btn('Завести постоянную бронь', 'btn sm', () => openSeriesForm()));
  card.appendChild(toolbar);

  // Навигация: к десятку постоянных броней список ещё читается глазами,
  // к сорока — уже нет, а именно столько их набирается за сезон.
  const filters = el('div', 'acts');
  const dayBtn = (label, value) => {
    const b = btn(label, state.seriesDay === value ? 'btn sm' : 'btn sm sec', () => {
      state.seriesDay = value;
      render();
    });
    filters.appendChild(b);
  };
  dayBtn('Все', null);
  WD_ORDER.forEach(i => dayBtn(WD_SHORT[i], i));
  card.appendChild(filters);

  // Второй ряд — по цвету. Цвет в этом клубе значит вид занятия
  // (детская группа, время тренера), и «покажи все детские» — вопрос
  // не реже, чем «что во вторник». Кнопка с подписью из легенды, а
  // без подписи — с названием цвета: пустой квадратик ни о чём.
  const colorRow = el('div', 'acts');
  const colorBtn = (label, value, cls) => {
    const b = btn(label, (state.seriesColor === value ? 'btn sm' : 'btn sm sec') + (cls || ''), () => {
      state.seriesColor = value;
      render();
    });
    colorRow.appendChild(b);
  };
  colorBtn('Любой цвет', null);
  (db.seriesColors || []).forEach(c => {
    const used = all.some(s => (s.color || 'grass') === c.id);
    // Цвет, которым ничего не помечено, в фильтре только мешает.
    if (!used) return;
    colorBtn(c.label || c.name, c.id, ' chip c-' + c.id);
  });
  if (colorRow.children.length > 1) card.appendChild(colorRow);

  const search = document.createElement('input');
  search.placeholder = 'Поиск по названию или клиенту';
  search.value = state.seriesQuery || '';
  search.style.cssText = 'width:100%;margin:8px 0;border:1px solid var(--line);border-radius:9px;padding:8px';
  search.addEventListener('input', () => {
    state.seriesQuery = search.value;
    render();
    // Перерисовка сбрасывает фокус, а человек продолжает печатать.
    const again = view.querySelector('input[placeholder^="Поиск по названию"]');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  });
  card.appendChild(search);

  if (endedCount) {
    const row = el('div', 'acts');
    row.appendChild(btn(state.seriesEnded ? 'Скрыть завершённые' : 'Показать завершённые (' + endedCount + ')',
      'btn sm sec', () => { state.seriesEnded = !state.seriesEnded; render(); }));
    card.appendChild(row);
  }

  if (!all.length) card.appendChild(txt('div', 'empty', 'Постоянных броней нет.'));
  else if (!visible.length) card.appendChild(txt('div', 'empty', 'Под этот фильтр ничего не подходит.'));

  const sorted = visible.flatMap(s => seriesDays(s).filter(d => state.seriesDay == null || d === state.seriesDay)
    .map(day => ({ s, day }))).sort(byWeekTime);
  if (!state.byDay) {
    const positions = new Map(db.scheduleOrder.map((id, i) => [id, i]));
    const rank = s => positions.get(cardKey(s)) ?? positions.size;
    sorted.sort((a, b) => rank(a.s) - rank(b.s));
  }
  const groups = groupedSchedules(state.seriesEnded ? all : active);
  const joinable = activeSchedules();
  const items = new Map();
  let lastDay;
  for (const { s, day } of sorted) {
    const ended = !active.includes(s);
    const key = cardKey(s);
    const rows = groups.get(key);
    const id = state.byDay ? s.id + '/' + day : key;
    if (state.byDay && day !== lastDay) {
      card.appendChild(txt('h3', 'weekly-day', WD_FULL[day]));
      lastDay = day;
    }
    if (!items.has(id)) {
      const it = el('div', 'item weekly-card' + (ended ? ' past' : ''));
      const heading = el('div', 'weekly-title');
      heading.appendChild(txt('div', 't1', scheduleTitle(rows)));
      if (s.forTournaments) heading.appendChild(txt('span', 'pill grey', 'Резерв под турниры'));
      if (ended) heading.appendChild(txt('span', 'pill grey', 'Завершена'));
      const cl = clientById(s.clientId);
      if (cl) heading.appendChild(txt('span', 't2', fmtPhone(cl.phone)));
      const lines = el('div', 'weekly-summary');
      it.append(heading, lines);
      const displayed = state.byDay ? [s] : rows.filter(x => visible.includes(x));
      const upcoming = displayed.flatMap(x => nextOccurrences(x, 3, state.byDay ? day : state.seriesDay)
        .map(date => ({ date, ...seriesSlotOn(x, date) })))
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 3);
      if (upcoming.length) it.appendChild(txt('div', 't2', 'Ближайшие занятия · '
        + upcoming.map(x => shortDate(x.date) + ' в ' + fmtTime(x.start)).join(', ')));
      if (!ended) {
        const acts = el('div', 'acts');
        if (!s.forTournaments) acts.appendChild(colorPicker(rows));
        const partial = rows.length > 1 && (state.byDay || displayed.length < rows.length);
        acts.append(btn(partial ? 'Изменить расписание' : 'Изменить', 'btn sm sec', () => openSeriesForm(rows)),
          btn((rows.every(x => x.from > today) ? 'Удалить' : 'Завершить') + (partial ? ' всё расписание' : ''),
            'btn sm sec', () => openEndSchedule(rows)));
        if (joinable.some(g => canJoin(rows, g))) {
          acts.appendChild(btn('Объединить…', 'btn sm sec', () => openJoinSchedules(rows)));
        }
        it.appendChild(acts);
      }
      items.set(id, lines);
      card.appendChild(it);
    }
    const block = el('div', 'weekly-entry');
    const label = el('div', 'weekly-description');
    const summary = items.get(id);
    if (summary.dataset.day !== String(day)) {
      label.appendChild(txt('b', 'weekly-wd', WD_SHORT[day]));
      summary.dataset.day = String(day);
    } else block.classList.add('weekly-more');
    label.append(txt('b', '', fmtRange(s.start, s.end)),
      txt('span', '', courtName(s.courtId) + (s.courtLocked ? ' ' + LOCK_MARK : '')),
      txt('span', 't2', periodLabel(s)));
    const color = db.seriesColors.find(c => c.id === (s.color || 'grass'));
    if (color?.label) label.appendChild(txt('span', 't2', color.label));
    block.appendChild(label);
    const relevant = d => d >= today && weekday(d) === day && d >= s.from && (!s.to || d <= s.to);
    (s.skipDates || []).filter(relevant).forEach(d => {
      block.appendChild(btn('Снято ' + shortDate(d) + ' в ' + fmtTime(s.start) + ' · Вернуть', 'btn sm sec', () =>
        act(() => api('adminSkipSeries', { seriesId: s.id, date: d, skip: false }), 'Занятие возвращено')));
    });
    (s.moves || []).filter(m => relevant(m.date)).forEach(m => {
      block.appendChild(btn(shortDate(m.date) + ' · ' + fmtRange(m.start, m.end) + ' · ' + courtName(m.courtId || s.courtId)
        + ' · Вернуть как обычно', 'btn sm sec', () =>
        act(() => api('adminMoveSeriesOccurrence', { seriesId: s.id, date: m.date, reset: true }), 'Изменение отменено')));
    });
    summary.appendChild(block);
  }
  view.appendChild(card);

  view.appendChild(renderSeriesLegend());

  // Раньше здесь было объяснение внутреннего устройства — «не
  // разворачивается в отдельные записи». Владельцу оно ничего не давало:
  // ему нужно знать, что нажать, а не как это хранится.
  const note = el('div', 'card');
  note.innerHTML = '<h2>Что нужно знать</h2>'
    + '<div class="empty"><b>Постоянная бронь держит одно и то же время каждую неделю.</b> '
    + 'Завели «вторник, 19:00» — корт занят во все вторники, пока бронь не завершена. '
    + 'Отдельных записей на каждую неделю не появляется, поэтому в сетке дня она '
    + 'показана полосатой клеткой.'
    + '<br><br><b>Пропустить одно занятие</b> — открыть нужный день в сетке и нажать на эту '
    + 'бронь: там кнопки «Снять это занятие» и «Записать вместо них». Время сразу '
    + 'становится свободным. Вернуть снятое занятие можно здесь же, в списке выше.'
    + '<br><br><b>Поправить одно занятие</b> — там же, кнопка «Изменить это занятие»: '
    + 'другое время, другая длительность, другой корт — только на эту дату. Остальные '
    + 'недели остаются как были, а освободившийся кусок уходит в очередь и объявление. '
    + 'Вернуть занятие к обычному времени можно из списка выше.'
    + '<br><br><b>Остановить совсем</b> — кнопка «Завершить» и дата последнего занятия. '
    + 'Всё, что было до неё, остаётся в истории и в отчётах; всё, что после, исчезает '
    + 'из расписания.'
    + '<br><br><b>Снятое занятие не пропадает зря:</b> сначала бот молча пишет тем, кто ждёт '
    + 'это время в очереди, а через полчаса объявление уходит в чат центра. Чат выбирается '
    + 'во вкладке «Настройки»; пока он не выбран, объявления не уходят никуда.</div>';
  view.appendChild(note);
}

// Легенда цветов. Набор цветов закрытый, а вот что каждый значит —
// решает клуб: «синий это детская группа». Держать это в голове может
// только тот, кто цвета и назначал, а по сетке дня ходит вся смена.
//
// Подписи лежат в настройках, поэтому правит их владелец; администратор
// легенду видит и по ней же фильтрует список.
function renderSeriesLegend() {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Что значат цвета <span class="sub">подписи видны всей смене</span></h2>';

  const colors = db.seriesColors || [];
  const owner = ownerRights();
  const fields = {};

  colors.forEach(c => {
    const row = el('div', 'legend-row');
    const dot = el('span', 'swatch c-' + c.id);
    row.appendChild(dot);

    if (owner) {
      const input = document.createElement('input');
      input.value = c.label || '';
      input.maxLength = 40;
      input.placeholder = c.name + ' — что им помечаете';
      input.style.cssText = 'flex:1;min-width:0;border:1px solid var(--line);border-radius:9px;padding:8px';
      fields[c.id] = input;
      row.appendChild(input);
    } else {
      row.appendChild(txt('span', 't2', c.label ? c.label : c.name + ' — без подписи'));
    }

    // Сколько серий этим цветом помечено: пустая строка легенды рядом с
    // «12 броней» — сразу видно, что подписать забыли.
    const used = db.series.filter(s => (s.color || 'grass') === c.id).length;
    row.appendChild(txt('span', 't3', used ? String(used) : '—'));
    card.appendChild(row);
  });

  if (owner) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Сохранить подписи', 'btn sm', () => {
      const legend = {};
      // Шлём карту целиком: очищенное поле должно снимать подпись, а
      // не оставлять прежнюю — сервер выбросит пустые сам.
      colors.forEach(c => { legend[c.id] = fields[c.id].value; });
      saveSchedule('adminUpdateConfig', { patch: { series: { legend } } }, 'Легенда сохранена');
    }));
    card.appendChild(acts);
  }

  card.appendChild(txt('div', 'empty',
    'Цвет виден в сетке дня и в списке выше, а по подписи список фильтруется. '
    + 'Клиентам на сайте цвета не показываются вовсе — там просто «занято».'));
  return card;
}

// Одна форма и на заведение, и на правку: поля те же, а два окна
// разойдутся при первой доработке.
function openSeriesForm(rows = []) {
  const existing = rows[0], today = todayIso();
  const started = rows.some(s => s.from <= today);
  const mixedEnds = rows.some(s => s.to !== existing.to);
  const mixedTitles = rows.some(s => s.title !== existing.title);
  const mixedColors = rows.some(s => s.color !== existing.color);
  const body = el('div', 'weekly-form');
  body.appendChild(txt('h3', '', existing ? 'Изменить расписание' : 'Новая постоянная бронь'));
  body.appendChild(txt('div', 'm-sub', 'Выберите дни недели. Для второго занятия в тот же день нажмите «＋».'));
  const title = textField(body, 'Название', existing?.title || '');
  title.maxLength = 60;
  title.placeholder = 'Например, группа Петрова';
  const similar = el('div');
  body.appendChild(similar);
  if (!existing) title.addEventListener('input', () => {
    similar.replaceChildren();
    const found = activeSchedules().filter(group => group.some(s => sameTitle(s.title, title.value)));
    found.forEach(group => similar.appendChild(btn('Уже есть ' + scheduleSummary(group) + ' · Открыть', 'btn sm sec',
      () => openSeriesForm(group))));
  });
  const dates = el('div', 'weekly-dates');
  body.appendChild(dates);
  const from = document.createElement('input'), to = document.createElement('input');
  from.type = to.type = 'date';
  from.min = today;
  from.value = started ? addDays(today, 1) : rows.map(s => s.from).sort()[0] || today;
  to.value = mixedEnds ? '' : existing?.to || '';
  wrapField(dates, started ? 'Применить изменения с' : 'Начиная с', from);
  wrapField(dates, mixedEnds ? 'По (разные сроки)' : 'По (необязательно)', to);
  if (started) body.appendChild(txt('div', 'weekly-hint', 'До выбранной даты сохраняется прежнее расписание. Завершить отдельное занятие можно кнопкой «×».'));
  let keepEnds = mixedEnds;
  if (mixedEnds) body.appendChild(check('Сохранить сроки каждой строки', true, checked => {
    keepEnds = checked; to.disabled = checked; queueCheck();
  }));
  to.disabled = keepEnds;
  const tabs = el('div', 'weekly-tabs'), list = el('div', 'weekly-lines');
  const reserve = { on: !!existing?.forTournaments };
  const draft = [];
  const remembered = new Map();
  function addLine(day, source, copy) {
    const line = { weekday: day, source: source?.id, start: copy?.start || source?.start || '19:00',
      end: copy?.end || source?.end || '20:00', courtId: source?.courtId ?? null,
      courtLocked: !!source?.courtLocked };
    if (!source && !copy && !startTimes().includes(line.start)) {
      line.start = startTimes()[0];
      line.end = minutesToTime(timeToMinutes(line.start) + db.config.slotStep);
    }
    draft.push(line);
    return line;
  }
  rows.forEach(s => seriesDays(s).forEach(d => addLine(d, s)));
  // После объединения порядок записей в файле может отличаться от времени занятий.
  draft.sort((a, b) => a.start.localeCompare(b.start));
  if (!existing) {
    const first = addLine(weekday(today));
    if (stamp(today, first.start) <= Date.now()) from.value = addDays(today, 1);
  }
  const copyTime = btn('', 'btn sm sec weekly-copy', () => {
    const first = draft[0];
    draft.forEach(l => {
      if (draft.filter(x => x.weekday === l.weekday).length === 1) {
        l.start = first.start; l.end = first.end;
      }
    });
    draw();
  });
  body.append(tabs, list, copyTime);
  const result = el('div', 'weekly-status');
  result.setAttribute('role', 'status');
  body.appendChild(result);
  const clientBox = el('div');
  const picked = clientPicker(clientBox, existing?.clientId, { onChange: () => queueCheck() });
  const colorField = el('div', 'field');
  let color = existing?.color || 'grass', keepColors = mixedColors;
  colorField.appendChild(txt('span', '', mixedColors ? 'Разные цвета · выберите цвет для всех, если нужно' : 'Цвет в сетке'));
  const swatches = el('div', 'swatches');
  (db.seriesColors || []).forEach(c => {
    const b = btn('', 'swatch c-' + c.id + (!keepColors && color === c.id ? ' on' : ''), () => {
      color = c.id; keepColors = false;
      [...swatches.children].forEach(x => x.classList.toggle('on', x === b));
    });
    b.title = colorTitle(c);
    b.setAttribute('aria-label', b.title);
    swatches.appendChild(b);
  });
  colorField.appendChild(swatches);
  body.append(check('Резерв под турниры', reserve.on, checked => {
    reserve.on = checked; clientBox.hidden = colorField.hidden = checked; draw();
  }, 'Уступает турниру весь интервал, открытой тренировке — её время.'), clientBox, colorField);
  clientBox.hidden = colorField.hidden = reserve.on;

  let timer, request = 0, saving = false;
  const actions = el('div', 'm-acts weekly-footer');
  const save = btn('Сохранить', 'btn', () => verify(true));
  const footerNote = txt('span', '', '');
  actions.append(footerNote, btn('Отмена', 'btn sec', closeModal), save);
  body.appendChild(actions);
  function queueCheck() {
    clearTimeout(timer);
    request++;
    result.textContent = 'Проверяем занятость…';
    footerNote.textContent = '';
    result.className = 'weekly-status';
    list.querySelectorAll('.weekly-line').forEach(x => x.classList.remove('invalid'));
    list.querySelectorAll('.weekly-error').forEach(x => x.replaceChildren());
    timer = setTimeout(() => verify(false), 420);
  }
  function draw() {
    tabs.replaceChildren(); list.replaceChildren();
    draft.sort((a, b) => WD_ORDER.indexOf(a.weekday) - WD_ORDER.indexOf(b.weekday));
    WD_ORDER.forEach(day => {
      const current = draft.filter(l => l.weekday === day);
      const toggle = btn(WD_SHORT[day], 'btn sm' + (current.length ? '' : ' sec'), () => {
        if (current.length) {
          remembered.set(day, current);
          current.forEach(l => draft.splice(draft.indexOf(l), 1));
        } else if (remembered.has(day)) draft.push(...remembered.get(day));
        else addLine(day, null, draft[draft.length - 1]);
        draw();
      });
      toggle.setAttribute('aria-pressed', String(!!current.length));
      tabs.appendChild(toggle);
      if (!current.length) return;
      const group = el('div', 'weekly-group');
      const head = el('div', 'weekly-head');
      const plus = btn('＋', 'btn sm sec', () => {
        const last = current[current.length - 1];
        const next = addLine(day, null, last);
        const end = timeToMinutes(last.end);
        if (end < timeToMinutes(db.config.closeTime)) {
          next.start = last.end;
          next.end = minutesToTime(Math.min(end + 60, timeToMinutes(db.config.closeTime)));
        }
        draw();
      });
      plus.title = 'Добавить занятие · ' + WD_SHORT[day];
      plus.setAttribute('aria-label', plus.title);
      head.append(txt('b', '', WD_FULL[day]), plus);
      group.appendChild(head);
      current.forEach((l, i) => group.appendChild(intervalRow(l, i, current.length)));
      list.appendChild(group);
    });
    copyTime.hidden = !draft.length || !draft.some(l => l.weekday !== draft[0].weekday
      && draft.filter(x => x.weekday === l.weekday).length === 1);
    copyTime.textContent = draft.length ? 'Скопировать время ' + WD_SHORT[draft[0].weekday] + ' на дни с одним занятием' : '';
    queueCheck();
  }

  function intervalRow(l, index, count) {
    const line = el('div', 'weekly-line');
    const original = rows.find(s => s.id === l.source);
    if (original && (mixedTitles || mixedEnds || rows.some(s => s.from !== existing.from))) {
      line.appendChild(txt('small', '', (mixedTitles ? original.title + ' · ' : '') + periodLabel(original)));
    }
    const remove = btn('×', 'btn sm sec', () => {
      if (count === 1) remembered.set(l.weekday, [l]);
      draft.splice(draft.indexOf(l), 1); draw();
    });
    remove.title = 'Убрать занятие · ' + WD_SHORT[l.weekday] + ' №' + (index + 1);
    remove.setAttribute('aria-label', remove.title);
    const grid = el('div', 'weekly-grid');
    const start = document.createElement('select'), end = document.createElement('select');
    const court = document.createElement('select');
    startTimes().forEach(t => start.appendChild(opt(t, fmtTime(t))));
    start.value = l.start;
    function fillEnds() {
      end.replaceChildren();
      for (let m = timeToMinutes(l.start) + db.config.slotStep; m <= timeToMinutes(db.config.closeTime); m += db.config.slotStep) {
        const t = minutesToTime(m);
        end.appendChild(opt(t, fmtTime(t)));
      }
      end.value = l.end;
    }
    fillEnds();
    start.addEventListener('change', () => {
      const duration = timeToMinutes(l.end) - timeToMinutes(l.start);
      l.start = start.value;
      l.end = minutesToTime(Math.min(timeToMinutes(l.start) + duration, timeToMinutes(db.config.closeTime)));
      fillEnds(); queueCheck();
    });
    end.addEventListener('change', () => { l.end = end.value; queueCheck(); });
    court.appendChild(opt('', 'Любой'));
    db.courts.forEach(c => court.appendChild(opt(String(c.id), c.name)));
    court.value = l.courtId || '';
    const lock = el('label', 'weekly-lock');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = l.courtLocked;
    cb.addEventListener('change', () => { l.courtLocked = cb.checked; });
    lock.append(cb, ' Корт выбран клиентом');
    lock.hidden = !l.courtId || reserve.on;
    court.addEventListener('change', () => {
      l.courtId = Number(court.value) || null;
      lock.hidden = !l.courtId || reserve.on;
      queueCheck();
    });
    wrapField(grid, 'Начало', start); wrapField(grid, 'Окончание', end); wrapField(grid, 'Корт', court);
    grid.appendChild(remove);
    line.append(grid, lock, el('div', 'weekly-error'));
    return line;
  }

  async function verify(commit) {
    if (saving || !body.isConnected || !body.closest('.backdrop.show')) return;
    clearTimeout(timer);
    const seq = ++request;
    const payload = {
      sources: scheduleRefs(rows), lines: draft, from: from.value, to: to.value || null, keepEnds,
      title: !commit && title.value.trim().length < 2 ? 'Проверка' : title.value.trim(),
      keepTitles: mixedTitles && title.value === existing.title,
      color, keepColors, clientId: reserve.on ? null : picked.id, forTournaments: reserve.on,
    };
    if (commit && title.value.trim().length < 2) { title.focus(); toast('Укажите название'); queueCheck(); return; }
    if (commit) { saving = true; body.inert = true; save.textContent = 'Сохраняем…'; }
    try {
      if (!draft.length) throw { code: 'invalid-weekday' };
      if (!from.value || from.value < today || (to.value && to.value < from.value)
          || from.validity.badInput || to.validity.badInput) throw { code: 'invalid-date' };
      await api(commit ? 'adminSaveSchedule' : 'adminCheckSchedule', payload);
      if (seq !== request || !body.isConnected) return;
      if (commit) {
        closeModal(); await reload(); toast('Расписание сохранено'); return;
      }
      result.className = 'weekly-status good';
      result.textContent = 'Свободно · серии проверены на весь срок, обычные брони на 60 дней от начала.';
      footerNote.textContent = 'Нет конфликтов';
    } catch (e) {
      if (seq !== request || !body.isConnected) return;
      if (e.code === 'unauthorized' || e.code === 'token-revoked') { closeModal(); logout(); return; }
      const errors = e.data?.conflicts || [];
      list.querySelectorAll('.weekly-error').forEach(x => x.replaceChildren());
      list.querySelectorAll('.weekly-line').forEach((line, i) => {
        const hits = errors.filter(x => x.index === i);
        const invalid = hits.length > 0 || e.data?.index === i;
        line.classList.toggle('invalid', invalid);
        if (!invalid) return;
        const note = line.querySelector('.weekly-error');
        if (!hits.length) note.textContent = errorText(e.code);
        hits.forEach(x => note.appendChild(txt('div', '', longDate(x.date) + ' · ' + courtName(x.courtId)
          + ' · ' + fmtRange(x.start, x.end) + ' — ' + x.title)));
      });
      result.className = 'weekly-status bad';
      result.textContent = errors.length ? 'Время занято. Измените выделенные строки или дату начала.' : errorText(e.code);
      footerNote.textContent = 'Проверьте форму';
      if (commit) (list.querySelector('.invalid') || result).scrollIntoView({ block: 'center' });
    } finally {
      if (commit) { body.inert = false; saving = false; save.textContent = 'Сохранить'; }
    }
  }
  from.addEventListener('input', queueCheck); to.addEventListener('input', queueCheck);
  showModal(body); draw();
  body.parentElement.scrollTop = 0;
  if (!existing) title.focus();
}

function openEndSchedule(rows) {
  const body = el('div');
  const future = rows.every(s => s.from > todayIso());
  body.append(txt('h3', '', future ? 'Удалить расписание?' : 'Завершить расписание?'),
    txt('div', 'm-sub', scheduleSummary(rows)),
    txt('p', '', 'После выбранной даты все занятия этой карточки будут сняты. Прошедшие занятия останутся в истории.'));
  const last = document.createElement('input');
  last.type = 'date'; last.min = last.value = todayIso();
  if (!future) wrapField(body, 'Последний день включительно', last);
  const acts = el('div', 'm-acts');
  acts.append(btn('Отмена', 'btn sec', closeModal), btn(future ? 'Удалить' : 'Завершить', 'btn danger', async () => {
    if (await act(() => api('adminEndSchedule', { sources: scheduleRefs(rows), lastDate: last.value, confirm: true }),
      'Расписание завершено')) closeModal();
  }));
  body.appendChild(acts);
  showModal(body);
}

// Привязка к учётке необязательна: у группы её и не бывает. Но если
// человек в клубе есть, связать полезно — тогда в карточке виден телефон.
function clientPicker(parent, initialId, opts) {
  const o = opts || {};
  const state = { id: initialId || null };
  const input = document.createElement('input');
  const current = clientById(initialId);
  // Подпись можно передать готовой: список клиентов в слепке отобран
  // поиском, и нужной карточки в нём может не оказаться, а у двойников
  // одно имя на двоих — различает их только телефон.
  input.value = o.initialLabel || (current ? current.name : '');
  input.placeholder = o.placeholder || 'Имя или телефон — необязательно';
  wrapField(parent, o.label || 'Клиент центра', input);

  const results = el('div');
  parent.appendChild(results);

  const pick = (id) => { state.id = id; if (o.onChange) o.onChange(id); };

  let timer = null;
  input.addEventListener('input', () => {
    // Начали править текст — прежний выбор снят: иначе к серии осталась
    // бы привязана учётка, которую в поле уже не видно.
    pick(null);
    const query = input.value.trim();
    clearTimeout(timer);
    results.innerHTML = '';
    if (query.length < 2) return;
    timer = setTimeout(async () => {
      let found;
      try { found = await api('listClients', { query }); } catch (e) { return; }
      results.innerHTML = '';
      const row = el('div', 'acts');
      // Заблокированных не предлагаем: записать их всё равно нельзя, а в
      // списке они путают — особенно когда однофамильцев несколько.
      const shown = found.clients.filter(c => c.status !== 'blocked').slice(0, 6);
      shown.forEach(c => {
        row.appendChild(btn(c.name + ' · ' + fmtPhone(c.phone), 'btn sm sec', () => {
          pick(c.id);
          input.value = c.name + ' · ' + fmtPhone(c.phone);
          results.innerHTML = '';
        }));
      });
      // Однофамильцев в клубе будет много, и разбирать их по имени
      // бесполезно — поэтому телефон стоит в самой кнопке, а искать по
      // нему можно так же, как по имени (сервер сверяет цифры).
      if (!shown.length) {
        const hint = o.onEmpty ? o.onEmpty(query) : '';
        row.appendChild(txt('span', 't2', hint || 'Никого не нашлось — попробуйте телефон'));
      }
      else if (found.clients.length > shown.length) {
        row.appendChild(txt('span', 't2', 'Показаны первые ' + shown.length
          + ' из ' + found.clients.length + ' — уточните запрос'));
      }
      results.appendChild(row);
    }, 350);
  });

  return state;
}

// Сохранение расписания отличается от прочих действий одним: сервер
// отказывает списком — вот эти брони мешают. Показать этот список важнее,
// чем сказать «не получилось».
async function saveSchedule(action, payload, okText) {
  try {
    await api(action, payload);
    await reload();
    toast(okText);
    return true;
  } catch (e) {
    if (e.code === 'unauthorized' || e.code === 'token-revoked') { logout(); return false; }
    if (e.code === 'bookings-clash' || e.code === 'outside-hours-conflict') {
      showClashes(e.data);
      return false;
    }
    toast(errorText(e.code), 4000);
    return false;
  }
}

function showClashes(data) {
  const body = el('div');
  body.innerHTML = '<h3>Мешают уже заведённые брони</h3>'
    + '<div class="m-sub">Сначала перенесите или отмените их, потом повторите правку.</div>';

  (data.bookings || []).forEach(b => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(longDate(b.date) + ', ' + fmtRange(b.start, b.end)) + '</div>'
      + '<div class="t2">' + escapeHtml(courtName(b.courtId) + (b.who ? ' · ' + b.who : '')) + '</div>';
    body.appendChild(it);
  });

  (data.series || []).forEach(s => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">↻ ' + escapeHtml(s.title) + '</div>'
      + '<div class="t2">' + escapeHtml(seriesSchedule(s, true) + ', ' + fmtRange(s.start, s.end)) + '</div>';
    body.appendChild(it);
  });

  const shown = (data.bookings || []).length + (data.series || []).length;
  if (data.total > shown) {
    body.appendChild(txt('div', 'empty', 'И ещё ' + (data.total - shown) + '. Показаны первые.'));
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Понятно', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Цвет постоянной брони: групповая тренировка одним, индивидуальная
// другим — в сетке дня это видно взглядом, без чтения подписей.
//
// Палитра приходит с сервера и там же проверяется: произвольный цвет
// рано или поздно оказывается нечитаемым или неотличимым от «корт
// закрыт». Клиентам на сайте цвета не показываются вовсе.
function colorPicker(rows) {
  const box = el('div', 'swatches');
  const same = rows.every(s => (s.color || 'grass') === (rows[0].color || 'grass'));
  (db.seriesColors || []).forEach(c => {
    const chosen = same && (rows[0].color || 'grass') === c.id;
    const b = btn('', 'swatch c-' + c.id + (chosen ? ' on' : ''), () => {
      if (!chosen) act(() => api('adminScheduleColor', { sources: scheduleRefs(rows), color: c.id }),
        'Цвет расписания изменён');
    });
    b.title = colorTitle(c);
    b.setAttribute('aria-label', b.title);
    box.appendChild(b);
    if (chosen && c.label) box.dataset.label = c.label;
  });
  return box;
}

function colorTitle(c) {
  return c.label ? c.label + ' (' + c.name.toLowerCase() + ')' : c.name;
}

function nextOccurrences(s, n, day) {
  const out = [];
  const today = todayIso();
  const first = s.from > today ? s.from : today;
  for (let i = 0; i < 60 && out.length < n; i++) {
    const date = addDays(first, i);
    if (s.active === false) break;
    if (day != null && weekday(date) !== day) continue;
    if (s.to && date > s.to) break;
    if (seriesDays(s).indexOf(weekday(date)) === -1) continue;
    if ((s.skipDates || []).indexOf(date) !== -1) continue;
    if (date === today && stamp(date, seriesSlotOn(s, date).start) <= Date.now()) continue;
    out.push(date);
  }
  return out;
}



// ---------- Импорт «Корзин игроков» ----------
//
// Сервер разбирает файл и возвращает предложения. Ставит уровни не он,
// а человек: одно и то же ФИО в корзинах бывает у двух разных игроков,
// и автоматическое проставление здесь означало бы тихо перепутать людей.

async function parseNtrpFile(dataUrl) {
  toast('Разбираем файл…');
  let res;
  try {
    res = await api('adminParseNtrp', { file: dataUrl });
  } catch (e) {
    toast(e.code === 'not-xlsx' ? 'Это не файл Excel (.xlsx)' : errorText(e.code), 4000);
    return;
  }
  showNtrpProposals(res);
}

function showNtrpProposals(res) {
  const body = el('div');
  const s = res.summary;
  body.innerHTML = '<h3>Корзины игроков</h3>'
    + '<div class="m-sub">' + escapeHtml(res.sheets.map(x => x.name + ' — ' + x.count).join(', ')) + '</div>';

  const sum = el('div', 'item');
  sum.innerHTML = '<div class="t1">Всего в файле: ' + s.total + '</div>'
    + '<div class="t2">Совпало с клиентами центра: <b>' + s.match + '</b>'
    + ' · уже стоит такой уровень: ' + s.same
    + ' · требуют решения: ' + s.ambiguous
    + ' · нет в центре: ' + s.unknown + '</div>';
  body.appendChild(sum);

  const ready = res.proposals.filter(p => p.status === 'match' && !p.same);
  const doubtful = res.proposals.filter(p => p.status === 'ambiguous' && p.candidates.length);

  const chosen = new Map();
  ready.forEach(p => chosen.set(p.clientId, p.ntrp));

  if (!ready.length) {
    body.appendChild(txt('div', 'empty',
      'Ставить нечего: совпавших с центром строк нет или уровни уже проставлены.'));
  } else {
    body.appendChild(txt('div', 'section-title', 'Поставим уровень'));
    ready.forEach(p => {
      const row = el('div', 'item');
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;gap:9px;align-items:flex-start;cursor:pointer';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = true; cb.style.marginTop = '3px';
      cb.addEventListener('change', () => {
        if (cb.checked) chosen.set(p.clientId, p.ntrp); else chosen.delete(p.clientId);
      });
      const span = document.createElement('span');
      span.innerHTML = '<b>' + escapeHtml(p.candidates[0].name) + '</b>'
        + ' <span class="pill ok">уровень ' + String(p.ntrp).replace('.', ',') + '</span>'
        + '<div class="t2">в файле: ' + escapeHtml(p.name + ' · ' + p.sheet)
        + (p.currentNtrp != null ? ' · сейчас ' + String(p.currentNtrp).replace('.', ',') : '')
        + '</div>';
      label.appendChild(cb); label.appendChild(span);
      row.appendChild(label);
      body.appendChild(row);
    });
  }

  // Спорные не предлагаем к простановке вовсе — только показываем, где
  // смотреть. Галочка здесь означала бы «мы всё-таки угадали», а мы нет.
  if (doubtful.length) {
    body.appendChild(txt('div', 'section-title', 'Решать вам'));
    body.appendChild(txt('div', 'empty',
      'Одно и то же имя стоит в файле на разных уровнях или совпало с несколькими учётками. '
      + 'Поставьте уровень руками в карточке клиента.'));
    doubtful.forEach(p => {
      const row = el('div', 'item');
      row.innerHTML = '<div class="t1">' + escapeHtml(p.name)
        + ' <span class="pill wait">уровень ' + String(p.ntrp).replace('.', ',') + '</span></div>'
        + '<div class="t2">' + escapeHtml(p.sheet) + ' · кандидаты: '
        + escapeHtml(p.candidates.map(c => c.name + ' ' + fmtPhone(c.phone)).join(', ')) + '</div>';
      body.appendChild(row);
    });
  }

  const acts = el('div', 'm-acts');
  if (ready.length) {
    acts.appendChild(btn('Проставить отмеченные', 'btn', () => {
      const items = [...chosen.entries()].map(([clientId, ntrp]) => ({ clientId, ntrp }));
      if (!items.length) return toast('Ничего не отмечено');
      closeModal();
      act(() => api('adminApplyNtrp', { items }), 'Уровни проставлены');
    }));
  }
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);

  showModal(body);
}

// Игровой уровень в карточке клиента. Проставляет его человек, а не
// импорт: в мужских корзинах «Иванов Дмитрий» стоит и в 6.0, и в 4.5 —
// это два разных игрока, и сопоставить их по ФИО нельзя.
function ntrpField(c) {
  const row = el('div', 'row');
  row.style.marginTop = '8px';
  row.appendChild(txt('span', 't2', 'Игровой уровень:'));

  const sel = ntrpSelect(c.ntrp, '— не знаем —');
  sel.addEventListener('change', () => {
    act(() => api('setClientNtrp', { clientId: c.id, ntrp: sel.value === '' ? null : Number(sel.value) }),
      sel.value === '' ? 'Уровень снят' : 'Уровень сохранён');
  });
  row.appendChild(sel);

  // Где человек внутри деления. Это не второй рейтинг, а уточнение к
  // тому же числу: «в верхней части четвёрки, скоро следующее деление».
  // Своей рукой владелец ставит деление — копилка встаёт на него.
  if (c.level != null && c.ntrp != null && c.level !== c.ntrp) {
    row.appendChild(txt('span', 't2', 'копилка ' + String(c.level).replace('.', ',')
      + ' · ' + plural(c.levelMatches || 0, 'матч', 'матча', 'матчей')));
  }
  row.appendChild(btn('История', 'btn sm sec', () => openLevelHistory(c)));
  return row;
}

// ---------- История игрового уровня ----------
//
// Лента лежит в карточке клиента (`levelLog`), сам клиент видит в
// профиле последние пять записей. Здесь — вся, чтобы на «почему мне
// понизили» ответить по строке: откуда сдвиг и чем объяснён.

function levelMove(e) {
  // Деление сменилось — главное, его и пишем; внутри деления — сдвиг копилки.
  const div = e.ntrpFrom !== e.ntrpTo ? levelNum(e.ntrpFrom) + ' → ' + levelNum(e.ntrpTo) : null;
  const fine = levelNum(e.from) + ' → ' + levelNum(e.to);
  return div && div !== fine ? div + ' (' + fine + ')' : fine;
}

function levelSource(e) {
  if (e.by === 'owner' && !e.tournamentId && !e.openPlay) return 'задан клубом';
  return (e.title || (e.openPlay ? 'тренировка' : 'турнир'))
    + (e.by === 'owner' ? ' · поправка владельца' : '');
}

function openLevelHistory(c) {
  const body = el('div');
  body.innerHTML = '<h3>История игрового уровня</h3>'
    + '<div class="m-sub">' + escapeHtml(c.name) + ' · сейчас ' + levelNum(c.ntrp)
    + (c.level != null && c.level !== c.ntrp ? ' (' + levelNum(c.level) + ')' : '') + '</div>';
  const list = el('div');
  list.appendChild(txt('div', 'empty', 'Загружаем…'));
  body.appendChild(list);
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);

  api('adminLevelLog', { clientId: c.id }).then(r => {
    list.innerHTML = '';
    if (!r.log.length) { list.appendChild(txt('div', 'empty', 'Уровень ещё ни разу не менялся.')); return; }
    const scroll = el('div', 'cross-wrap');
    const table = el('table', 'tbl');
    table.innerHTML = '<thead><tr><th>Когда</th><th>Откуда</th><th>Было → стало</th><th>Почему</th></tr></thead>';
    const tb = document.createElement('tbody');
    r.log.forEach(e => {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>' + escapeHtml(e.at ? isoDmy(e.at) : '') + '</td>'
        + '<td>' + escapeHtml(levelSource(e)) + '</td>'
        + '<td>' + escapeHtml(levelMove(e)) + '</td>'
        + '<td>' + escapeHtml(e.reason || '') + '</td>';
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    scroll.appendChild(table);
    list.appendChild(scroll);
  }).catch(e => { list.innerHTML = ''; list.appendChild(txt('div', 'empty', errorText(e.code))); });
}

// Все сдвиги одного турнира или одной тренировки — после того как
// сводку подтвердили и она закрылась.
function openLevelShift(title, query) {
  const body = el('div');
  body.innerHTML = '<h3>Кого как сдвинуло</h3><div class="m-sub">' + escapeHtml(title) + '</div>';
  const list = el('div');
  list.appendChild(txt('div', 'empty', 'Загружаем…'));
  body.appendChild(list);
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);

  api('adminLevelLog', query).then(r => {
    list.innerHTML = '';
    if (!r.rows.length) { list.appendChild(txt('div', 'empty', 'Записей о сдвигах нет.')); return; }
    const scroll = el('div', 'cross-wrap');
    const table = el('table', 'tbl');
    table.innerHTML = '<thead><tr><th>Игрок</th><th>Было → стало</th><th>Почему</th></tr></thead>';
    const tb = document.createElement('tbody');
    r.rows.forEach(e => {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>' + escapeHtml(e.name) + (e.by === 'owner' ? ' <span class="pill grey">рукой</span>' : '') + '</td>'
        + '<td>' + escapeHtml(levelMove(e)) + '</td>'
        + '<td>' + escapeHtml(e.reason || '') + '</td>';
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    scroll.appendChild(table);
    list.appendChild(scroll);
  }).catch(e => { list.innerHTML = ''; list.appendChild(txt('div', 'empty', errorText(e.code))); });
}

function plural(n, one, few, many) {
  const d10 = n % 10, d100 = n % 100;
  let word = many;
  if (d10 === 1 && d100 !== 11) word = one;
  else if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) word = few;
  return n + ' ' + word;
}

// ============================================================
// Вкладка: Открытые тренировки
// ============================================================
//
// Родилась из живой практики: заявки приходят организатору в личку, он
// сводит их в голове и правит закреплённый пост в группе, дописывая
// фамилии. Болит не отсутствие странички, а эти три ручные операции —
// поэтому вкладка построена вокруг состава, а не вокруг расписания.
//
// Неполный набор система не отменяет сама: она пишет владельцу, а он
// решает. Отсюда и обязательные кнопки — перенести человека, объединить
// два полупустых окна, поменять уровень. Сказать «людей мало» и не дать
// ничего сделать хуже, чем промолчать.

function openPlaySessions() {
  return (db.openplay && db.openplay.sessions) ? db.openplay.sessions : [];
}

function renderOpenPlay(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Открытые тренировки <span class="sub">набор идёт на сайте и в боте</span></h2>';
  view.appendChild(card);

  if (!db.openplay) { card.appendChild(txt('div', 'empty', 'Загружаем…')); return; }

  const acts = el('div', 'acts');
  acts.appendChild(btn('Создать окно', 'btn sm', () => openSessionForm(null, null)));
  // «Собрать день» — не шаблон на четыре окна, а предзаполнение прошлым
  // разом: сколько времени освободилось, столько окон и заводят.
  const sample = lastFilledDay();
  if (sample) {
    acts.appendChild(btn('Собрать день как ' + shortDate(sample.date), 'btn sm sec',
      () => openRepeatDay(sample)));
  }
  card.appendChild(acts);

  const live = openPlaySessions().filter(s => s.status !== 'cancelled');
  const today = db.openplay.today;
  const ahead = live.filter(s => s.date >= today);
  const past = live.filter(s => s.date < today);

  if (!live.length) {
    card.appendChild(txt('div', 'empty',
      'Пока ничего не назначено. Окно занимает корт как обычная бронь — сетка дня это учитывает.'));
    return;
  }

  if (!ahead.length) {
    card.appendChild(txt('div', 'empty', 'Впереди ничего не назначено.'));
  }

  const byDate = (list) => {
    const map = {};
    list.forEach(s => { (map[s.date] = map[s.date] || []).push(s); });
    return map;
  };

  const days = byDate(ahead);
  Object.keys(days).sort().forEach(date => {
    const head = el('div', 'section-title');
    head.textContent = longDate(date);
    view.appendChild(head);

    const wrap = el('div', 'card');
    days[date].forEach(s => wrap.appendChild(sessionRow(s)));

    // Полупустых окон в дне больше одного — самое время предложить их
    // слепить: ровно этот выход владелец и выбирает чаще всего.
    const thin = days[date].filter(s => s.openPlay.taken < db.openplay.minPlayers);
    if (thin.length > 1) {
      const hint = el('div', 'empty');
      hint.textContent = 'В этот день ' + thin.length + ' окна набраны меньше чем на '
        + db.openplay.minPlayers + '. Их можно объединить — кнопка в карточке окна.';
      wrap.appendChild(hint);
    }
    view.appendChild(wrap);
  });

  // Сыгранное — внизу и отдельно: сюда заходят за одним, внести счёт.
  // Выше списка ему не место, вперёд смотрят чаще, чем назад.
  if (past.length) {
    view.appendChild(txt('div', 'section-title', 'Уже сыграно'));
    const wrap = el('div', 'card');
    wrap.appendChild(txt('div', 'empty',
      'Последние дни — чтобы внести результаты. Итоги видны на сайте столько же дней.'));
    const gone = byDate(past);
    Object.keys(gone).sort().reverse().forEach(date => {
      wrap.appendChild(txt('div', 't1', longDate(date)));
      gone[date].forEach(s => wrap.appendChild(sessionRow(s)));
    });
    view.appendChild(wrap);
  }
}

function sessionRow(s) {
  const op = s.openPlay;
  const it = el('div', 'item' + (op.taken < db.openplay.minPlayers ? ' hl' : ''));
  it.dataset.sid = s.id;

  const courts = s.segments.map(x => courtName(x.courtId));
  // Тренировка занимает корты одновременно, поэтому «и», а не стрелка:
  // стрелка означает переход посреди игры, которого здесь нет.
  const parallel = s.segments.every(x => x.start === s.segments[0].start);
  const uniqueCourts = courts.filter((c, i) => courts.indexOf(c) === i).join(parallel ? ' и ' : ' → ');

  // В шапке строки — время, корты и деньги: то, что общее у обоих
  // составов. Всё остальное — внутри блока состава.
  it.innerHTML = '<div class="t1">' + escapeHtml(fmtRange(s.start, s.end))
    + (s.rival ? ' <span class="pill wait">два состава</span>' : '')
    + (s.decidedAt ? ' <span class="pill ok">состав определился</span>' : '') + '</div>'
    + '<div class="t2">' + escapeHtml(uniqueCourts) + ' · ' + money(s.total)
    + (s.openPlay.perPerson ? ' (' + money(s.openPlay.perPerson) + ' с человека)' : '')
    + '</div>';

  it.appendChild(rosterBlock(s, 'main'));

  // Второй состав на том же времени — своим блоком под первым. Играет
  // тот, кто соберётся первым; время при этом занято один раз.
  if (s.rival) {
    it.appendChild(txt('div', 't2', '⚔ Конкурирующий состав — играет тот, кто соберётся первым'));
    it.appendChild(rosterBlock(s, 'alt'));
  }

  // Сыгранное не набирают и не отменяют: набор кончился вместе с игрой,
  // а отмена разослала бы участникам новость о том, что тренировки,
  // на которой они были, не будет. Остаётся правка состава и счёт.
  const over = s.date < db.openplay.today;

  const acts = el('div', 'acts');
  // Правки самого окна здесь больше нет: прежняя кнопка «Изменить»
  // правила подпись и места первого состава, а стояла снаружи, рядом со
  // «Вторым составом» и «Отменить», — и читалась как «изменить
  // тренировку целиком». Теперь правка живёт внутри своего состава, у
  // обоих одинаковая. Время и корты меняются переносом в сетке дня.
  if (!s.rival && !s.decidedAt && !over) {
    acts.appendChild(btn('Второй состав', 'btn sm sec', () => openRivalForm(s)));
  }
  // Окно с двумя составами не сливается: непонятно, чей состав куда
  // переезжает. Кнопку не показываем, а не отказываем после нажатия.
  if (!s.rival && !over
    && openPlaySessions().filter(x => x.date === s.date && x.id !== s.id
      && x.status !== 'cancelled' && !x.rival).length) {
    acts.appendChild(btn('Объединить', 'btn sm sec', () => openMergeSession(s)));
  }
  if (!over) acts.appendChild(btn('Отменить', 'btn sm danger', () => confirmDelete(
    'Отменить тренировку?',
    op.title + ' · ' + longDate(s.date) + ' · ' + fmtRange(s.start, s.end),
    op.taken > 0
      ? 'Записаны ' + op.taken + ' человек. Корт освободится, участникам уйдёт уведомление.'
      : 'Корт освободится.',
    () => act(() => api('adminCancelBooking', { date: s.date, bookingId: s.id, reason: 'Тренировка отменена' }),
      'Тренировка отменена'))));
  it.appendChild(acts);

  return it;
}

// Где пост состава в Telegram и всё ли с ним в порядке. Название чата и
// темы — из списка чатов бота, он приходит только владельцу; остальным —
// просто «в группе».
function postLine(op) {
  const p = op.post;
  if (!p || !p.chatId) return '<div class="t2">📣 В группу не публикуется</div>';
  const chat = db.chats && (db.chats.chats || []).find(c => String(c.id) === String(p.chatId));
  const topic = chat && (chat.topics || []).find(t => String(t.id) === String(p.threadId || ''));
  const where = chat ? chat.title + (topic ? ' · ' + (topic.title || 'тема') : '') : 'группе';
  const state = p.lost ? ' — удалён в группе'
    : p.error ? ' — Telegram отказал: ' + p.error
      : p.messageId ? '' : ' — ещё не выложен';
  return '<div class="t2">📣 Пост в «' + escapeHtml(where) + '»' + escapeHtml(state) + '</div>'
    + maxPostLine(op);
}

// Тот же пост в группе MAX — строкой, когда бот его там ведёт.
function maxPostLine(op) {
  const m = op.max || {};
  const p = m.post;
  if (!p) return '';
  const state = p.lost ? 'удалён в группе'
    : p.error ? 'MAX отказал: ' + p.error
      : p.mid ? 'бот обновляет его сам' : 'ещё не выложен';
  const rp = m.resultsPost;
  const results = rp && rp.mid ? (rp.lost ? ' · результаты удалены в группе'
    : rp.error ? ' · результаты: ' + rp.error : ' · результаты ✓') : '';
  return '<div class="t2">📣 MAX: ' + escapeHtml(state + results) + '</div>';
}

// Картинка итогов в группе: опубликована ли и всё ли с ней в порядке.
function resultsPostLine(op) {
  const rp = op.resultsPost;
  if (!rp || !rp.messageId) return null;
  const state = rp.lost ? ' — удалена в группе'
    : rp.error ? ' — Telegram отказал: ' + rp.error
      : ' — бот обновляет её сам';
  return txt('div', 't2', '🏆 Результаты в группе' + state);
}

// Один состав внутри строки тренировки: счётчик, список, свои кнопки.
// Вынесено отдельно ровно потому, что составов бывает два и рисовать их
// надо одинаково.
function rosterBlock(s, roster) {
  const op = roster === 'alt' ? s.rival : s.openPlay;
  const wrap = el('div', 'item');
  wrap.innerHTML = '<div class="t1">' + escapeHtml(op.title)
    + ' <span class="pill ' + (op.full ? 'ok' : 'wait') + '">'
    + op.taken + ' из ' + op.seats + '</span>'
    + (op.signupsClosed ? ' <span class="pill grey">набор закрыт</span>' : '')
    + (op.format === 'pairs' ? ' <span class="pill ok">парная</span>' : '')
    + (op.format === 'mixed' ? ' <span class="pill ok">микст</span>' : '')
    + '</div>'
    + '<div class="t2">' + escapeHtml(op.level) + '</div>'
    + (op.note ? '<div class="t2 pre">' + escapeHtml(op.note) + '</div>' : '')
    + postLine(op);

  const pairs = op.format === 'pairs' || op.format === 'mixed';
  if (!op.signups.length) wrap.appendChild(txt('div', 'empty', 'Никто ещё не записался.'));
  op.signups.forEach((p, i) => wrap.appendChild(signupRow(s, p, i + 1, false, pairs, roster)));
  op.queue.forEach((p, i) => wrap.appendChild(signupRow(s, p, i + 1, true, pairs, roster)));

  // Одиночки без пары — то, что владельцу осталось разобрать. Кнопка
  // только у владельца: пары сводит он, администратор на стойке — нет.
  const singles = pairs ? op.signups.filter(p => !p.partnerName) : [];
  if (singles.length) {
    wrap.appendChild(txt('div', 't2', 'Без пары: ' + singles.length
      + (singles.length % 2 ? ' — одному пары не хватает' : '')));
  }

  // Кнопки у обоих составов одни и те же и называются одинаково: «этот
  // состав» — то, что внутри рамки. Раньше у первого правка называлась
  // «Изменить» и стояла снаружи, рядом с правкой времени и кортов, — и
  // отличить их можно было только на ощупь.
  // Итоги показываем сразу в строке, как только счёт внесён: ради них
  // владелец на эту вкладку и возвращается после игры.
  if (op.results && op.results.played) wrap.appendChild(resultsView(op));
  const rLine = resultsPostLine(op);
  if (rLine) wrap.appendChild(rLine);
  if (op.levelAppliedAt) {
    const line = el('div', 'acts');
    line.appendChild(txt('span', 't2', '📈 Игровые уровни пересчитаны'));
    if (ownerRights()) {
      line.appendChild(btn('Кого как сдвинуло', 'btn sm sec', () => openLevelShift(
        op.title || 'Тренировка', { bookingId: s.id, rid: op.rid })));
    }
    wrap.appendChild(line);
  }

  const acts = el('div', 'acts');
  acts.appendChild(btn('Записать', 'btn sm', () => openAddSignup(s, roster)));
  if (singles.length >= 2 && ownerRights()) {
    acts.appendChild(btn('Свести в пару', 'btn sm', () => openPairForm(s, singles)));
  }
  acts.appendChild(btn('Изменить состав', 'btn sm sec', () => openSessionForm(s, null, roster)));
  // Результаты нужны и до игры: с пустой таблицей это лист на планшетку,
  // который заполняют ручкой на корте.
  if (op.signups.length >= 2) {
    acts.appendChild(btn(op.results && op.results.played ? 'Правка результатов' : 'Результаты',
      'btn sm sec', () => openResultsForm(s, roster)));
    // Печать — двумя кнопками, как у турнирной сетки: пустой лист вешают
    // на планшетку до игры, заполненный — после. Раньше лист печатался
    // только из окна результатов, и найти его было нельзя.
    if (!(op.results && op.results.tooMany)) {
      acts.appendChild(btn('Пустой лист', 'btn sm sec', () => printResults(s.id, s.date, roster, true)));
      if (op.results && op.results.played) {
        acts.appendChild(btn('Лист с результатами', 'btn sm sec', () => printResults(s.id, s.date, roster, false)));
      }
    }
  }
  // Итоги в группу — картинкой. Первый раз выкладывает человек с правами
  // владельца, дальше бот подменяет картинку сам при каждом сохранении
  // счёта. Кнопка остаётся и после — повторить, если Telegram отказал или
  // сообщение удалили.
  if (ownerRights() && op.results && op.results.played && !op.results.tooMany) {
    const rp = op.resultsPost;
    const posted = rp && rp.messageId && !rp.lost;
    // Пост состава есть и в MAX, а итогов там нет или они упёрлись в
    // отказ — та же кнопка выложит их туда.
    const mx = op.max || {};
    const mxMissing = !!(mx.post && mx.post.mid) && (!mx.resultsPost || !mx.resultsPost.mid || !!mx.resultsPost.error);
    if (!posted || rp.error || mxMissing) {
      acts.appendChild(btn(posted ? 'Обновить результаты в группе' : 'Опубликовать результаты', 'btn sm', () => act(
        () => api('adminOpenPlayResultsPost', { date: s.date, bookingId: s.id, roster: roster === 'alt' ? 'alt' : undefined }),
        posted ? 'Картинка обновлена' : 'Результаты опубликованы в группе')));
    }
  }
  // Игровой уровень — как после турнира: сводка, правка строк рукой и
  // «Согласен». Только одиночная: пары и микст уровень не двигают.
  // Ждать полного круга не нужно — кто-то уходит раньше, и его матчи
  // всё равно сыграны.
  if (ownerRights() && (op.format || 'singles') === 'singles'
      && op.results && op.results.played && !op.levelAppliedAt) {
    const req = { date: s.date, bookingId: s.id, roster: roster === 'alt' ? 'alt' : undefined };
    acts.appendChild(btn('Пересчитать уровни', 'btn sm sec', async () => {
      const res = await act(() => api('adminOpenPlayLevelPreview', req));
      if (!res || !res.levels) return;
      openLevels({ title: 'Тренировка «' + op.title + '» · ' + longDate(s.date) }, res.levels, {
        errors: OPENPLAY_LEVEL_ERRORS,
        apply: overrides => api('adminOpenPlayLevelApply', Object.assign({ overrides }, req)),
      });
    }));
  }
  // Пост в группе можно вытолкнуть руками: удалили в группе, поправили
  // права бота. Само задание этого не делает намеренно.
  const mxPost = op.max && op.max.post;
  if (op.post && op.post.chatId && (op.post.lost || op.post.error || (mxPost && (mxPost.lost || mxPost.error)))) {
    acts.appendChild(btn('Обновить пост', 'btn sm sec', () => act(
      () => api('adminOpenPlayPost', { date: s.date, bookingId: s.id }), 'Пост обновлён')));
  }

  // Распустить можно любой из двух — но только когда их два: одинокий
  // состав это и есть сама тренировка, и снимается она целиком, кнопкой
  // «Отменить» ниже.
  if (s.rival && !s.decidedAt) {
    const other = roster === 'alt' ? s.openPlay : s.rival;
    acts.appendChild(btn('Распустить', 'btn sm danger', () => confirmDelete(
      'Распустить состав «' + op.title + '»?', op.title,
      (op.taken > 0
        ? 'Записанным (' + op.taken + ') уйдёт уведомление, что состав снят. '
        : 'В нём никого нет. ')
      + 'Время останется за составом «' + other.title + '».',
      () => act(() => api('adminUpdateOpenPlay', Object.assign({ date: s.date, bookingId: s.id },
        roster === 'alt' ? { alt: null } : { disband: 'main' })),
      'Состав распущен'))));
  }
  wrap.appendChild(acts);
  return wrap;
}

// Пол в миксте — значком после имени: по нему владелец и сводит пары.
const GENDER_MARK = { m: ' (м)', w: ' (ж)' };

function signupRow(s, p, num, inQueue, pairsFormat, roster) {
  const row = el('div', 't2');
  const g = v => GENDER_MARK[v] || '';
  const who = num + '. ' + surnameFirst(p.name) + g(p.gender)
    + (p.partnerName ? ' + ' + surnameFirst(p.partnerName) + g(p.partnerGender) + ' (пара)' : '')
    + (p.phone ? ' · ' + fmtPhone(p.phone) : '')
    + (p.partnerPhone ? ' / ' + fmtPhone(p.partnerPhone) : '')
    + (p.ntrp ? ' · уровень ' + String(p.ntrp).replace('.', ',') : '');

  row.innerHTML = (inQueue ? '<span class="pill grey">в очереди</span> ' : '')
    + (pairsFormat && !inQueue && !p.partnerName ? '<span class="pill wait">без пары</span> ' : '')
    + escapeHtml(who)
    // Без Telegram человеку придётся звонить руками — это надо видеть
    // до того, как понадеешься на автоматическое уведомление.
    + (p.clientId && !p.hasTelegram ? ' <span class="pill wait">без мессенджера</span>' : '')
    + (!p.clientId ? ' <span class="pill grey">без учётки</span>' : '');

  const acts = el('div', 'acts');
  const owner = ownerRights();
  if (pairsFormat && !inQueue && p.partnerName && owner) {
    acts.appendChild(btn('Разбить пару', 'btn sm sec', () => act(
      () => api('adminSplitPair', { date: s.date, bookingId: s.id, signupId: p.id }),
      'Пара разбита — оба снова без пары')));
  }
  // Одиночке — партнёра сразу из базы: записать и свести одним шагом.
  if (pairsFormat && !inQueue && !p.partnerName && owner) {
    acts.appendChild(btn('Подобрать пару', 'btn sm', () => openAddSignup(s, roster, p)));
  }
  acts.appendChild(btn('Перенести', 'btn sm sec', () => openMoveSignup(s, p)));
  // У пары «Убрать» спрашивает кого: раньше уходили оба разом, молча.
  acts.appendChild(btn('Убрать', 'btn sm sec', () => (p.partnerName
    ? openRemoveFromPair(s, p)
    : act(() => api('adminRemoveSignup', { date: s.date, bookingId: s.id, signupId: p.id }),
      'Снят с тренировки'))));
  row.appendChild(acts);
  return row;
}

function openRemoveFromPair(s, p) {
  const body = el('div');
  body.innerHTML = '<h3>Кого убрать?</h3><div class="m-sub">'
    + escapeHtml(surnameFirst(p.name) + ' + ' + surnameFirst(p.partnerName)) + '</div>';
  body.appendChild(txt('div', 'empty', 'Убрать можно одного — второй останется в составе без пары, '
    + 'и ему можно подобрать нового партнёра. Или обоих разом.'));
  const acts = el('div', 'm-acts');
  const go = (part, text) => () => {
    closeModal();
    act(() => api('adminRemoveSignup', Object.assign({ date: s.date, bookingId: s.id, signupId: p.id },
      part ? { part } : {})), text);
  };
  const lead = surnameFirst(p.name), mate = surnameFirst(p.partnerName);
  acts.appendChild(btn('Только ' + mate, 'btn', go('partner', mate + ' снят, ' + lead + ' без пары')));
  acts.appendChild(btn('Только ' + lead, 'btn', go('lead', lead + ' снят, ' + mate + ' без пары')));
  acts.appendChild(btn('Обоих', 'btn danger', go(null, 'Пара снята с тренировки')));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Два выбора, а не перетаскивание: на телефоне перетаскивание капризное,
// а два нажатия работают везде.
function openPairForm(s, singles) {
  const body = el('div');
  body.innerHTML = '<h3>Свести в пару</h3><div class="m-sub">'
    + escapeHtml(longDate(s.date) + ' · ' + fmtRange(s.start, s.end)) + '</div>';
  const label = p => surnameFirst(p.name) + (GENDER_MARK[p.gender] || '')
    + (p.ntrp ? ' · уровень ' + String(p.ntrp).replace('.', ',') : '');
  const a = document.createElement('select');
  const b = document.createElement('select');
  singles.forEach(p => { a.appendChild(opt(p.id, label(p))); b.appendChild(opt(p.id, label(p))); });
  b.selectedIndex = 1;
  wrapField(body, 'Первый', a);
  wrapField(body, 'Второй', b);
  body.appendChild(txt('div', 'empty', 'Оба увидят пару у себя в кабинете, а у кого есть Telegram — '
    + 'получат сообщение, с кем играют. Разбить пару можно кнопкой у её строки.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Свести', 'btn', () => {
    if (a.value === b.value) return toast('Выберите двух разных людей');
    closeModal();
    act(() => api('adminPairSignups', { date: s.date, bookingId: s.id, signupId: a.value, partnerSignupId: b.value }),
      'Пара сведена');
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// ---------- Результаты тренировки ----------
//
// На корте итог пишут от руки на листе: круговая сетка, в клетке счёт
// геймов, справа очки и место. Здесь то же самое — и ради того же
// листа: пустую таблицу печатают перед игрой, заполненную вносят после.
//
// Очки и места считает сервер. Страница их не пересчитывает нигде,
// включая печать: два расчёта однажды разошлись бы, и спорить с
// напечатанным листом было бы нечем.

// «Фамилия И.» — как в турнирной сетке и на её листе: по фамилии ищут.
function playerLabel(row) {
  return surnameFirst(row.name) + (row.partnerName ? ' / ' + surnameFirst(row.partnerName) : '');
}

// blank — пустой лист на планшетку: имена и пустые клетки, без очков и
// мест, даже если счёт уже внесён.
function resultsTableHtml(op, blank) {
  const r = op.results;
  if (!r || !r.rows || !r.rows.length) return '';
  const n = r.rows.length;
  const played = blank ? 0 : r.played;

  let head = '<tr><th class="rt-name">Участник</th>';
  for (let i = 1; i <= n; i++) head += '<th>' + i + '</th>';
  head += '<th class="rt-sum">Очки</th><th class="rt-sum">Геймы</th><th class="rt-sum">Место</th></tr>';

  const body = r.rows.map(row => {
    let tds = '<td class="rt-name">' + row.no + '. ' + escapeHtml(playerLabel(row)) + '</td>';
    for (let j = 0; j < n; j++) {
      tds += (row.no - 1 === j)
        ? '<td class="rt-self"></td>'
        : '<td>' + (blank ? '' : escapeHtml(row.cells[j] || '')) + '</td>';
    }
    // У несыгранного листа очки пустые, а место сервер ставит только
    // после полного круга или пересчёта уровней. Геймы рядом с очками — ими и решается место
    // при равных очках, без них порядок мест выглядит случайным.
    tds += '<td class="rt-sum">' + (played ? row.points : '') + '</td>'
      + '<td class="rt-sum">' + (played && row.played ? row.gamesFor + ':' + row.gamesAgainst : '') + '</td>'
      + '<td class="rt-sum">' + (played ? (row.place || '') : '') + '</td>';
    return '<tr>' + tds + '</tr>';
  }).join('');

  // `few` — на печати при малом составе клетки выше: лист тот же, места
  // под ручку больше.
  return '<div class="rt-wrap"><table class="rt' + (n <= 5 ? ' few' : '') + '"><thead>' + head
    + '</thead><tbody>' + body + '</tbody></table></div>';
}

function resultsView(op) {
  const box = el('div');
  box.innerHTML = resultsTableHtml(op)
    + '<div class="rt-note">Сыграно ' + op.results.played + ' из ' + op.results.total
    + (op.results.note ? ' · ещё играли: ' + escapeHtml(op.results.note) : '') + '</div>';
  return box;
}

function openResultsForm(s, roster) {
  const which = roster === 'alt' ? 'alt' : 'main';
  const op = which === 'alt' ? s.rival : s.openPlay;

  const body = el('div');
  body.innerHTML = '<h3>Результаты · ' + escapeHtml(op.title) + '</h3>'
    + '<div class="m-sub">' + escapeHtml(longDate(s.date) + ' · ' + fmtRange(s.start, s.end)) + '</div>';
  if (op.levelAppliedAt) {
    body.appendChild(txt('div', 'empty',
      'Игровые уровни по этой тренировке уже пересчитаны — правка счёта на них не повлияет.'));
  }

  // Прежний счёт достаём по паре в любом порядке: в файле он лежит так,
  // как его ввели в прошлый раз, а форма строит пары по списку состава.
  const prev = {};
  (op.matches || []).forEach(m => {
    prev[m.a + '|' + m.b] = { ga: m.ga, gb: m.gb };
    prev[m.b + '|' + m.a] = { ga: m.gb, gb: m.ga };
  });

  const pairs = [];
  const list = op.signups;
  const tooMany = !!(op.results && op.results.tooMany);

  if (tooMany) {
    body.appendChild(txt('div', 'empty',
      'В составе ' + list.length + ' участников — круговой таблицей столько не показать и не '
      + 'напечатать. Итог можно записать строкой ниже.'));
  } else {
    const num = (v) => {
      const i = document.createElement('input');
      i.type = 'number'; i.min = '0'; i.max = '99'; i.inputMode = 'numeric';
      i.value = (v === undefined || v === null) ? '' : String(v);
      return i;
    };
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const known = prev[a.id + '|' + b.id];
        const line = el('div', 'score-row');
        const ga = num(known && known.ga);
        const gb = num(known && known.gb);
        line.appendChild(ga);
        line.appendChild(txt('span', 'score-sep', ':'));
        line.appendChild(gb);
        wrapField(body, playerLabel(a) + ' — ' + playerLabel(b), line);
        pairs.push({ a: a.id, b: b.id, ga, gb });
      }
    }
    body.appendChild(txt('div', 'empty',
      'Счёт в геймах, как на листе. Несыгранное оставьте пустым — таблица покажет пустую клетку.'));
  }

  const note = document.createElement('textarea');
  note.rows = 2;
  note.value = (op.results && op.results.note) || '';
  note.placeholder = 'Баладьян/Берсенев — Юшкевич/Емельянов 2:4';
  wrapField(body, 'Ещё играли — парами или вне сетки', note);

  // Половина счёта — почти наверняка недописанная строка, а не ничья с
  // пустотой. Молча принимать такое нельзя: в таблице она станет «6:0».
  const collect = () => {
    const matches = [];
    for (const p of pairs) {
      const a = p.ga.value.trim(), b = p.gb.value.trim();
      if (a === '' && b === '') continue;
      if (a === '' || b === '') return null;
      matches.push({ a: p.a, b: p.b, ga: Number(a), gb: Number(b) });
    }
    return matches;
  };

  const save = async (andPrint) => {
    const matches = collect();
    if (!matches) { toast('В каком-то матче записана только половина счёта', 4000); return; }
    const res = await act(() => api('adminOpenPlayResults', {
      date: s.date, bookingId: s.id, roster: which, matches, note: note.value,
    }), 'Результаты сохранены');
    if (!res) return;
    closeModal();
    if (andPrint) printResults(s.id, s.date, which);
  };

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => save(false)));
  // Печать всегда после сохранения: печатается ровно то, что лежит в
  // системе, и напечатанный лист не расходится с экраном.
  acts.appendChild(btn('Сохранить и напечатать', 'btn sec', () => save(true)));
  body.appendChild(acts);

  showModal(body);
}

// Лист на бумагу. Данные берём заново из обновлённой ленты: сохранение
// уже прошло, и в старой карточке лежит счёт до правки.
// blank — пустой лист до игры, иначе заполненный.
function printResults(id, date, which, blank) {
  const fresh = openPlaySessions().find(x => x.id === id && x.date === date);
  const op = fresh ? (which === 'alt' ? fresh.rival : fresh.openPlay) : null;
  if (!op) { toast('Тренировка не найдена'); return; }

  const area = document.getElementById('printArea');
  area.innerHTML = '<div class="pr-op"><div class="pr-head"><h2>' + escapeHtml(op.title) + '</h2>'
    + '<div class="pr-sub">'
    + escapeHtml(longDate(fresh.date) + ' · ' + fmtRange(fresh.start, fresh.end) + ' · ' + op.level)
    + '</div></div>'
    + resultsTableHtml(op, blank)
    + (!blank && op.results && op.results.note
      ? '<div class="rt-note">Ещё играли: ' + escapeHtml(op.results.note) + '</div>' : '')
    // Две пустые строки под то, что допишут на корте от руки.
    + '<div class="pr-lines"><div></div><div></div></div></div>';

  // Альбомом: восемь колонок счёта и имя пары в одну строку на книжном
  // листе помещались только мелко, а лист заполняют ручкой на корте.
  setPrintLandscape();
  window.print();
}

// Последний день, где окна уже заводили: он и предлагается как образец.
// Ничего не копится — смотрим то же окно, что и список. Сначала ищем
// среди назначенного впереди, и только если там пусто — среди
// сыгранного: «собрать день как в прошлую субботу» это тот же образец,
// а после длинного перерыва другого и нет. Отменённые окна не в счёт:
// день, где всё отменили, — не образец.
function lastFilledDay() {
  const pick = (list) => {
    const byDate = {};
    list.forEach(s => { (byDate[s.date] = byDate[s.date] || []).push(s); });
    const dates = Object.keys(byDate).sort();
    return dates.length ? { date: dates[dates.length - 1], sessions: byDate[dates[dates.length - 1]] } : null;
  };
  const live = openPlaySessions().filter(s => s.status !== 'cancelled');
  return pick(live.filter(s => s.date >= db.openplay.today)) || pick(live);
}

// ---------- Окна: создание и правка ----------

function openSessionForm(session, preset, roster) {
  const which = roster === 'alt' ? 'alt' : 'main';
  const op = session ? (which === 'alt' ? session.rival : session.openPlay) : null;
  const body = el('div');
  // У существующего окна форма правит именно состав — подпись, уровень,
  // места, — а не время и корты, поэтому так и называется. Второй состав
  // от первого в заголовке отличается своим же названием.
  body.innerHTML = '<h3>' + (session
    ? 'Изменить состав' + (op && op.title ? ' «' + escapeHtml(op.title) + '»' : '')
    : 'Новое окно') + '</h3>'
    + (session ? '<div class="m-sub">' + escapeHtml(longDate(session.date) + ' · ' + fmtRange(session.start, session.end)) + '</div>' : '');

  // Время и корт у существующего окна меняются переносом брони — тем же
  // действием, что и у обычной. Дублировать его здесь значило бы завести
  // вторую, расходящуюся реализацию переноса.
  let inpDate, selStart, selDur;
  if (!session) {
    const fDate = el('label', 'field'); fDate.innerHTML = '<span>Дата</span>';
    inpDate = document.createElement('input'); inpDate.type = 'date';
    inpDate.value = (preset && preset.date) || state.date;
    fDate.appendChild(inpDate); body.appendChild(fDate);

    const fStart = el('label', 'field'); fStart.innerHTML = '<span>Начало</span>';
    selStart = document.createElement('select');
    for (let m = timeToMinutes(db.config.openTime); m < timeToMinutes(db.config.closeTime); m += db.config.slotStep) {
      selStart.appendChild(opt(minutesToTime(m), fmtTime(minutesToTime(m))));
    }
    selStart.value = (preset && preset.start) || '18:00';
    fStart.appendChild(selStart); body.appendChild(fStart);

    const fDur = el('label', 'field'); fDur.innerHTML = '<span>Длительность</span>';
    selDur = document.createElement('select');
    [90, 120, 150, 180, 210, 240].forEach(m => selDur.appendChild(opt(m, hoursText(m))));
    selDur.value = String((preset && preset.durationMinutes) || 150);
    fDur.appendChild(selDur); body.appendChild(fDur);

    // Время из резерва под турниры — одним выбором, как в форме турнира.
    // Турнир отменился, и на его время собирают тренировки, обычно три
    // подряд: после первой в списке остаётся хвост резерва, с него и
    // начинается следующая. Резерв снимать не нужно — он уступит тренировке
    // её время сам, а остаток дня продолжит держать.
    const reserves = (db.tournamentReserves && db.tournamentReserves.reserves) || [];
    if (reserves.length) {
      const pick = document.createElement('select');
      pick.appendChild(opt('', '— своё время —'));
      reserves.forEach((r, i) => {
        const courts = r.courts.length >= (db.courts || []).length
          ? 'оба корта' : r.courts.map(courtName).join(' и ');
        pick.appendChild(opt(String(i), longDate(r.date) + ' · ' + fmtRange(r.start, r.end) + ' · ' + courts));
      });
      pick.addEventListener('change', () => {
        const r = reserves[Number(pick.value)];
        if (!r) return;
        inpDate.value = r.date;
        selStart.value = r.start;
        // Длительность не трогаем, если влезает: тренировка короче
        // резерва, и выбранные два с половиной часа — обычное дело. Не
        // влезает хвост — ужимаем до того, что помещается.
        const room = timeToMinutes(r.end) - timeToMinutes(r.start);
        if (Number(selDur.value) > room) {
          const fit = [...selDur.options].map(o => Number(o.value)).filter(m => m <= room).pop();
          if (fit) selDur.value = String(fit);
        }
      });
      body.insertBefore(wrapFieldNode(el('div'), 'Взять время из резерва под турниры', pick), fDate);
    }

    // Корт не выбирается: тренировка занимает центр целиком. Сказать об
    // этом надо здесь, а не после отказа «время занято».
    body.appendChild(txt('div', 'empty',
      'Тренировка занимает все корты центра на это время, и цена считается за них все. '
      + 'Если хотя бы один корт занят, окно не создастся.'));
  }

  const fTitle = el('label', 'field'); fTitle.innerHTML = '<span>Подпись</span>';
  const inpTitle = document.createElement('input');
  inpTitle.placeholder = 'Групповая тренировка';
  inpTitle.value = op ? op.title : ((preset && preset.title) || '');
  fTitle.appendChild(inpTitle); body.appendChild(fTitle);

  // Формат: в парной и миксте одиночек сводит владелец, таблица и лист —
  // по парам. В миксте при записи называют пол, пара — мужчина и женщина.
  const selFormat = document.createElement('select');
  selFormat.appendChild(opt('singles', 'Одиночки — каждый сам за себя'));
  selFormat.appendChild(opt('pairs', 'Пары — парная игра'));
  selFormat.appendChild(opt('mixed', 'Микст'));
  selFormat.value = (op && op.format) || (preset && preset.format) || 'singles';
  wrapField(body, 'Формат', selFormat);

  const fLevel = el('div', 'field');
  fLevel.innerHTML = '<span>Игровой уровень — пусто значит «любой»</span>';
  const levelRow = el('div', 'row');
  const selMin = ntrpSelect(op ? op.ntrpMin : (preset ? preset.ntrpMin : null), 'от');
  const selMax = ntrpSelect(op ? op.ntrpMax : (preset ? preset.ntrpMax : null), 'до');
  levelRow.appendChild(selMin); levelRow.appendChild(selMax);
  fLevel.appendChild(levelRow); body.appendChild(fLevel);

  const fSeats = el('label', 'field'); fSeats.innerHTML = '<span>Мест</span>';
  const selSeats = document.createElement('select');
  for (let n = 2; n <= db.openplay.maxSeats; n++) selSeats.appendChild(opt(n, String(n)));
  selSeats.value = String(op ? op.seats : ((preset && preset.seats) || db.openplay.defaultSeats));
  fSeats.appendChild(selSeats); body.appendChild(fSeats);

  const fNote = el('label', 'field'); fNote.innerHTML = '<span>Примечание для игроков</span>';
  // Многострочное: сюда пишут целый «формат проведения» на три сотни
  // знаков, и в одну строку его не прочесть и не поправить.
  const inpNote = document.createElement('textarea');
  inpNote.rows = 5;
  inpNote.placeholder = 'Например: с тренером, мячи центра';
  inpNote.value = op ? op.note : '';
  // Тот же предел, что на сервере: лишнее раньше обрезалось молча, и
  // конец примечания пропадал без следа.
  inpNote.maxLength = 300;
  fNote.appendChild(inpNote); body.appendChild(fNote);
  const noteLeft = el('div', 'field-hint');
  const updNoteLeft = () => {
    const left = inpNote.maxLength - inpNote.value.length;
    noteLeft.textContent = left > 0 ? 'Осталось ' + left + ' из ' + inpNote.maxLength
      : 'Больше не поместится — ' + inpNote.maxLength + ' знаков предел';
    noteLeft.classList.toggle('full', left <= 0);
  };
  inpNote.addEventListener('input', updNoteLeft);
  updNoteLeft();
  body.appendChild(noteLeft);

  // Второй состав можно завести сразу: владелец обычно так и вешает —
  // две конкурирующие группы на один хороший вечерний час.
  let rivalTitle = null;
  // «Можно в оба состава» — у пары составов. В новом окне — рядом с полем
  // второго состава, у существующего — когда второй уже есть.
  let both = session ? session.bothAllowed === true : false;
  if (!session) {
    const fRival = el('label', 'field');
    fRival.innerHTML = '<span>Второй состав на это же время — пусто значит «не нужен»</span>';
    rivalTitle = document.createElement('input');
    rivalTitle.placeholder = 'Например: мужская одиночка';
    fRival.appendChild(rivalTitle); body.appendChild(fRival);
    body.appendChild(txt('div', 'empty',
      'Два состава делят одно время: играет тот, кто первым наберётся полностью, '
      + 'второй распускается — записанным уйдёт уведомление. Мест во втором столько же, '
      + 'потом можно поправить.'));
    body.appendChild(bothAllowedCheck(both, v => { both = v; }));
  } else if (session.rival) {
    body.appendChild(bothAllowedCheck(both, v => { both = v; }));
  }

  let closedFlag = op ? !!op.signupsClosed : false;
  if (session) {
    body.appendChild(check('Набор закрыт', closedFlag, v => { closedFlag = v; },
      'С сайта записаться будет нельзя. Администратор поставить сможет.'));
  }

  // Куда выложить пост состава — только у владельца, как у турнира. У
  // остальных поля нет: новая тренировка уйдёт в запомненную тему, а
  // правка публикацию не трогает.
  const telegram = openPlayTelegramFields(body, session ? op : null);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn(session ? 'Сохранить' : 'Создать', 'btn', () => {
    const payloadOp = {
      title: inpTitle.value.trim(),
      format: selFormat.value,
      note: inpNote.value.trim(),
      ntrpMin: selMin.value === '' ? null : Number(selMin.value),
      ntrpMax: selMax.value === '' ? null : Number(selMax.value),
      seats: Number(selSeats.value),
    };
    if (payloadOp.ntrpMin !== null && payloadOp.ntrpMax !== null && payloadOp.ntrpMin > payloadOp.ntrpMax) {
      return toast('Уровень «от» больше, чем «до»');
    }

    closeModal();
    const tgTarget = telegram ? telegram() : undefined;
    if (session) {
      payloadOp.signupsClosed = closedFlag;
      act(() => api('adminUpdateOpenPlay', {
        date: session.date, bookingId: session.id,
        roster: which === 'alt' ? 'alt' : undefined,
        openPlay: payloadOp,
        bothAllowed: session.rival ? both : undefined,
        telegram: tgTarget,
      }), which === 'alt' ? 'Второй состав изменён' : 'Окно изменено');
    } else {
      const rival = rivalTitle && rivalTitle.value.trim();
      if (rival) {
        payloadOp.alt = { title: rival };
        payloadOp.bothAllowed = both;
      }
      act(() => api('adminCreateOpenPlay', {
        date: inpDate.value, start: selStart.value, durationMinutes: Number(selDur.value),
        openPlay: payloadOp,
        telegram: tgTarget,
      }), rival ? 'Окно создано, составов два' : 'Окно создано');
    }
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);

  showModal(body);
}

// Группа и тема для поста состава. Как у турнира: список чатов бот
// набирает сам, приходит он только владельцу — нет его, нет и поля.
// Новой тренировке предлагаем тему, куда ушла прошлая; без неё — чат
// объявлений, куда приглашения шли раньше. Возвращает функцию, отдающую
// { chatId, threadId } (пустой chatId — «не публиковать»), или null.
function openPlayTelegramFields(body, op) {
  if (!db.chats) return null;
  const chats = db.chats.chats || [];
  const box = el('div', 'item');
  box.appendChild(txt('div', 't1', 'Пост в Telegram'));
  body.appendChild(box);
  if (!chats.length) {
    box.appendChild(txt('div', 'empty',
      'Бот пока не видел ни одной группы — публиковать некуда. Добавьте его в группу центра '
      + 'и напишите там что-нибудь: группа появится здесь в течение минуты.'));
    return null;
  }

  const start = op
    ? (op.post && op.post.chatId ? op.post : null)
    : (db.chats.openPlayTarget
      || (db.chats.groupChatId ? { chatId: db.chats.groupChatId, threadId: db.chats.groupThreadId } : null));

  const chatSel = document.createElement('select');
  chatSel.appendChild(opt('', 'Не публиковать'));
  chats.forEach(c => chatSel.appendChild(opt(String(c.id), c.title)));
  chatSel.value = start ? String(start.chatId) : '';
  wrapField(box, 'Группа', chatSel);

  const threadSel = document.createElement('select');
  const fillThreads = (want) => {
    const chat = chats.find(c => String(c.id) === chatSel.value);
    const topics = (chat && chat.topics) || [];
    threadSel.innerHTML = '';
    threadSel.appendChild(opt('', topics.length ? 'Без темы — в общую ленту' : 'Тем в этом чате не видно'));
    topics.forEach(t => threadSel.appendChild(opt(String(t.id), t.title || ('тема №' + t.id))));
    threadSel.value = want || '';
    threadSel.disabled = !topics.length;
  };
  fillThreads(start ? String(start.threadId || '') : '');
  chatSel.addEventListener('change', () => fillThreads(''));
  const threadField = wrapFieldNode(box, 'Тема', threadSel);
  const sync = () => { threadField.style.display = chatSel.value ? '' : 'none'; };
  chatSel.addEventListener('change', sync);
  sync();

  box.appendChild(txt('div', 'empty',
    'Объявление и нумерованный список состава одним сообщением. Бот правит его при каждой записи, '
    + 'а не шлёт новое; у второго состава — свой пост. Выбор запомнится для следующей тренировки.'));

  return () => ({ chatId: chatSel.value, threadId: chatSel.value ? threadSel.value : '' });
}

// Второй состав к уже заведённому окну. Отдельным окошком, а не полем в
// форме правки: это не «настройка тренировки», а решение вешать на час
// вторую группу, и спрашивать надо ровно то, что её отличает.
function openRivalForm(s) {
  const body = el('div');
  body.innerHTML = '<h3>Второй состав</h3>'
    + '<div class="m-sub">' + escapeHtml(longDate(s.date) + ' · ' + fmtRange(s.start, s.end)) + '</div>';
  body.appendChild(txt('div', 'empty',
    'Играет тот состав, который первым наберётся полностью. Второй распускается — '
    + 'записанным уйдёт уведомление. Время центра при этом занято один раз.'));

  const fTitle = el('label', 'field'); fTitle.innerHTML = '<span>Подпись</span>';
  const inpTitle = document.createElement('input');
  inpTitle.placeholder = 'Например: мужская одиночка';
  fTitle.appendChild(inpTitle); body.appendChild(fTitle);

  const fLevel = el('div', 'field');
  fLevel.innerHTML = '<span>Игровой уровень — пусто значит «любой»</span>';
  const levelRow = el('div', 'row');
  const selMin = ntrpSelect(null, 'от');
  const selMax = ntrpSelect(null, 'до');
  levelRow.appendChild(selMin); levelRow.appendChild(selMax);
  fLevel.appendChild(levelRow); body.appendChild(fLevel);

  const fSeats = el('label', 'field'); fSeats.innerHTML = '<span>Мест</span>';
  const selSeats = document.createElement('select');
  for (let n = 2; n <= db.openplay.maxSeats; n++) selSeats.appendChild(opt(n, String(n)));
  selSeats.value = String(s.openPlay.seats);
  fSeats.appendChild(selSeats); body.appendChild(fSeats);

  let both = false;
  body.appendChild(bothAllowedCheck(both, v => { both = v; }));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Завести', 'btn', () => {
    if (inpTitle.value.trim().length < 2) return toast('Укажите подпись состава');
    closeModal();
    act(() => api('adminUpdateOpenPlay', {
      date: s.date, bookingId: s.id,
      bothAllowed: both,
      alt: {
        title: inpTitle.value.trim(),
        seats: Number(selSeats.value),
        ntrpMin: selMin.value === '' ? null : Number(selMin.value),
        ntrpMax: selMax.value === '' ? null : Number(selMax.value),
      },
    }), 'Второй состав заведён');
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Галочка «можно записаться в оба состава». Решает владелец, а не формат:
// две мужские одиночки 3–4 и 4–5 по формату одинаковы, но игрок с 4,0
// годится в обе, а женская и мужская одиночка — соперники за время.
function bothAllowedCheck(value, onChange) {
  return check('Можно записаться в оба состава', value, onChange,
    'Ставьте, когда составы не соперничают за одних людей: одиночка и пары, '
    + 'разные уровни с общей границей. Без галочки человек выбирает один — '
    + 'так правильно для женской и мужской группы на одно время.');
}

function ntrpSelect(value, placeholder) {
  const sel = document.createElement('select');
  sel.appendChild(opt('', placeholder));
  for (let v = 2; v <= 7; v += 0.5) sel.appendChild(opt(String(v), String(v).replace('.', ',')));
  sel.value = value == null ? '' : String(value);
  return sel;
}

// Повтор прошлого дня: форма открывается по одному окну за раз, с уже
// подставленными временем, уровнем и местами. Заводить их пачкой одним
// нажатием было бы удобнее ровно до первого раза, когда освободилось
// не столько же времени, сколько в прошлый раз.
function openRepeatDay(sample) {
  const body = el('div');
  body.innerHTML = '<h3>Собрать день как ' + escapeHtml(shortDate(sample.date)) + '</h3>'
    + '<div class="m-sub">Выберите окно — форма откроется с теми же уровнем, длительностью и числом мест.</div>';

  sample.sessions.forEach(s => {
    const dur = timeToMinutes(s.end) - timeToMinutes(s.start);
    const row = el('div', 'item');
    row.innerHTML = '<div class="t1">' + escapeHtml(fmtRange(s.start, s.end) + ' · ' + s.openPlay.title) + '</div>'
      + '<div class="t2">' + escapeHtml(s.openPlay.level + ' · ' + s.openPlay.seats + ' мест · ' + hoursText(dur)) + '</div>';
    row.appendChild(btn('Взять за образец', 'btn sm sec', () => {
      closeModal();
      openSessionForm(null, {
        date: state.date, start: s.start, durationMinutes: dur,
        title: s.openPlay.title, ntrpMin: s.openPlay.ntrpMin, ntrpMax: s.openPlay.ntrpMax,
        seats: s.openPlay.seats,
      });
    }));
    body.appendChild(row);
  });

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// ---------- Состав ----------

// pairWith — одиночка, которому подбирают партнёра: записанный сразу
// встаёт с ним в пару.
function openAddSignup(s, roster, pairWith) {
  const which = roster === 'alt' ? 'alt' : 'main';
  const target = which === 'alt' ? s.rival : s.openPlay;
  const body = el('div');
  body.innerHTML = '<h3>' + (pairWith ? 'Пара для ' + escapeHtml(surnameFirst(pairWith.name)) : 'Записать на тренировку') + '</h3>'
    + '<div class="m-sub">' + escapeHtml(target.title + ' · ' + longDate(s.date) + ' · ' + fmtRange(s.start, s.end)) + '</div>';

  // Тот же поиск, что и при записи на корт: списком в три сотни имён
  // пользоваться нельзя.
  const guest = el('div');
  const who = clientPicker(body, null, {
    label: 'Клиент',
    placeholder: 'Имя или телефон — пусто значит «по имени»',
    onChange: (id) => { guest.hidden = !!id; },
  });

  // Приезжий с телефоном получает карточку, как в турнире: сервер найдёт
  // его по номеру или заведёт. Без телефона — только имя в составе:
  // карточку без номера не завести.
  const guestNames = nameFieldsInto(guest, '', '');
  const fPhone = el('label', 'field'); fPhone.innerHTML = '<span>Телефон — с ним заведём карточку</span>';
  const inpPhone = document.createElement('input'); attachPhoneMask(inpPhone);
  fPhone.appendChild(inpPhone);
  guest.appendChild(fPhone);
  body.appendChild(guest);

  // Партнёр — из карточек клуба, как при записи парой с сайта: тогда он
  // видит тренировку у себя и получает напоминания. Приезжего без
  // карточки — именем, отдельным полем. В одиночной поля нет вовсе:
  // парой там не записывают.
  let partner = null;
  const inpPair = document.createElement('input');
  const pairsFormat = target.format === 'pairs' || target.format === 'mixed';
  if (!pairWith && pairsFormat) {
    const pairBox = el('div');
    body.appendChild(pairBox);
    const guestPair = el('label', 'field');
    guestPair.innerHTML = '<span>…или приезжий без карточки — имя</span>';
    inpPair.placeholder = 'Имя партнёра';
    guestPair.appendChild(inpPair);
    partner = clientPicker(pairBox, null, {
      label: 'Партнёр — если пришли парой, займут два места',
      placeholder: 'Фамилия или телефон клиента клуба',
      onChange: (id) => { guestPair.hidden = !!id; },
    });
    pairBox.appendChild(guestPair);
  }

  // Микст: пол записанного — по нему сводят пары. Подбирают пару
  // одиночке — пол противоположный, спрашивать незачем.
  let selGender = null;
  if (target.format === 'mixed') {
    selGender = document.createElement('select');
    selGender.appendChild(opt('', '— не знаю —'));
    selGender.appendChild(opt('m', 'Мужчина'));
    selGender.appendChild(opt('w', 'Женщина'));
    if (pairWith && pairWith.gender) selGender.value = pairWith.gender === 'm' ? 'w' : 'm';
    wrapField(body, pairWith ? 'Пол записываемого' : 'Пол (у пары — того, кто записывается первым)', selGender);
  }

  const note = el('div', 'empty');
  note.textContent = pairWith
    ? (target.full ? 'Мест нет — сначала освободите место или добавьте его в «Изменить состав».'
      : 'Записанный сразу встанет в пару с ' + pairWith.name + '.')
    : (target.full
      ? 'Мест нет — запись уйдёт в очередь.'
      : 'Свободно мест: ' + target.left + '.')
      + (s.rival ? ' Человек может стоять только в одном из двух составов.' : '');
  body.appendChild(note);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Записать', 'btn', () => {
    if (!who.id && guestNames.first.value.trim().length < 2) return toast('Найдите клиента или впишите имя');
    if (!who.id && inpPhone.value.trim() && inpPhone.value.replace(/\D/g, '').length < 10) {
      return toast('Проверьте номер телефона');
    }
    if (partner && partner.id && partner.id === who.id) return toast(errorText('same-player'));
    closeModal();
    const okText = pairWith ? 'Записан и сведён в пару' : 'Записан';
    act(() => api('adminAddSignup', {
      date: s.date, bookingId: s.id,
      roster: which === 'alt' ? 'alt' : undefined,
      clientId: who.id || undefined,
      firstName: who.id ? undefined : guestNames.first.value.trim(),
      lastName: who.id ? undefined : guestNames.last.value.trim(),
      phone: who.id ? undefined : inpPhone.value.trim(),
      partnerClientId: partner && partner.id ? partner.id : undefined,
      partnerName: pairWith || (partner && partner.id) ? undefined : (inpPair.value.trim() || undefined),
      gender: selGender && selGender.value ? selGender.value : undefined,
      pairWith: pairWith ? pairWith.id : undefined,
    })).then(res => {
      if (!res) return;
      // Вписанное имя могло разойтись с карточкой, найденной по номеру.
      if (!res.walkIn) { toast(okText); return; }
      toast(okText + (res.walkIn.created ? ' · заведена карточка: ' : ' · найден по телефону: ')
        + res.walkIn.name, 3500);
    });
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

function openMoveSignup(s, p) {
  // В прошедшие окна не переносим: лента теперь показывает и их, но
  // записать человека во вчерашнюю игру нельзя.
  const others = openPlaySessions().filter(x => x.id !== s.id && x.status !== 'cancelled'
    && x.date >= db.openplay.today);
  if (!others.length) return toast('Переносить некуда — других окон нет');

  const body = el('div');
  body.innerHTML = '<h3>Перенести участника</h3>'
    + '<div class="m-sub">' + escapeHtml(p.name + (p.partnerName ? ' + ' + p.partnerName : '')) + '</div>';

  const fTo = el('label', 'field'); fTo.innerHTML = '<span>Куда</span>';
  const selTo = document.createElement('select');
  others.forEach(x => selTo.appendChild(opt(x.id,
    shortDate(x.date) + ' ' + fmtRange(x.start, x.end) + ' · ' + x.openPlay.title
    + ' (' + x.openPlay.taken + '/' + x.openPlay.seats + ')')));
  fTo.appendChild(selTo); body.appendChild(fTo);

  body.appendChild(txt('div', 'empty',
    'Если в новом окне мест нет, человек встанет в его очередь — потерять его перенос не может.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Перенести', 'btn', () => {
    const to = others.find(x => x.id === selTo.value);
    closeModal();
    act(() => api('adminMoveSignup', {
      date: s.date, fromBookingId: s.id, toBookingId: to.id, signupId: p.id,
    }), 'Перенесён');
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

function openMergeSession(s) {
  const others = openPlaySessions().filter(x => x.id !== s.id && x.date === s.date && x.status !== 'cancelled');
  if (!others.length) return toast('Объединять не с чем');

  const body = el('div');
  body.innerHTML = '<h3>Объединить окна</h3>'
    + '<div class="m-sub">Все записанные переедут в «' + escapeHtml(s.openPlay.title) + '», '
    + escapeHtml(fmtRange(s.start, s.end)) + '</div>';

  const fFrom = el('label', 'field'); fFrom.innerHTML = '<span>Откуда забрать людей</span>';
  const selFrom = document.createElement('select');
  others.forEach(x => selFrom.appendChild(opt(x.id,
    fmtRange(x.start, x.end) + ' · ' + x.openPlay.title + ' (' + x.openPlay.taken + ' чел.)')));
  fFrom.appendChild(selFrom); body.appendChild(fFrom);

  body.appendChild(txt('div', 'empty',
    'Корт под опустевшим окном останется занят — отменить его нужно отдельно, если он не нужен. '
    + 'Если мест не хватит, лишние встанут в очередь: увеличьте число мест заранее.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Объединить', 'btn', () => {
    const from = selFrom.value;
    closeModal();
    act(() => api('adminMergeOpenPlay', {
      date: s.date, targetBookingId: s.id, sourceBookingId: from,
    }), 'Окна объединены');
  }));
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Клик по тренировке в сетке дня. Вкладка «День» состава не читает —
// он приходит только с adminOpenPlayWeek, — поэтому отсюда честно
// отправляем на вкладку, где всё есть, а не показываем полупустую
// карточку с «загружаем».
// Из сетки переходим не просто на вкладку, а к самому окну: в дне их
// бывает четыре, и «ищите нужное сами» — ровно та работа, ради которой
// состав и вынесен в клетку.
function openSessionFromGrid(b) {
  state.tab = 'openplay';
  state.focusSession = b.id;
  closeModal();
  reload().catch(() => toast('Не удалось открыть тренировку'));
}

// Подсветка живёт до следующей перерисовки: панель перечитывает себя
// целиком, и снимать её отдельно было бы нечем.
function focusSessionRow() {
  if (!state.focusSession) return;
  const row = document.querySelector('[data-sid="' + state.focusSession + '"]');
  state.focusSession = null;
  if (!row) return;
  row.classList.add('flash');
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ============================================================
// Вкладка: Афиша турниров
// ============================================================
//
// Ведёт афишу только владелец: она говорит от имени клуба, и правку в
// ней видит весь город. Администратору она показывается — знать, что в
// субботу турнир, ему нужно, — но без кнопок.

function renderEvents(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Афиша турниров <span class="sub">видна на главной странице сайта</span></h2>';
  view.appendChild(card);

  if (!db.events) {
    card.appendChild(txt('div', 'empty', 'Загружаем афишу…'));
    return;
  }

  const canEdit = !!db.events.canEdit;

  if (!db.events.events.length) {
    card.appendChild(txt('div', 'empty', canEdit
      ? 'Турниров пока нет. Добавленный появится на главной сразу.'
      : 'Турниров пока нет. Добавить турнир может владелец.'));
  }

  db.events.events.forEach(e => {
    const it = el('div', 'item' + (e.past ? ' past' : ''));
    it.innerHTML = '<div class="t1">' + escapeHtml(e.title)
      + ' <span class="pill ' + (e.past ? 'grey' : 'wait') + '">' + escapeHtml(e.categoryName) + '</span>'
      + (e.past ? ' <span class="pill grey">прошёл</span>' : '') + '</div>'
      + '<div class="t2">' + escapeHtml(longDate(e.date)) + '</div>'
      // Описание — своей строкой и с сохранённой разбивкой: в объявлении
      // турнира несколько абзацев, и приклеенное к дате через точку оно
      // превращалось в кашу.
      + (e.note ? '<div class="t2 pre">' + escapeHtml(e.note) + '</div>' : '');

    if (canEdit) {
      const acts = el('div', 'acts');
      acts.appendChild(btn('Изменить', 'btn sm sec', () => openEventForm(e)));
      acts.appendChild(btn('Удалить', 'btn sm danger', () => confirmDelete(
        'Удалить турнир?', e.title + ' · ' + longDate(e.date),
        'Объявление пропадёт с главной страницы сразу.',
        () => act(() => api('deleteEvent', { id: e.id }), 'Турнир удалён'))));
      it.appendChild(acts);
    }

    card.appendChild(it);
  });

  if (canEdit) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Добавить турнир', 'btn sm', () => openEventForm(null)));
    card.appendChild(acts);
  }

  renderNews(view);
}

// Новости из группы клуба. Модерация здесь доступна любому
// администратору, в отличие от афиши: текст пишет сам клуб в своей
// группе, а здесь решается не «что написать», а «показывать ли».
//
// Владелец может написать новость и сам — если хештег в группе забыли
// или новость нужна сайту, а не чату. Такая сразу на главной и правится
// здесь же; новость из группы правится в Telegram.
function renderNews(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Новости <span class="sub">из группы — черновиком, написанные здесь — сразу на сайт</span></h2>';
  view.appendChild(card);

  if (!db.news) {
    card.appendChild(txt('div', 'empty', 'Загружаем…'));
    return;
  }

  const canWrite = !!db.news.canWrite;

  if (!db.news.enabled) {
    card.appendChild(txt('div', 'empty', 'Сбор новостей из группы выключен в настройках центра.'));
  }

  if (!db.news.news.length) {
    card.appendChild(txt('div', 'empty',
      'Новостей ещё не было. Бот забирает из группы только посты, где есть один из хештегов: '
      + db.news.hashtags.join(', ') + '. Всё остальное в чате он пропускает мимо.'));
  }

  db.news.news.forEach(n => {
    const it = el('div', 'item' + (n.status === 'draft' ? ' hl' : ''));

    const row = el('div', 'goods');
    if (n.photoUrl) {
      const pic = el('div', 'thumb');
      const img = document.createElement('img');
      img.src = n.photoUrl; img.alt = '';
      img.addEventListener('error', () => { pic.innerHTML = ''; pic.classList.add('empty-thumb'); });
      pic.appendChild(img);
      row.appendChild(pic);
    }

    const text = el('div', 'goods-text');
    text.innerHTML = '<div class="t1">'
      + (n.status === 'draft' ? '<span class="pill wait">черновик</span>'
        : '<span class="pill ok">на сайте</span>')
      + (n.source === 'panel' ? ' <span class="pill grey">написана здесь</span>' : '')
      + ' <span class="t2 news-when">' + escapeHtml(shortDateTime(n.postedAt)) + '</span></div>'
      + '<div class="t2 news-text">' + escapeHtml(n.text || '(только фотография)') + '</div>';
    row.appendChild(text);
    it.appendChild(row);

    const acts = el('div', 'acts');
    if (canWrite && n.source === 'panel') {
      acts.appendChild(btn('Изменить', 'btn sm sec', () => openNewsForm(n)));
    }
    if (n.status === 'draft') {
      acts.appendChild(btn('Опубликовать', 'btn sm', () =>
        act(() => api('setNewsStatus', { id: n.id, status: 'published' }), 'Новость на сайте')));
    } else {
      acts.appendChild(btn('Убрать с сайта', 'btn sm sec', () =>
        act(() => api('setNewsStatus', { id: n.id, status: 'draft' }), 'Убрано с сайта')));
    }
    acts.appendChild(btn('Удалить', 'btn sm danger', () => confirmDelete(
      'Удалить новость?', shortDateTime(n.postedAt),
      'Из группы Telegram она никуда не денется, но сюда больше не вернётся.',
      () => act(() => api('deleteNews', { id: n.id }), 'Новость удалена'))));
    it.appendChild(acts);

    card.appendChild(it);
  });

  if (canWrite) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Добавить новость', 'btn sm', () => openNewsForm(null)));
    card.appendChild(acts);
  }
}

// Одна форма и на создание, и на правку. Фотография едет тем же
// запросом, что и текст: у новости, в отличие от позиции каталога, нет
// второго шага, и два запроса подряд были бы лишним холодным стартом.
function openNewsForm(existing) {
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка новости' : 'Написать новость') + '</h3>'
    + '<div class="m-sub">' + (existing
      ? 'Дата новости не изменится — она останется на своём месте в ленте.'
      : 'Появится на главной сразу, в группу Telegram не уходит.') + '</div>';

  const text = document.createElement('textarea');
  text.rows = 6;
  text.maxLength = 1500;
  text.value = existing ? existing.text : '';
  text.placeholder = 'Например: с 5 октября меняются цены на аренду кортов…';
  wrapField(body, 'Текст', text);
  const count = txt('div', 'empty', '');
  const syncCount = () => { count.textContent = text.value.length + ' из 1500 знаков'; };
  text.addEventListener('input', syncCount);
  syncCount();
  body.appendChild(count);

  let photoData = null;
  let dropPhoto = false;
  const photoWrap = el('div', 'field');
  photoWrap.innerHTML = '<span>Фотография — необязательно</span>';
  const preview = el('div', 'thumb big');
  const showPreview = (src) => {
    preview.innerHTML = '';
    preview.classList.toggle('empty-thumb', !src);
    if (!src) return;
    const img = document.createElement('img');
    img.src = src; img.alt = '';
    preview.appendChild(img);
  };
  showPreview(existing && existing.photoUrl);
  photoWrap.appendChild(preview);

  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/jpeg,image/png,image/webp';
  file.addEventListener('change', async () => {
    const chosen = file.files && file.files[0];
    if (!chosen) return;
    try {
      photoData = await shrinkImage(chosen, 1200, db.news.photoMaxBytes);
      dropPhoto = false;
      showPreview(photoData);
    } catch (e) {
      photoData = null;
      toast('Не удалось прочитать файл — нужна фотография', 3600);
    }
  });
  photoWrap.appendChild(file);
  body.appendChild(photoWrap);

  if (existing && existing.photoUrl) {
    body.appendChild(btn('Убрать фотографию', 'btn sm sec', () => {
      photoData = null;
      dropPhoto = true;
      file.value = '';
      showPreview(null);
    }));
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  const save = btn(existing ? 'Сохранить' : 'Опубликовать', 'btn', async () => {
    const hasPhoto = !!photoData || (existing && existing.photoUrl && !dropPhoto);
    if (!text.value.trim() && !hasPhoto) { toast('Нужен текст или фотография'); return; }
    save.disabled = true;

    const payload = { text: text.value };
    if (existing) payload.id = existing.id;
    if (photoData) payload.photo = photoData;
    if (dropPhoto) payload.removePhoto = true;

    // Окно закрываем только после ответа: при отказе или обрыве связи
    // набранный абзац иначе пропал бы вместе с ним.
    try {
      await api('saveNews', payload);
    } catch (e) {
      save.disabled = false;
      if (e.code === 'unauthorized' || e.code === 'token-revoked') { closeModal(); logout(); return; }
      toast(errorText(e.code), 4000);
      return;
    }
    closeModal();
    await act(() => null, existing ? 'Новость изменена' : 'Новость на сайте');
  });
  acts.appendChild(save);
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => text.focus(), 50);
}

// Удаление руками не отменяется, а кнопка стоит рядом с «Изменить» —
// один вопрос дешевле восстановления объявления по памяти.
function confirmDelete(title, subtitle, explain, onYes) {
  const body = el('div');
  body.innerHTML = '<h3>' + escapeHtml(title) + '</h3>'
    + '<div class="m-sub">' + escapeHtml(subtitle) + '</div>'
    + '<div class="empty">' + escapeHtml(explain) + '</div>';
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Удалить', 'btn danger', () => { closeModal(); onYes(); }));
  body.appendChild(acts);
  showModal(body);
}

// Одна форма и на создание, и на правку: поля те же, а два разных окна
// расходятся при первой же доработке.
function openEventForm(existing) {
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка турнира' : 'Новый турнир') + '</h3>'
    + '<div class="m-sub">Появится на главной странице сайта.</div>';

  const date = document.createElement('input');
  date.type = 'date';
  date.value = existing ? existing.date : todayIso();
  wrapField(body, 'Дата', date);

  const title = document.createElement('input');
  title.value = existing ? existing.title : '';
  title.placeholder = 'Например: Кубок «Альфа»';
  wrapField(body, 'Название', title);

  const cat = document.createElement('select');
  Object.keys(db.events.categories).forEach(id => cat.appendChild(opt(id, db.events.categories[id])));
  cat.value = existing ? existing.category : 'challenger';
  wrapField(body, 'Категория участников', cat);

  const note = document.createElement('textarea');
  // Шести строк хватает на объявление целиком — место, условия, ссылка
  // на регистрацию, призы, — и видно, что переносы сохраняются.
  note.rows = 6;
  note.value = existing ? existing.note : '';
  note.placeholder = 'Время начала, взнос, как записаться.\nПереносы строк сохраняются.';
  wrapField(body, 'Подробности — необязательно', note);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn(existing ? 'Сохранить' : 'Добавить', 'btn', () => {
    if (!date.value || title.value.trim().length < 2) { toast('Заполните дату и название'); return; }
    const payload = {
      date: date.value, title: title.value, category: cat.value, note: note.value,
    };
    if (existing) payload.id = existing.id;
    closeModal();
    act(() => api('saveEvent', payload), existing ? 'Турнир изменён' : 'Турнир добавлен');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => title.focus(), 50);
}

// ============================================================
// Вкладка: Каталог
// ============================================================
//
// Ведёт владелец, целиком отсюда, вместе с фотографиями. Если новую
// позицию можно завести только через разработчика, каталог перестанет
// обновляться на второй неделе.

function renderCatalog(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Каталог <span class="sub">витрина на главной странице сайта</span></h2>';
  view.appendChild(card);

  if (!db.catalog) {
    card.appendChild(txt('div', 'empty', 'Загружаем каталог…'));
    return;
  }

  const canEdit = !!db.catalog.canEdit;

  if (!db.catalog.items.length) {
    card.appendChild(txt('div', 'empty', canEdit
      ? 'Каталог пуст. Добавленная позиция появится на главной сразу.'
      : 'Каталог пуст. Наполняет его владелец.'));
  }

  let lastCategory = null;
  db.catalog.items.forEach(item => {
    if (item.category !== lastCategory) {
      card.appendChild(txt('div', 'group', item.categoryName));
      lastCategory = item.category;
    }

    const it = el('div', 'item' + (item.available ? '' : ' past'));
    const row = el('div', 'goods');

    const pic = el('div', 'thumb');
    if (item.photoUrl) {
      const img = document.createElement('img');
      img.src = item.photoUrl;
      img.alt = '';
      // Битая ссылка на фотографию не должна оставлять рваную карточку:
      // бакет мог не отдать файл, а позиция всё равно должна читаться.
      img.addEventListener('error', () => { pic.innerHTML = ''; pic.classList.add('empty-thumb'); });
      pic.appendChild(img);
    } else {
      pic.classList.add('empty-thumb');
    }
    row.appendChild(pic);

    const text = el('div', 'goods-text');
    text.innerHTML = '<div class="t1">' + escapeHtml(item.name)
      + (item.available ? '' : ' <span class="pill grey">снято с продажи</span>') + '</div>'
      + '<div class="t2">' + escapeHtml(priceText(item)) + '</div>'
      + (item.description ? '<div class="t2">' + escapeHtml(item.description.slice(0, 140)) + '</div>' : '');
    row.appendChild(text);
    it.appendChild(row);

    if (canEdit) {
      const acts = el('div', 'acts');
      acts.appendChild(btn('Изменить', 'btn sm sec', () => openCatalogForm(item)));
      acts.appendChild(btn('Удалить', 'btn sm danger', () => confirmDelete(
        'Удалить позицию?', item.name,
        'Она пропадёт с витрины, фотография удалится из хранилища.',
        () => act(() => api('deleteCatalogItem', { id: item.id }), 'Позиция удалена'))));
      it.appendChild(acts);
    }

    card.appendChild(it);
  });

  if (canEdit) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Добавить позицию', 'btn sm', () => openCatalogForm(null)));
    card.appendChild(acts);
    card.appendChild(txt('div', 'empty',
      'Фотография ужимается прямо здесь, в браузере — можно грузить прямо с телефона.'));
  }
}

function priceText(item) {
  const parts = [];
  if (item.options && item.options.length) {
    parts.push(item.options.map(o => o.name + ' — ' + (o.price == null ? 'по запросу' : money(o.price))).join(' · '));
  } else if (item.price == null) {
    parts.push('Цена по запросу');
  } else {
    parts.push(money(item.price) + (item.priceNote ? ' ' + item.priceNote : ''));
  }
  return parts.join(' · ');
}

// Одна форма и на создание, и на правку.
//
// Фотография сохраняется вторым запросом: пока позиции нет, её и не к
// чему прикреплять. Для человека это одно нажатие «Сохранить».
function openCatalogForm(existing) {
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка позиции' : 'Новая позиция') + '</h3>'
    + '<div class="m-sub">Появится на витрине главной страницы.</div>';

  const cat = document.createElement('select');
  Object.keys(db.catalog.categories).forEach(id => cat.appendChild(opt(id, db.catalog.categories[id])));
  cat.value = existing ? existing.category : 'rackets';
  wrapField(body, 'Раздел', cat);

  const name = document.createElement('input');
  name.value = existing ? existing.name : '';
  name.placeholder = 'Например: Ракетка Babolat Pure Drive';
  wrapField(body, 'Название', name);

  const desc = document.createElement('textarea');
  desc.rows = 3;
  desc.value = existing ? existing.description : '';
  desc.placeholder = 'Вес, размер, состояние — что важно знать покупателю';
  wrapField(body, 'Описание — необязательно', desc);

  const price = document.createElement('input');
  price.type = 'number'; price.min = '0'; price.step = '50';
  price.value = existing && existing.price != null ? String(existing.price) : '';
  price.placeholder = 'Пусто — «цена по запросу»';
  wrapField(body, 'Цена, ₽', price);

  const priceNote = document.createElement('input');
  priceNote.value = existing ? existing.priceNote : '';
  priceNote.placeholder = 'например: за штуку, от';
  wrapField(body, 'Приписка к цене — необязательно', priceNote);

  // Свой телефон позиции: у натяжки записывает стрингер, а не
  // администратор, и звонок в центр человека только развернёт. Пусто —
  // кнопки «Позвонить» на витрине не будет, останется заявка.
  const contactPhone = document.createElement('input');
  contactPhone.type = 'tel';
  contactPhone.value = existing ? (existing.contactPhone || '') : '';
  contactPhone.placeholder = '+7 961 515-70-11';
  wrapField(body, 'Телефон для записи — необязательно', contactPhone);

  // Подсказка в поле «Что уточнить» на витрине. Раньше она была одна на
  // весь каталог — про струну 1.25, — и в заявке на тренировку читалась
  // как вопрос не по адресу. Пусто — нейтральная подсказка.
  const commentHint = document.createElement('input');
  commentHint.value = existing ? (existing.commentHint || '') : '';
  commentHint.placeholder = 'например: удобное время или нужна струна 1.25';
  wrapField(body, 'Подсказка в поле «Что уточнить» — необязательно', commentHint);

  // Варианты цены нужны стрингеру: перетяжка для своих, для сторонних и
  // срочная — это три цены одной услуги, а не три услуги.
  const optionsWrap = el('div');
  optionsWrap.appendChild(txt('div', 'field-label', 'Варианты цены — для услуг с несколькими тарифами'));
  const rows = el('div');
  optionsWrap.appendChild(rows);
  ((existing && existing.options.length ? existing.options : [null])).forEach(o => addOptionRow(rows, o));
  optionsWrap.appendChild(btn('Ещё вариант', 'btn sm sec', () => addOptionRow(rows, null)));
  body.appendChild(optionsWrap);

  // Уточняющий вопрос. У натяжки это «Струны — свои или клубные»: без
  // ответа заявка приходила пустой, и администратор выяснял это звонком.
  // Заводится здесь, а не в коде: у следующей услуги вопрос будет свой.
  const q = (existing && existing.question) || null;
  const qWrap = el('div');
  qWrap.appendChild(txt('div', 'field-label', 'Уточняющий вопрос — задаётся в форме заявки'));
  const qName = document.createElement('input');
  qName.value = q ? q.name : '';
  qName.placeholder = 'Например: Струны';
  wrapField(qWrap, 'Вопрос', qName);
  const qAnswers = document.createElement('input');
  qAnswers.value = q ? q.answers.join(', ') : '';
  qAnswers.placeholder = 'Свои, Клубные';
  wrapField(qWrap, 'Ответы через запятую — от двух до четырёх', qAnswers);
  qWrap.appendChild(txt('div', 'empty',
    'Пусто — вопроса не будет. Если вопрос задан, заявку без ответа система не примет.'));
  body.appendChild(qWrap);

  const available = check('В продаже', existing ? existing.available : true, () => {},
    'Снятая позиция остаётся здесь, но с витрины пропадает.');
  const availableBox = available.querySelector('input');
  body.appendChild(available);

  // Фотография
  let photoData = null;
  const photoWrap = el('div', 'field');
  photoWrap.innerHTML = '<span>Фотография</span>';
  const preview = el('div', 'thumb big');
  if (existing && existing.photoUrl) {
    const img = document.createElement('img');
    img.src = existing.photoUrl; img.alt = '';
    preview.appendChild(img);
  } else {
    preview.classList.add('empty-thumb');
  }
  photoWrap.appendChild(preview);

  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/jpeg,image/png,image/webp';
  file.addEventListener('change', async () => {
    const chosen = file.files && file.files[0];
    if (!chosen) return;
    try {
      photoData = await shrinkImage(chosen, 1200, db.catalog.photoMaxBytes);
      preview.innerHTML = '';
      preview.classList.remove('empty-thumb');
      const img = document.createElement('img');
      img.src = photoData; img.alt = '';
      preview.appendChild(img);
    } catch (e) {
      photoData = null;
      toast('Не удалось прочитать файл — нужна фотография', 3600);
    }
  });
  photoWrap.appendChild(file);
  body.appendChild(photoWrap);

  if (existing && existing.photoUrl) {
    body.appendChild(btn('Убрать фотографию', 'btn sm sec', () => {
      closeModal();
      act(() => api('removeCatalogPhoto', { id: existing.id }), 'Фотография убрана');
    }));
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  const save = btn(existing ? 'Сохранить' : 'Добавить', 'btn', async () => {
    if (name.value.trim().length < 2) { toast('Укажите название'); return; }
    save.disabled = true;

    const payload = {
      category: cat.value,
      name: name.value,
      description: desc.value,
      price: price.value === '' ? null : Number(price.value),
      priceNote: priceNote.value,
      contactPhone: contactPhone.value,
      commentHint: commentHint.value,
      options: readOptionRows(rows),
      question: {
        name: qName.value,
        answers: qAnswers.value.split(',').map(s => s.trim()).filter(Boolean),
      },
      available: availableBox.checked,
    };
    if (existing) payload.id = existing.id;

    closeModal();
    await act(async () => {
      const res = await api('saveCatalogItem', payload);
      if (photoData) await api('setCatalogPhoto', { id: res.item.id, photo: photoData });
      return res;
    }, existing ? 'Позиция изменена' : 'Позиция добавлена');
  });
  acts.appendChild(save);
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => name.focus(), 50);
}

function addOptionRow(wrap, option) {
  const row = el('div', 'opt-row');
  const name = document.createElement('input');
  name.placeholder = 'Например: для клиентов центра';
  name.value = option ? option.name : '';
  const price = document.createElement('input');
  price.type = 'number'; price.min = '0'; price.step = '50';
  price.placeholder = '₽';
  price.value = option && option.price != null ? String(option.price) : '';
  row.appendChild(name); row.appendChild(price);
  wrap.appendChild(row);
}

function readOptionRows(wrap) {
  return Array.prototype.map.call(wrap.querySelectorAll('.opt-row'), row => {
    const inputs = row.querySelectorAll('input');
    return { name: inputs[0].value, price: inputs[1].value === '' ? null : Number(inputs[1].value) };
  }).filter(o => o.name.trim());
}

// Фотографию ужимаем в браузере: в тело запроса к функции не должно
// уезжать восемь мегабайт прямо с телефона, а витрине хватает 1200
// пикселей по длинной стороне.
function shrinkImage(file, maxSide, maxBytes) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read-failed'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('not-an-image'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        // Прозрачный PNG на белом: иначе прозрачность станет чёрной.
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        let quality = 0.85;
        let out = canvas.toDataURL('image/jpeg', quality);
        while (out.length * 0.75 > (maxBytes || 1500000) && quality > 0.4) {
          quality -= 0.12;
          out = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(out);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ============================================================
// Вкладка: Турниры
// ============================================================
//
// Карточку и жеребьёвку ведёт владелец, счёт вбивает любой
// администратор: турнир идёт в выходные, а владелец в это время играет
// сам. Права проверяет сервер, здесь только показ кнопок.
//
// Экран двухуровневый: перечень турниров и открытый турнир. Открытый
// приезжает отдельной частью склейки, потому что круговой на
// шестнадцать человек — это сто двадцать матчей, и таскать их вместе
// с перечнем незачем.

const T_STATUS = {
  signup: '<span class="pill wait">идёт запись</span>',
  groups: '<span class="pill ok">групповой этап</span>',
  playoff: '<span class="pill ok">плей-офф</span>',
  finished: '<span class="pill grey">завершён</span>',
};

// Разряд турнира одним списком: внутри это разряд (`kind`) и пол
// (`gender`). Ключ пар — с приставкой `d-`.
const T_DIVISIONS = {
  m: 'одиночный мужской',
  w: 'одиночный женский',
  'd-m': 'парный мужской',
  'd-w': 'парный женский',
  'd-mixed': 'микст',
};
const T_DIVISIONS_PAIRS = { 'd-m': true, 'd-w': true, 'd-mixed': true };

function divisionOf(t) {
  if (t.kind === 'doubles') return t.gender ? 'd-' + t.gender : '';
  return t.gender && t.gender !== 'mixed' ? t.gender : '';
}

const T_SCORING = {
  set1: 'один сет',
  set2: 'два сета',
  proset8: 'про-сет до 8',
};

// Места словами — для подписи «Только третьи места» в настройке БЕТА.
const PLACE_WORDS = {
  2: 'вторые', 3: 'третьи', 4: 'четвёртые', 5: 'пятые',
  6: 'шестые', 7: 'седьмые', 8: 'восьмые', 9: 'девятые',
};

function tournamentDates(t) {
  const days = t.dateFrom === t.dateTo ? longDate(t.dateFrom)
    : longDate(t.dateFrom) + ' — ' + longDate(t.dateTo);
  // Время показываем через fmtTime: клубные сутки уходят за полночь, и
  // «25:00» человеку писать нельзя.
  if (t.dateFrom !== t.dateTo || !t.timeFrom) return days;
  return days + ', ' + fmtTime(t.timeFrom) + (t.timeTo ? '–' + fmtTime(t.timeTo) : '');
}

function renderTournaments(view) {
  if (state.tournamentId) { renderTournamentCard(view); return; }

  const card = el('div', 'card');
  card.innerHTML = '<h2>Турниры <span class="sub">сетка видна клиентам на отдельной странице</span></h2>';
  view.appendChild(card);

  if (!db.tournaments) {
    card.appendChild(txt('div', 'empty', 'Загружаем турниры…'));
    return;
  }

  const canEdit = !!db.tournaments.canEdit;
  const list = db.tournaments.tournaments || [];

  if (!list.length) {
    card.appendChild(txt('div', 'empty', canEdit
      ? 'Турниров пока нет. Заведённый сразу откроется для записи.'
      : 'Турниров пока нет. Заводит их владелец.'));
  }

  list.forEach(t => {
    const it = el('div', 'item' + (t.status === 'finished' ? ' past' : ''));
    it.innerHTML = '<div class="t1">' + escapeHtml(t.title) + ' '
      + (T_STATUS[t.status] || '') + '</div>'
      + '<div class="t2">' + escapeHtml(tournamentDates(t))
      + ' · ' + escapeHtml(t.level)
      + ' · ' + (t.kind === 'doubles' ? 'пар ' : '') + t.taken + ' из ' + t.maxParticipants
      + (t.fee ? ' · взнос ' + t.fee + ' ₽' : ' · без взноса')
      + (t.signupsClosed ? ' · запись закрыта' : '') + '</div>';

    if (t.autoFinishAt) it.appendChild(txt('div', 't2', 'Автозавершение · ' + shortDateTime(t.autoFinishAt)));
    const acts = el('div', 'acts');
    acts.appendChild(btn('Открыть', 'btn sm', () => {
      state.tournamentId = t.id;
      // Матчи открытого турнира в слепке ещё не лежат — дочитываем.
      reload().catch(() => toast('Не удалось загрузить турнир'));
    }));
    if (canEdit) {
      acts.appendChild(btn('Изменить', 'btn sm sec', () => editTournament(t.id)));
      acts.appendChild(btn('Удалить', 'btn sm danger', () => confirmDelete(
        'Удалить турнир?', t.title + ' · ' + tournamentDates(t),
        'Пропадут состав, жеребьёвка и все результаты. Отменить это нельзя.',
        () => act(() => api('adminDeleteTournament', { id: t.id }), 'Турнир удалён'))));
    }
    it.appendChild(acts);
    card.appendChild(it);
  });

  if (canEdit) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Новый турнир', 'btn sm', () => openTournamentForm(null)));
    card.appendChild(acts);
  }

  renderTourPoints(view, canEdit);
}

// Строка списка — это сводка: формата, счёта и подробностей в ней нет, и
// форма на ней падала молча, кнопка казалась неживой. Правим полный
// турнир — открываем карточку, и форма встаёт поверх неё.
async function editTournament(id) {
  state.tournamentId = id;
  try {
    await reload();
  } catch (e) {
    toast('Не удалось загрузить турнир');
    return;
  }
  if (db.tournament && db.tournament.id === id) openTournamentForm(db.tournament);
}

// Зачёт очков — второй картой на той же вкладке. Устроен как таблицы
// владельца в Excel: строка на человека, колонка на турнир, сумма
// справа, места диапазонами при равенстве.
// Сколько строк зачёта видно сразу — остальные кнопкой «Показать всех».
const POINTS_TOP = 10;

function renderTourPoints(view, canEdit) {
  const data = db.tourPoints;
  const canCarry = canEdit && data && data.season === '2026' && data.tables?.length > 0;
  const card = el('div', 'card');
  card.innerHTML = '<h2>Зачёт очков <span class="sub">по итогам турниров сезона</span></h2>';
  view.appendChild(card);

  if (!data) { card.appendChild(txt('div', 'empty', 'Загружаем зачёт…')); return; }

  if ((data.seasons || []).length > 1) {
    const sel = document.createElement('select');
    data.seasons.forEach(s => sel.appendChild(opt(s, s + ' год')));
    sel.value = data.season;
    sel.addEventListener('change', () => {
      state.season = sel.value;
      reload().catch(() => toast('Не удалось загрузить зачёт'));
    });
    const row = el('div', 'row');
    row.appendChild(txt('span', 't2', 'Сезон:'));
    row.appendChild(sel);
    card.appendChild(row);
  }

  if (!(data.tables || []).length) {
    card.appendChild(txt('div', 'empty',
      'Очков пока нет. Они начисляются, когда завершён турнир с выбранными '
      + 'категорией и составом играющих.'));
  }

  // Зачётов за сезон до двенадцати: пол × разряд × категория. Друг под
  // другом они превращали вкладку в простыню, поэтому на экране один —
  // выбранный в списке. Выбор помнится до перезагрузки и сезона не
  // зависит: «мужской парный» ищут и в прошлом году.
  // Порядок списка: одиночные, потом парные; мужской, потом женский; по
  // категории. Ключ — «пол-разряд-cКатегория».
  const rank = key => {
    const [g, kind, c] = String(key).split('-');
    return (kind === 'doubles' ? 100 : 0) + (g === 'w' ? 10 : 0) + (Number(String(c).slice(1)) || 0);
  };
  const tables = (data.tables || []).slice().sort((a, b) => rank(a.key) - rank(b.key));
  const current = tables.find(x => x.key === state.pointsTable) || tables[0];
  if (tables.length > 1) {
    const pick = document.createElement('select');
    tables.forEach(x => pick.appendChild(opt(x.key, x.label + ' — ' + plural(x.rows.length, 'человек', 'человека', 'человек'))));
    pick.value = current.key;
    pick.addEventListener('change', () => { state.pointsTable = pick.value; render(); });
    wrapField(card, 'Зачёт', pick);
  }

  (current ? [current] : []).forEach(table => {
    const box = el('div', 'item');
    box.appendChild(txt('div', 't1', table.label));

    // За сезон в таблице оказываются все, кто сыграл хоть один турнир, —
    // десятки строк. Поэтому сначала первые десять и поиск по фамилии, а
    // остальные — кнопкой. Раскрытие и поиск помнятся до перезагрузки:
    // после правки переноса панель перерисовывается и не должна
    // сворачивать таблицу обратно.
    const key = data.season + ':' + table.key;
    const look = state.pointsView[key] || (state.pointsView[key] = { all: false, q: '' });
    const search = document.createElement('input');
    search.placeholder = 'Поиск по фамилии или имени';
    search.value = look.q;
    if (table.rows.length > POINTS_TOP) wrapFieldNode(box, 'Поиск', search);

    // Таблица уезжает вбок на телефоне: колонок столько, сколько
    // турниров за сезон, и ужимать их нельзя — числа станут нечитаемы.
    const scroll = el('div', 'cross-wrap');
    box.appendChild(scroll);
    const more = el('div', 'acts');
    box.appendChild(more);

    function draw() {
      const q = look.q.trim().toLowerCase();
      const found = q ? table.rows.filter(r => r.name.toLowerCase().indexOf(q) >= 0) : table.rows;
      const shown = q || look.all ? found : found.slice(0, POINTS_TOP);
      const tbl = el('table', 'tbl');
      let head = '<thead><tr><th>Место</th><th>Ф.И.О.</th>';
      table.events.forEach(ev => {
        // Перенос — не турнир, и датой его подписывать нечем: колонка
        // называется словом.
        head += '<th title="' + escapeHtml(ev.title) + '">'
          + escapeHtml(ev.carry ? 'перенос' : shortDate(ev.date)) + '</th>';
      });
      tbl.innerHTML = head + '<th>Сумма</th></tr></thead>';
      const body = document.createElement('tbody');
      shown.forEach(r => {
        const tr = document.createElement('tr');
        let html = '<td>' + escapeHtml(r.place) + '</td><td>' + escapeHtml(r.name) + '</td>';
        // Подсказка у клетки — турнир и за что очки: «08.11 · 2 место».
        // Сама клетка остаётся числом, иначе таблица не влезает в экран.
        table.events.forEach(ev => {
          const stage = (r.stages || {})[ev.id];
          html += '<td' + (r.scores[ev.id] != null && stage
            ? ' title="' + escapeHtml(ev.title + ' · ' + stage) + '"' : '') + '>'
            + (r.scores[ev.id] == null ? '' : r.scores[ev.id]) + '</td>';
        });
        tr.innerHTML = html + '<td><b>' + r.total + '</b></td>';
        // Правка переноса и отсюда — нажатием на строку: в день турнира
        // его ставят из состава, а «Иванову забыли пятнадцать очков»
        // вспоминается в другой день.
        if (canCarry) {
          tr.className = 'hit';
          tr.title = 'Поправить перенос';
          tr.addEventListener('click', () => openCarryRowForm(data.season, table, r));
        }
        body.appendChild(tr);
      });
      tbl.appendChild(body);
      scroll.innerHTML = '';
      scroll.appendChild(shown.length ? tbl : txt('div', 'empty', 'Никого не нашли.'));

      more.innerHTML = '';
      if (!q && table.rows.length > POINTS_TOP) {
        more.appendChild(btn(look.all ? 'Свернуть до первых ' + POINTS_TOP
          : 'Показать всех (' + table.rows.length + ')',
        'btn sm sec', () => { look.all = !look.all; draw(); }));
      }
      if (canCarry && shown.length) more.appendChild(txt('span', 't2', 'Перенос правится нажатием на строку.'));
    }
    search.addEventListener('input', () => { look.q = search.value; draw(); });
    draw();

    card.appendChild(box);
  });

  if (canEdit) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Пересобрать зачёт', 'btn sm sec', () => confirmDelete(
      'Пересобрать зачёт?', 'Сезон ' + data.season,
      'Очки будут посчитаны заново по всем турнирам. Нужно, если правили счёт '
      + 'задним числом, меняли категорию турнира или начисление в настройках. '
      + 'Перенесённые руками очки останутся: они не выводятся из турниров, '
      + 'и восстановить их было бы неоткуда.',
      () => act(() => api('adminRebuildTourPoints', {}), 'Зачёт пересобран'))));
    card.appendChild(acts);

    if (canCarry) card.appendChild(txt('div', 'empty',
      'Колонка «перенос» — очки, набранные до сайта: сезон начался без него, и обнулять '
      + 'людям набранное нельзя. Ставятся руками в составе турнира или кнопкой выше. '
      + 'С нового сезона переносить нечего — система считает сама.'));
  }
}

// Правка переноса из самой таблицы зачёта: сезон и зачёт уже известны,
// человек берётся строкой.
function openCarryRowForm(season, table, row) {
  const body = el('div');
  body.innerHTML = '<h3>Перенос очков</h3>'
    + '<div class="m-sub">' + escapeHtml(row.name + ' · ' + table.label) + '</div>'
    + '<div class="empty">Очки, набранные до сайта. Заработанное на турнирах центра '
    + 'прибавляется к ним само и этой правкой не меняется.</div>';

  const carryEvent = (table.events || []).find(ev => ev.carry);
  const now = carryEvent && row.scores[carryEvent.id] != null ? row.scores[carryEvent.id] : 0;

  const value = document.createElement('input');
  value.type = 'number';
  value.min = '0';
  value.step = '1';
  value.value = String(now);
  wrapField(body, 'Перенести очков', value);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => {
    const n = Number(value.value);
    if (!Number.isFinite(n) || n < 0) { toast('Очки — целое число от нуля'); return; }
    closeModal();
    act(() => api('adminSetCarryPoints', {
      season, key: table.key, label: table.label,
      clientId: row.clientId, points: Math.round(n),
    }), 'Перенос сохранён');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => { value.focus(); value.select(); }, 50);
}

// Дата турнира в шапке колонки — как у владельца в таблицах: «01.03».
function shortDate(iso) {
  const s = String(iso || '');
  return s.length >= 10 ? s.slice(8, 10) + '.' + s.slice(5, 7) : s;
}

function renderTournamentCard(view) {
  const back = el('div', 'acts');
  back.appendChild(btn('← Ко всем турнирам', 'btn sm sec', () => {
    state.tournamentId = null;
    render();
  }));
  view.appendChild(back);

  const t = db.tournament;
  if (!t || t.id !== state.tournamentId) {
    const card = el('div', 'card');
    card.appendChild(txt('div', 'empty', 'Загружаем турнир…'));
    view.appendChild(card);
    return;
  }

  const canEdit = !!(db.tournaments && db.tournaments.canEdit);

  const head = el('div', 'card');
  head.innerHTML = '<h2>' + escapeHtml(t.title) + ' ' + (T_STATUS[t.status] || '') + '</h2>'
    + '<div class="t2">' + escapeHtml(tournamentDates(t))
    + ' · ' + escapeHtml(t.level)
    + ' · счёт: ' + escapeHtml(T_SCORING[t.scoring.mode] || '')
    + (t.scoring.mode === 'set2'
      ? (t.scoring.decider === 'tb10' ? ', решающий — тай-брейк до 10' : ', решающий — полный сет') : '')
    + (t.fee ? ' · взнос ' + t.fee + ' ₽, собрано ' + t.feeTotal + ' ₽' : ' · без взноса')
    + '</div>'
    + (t.note ? '<div class="t2 pre">' + escapeHtml(t.note) + '</div>' : '');
  view.appendChild(head);

  const acts = el('div', 'acts');
  // Ссылка на публичную сетку — она же и печатается. В той же вкладке:
  // новыми вкладки плодились на каждый заход (04.11.2026), а нужна новая —
  // её даёт Ctrl+клик. Чтобы «Назад» со страницы сетки вернул сюда, а не
  // в сетку дня (панель при возврате загружается заново), в адрес панели
  // перед уходом кладём этот турнир — его прочтёт загрузка.
  const link = document.createElement('a');
  link.className = 'btn sm sec';
  link.href = 'tournament.html?t=' + encodeURIComponent(t.id);
  link.textContent = 'Сетка и печать';
  link.addEventListener('click', () => {
    try {
      history.replaceState(null, '', location.pathname + '?tournament=' + encodeURIComponent(t.id));
    } catch (e) { /* вернётся в сетку дня — не беда */ }
  });
  acts.appendChild(link);

  // Правка карточки — отсюда же: время кортов ужимают, глядя на состав,
  // и уходить ради этого в список незачем.
  if (canEdit) acts.appendChild(btn('Изменить', 'btn sm sec', () => openTournamentForm(t)));

  if (canEdit && !t.drawnAt) {
    acts.appendChild(btn('Провести жеребьёвку', 'btn sm', () => confirmDraw(t)));
    // Жеребьёвку в клубе тянут и бочонками — тогда системе остаётся
    // только записать итог. Для сетки без групп это другая задача
    // (места с посевом), её здесь нет.
    if (t.format.groupCount > 0) {
      acts.appendChild(btn('Разложить вручную', 'btn sm sec', () => openManualDraw(t)));
    }
  }
  if (canEdit && t.drawnAt && t.status !== 'finished') {
    acts.appendChild(btn('Сбросить жеребьёвку', 'btn sm sec', () => confirmDelete(
      'Сбросить жеребьёвку?', t.title,
      'Группы и сетка будут собраны заново. Это возможно, только пока не сыгран ни один матч.',
      () => act(() => api('adminTournamentResetDraw', { id: t.id }), 'Жеребьёвка сброшена'))));
  }
  if (t.canStartPlayoff && (t.playoffPlans?.length || t.early?.length)) {
    acts.appendChild(btn('Запустить плей-офф', 'btn sm', () => confirmPlayoff(t)));
  }
  if (canEdit && t.finished && !t.countedAt) {
    acts.appendChild(btn('Завершить турнир', 'btn sm', () => confirmFinish(t)));
  }
  // Для прежних турниров и случаев, когда при завершении не хватало
  // данных для расчёта, остаётся отдельное применение.
  if (canEdit && t.countedAt && !t.finishPending && t.kind !== 'doubles' && !t.levelAppliedAt) {
    acts.appendChild(btn('Пересчитать уровни', 'btn sm', async () => {
      const res = await act(() => api('adminLevelPreview', { id: t.id }));
      if (res && res.levels) openLevels(t, res.levels);
    }));
  }
  head.appendChild(acts);

  // Корты под турнир. Время правится здесь же, правкой карточки: время
  // турнира и время закрытия — одно и то же, и разъезжаться им нельзя.
  if (t.blockCourts && db.courtsBlocked) {
    const where = t.blockCourtId == null ? 'Оба корта заняты' : courtName(t.blockCourtId) + ' занят';
    head.appendChild(txt('div', 'empty', where + ' под турнир: '
      + fmtTime(t.timeFrom) + '–' + fmtTime(t.timeTo) + '. Игр стало меньше — '
      + 'нажмите «Изменить» и ужмите время, освободившееся вернётся в продажу.'));
  }

  // Закрытие не встало: в это время стояла чужая бронь. Убрали её —
  // занять корты можно одной кнопкой, не заполняя форму заново.
  if (canEdit && t.blockCourts && !db.courtsBlocked) {
    const warn = el('div', 'notice');
    warn.textContent = 'Корты под турнир не заняты — в это время стояла чужая бронь. '
      + 'Перенесите или отмените её, и нажмите «Занять корты».';
    head.appendChild(warn);
    const row = el('div', 'acts');
    row.appendChild(btn('Занять корты', 'btn sm', async () => {
      try {
        await api('adminTournamentCourts', { id: t.id });
        await reload();
        toast('Корты заняты под турнир');
      } catch (e) {
        if (e.code === 'bookings-clash') {
          const who = clashNames((e.data && e.data.bookings) || []);
          toast('Это время всё ещё занято: ' + who, 6000);
        } else {
          toast(errorText(e.code), 4000);
        }
      }
    }));
    head.appendChild(row);
  }

  if (t.autoFinishAt) {
    head.appendChild(txt('div', 'empty', 'Все результаты внесены. Турнир завершится автоматически '
      + shortDateTime(t.autoFinishAt) + ' по Москве.'
      + (t.category && t.gender ? '' : ' Без разряда и категории турнирные очки не начислятся.')
      + (t.kind === 'doubles' ? '' : ' Сервер рассчитает игровые уровни.')
      + ' При исправлении счёта сутки начнутся заново.'));
  } else if (t.finished && !t.countedAt && !t.canStartPlayoff) {
    head.appendChild(txt('div', 'empty', 'Для автозавершения внесите результаты всех оставшихся матчей.'));
  }
  renderTournamentPosts(head, t, canEdit);

  if (t.finishPending) {
    head.appendChild(txt('div', 'empty', 'Итоги сохраняются. При сбое сервер повторит запись автоматически.'));
  } else if (t.countedAt) {
    head.appendChild(txt('div', 'empty',
      (t.finishedAutomatically ? 'Турнир завершён автоматически. ' : 'Турнир завершён. ')
      + 'Результаты записаны в профили участников.'
      + (t.kind === 'doubles' ? ' Парные матчи не влияют на игровой уровень.'
        : t.levelAppliedAt ? ' Игровые уровни пересчитаны.'
          : ' Уровни не пересчитаны. ' + (LEVEL_ERRORS[t.levelError] || ''))));
    // Сдвиги берутся из истории уровня по этому турниру.
    if (canEdit && t.levelAppliedAt) {
      const row = el('div', 'acts');
      row.appendChild(btn('Кого как сдвинуло', 'btn sm sec', () => openLevelShift(t.title, { tournamentId: t.id })));
      head.appendChild(row);
    }
  }

  // Итоги — сразу под шапкой: за ними обращаются чаще всего, когда
  // турнир доигран.
  if (t.podium && t.podium.length) {
    const board = el('div', 'card');
    board.innerHTML = '<h2>Итоги</h2>';
    const medals = ['🥇', '🥈', '🥉'];
    t.podium.forEach(row => {
      const line = el('div', 'item');
      line.innerHTML = '<div class="t1"><span class="medal">' + medals[row.place - 1] + '</span> '
        + escapeHtml(row.name || '') + '</div>'
        + '<div class="t2">' + row.place + ' место</div>';
      board.appendChild(line);
    });
    view.appendChild(board);
  }

  if (t.status !== 'finished') renderFirstMatches(view, t, canEdit);
  renderTournamentRoster(view, t, canEdit);
  (t.groups || []).forEach(g => renderTournamentGroup(view, t, g));
  renderEarly(view, t);
  // Клуб зовёт сетки «АЛЬФА» и «БЕТА», и людям знакомы именно эти
  // названия — в объявлениях турнира стоят они.
  renderTournamentBracket(view, t, 'playin', 'СТЫКИ', 'второе место против третьего из другой группы, победитель — в АЛЬФА');
  renderTournamentBracket(view, t, 'main', 'АЛЬФА', 'основная сетка');
  renderThirdPlace(view, t, t.third, 'Матч за третье место АЛЬФА');
  renderTournamentBracket(view, t, 'consolation', 'БЕТА', betaSub(t));
  renderThirdPlace(view, t, t.consThird, 'Матч за третье место БЕТА');
}

// Посты турнира в группе клуба: куда ушли, живы ли и что делать, если нет.
// Отказ Telegram показываем словами — иначе владелец ждёт пост, которого нет.
function renderTournamentPosts(head, t, canEdit) {
  const tgs = t.telegram;
  // Ушло хоть что-то по-настоящему: запись об отказе — ещё не пост.
  const posted = !!tgs && ['announce', 'roster'].some(k => tgs.posts[k] && tgs.posts[k].at);
  if (!tgs || (!tgs.announce && !tgs.roster && !posted)) {
    if (canEdit && db.chats) {
      head.appendChild(txt('div', 'empty',
        'В группу не публикуется. Выбрать тему — «Изменить» → «Публикация в Telegram».'));
    }
    return;
  }

  const chat = db.chats && (db.chats.chats || []).find(c => String(c.id) === tgs.chatId);
  const topic = chat && (chat.topics || []).find(x => String(x.id) === tgs.threadId);
  const where = (chat ? chat.title : 'группа клуба')
    + (tgs.threadId ? ' → ' + (topic && topic.title ? '«' + topic.title + '»' : 'тема №' + tgs.threadId) : '');
  const partText = (on, post, label) => {
    if (!on) return null;
    if (post && post.lost) return label + ': удалено в группе';
    if (post && post.at) return label + ' ✓';
    return label + ': ещё не ушло';
  };
  const parts = [
    partText(tgs.announce, tgs.posts.announce, 'объявление'),
    partText(tgs.roster, tgs.posts.roster, 'состав'),
  ].filter(Boolean);
  head.appendChild(txt('div', 'empty', 'Telegram: ' + where
    + (parts.length ? ' · ' + parts.join(' · ') : ' · больше не ведётся')
    + (tgs.syncedAt ? ' · обновлено ' + shortDateTime(tgs.syncedAt) : '')
    + '. Записи с сайта попадают в состав в течение пяти минут, записанные здесь — сразу.'));

  if (tgs.lastError) {
    const warn = el('div', 'notice');
    warn.textContent = 'Пост не обновился: ' + tgErrorText(tgs.lastError)
      + ' Поправьте и нажмите «Обновить пост».';
    head.appendChild(warn);
  }

  // Те же посты в группе MAX — строкой ниже, когда там хоть что-то есть.
  const mx = t.max;
  const mxParts = mx ? [
    partText(tgs.announce, mx.posts.announce, 'объявление'),
    partText(tgs.roster, mx.posts.roster, 'состав'),
  ].filter(Boolean) : [];
  if (mxParts.length) {
    head.appendChild(txt('div', 'empty', 'MAX: ' + mxParts.join(' · ')
      + (mx.syncedAt ? ' · обновлено ' + shortDateTime(mx.syncedAt) : '')));
  }
  if (mx && mx.lastError) {
    const warn = el('div', 'notice');
    warn.textContent = 'Пост в MAX не обновился: ' + mx.lastError + '. Нажмите «Обновить пост».';
    head.appendChild(warn);
  }

  // Онлайн-результаты: первый раз кнопкой, дальше бот правит картинки сам.
  const shown = tgs.results;
  const stageText = (stage, label) => {
    if (stage.lost) return label + ': удалено в группе';
    return stage.posted ? label + ' ✓' : null;
  };
  if (shown) {
    const stages = [stageText(shown.groups, 'группы'), stageText(shown.playoff, 'плей-офф')].filter(Boolean);
    head.appendChild(txt('div', 'empty', 'Результаты в группе: '
      + (stages.length ? stages.join(' · ') : 'ещё не ушли')
      + '. Бот обновляет картинки сам при вводе счёта, плей-офф выйдет отдельным постом.'));
    if (shown.lastError) {
      const warn = el('div', 'notice');
      warn.textContent = 'Результаты не обновились: ' + tgErrorText(shown.lastError);
      head.appendChild(warn);
    }
  }
  if (mx && mx.resultsError) {
    const warn = el('div', 'notice');
    warn.textContent = 'Результаты в MAX не обновились: ' + mx.resultsError;
    head.appendChild(warn);
  }

  const lost = ['announce', 'roster'].some(k => tgs[k] && tgs.posts[k] && tgs.posts[k].lost);
  const row = el('div', 'acts');
  if (tgs.announce || tgs.roster) {
    row.appendChild(btn('Обновить пост', 'btn sm sec', () =>
      act(() => api('adminTournamentPost', { id: t.id, op: 'sync' }), 'Пост обновлён')));
  }
  if (canEdit && lost) {
    row.appendChild(btn('Выложить заново', 'btn sm', () =>
      act(() => api('adminTournamentPost', { id: t.id, op: 'republish' }), 'Выложено заново')));
  }
  // Удалённое в группе или сорвавшееся — та же кнопка выложит заново.
  const resultsBroken = shown && (shown.groups.lost || shown.playoff.lost || shown.lastError
    || (mx && mx.resultsError));
  if (canEdit && t.resultsReady && (!shown || resultsBroken)) {
    // Публикация идёт секунды (картинки, два мессенджера), и без отклика
    // кнопку жмут ещё раз — 07.11.2026 так в группу ушёл второй альбом.
    // Пока идёт первая, кнопка выключена.
    const publish = btn(shown ? 'Выложить результаты заново' : 'Опубликовать результаты', 'btn sm', async () => {
      if (publish.disabled) return;
      publish.disabled = true;
      publish.textContent = 'Публикую…';
      await act(() => api('adminTournamentPost', { id: t.id, op: 'results' }),
        shown ? 'Результаты обновлены' : 'Результаты опубликованы в группе');
      publish.disabled = false;
      publish.textContent = shown ? 'Выложить результаты заново' : 'Опубликовать результаты';
    });
    row.appendChild(publish);
  }
  if (canEdit && posted) {
    row.appendChild(btn('Убрать из Telegram', 'btn sm danger', () => confirmDelete(
      'Убрать посты из группы?', t.title,
      'Бот удалит своё объявление, состав и результаты — и в Telegram, и в MAX — и больше не будет их вести. '
      + 'Старше двух суток Telegram удалить не даст, если бот не администратор группы, — тогда удалите их руками.',
      async () => {
        const res = await act(() => api('adminTournamentPost', { id: t.id, op: 'remove' }));
        if (!res) return;
        const leftMax = (res.left || []).some(p => /^max-/.test(p));
        const leftTg = (res.left || []).some(p => !/^max-/.test(p));
        toast(leftTg || leftMax
          ? (leftTg && leftMax ? 'Telegram и MAX' : leftTg ? 'Telegram' : 'MAX')
            + ' не дал удалить — удалите в группе руками. Вести посты бот перестал.'
          : 'Посты убраны из группы', 6000);
      })));
  }
  if (row.children.length) head.appendChild(row);
}

// Отказы Telegram приходят по-английски. Частые переводим в то, что
// владельцу делать; незнакомый показываем как есть — лучше непонятный
// ответ, чем никакого.
function tgErrorText(raw) {
  const s = String(raw || '');
  if (/thread not found|topic_deleted/i.test(s)) return 'тема не найдена — возможно, её удалили.';
  if (/topic_closed/i.test(s)) return 'тема закрыта — откройте её в группе.';
  if (/not enough rights|have no rights|chat_write_forbidden|need administrator/i.test(s)) {
    return 'у бота нет прав писать в эту тему — проверьте его права в группе.';
  }
  if (/not a member|chat not found|kicked|bot was blocked/i.test(s)) return 'бота нет в этой группе.';
  if (/too many requests/i.test(s)) return 'Telegram просит подождать — бот повторит сам.';
  if (/not-configured/i.test(s)) return 'бот не настроен — нет токена.';
  if (/удалено/i.test(s)) return s + '.';
  return 'Telegram ответил: ' + s + '.';
}

// Время первых матчей — после жеребьёвки. Время бывает только у матчей
// первого круга: к ним люди и приезжают, а дальше играют те, кто на месте
// и готов (решение владельца). Форма заполняет заранее: первый матч
// группы — её начало, следующий — через FIRST_MATCH_STEP минут, как
// 10:00 и 10:40 в объявлениях клуба; владелец правит руками.
//
// «Разослать» — письмо каждому участнику (группа, первый соперник, время)
// и пост «Группы и первые матчи» в тему группы. До рассылки время —
// черновик: на сайте его не видно.
const FIRST_MATCH_STEP = 40;
const SCHEDULE_NOTE_DEFAULT = 'Время ориентировочное — большая просьба быть в центре заранее. '
  + 'Дальше играют те, кто на месте и готов.';

// Турниры, у которых время первых матчей раскрыли руками.
const firstMatchesOpen = new Set();

function renderFirstMatches(view, t, canEdit) {
  const firsts = t.firstMatches || [];
  if (!t.drawnAt || !firsts.length) return;

  const card = el('div', 'card');
  card.innerHTML = '<h2>Время первых матчей <span class="sub">остальные — по ходу турнира</span></h2>';
  view.appendChild(card);

  const nameOf = id => participantName(t, id);
  const addMin = (hhmm, min) => {
    const base = timeToMinutes(hhmm);
    return Number.isFinite(base) ? minutesToTime(base + min) : '';
  };

  if (t.schedulePublishedAt) {
    // Письма — людям: в парном турнире адресатов вдвое больше, чем пар.
    const all = t.scheduleRecipients || t.taken || 0;
    const sent = t.scheduleNotified || 0;
    card.appendChild(txt('div', 'empty', 'Разослано ' + shortDateTime(t.schedulePublishedAt)
      + ' · письма получили ' + sent + ' из ' + all + ' участников'
      + (sent < all ? ' — у остальных нет ни Telegram, ни MAX, им скажите сами.' : '.')
      + ' Исправили время — «Разослать заново»: пост в группе поправится, письма придут ещё раз.'));
  } else {
    card.appendChild(txt('div', 'empty',
      'Ещё не разослано: участники не знают своего времени, на сайте его не видно.'));
  }

  // Свёрнуто, как и состав (просьба 04.11.2026): по блоку на группу —
  // длинное полотно, а нужно оно раз-два, перед рассылкой. Что разослано
  // и когда — видно и свёрнутым. Раскрытое остаётся раскрытым и после
  // перерисовки, как у состава.
  const body = el('div', '');
  body.hidden = !firstMatchesOpen.has(t.id);
  const label = () => (body.hidden ? 'Показать время матчей' : 'Свернуть время матчей');
  const flip = btn('', 'btn sm sec', () => {
    if (firstMatchesOpen.has(t.id)) firstMatchesOpen.delete(t.id); else firstMatchesOpen.add(t.id);
    body.hidden = !firstMatchesOpen.has(t.id);
    flip.textContent = label();
  });
  flip.textContent = label();
  const toggle = el('div', 'acts');
  toggle.appendChild(flip);
  card.appendChild(toggle);
  card.appendChild(body);

  // Порядок групп — как их выдал сервер; у турнира навылет группы нет.
  const keys = [];
  firsts.forEach(m => { const k = m.group || ''; if (keys.indexOf(k) === -1) keys.push(k); });

  if (!canEdit) {
    keys.forEach(k => {
      const box = el('div', 'item');
      box.appendChild(txt('div', 't1', k ? 'Группа ' + k : 'Первый круг'));
      firsts.filter(m => (m.group || '') === k).forEach(m => box.appendChild(txt('div', 't2',
        (m.time ? fmtTime(m.time) : '—') + ' · ' + nameOf(m.a) + ' — ' + nameOf(m.b))));
      body.appendChild(box);
    });
    return;
  }

  const inputs = new Map();
  // Поле, которое правили руками, «Начало» группы уже не переписывает.
  const touched = new Set();
  // Кто с кем в первом круге — выбирает владелец (20.11.2026). Выбор
  // меняет людей местами, а не дублирует: сервер переставляет игроков во
  // всей группе, и каждый всё равно сыграет с каждым. Отдыхающий в
  // нечётной группе — такое же место. После первого счёта в группе
  // менять нельзя — тогда остаётся подпись, как раньше.
  const pairPicks = new Map();
  const locked = new Set(t.firstPairsLocked || []);
  keys.forEach(k => {
    const ms = firsts.filter(m => (m.group || '') === k);
    const box = el('div', 'item');
    box.appendChild(txt('div', 't1', k ? 'Группа ' + k : 'Первый круг'));

    const start = document.createElement('input');
    start.type = 'time';
    start.value = (ms.find(m => m.time) || {}).time || t.timeFrom || '10:00';
    wrapField(box, 'Начало' + (k ? ' группы' : ''), start);

    const canPair = !locked.has(k);
    // Места: [слот][сторона] и отдыхающие — в одном списке, чтобы обмен
    // был одной операцией над массивом.
    const seats = ms.map(m => [m.a, m.b]);
    const g = k ? (t.groups || []).find(x => x.key === k) : null;
    const pool = [];
    const add = id => { if (id && pool.indexOf(id) === -1) pool.push(id); };
    if (g) (g.table || []).forEach(r => add(r.participantId));
    if (g) (g.matches || []).forEach(m => { add(m.a); add(m.b); });
    seats.forEach(s => { add(s[0]); add(s[1]); });
    const rest = pool.filter(id => !seats.some(s => s.indexOf(id) >= 0));
    const selects = [];
    const restSelects = [];
    const sync = () => {
      selects.forEach(({ sel, i, side }) => { sel.value = seats[i][side]; });
      restSelects.forEach((sel, j) => { sel.value = rest[j]; });
    };
    // Выбранный уходит со своего места, на его место садится прежний.
    const place = (id, put) => {
      for (let i = 0; i < seats.length; i++) {
        for (let s = 0; s < 2; s++) if (seats[i][s] === id) { seats[i][s] = put; return; }
      }
      const j = rest.indexOf(id);
      if (j >= 0) rest[j] = put;
    };
    const pick = (cur, next) => { if (next !== cur) place(next, cur); };
    const playerSelect = () => {
      const sel = document.createElement('select');
      pool.forEach(id => sel.appendChild(opt(id, surnameFirst(nameOf(id)))));
      return sel;
    };
    if (canPair) pairPicks.set(k, ms.map((m, i) => ({ id: m.id, seat: seats[i] })));

    ms.forEach((m, i) => {
      const inp = document.createElement('input');
      inp.type = 'time';
      inp.value = m.time || addMin(start.value, i * FIRST_MATCH_STEP);
      inp.addEventListener('input', () => touched.add(m.id));
      inputs.set(m.id, inp);
      if (!canPair) { wrapField(box, nameOf(m.a) + ' — ' + nameOf(m.b), inp); return; }

      const row = el('div', 'fm-pair');
      [0, 1].forEach(side => {
        const sel = playerSelect();
        sel.setAttribute('aria-label', (side ? 'Второй' : 'Первый') + ' в матче ' + (i + 1));
        sel.addEventListener('change', () => {
          const cur = seats[i][side];
          pick(cur, sel.value);
          seats[i][side] = sel.value;
          sync();
        });
        selects.push({ sel, i, side });
        if (side) row.appendChild(txt('span', 'fm-vs', '—'));
        row.appendChild(sel);
      });
      inp.setAttribute('aria-label', 'Время матча ' + (i + 1));
      row.appendChild(inp);
      box.appendChild(row);
    });
    if (canPair && rest.length) {
      rest.forEach((id, j) => {
        const sel = playerSelect();
        sel.addEventListener('change', () => {
          pick(rest[j], sel.value);
          rest[j] = sel.value;
          sync();
        });
        restSelects.push(sel);
        wrapField(box, 'Отдыхает в первом круге', sel);
      });
    }
    if (canPair) {
      sync();
      box.appendChild(txt('div', 't2', 'Кто с кем играет первым — выберите в списках: игроки меняются местами, '
        + 'остальные круги перестроятся сами, каждый всё равно сыграет с каждым.'));
    } else if (seats.length) {
      box.appendChild(txt('div', 't2', 'Пары уже не поменять: в ' + (k ? 'группе' : 'сетке') + ' есть счёт.'));
    }
    start.addEventListener('input', () => ms.forEach((m, i) => {
      if (!touched.has(m.id)) inputs.get(m.id).value = addMin(start.value, i * FIRST_MATCH_STEP);
    }));
    body.appendChild(box);
  });

  const note = document.createElement('textarea');
  note.rows = 2;
  note.maxLength = 500;
  note.value = t.scheduleNote || SCHEDULE_NOTE_DEFAULT;
  wrapField(body, 'Строка под временем — в письме и в посте', note);

  const payload = publish => ({
    id: t.id,
    times: Array.from(inputs.entries()).reduce((o, [id, inp]) => Object.assign(o, { [id]: inp.value }), {}),
    pairs: Array.from(pairPicks.values()).reduce((o, list) => {
      list.forEach(x => { o[x.id] = x.seat.slice(); });
      return o;
    }, {}),
    note: note.value,
    publish,
  });

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm sec', () =>
    act(() => api('adminTournamentSchedule', payload(false)), 'Время сохранено — ещё не разослано')));
  acts.appendChild(btn(t.schedulePublishedAt ? 'Разослать заново' : 'Разослать', 'btn sm', () =>
    confirmPublishSchedule(t, payload(true))));
  body.appendChild(acts);
}

function confirmPublishSchedule(t, payload) {
  const body = el('div');
  body.innerHTML = '<h3>' + (t.schedulePublishedAt ? 'Разослать заново?' : 'Разослать время первых матчей?') + '</h3>'
    + '<div class="m-sub">' + escapeHtml(t.title) + '</div>';
  body.appendChild(txt('div', 'empty',
    'Каждый участник с Telegram получит письмо: его группа, первый соперник и время. '
    + (t.telegram && (t.telegram.announce || t.telegram.roster)
      ? 'В тему группы уйдёт пост «Группы и первые матчи». ' : '')
    + 'Время появится на сайте и на странице сетки.'
    + (t.schedulePublishedAt ? ' Письма придут ещё раз, а пост в группе будет исправлен, а не продублирован.' : '')));
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Разослать', 'btn', () => {
    closeModal();
    act(() => api('adminTournamentSchedule', payload)).then(res => {
      if (!res) return;
      const tt = res.tournament || {};
      const all = tt.scheduleRecipients || tt.taken || 0;
      const post = res.post || {};
      toast('Разослано: письма получили ' + (res.notified || 0) + ' из ' + all + ' участников'
        + (post.error ? '. Пост в группу не ушёл: ' + tgErrorText(post.error)
          : (post.skipped ? '. В группу турнир не публикуется.' : '. Пост в группе — готово.')), 7000);
    });
  }));
  body.appendChild(acts);
  showModal(body);
}

// Кого собрали в БЕТА — подпись читается с настройки турнира, чтобы
// администратор не гадал, почему четвёртых мест в сетке нет.
function betaSub(t) {
  const places = (t.format && t.format.consolationPlaces) || 0;
  if (t.format && t.format.scheme === 'playin') {
    const deep = (t.groups || []).some(g => (g.table || []).length > 3);
    if (!deep) return 'проигравшие стыки';
    return 'проигравшие стыки' + (places === 1 ? ' и четвёртые места' : ' и места ниже третьего');
  }
  if (places === 1) return 'третьи места из групп';
  if (places > 1) return 'места с третьего по ' + (2 + places) + '-е';
  return 'кто не вышел из группы';
}

// Досрочный старт: последний матч группы затянулся, а часть пар стыков и
// плей-офф уже известна наверняка — при любом его исходе. Их можно
// играть на свободном корте. Какие пары гарантированы, считает сервер
// (earlyPlan); когда группы доиграны, сетка собирается сама, и счёт
// досрочных встаёт в неё.
function renderEarly(view, t) {
  const plan = t.earlyPlan;
  const started = t.early || [];
  if (!plan && !started.length) return;
  const card = el('div', 'card');
  card.innerHTML = '<h2>Досрочно <span class="sub">стыки и плей-офф, пока группы доигрывают</span></h2>';
  view.appendChild(card);

  started.forEach(m => card.appendChild(earlyRow(t, m)));

  if (!plan) return;
  const variant = (t.playoffPlans || []).find(v => v.scheme === plan.scheme && v.advance === plan.advance);
  const scheme = el('div', 'item');
  scheme.innerHTML = '<div class="t2">Схема выхода: '
    + (variant ? escapeHtml(playoffSchemeTitle(variant, (t.groups || []).length)) : '—')
    + (plan.locked ? ' — менять нельзя: досрочные пары считались под неё.' : '') + '</div>';
  if (!plan.locked && (t.playoffPlans || []).length > 1) {
    const acts = el('div', 'acts');
    acts.appendChild(btn('Сменить', 'btn sm sec', () => openEarlyScheme(t)));
    scheme.appendChild(acts);
  }
  card.appendChild(scheme);

  if (plan.error === 'too-early') {
    card.appendChild(txt('div', 'empty', 'Досрочно можно начать, когда в группах останется один-два '
      + 'несыгранных матча (при счёте в два сета — один). Сейчас не сыграно ' + plan.left + '.'));
    return;
  }
  if (!plan.list.length) {
    card.appendChild(txt('div', 'empty', started.length
      ? 'Больше известных наверняка пар нет.'
      : 'Пока ни одна пара не известна наверняка: недоигранный матч может пересадить людей.'));
    return;
  }
  card.appendChild(txt('div', 't2', 'Эти пары не изменятся при любом счёте недоигранных матчей:'));
  plan.list.forEach(o => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(o.label) + ': '
      + escapeHtml(participantName(t, o.a)) + ' — ' + escapeHtml(participantName(t, o.b)) + '</div>'
      + (o.busy.length ? '<div class="t2">Ещё доигрывает группу: '
        + escapeHtml(o.busy.map(id => participantName(t, id)).join(', ')) + '</div>' : '');
    const acts = el('div', 'acts');
    acts.appendChild(btn('Начать', 'btn sm', () =>
      act(() => api('adminTournamentEarly', { id: t.id, op: 'start', key: o.key }), 'Матч начат досрочно')));
    it.appendChild(acts);
    card.appendChild(it);
  });
}

function earlyRow(t, m) {
  const it = el('div', 'item' + (m.winner ? '' : ' hl'));
  const a = participantName(t, m.a);
  const b = participantName(t, m.b);
  it.innerHTML = '<div class="t1">' + escapeHtml(m.label) + ': '
    + (m.winner === 'a' ? '<b>' + escapeHtml(a) + '</b>' : escapeHtml(a)) + ' — '
    + (m.winner === 'b' ? '<b>' + escapeHtml(b) + '</b>' : escapeHtml(b))
    + (m.winner ? ' <span class="pill ok">' + escapeHtml(matchScoreText(m)) + '</span>' : '')
    + '</div>';
  const acts = el('div', 'acts');
  acts.appendChild(btn(m.winner ? 'Изменить счёт' : 'Счёт', 'btn sm', () => openScoreForm(t, m)));
  if (!m.winner) {
    acts.appendChild(btn('Убрать', 'btn sm sec', () =>
      act(() => api('adminTournamentEarly', { id: t.id, op: 'cancel', matchId: m.id }), 'Досрочный матч убран')));
  }
  it.appendChild(acts);
  return it;
}

// Схема выхода до первой досрочной пары — тем же списком вариантов, что
// и при запуске плей-офф: гарантии считаются под выбранную.
function openEarlyScheme(t) {
  const variants = t.playoffPlans || [];
  let choice = variants.find(v => v.scheme === t.earlyPlan.scheme && v.advance === t.earlyPlan.advance)
    || variants[0] || null;
  const body = el('div');
  body.innerHTML = '<h3>Как выходят из групп</h3><div class="m-sub">' + escapeHtml(t.title) + '</div>';
  const ways = el('div');
  const draw = () => {
    ways.innerHTML = '';
    variants.forEach(v => {
      const it = el('div', 'item pick' + (v === choice ? ' on' : ''));
      it.innerHTML = playoffPlanHtml(v, (t.groups || []).length);
      it.addEventListener('click', () => { choice = v; draw(); });
      ways.appendChild(it);
    });
  };
  body.appendChild(ways);
  draw();
  body.appendChild(txt('div', 'empty', 'После первого досрочного матча схему уже не поменять.'));
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => {
    closeModal();
    if (!choice) return;
    act(() => api('adminTournamentEarly', { id: t.id, op: 'scheme', scheme: choice.scheme, advance: choice.advance }),
      'Схема выхода сохранена');
  }));
  body.appendChild(acts);
  showModal(body);
}

function renderThirdPlace(view, t, match, title) {
  if (!match) return;
  const card = el('div', 'card');
  card.innerHTML = '<h2>' + escapeHtml(title) + '</h2>';
  card.appendChild(matchRow(t, match));
  view.appendChild(card);
}

// Кто ещё не сдал взнос. Снявшегося считаем должником, только если он
// успел сыграть: не вышедший на корт не должен ничего, а отыгравший
// группу и ушедший — должен. Сколько с него взять — решает организатор,
// наше дело показать, что человек в списке.
function feeDebtors(t) {
  if (!t.fee) return [];
  return (t.participants || []).filter(p => unpaidCount(p) > 0 && (p.status !== 'withdrawn' || p.played));
}

// Взнос с человека: у пары каждый платит сам. Сколько в записи ещё не
// заплатили — по отметкам каждого.
function unpaidCount(p) {
  const marks = p.paidEach || [];
  if (marks.length !== (p.players || []).length) return p.paid ? 0 : (p.players || []).length || 1;
  return marks.filter(m => !m).length;
}

// Очки участника по зачёту этого турнира. У пары — сумма двоих: так
// и сеет жеребьёвка.
function pointsOfClient(id) {
  const box = db.tournamentPoints;
  if (!box || !id) return null;
  const value = box.total ? box.total[id] : null;
  return value == null ? 0 : value;
}

function pointsOfPlayer(p) {
  const ids = p.players || [];
  if (!db.tournamentPoints || !ids.length) return null;
  return ids.reduce((sum, id) => sum + (pointsOfClient(id) || 0), 0);
}

function carryOfClient(id) {
  const box = db.tournamentPoints;
  if (!box || !id || !box.carry) return 0;
  return box.carry[id] || 0;
}

// Перенос очков из клубной таблицы.
//
// Сезон 2026 наполовину сыгран до сайта, и обнулять людям набранное
// нельзя. Владелец переносит суммы руками — по одной на зачёт: у
// челленджера и тура таблицы разные, даже если играют одни и те же
// люди. С нового сезона переносить нечего.
function openCarryForm(t, clientId, name) {
  const box = db.tournamentPoints || {};
  const body = el('div');
  body.innerHTML = '<h3>Очки сезона</h3>'
    + '<div class="m-sub">' + escapeHtml(name) + (box.label ? ' · ' + escapeHtml(box.label) : '') + '</div>'
    + '<div class="empty">Столько очков человек набрал <b>до сайта</b>, по вашей таблице этого '
    + 'зачёта. Заработанное на турнирах центра прибавляется к этому числу само. '
    + 'У челленджера и тура зачёты разные — число ставится в тот, к которому относится '
    + 'этот турнир.</div>';

  const value = document.createElement('input');
  value.type = 'number';
  value.min = '0';
  value.step = '1';
  value.value = String(carryOfClient(clientId) || 0);
  wrapField(body, 'Перенести очков', value);

  const earned = (pointsOfClient(clientId) || 0) - (carryOfClient(clientId) || 0);
  if (earned > 0) {
    body.appendChild(txt('div', 'empty', 'На турнирах центра он уже набрал ' + earned
      + ' — это число правкой не меняется.'));
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Сохранить', 'btn', () => {
    const n = Number(value.value);
    if (!Number.isFinite(n) || n < 0) { toast('Очки — целое число от нуля'); return; }
    closeModal();
    act(() => api('adminSetCarryPoints', {
      tournamentId: t.id, clientId, points: Math.round(n),
    }), 'Очки сезона сохранены');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => { value.focus(); value.select(); }, 50);
}

// Кто пойдёт сеяным, если жеребьёвку провести сейчас. Порядок тот же,
// что на сервере (`runDraw`): галочка владельца, потом очки сезона,
// потом игровой уровень. Здесь это только предпросмотр — жребий всё
// равно раздаёт сервер, — но без него владелец узнаёт расклад уже
// после жеребьёвки, когда переиграть можно лишь сбросом.
function seedPreview(t) {
  const active = (t.participants || []).filter(p => p.status !== 'withdrawn');
  if (!active.length) return null;

  const marked = active.filter(p => p.seeded);
  if (marked.length) return { by: 'галочке', list: marked };

  // В список идут только те, у кого признак вообще есть: у остальных
  // порядок решает жребий, и называть их сеяными заранее — врать.
  const scored = active.filter(p => (pointsOfPlayer(p) || 0) > 0)
    .sort((a, b) => (pointsOfPlayer(b) || 0) - (pointsOfPlayer(a) || 0));
  if (scored.length) return { by: 'очкам сезона', list: scored };

  const known = active.filter(p => p.ntrp != null).sort((a, b) => b.ntrp - a.ntrp);
  if (!known.length) return null;
  return { by: 'игровому уровню', list: known };
}

// Турниры, у которых состав после жеребьёвки раскрыли руками.
const rosterOpen = new Set();

function renderTournamentRoster(view, t, canEdit) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Состав <span class="sub">' + (t.kind === 'doubles' ? 'пар ' : '')
    + t.taken + ' из ' + t.maxParticipants + '</span></h2>';
  view.appendChild(card);

  // Взносы сдают весь день по мере прихода, поэтому в списке отмечены обе
  // стороны: и кто внёс, и с кого ещё причитается.
  const debtors = new Set(feeDebtors(t).map(p => p.id));

  if (!t.participants.length) {
    card.appendChild(txt('div', 'empty', 'Пока никто не записан.'));
  }

  // До какого момента состав ещё может измениться сам. Срок общий для
  // всех турниров и правится в настройках; здесь он нужен, чтобы
  // организатор знал, когда садиться за сетки.
  if (!t.drawnAt && t.signupCloseAt) {
    card.appendChild(txt('div', 'empty', t.signupsClosed
      ? 'Запись закрыта вами вручную.'
      : (t.signupsClosedNow ? 'Запись закрылась ' : 'Запись закрывается ')
        + shortDateTime(t.signupCloseAt)
        + '. Дописать человека руками можно и после этого.'));
  }

  if (!t.drawnAt && t.participants.length) {
    card.appendChild(txt('div', 'empty',
      'Номер — это место в списке записи, он же будет на мяче во время жеребьёвки. '
      + 'Отметьте сеяных: они разойдутся по разным группам, а в какую попадёт каждый — жребий.'));

    // Кто пойдёт сеяным прямо сейчас. Сколько их — столько, сколько
    // групп: в каждую попадает по одному из первой корзины.
    const preview = seedPreview(t);
    const groups = Math.max(1, Math.min(6, t.format.groupCount || 1,
      Math.floor(t.taken / 2) || 1));
    if (preview && t.format.groupCount > 0) {
      const take = preview.list.slice(0, groups);
      const names = take.map(p => p.name
        + (preview.by === 'очкам сезона' ? ' (' + (pointsOfPlayer(p) || 0) + ')' : ''));
      // Сеяных ровно столько, сколько групп: по одному в каждую. Если
      // признак есть не у всех, остаток первой корзины разбирает жребий,
      // и обещать тут конкретные имена нельзя.
      const rest = groups - take.length;
      card.appendChild(txt('div', 'empty', 'Сеяными пойдут по ' + preview.by + ': '
        + names.join(', ')
        + (rest > 0 ? ' — и ещё ' + rest + ' жребием, у остальных очков нет' : '')
        + '. Отметка галочкой главнее очков, очки — главнее уровня.'));
    }
    if (db.tournamentPoints && !db.tournamentPoints.key) {
      card.appendChild(txt('div', 'empty',
        'Чтобы начислить очки, укажите разряд и категорию турнира.'));
    }
  }

  if (t.fee && t.participants.length) {
    // Взнос с человека: у пары может не хватать одного.
    const owing = feeDebtors(t).reduce((n, p) => n + unpaidCount(p), 0);
    const due = owing * t.fee;
    card.appendChild(txt('div', 'empty', 'Взносы: собрано ' + t.feeTotal + ' из '
      + (t.feeTotal + due) + ' ₽'
      + (owing ? ' · не сдали ' + owing + ', ещё ' + due + ' ₽' : ' · сдали все')));
  }

  // После жеребьёвки состав нужен редко — замена, снятие, взнос, — а
  // листать его до групп приходится каждый раз (просьба 04.11.2026).
  // Свёрнут, пока не раскроют; раскрытый остаётся раскрытым и после
  // перерисовки — нажали «Заменить», и список не схлопнулся под рукой.
  let list = card;
  if (t.drawnAt && t.participants.length) {
    list = el('div', '');
    list.hidden = !rosterOpen.has(t.id);
    const toggle = el('div', 'acts');
    const flip = btn('', 'btn sm sec', () => {
      if (rosterOpen.has(t.id)) rosterOpen.delete(t.id); else rosterOpen.add(t.id);
      list.hidden = !rosterOpen.has(t.id);
      flip.textContent = list.hidden ? 'Показать состав (' + t.participants.length + ')' : 'Свернуть состав';
    });
    flip.textContent = list.hidden ? 'Показать состав (' + t.participants.length + ')' : 'Свернуть состав';
    toggle.appendChild(flip);
    card.appendChild(toggle);
    card.appendChild(list);
  }

  t.participants.forEach(p => {
    // Не сдавший взнос — красной строкой, а не только плашкой: в составе
    // бывают и неоплаченные, и их надо видеть, пробегая список глазами.
    const it = el('div', 'item' + (p.status === 'withdrawn' ? ' past' : '')
      + (debtors.has(p.id) && p.status !== 'withdrawn' ? ' t-unpaid' : ''));
    const pair = (p.players || []).length > 1;
    const owes = unpaidCount(p);
    it.innerHTML = '<div class="t1"><b>' + p.number + '.</b> ' + escapeHtml(p.name)
      + (p.seeded ? ' <span class="pill ok">сеяный</span>' : '')
      + (p.group ? ' <span class="pill grey">группа ' + escapeHtml(p.group) + '</span>' : '')
      + (p.status === 'withdrawn' ? ' <span class="pill bad">снялся</span>' : '')
      + (!t.fee ? '' : (p.paid ? ' <span class="pill ok">взнос внесён</span>'
        : (debtors.has(p.id) ? ' <span class="pill bad">' + (pair && owes === 1
          ? 'взнос: 1 из 2' : 'взнос не сдан') + '</span>' : ''))) + '</div>';
    if (pair) {
      // У пары — строка на каждого: свой телефон, уровень, очки и взнос.
      p.players.forEach((id, i) => it.appendChild(pairPlayerLine(t, p, i, canEdit)));
      if (p.ntrp != null) {
        it.appendChild(txt('div', 't2', 'сумма уровней ' + String(p.ntrp).replace('.', ',')
          + (pointsOfPlayer(p) ? ' · очки пары ' + pointsOfPlayer(p) : '')));
      }
      if (p.replacedFrom) it.appendChild(txt('div', 't2', 'заменил: ' + p.replacedFrom));
    } else {
      const t2 = el('div', 't2');
      t2.innerHTML = (p.ntrp == null ? 'уровень неизвестен' : 'уровень ' + String(p.ntrp).replace('.', ','))
        + (p.phone ? ' · ' + escapeHtml(p.phone) : '')
        // Очки сезона — то, по чему пойдёт сеяние, если никого не отметили
        // галочкой. Перенесённое рукой показываем отдельно: иначе не
        // понять, что именно правишь, а что пришло с турниров.
        + (pointsOfPlayer(p) != null
          ? ' · очки сезона ' + pointsOfPlayer(p)
            + (carryOfClient(p.players[0]) ? ' (перенос ' + carryOfClient(p.players[0]) + ')' : '')
          : '')
        + (p.replacedFrom ? ' · заменил: ' + escapeHtml(p.replacedFrom) : '')
        // Кто и когда принял взнос — спор «я же платил» разбирают по этому.
        + (p.paid && p.paidAt
          ? ' · взнос принят ' + escapeHtml(shortDateTime(p.paidAt))
            + (clientById(p.paidBy) ? ', ' + escapeHtml(clientById(p.paidBy).name) : '')
          : '');
      it.appendChild(t2);
    }

    const acts = el('div', 'acts');
    if (!t.drawnAt && p.status !== 'withdrawn') {
      acts.appendChild(btn(p.seeded ? 'Убрать из сеяных' : 'Сеяный', 'btn sm sec', () =>
        act(() => api('adminTournamentParticipant',
          { id: t.id, op: 'seed', participantId: p.id, seeded: !p.seeded }),
        p.seeded ? 'Больше не сеяный' : 'Отмечен сеяным')));
    }
    // Перенос очков из клубной таблицы: сезон начался без сайта, и у
    // людей уже есть набранное. Правит владелец в любой момент: после
    // жеребьёвки правка сеяние этого турнира уже не двигает, а сумма
    // сезона нужна следующим. У пары — кнопкой в строке игрока.
    if (!pair && canEdit && db.tournamentPoints?.season === '2026' && p.status !== 'withdrawn') {
      acts.appendChild(btn('Очки сезона', 'btn sm sec', () => openCarryForm(t, p.players[0], p.name)));
    }
    if (t.fee && !pair) {
      acts.appendChild(btn(p.paid ? 'Снять отметку взноса' : 'Взнос внесён', 'btn sm sec', () =>
        act(() => api('adminTournamentParticipant',
          { id: t.id, op: 'paid', participantId: p.id, paid: !p.paid }), 'Отметка изменена')));
    }
    if (p.status !== 'withdrawn') {
      if (!t.drawnAt) {
        if (pair) {
          acts.appendChild(btn('Разбить пару', 'btn sm sec', () =>
            act(() => api('adminTournamentParticipant',
              { id: t.id, op: 'split', participantId: p.id }), 'Пара разбита — оба ищут пару')));
        }
        acts.appendChild(btn('Убрать', 'btn sm danger', () =>
          act(() => api('adminTournamentParticipant',
            { id: t.id, op: 'remove', participantId: p.id }), 'Убран из состава')));
      } else {
        if (!pair) {
          acts.appendChild(btn('Заменить', 'btn sm sec', () => openPickClient(t,
            'Кем заменить: ' + p.name,
            pickIntoTournament(t, 'replace', { participantId: p.id }, 'Участник заменён'))));
        }
        acts.appendChild(btn('Снять с турнира', 'btn sm danger', () => openWithdrawForm(t, p)));
      }
    }
    it.appendChild(acts);
    list.appendChild(it);
  });

  if (!t.drawnAt) {
    const add = el('div', 'acts');
    add.appendChild(btn(t.kind === 'doubles' ? 'Записать пару' : 'Добавить участника', 'btn sm', () =>
      (t.kind === 'doubles' ? openAddPair(t)
        : openPickClient(t, 'Кого записать', pickIntoTournament(t, 'add', {}, 'Записан')))));
    card.appendChild(add);
  }

  // Ищут пару — записались в парный турнир без партнёра. Места в составе
  // не занимают; владелец сводит двоих кнопкой, как в тренировках «пары».
  const seekers = t.waitlist.filter(p => p.waitReason === 'partner');
  if (seekers.length) {
    const box = el('div', 'card');
    box.innerHTML = '<h2>Ищут пару <span class="sub">' + plural(seekers.length, 'человек', 'человека', 'человек')
      + '</span></h2>';
    view.appendChild(box);
    box.appendChild(txt('div', 'empty', 'Записались без партнёра. «Свести в пару» — и пара встанет в состав '
      + (t.payFirst && t.fee ? 'после взноса обоих.' : 'по обычным правилам.')));
    seekers.forEach(p => {
      const it = el('div', 'item');
      const g = (p.genders || [])[0];
      it.innerHTML = '<div class="t1">' + escapeHtml(p.name)
        + (t.gender === 'mixed' && g ? ' <span class="pill grey">' + (g === 'm' ? 'мужчина' : 'женщина') + '</span>' : '')
        + (t.fee && p.paid ? ' <span class="pill ok">взнос внесён</span>' : '') + '</div>'
        + '<div class="t2">' + (p.ntrp == null ? 'уровень неизвестен' : 'уровень ' + String(p.ntrp).replace('.', ','))
        + (p.phone ? ' · ' + escapeHtml(p.phone) : '')
        + (pointsOfPlayer(p) ? ' · очки ' + pointsOfPlayer(p) : '')
        + (p.at ? ' · заявка ' + escapeHtml(shortDateTime(p.at)) : '') + '</div>';
      const acts = el('div', 'acts');
      const others = seekers.filter(x => x.id !== p.id
        && (t.gender !== 'mixed' || (x.genders || [])[0] !== g));
      if (others.length) {
        acts.appendChild(btn('Свести в пару', 'btn sm', () => openPairWith(t, p, others)));
      }
      if (t.fee) {
        acts.appendChild(btn(p.paid ? 'Снять отметку взноса' : 'Взнос внесён', 'btn sm sec', () =>
          act(() => api('adminTournamentParticipant',
            { id: t.id, op: 'paid', participantId: p.id, paid: !p.paid }), 'Отметка изменена')));
      }
      acts.appendChild(btn('Убрать', 'btn sm danger', () =>
        act(() => api('adminTournamentParticipant',
          { id: t.id, op: 'remove', participantId: p.id }), 'Убран')));
      it.appendChild(acts);
      box.appendChild(it);
    });
  }

  // Заявки, ждущие оплаты взноса. Место в составе они не занимают:
  // «зарегистрирован только после оплаты». Получили деньги — одна кнопка,
  // и человек в составе с отметкой, кто принял. У пары взнос с каждого:
  // заплатил второй — пара встаёт в состав сама.
  const feeWait = t.waitlist.filter(p => p.waitReason === 'fee');
  if (feeWait.length) {
    const left = Math.max(0, t.maxParticipants - t.taken);
    const box = el('div', 'card');
    box.innerHTML = '<h2>Ждут оплаты <span class="sub">' + plural(feeWait.length, 'заявка', 'заявки', 'заявок')
      + ' · ' + (left ? 'мест осталось ' + left : 'мест нет') + '</span></h2>';
    view.appendChild(box);
    box.appendChild(txt('div', 'empty',
      'Взнос ' + t.fee + ' ₽'
      + (t.kind === 'doubles' ? ' с каждого игрока' : '') + '. Прислали скриншот оплаты — нажмите '
      + '«Взнос получен»: ' + (t.kind === 'doubles' ? 'пара встанет в состав, когда заплатят оба. '
        : 'человек встанет в состав. ')
      + (left ? '«В состав без оплаты» — место за человеком, но в составе, в посте группы и на сайте '
        + 'он помечен красным, пока взнос не отмечен.'
        : 'Мест уже нет — взнос у этих людей брать не нужно.')));
    feeWait.forEach(p => {
      const it = el('div', 'item');
      const pair = (p.players || []).length > 1;
      it.appendChild(txt('div', 't1', p.name));
      if (pair) {
        p.players.forEach((id, i) => it.appendChild(pairPlayerLine(t, p, i, false)));
      } else {
        it.appendChild(txt('div', 't2', (p.ntrp == null ? 'уровень неизвестен' : 'уровень ' + String(p.ntrp).replace('.', ','))
          + (p.phone ? ' · ' + p.phone : '')));
      }
      if (p.at) it.appendChild(txt('div', 't2', 'заявка ' + shortDateTime(p.at)));
      const acts = el('div', 'acts');
      if (!t.drawnAt && left) {
        acts.appendChild(btn(pair ? 'Взнос получен от обоих — в состав' : 'Взнос получен — в состав', 'btn sm', () =>
          act(() => api('adminTournamentParticipant',
            { id: t.id, op: 'promote', participantId: p.id, paid: true }), 'Взнос отмечен, в составе')));
        // Без оплаты — по слову организатора (02.11.2026): место за
        // человеком, а красная пометка в составе, в посте группы и на
        // сайте висит, пока не нажмут «Взнос внесён».
        acts.appendChild(btn('В состав без оплаты', 'btn sm sec', () =>
          act(() => api('adminTournamentParticipant',
            { id: t.id, op: 'promote', participantId: p.id }), 'В составе, взнос не отмечен')));
      }
      acts.appendChild(btn('Убрать', 'btn sm danger', () =>
        act(() => api('adminTournamentParticipant',
          { id: t.id, op: 'remove', participantId: p.id }), 'Заявка убрана')));
      it.appendChild(acts);
      box.appendChild(it);
    });
  }

  const otherWait = t.waitlist.filter(p => p.waitReason !== 'fee' && p.waitReason !== 'partner');
  if (otherWait.length) {
    const wait = el('div', 'card');
    wait.innerHTML = '<h2>Лист ожидания <span class="sub">уровень не подошёл или состав полон</span></h2>';
    view.appendChild(wait);
    otherWait.forEach(p => {
      const it = el('div', 'item');
      it.innerHTML = '<div class="t1">' + escapeHtml(p.name) + '</div>'
        + '<div class="t2">' + (p.ntrp == null ? 'уровень неизвестен'
          : ((p.players || []).length > 1 ? 'сумма уровней ' : 'уровень ') + String(p.ntrp).replace('.', ','))
        + (p.waitReason === 'level' ? ' · не подходит по уровню' : ' · состав был полон')
        + (p.phone ? ' · ' + escapeHtml(p.phone) : '') + '</div>';
      const acts = el('div', 'acts');
      if (!t.drawnAt) {
        // У турнира «место после оплаты» допуск не отменяет взноса:
        // допущенный встаёт ждать оплаты, и кнопка так и называется.
        acts.appendChild(btn(t.payFirst ? 'Допустить — ждёт оплаты' : 'В состав', 'btn sm', () =>
          act(() => api('adminTournamentParticipant',
            { id: t.id, op: 'promote', participantId: p.id }),
          t.payFirst ? 'Допущен — ждёт оплаты взноса' : 'Переведён в состав')));
      }
      acts.appendChild(btn('Убрать', 'btn sm danger', () =>
        act(() => api('adminTournamentParticipant',
          { id: t.id, op: 'remove', participantId: p.id }), 'Убран')));
      it.appendChild(acts);
      wait.appendChild(it);
    });
  }
}

// Строка игрока в паре: имя, пол (микст), уровень, телефон, очки и
// взнос — у каждого свой. Кнопки по человеку: взнос, очки сезона и замена
// (после жеребьёвки меняют одного — второй остаётся).
function pairPlayerLine(t, p, i, withActs) {
  const id = p.players[i];
  const line = el('div', 'pair-line');
  const g = (p.genders || [])[i];
  const mark = (p.paidEach || [])[i];
  const lvl = (p.levels || [])[i];
  const phone = (p.phones || [])[i];
  const pts = pointsOfClient(id);
  line.innerHTML = '<div class="t2"><b>' + escapeHtml((p.names || [])[i] || '') + '</b>'
    + (t.gender === 'mixed' && g ? ' · ' + (g === 'm' ? 'мужчина' : 'женщина') : '')
    + ' · ' + (lvl == null ? 'уровень неизвестен' : 'уровень ' + String(lvl).replace('.', ','))
    + (phone ? ' · ' + escapeHtml(phone) : '')
    + (pts != null ? ' · очки ' + pts + (carryOfClient(id) ? ' (перенос ' + carryOfClient(id) + ')' : '') : '')
    + (t.fee ? (mark ? ' · <span class="pill ok">взнос внесён</span>'
      + (mark.at ? ' ' + escapeHtml(shortDateTime(mark.at)) : '')
      + (clientById(mark.by) ? ', ' + escapeHtml(clientById(mark.by).name) : '')
      : ' · <span class="pill bad">взнос не сдан</span>') : '')
    + '</div>';
  const acts = el('div', 'acts');
  if (t.fee) {
    acts.appendChild(btn(mark ? 'Снять взнос' : 'Взнос внесён', 'btn sm sec', () =>
      act(() => api('adminTournamentParticipant',
        { id: t.id, op: 'paid', participantId: p.id, playerId: id, paid: !mark }), 'Отметка изменена')));
  }
  if (withActs && db.tournamentPoints?.season === '2026' && p.status !== 'withdrawn') {
    acts.appendChild(btn('Очки сезона', 'btn sm sec', () => openCarryForm(t, id, (p.names || [])[i] || '')));
  }
  if (withActs && t.drawnAt && p.status !== 'withdrawn') {
    acts.appendChild(btn('Заменить', 'btn sm sec', () => openPickClient(t,
      'Кем заменить: ' + ((p.names || [])[i] || ''),
      pickIntoTournament(t, 'replace', { participantId: p.id, playerId: id }, 'Игрок заменён'))));
  }
  if (acts.children.length) line.appendChild(acts);
  return line;
}

// Свести в пару: второго выбирают из тех же «ищут пару» (в миксте —
// другого пола).
function openPairWith(t, p, others) {
  const body = el('div');
  body.innerHTML = '<h3>Свести в пару</h3><div class="m-sub">' + escapeHtml(p.name) + ' — с кем?</div>';
  const list = el('div', 'picklist');
  others.forEach(o => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(o.name) + '</div>'
      + '<div class="t2">' + (o.ntrp == null ? 'уровень неизвестен' : 'уровень ' + String(o.ntrp).replace('.', ','))
      + (p.ntrp != null && o.ntrp != null ? ' · сумма пары ' + String(p.ntrp + o.ntrp).replace('.', ',') : '')
      + '</div>';
    it.addEventListener('click', () => {
      closeModal();
      act(() => api('adminTournamentParticipant',
        { id: t.id, op: 'pair', participantId: p.id, withId: o.id }), 'Пара сведена');
    });
    list.appendChild(it);
  });
  body.appendChild(list);
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
}

// Запись пары из панели: первый игрок, потом партнёр (или «ищет пару»),
// в миксте — кто из них мужчина. Каждый — карточкой из списка или
// приезжим по имени и телефону, как и одиночка.
function openAddPair(t) {
  openPickClient(t, 'Записать пару: первый игрок', (first) => {
    const firstName = first.clientId ? (clientById(first.clientId) || {}).name
      : (first.newClient.firstName + (first.newClient.lastName ? ' ' + first.newClient.lastName : ''));
    const body = el('div');
    body.innerHTML = '<h3>Партнёр</h3><div class="m-sub">' + escapeHtml(firstName || '') + ' — с кем играет?</div>';
    let gender = null;
    if (t.gender === 'mixed') {
      gender = document.createElement('select');
      gender.appendChild(opt('m', 'мужчина (партнёр — женщина)'));
      gender.appendChild(opt('w', 'женщина (партнёр — мужчина)'));
      wrapField(body, (firstName || 'Первый игрок') + ' в паре —', gender);
    }
    const acts = el('div', 'm-acts');
    acts.appendChild(btn('Без партнёра — в «ищут пару»', 'btn sec', () => {
      closeModal();
      pickIntoTournament(t, 'add', { gender: gender ? gender.value : undefined }, 'Записан — ищет пару')(first);
    }));
    acts.appendChild(btn('Выбрать партнёра', 'btn', () => {
      const g = gender ? gender.value : undefined;
      closeModal();
      openPickClient(t, 'Партнёр для ' + (firstName || 'первого игрока'), (second) => {
        pickIntoTournament(t, 'add', {
          gender: g, partnerClientId: second.clientId, partnerNewClient: second.newClient,
        }, 'Пара записана')(first);
      }, first.clientId);
    }));
    body.appendChild(acts);
    showModal(body);
  });
}

function participantName(t, id) {
  const p = (t.participants || []).find(x => x.id === id);
  return p ? p.name : '—';
}

function matchScoreText(m) {
  if (!m.winner) return '';
  if (m.walkover) return 'без игры';
  return (m.sets || []).map(s => s[0] + ':' + s[1]).join(' ');
}

// Группа — крестовина, как в бумажном протоколе и как на всех турнирных
// сайтах: строки и столбцы это одни и те же игроки, в клетке счёт их
// встречи. Счёт вбивается прямо по клетке — списка пар больше нет, у
// кругового на шестнадцать человек он был на сто двадцать строк.
function renderTournamentGroup(view, t, g) {
  const card = el('div', 'card');
  const left = g.matches.filter(m => !m.winner).length;
  card.innerHTML = '<h2>Группа ' + escapeHtml(g.key)
    + ' <span class="sub">' + (left
      ? 'не сыграно ' + left + ' из ' + g.matches.length + ' · нажмите на клетку, чтобы вписать счёт'
      : 'все матчи сыграны') + '</span></h2>';
  view.appendChild(card);

  // Так же, как на странице сетки: строки по месту в группе после
  // жеребьёвки, номер строки он же номер столбца (1–4 по обеим осям), а
  // место и подсветка выходящих — только у доигранной группы. Номера
  // записи поперёк таблицы (3, 12, 15, 8) путали.
  const done = !left;
  const byId = new Map((t.participants || []).map(p => [p.id, p]));
  const slotOf = row => {
    const p = byId.get(row.participantId);
    return p && Number.isInteger(p.slot) ? p.slot : 99;
  };
  const rows = g.table.slice().sort((x, y) => slotOf(x) - slotOf(y));
  const members = rows.map(row => byId.get(row.participantId)).filter(Boolean);
  const annulled = new Set(g.table.filter(r => r.annulled).map(r => r.participantId));

  const scroll = el('div', 'cross-wrap');
  const table = el('table', 'tbl cross' + (t.kind === 'doubles' ? ' pairs' : ''));
  let head = '<thead><tr><th class="pl"></th><th class="who">Игрок</th>';
  members.forEach((p, i) => { head += '<th class="sc">' + (i + 1) + '</th>'; });
  head += '<th class="agg">Очки</th><th class="agg">Сеты</th><th class="agg">Геймы</th>'
    + (done ? '<th class="pl">Место</th>' : '') + '</tr></thead>';
  table.innerHTML = head;

  const body = document.createElement('tbody');
  rows.forEach((row, i) => {
    const me = members.find(p => p.id === row.participantId);
    const tr = document.createElement('tr');
    // Куда ушёл из группы — с сервера (exitMarks), как на странице сетки.
    if (row.status === 'withdrawn') tr.className = 'off';
    else if (row.exit === 'alpha') tr.className = 'up';
    else if (row.exit === 'playin') tr.className = 'pi';

    const pl = el('td', 'pl'); pl.textContent = String(i + 1);
    tr.appendChild(pl);

    const who = el('td', 'who');
    who.innerHTML = escapeHtml(surnameFirst(row.name))
      // Очки сезона сеяного на момент жеребьёвки — в скобках.
      + (me && me.seedPoints ? ' <span class="sub">(' + me.seedPoints + ')</span>' : '')
      + (row.annulled ? ' <span class="sub">результаты аннулированы</span>' : '');
    tr.appendChild(who);

    members.forEach(op => {
      const td = el('td', 'sc');
      if (!me || op.id === me.id) { td.className = 'sc self'; tr.appendChild(td); return; }
      const m = g.matches.find(x => (x.a === me.id && x.b === op.id) || (x.a === op.id && x.b === me.id));
      // Счёт аннулированного матча никуда не делся — его видно, если открыть
      // клетку, — но в крестовине он не показывается: рядом с клетками,
      // которые считаются, он читался бы как ещё один результат.
      const off = annulled.has(me.id) || annulled.has(op.id);
      td.innerHTML = off ? '<span class="pend">—</span>' : crossCellHtml(m, me.id);
      if (m && t.status !== 'finished') {
        td.classList.add('hit');
        td.title = row.name + ' — ' + (members.find(p => p.id === op.id) || {}).name
          + (off ? ' · в таблицу не идёт, снятие с аннулированием' : '');
        // Счёт — глазами игрока строки: нажали в строке Морозова — Морозов
        // слева, даже если в матче он записан вторым (04.11.2026).
        td.addEventListener('click', () => openScoreForm(t, m, me.id));
      } else if (off) {
        td.title = 'В таблицу не идёт: снятие с аннулированием';
      }
      tr.appendChild(td);
    });

    const pts = el('td', 'pts'); pts.innerHTML = '<b>' + row.points + '</b>';
    tr.appendChild(pts);
    // Сеты и геймы — то, чем решается место при равных очках. Без них
    // непонятно, почему один выше другого при тех же двух победах.
    const sets = el('td', 'agg');
    sets.innerHTML = row.setsWon + ':' + row.setsLost + ' ' + diffTag(row.setDiff);
    tr.appendChild(sets);
    const games = el('td', 'agg');
    games.innerHTML = row.gamesWon + ':' + row.gamesLost + ' ' + diffTag(row.gameDiff);
    tr.appendChild(games);
    if (done) {
      const place = el('td', 'pl'); place.textContent = row.place || '—';
      tr.appendChild(place);
    }

    body.appendChild(tr);
  });
  table.appendChild(body);
  scroll.appendChild(table);
  card.appendChild(scroll);
}

// «Фамилия И.» — как на странице сетки и на листе для стенда: таблицу
// группы в панели сверяют с бумажной. Имя в данных — «Имя Фамилия».
function surnameFirst(name) {
  // Пара — «Имя Фамилия / Имя Фамилия»: каждого по отдельности.
  if (String(name || '').indexOf(' / ') >= 0) return String(name).split(' / ').map(surnameFirst).join(' / ');
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts.join(' ');
  return parts.slice(1).join(' ') + ' ' + parts[0].charAt(0).toUpperCase() + '.';
}

// Разница со знаком: ею и решается место при равных очках, поэтому она
// подписана отдельно и цветом.
function diffTag(d) {
  const v = Number(d) || 0;
  if (!v) return '<span class="diff zero">0</span>';
  return '<span class="diff ' + (v > 0 ? 'plus' : 'minus') + '">'
    + (v > 0 ? '+' : '−') + Math.abs(v) + '</span>';
}

// Счёт глазами того, чья это строка. Пустая клетка — матч не сыгран.
function crossCellHtml(m, meId) {
  if (!m) return '';
  if (!m.winner) return '<span class="pend">—</span>';
  const iAmA = m.a === meId;
  const won = (m.winner === 'a') === iAmA;
  if (m.walkover) return '<span class="' + (won ? 'w' : 'l') + '">' + (won ? '+' : '−') + '</span>';
  const sets = (m.sets || []).map(s => (iAmA ? s[0] + ':' + s[1] : s[1] + ':' + s[0])).join(' ');
  return '<span class="' + (won ? 'w' : 'l') + '">' + escapeHtml(sets) + '</span>';
}

function renderTournamentBracket(view, t, key, title, sub) {
  const bracket = t[key];
  if (!bracket) return;
  const card = el('div', 'card');
  card.innerHTML = '<h2>' + escapeHtml(title)
    + (sub ? ' <span class="sub">' + escapeHtml(sub) + '</span>' : '') + '</h2>';
  view.appendChild(card);

  bracket.rounds.forEach(r => {
    card.appendChild(txt('div', 't2', r.label));
    r.matches.forEach(m => card.appendChild(matchRow(t, m)));
  });
}

// Место в АЛЬФА, которое ждёт победителя стыка, — словами, а не прочерком:
// иначе пустая клетка читается как свободный проход.
function waitLabel(t, m, side) {
  // Матч за третье место виден с самого начала плей-офф: пустое место —
  // за проигравшим своего полуфинала (первый полуфинал садит на «a»).
  if ((m.stage === 'third' || m.stage === 'cons-third') && !m[side]) {
    return 'проигравший ' + (side === 'a' ? '1' : '2') + '-го полуфинала';
  }
  if (!m[side === 'a' ? 'waitA' : 'waitB'] || !t.playin) return null;
  // Без номера: после последнего стыка победители пересаживаются.
  return 'победитель стыка';
}

function matchRow(t, m) {
  const it = el('div', 'item' + (m.winner ? '' : ' hl'));
  const a = waitLabel(t, m, 'a') || participantName(t, m.a);
  const b = waitLabel(t, m, 'b') || participantName(t, m.b);
  const winA = m.winner === 'a', winB = m.winner === 'b';
  it.innerHTML = '<div class="t1">'
    + (m.stage === 'playin' ? 'Стык ' + (m.slot + 1) + ': ' : '')
    + (winA ? '<b>' + escapeHtml(a) + '</b>' : escapeHtml(a))
    + ' — '
    + (winB ? '<b>' + escapeHtml(b) + '</b>' : escapeHtml(b))
    + (m.winner ? ' <span class="pill ok">' + escapeHtml(matchScoreText(m)) + '</span>' : '')
    + '</div>';

  if (t.status !== 'finished') {
    const acts = el('div', 'acts');
    if (m.a && m.b) {
      acts.appendChild(btn(m.winner ? 'Изменить счёт' : 'Счёт', 'btn sm', () => openScoreForm(t, m)));
    } else {
      it.appendChild(txt('div', 't2', 'Соперник ещё не определился.'));
    }
    it.appendChild(acts);
  }
  return it;
}

// Ввод счёта. Полей ровно столько, сколько сетов в формате турнира:
// лишние клетки — прямой путь к «6:4 6:3 0:0» в таблице.
//
// firstId — кого показать слева. Из таблицы группы это игрок строки, и
// счёт вводят с его стороны; в матче он может быть записан вторым, тогда
// поля переворачиваются туда и обратно здесь, а сервер получает счёт
// в своём порядке.
function openScoreForm(t, m, firstId) {
  const flip = !!firstId && firstId === m.b;
  const [L, R] = flip ? ['b', 'a'] : ['a', 'b'];
  const idx = side => (side === 'a' ? 0 : 1);
  const body = el('div');
  body.innerHTML = '<h3>Счёт матча</h3>'
    + '<div class="m-sub">' + escapeHtml(participantName(t, m[L]))
    + ' — ' + escapeHtml(participantName(t, m[R])) + '</div>';

  const maxSets = t.scoring.mode === 'set2' ? 3 : 1;
  const rows = [];
  for (let i = 0; i < maxSets; i++) {
    const row = el('div', 'score-row');
    const left = document.createElement('input');
    const right = document.createElement('input');
    [left, right].forEach(inp => {
      inp.type = 'number'; inp.min = '0'; inp.max = '99'; inp.inputMode = 'numeric';
      inp.value = m.sets && m.sets[i] ? String(m.sets[i][idx(inp === left ? L : R)]) : '';
    });
    row.appendChild(left);
    row.appendChild(txt('span', 'score-sep', ':'));
    row.appendChild(right);
    const label = maxSets === 1 ? 'Счёт'
      : (i === 2 ? (t.scoring.decider === 'tb10' ? 'Решающий тай-брейк' : 'Третий сет') : (i + 1) + '-й сет');
    wrapField(body, label + (i === 2 ? ' — если играли' : ''), row);
    rows.push([left, right]);
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  if (m.winner) {
    acts.appendChild(btn('Стереть счёт', 'btn danger', () => {
      closeModal();
      scoreAct(api('adminTournamentScore', { id: t.id, matchId: m.id, clear: true }), 'Счёт стёрт');
    }));
  }
  acts.appendChild(btn('Сохранить', 'btn', () => {
    const sets = [];
    for (const [left, right] of rows) {
      if (left.value === '' && right.value === '') continue;
      sets.push(flip ? [Number(right.value), Number(left.value)] : [Number(left.value), Number(right.value)]);
    }
    if (!sets.length) { toast('Введите счёт'); return; }
    closeModal();
    scoreAct(api('adminTournamentScore', { id: t.id, matchId: m.id, sets }), 'Счёт записан');
  }));
  body.appendChild(acts);

  // Не пришёл — техническое поражение. Отдельными кнопками, а не
  // счётом 6:0: в таблице это разные вещи, и геймы за неявку не идут.
  const wo = el('div', 'acts');
  wo.appendChild(txt('div', 't2', 'Не явился:'));
  // Победу без игры получает тот, кто пришёл, — другая сторона.
  [[L, R], [R, L]].forEach(([absent, present]) => {
    wo.appendChild(btn(participantName(t, m[absent]), 'btn sm sec', () => {
      closeModal();
      scoreAct(api('adminTournamentScore',
        { id: t.id, matchId: m.id, walkover: present }), 'Техническое поражение');
    }));
  });
  body.appendChild(wo);

  showModal(body);
}

// Последний матч групп при досрочных собирает плей-офф сам — об этом
// стоит сказать словами, иначе сетка просто «появилась».
async function scoreAct(request, okText) {
  const res = await act(() => request);
  if (!res) return;
  if (res.earlyLaunched) {
    toast('Группы доиграны — плей-офф собран, досрочные матчи на своих местах', 6000);
  } else if (res.earlyDropped) {
    toast(okText + '. Досрочная пара без счёта убрана: она больше не известна наверняка', 6000);
  } else {
    toast(okText);
  }
}

// Снятие по ходу турнира. Главный вопрос тут не «снимать ли», а что делать
// с уже сыгранным: травма в первом гейме и «уехал по делам» заслуживают
// разного, и угадать это система не может. Правило подставляет ответ,
// решает организатор.
function openWithdrawForm(t, p) {
  const body = el('div');
  body.innerHTML = '<h3>Снять с турнира?</h3>'
    + '<div class="m-sub">' + escapeHtml(p.name) + '</div>'
    + '<div class="empty">Несыгранные матчи станут техническими поражениями, '
    + 'а в сетке соперники пройдут дальше.</div>';

  let annul = true;
  if (p.played) {
    const sel = document.createElement('select');
    const opts = [
      ['annul', 'Не считать никому' + (p.annulSuggested ? ' — по правилу' : '')],
      ['keep', 'Оставить в таблице' + (p.annulSuggested ? '' : ' — по правилу')],
    ];
    opts.forEach(([v, label]) => {
      const o = document.createElement('option');
      o.value = v; o.textContent = label;
      sel.appendChild(o);
    });
    sel.value = p.annulSuggested ? 'annul' : 'keep';
    annul = sel.value === 'annul';
    wrapField(body, 'Уже сыгранные им матчи', sel);

    const hint = txt('div', 'empty', '');
    const paint = () => {
      annul = sel.value === 'annul';
      hint.textContent = annul
        ? 'Его матчи выйдут из таблицы у всех — и победы, и поражения. Никто не '
          + 'останется с результатом, которого другим не досталось.'
        : 'Сыгранное останется в очках соперников. Тем, кто с ним сыграть не '
          + 'успел, такого результата не достанется.';
    };
    paint();
    sel.addEventListener('change', paint);
    body.appendChild(hint);
    // Иначе владелец решит, что аннулирование заодно стирает и уровень.
    body.appendChild(txt('div', 'empty',
      'На игровой уровень это не влияет: сыгранный матч в нём остаётся в любом случае.'));
  } else {
    body.appendChild(txt('div', 'empty', 'На корт он не выходил — считать соперникам нечего.'));
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Снять', 'btn danger', () => {
    closeModal();
    act(() => api('adminTournamentParticipant',
      { id: t.id, op: 'withdraw', participantId: p.id, annul }), 'Участник снят');
  }));
  body.appendChild(acts);
  showModal(body);
}

// Выбор участника: участник турнира — всегда карточка клиента, иначе нет
// ни уровня для жеребьёвки, ни зачёта сыгранного. Ищем по тому же списку,
// что и на вкладке «Клиенты», — он уже приехал вместе с панелью. Приезжего,
// которого в базе нет, заводим здесь же, именем и телефоном: гонять
// администратора ради одной карточки на другую вкладку — лишний круг.
//
// onPick получает { clientId } или { newClient: { firstName, lastName,
// phone } } — ровно те поля, что уходят на сервер.
function openPickClient(t, title, onPick, exclude) {
  const body = el('div');
  body.innerHTML = '<h3>' + escapeHtml(title) + '</h3>'
    + '<div class="m-sub">В турнир записываются клиенты центра. Нет человека в списке — '
    + 'заведите карточку прямо здесь: имя и телефон, как при записи аренды.</div>';

  const search = document.createElement('input');
  search.placeholder = 'Имя или телефон';
  wrapField(body, 'Поиск', search);

  const list = el('div', 'picklist');
  body.appendChild(list);

  // Новая карточка. Совпадёт телефон с уже заведённым — сервер возьмёт
  // того человека, а не заведёт двойника.
  const fresh = el('div', 'item');
  fresh.appendChild(txt('div', 't1', 'Нет в базе — завести карточку и записать'));
  const names = nameFieldsInto(fresh, '', '');
  const phone = document.createElement('input');
  phone.type = 'tel';
  phone.placeholder = '+7 918 000-00-00';
  wrapField(fresh, 'Телефон', phone);
  const freshActs = el('div', 'acts');
  freshActs.appendChild(btn('Завести и записать', 'btn sm', () => {
    if (names.first.value.trim().length < 2) { toast('Укажите имя'); return; }
    if (phone.value.replace(/\D/g, '').length < 10) { toast('Проверьте номер телефона'); return; }
    closeModal();
    onPick({ newClient: {
      firstName: names.first.value.trim(), lastName: names.last.value.trim(), phone: phone.value.trim(),
    } });
  }));
  fresh.appendChild(freshActs);
  body.appendChild(fresh);

  // Синяя, а не серая: серая под карточками клиентов читалась как
  // подпись, и завести новую карточку не догадывались.
  const openFresh = btn('Нет в списке — завести карточку', 'btn sm', () => showFresh(true));
  const openRow = el('div', 'acts');
  openRow.appendChild(openFresh);
  body.appendChild(openRow);

  // Вписанное руками в форму не трогаем: поиск дальше может сузиться,
  // а набранное имя пропадать не должно.
  let touched = false;
  [names.first, names.last, phone].forEach(x => x.addEventListener('input', () => { touched = true; }));
  function showFresh(on) {
    fresh.style.display = on ? '' : 'none';
    openRow.style.display = on ? 'none' : '';
  }

  const taken = new Set();
  (t.participants || []).concat(t.waitlist || []).forEach(p => (p.players || []).forEach(id => taken.add(id)));
  if (exclude) taken.add(exclude);

  function draw() {
    const raw = search.value.trim();
    const q = raw.toLowerCase();
    // Телефон хранится без кода страны, а на стойке набирают с начала:
    // «8918…», «+7918…». Ведущую 7 или 8 одиннадцатизначного номера
    // отбрасываем, иначе свой человек не находится и заводится двойник.
    const qd = raw.replace(/\D/g, '');
    const digits = qd.length === 11 && /^[78]/.test(qd) ? qd.slice(1) : qd;
    list.innerHTML = '';
    const found = (db.clients || [])
      .filter(c => !taken.has(c.id))
      .filter(c => !q || c.name.toLowerCase().indexOf(q) >= 0
        || (digits.length >= 3 && String(c.phone || '').indexOf(digits) >= 0))
      .slice(0, 20);
    if (!found.length) {
      list.appendChild(txt('div', 'empty', 'Никого не нашли.'));
      // Набранное в поиске — это и есть данные нового человека: номер
      // или имя, смотря что вводили.
      if (!touched) {
        if (digits.length >= 5) { phone.value = raw; names.fill(''); } else { names.fill(raw); phone.value = ''; }
      }
      showFresh(true);
      return;
    }
    if (!touched) showFresh(false);
    found.forEach(c => {
      const it = el('div', 'item');
      it.innerHTML = '<div class="t1">' + escapeHtml(c.name) + '</div>'
        + '<div class="t2">' + escapeHtml(c.phone || '')
        + (c.ntrp == null ? ' · уровень неизвестен' : ' · уровень ' + String(c.ntrp).replace('.', ',')) + '</div>';
      it.addEventListener('click', () => { closeModal(); onPick({ clientId: c.id }); });
      list.appendChild(it);
    });
  }
  search.addEventListener('input', draw);
  draw();

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  body.appendChild(acts);
  showModal(body);
  setTimeout(() => search.focus(), 50);
}

// Запись из окна выбора. Приезжего сервер заводит сам — говорим, завёл
// ли он карточку или нашёл по номеру уже существующую: вписанное в форму
// имя могло быть другим.
function pickIntoTournament(t, op, extra, okText) {
  return who => act(() => api('adminTournamentParticipant', Object.assign({ id: t.id, op }, extra, who)))
    .then(res => {
      if (!res) return;
      if (!res.walkIn) { toast(okText); return; }
      toast(okText + (res.walkIn.created ? ' · заведена карточка: ' : ' · найден по телефону: ')
        + res.walkIn.name, 3500);
    });
}

// Как лягут люди по группам: поровну, остаток по первым. Тот же расчёт,
// что на сервере, — здесь он только для показа, решает всё равно сервер.
function groupSizes(count, groupCount) {
  if (!groupCount) return [];
  const base = Math.floor(count / groupCount);
  const extra = count % groupCount;
  return Array.from({ length: groupCount }, (_, i) => base + (i < extra ? 1 : 0));
}

function confirmDraw(t) {
  const count = t.taken;
  const body = el('div');
  body.innerHTML = '<h3>Провести жеребьёвку?</h3>'
    + '<div class="m-sub">' + escapeHtml(t.title) + ' · записалось ' + (t.kind === 'doubles' ? 'пар ' : '') + count
    + ' из ' + t.maxParticipants + '</div>';

  const withGroups = t.format.groupCount > 0;
  // Замысел карточки задаёт желаемый размер группы, а не жёсткое их
  // число: четыре группы на шестнадцать мест — это «по четыре в группе».
  // При одиннадцати записавшихся групп нужно три (4-4-3), иначе выйдет
  // 3-3-3-2, и из двойки пройдут оба, сыграв один матч вместо трёх.
  const target = Math.max(2, Math.ceil(t.maxParticipants / (t.format.groupCount || 1)));
  const suggested = Math.max(1, Math.min(6, t.format.groupCount, Math.ceil(count / target)));

  // Раскладку и выход выбирают глазами, а не из выпадающего списка: при
  // недоборе решение упирается в число игр и в то, сколько длится день.
  // Шестнадцать мест, пришло одиннадцать — четыре группы это 3-3-3-2 и 12
  // матчей в группах, три группы это 4-4-3 и 15. Выход из групп ещё
  // сильнее: при 6×3 стыки добавляют шесть матчей, около двух часов на
  // двух кортах. Поэтому каждый вариант посчитан целиком — считает сервер,
  // тем же правилом, по которому потом соберёт сетку.
  const plans = t.drawPlans || [];
  let groupCount = suggested;
  let choice = { scheme: t.format.scheme || 'fill', advance: t.format.advance };
  const picks = el('div');
  const ways = el('div');

  function refresh() {
    picks.innerHTML = '';
    plans.forEach(p => {
      const totals = p.variants.map(v => v.total);
      const it = el('div', 'item pick' + (p.groupCount === groupCount ? ' on' : ''));
      const small = Math.min.apply(null, p.sizes), big = Math.max.apply(null, p.sizes);
      it.innerHTML = '<div class="t1">' + (p.groupCount === 1 ? 'Одна группа, все со всеми' : p.groupCount + ' группы')
        + ' <span class="pill grey">' + p.sizes.join(', ') + '</span></div>'
        + '<div class="t2">' + plural(p.variants.length ? p.variants[0].matches.groups : p.sizes[0] * (p.sizes[0] - 1) / 2, 'матч', 'матча', 'матчей')
        + ' в группах · каждый сыграет ' + (small - 1) + (big !== small ? '–' + (big - 1) : '') + ' в группе'
        + (totals.length ? ' · всего с плей-офф ' + Math.min.apply(null, totals)
          + (Math.max.apply(null, totals) !== Math.min.apply(null, totals) ? '–' + Math.max.apply(null, totals) : '')
          : '') + '</div>';
      it.addEventListener('click', () => { groupCount = p.groupCount; refresh(); });
      picks.appendChild(it);
    });

    const plan = plans.find(p => p.groupCount === groupCount);
    const variants = plan ? plan.variants : [];
    if (plan && groupCount === 1 && !variants.length) choice = { roundRobinOnly: true, scheme: 'fill' };
    if (!(groupCount === 1 && choice.roundRobinOnly)
      && !variants.some(v => v.scheme === choice.scheme && v.advance === choice.advance)) {
      const keep = variants.find(v => v.scheme === 'fill' && v.advance === Math.min(t.format.advance, (variants[variants.length - 1] || {}).advance || 1))
        || variants.find(v => v.scheme === 'fill') || variants[0];
      choice = keep ? { scheme: keep.scheme, advance: keep.advance } : choice;
    }
    ways.innerHTML = '';
    if (groupCount === 1) {
      const item = el('div', 'item pick' + (choice.roundRobinOnly ? ' on' : ''));
      item.appendChild(txt('div', 't1', 'Без плей-офф'));
      item.appendChild(txt('div', 't2', 'Места по таблице группы. Через сутки после последней игры турнир завершится сам.'));
      item.addEventListener('click', () => { choice = { roundRobinOnly: true, scheme: 'fill' }; refresh(); });
      ways.appendChild(item);
    }
    variants.forEach(v => {
      const it = el('div', 'item pick' + (v.scheme === choice.scheme && v.advance === choice.advance ? ' on' : ''));
      it.innerHTML = playoffPlanHtml(v, groupCount);
      it.addEventListener('click', () => { choice = { scheme: v.scheme, advance: v.advance }; refresh(); });
      ways.appendChild(it);
    });
  }

  if (withGroups) {
    const f = el('div', 'field');
    f.innerHTML = '<span>Сколько групп — выберите раскладку</span>';
    f.appendChild(picks);
    body.appendChild(f);
    const w = el('div', 'field');
    w.innerHTML = '<span>Как выходят из групп</span>';
    w.appendChild(ways);
    body.appendChild(w);
    body.appendChild(txt('div', 'empty', 'Время — примерно, по 40 минут на матч. Выход можно поменять и '
      + 'перед плей-офф, кнопкой «Запустить плей-офф», — если за день кто-то снимется.'));
    refresh();
  }

  body.appendChild(txt('div', 'empty',
    'Жеребьёвка проводится один раз. Пересдать её можно только сбросом, и только пока '
    + 'не сыгран ни один матч. Сама раскладка появится на странице сетки — там её показывают людям.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Разыграть', 'btn', () => {
    closeModal();
    act(() => api('adminTournamentDraw', Object.assign({ id: t.id },
      withGroups ? { groupCount, advance: choice.advance, scheme: choice.scheme, roundRobinOnly: !!choice.roundRobinOnly } : {})))
      .then(res => { if (res) toast('Жеребьёвка проведена. Проставьте время первых матчей и нажмите «Разослать».', 6000); });
  }));
  body.appendChild(acts);
  showModal(body);
}

// Перед плей-офф выход ещё можно поменять: варианты посчитаны по тем
// группам, что доиграны, без снявшихся. Выбранный на жеребьёвке отмечен.
function confirmPlayoff(t) {
  // При досрочных матчах схема уже выбрана — под неё они и считались.
  // Обычно сетка собирается сама с последним матчем групп; кнопка здесь,
  // только если сама она не собралась.
  if ((t.early || []).length) {
    const body = el('div');
    body.innerHTML = '<h3>Запустить плей-офф?</h3><div class="m-sub">' + escapeHtml(t.title) + '</div>';
    body.appendChild(txt('div', 'empty', 'Сетки соберутся по таблицам групп, досрочные матчи встанут на свои места.'));
    const acts = el('div', 'm-acts');
    acts.appendChild(btn('Отмена', 'btn sec', closeModal));
    acts.appendChild(btn('Собрать сетки', 'btn', () => {
      closeModal();
      act(() => api('adminStartPlayoff', { id: t.id }), 'Плей-офф собран');
    }));
    body.appendChild(acts);
    showModal(body);
    return;
  }
  const variants = t.playoffPlans || [];
  let choice = variants.find(v => v.scheme === (t.format.scheme || 'fill') && v.advance === t.format.advance)
    || variants[0] || null;
  const body = el('div');
  body.innerHTML = '<h3>Запустить плей-офф?</h3><div class="m-sub">' + escapeHtml(t.title) + '</div>';
  const ways = el('div');
  const draw = () => {
    ways.innerHTML = '';
    variants.forEach(v => {
      const it = el('div', 'item pick' + (v === choice ? ' on' : ''));
      // Групповые уже сыграны — в этой строке они только для итога.
      it.innerHTML = playoffPlanHtml(v, (t.groups || []).length);
      it.addEventListener('click', () => { choice = v; draw(); });
      ways.appendChild(it);
    });
  };
  const f = el('div', 'field');
  f.innerHTML = '<span>Как выходят из групп</span>';
  f.appendChild(ways);
  body.appendChild(f);
  draw();
  body.appendChild(txt('div', 'empty', 'Сетки соберутся по таблицам групп, и после этого выход уже не поменять.'));
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Собрать сетки', 'btn', () => {
    closeModal();
    act(() => api('adminStartPlayoff', Object.assign({ id: t.id },
      choice ? { scheme: choice.scheme, advance: choice.advance } : {})), 'Плей-офф собран');
  }));
  body.appendChild(acts);
  showModal(body);
}

// Один вариант выхода из групп — две строки: кто куда идёт и сколько это
// стоит по времени. Числа приходят с сервера (schemePlans).
function playoffSchemeTitle(v, groupCount) {
  const per = v.advance === 1 ? 'По одному из группы' : 'По ' + v.advance + ' из группы';
  return v.scheme === 'playin'
    ? 'Первые — в АЛЬФА, вторые и третьи играют стыки'
    : v.scheme === 'byes'
      ? per + ', лучшим — свободный проход'
      : per + (v.alpha > groupCount * v.advance ? ', сетку добираем лучшими из невышедших' : '');
}

function playoffPlanHtml(v, groupCount) {
  const head = playoffSchemeTitle(v, groupCount);
  const who = 'АЛЬФА ' + v.alpha + (v.byes ? ' (сетка на ' + v.alphaSize + ', ' + v.byes + ' проходят круг без игры)' : '')
    + ' · БЕТА ' + (v.beta ? v.beta : 'нет')
    + (v.playin ? ' · стыков ' + v.playin : '');
  const parts = [v.matches.groups + ' в группах'];
  if (v.matches.playin) parts.push(v.matches.playin + ' стыков');
  if (v.matches.alpha) parts.push(v.matches.alpha + ' в АЛЬФА');
  if (v.matches.beta) parts.push(v.matches.beta + ' в БЕТА');
  return '<div class="t1">' + escapeHtml(head) + '</div>'
    + '<div class="t2">' + escapeHtml(who) + '</div>'
    + '<div class="t2">Матчей: ' + parts.join(' + ') + ' = <b>' + v.total + '</b>'
    + ' · ≈ ' + String(v.hours).replace('.', ',') + ' ч на ' + (v.courts === 1 ? 'одном корте' : 'двух кортах')
    + ' · до ' + v.gamesMax + ' игр у одного</div>';
}

// Ручная раскладка: жеребьёвку провели в клубе бочонками, системе нужно
// записать её итог. Человека кладут в группу нажатием — и порядок нажатий
// становится порядком жеребьёвки. Он не для красоты: им решается
// круговая ничья троих в самом конце тай-брейка, так что заносить надо в
// том порядке, в каком тянули.
//
// Размеры групп не выравниваем: если вытянули 5-3, это решение клуба.
// Кнопка сохранения ждёт только одного — чтобы всё сходилось.
function openManualDraw(t) {
  const people = (t.participants || []).filter(p => p.status !== 'withdrawn');
  const count = people.length;
  const body = el('div');
  body.innerHTML = '<h3>Разложить вручную</h3>'
    + '<div class="m-sub">' + escapeHtml(t.title) + ' · участников ' + count + '</div>'
    + '<div class="empty">Нажимайте группу у каждого в том порядке, в каком тянули бочонки: '
    + 'этот порядок запишется как порядок жеребьёвки. Ошиблись — «убрать» и заново.</div>';

  // Сколько групп предложить сразу — так же, как в автоматической.
  const target = Math.max(2, Math.ceil(t.maxParticipants / (t.format.groupCount || 1)));
  let groupCount = Math.max(1, Math.min(6, t.format.groupCount, Math.ceil(count / target)));
  let seats = [];

  const countSel = document.createElement('select');
  for (let g = 1; g <= Math.min(6, Math.floor(count / 2)); g++) {
    countSel.appendChild(opt(String(g), g === 1 ? 'одна, все со всеми' : g + ' группы'));
  }
  countSel.value = String(groupCount);
  wrapField(body, 'Сколько групп', countSel);

  const board = el('div');
  body.appendChild(board);
  const pool = el('div');
  body.appendChild(pool);

  const advance = document.createElement('select');
  wrapField(body, 'Выходит из группы', advance);
  const note = el('div', 'empty');
  body.appendChild(note);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  const save = btn('Записать группы', 'btn', () => {
    closeModal();
    act(() => api('adminTournamentDraw', {
      id: t.id, manual: true, seats, advance: Number(advance.value),
      roundRobinOnly: advance.value === 'none',
    })).then(res => { if (res) toast('Группы записаны. Проставьте время первых матчей и нажмите «Разослать».', 6000); });
  });
  acts.appendChild(save);
  body.appendChild(acts);

  const keys = () => Array.from({ length: groupCount }, (_, i) => String.fromCharCode(65 + i));
  const nameOf = id => (people.find(p => p.id === id) || {}).name || '—';
  const numOf = id => (people.find(p => p.id === id) || {}).number || '';

  function place(id, key) {
    // Переложили в другую группу — встаёт в конец порядка: так и тянули
    // бы заново, а подменять его место в очереди значило бы переписать
    // уже записанный порядок.
    seats = seats.filter(s => s.participantId !== id).concat([{ participantId: id, group: key }]);
    refresh();
  }

  function refresh() {
    const ks = keys();
    const sizes = ks.map(k => seats.filter(s => s.group === k).length);

    board.innerHTML = '';
    ks.forEach((k, i) => {
      const box = el('div', 'item');
      box.innerHTML = '<div class="t1">Группа ' + k + ' <span class="pill grey">' + sizes[i] + '</span></div>';
      seats.filter(s => s.group === k).forEach((s, n) => {
        const line = el('div', 'acts');
        line.appendChild(txt('div', 't2', (n + 1) + '. №' + numOf(s.participantId) + ' ' + nameOf(s.participantId)));
        line.appendChild(btn('убрать', 'btn sm sec', () => {
          seats = seats.filter(x => x.participantId !== s.participantId);
          refresh();
        }));
        box.appendChild(line);
      });
      board.appendChild(box);
    });

    pool.innerHTML = '';
    const left = people.filter(p => !seats.some(s => s.participantId === p.id));
    if (left.length) {
      pool.appendChild(txt('div', 't2', 'Ещё не разложены — ' + left.length + ':'));
      left.forEach(p => {
        const row = el('div', 'item');
        row.appendChild(txt('div', 't1', '№' + p.number + ' ' + p.name));
        const pick = el('div', 'acts');
        ks.forEach(k => pick.appendChild(btn(k, 'btn sm', () => place(p.id, k))));
        row.appendChild(pick);
        pool.appendChild(row);
      });
    }

    // Выходит меньше, чем играет в самой маленькой группе.
    const smallest = left.length ? Math.min.apply(null, groupSizes(count, groupCount)) : Math.min.apply(null, sizes);
    const noPlayoff = groupCount === 1 && advance.value === 'none';
    const keep = Number(advance.value) || t.format.advance;
    advance.innerHTML = '';
    for (let n = groupCount === 1 ? 2 : 1; n < Math.max(2, smallest); n++) {
      advance.appendChild(opt(String(n), n === 1 ? 'по одному' : 'по ' + n));
    }
    if (groupCount === 1) advance.appendChild(opt('none', 'Без плей-офф'));
    advance.value = noPlayoff || (groupCount === 1 && smallest <= 2) ? 'none'
      : String(Math.max(groupCount === 1 ? 2 : 1, Math.min(keep, smallest - 1)));

    let text = '';
    let ready = false;
    if (left.length) text = 'Осталось разложить: ' + left.length + '.';
    else if (sizes.some(n => n === 0)) text = 'Группа ' + ks[sizes.indexOf(0)] + ' пустая — уберите лишнюю группу или переложите в неё людей.';
    else if (sizes.some(n => n < 2)) text = 'В группе ' + ks[sizes.findIndex(n => n < 2)] + ' один человек — нужно хотя бы двое.';
    else {
      ready = true;
      text = 'Всё разложено: ' + sizes.join(', ') + '.';
      if (Math.max.apply(null, sizes) !== Math.min.apply(null, sizes)) {
        text += ' Группы разного размера — так можно, но в меньшей сыграют меньше матчей.';
      }
      if (smallest <= Number(advance.value)) text += ' ⚠ Из самой маленькой группы выходят все.';
    }
    note.textContent = text;
    save.disabled = !ready;
  }

  countSel.addEventListener('change', () => {
    groupCount = Number(countSel.value);
    // Групп стало меньше — людей из исчезнувших возвращаем в общий список.
    seats = seats.filter(s => keys().indexOf(s.group) >= 0);
    refresh();
  });
  advance.addEventListener('change', refresh);
  refresh();
  showModal(body);
}

async function confirmFinish(t) {
  const warning = t.autoFinishAt ? '' : t.canStartPlayoff
    ? 'Плей-офф не запущен. Итоги будут по таблице группы. '
    : 'В сетке остались матчи без результата. Они не повлияют на итог. ';
  const note = warning + (t.category && t.gender
    ? 'Запишем результаты в профили и начислим турнирные очки.'
    : 'Запишем результаты в профили. Чтобы начислить очки, сначала укажите разряд и категорию турнира.');
  const finish = async overrides => {
    const res = await api('adminFinishTournament', { id: t.id, confirmLevels: true, overrides });
    const body = el('div');
    body.appendChild(txt('h3', '', 'Турнир завершён'));
    const points = pointsNote(res.points);
    if (points) body.appendChild(points);
    if (t.kind !== 'doubles') body.appendChild(txt('div', 'empty', res.tournament.levelAppliedAt
      ? 'Игровые уровни пересчитаны.' : LEVEL_ERRORS[res.tournament.levelError] || 'Уровни не изменились.'));
    body.appendChild(btn('Закрыть', 'btn', closeModal));
    showModal(body);
    return res;
  };
  if (t.kind !== 'doubles') {
    const res = await act(() => api('adminLevelPreview', { id: t.id }));
    if (res) openLevels(t, res.levels, { finish: note, apply: finish });
    return;
  }
  const body = el('div');
  body.appendChild(txt('h3', '', 'Завершить турнир?'));
  body.appendChild(txt('div', 'm-sub', t.title));
  body.appendChild(txt('div', 'empty', note + ' Игровые уровни не изменятся.'));
  const debt = feeDebtNote(t);
  if (debt) body.appendChild(debt);
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Завершить', 'btn', () => { closeModal(); act(() => finish([])); }));
  body.appendChild(acts);
  showModal(body);
}

// ---------- Пересчёт игровых уровней ----------
//
// Считает сервер, здесь только показ и правка рукой. Числа из этого
// окна назад не уходят: при «согласен» сервер пересчитывает всё заново,
// а из формы принимает единственное — выбранное владельцем деление.

const LEVEL_ERRORS = {
  'doubles-paused': 'Парные турниры пока не влияют на игровой уровень.',
  'no-anchor': 'Не от чего считать: уровень не известен ни у кого из участников, '
    + 'и у турнира не задан диапазон.',
  'no-matches': 'В турнире нет сыгранных матчей.',
  disabled: 'Пересчёт уровней выключен в настройках.',
};

// У тренировки свои слова: «турнир» в отказе читался бы как ошибка.
const OPENPLAY_LEVEL_ERRORS = Object.assign({}, LEVEL_ERRORS, {
  'not-singles': 'Пары и микст на игровой уровень не влияют — только одиночная игра.',
  'no-anchor': 'Не от чего считать: уровень не известен ни у кого из участников, '
    + 'и у тренировки не задан диапазон.',
  'no-matches': 'Нет сыгранных матчей. Ничью в геймах уровень не учитывает.',
});

function levelNum(v) {
  return v == null ? '—' : String(v).replace('.', ',');
}

function levelDelta(v) {
  const s = (v > 0 ? '+' : (v < 0 ? '−' : '')) + String(Math.abs(v).toFixed(2)).replace('.', ',');
  return v === 0 ? '0' : s;
}

// Очки, в отличие от уровня, подтверждать нечего: это строка из
// таблицы по занятому месту. Поэтому они уже начислены, и в сводке
// показываются справкой — чтобы владелец видел, что зачёт пополнился.
const POINTS_ERRORS = {
  'no-category': 'Очки не начислены: у турнира не выбрана категория.',
  'no-gender': 'Очки не начислены: у турнира не указано, кто играет.',
  'unknown-category': 'Очки не начислены: для этой категории в настройках нет множителя.',
  disabled: 'Начисление очков выключено в настройках.',
  'not-counted': 'Очки будут начислены после завершения турнира.',
};

function pointsNote(data) {
  if (!data) return null;
  if (data.error) return txt('div', 'empty', POINTS_ERRORS[data.error] || 'Очки не начислены.');
  const total = (data.rows || []).reduce((a, r) => a + r.points, 0);
  return txt('div', 'empty', 'Очки начислены в зачёт «' + data.label + '»: '
    + plural(data.rows.length, 'участник', 'участника', 'участников') + ', '
    + total + ' очков всего.');
}

// Долги по взносам в сводке. Турнир доигран, люди ещё не разошлись —
// это последний момент, когда спросить проще, чем потом звонить.
function feeDebtNote(t) {
  const debt = feeDebtors(t);
  if (!debt.length) return null;
  const box = el('div', 'card');
  box.style.padding = '8px 10px';
  box.style.marginTop = '6px';
  // Взнос с человека: у пары должником бывает один из двоих.
  const people = [];
  debt.forEach(p => (p.players || []).forEach((id, i) => {
    if ((p.paidEach || [])[i] && (p.paidEach || []).length === p.players.length) return;
    people.push({ name: (p.names || [])[i] || p.name, phone: (p.phones || [])[i] || (i ? '' : p.phone), p });
  }));
  box.innerHTML = '<div class="t1"><span class="pill bad">взнос не сдан</span> '
    + plural(people.length, 'участник', 'участника', 'участников')
    + ', ' + (people.length * t.fee) + ' ₽</div>';
  people.forEach(({ name, phone, p }) => {
    box.appendChild(txt('div', 't2', name
      + (phone ? ' · ' + phone : '')
      + (p.status === 'withdrawn' ? ' · снялся, но сыграл' : '')));
  });
  box.appendChild(txt('div', 't2', 'Отметить можно в составе — кнопкой «Взнос внесён».'));
  return box;
}

// Окно одно на турнир и тренировку: у тренировки `opts` несёт свои
// тексты отказов и своё применение, `t` — только подпись.
function openLevels(t, data, opts) {
  const o = opts || {};
  const errors = o.errors || LEVEL_ERRORS;
  const body = el('div');
  body.innerHTML = '<h3>Пересчёт игровых уровней</h3>'
    + '<div class="m-sub">' + escapeHtml(t.title) + '</div>';

  if (o.finish) body.appendChild(txt('div', 'empty', o.finish));
  const debt = feeDebtNote(t);
  if (debt) body.appendChild(debt);

  if (data.error || !data.rows || !data.rows.length) {
    body.innerHTML += '<div class="empty">'
      + escapeHtml(errors[data.error] || 'Двигать некого: никто не сыграл ни одного матча.')
      + '</div>';
    const only = el('div', 'm-acts');
    only.appendChild(btn(o.finish ? 'Отмена' : 'Закрыть', 'btn sec', closeModal));
    if (o.finish) only.appendChild(btn('Завершить без изменения уровней', 'btn', () => {
      closeModal();
      act(() => o.apply([]));
    }));
    body.appendChild(only);
    showModal(body);
    return;
  }

  body.appendChild(txt('div', 'empty',
    'Уровень копится непрерывно, а деление шкалы меняется, только когда копилка '
    + 'перевалит за середину. Строку можно поправить рукой — тогда выбранное деление '
    + 'станет новой точкой отсчёта.'));

  // Правки владельца: id клиента → выбранное деление. Пусто значит
  // «строку не трогали», это не то же самое, что «снять уровень».
  const overrides = new Map();

  const list = el('div');
  list.style.maxHeight = '52vh';
  list.style.overflowY = 'auto';

  // Первые восемь развёрнуты, остальные под кнопкой: прятать их совсем
  // нельзя — сдвиг записывается и им тоже.
  const HEAD = 8;
  const draw = (limit) => {
    list.innerHTML = '';
    data.rows.slice(0, limit).forEach(row => list.appendChild(levelRow(row, overrides)));
    if (limit < data.rows.length) {
      const more = btn('Показать остальных (' + (data.rows.length - limit) + ')', 'btn sm sec',
        () => draw(data.rows.length));
      more.style.marginTop = '8px';
      list.appendChild(more);
    }
  };
  draw(Math.min(HEAD, data.rows.length));
  body.appendChild(list);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn(o.finish ? 'Отмена' : 'Позже', 'btn sec', closeModal));
  acts.appendChild(btn(o.finish ? 'Подтвердить уровни и завершить турнир' : 'Согласен, внести поправки', 'btn', () => {
    const payload = [];
    overrides.forEach((v, clientId) => payload.push({ clientId, ntrp: v }));
    closeModal();
    act(() => (o.apply ? o.apply(payload) : api('adminApplyLevels', { id: t.id, overrides: payload })),
      o.finish ? null : 'Уровни обновлены');
  }));
  body.appendChild(acts);
  showModal(body);
}

function levelRow(row, overrides) {
  const wrap = el('div', 'card');
  wrap.style.padding = '8px 10px';
  wrap.style.marginTop = '6px';

  const head = el('div', 'row');
  head.appendChild(txt('strong', '', row.name || 'Без имени'));

  const move = levelNum(row.ntrp) + ' → ' + levelNum(row.ntrpAfter)
    + '  ' + levelDelta(row.delta)
    + '  (' + levelNum(row.level) + ' → ' + levelNum(row.levelAfter) + ')';
  head.appendChild(txt('span', row.divisionChanged ? 'pill ok' : 't2', move));
  wrap.appendChild(head);

  const CAPPED = {
    tournament: ' · упёрлись в предел за турнир',
    training: ' · упёрлись в предел за тренировку',
    year: ' · упёрлись в предел за год',
  };
  const why = row.reason + (CAPPED[row.capped] || '');
  wrap.appendChild(txt('div', 't2', why));

  const fix = el('div', 'row');
  fix.style.marginTop = '4px';
  fix.appendChild(txt('span', 't2', 'Поставить руками:'));
  const sel = ntrpSelect(row.ntrpAfter, '— не трогать —');
  sel.addEventListener('change', () => {
    if (sel.value === '' || Number(sel.value) === row.ntrpAfter) overrides.delete(row.clientId);
    else overrides.set(row.clientId, Number(sel.value));
  });
  fix.appendChild(sel);
  wrap.appendChild(fix);
  return wrap;
}

// Одна форма и на создание, и на правку — как у афиши.
// Кто мешает турниру занять корты — словами. Сервер называет мешающего
// полем `who`; раньше здесь читалось несуществующее `clientName`, и
// владелец видел одно безличное «бронь» — ищи сам, чья.
function clashNames(list) {
  return list.map(b => (b.series ? 'постоянная «' + (b.who || 'бронь') + '»' : (b.who || 'бронь'))
    + ' ' + fmtTime(b.start) + '–' + fmtTime(b.end)).join(', ');
}

function openTournamentForm(existing) {
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка турнира' : 'Новый турнир') + '</h3>'
    + '<div class="m-sub">Состав, жеребьёвка и результаты правкой карточки не меняются.</div>';

  const title = document.createElement('input');
  title.value = existing ? existing.title : '';
  title.placeholder = 'Например: Турнир выходного дня';
  wrapField(body, 'Название', title);

  // Разряд — сразу после названия: от него зависят размер состава
  // (человек или пар), уровень (свой, сумма пары, в миксте ещё и у
  // каждого пола) и зачёт, куда лягут очки. Внутри это прежние два поля,
  // разряд и пол, — старые турниры читаются как есть.
  const division = document.createElement('select');
  division.appendChild(opt('', '— не выбран, очки не начисляются —'));
  Object.keys(T_DIVISIONS).forEach(k => division.appendChild(opt(k, T_DIVISIONS[k])));
  division.value = existing ? divisionOf(existing) : '';
  // Пары и одиночки при записавшихся не меняются местами — сервер это
  // не пропустит, и выбор не обещает того, чего не будет.
  const locked = !!existing && ((existing.participants || []).length + (existing.waitlist || []).length) > 0;
  if (locked) {
    const pairsNow = existing.kind === 'doubles';
    Array.from(division.options).forEach(o => { o.disabled = !!T_DIVISIONS_PAIRS[o.value] !== pairsNow; });
  }
  wrapField(body, 'Разряд', division);
  const isPairs = () => !!T_DIVISIONS_PAIRS[division.value];
  const genderOf = () => (division.value ? division.value.replace(/^d-/, '') : '');

  const from = document.createElement('input');
  from.type = 'date';
  from.value = existing ? existing.dateFrom : todayIso();
  wrapField(body, 'Начало', from);

  const to = document.createElement('input');
  to.type = 'date';
  to.value = existing ? existing.dateTo : todayIso();
  wrapField(body, 'Окончание', to);

  const timeFrom = document.createElement('input');
  timeFrom.type = 'time';
  timeFrom.value = existing && existing.timeFrom ? existing.timeFrom : '10:00';
  wrapField(body, 'Начало игр', timeFrom);

  const timeTo = document.createElement('input');
  timeTo.type = 'time';
  timeTo.value = existing && existing.timeTo ? existing.timeTo : '22:00';
  wrapField(body, 'Окончание игр — до этого времени заняты корты', timeTo);

  // Корты закрываются только у однодневного турнира. Многодневный
  // круговой играют когда договорятся и бронируют сами — держать оба
  // корта закрытыми месяц нельзя.
  const block = document.createElement('select');
  block.appendChild(opt('none', 'Не занимать корты'));
  block.appendChild(opt('all', 'Занять оба корта'));
  (db.courts || []).forEach(c => block.appendChild(opt(String(c.id), 'Занять только ' + c.name)));
  block.value = existing && existing.blockCourts
    ? (existing.blockCourtId == null ? 'all' : String(existing.blockCourtId))
    : 'none';
  const blockField = wrapFieldNode(body, 'Корты на время турнира', block);

  // Время из резерва — одним выбором. Субботы держатся постоянной бронью
  // «под турниры», и турнир заводят ровно на её время: подставляем дату,
  // часы и корты, а сузить время можно потом, когда станет ясно, сколько
  // набралось людей. Резерв при этом снимать не нужно — он уступит сам.
  // Только у нового турнира: у заведённого время уже выбрано.
  const reserves = (db.tournamentReserves && db.tournamentReserves.reserves) || [];
  if (!existing && reserves.length) {
    const pick = document.createElement('select');
    pick.appendChild(opt('', '— своё время —'));
    reserves.forEach((r, i) => {
      const courts = r.courts.length >= (db.courts || []).length
        ? 'оба корта' : r.courts.map(courtName).join(' и ');
      pick.appendChild(opt(String(i), longDate(r.date) + ' · ' + fmtRange(r.start, r.end) + ' · ' + courts));
    });
    pick.addEventListener('change', () => {
      const r = reserves[Number(pick.value)];
      if (!r) return;
      from.value = r.date;
      to.value = r.date;
      timeFrom.value = r.start;
      timeTo.value = r.end;
      block.value = r.courts.length >= (db.courts || []).length ? 'all' : String(r.courts[0]);
      // Поля ниже прячутся и показываются от дат — пусть узнают о смене.
      [from, to, timeFrom, timeTo, block].forEach(x => x.dispatchEvent(new Event('change')));
    });
    // Ставим выбор первым полем после названия: с него и начинают.
    body.insertBefore(wrapFieldNode(el('div'), 'Взять время из резерва под турниры', pick),
      from.closest('.field'));
  }

  const fee = document.createElement('input');
  fee.type = 'number'; fee.min = '0'; fee.step = '100';
  fee.value = existing ? String(existing.fee) : '0';
  wrapField(body, 'Взнос, ₽ — 0, если без взноса', fee);

  // Место в составе — после оплаты: так клуб объявляет турниры. Запись с
  // сайта становится заявкой, в состав её переводит «Взнос получен».
  const payFirstSel = document.createElement('select');
  payFirstSel.appendChild(opt('yes', 'Только после оплаты взноса — запись с сайта ждёт оплаты'));
  payFirstSel.appendChild(opt('no', 'Сразу при записи — взнос на месте'));
  payFirstSel.value = existing && existing.payFirst === false ? 'no' : 'yes';
  const payFirstField = wrapFieldNode(body, 'Место в составе', payFirstSel);
  const syncFee = () => { payFirstField.style.display = Number(fee.value) > 0 ? '' : 'none'; };
  fee.addEventListener('input', syncFee);
  syncFee();

  // У пар размер — в людях: так его называют в клубе («до 32 человек,
  // 16 пар»). Внутри хранится число пар, вдвое меньше. Потолок пар тот
  // же, что у одиночек (24), — это 48 человек, с запасом на третий корт.
  const size = document.createElement('input');
  size.type = 'number'; size.min = '4';
  const sizeField = wrapFieldNode(body, 'Сколько участников', size);
  let sizePairs = existing ? existing.kind === 'doubles' : false;
  size.value = existing ? String(existing.maxParticipants * (sizePairs ? 2 : 1)) : '16';
  function syncSize() {
    const pairs = isPairs();
    // Переключили разряд — число в поле пересчитывается, а не читается
    // заново в других единицах.
    if (pairs !== sizePairs) {
      const n = Number(size.value) || 0;
      size.value = String(pairs ? n * 2 : Math.max(4, Math.round(n / 2)));
      sizePairs = pairs;
    }
    size.max = pairs ? '48' : '24';
    size.step = pairs ? '2' : '1';
    sizeField.firstChild.textContent = pairs
      ? 'Сколько человек — чётное, до 48 (пар вдвое меньше)' : 'Сколько участников';
  }

  // Категория и тип турнира — одно и то же: первая это мастерс, вторая
  // тур, третья челленджер. Поэтому список один, и подписи к нему
  // приходят с сервера, а не живут копией в панели.
  const category = document.createElement('select');
  category.appendChild(opt('', '— не выбрана, очки не начисляются —'));
  ((db.tournaments && db.tournaments.categories) || []).forEach(c =>
    category.appendChild(opt(String(c.id), c.label)));
  category.value = existing && existing.category != null ? String(existing.category) : '';
  wrapField(body, 'Категория турнира — от неё зависит начисление очков', category);

  const levelInput = (value) => {
    const inp = document.createElement('input');
    inp.type = 'number'; inp.min = '1'; inp.max = '7'; inp.step = '0.5';
    inp.value = value != null ? String(value) : '';
    return inp;
  };
  // Уровень: у одиночек — свой, у пар — сумма двоих, а в миксте ещё и
  // у каждого пола свой диапазон («мужчины до 4,0, женщины до 5,0, сумма
  // не больше 9,0»).
  const ntrpMin = levelInput(existing ? existing.ntrpMin : null);
  const ntrpMinField = wrapFieldNode(body, '', ntrpMin);
  const ntrpMax = levelInput(existing ? existing.ntrpMax : null);
  const ntrpMaxField = wrapFieldNode(body, '', ntrpMax);

  const ml = (existing && existing.mixedLevels) || { m: {}, w: {} };
  const mMin = levelInput(ml.m && ml.m.min);
  const mMax = levelInput(ml.m && ml.m.max);
  const wMin = levelInput(ml.w && ml.w.min);
  const wMax = levelInput(ml.w && ml.w.max);
  const mixedFields = [
    wrapFieldNode(body, 'Мужчина: уровень от — пусто, если без ограничения', mMin),
    wrapFieldNode(body, 'Мужчина: уровень до', mMax),
    wrapFieldNode(body, 'Женщина: уровень от', wMin),
    wrapFieldNode(body, 'Женщина: уровень до', wMax),
  ];

  function syncLevels() {
    const pairs = isPairs();
    [ntrpMin, ntrpMax].forEach(inp => { inp.max = pairs ? '14' : '7'; });
    ntrpMinField.firstChild.textContent = pairs
      ? 'Сумма уровней пары от — пусто, если без ограничения'
      : 'Игровой уровень от — пусто, если без ограничения';
    ntrpMaxField.firstChild.textContent = pairs ? 'Сумма уровней пары до' : 'Игровой уровень до';
    mixedFields.forEach(f => { f.style.display = genderOf() === 'mixed' ? '' : 'none'; });
  }
  division.addEventListener('change', () => { syncSize(); syncLevels(); });
  syncSize();
  syncLevels();

  // Три пресета вместо голого числа групп: «одна группа» и «групп нет»
  // читаются людьми как разные турниры, хотя движок у них один.
  const shape = document.createElement('select');
  shape.appendChild(opt('groups', 'Группы, потом плей-офф'));
  shape.appendChild(opt('rr', 'Круговой: все со всеми, потом плей-офф'));
  shape.appendChild(opt('ko', 'Сразу навылет, без групп'));
  const prevCount = existing ? existing.format.groupCount : 4;
  shape.value = prevCount === 0 ? 'ko' : (prevCount === 1 ? 'rr' : 'groups');
  wrapField(body, 'Формат', shape);

  const groups = document.createElement('input');
  groups.type = 'number'; groups.min = '2'; groups.max = '6';
  groups.value = String(prevCount > 1 ? prevCount : 4);
  const groupsField = wrapFieldNode(body, 'Сколько групп', groups);

  const advance = document.createElement('input');
  advance.type = 'number'; advance.min = '1'; advance.max = '8';
  advance.value = existing ? String(existing.format.advance) : '2';
  const advanceField = wrapFieldNode(body, 'Сколько выходит из группы', advance);

  // Состав БЕТА. У турниров, созданных до этого выбора, поля в данных
  // нет — им подставляем «все невышедшие», как они и играли, а новым
  // предлагаем клубный порядок: одни третьи места.
  const consolation = document.createElement('select');
  consolation.appendChild(opt('no', 'Нет'));
  consolation.appendChild(opt('next', 'Только третьи места'));
  consolation.appendChild(opt('all', 'Все, кто не вышел из группы'));
  consolation.value = existing
    ? (existing.format.consolation ? (existing.format.consolationPlaces === 1 ? 'next' : 'all') : 'no')
    : 'next';
  const consolationField = wrapFieldNode(body, 'Сетка БЕТА', consolation);

  const third = document.createElement('select');
  third.appendChild(opt('yes', 'Играется'));
  third.appendChild(opt('no', 'Не играется'));
  third.value = existing && existing.format.thirdPlace === false ? 'no' : 'yes';
  const thirdField = wrapFieldNode(body, 'Матч за третье место', third);

  const mode = document.createElement('select');
  Object.keys(T_SCORING).forEach(k => mode.appendChild(opt(k, T_SCORING[k])));
  mode.value = existing ? existing.scoring.mode : 'set1';
  wrapField(body, 'Матч играется до', mode);

  const decider = document.createElement('select');
  decider.appendChild(opt('tb10', 'Тай-брейк до 10'));
  decider.appendChild(opt('set', 'Полный третий сет'));
  decider.value = existing ? existing.scoring.decider : 'tb10';
  const deciderField = wrapFieldNode(body, 'При 1:1 по сетам играется', decider);

  // Подробности — это объявление целиком: его люди читают на сайте в
  // «Подробнее» и его же бот выкладывает в группу. Абзацы сохраняются.
  const note = document.createElement('textarea');
  note.rows = 8;
  note.maxLength = 3000;
  note.value = existing ? existing.note : '';
  note.placeholder = 'Объявление целиком: формат, кто допускается, питание, как платить взнос, '
    + 'что взять с собой. Абзацы сохранятся — и на сайте, и в посте в группе.';
  wrapField(body, 'Подробности — объявление для сайта и группы', note);

  // Тема в группе запоминается по полу турнира — как и раньше.
  const tgPick = tournamentTelegramFields(body, existing, {
    get value() { return genderOf(); },
    addEventListener: (type, fn) => division.addEventListener(type, fn),
  });

  const closed = document.createElement('select');
  closed.appendChild(opt('open', 'Открыта'));
  closed.appendChild(opt('closed', 'Закрыта'));
  closed.value = existing && existing.signupsClosed ? 'closed' : 'open';
  wrapField(body, 'Запись', closed);

  function syncShape() {
    const withGroups = shape.value !== 'ko';
    // Многодневный турнир корты не занимает — прячем выбор совсем,
    // чтобы не обещать того, чего система не сделает.
    const oneDay = !to.value || to.value === from.value;
    blockField.style.display = oneDay ? '' : 'none';
    groupsField.style.display = shape.value === 'groups' ? '' : 'none';
    advanceField.style.display = withGroups ? '' : 'none';
    consolationField.style.display = withGroups ? '' : 'none';
    // Какие места уедут в БЕТА, зависит от того, сколько выходит из
    // группы: при двоих это третьи, при одном — вторые.
    consolation.options[1].textContent = 'Только '
      + (PLACE_WORDS[Number(advance.value) + 1] || 'следующие') + ' места';
    deciderField.style.display = mode.value === 'set2' ? '' : 'none';
    // Бронзу разыгрывают только там, где есть полуфиналы: у кругового
    // без плей-офф места расставляет таблица.
    thirdField.style.display = shape.value === 'rr' && Number(advance.value) < 4 ? 'none' : '';
  }
  shape.addEventListener('change', syncShape);
  // От числа выходящих зависят и подпись БЕТА, и то, есть ли вообще
  // полуфиналы под матч за третье место.
  advance.addEventListener('input', syncShape);
  mode.addEventListener('change', syncShape);
  from.addEventListener('change', syncShape);
  to.addEventListener('change', syncShape);
  syncShape();

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn(existing ? 'Сохранить' : 'Создать', 'btn', () => {
    if (title.value.trim().length < 2 || !from.value) { toast('Заполните название и дату'); return; }
    const people = Number(size.value);
    if (isPairs() && (people % 2 || people < 8 || people > 48)) {
      toast('У пар число человек — чётное, от 8 до 48'); return;
    }
    const groupCount = shape.value === 'ko' ? 0 : (shape.value === 'rr' ? 1 : Number(groups.value));
    const payload = {
      title: title.value,
      dateFrom: from.value,
      dateTo: to.value || from.value,
      timeFrom: timeFrom.value || null,
      timeTo: timeTo.value || null,
      blockCourts: block.value !== 'none',
      blockCourtId: block.value === 'all' || block.value === 'none' ? null : Number(block.value),
      gender: genderOf() || null,
      kind: isPairs() ? 'doubles' : 'singles',
      mixedLevels: genderOf() === 'mixed' ? {
        m: { min: mMin.value === '' ? null : Number(mMin.value), max: mMax.value === '' ? null : Number(mMax.value) },
        w: { min: wMin.value === '' ? null : Number(wMin.value), max: wMax.value === '' ? null : Number(wMax.value) },
      } : null,
      category: category.value === '' ? null : Number(category.value),
      fee: Number(fee.value) || 0,
      payFirst: payFirstSel.value !== 'no',
      // У пар в поле люди, а хранятся пары.
      maxParticipants: isPairs() ? Math.floor(Number(size.value) / 2) : Number(size.value),
      ntrpMin: ntrpMin.value === '' ? null : Number(ntrpMin.value),
      ntrpMax: ntrpMax.value === '' ? null : Number(ntrpMax.value),
      format: {
        groupCount,
        advance: Number(advance.value),
        consolation: groupCount > 0 && consolation.value !== 'no',
        consolationPlaces: consolation.value === 'next' ? 1 : 0,
        thirdPlace: third.value === 'yes',
      },
      scoring: { mode: mode.value, decider: decider.value },
      note: note.value,
      signupsClosed: closed.value === 'closed',
    };
    // Нет списка чатов (не владелец, бот ещё не видел групп) — поле не
    // шлём вовсе, и сервер оставит публикацию как была.
    if (tgPick) payload.telegram = tgPick.value();
    if (existing) payload.id = existing.id;
    closeModal();
    act(async () => {
      const res = await api('adminSaveTournament', payload);
      // Турнир сохранился, а корты могли не закрыться: в это время уже
      // стоит чья-то бронь. Сносить её молча система не должна, поэтому
      // просто говорим об этом вслед за сообщением об успехе.
      if (res && res.closure && res.closure.error === 'bookings-clash') {
        const who = clashNames(res.closure.bookings || []);
        setTimeout(() => toast('Корты не закрыты — это время занято: ' + who, 6000), 1400);
      }
      // Так же и с постом: карточка сохранена, а Telegram мог отказать —
      // нет прав писать в тему, сеть. Молчать об этом нельзя: владелец
      // будет ждать пост, которого нет.
      const posted = res && res.tournament && res.tournament.telegram;
      if (posted && posted.lastError) {
        setTimeout(() => toast('Пост в Telegram не ушёл: ' + tgErrorText(posted.lastError), 7000), 1400);
      }
      return res;
    }, existing ? 'Турнир изменён' : 'Турнир создан');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => title.focus(), 50);
}

// Куда постить турнир в группе клуба. Выбор — из чатов, где бот состоит и
// что-то видел (как в «Настройках → Чат центра»), и из тем этого чата.
// Список приходит только владельцу; нет его — поля не рисуем, и сервер
// оставит публикацию как была.
//
// Новому турниру предлагаем тему, куда ушёл прошлый турнир того же пола:
// мужские одиночки живут в своей теме, женские — в своей.
function tournamentTelegramFields(body, existing, genderSel) {
  const chats = (db.chats && db.chats.chats) || [];
  if (!db.chats) return null;

  const box = el('div', 'item');
  box.appendChild(txt('div', 't1', 'Публикация в Telegram'));
  body.appendChild(box);

  if (!chats.length) {
    box.appendChild(txt('div', 'empty',
      'Бот пока не видел ни одной группы — публиковать некуда. Добавьте его в группу центра '
      + 'и напишите там что-нибудь: группа появится здесь в течение минуты.'));
    return null;
  }

  const now = existing && existing.telegram;
  const targets = db.chats.tournamentTargets || {};
  const remembered = () => targets[genderSel.value || 'any'] || null;
  const start = now || remembered();
  const draft = {
    announce: now ? now.announce : !!start,
    roster: now ? now.roster : !!start,
  };

  const chatSel = document.createElement('select');
  chatSel.appendChild(opt('', 'Не публиковать'));
  chats.forEach(c => chatSel.appendChild(opt(String(c.id), c.title)));
  chatSel.value = start ? String(start.chatId) : '';
  wrapField(box, 'Группа', chatSel);

  const threadSel = document.createElement('select');
  const fillThreads = (want) => {
    const chat = chats.find(c => String(c.id) === chatSel.value);
    const topics = (chat && chat.topics) || [];
    threadSel.innerHTML = '';
    threadSel.appendChild(opt('', topics.length ? 'Без темы — в общую ленту' : 'Тем в этом чате не видно'));
    topics.forEach(t => threadSel.appendChild(opt(String(t.id), t.title || ('тема №' + t.id))));
    threadSel.value = want || '';
    threadSel.disabled = !topics.length;
  };
  fillThreads(start ? start.threadId : '');
  chatSel.addEventListener('change', () => fillThreads(threadSel.value));
  const threadField = wrapFieldNode(box, 'Тема', threadSel);

  const annBox = check('Объявление', draft.announce, v => { draft.announce = v; },
    'Название и подробности — отдельным сообщением.');
  const rosBox = check('Состав участников', draft.roster, v => { draft.roster = v; },
    'Нумерованный список. Бот правит это же сообщение при каждой записи, а не шлёт новое.');
  box.appendChild(annBox);
  box.appendChild(rosBox);

  const sync = () => {
    const on = !!chatSel.value;
    threadField.style.display = on ? '' : 'none';
    annBox.style.display = on ? '' : 'none';
    rosBox.style.display = on ? '' : 'none';
  };
  // Выбрали группу, а галочек нет ни одной — ставим обе: публикация,
  // которая ничего не публикует, была бы молчаливой ловушкой. Лишнюю
  // снимут руками (у турнира, объявленного вручную, — объявление).
  chatSel.addEventListener('change', () => {
    if (chatSel.value && !draft.announce && !draft.roster) {
      draft.announce = true;
      draft.roster = true;
      annBox.querySelector('input').checked = true;
      rosBox.querySelector('input').checked = true;
    }
    sync();
  });
  sync();

  // Пол сменили в новом турнире, а публикацию руками не трогали — пусть
  // тема подстроится под пол.
  let touched = !!now;
  [chatSel, threadSel].forEach(x => x.addEventListener('change', () => { touched = true; }));
  genderSel.addEventListener('change', () => {
    if (touched) return;
    const r = remembered();
    chatSel.value = r ? String(r.chatId) : '';
    fillThreads(r ? r.threadId : '');
    sync();
  });

  box.appendChild(txt('div', 'empty',
    'Бот правит только свои сообщения: пост, написанный руками, он не подхватит. '
    + 'Имена в составе — полностью, как в карточках клиентов.'));

  return {
    value: () => ({
      chatId: chatSel.value,
      threadId: chatSel.value ? threadSel.value : '',
      announce: !!chatSel.value && draft.announce,
      roster: !!chatSel.value && draft.roster,
    }),
  };
}

// ============================================================
// Вкладка: Статистика
// ============================================================
//
// Считается сервером из файлов дней. Здесь только показ — и одна
// важная оговорка, которая написана прямо на экране: это начисленная
// стоимость броней, а не касса. Наличные и переводы система не видит
// и видеть не может, онлайн-кассы у клуба нет.

const state_stats = { kind: 'weekday' };

function renderStats(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Статистика <span class="sub">итоги месяца</span></h2>';
  view.appendChild(card);

  if (!db.monthly) {
    card.appendChild(txt('div', 'empty', 'Считаем месяц по дням — это дольше остальных экранов…'));
    return;
  }

  const s = db.monthly.stats;

  const head = el('div', 'acts');
  const sel = document.createElement('select');
  db.monthly.months.forEach(m => sel.appendChild(opt(m, monthLabel(m))));
  sel.value = s.month;
  sel.addEventListener('change', () => {
    state.statsMonth = sel.value;
    db.monthly = null;
    render();
    reload().catch(() => toast('Не удалось посчитать месяц'));
  });
  head.appendChild(sel);
  head.appendChild(btn('Пересчитать', 'btn sm sec', async () => {
    try {
      db.monthly = await api('adminStats', { month: s.month, refresh: true });
      render();
      toast('Пересчитано');
    } catch (e) { toast(errorText(e.code), 4000); }
  }));
  card.appendChild(head);

  const dayWord = s.days === s.daysInMonth ? 'месяц целиком' : 'по ' + s.days + ' дн. из ' + s.daysInMonth;
  card.appendChild(txt('div', 't2', monthLabel(s.month) + ' · ' + dayWord
    + (db.monthly.stored ? ' · итог закрыт и сохранён' : ' · считается заново при каждом заходе')));

  // ---------- деньги ----------
  const money = el('div', 'card');
  money.innerHTML = '<h2>Деньги</h2>';
  const kpis = el('div', 'kpis');
  [
    [money2(s.money.revenue), 'начислено за месяц'],
    [money2(s.money.courts), 'корты'],
    [money2(s.money.extras), 'аренда'],
    [money2(s.money.lost), 'потеряно на неявках'],
  ].forEach(([v, l]) => {
    const k = el('div', 'kpi');
    k.innerHTML = '<div class="v">' + escapeHtml(v) + '</div><div class="l">' + escapeHtml(l) + '</div>';
    kpis.appendChild(k);
  });
  money.appendChild(kpis);
  money.appendChild(txt('div', 'empty',
    'Это начисленная стоимость броней, а не касса: наличные и переводы система не видит. '
    + 'Отменённое в сумму не входит — за месяц отменено на ' + money2(s.money.cancelled) + '.'));
  view.appendChild(money);

  // ---------- игры ----------
  const games = el('div', 'card');
  games.innerHTML = '<h2>Игры и клиенты</h2>';
  const kpis2 = el('div', 'kpis');
  [
    [String(s.games.played), 'игр состоялось'],
    [String(hoursNum(s.hours.total)), 'часов занято'],
    [Math.round(s.load.overall * 100) + '%', 'загрузка кортов'],
    [String(s.games.noShow), 'неявок'],
    [s.games.cancelled + ' / ' + s.games.lateCancelled, 'отмен / поздних'],
    [String(s.clients.newClients), 'новых клиентов'],
  ].forEach(([v, l]) => {
    const k = el('div', 'kpi');
    k.innerHTML = '<div class="v">' + escapeHtml(v) + '</div><div class="l">' + escapeHtml(l) + '</div>';
    kpis2.appendChild(k);
  });
  games.appendChild(kpis2);

  const rows = [
    ['Обычные брони', hoursNum(s.hours.bookings) + ' ч'],
    ['Постоянные брони', hoursNum(s.hours.series) + ' ч'],
    ['Открытые тренировки', hoursNum(s.hours.openPlay) + ' ч'
      + (s.openPlay.sessions ? ' · ' + s.openPlay.sessions + ' окон, мест занято '
        + s.openPlay.filled + ' из ' + s.openPlay.seats : '')],
    ['Корт был закрыт', hoursNum(s.hours.closed) + ' ч'],
    ['Играли разные люди', String(s.clients.active)],
  ];
  if (s.games.pendingExpired) {
    rows.push(['Заявок сгорело без ответа', String(s.games.pendingExpired)]);
  }
  rows.forEach(([label, value]) => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(label) + '</div>'
      + '<div class="t2">' + escapeHtml(value) + '</div>';
    games.appendChild(it);
  });
  view.appendChild(games);

  // ---------- загрузка по часам ----------
  const load = el('div', 'card');
  load.innerHTML = '<h2>Загрузка по часам <span class="sub">доля занятых кортов</span></h2>';

  const switcher = el('div', 'acts');
  [['weekday', 'Будни'], ['weekend', 'Выходные']].forEach(([id, label]) => {
    switcher.appendChild(btn(label, 'btn sm' + (state_stats.kind === id ? '' : ' sec'), () => {
      state_stats.kind = id;
      render();
    }));
  });
  load.appendChild(switcher);

  const list = s.load[state_stats.kind] || [];
  const kindWord = state_stats.kind === 'weekend' ? 'выходные' : 'будни';
  if (!list.some(h => h.cells)) {
    load.appendChild(txt('div', 'empty', 'В этом месяце таких дней ещё не было.'));
  } else {
    load.appendChild(loadChart(list, kindWord));
  }
  view.appendChild(load);

  // ---------- пустые часы ----------
  const idle = el('div', 'card');
  idle.innerHTML = '<h2>Самые пустые часы <span class="sub">будни</span></h2>';
  if (!s.idle.length) {
    idle.appendChild(txt('div', 'empty',
      'Пока не из чего выбирать: за месяц слишком мало игр в будни.'));
  }

  s.idle.forEach(h => {
    const it = el('div', 'item');
    // Час, а не момент: «07:00» владелец честно читал как «до скольки?».
    // Строка статистики — это ячейка от часа до часа, ею и подписываем.
    const hourFrom = minutesToTime(h.hour * 60);
    const hourTo = minutesToTime(h.hour * 60 + 60);

    // Готовое предложение, а не просто цифра: ради этого владелец сюда
    // и заходит. Окно предлагаем на два часа от пустого — час скидки
    // редко кого сдвигает с места.
    const preset = {
      from: hourFrom,
      to: minutesToTime(Math.min(h.hour * 60 + 120, timeToMinutes(db.config.closeTime))),
      days: [1, 2, 3, 4, 5],
      pricePerHour: Math.round(db.config.pricePerHour * 0.8 / 100) * 100,
    };

    it.innerHTML = '<div class="t1">' + escapeHtml(fmtRange(hourFrom, hourTo))
      + ' — корты заняты на ' + Math.round(h.load * 100) + '%</div>'
      // Что именно сделает кнопка, видно до нажатия: иначе «сделать
      // скидочным» открывает форму с цифрами, взявшимися ниоткуда.
      + '<div class="t2">Кнопка предложит окно ' + escapeHtml(fmtRange(preset.from, preset.to))
      // money2, а не money: внутри этой функции `money` — карточка денег
      // выше, и глобальная подпись цены здесь перекрыта.
      + ' по будням, ' + escapeHtml(money2(preset.pricePerHour)) + ' за час'
      + ' (сейчас ' + escapeHtml(money2(db.config.pricePerHour)) + '). В форме всё можно поправить.</div>';

    const acts = el('div', 'acts');
    acts.appendChild(btn('Сделать скидочным', 'btn sm sec', () => openRuleForm(null, preset)));
    it.appendChild(acts);
    idle.appendChild(it);
  });
  idle.appendChild(txt('div', 'empty',
    'Процент — доля занятого времени на обоих кортах в этот час за месяц. Показаны часы, в которые '
    + 'играют, но мало: скидка сдвигает существующий спрос, а не создаёт новый. '
    + 'Список окон и их порядок — во вкладке «Настройки».'));
  view.appendChild(idle);

  renderLedger(view);
}

// Журнал абонементов: продали, списали, сожгли. Каждая строка с автором
// и причиной — на этом и держится доверие к остатку в карточке клиента.
function renderLedger(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Абонементы <span class="sub">журнал операций</span></h2>';
  view.appendChild(card);

  if (!db.ledger) {
    card.appendChild(txt('div', 'empty', 'Загружаем журнал…'));
    return;
  }

  if (!db.ledger.entries.length) {
    card.appendChild(txt('div', 'empty', 'В этом месяце операций не было.'));
    return;
  }

  const table = document.createElement('table');
  table.className = 'tbl';
  table.innerHTML = '<tr><th>Когда</th><th>Клиент</th><th>Что</th><th>Часы</th><th>Сумма</th></tr>';
  db.ledger.entries.slice(0, 60).forEach(e => {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>' + escapeHtml(shortDateTime(e.at)) + '</td>'
      + '<td>' + escapeHtml(e.clientName) + '</td>'
      + '<td>' + escapeHtml((PASS_KIND[e.kind] || e.kind)
        + (e.date ? ' · ' + shortDate(e.date) : '')
        + (e.note ? ' · ' + e.note : '')) + '</td>'
      + '<td>' + escapeHtml(hoursNum(e.hours) + ' ч') + '</td>'
      + '<td>' + escapeHtml(money2(e.sum)) + '</td>';
    table.appendChild(tr);
  });
  card.appendChild(table);

  if (db.ledger.total > 60) {
    card.appendChild(txt('div', 'empty', 'Показаны последние 60 из ' + db.ledger.total + '.'));
  }
  card.appendChild(txt('div', 'empty',
    'Списание идёт по факту состоявшейся игры, через двое суток — столько есть у администратора, '
    + 'чтобы отметить неявку. За неявку часы не списываются: она наказывается рейтингом.'));
}

// Загрузка по часам. Цифры на столбцах и шкала — потому что без них
// график читался только «вечером больше, днём меньше», а владелец решает
// по нему, куда ставить скидку и где цену можно поднять. Подсказка
// по наведению не годится: на телефоне её не вызвать.
function loadChart(list, kindWord) {
  const pct = v => Math.round(v * 100);
  const range = h => fmtRange(minutesToTime(h.hour * 60), minutesToTime(h.hour * 60 + 60));
  // Среднее взвешиваем числом ячеек: час, который был открыт реже
  // (закрытия кортов), не должен тянуть его наравне с остальными.
  const cellsSum = list.reduce((a, h) => a + h.cells, 0);
  const avg = cellsSum ? list.reduce((a, h) => a + h.load * h.cells, 0) / cellsSum : 0;

  const wrap = el('div', 'chart');
  const readout = txt('div', 'chart-readout', 'Нажмите на столбец — покажу точное значение.');
  wrap.appendChild(readout);

  // Верх шкалы — по самому высокому столбцу, а не всегда 100%: в начале
  // месяца и в тихий сезон иначе всё лежит у нуля. Подписи шкалы
  // оставляют это честным.
  const maxPct = Math.max(1, ...list.map(h => pct(h.load)));
  const step = maxPct <= 20 ? 5 : maxPct <= 50 ? 10 : 25;
  const top = Math.min(100, Math.ceil(maxPct / step) * step);
  const y = v => (v / top * 100) + '%';

  const plot = el('div', 'chart-plot');
  for (let v = 0; v <= top; v += step) {
    const line = el('div', 'chart-grid');
    line.style.bottom = y(v);
    line.appendChild(txt('span', 'chart-tick', v + '%'));
    plot.appendChild(line);
  }
  const avgLine = el('div', 'chart-avg');
  avgLine.style.bottom = y(pct(avg));
  plot.appendChild(avgLine);

  const bars = el('div', 'bars');
  const labels = el('div', 'bar-lbs');
  let selected = null;
  list.forEach(h => {
    const col = el('div', 'bar-col');
    const bar = el('div', 'bar' + (h.load < 0.2 ? ' low' : ''));
    bar.style.height = y(pct(h.load));
    // Час, в который корт весь месяц был закрыт, — не «ноль», а «нечего
    // считать», и подписан иначе.
    bar.appendChild(txt('span', 'bar-val', h.cells ? pct(h.load) + '%' : '—'));
    col.appendChild(bar);
    const pick = () => {
      if (selected) selected.classList.remove('on');
      selected = col;
      col.classList.add('on');
      readout.textContent = range(h) + ', ' + kindWord + ': '
        + (h.cells ? 'занято ' + pct(h.load) + '%' : 'корты закрыты');
    };
    col.addEventListener('click', pick);
    col.addEventListener('mouseenter', pick);
    bars.appendChild(col);
    // На телефоне подписываем каждый второй час, иначе цифры сливаются.
    labels.appendChild(txt('div', 'bar-lb' + (h.hour % 2 ? ' odd' : ''), h.label.slice(0, 2)));
  });
  plot.appendChild(bars);
  wrap.appendChild(plot);
  wrap.appendChild(labels);

  const legend = el('div', 'chart-legend');
  [['sw', 'занято 20% и больше'], ['sw low', 'меньше 20% — почти пусто'], ['sw avg', 'среднее за месяц — ' + pct(avg) + '%']]
    .forEach(([cls, text]) => {
      const item = el('span', 'lg');
      item.appendChild(el('i', cls));
      item.appendChild(document.createTextNode(text));
      legend.appendChild(item);
    });
  wrap.appendChild(legend);
  wrap.appendChild(txt('div', 'chart-note',
    'Столбец — час от подписи до следующего: «18» — это 18:00–19:00. '
    + '100% — все корты заняты весь этот час каждый такой день месяца.'));
  return wrap;
}

function hoursNum(v) {
  return String(Math.round(Number(v) * 10) / 10).replace('.', ',');
}
function ratingText(v) {
  return String(Number(v)).replace('.', ',');
}
function money2(v) {
  return Math.round(Number(v) || 0).toLocaleString('ru-RU') + ' ₽';
}

// ============================================================
// Вкладка: Настройки
// ============================================================

// Часы работы клуб меняет сам и не по календарю: «до часу ночи» может
// смениться на «до полуночи» и в октябре, и в марте. Поэтому форма, а не
// строчка в файле на сервере.
//
// Правит только владелец. Администратору те же значения показываются
// текстом: знать, как настроен клуб, ему нужно, а менять цену — нет.
function renderSettings(view) {
  const cfg = db.config;
  const owner = ownerRights();

  const c1 = el('div', 'card');
  c1.innerHTML = '<h2>Как настроен центр</h2>';
  view.appendChild(c1);

  if (cfg.inventory.length) renderInventory(c1, cfg, owner);
  if (owner) renderSettingsForm(c1, cfg);
  else {
    [
      ['Цена за час', money(cfg.pricePerHour)],
      // Администратор эти цены не правит, но называет их клиенту у
      // стойки чаще владельца — видеть их он должен.
      ['Индивидуальная тренировка', money(cfg.coachIndividualPerHour) + ' за час, с кортом'],
      ['Сплит-тренировка', money(cfg.coachSplitPerHour) + ' за час, с кортом'],
      ['Часы работы', fmtRange(cfg.openTime, cfg.closeTime)],
      ['Шаг сетки', cfg.slotStep + ' мин'],
      ['Минимальная бронь', hoursText(cfg.minBookingMinutes)],
      ['Бронь с сайта не дольше', hoursText(cfg.maxBookingMinutes) + ' — дольше только заявкой'],
      ['Администратор записывает до', hoursText(cfg.adminMaxBookingMinutes)],
      ['Подтверждать брони от', hoursText(cfg.approvalFromMinutes)],
      ['Отмена без потери клиентского рейтинга не позднее чем за', cfg.cancelDeadlineHours + ' ч'],
      ['…и всегда в первые', (cfg.cancelGraceMinutes || 0) + ' мин после брони'],
      ['Активных броней на клиента', String(cfg.maxActiveBookingsPerClient)],
      ['Запись открыта на', cfg.horizonDays + ' дн.'],
      ['Брони с переходом между кортами', cfg.allowCourtSwitch ? 'разрешены' : 'запрещены'],
      ['Уплотнять занятость кортов', cfg.packCourts ? 'да' : 'нет'],
      ['Время с пустыми полчаса', !cfg.avoidGaps ? 'бронируется как обычно'
        : (cfg.gapOpenHours ? 'открывается за ' + cfg.gapOpenHours + ' ч до игры, раньше — только исключением'
          : 'только исключением')],
    ].concat(cfg.staffFrom ? [
      ['Администратор в центре', fmtRange(cfg.staffFrom, cfg.staffTo) + ' — остальное время ночь, встречает сторож'],
      ['Запись на ночь с сайта', 'до ' + fmtTime(cfg.nightCutoff) + ' того же вечера (раннее утро — накануне); '
        + 'позже — только администратором, отметкой «Сторож предупреждён»'],
    ] : []).forEach(([label, value]) => {
      const it = el('div', 'item');
      it.innerHTML = '<div class="t1">' + escapeHtml(label) + '</div>'
        + '<div class="t2">' + escapeHtml(value) + '</div>';
      c1.appendChild(it);
    });
    c1.appendChild(txt('div', 'empty', 'Менять настройки может только владелец.'));
  }

  if (owner) renderClubInfo(view);
  renderPriceRules(view, cfg, owner);
  if (owner) renderCourts(view);
  if (owner) renderReminders(view);
  if (owner) renderTournamentSignups(view);
  if (owner) renderAnnounceChat(view);
  renderClosures(view, cfg);
  renderStaff(view);

  const c3 = el('div', 'card');
  c3.innerHTML = '<h2>Вы вошли как</h2>'
    + '<div class="item"><div class="t1">' + escapeHtml(me ? me.name : '')
    + '</div><div class="t2">' + escapeHtml(me ? fmtPhone(me.phone) : '')
    + ' · ' + staffLabel(me) + '</div></div>';
  view.appendChild(c3);
}

function renderInventory(card, cfg, owner) {
  const block = el('details', 'rent-settings');
  const head = el('summary');
  const title = txt('span', '', 'Аренда инвентаря');
  const recap = el('span', 'rent-recap');
  title.appendChild(recap);
  head.appendChild(title);
  block.appendChild(head);
  card.appendChild(block);

  const body = el('div', 'rent-body');
  block.appendChild(body);
  const preview = el('div', 'rent-preview');
  preview.setAttribute('aria-live', 'polite');
  const fields = cfg.inventory.map(item => {
    const row = el('div', 'rent-line');
    const label = el('span');
    const rate = el('b');
    row.append(label, rate);
    preview.appendChild(row);
    if (!owner) {
      label.textContent = item.name + ' · до ' + item.max + ' шт. на бронь';
      rate.textContent = money(item.pricePerHour) + ' / час';
      return;
    }

    const grid = el('div', 'rent-fields');
    const name = textField(grid, 'Название', item.name);
    const price = numField(grid, 'Цена, ₽/час', item.pricePerHour);
    const max = numField(grid, 'Макс. на бронь', item.max);
    name.maxLength = 60;
    price.min = 0; price.max = 100000;
    max.min = 1; max.max = 99;
    [name, price, max].forEach(input => { input.required = true; });
    body.appendChild(grid);
    return { name, price, max, label, rate };
  });
  if (owner) body.appendChild(txt('div', 'rent-caption', 'Как увидит клиент на главной в разделе «Услуги»'));
  body.appendChild(preview);

  function summary() {
    recap.textContent = cfg.inventory.map(item => item.name + ' · ' + money(item.pricePerHour) + ' / час').join('   /   ');
  }
  summary();
  if (!owner) return;

  function update() {
    let changed = false;
    fields.forEach(({ name, price, max, label, rate }, i) => {
      const item = cfg.inventory[i];
      const value = name.value.trim();
      name.setCustomValidity(!value || /[<>\x00-\x1f]/.test(value)
        ? 'Укажите название без угловых скобок и служебных символов.' : '');
      label.textContent = value ? value + ' в аренду' : '—';
      rate.textContent = price.validity.valid ? money(price.valueAsNumber) + ' / час' : '—';
      if (value !== item.name || price.valueAsNumber !== item.pricePerHour || max.valueAsNumber !== item.max) changed = true;
    });
    if (changed) recap.textContent = 'Есть несохранённые изменения';
    else summary();
  }
  body.addEventListener('input', update);
  update();

  function close() {
    fields.forEach(({ name, price, max }, i) => {
      const item = cfg.inventory[i];
      name.value = item.name;
      price.value = item.pricePerHour;
      max.value = item.max;
    });
    update();
    block.open = false;
    head.focus();
  }

  const acts = el('div', 'acts');
  const save = btn('Сохранить аренду', 'btn sm', async () => {
    const inputs = body.querySelectorAll('input, button');
    for (const input of inputs) if (!input.reportValidity()) return;
    const inventory = fields.map(({ name, price, max }, i) => ({
      id: cfg.inventory[i].id, name: name.value.trim(), pricePerHour: price.valueAsNumber, max: max.valueAsNumber,
    }));
    inputs.forEach(input => { input.disabled = true; });
    try {
      // Общий reload() стёр бы несохранённые часы работы и цены корта.
      const res = await api('adminUpdateConfig', { patch: { pricing: { inventory } } });
      if (!Array.isArray(res.inventory)) { toast('Обновите страницу и проверьте цены аренды.'); return; }
      cfg.inventory = res.inventory;
      close();
      toast('Аренда сохранена');
    } catch (e) {
      if (e.code === 'unauthorized' || e.code === 'token-revoked') { logout(); return; }
      toast(errorText(e.code), 4000);
    } finally {
      inputs.forEach(input => { input.disabled = false; });
    }
  });
  acts.append(save, btn('Отмена', 'btn sm sec', close));
  body.appendChild(acts);
}

// Витрина главной: телефон, адрес, чипы под шапкой и ссылки. Всё это
// лежит в настройках и раньше правилось только руками в бакете — то
// есть через разработчика. Для строки «кондиционер/отопление» это
// слишком дорогой путь, поэтому форма.
//
// Названия центра и рейтинга Яндекс.Карт здесь нет намеренно: первое
// меняется раз в жизни, второе приходит не от нас.
function renderClubInfo(view) {
  const club = db.club || {};
  const card = el('div', 'card');
  card.innerHTML = '<h2>О центре <span class="sub">что видно на главной</span></h2>';

  const phone = textField(card, 'Телефон', club.phone || '');
  const address = textField(card, 'Адрес', club.address || '');

  const features = textField(card, 'Чем центр хорош — через запятую', club.features || '');
  features.placeholder = 'покрытие хард, кондиционер/отопление';
  card.appendChild(txt('div', 'empty',
    'Каждое слово встанет отдельной плашкой под названием центра, с большой буквы.'));

  const extra = textField(card, 'Строка про услугу — если каталог услуг пуст', club.extraService || '');
  extra.placeholder = 'Натяжка струн на профессиональном станке';
  card.appendChild(txt('div', 'empty',
    'Показывается только пока в каталоге нет ни одной услуги: заполненный каталог рассказывает о том же лучше.'));

  const tg = textField(card, 'Ссылка на группу в Telegram', club.telegramGroup || '');
  tg.placeholder = 'https://t.me/…';
  const vk = textField(card, 'Ссылка на ВКонтакте', club.vkUrl || '');
  vk.placeholder = 'https://vk.com/…';

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: {
      club: {
        phone: phone.value,
        address: address.value,
        features: features.value,
        extraService: extra.value,
        telegramGroup: tg.value,
        vkUrl: vk.value,
      },
    },
  }, 'Главная обновлена')));
  card.appendChild(acts);
  card.appendChild(txt('div', 'empty',
    'Ссылки принимаются только http и https. Пустая ссылка убирает кнопку с главной.'));

  view.appendChild(card);
}

// Шага сетки в форме нет намеренно: все заведённые брони и постоянные
// занятия выровнены по получасу, и смена шага разъехала бы сетку задним
// числом. Скидочных часов тоже нет — у них будет свой редактор, когда
// появится статистика простоя.
function renderSettingsForm(card, cfg) {
  const draft = { allowCourtSwitch: cfg.allowCourtSwitch, packCourts: cfg.packCourts, avoidGaps: cfg.avoidGaps };

  const price = numField(card, 'Цена за час, ₽', cfg.pricePerHour);

  // Тренировки со штатным тренером. Цена за час и уже вместе с кортом —
  // так её и называют клиенту, поэтому в брони она заменяет аренду, а не
  // складывается с ней.
  const coachOne = numField(card, 'Индивидуальная тренировка, ₽ за час (с кортом)',
    cfg.coachIndividualPerHour);
  const coachSplit = numField(card, 'Сплит-тренировка, ₽ за час (с кортом)', cfg.coachSplitPerHour);

  // Пересчёт стоит под самими ценами: после их смены это следующий шаг.
  // Пересчитывает сервер по сохранённым ценам, а «Сохранить» — в самом
  // низу длинной формы; поэтому изменённые цены кнопка сохраняет сама,
  // иначе владелец получил бы «менять нечего» по старым.
  const repriceActs = el('div', 'acts');
  const repriceBtn = btn('Пересчитать предстоящие брони', 'btn sm sec', async () => {
    const next = {
      pricePerHour: Number(price.value),
      coachIndividualPerHour: Number(coachOne.value),
      coachSplitPerHour: Number(coachSplit.value),
    };
    repriceBtn.disabled = true;
    try {
      if (next.pricePerHour !== cfg.pricePerHour || next.coachIndividualPerHour !== cfg.coachIndividualPerHour
        || next.coachSplitPerHour !== cfg.coachSplitPerHour) {
        await api('adminUpdateConfig', { patch: { pricing: next } });
        Object.assign(cfg, next);
        toast('Цены сохранены');
      }
      openRepriceDialog(await api('adminRepricePreview', {}));
    } catch (e) {
      if (e.code === 'unauthorized' || e.code === 'token-revoked') { logout(); return; }
      toast(errorText(e.code), 4000);
    } finally {
      repriceBtn.disabled = false;
    }
  });
  repriceActs.appendChild(repriceBtn);
  card.appendChild(repriceActs);
  card.appendChild(txt('div', 'empty',
    'После смены цен: брони, уже записанные на будущие дни, остаются по старой цене, пока их не пересчитать. '
    + 'Кнопка сохранит новые цены и покажет, что изменится; пересчёт — только после подтверждения. '
    + 'Оплаченные брони, начавшиеся игры, постоянные и открытые тренировки не меняются. Клиентам бот не пишет.'));

  // Часы — выбором из сетки, а не строкой: «до часу ночи» внутри живёт
  // как 25:00, и вводить это руками владелец не должен.
  const open = timeSelect(card, 'Центр открывается', cfg.openTime, 0, 12 * 60);
  const close = timeSelect(card, 'Центр закрывается', cfg.closeTime, 18 * 60, 30 * 60);

  const quick = el('div', 'acts');
  quick.appendChild(txt('span', 't2', 'Обычные варианты:'));
  quick.appendChild(btn('до полуночи', 'btn sm sec', () => { close.value = '24:00'; }));
  quick.appendChild(btn('до часу ночи', 'btn sm sec', () => { close.value = '25:00'; }));
  card.appendChild(quick);

  const minBook = pickField(card, 'Минимальная бронь', cfg.minBookingMinutes,
    [30, 60, 90, 120], hoursText);
  const maxBook = pickField(card, 'Бронь с сайта не дольше — дольше только заявкой', cfg.maxBookingMinutes,
    [180, 240, 300, 360, 480, 600], hoursText);
  const adminMax = pickField(card, 'Администратор записывает до', cfg.adminMaxBookingMinutes,
    [360, 480, 600, 720, 900, 1200], hoursText);
  const approval = pickField(card, 'Подтверждать администратором брони от', cfg.approvalFromMinutes,
    [60, 90, 120, 150, 180, 240, 300], hoursText);

  // Два поля рядом читаются как «от и до»: передумал в первые полчаса —
  // штрафа нет, дальше рейтинг бережёт только заблаговременность. Без
  // первого поля вечернюю бронь, заведённую уже за дедлайном, нельзя
  // было снять без потери рейтинга даже через минуту.
  const cancelM = numField(card, 'Отмена без потери клиентского рейтинга в первые, мин после брони',
    cfg.cancelGraceMinutes == null ? 30 : cfg.cancelGraceMinutes);
  const cancelH = numField(card, '…и не позднее чем за, ч до игры', cfg.cancelDeadlineHours);
  const maxActive = numField(card, 'Активных броней на клиента', cfg.maxActiveBookingsPerClient);
  const horizon = numField(card, 'Запись открыта на, дней', cfg.horizonDays);
  const lead = numField(card, 'Запас до начала игры, мин', cfg.minLeadMinutes);
  const switches = numField(card, 'Переходов между кортами в одной брони', cfg.maxSwitches);
  const recent = numField(card, 'Показывать «Что нового» на вкладке «Заявки» за последние, ч',
    cfg.recentWindowHours == null ? 12 : cfg.recentWindowHours);

  card.appendChild(check('Разрешать брони с переходом между кортами',
    draft.allowCourtSwitch, v => { draft.allowCourtSwitch = v; },
    'Игрок доигрывает на соседнем корте — так продаётся время, которое иначе простаивало бы.'));
  card.appendChild(check('Уплотнять занятость кортов',
    draft.packCourts, v => { draft.packCourts = v; },
    'Складывать брони плотнее, оставляя второй корт цельным под длинные брони.'));
  card.appendChild(check('Не оставлять пустых полчаса',
    draft.avoidGaps, v => { draft.avoidGaps = v; },
    'Окно между двумя бронями короче минимальной брони не купит никто. Время, которое оставит такое окно, '
    + 'система не записывает, пока до игры далеко: клиенту предлагают соседнее и говорят, когда время '
    + 'откроется. Корт по возможности подбирается соседний. Администратор записать может — только '
    + 'отметкой «Исключение», она видна в брони. При минимальной брони в полчаса таких окон не бывает, '
    + 'и правило ничего не запрещает.'));
  const gapOpen = numField(card, '…такое время открывается для всех за, ч до игры (0 — никогда)',
    cfg.gapOpenHours == null ? 12 : cfg.gapOpenHours);

  // Ночь без администратора. Часы сезонные, как и часы работы, поэтому
  // здесь, а не в коде: летом смена может сидеть до закрытия.
  const staffFrom = timeSelect(card, 'Администратор в центре с', cfg.staffFrom || '08:00', 0, 14 * 60);
  const staffTo = timeSelect(card, '…и до', cfg.staffTo || '21:00', 12 * 60, 30 * 60);
  const nightCut = timeSelect(card, 'Запись на ночь с сайта закрывается в', cfg.nightCutoff || '21:00', 12 * 60, 30 * 60);
  card.appendChild(txt('div', 'empty',
    'Вне смены гостей встречает сторож, в программу он не смотрит. Поэтому время без администратора с сайта '
    + 'бронируется только до этого часа того же вечера, а раннее утро — накануне. В этот час администраторам и '
    + 'владельцу приходит в Telegram итог ночи — кого предупредить. Позже записать может только администратор, '
    + 'отметкой «Сторож предупреждён». Срок — не позже конца смены. Смена на все часы работы выключает правило.'));

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: {
      booking: {
        openTime: open.value,
        closeTime: close.value,
        minBookingMinutes: Number(minBook.value),
        maxBookingMinutes: Number(maxBook.value),
        adminMaxBookingMinutes: Number(adminMax.value),
        approvalFromMinutes: Number(approval.value),
        cancelDeadlineHours: Number(cancelH.value),
        cancelGraceMinutes: Number(cancelM.value),
        maxActiveBookingsPerClient: Number(maxActive.value),
        horizonDays: Number(horizon.value),
        minLeadMinutes: Number(lead.value),
        maxSwitches: Number(switches.value),
        recentWindowHours: Number(recent.value),
        allowCourtSwitch: draft.allowCourtSwitch,
        packCourts: draft.packCourts,
        avoidGaps: draft.avoidGaps,
        gapOpenHours: Number(gapOpen.value),
        staffFrom: staffFrom.value,
        staffTo: staffTo.value,
        nightCutoff: nightCut.value,
      },
      pricing: {
        pricePerHour: Number(price.value),
        coachIndividualPerHour: Number(coachOne.value),
        coachSplitPerHour: Number(coachSplit.value),
      },
    },
  }, 'Настройки сохранены')));
  card.appendChild(acts);

  card.appendChild(txt('div', 'empty',
    'Новые настройки расходятся по серверу в течение минуты — столько живёт кэш. '
    + 'Сокращать часы работы поверх уже заведённых броней система не даст: сначала покажет, какие мешают.'));
}

// Пересчёт предстоящих броней по сохранённым ценам (backend/reprice.js).
// Цена в брони — снимок на момент записи, и после повышения цен уже
// записанные на будущие дни остаются по старой. Сначала список «было →
// станет», запись — вторым нажатием. Кнопка — под ценами в настройках.
function openRepriceDialog(res) {
  const body = el('div');
  const p = res.pricing;
  body.innerHTML = '<h3>Пересчёт по текущим ценам</h3>'
    + '<div class="m-sub">Корт ' + escapeHtml(money(p.pricePerHour)) + ' за час'
    + (p.rules.length ? ' (и скидочные окна)' : '')
    + ' · индивидуальная ' + escapeHtml(money(p.coachIndividualPerHour))
    + ' · сплит ' + escapeHtml(money(p.coachSplitPerHour)) + '</div>';

  const row = (r, tail) => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(longDate(r.date)) + ', ' + escapeHtml(fmtRange(r.start, r.end))
      + ' · ' + escapeHtml(r.clientName || 'без имени') + '</div>'
      + '<div class="t2">' + (r.coaching ? escapeHtml(r.coaching) + ' · ' : '') + tail + '</div>';
    return it;
  };

  if (!res.count) {
    body.appendChild(txt('div', 'empty', 'Менять нечего: все предстоящие брони уже по этим ценам.'));
  } else {
    const total = el('div', 'item hl');
    total.innerHTML = '<div class="t1">Изменится броней: ' + res.count + '</div>'
      + '<div class="t2">было ' + escapeHtml(money(res.before)) + ' → станет <b>'
      + escapeHtml(money(res.after)) + '</b></div>';
    body.appendChild(total);
    res.changes.forEach(r => body.appendChild(row(r,
      escapeHtml(money(r.was)) + ' → <b>' + escapeHtml(money(r.will)) + '</b>')));
  }

  if (res.paid.length) {
    body.appendChild(txt('div', 'field-label', 'Уже оплачены — не пересчитываются'));
    res.paid.forEach(r => body.appendChild(row(r, escapeHtml(money(r.was)) + ', оплачено')));
  }

  const acts = el('div', 'm-acts');
  acts.appendChild(btn(res.count ? 'Отмена' : 'Закрыть', 'btn sec', closeModal));
  if (res.count) {
    const apply = btn('Пересчитать ' + res.count, 'btn', async () => {
      apply.disabled = true;
      try {
        const done = await api('adminReprice', { stamp: res.stamp });
        closeModal();
        toast('Пересчитано броней: ' + done.count, 4000);
        reload().catch(() => {});
      } catch (e) {
        apply.disabled = false;
        toast(errorText(e.code), 5000);
      }
    });
    acts.appendChild(apply);
  }
  body.appendChild(acts);
  showModal(body);
}

// Список получасовых меток. Заполночные подписаны словами: «01:00 ночи»
// читается однозначно, а «01:00» в строке про закрытие — нет.
function timeSelect(parent, label, value, fromMin, toMin) {
  const sel = document.createElement('select');
  const values = [];
  for (let m = fromMin; m <= toMin; m += db.config.slotStep) values.push(m);
  const cur = timeToMinutes(value);
  if (values.indexOf(cur) === -1) values.push(cur);
  values.sort((a, b) => a - b).forEach(m => {
    const text = m === 1440 ? 'полночь' : (m > 1440 ? fmtTime(minutesToTime(m)) + ' ночи' : fmtTime(minutesToTime(m)));
    sel.appendChild(opt(minutesToTime(m), text));
  });
  sel.value = minutesToTime(cur);
  wrapField(parent, label, sel);
  return sel;
}

function pickField(parent, label, value, options, format) {
  const sel = document.createElement('select');
  const list = options.indexOf(value) === -1 ? options.concat(value).sort((a, b) => a - b) : options;
  list.forEach(v => sel.appendChild(opt(String(v), format(v))));
  sel.value = String(value);
  wrapField(parent, label, sel);
  return sel;
}

// Корты. Удаления нет: на корт ссылаются прошлые брони, и стёртый
// справочник превратил бы историю в «Корт undefined». Вместо удаления —
// выключение, и то лишь когда на корте нет будущих броней.
function renderCourts(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Корты <span class="sub">названия и покрытие</span></h2>';
  view.appendChild(card);

  (db.allCourts || []).forEach(c => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(c.name)
      + (c.active === false ? ' <span class="pill grey">выключен</span>' : '') + '</div>'
      + '<div class="t2">' + escapeHtml([c.surface || 'покрытие не указано',
        c.indoor === false ? 'открытый' : 'крытый'].join(' · ')) + '</div>';
    const acts = el('div', 'acts');
    acts.appendChild(btn('Изменить', 'btn sm sec', () => openCourtForm(c)));
    it.appendChild(acts);
    card.appendChild(it);
  });

  const acts = el('div', 'acts');
  acts.appendChild(btn('Добавить корт', 'btn sm sec', () => openCourtForm(null)));
  card.appendChild(acts);
  card.appendChild(txt('div', 'empty',
    'Выключенный корт исчезает из сетки и с сайта, но остаётся в истории прошлых броней. '
    + 'Выключить корт с будущими бронями система не даст — сначала перенесите их.'));
}

function openCourtForm(existing) {
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка корта' : 'Новый корт') + '</h3>'
    + '<div class="m-sub">Название видно клиентам в сетке и в письмах бота.</div>';

  const name = document.createElement('input');
  name.value = existing ? existing.name : '';
  name.placeholder = 'Например: Корт 3';
  wrapField(body, 'Название', name);

  const surface = document.createElement('input');
  surface.value = existing ? (existing.surface || '') : 'хард';
  surface.placeholder = 'хард, грунт, ковёр';
  wrapField(body, 'Покрытие', surface);

  const flags = { indoor: existing ? existing.indoor !== false : true,
    active: existing ? existing.active !== false : true };
  body.appendChild(check('Крытый', flags.indoor, v => { flags.indoor = v; }));
  body.appendChild(check('Работает', flags.active, v => { flags.active = v; },
    'Выключенный корт не показывается ни в панели, ни на сайте.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn(existing ? 'Сохранить' : 'Добавить', 'btn', async () => {
    if (name.value.trim().length < 2) { toast('Укажите название'); return; }
    const payload = {
      name: name.value, surface: surface.value, indoor: flags.indoor, active: flags.active,
    };
    if (existing) payload.id = existing.id;
    closeModal();
    await saveSchedule('adminSaveCourt', payload, existing ? 'Корт изменён' : 'Корт добавлен');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => name.focus(), 50);
}

// Когда запись на турнир закрывается сама. Правило одно на все турниры
// клуба, поэтому живёт в настройках, а не в карточке каждого.
//
// Считается накануне и по часам, а не «за сутки до старта»: тот же срок
// у утреннего и вечернего турнира приходился на разное время суток, и
// людям нечего было запоминать.
function renderTournamentSignups(view) {
  const t = db.chats && db.chats.tournaments;
  const card = el('div', 'card');
  card.innerHTML = '<h2>Запись на турниры <span class="sub">когда состав перестаёт меняться</span></h2>';
  view.appendChild(card);

  if (!t) {
    card.appendChild(txt('div', 'empty', 'Загружаем настройки…'));
    return;
  }

  const days = document.createElement('select');
  [[0, 'в день турнира'], [1, 'накануне'], [2, 'за два дня'], [3, 'за три дня']]
    .forEach(([v, label]) => days.appendChild(opt(String(v), label)));
  days.value = String(t.signupCloseDaysBefore);
  wrapField(card, 'Запись закрывается', days);

  const at = document.createElement('input');
  at.type = 'time';
  at.value = t.signupCloseTime;
  wrapField(card, 'в', at);

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: {
      tournaments: {
        signupCloseDaysBefore: Number(days.value),
        signupCloseTime: at.value,
      },
    },
  }, 'Срок записи сохранён')));
  card.appendChild(acts);

  card.appendChild(txt('div', 'empty',
    'Турнир в субботу с 10:00 при сроке «накануне, 15:00» перестаёт набирать людей в пятницу '
    + 'в три часа дня. Срок виден и на сайте — в карточке турнира. Дописать человека руками '
    + 'администратор может и после закрытия, а закрыть запись раньше срока — кнопкой в '
    + 'карточке турнира.'));
}

// Напоминания клиентам. Текст про сменную обувь — голос клуба, а не наш,
// поэтому правится здесь, а не в коде.
function renderReminders(view) {
  const r = db.chats && db.chats.reminders;
  const card = el('div', 'card');
  card.innerHTML = '<h2>Напоминания <span class="sub">что и когда пишет бот</span></h2>';
  view.appendChild(card);

  if (!r) {
    card.appendChild(txt('div', 'empty', 'Загружаем настройки…'));
    return;
  }

  const first = numField(card, 'Первое напоминание — за сколько часов', r.firstHours);
  const second = numField(card, 'Второе напоминание — за сколько часов', r.secondHours);

  const quietFrom = document.createElement('input');
  quietFrom.type = 'time'; quietFrom.value = r.quietFrom;
  wrapField(card, 'Тихие часы с', quietFrom);

  const quietTo = document.createElement('input');
  quietTo.type = 'time'; quietTo.value = r.quietTo;
  wrapField(card, 'Тихие часы до', quietTo);

  const evening = document.createElement('input');
  evening.type = 'time'; evening.value = r.eveningAt;
  wrapField(card, 'Если напоминание попало в тихие часы — слать вечером в', evening);

  const nudge = numField(card, 'Напомнить администратору о висящей заявке через, ч', r.nudgeAdminAfterHours);

  const shoes = document.createElement('input');
  shoes.value = r.shoesNote;
  wrapField(card, 'Приписка к напоминанию за пару часов', shoes);

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: {
      reminders: {
        firstHours: Number(first.value),
        secondHours: Number(second.value),
        quietFrom: quietFrom.value,
        quietTo: quietTo.value,
        eveningAt: evening.value,
        nudgeAdminAfterHours: Number(nudge.value),
        shoesNote: shoes.value,
      },
    },
  }, 'Напоминания сохранены')));
  card.appendChild(acts);

  card.appendChild(txt('div', 'empty',
    'Ночью бот молчит: напоминание, попавшее в тихие часы, сдвигается на утро, а если к утру '
    + 'бесплатная отмена уже закроется — на вечер накануне.'));
}

// Куда бот пишет объявления об освободившемся времени и откуда берёт
// новости. Список чатов бот набирает сам — из тех групп, где он состоит
// и что-то видел: числовой id группы владельцу взять неоткуда.
function renderAnnounceChat(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Чат центра <span class="sub">объявления и новости</span></h2>';
  view.appendChild(card);

  if (!db.chats) {
    card.appendChild(txt('div', 'empty', 'Загружаем список чатов…'));
    return;
  }

  if (!db.chats.chats.length) {
    card.appendChild(txt('div', 'empty',
      'Бот пока не видел ни одной группы. Добавьте его в чат центра администратором и '
      + 'напишите там что-нибудь — группа появится в этом списке в течение минуты.'));
    return;
  }

  const announceSel = document.createElement('select');
  announceSel.appendChild(opt('', 'Не публиковать'));
  db.chats.chats.forEach(c => announceSel.appendChild(opt(String(c.id), c.title)));
  announceSel.value = db.chats.groupChatId || '';
  wrapField(card, 'Объявления об освободившемся времени', announceSel);

  // Тема форума. В группе с темами сообщение без неё падает в «General»,
  // где его никто не ждёт. Названия тем бот узнаёт не всегда — тогда
  // тема подписана номером, и выбрать её всё равно можно.
  const threadSel = document.createElement('select');
  const fillThreads = () => {
    const chat = db.chats.chats.find(c => String(c.id) === announceSel.value);
    const topics = (chat && chat.topics) || [];
    const keep = threadSel.value;
    threadSel.innerHTML = '';
    threadSel.appendChild(opt('', topics.length ? 'Без темы — в общую ленту' : 'Тем в этом чате не видно'));
    topics.forEach(t => threadSel.appendChild(opt(String(t.id), t.title || ('тема №' + t.id))));
    threadSel.value = keep || db.chats.groupThreadId || '';
    threadSel.disabled = !topics.length;
  };
  fillThreads();
  announceSel.addEventListener('change', fillThreads);
  wrapField(card, 'Тема для объявлений', threadSel);

  const newsSel = document.createElement('select');
  newsSel.appendChild(opt('', 'Из любой группы, где стоит бот'));
  db.chats.chats.forEach(c => newsSel.appendChild(opt(String(c.id), c.title)));
  newsSel.value = db.chats.newsChatId || '';
  wrapField(card, 'Новости на главную брать из', newsSel);

  // Рейтинг — турнирные очки сезона, по сообщению на зачёт. Бот правит
  // их сам при каждом изменении зачёта; тема закрыта для участников.
  const ratingSel = document.createElement('select');
  ratingSel.appendChild(opt('', 'Не публиковать'));
  db.chats.chats.forEach(c => ratingSel.appendChild(opt(String(c.id), c.title)));
  ratingSel.value = db.chats.ratingChatId || '';
  wrapField(card, 'Рейтинг (турнирные очки) публиковать в', ratingSel);
  const ratingThread = document.createElement('select');
  const fillRatingThreads = () => {
    const chat = db.chats.chats.find(c => String(c.id) === ratingSel.value);
    const topics = (chat && chat.topics) || [];
    const keep = ratingThread.value;
    ratingThread.innerHTML = '';
    ratingThread.appendChild(opt('', topics.length ? 'Без темы — в общую ленту' : 'Тем в этом чате не видно'));
    topics.forEach(t => ratingThread.appendChild(opt(String(t.id), t.title || ('тема №' + t.id))));
    ratingThread.value = keep || db.chats.ratingThreadId || '';
    ratingThread.disabled = !topics.length;
  };
  fillRatingThreads();
  ratingSel.addEventListener('change', fillRatingThreads);
  wrapField(card, 'Тема для рейтинга', ratingThread);

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: {
      announce: {
        groupChatId: announceSel.value, groupThreadId: threadSel.value,
        ratingChatId: ratingSel.value, ratingThreadId: ratingThread.value,
      },
      news: { chatId: newsSel.value },
    },
  }, 'Чат сохранён')));
  card.appendChild(acts);

  if (db.chats.ratingChatId) {
    const posts = (db.chats.ratingPosts || []).filter(p => p.here);
    const bad = posts.filter(p => p.error || p.lost);
    const last = posts.map(p => p.at).filter(Boolean).sort().pop();
    card.appendChild(txt('div', 'empty', posts.length
      ? 'Рейтинг в группе: ' + plural(posts.length, 'сообщение', 'сообщения', 'сообщений')
        + (last ? ', последнее обновление ' + shortDateTime(last) : '') + '.'
        + (bad.length ? ' С ошибкой или удалено: ' + bad.length + '.' : '')
      : 'Рейтинг в группу ещё не выкладывался — нажмите «Обновить в группе».'));
    const rActs = el('div', 'acts');
    rActs.appendChild(btn('Обновить в группе', 'btn sm sec', () => ratingPostAct('sync')));
    if (posts.some(p => p.lost)) {
      rActs.appendChild(btn('Выложить удалённое заново', 'btn sm sec', () => ratingPostAct('republish')));
    }
    card.appendChild(rActs);
  }

  card.appendChild(txt('div', 'empty',
    'Объявление уходит, когда отменяют бронь ближе чем за ' + db.chats.freeSlotHours
    + ' ч до игры или освобождается постоянное время ближе чем за ' + db.chats.seriesHours
    + ' ч. Первые ' + db.chats.priorityMinutes
    + ' минут время предлагается только тем, кто стоит в очереди ожидания, — и лишь потом '
    + 'попадает в чат. Объявления выходят не чаще раза в ' + db.chats.throttleMinutes
    + ' мин: всё, что освободилось за это время, — одним сообщением.'
    + ' Тем, кто в очереди ожидания, сообщение приходит на любой срок, эти пороги только про чат.'
    + (db.chats.lastPostAt ? ' Последнее объявление: ' + shortDateTime(db.chats.lastPostAt) + '.' : '')));

  renderMembershipGate(view);
  renderMaxChannel(view);
}

async function ratingPostAct(op) {
  try {
    const r = await api('adminRatingPost', { op });
    const res = r.result || {};
    const errs = (res.errors || []);
    if (res.skipped === 'no-points') toast('Очков в зачёте пока нет — выкладывать нечего');
    else if (errs.length) toast('Не вышло: ' + errs.join('; '), 6000);
    else toast(res.sent || res.edited ? 'Рейтинг в группе обновлён' : 'В группе уже всё актуально');
    await reload();
  } catch (e) {
    toast(errorText(e.code), 4000);
  }
}

// Второй мессенджер — MAX. Заведён страховкой на случай, если Telegram
// окончательно задушат.
//
// Список групп бот набирает сам, как и телеграмный: MAX больше не отдаёт
// «все чаты бота», и группа попадает в список, только когда бота в неё
// добавили или в ней кто-то написал. Кнопка нужна ради живой проверки:
// администратор ли бот в каждой группе прямо сейчас.
function renderMaxChannel(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>MAX <span class="sub">второй канал уведомлений</span></h2>';
  view.appendChild(card);

  const cfg = (db.chats && db.chats.max) || {};
  const health = cfg.health || {};

  // Ник бота руками: MAX генерирует его сам (id<ИНН>_bot), выбрать или
  // поменять нельзя, и взяться ему в панели неоткуда.
  const nick = document.createElement('input');
  nick.type = 'text';
  nick.placeholder = 'id1234567890_bot';
  nick.value = cfg.botUsername || '';
  wrapField(card, 'Ник бота в MAX', nick);

  // Группа MAX — для турниров и тренировок: туда уходят те же посты, что
  // в Telegram, и бот их так же правит. Объявлений о свободном времени
  // там нет (04.11.2026, решение владельца): в группе без тем они шли
  // общим потоком и выглядели спамом.
  const groupSel = document.createElement('select');
  const memberSel = document.createElement('select');

  // Пока список не запрошен, в выпадающих лежит сохранённое значение:
  // иначе сохранение затёрло бы выбранную группу пустотой.
  const fill = (sel, chats, current, emptyLabel) => {
    sel.innerHTML = '';
    sel.appendChild(opt('', emptyLabel));
    let known = false;
    // Не администратор — подписано прямо в списке: в такую группу бот
    // объявление отправит, но MAX не пришлёт ему из неё событий, и
    // выбирать её, не поправив права, бессмысленно.
    chats.forEach(c => {
      const note = c.admin === false ? ' — бот не администратор' : c.admin === null ? ' — права не узнать' : '';
      sel.appendChild(opt(c.id, c.title + note));
      if (c.id === current) known = true;
    });
    if (current && !known) sel.appendChild(opt(current, 'чат №' + current));
    sel.value = current || '';
  };
  fill(groupSel, [], cfg.groupChatId || '', 'Не публиковать');
  fill(memberSel, [], cfg.membershipChatId || '', 'Не проверять');

  wrapField(card, 'Группа для турниров и тренировок', groupSel);
  card.appendChild(txt('div', 'empty',
    'Туда уходят те же посты турниров и тренировок, что и в Telegram, и бот так же правит их при каждой '
    + 'записи. Объявления об освободившемся времени в MAX не уходят — только в группу Telegram.'));
  wrapField(card, 'Регистрация только для участников группы', memberSel);

  const found = txt('div', 'empty', cfg.botUsername
    ? 'Нажмите «Найти группы», чтобы выбрать их по названию.'
    : 'Сначала задайте ник бота и сохраните — без него MAX не ответит.');
  card.appendChild(found);

  const acts = el('div', 'acts');
  acts.appendChild(btn('Найти группы', 'btn sec sm', async () => {
    found.textContent = 'Спрашиваем MAX…';
    try {
      const r = await api('adminMaxChats');
      // Пустой список не значит «бота нет в группе»: его могли добавить
      // раньше, чем бот начал запоминать группы. Тогда группе достаточно
      // о себе заявить — любым сообщением в ней.
      if (!r.chats.length) {
        found.textContent = 'Бот пока не видел ни одной группы. Если он уже добавлен в группу '
          + 'центра администратором — напишите в группе любое сообщение (или удалите бота из '
          + 'группы и добавьте снова) и нажмите «Найти группы» ещё раз.';
        return;
      }
      fill(groupSel, r.chats, groupSel.value, 'Не публиковать');
      fill(memberSel, r.chats, memberSel.value, 'Не проверять');
      const notAdmin = r.chats.filter(c => c.admin === false).length;
      found.textContent = 'Групп найдено: ' + r.chats.length + '. Выберите и сохраните.'
        + (notAdmin ? ' Где бот не администратор, сначала дайте ему права.' : '');
    } catch (e) {
      // «MAX не ответил» — только когда не ответил именно MAX. Отказ
      // нашего сервера (нет прав, вышел срок входа) с этой подписью
      // посылал искать поломку не там.
      found.textContent = e.code === 'max-not-configured'
        ? 'Канал MAX не настроен: нет токена бота на сервере.'
        : e.code === 'max-unreachable'
          ? 'MAX не ответил. Попробуйте ещё раз через минуту.'
          : (errorText(e.code) || 'Не получилось найти группы.');
    }
  }));

  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: {
      max: {
        botUsername: nick.value.trim(),
        groupChatId: groupSel.value,
        membershipChatId: memberSel.value,
      },
    },
  }, 'MAX сохранён')));
  card.appendChild(acts);

  // Порядок каналов. Отдельной кнопкой, а не вместе с остальным:
  // переключение — это событие, а не правка поля, и нажимают его один
  // раз в жизни, в тот день, когда Telegram перестанет доходить.
  const order = el('div', 'notice');
  order.appendChild(txt('div', '', cfg.preferMax
    ? 'Сейчас первым идёт MAX. Тем, у кого привязан только Telegram, пишем в Telegram.'
    : 'Сейчас первым идёт Telegram. MAX достаётся тем, у кого Telegram не привязан.'));
  order.appendChild(btn(cfg.preferMax ? 'Вернуть Telegram первым' : 'Сделать MAX основным', 'btn sec sm',
    () => saveSchedule('adminUpdateConfig',
      { patch: { max: { preferMax: !cfg.preferMax } } },
      cfg.preferMax ? 'Первым снова Telegram' : 'Первым теперь MAX')));
  card.appendChild(order);

  card.appendChild(txt('div', 'empty',
    'Канал: ' + (health.configured ? 'настроен' : 'не настроен — нет токена на сервере')
    + (health.lastError ? ' · последняя ошибка: ' + health.lastError : '')
    + (health.lastOkAt ? ' · последний успешный запрос: ' + shortDateTime(health.lastOkAt) : '')
    + '. Посты турниров и тренировок уходят в обе группы — телеграмную и максовую: это разные люди. '
    + 'Личные сообщения — в один мессенджер, по порядку каналов.'));
}

// Кто может завести учётку через бота. Подтверждённый Telegram номер
// отвечает на вопрос «настоящий ли телефон», но не на вопрос «кто это»;
// на второй отвечает группа центра.
//
// Не состоит — не отказ: учётка заводится и ждёт в «Новых клиентах»,
// администратор решает сам. Так же обрабатывается молчащий Telegram.
function renderMembershipGate(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Регистрация через Telegram <span class="sub">кого пускать без администратора</span></h2>';
  view.appendChild(card);

  const draft = { on: !!db.chats.requireGroupMembership };

  const chatSel = document.createElement('select');
  chatSel.appendChild(opt('', 'Не проверять'));
  db.chats.chats.forEach(c => chatSel.appendChild(opt(String(c.id), c.title)));
  chatSel.value = db.chats.membershipChatId || '';

  card.appendChild(check('Пускать только тех, кто состоит в группе центра',
    draft.on, v => { draft.on = v; },
    'Кто в группе — бронирует сразу. Кого там нет, попадёт в «Новые клиенты» и будет ждать вас; '
    + 'вступит в группу и напишет боту ещё раз — бот подтвердит его сам.'));

  wrapField(card, 'Группа центра', chatSel);

  const acts = el('div', 'acts');
  acts.appendChild(btn('Сохранить', 'btn sm', () => saveSchedule('adminUpdateConfig', {
    patch: { clients: { requireGroupMembership: draft.on, membershipChatId: chatSel.value } },
  }, 'Условие регистрации сохранено')));
  card.appendChild(acts);

  card.appendChild(txt('div', 'empty', draft.on && chatSel.value
    ? 'Проверка включена. Уже подтверждённых клиентов она не касается — только новых.'
    : 'Проверка выключена: пока группа не выбрана, любой человек с подтверждённым в Telegram '
      + 'номером получает доступ сразу.'));
}

// Скидочные окна: «с 10 до 16 по будням корт 1500». Механизм расчёта в
// сервере с первого дня, здесь появился ввод.
//
// Порядок важен: побеждает первое подходящее правило, поэтому частное
// правило ставится выше общего. Отсюда кнопки «выше/ниже», а не
// сортировка по времени — сортировка молча меняла бы цены.
function renderPriceRules(view, cfg, owner) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Скидочные часы <span class="sub">цена в выбранные часы</span></h2>';
  view.appendChild(card);

  const rules = (db.config.rules || []).slice();
  if (!rules.length) card.appendChild(txt('div', 'empty', 'Окон нет — везде базовая цена ' + money(cfg.pricePerHour) + '.'));

  rules.forEach((rule, i) => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(rule.label || 'Скидочное окно') + ' — '
      + escapeHtml(money(rule.pricePerHour))
      + (rule.showOnHome ? ' <span class="pill ok">на главной</span>' : '') + '</div>'
      + '<div class="t2">' + escapeHtml(fmtRange(rule.from, rule.to) + ' · ' + daysText(rule.days)) + '</div>';

    if (owner) {
      const acts = el('div', 'acts');
      if (i > 0) acts.appendChild(btn('Выше', 'btn sm sec', () => saveRules(moveRule(rules, i, -1))));
      if (i < rules.length - 1) acts.appendChild(btn('Ниже', 'btn sm sec', () => saveRules(moveRule(rules, i, 1))));
      acts.appendChild(btn('Изменить', 'btn sm sec', () => openRuleForm(rule)));
      acts.appendChild(btn('Удалить', 'btn sm danger', () => confirmDelete(
        'Удалить скидочное окно?', rule.label || fmtRange(rule.from, rule.to),
        'Цена в эти часы вернётся к базовой. Уже заведённые брони не подорожают — цена в них записана.',
        () => saveRules(rules.filter(x => x.id !== rule.id)))));
      it.appendChild(acts);
    }

    card.appendChild(it);
  });

  if (!owner) {
    card.appendChild(txt('div', 'empty', 'Менять тарифы может только владелец.'));
    return;
  }

  const acts = el('div', 'acts');
  acts.appendChild(btn('Добавить окно', 'btn sm', () => openRuleForm(null)));
  card.appendChild(acts);

  if (rules.length > 1) {
    card.appendChild(txt('div', 'empty',
      'Побеждает первое подходящее окно сверху. Частное правило («вторник до 16:00») держите выше общего.'));
  }
}

function moveRule(rules, i, delta) {
  const next = rules.slice();
  const j = i + delta;
  const t = next[i]; next[i] = next[j]; next[j] = t;
  return next;
}

function saveRules(rules) {
  return saveSchedule('adminUpdateConfig', { patch: { pricing: { rules } } }, 'Тарифы сохранены');
}

function daysText(days) {
  if (!days || !days.length) return 'все дни';
  return [1, 2, 3, 4, 5, 6, 0].filter(d => days.indexOf(d) !== -1).map(d => WD_SHORT[d]).join(', ');
}

// preset приходит со вкладки статистики: «этот час пустует, сделать его
// скидочным» — форма открывается уже заполненной.
function openRuleForm(existing, preset) {
  const cfg = db.config;
  const source = existing || preset || {};
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка скидочного окна' : 'Новое скидочное окно') + '</h3>'
    + '<div class="m-sub">Базовая цена центра — ' + escapeHtml(money(cfg.pricePerHour)) + ' за час.</div>';

  const label = document.createElement('input');
  label.value = source.label || '';
  label.placeholder = 'Например: дневной тариф';
  wrapField(body, 'Подпись', label);

  const price = document.createElement('input');
  price.type = 'number';
  price.value = source.pricePerHour != null ? source.pricePerHour : Math.round(cfg.pricePerHour * 0.8);
  wrapField(body, 'Цена за час в эти часы, ₽', price);

  const from = document.createElement('select');
  startTimes().forEach(t => from.appendChild(opt(t, fmtTime(t))));
  from.value = source.from || '10:00';
  wrapField(body, 'С', from);

  const to = document.createElement('select');
  for (let m = timeToMinutes(cfg.openTime) + cfg.slotStep; m <= timeToMinutes(cfg.closeTime); m += cfg.slotStep) {
    to.appendChild(opt(minutesToTime(m), fmtTime(minutesToTime(m))));
  }
  to.value = source.to || '16:00';
  wrapField(body, 'По', to);

  // Пустой список дней означает «все дни» — так же, как в файле.
  const picked = new Set(source.days || []);
  const daysRow = el('div', 'acts');
  [1, 2, 3, 4, 5, 6, 0].forEach(d => {
    const b = btn(WD_SHORT[d], 'btn sm' + (picked.has(d) ? '' : ' sec'), () => {
      if (picked.has(d)) picked.delete(d); else picked.add(d);
      b.className = 'btn sm' + (picked.has(d) ? '' : ' sec');
    });
    daysRow.appendChild(b);
  });
  wrapField(body, 'Дни недели — ничего не выбрано значит все', daysRow);

  const home = { on: !!source.showOnHome };
  body.appendChild(check('Показывать на главной странице', home.on, v => { home.on = v; },
    'Скидка станет видна всем посетителям сайта, а не только тем, кто дошёл до выбора времени.'));

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn(existing ? 'Сохранить' : 'Добавить', 'btn', () => {
    const rule = {
      id: existing ? existing.id : 'r' + Date.now().toString(36),
      days: [...picked].sort(),
      from: from.value,
      to: to.value,
      pricePerHour: Number(price.value),
      label: label.value,
      showOnHome: home.on,
    };
    if (timeToMinutes(rule.to) <= timeToMinutes(rule.from)) { toast('Окончание раньше начала'); return; }
    const rules = (db.config.rules || []).slice();
    const idx = rules.findIndex(x => x.id === rule.id);
    if (idx === -1) rules.push(rule); else rules[idx] = rule;
    closeModal();
    saveRules(rules);
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => label.focus(), 50);
}

// Закрытия кортов ведёт и администратор: ремонт и турнир — операционка,
// а не деньги клуба.
function renderClosures(view, cfg) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Закрытия кортов <span class="sub">ремонт, турниры, выходные</span></h2>';
  view.appendChild(card);

  const today = todayIso();
  const upcoming = db.exceptions.filter(x => x.date >= today)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  if (!upcoming.length) card.appendChild(txt('div', 'empty', 'Впереди закрытий нет.'));

  upcoming.forEach(x => {
    const it = el('div', 'item');
    it.innerHTML = '<div class="t1">' + escapeHtml(x.reason || 'Закрыто') + '</div>'
      + '<div class="t2">' + escapeHtml(longDate(x.date) + ' · '
        + fmtRange(x.start || cfg.openTime, x.end || cfg.closeTime)
        + ' · ' + (x.courtId == null ? 'оба корта' : courtName(x.courtId))) + '</div>';
    const acts = el('div', 'acts');
    acts.appendChild(btn('Изменить', 'btn sm sec', () => openExceptionForm(x)));
    acts.appendChild(btn('Снять', 'btn sm danger',
      () => act(() => api('adminDeleteException', { id: x.id }), 'Корт снова доступен')));
    it.appendChild(acts);
    card.appendChild(it);
  });

  const add = el('div', 'acts');
  add.appendChild(btn('Закрыть корт', 'btn sm', () => openExceptionForm(null)));
  card.appendChild(add);
}

function openExceptionForm(existing) {
  const cfg = db.config;
  const body = el('div');
  body.innerHTML = '<h3>' + (existing ? 'Правка закрытия' : 'Закрыть корт') + '</h3>'
    + '<div class="m-sub">Время исчезнет из записи — и на сайте, и в панели.</div>';

  const date = document.createElement('input');
  date.type = 'date';
  date.value = existing ? existing.date : todayIso();
  wrapField(body, 'Дата', date);

  const court = document.createElement('select');
  court.appendChild(opt('', 'Оба корта'));
  db.courts.forEach(c => court.appendChild(opt(String(c.id), c.name)));
  court.value = existing && existing.courtId != null ? String(existing.courtId) : '';
  wrapField(body, 'Корт', court);

  const wholeDay = { on: !!existing && !existing.start };
  const times = el('div');

  const start = document.createElement('select');
  startTimes().forEach(t => start.appendChild(opt(t, fmtTime(t))));
  start.value = existing && existing.start ? existing.start : cfg.openTime;
  wrapField(times, 'С', start);

  const end = document.createElement('select');
  for (let m = timeToMinutes(cfg.openTime) + cfg.slotStep; m <= timeToMinutes(cfg.closeTime); m += cfg.slotStep) {
    end.appendChild(opt(minutesToTime(m), fmtTime(minutesToTime(m))));
  }
  end.value = existing && existing.end ? existing.end : cfg.closeTime;
  wrapField(times, 'По', end);

  body.appendChild(check('Весь день', wholeDay.on, v => {
    wholeDay.on = v;
    times.hidden = v;
  }, 'Так задаётся выходной центра целиком.'));
  times.hidden = wholeDay.on;
  body.appendChild(times);

  const reason = document.createElement('input');
  reason.value = existing ? existing.reason : '';
  reason.placeholder = 'Например: замена покрытия';
  wrapField(body, 'Причина', reason);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn(existing ? 'Сохранить' : 'Закрыть корт', 'btn', async () => {
    if (reason.value.trim().length < 2) { toast('Напишите причину'); return; }
    const payload = {
      date: date.value,
      courtId: court.value === '' ? null : Number(court.value),
      start: wholeDay.on ? '' : start.value,
      end: wholeDay.on ? '' : end.value,
      reason: reason.value,
    };
    if (existing) payload.id = existing.id;
    closeModal();
    await saveSchedule('adminSaveException', payload,
      existing ? 'Закрытие изменено' : 'Корт закрыт');
  }));
  body.appendChild(acts);

  showModal(body);
  setTimeout(() => reason.focus(), 50);
}

// Администраторы. Назначает и снимает только владелец — иначе
// администратор заводит себе второго, и владелец теряет контроль над
// списком тех, кто видит телефоны всех клиентов. Администратору экран
// показывается, но без кнопок: знать, кто ещё в панели, полезно всем.
function renderStaff(view) {
  const card = el('div', 'card');
  card.innerHTML = '<h2>Администраторы <span class="sub">кто входит в панель</span></h2>';
  view.appendChild(card);

  if (!db.staff) {
    card.appendChild(txt('div', 'empty', 'Загружаем список…'));
    return;
  }

  const owner = !!(me && me.role === 'owner');

  db.staff.forEach(s => {
    const it = el('div', 'item');
    const pills = ['<span class="pill ' + (s.role === 'owner' ? 'ok' : 'grey') + '">'
      + (s.role === 'owner' ? 'владелец' : 'администратор') + '</span>'];
    if (s.fullAccess) pills.push('<span class="pill ok">полные права</span>');
    // Уведомления уходят по привязке мессенджера — Telegram или MAX.
    // Администратор без обоих ничего не получает, и узнать об этом
    // лучше здесь, а не по пропущенной заявке.
    if (!s.hasTelegram) pills.push('<span class="pill wait">без мессенджера</span>');

    it.innerHTML = '<div class="t1">' + escapeHtml(s.name) + ' ' + pills.join(' ') + '</div>'
      + '<div class="t2">' + escapeHtml(fmtPhone(s.phone)) + ' · '
      + (s.lastLoginAt
        ? 'последний вход ' + escapeHtml(s.lastLoginAt.slice(0, 10).split('-').reverse().join('.'))
        : 'в панель ещё не входил') + '</div>';

    if (owner && s.role === 'admin') {
      const acts = el('div', 'acts');
      acts.appendChild(s.fullAccess
        ? btn('Убрать полные права', 'btn sm sec', () => confirmFullAccess(s, false))
        : btn('Дать полные права', 'btn sm sec', () => confirmFullAccess(s, true)));
      acts.appendChild(btn('Снять роль', 'btn sm danger', () => confirmDemote(s)));
      it.appendChild(acts);
    }

    card.appendChild(it);
  });

  if (!owner) {
    card.appendChild(txt('div', 'empty', 'Менять список может только владелец.'));
    return;
  }

  const acts = el('div', 'acts');
  acts.appendChild(btn('Назначить администратора', 'btn sm', openAddAdmin));
  card.appendChild(acts);
  card.appendChild(txt('div', 'empty',
    'Администратором становится уже зарегистрированный клиент: так у него подтверждённый '
    + 'телефон, а не запись, придуманная за него. Роль владельца через панель не выдаётся.'));
}

// Полные права — всё, что может владелец, кроме этого экрана: назначать
// администраторов, раздавать права и менять пароли сотрудников остаётся
// за владельцем.
function confirmFullAccess(s, on) {
  const body = el('div');
  body.innerHTML = '<h3>' + (on ? 'Дать полные права?' : 'Убрать полные права?') + '</h3>'
    + '<div class="m-sub">' + escapeHtml(s.name + ' · ' + fmtPhone(s.phone)) + '</div>'
    + '<div class="empty">' + (on
      ? 'Откроется всё, что видит владелец: настройки и цены, турниры и тренировки, афиша, каталог, '
        + 'новости, абонементы, статистика, рейтинг и игровой уровень. Сообщения о турнирах и тренировках '
        + 'тоже будут приходить ему. Назначать администраторов и менять их пароли по-прежнему может только владелец.'
      : 'Останутся обычные права администратора — брони, клиенты, заявки, счёт турниров.') + '</div>';
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn(on ? 'Дать' : 'Убрать', on ? 'btn' : 'btn danger', () => {
    closeModal();
    act(() => api('setStaffAccess', { clientId: s.id, fullAccess: on }),
      on ? 'Полные права выданы' : 'Полные права убраны');
  }));
  body.appendChild(acts);
  showModal(body);
}

function confirmDemote(s) {
  const body = el('div');
  body.innerHTML = '<h3>Снять роль администратора?</h3>'
    + '<div class="m-sub">' + escapeHtml(s.name + ' · ' + fmtPhone(s.phone)) + '</div>'
    + '<div class="empty">Панель и телефоны клиентов закроются сразу. Учётная запись, '
    + 'привязанный Telegram и история броней останутся — человек станет обычным клиентом центра.</div>';
  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Отмена', 'btn sec', closeModal));
  acts.appendChild(btn('Снять роль', 'btn danger', () => {
    closeModal();
    act(() => api('setClientRole', { clientId: s.id, role: 'client' }), 'Роль снята');
  }));
  body.appendChild(acts);
  showModal(body);
}

// Поиск идёт по тем же клиентам, что и вкладка «Клиенты», — сервером.
// Своей выборки здесь нет намеренно: два разных списка одних и тех же
// людей рано или поздно разойдутся.
function openAddAdmin() {
  const body = el('div');
  body.innerHTML = '<h3>Назначить администратора</h3>'
    + '<div class="m-sub">Найдите зарегистрированного клиента по имени или телефону.</div>';

  const search = document.createElement('input');
  search.placeholder = 'Имя или телефон';
  search.style.cssText = 'width:100%;border:1px solid var(--line);border-radius:9px;padding:9px 11px';
  body.appendChild(search);

  const results = el('div');
  results.appendChild(txt('div', 'empty', 'Начните вводить.'));
  body.appendChild(results);

  const acts = el('div', 'm-acts');
  acts.appendChild(btn('Закрыть', 'btn sec', closeModal));
  body.appendChild(acts);

  let timer = null;
  search.addEventListener('input', () => {
    const query = search.value.trim();
    clearTimeout(timer);
    if (query.length < 2) {
      results.innerHTML = '';
      results.appendChild(txt('div', 'empty', 'Начните вводить.'));
      return;
    }
    timer = setTimeout(async () => {
      let found;
      try { found = await api('listClients', { query }); }
      catch (e) { toast(errorText(e.code), 4000); return; }

      results.innerHTML = '';
      const list = found.clients.filter(c => (c.role || 'client') === 'client');
      if (!list.length) {
        results.appendChild(txt('div', 'empty', 'Никого не нашлось. Роль поднимают тому, кто уже зарегистрирован.'));
        return;
      }

      list.slice(0, 8).forEach(c => {
        const it = el('div', 'item');
        it.innerHTML = '<div class="t1">' + escapeHtml(c.name) + '</div>'
          + '<div class="t2">' + escapeHtml(fmtPhone(c.phone)) + ' · '
          + (c.status === 'verified' ? 'проверенный'
            : c.status === 'pending' ? 'ждёт проверки' : 'заблокирован') + '</div>';
        const row = el('div', 'acts');
        // Кнопка есть только у проверенных: сервер откажет остальным,
        // и предлагать нажатие, которое заведомо не пройдёт, незачем.
        if (c.status === 'verified') {
          row.appendChild(btn('Назначить', 'btn sm', () => {
            closeModal();
            act(() => api('setClientRole', { clientId: c.id, role: 'admin' }),
              c.name + ' — теперь администратор');
          }));
        } else {
          row.appendChild(txt('div', 'empty', 'Сначала подтвердите его на вкладке «Клиенты».'));
        }
        it.appendChild(row);
        results.appendChild(it);
      });
    }, 350);
  });

  showModal(body);
  search.focus();
}

function check(label, value, onChange, hint) {
  const wrap = el('div', 'item');
  const l = document.createElement('label');
  l.style.cssText = 'display:flex;gap:9px;align-items:flex-start;cursor:pointer';
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.checked = value; cb.style.marginTop = '3px';
  cb.addEventListener('change', () => onChange(cb.checked));
  const span = document.createElement('span');
  span.innerHTML = '<b>' + escapeHtml(label) + '</b>' + (hint ? '<div class="t2">' + escapeHtml(hint) + '</div>' : '');
  l.appendChild(cb); l.appendChild(span);
  wrap.appendChild(l);
  return wrap;
}

function numField(parent, label, value) {
  const i = document.createElement('input'); i.type = 'number'; i.value = value;
  wrapField(parent, label, i); return i;
}
function textField(parent, label, value) {
  const i = document.createElement('input'); i.value = value;
  wrapField(parent, label, i); return i;
}
function wrapField(parent, label, input) {
  wrapFieldNode(parent, label, input);
}

// То же самое, но возвращает само поле: форме турнира надо прятать
// часть полей, когда формат их не касается.
function wrapFieldNode(parent, label, input) {
  const f = el('label', 'field');
  f.innerHTML = '<span>' + escapeHtml(label) + '</span>';
  f.appendChild(input); parent.appendChild(f);
  return f;
}

// ============================================================
// Мелочи
// ============================================================

function el(tag, cls) { const d = document.createElement(tag); if (cls) d.className = cls; return d; }
function txt(tag, cls, text) { const d = el(tag, cls); d.textContent = text; return d; }
function btn(label, cls, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = cls; b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}
function opt(value, label) {
  const o = document.createElement('option'); o.value = value; o.textContent = label; return o;
}
function courtName(id) { const c = db.courts.find(x => x.id === id); return c ? c.name : 'Корт'; }
function statusPill(s) {
  const map = {
    confirmed: '<span class="pill ok">подтверждена</span>',
    pending: '<span class="pill wait">ждёт подтверждения</span>',
    done: '<span class="pill grey">состоялась</span>',
    noshow: '<span class="pill bad">не пришли</span>',
    cancelled: '<span class="pill grey">отменена</span>',
  };
  return map[s] || '';
}

function showModal(node) {
  const m = document.getElementById('modal');
  m.innerHTML = ''; m.appendChild(node);
  document.getElementById('backdrop').classList.add('show');
}
function closeModal() { document.getElementById('backdrop').classList.remove('show'); }
document.getElementById('backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'backdrop') closeModal();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

let toastTimer = null;
function toast(text, ms) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2600);
}

// ---------- Запуск ----------

document.getElementById('loginBtn').addEventListener('click', doLogin);
document.getElementById('loginPass').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doLogin();
});
attachPhoneMask(document.getElementById('loginPhone'));
document.getElementById('newPassBtn').addEventListener('click', saveNewPassword);
document.getElementById('newPass').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveNewPassword();
});
document.getElementById('newPassOut').addEventListener('click', logout);

// Глазок в поле пароля: вход в панель тоже бывает с телефона, а
// опечатку в пароле без показа не увидеть. Открывается только по кнопке.
[['loginPass', 'loginPassEye'], ['newPass', 'newPassEye']].forEach(([inputId, eyeId]) => {
  const EYE_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_SHUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17.7 17.7 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.9 9.9 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  const input = document.getElementById(inputId);
  const eye = document.getElementById(eyeId);
  const sync = () => {
    const shown = input.type === 'text';
    eye.innerHTML = shown ? EYE_SHUT : EYE_OPEN;
    eye.setAttribute('aria-label', shown ? 'Скрыть пароль' : 'Показать пароль');
    eye.setAttribute('aria-pressed', shown ? 'true' : 'false');
    eye.title = shown ? 'Скрыть пароль' : 'Показать пароль';
  };
  eye.addEventListener('mousedown', (e) => e.preventDefault());
  eye.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    sync();
  });
  sync();
});

document.getElementById('reloadBtn').addEventListener('click', () => {
  reload().then(() => toast('Обновлено')).catch(() => toast('Не удалось обновить'));
});
document.getElementById('logoutBtn').addEventListener('click', logout);

// Сохранённый токен избавляет от входа на каждое открытие панели. Если
// он протух, сервер ответит 401 — тогда просто показываем вход.
(async () => {
  if (!token) { showLogin(); return; }
  try {
    const res = await api('me');
    await enter(res.client);
  } catch (e) {
    // Сеть не ответила — это не протухший токен. Требовать за это пароль
    // заново значит наказывать администратора за чужой сбой: токен
    // оставляем, показываем причину и предлагаем повторить.
    if (e.code === 'timeout' || e.code === 'server-unavailable') {
      showLogin('Центр не отвечает. Проверьте связь и обновите страницу — входить заново не нужно.');
      return;
    }
    setToken(null);
    showLogin();
  }
})();
