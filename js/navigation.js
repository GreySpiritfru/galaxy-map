/* ============================================================
   Единый "шаг назад" — общая точка выхода для трёх независимых триггеров:
   ESC на компьютере, кнопка BackButton в шапке Telegram Mini App (и на
   телефоне, и в Telegram Desktop), History API обычного браузера вне
   Telegram (кнопка/жест "назад", включая мобильный свайп с края экрана) —
   и (13.09.2026) видимой ✕/↩-кнопки в каждом тулбаре, которая теперь тоже
   вызывает эту же функцию, а не свою собственную логику в каждом модуле.

   ⚠️ Жест/аппаратная кнопка "назад" ВНУТРИ самого Telegram (Android — общий
   свайп, iOS — свайп с края) до страницы вообще не долетают и ничего тут не
   триггерят — Telegram резервирует их под сворачивание/закрытие всего
   мини-приложения, это подтверждено официальным issue в репозитории
   Telegram-iOS (открыт с 2023, до сих пор без ответа). Единственный хук
   ВНУТРИ Telegram — именно кнопка BackButton (стрелка в шапке), поэтому она
   показывается/прячется по факту вручную, а не пробрасывается откуда-то
   ещё. Вне Telegram (обычная ссылка в браузере) это не проблема — там
   работает обычный History API, включая мобильный жест.

   Глубина вложенности (13.09.2026) — НЕ фиксированный потолок в 2 уровня, а
   счётчик того, сколько независимых слоёв сейчас реально открыто разом:
   модал (карточка маркера/статья-справочник/окно персонажа — все три через
   один #modalBackdrop), сюжет (.story-overlay) и локация (.phenom-overlay,
   она же "Феном") могут быть открыты ОДНОВРЕМЕННО, если сюжет привязан к
   локации и был открыт вкладкой ИЗ её окна (см. setPhenomChildren в
   js/phenom.js) — тогда это 2 слоя, а персонаж, открытый чипом ИЗ этого
   сюжета, поверх них — уже 3. Система (.system-overlay) — отдельный,
   несвязанный с графом slot (не участвует в этом стекинге, см. isSystemOpen
   ниже и её собственное исключение из общего ✕↔↩-морфинга).

   ⚠️ С 02.11.2026 (перенос планшета, шаг 3) — ИСТОРИЯ ЗАПИСЕЙ, а не только
   счёт слоёв. Раньше союзник заменял персонажа в том же слое без шага назад
   («персонаж → союзник → назад» уводило на карту). Теперь каждое открытие
   записи (map.js → noteRecord) ложится в стопку screens: {id, layer, opts}.
   «Назад»: если под верхней записью лежит запись ТОГО ЖЕ слоя — она
   открывается снова (restorer из map.js, без перелёта камеры); иначе
   закрывается верхний слой, и виден тот, что лежал под ним. Закрытие слоя
   (событие layer-closed из closeCharacter/closeStory/closePhenom/closeSystem)
   сразу снимает его записи. Глубина = временные слои (игра, обучение, статья)
   + записи стопки; по ней, как и раньше, — History API, фокус и ✕/↩.
   Временные слои (Flappy, обучение, статья в модале) — по-прежнему по DOM.
   ============================================================ */
import { closeModal, isArticleOpen } from './modal.js?v=309';
import { resetSystemSelection, closeSystem, isSystemOpen, isSystemLoreOpen, showSystemMap, getOpenSystem, isSystemNodesOpen, setSystemNodesOpen } from './system-view.js?v=309';
import { closePhenom, isPhenomOpen } from './phenom.js?v=309';
import { closeStory, isStoryOpen } from './stories.js?v=309';
import { closeCharacter, isCharacterOpen } from './characters.js?v=309';
import { closeTour, isTourOpen } from './tour.js?v=309';
import { isViewerOpen, closeViewer } from './viewer.js?v=309';
import { isPostsReaderOpen, postsReaderDepth, postsReaderBack } from './posts-reader.js?v=309';
import { planshetDepth, planshetBack } from './planshet.js?v=309';
import { wakePanel } from './panel-idle.js?v=309';

/* Мини-игра (js/flappy.js, v=195) — модуль грузится только по нажатию, поэтому
   отсюда его не импортируем: смотрим на класс слоя, закрываем событием. */
const flappyEl = document.getElementById('flappyOverlay');
const isFlappyOpen = () => flappyEl.classList.contains('open');
const closeFlappy = () => flappyEl.dispatchEvent(new Event('flappy-close'));

/* Слои записей снизу вверх (z-index: система 200 < точка 250 < верхний слой
   точки 251 < персонаж 252). Своя карта точки (Феном) — ВКЛАДКА окна, а не
   уровень (игрок, 24.09.2026: «панель одна и та же, возврат тут не нужен»). */
const LAYERS = [
  {key: 'system', isOpen: isSystemOpen, close: closeSystem},
  {key: 'phenom', isOpen: isPhenomOpen, close: closePhenom},
  {key: 'story', isOpen: isStoryOpen, close: closeStory},
  {key: 'char', isOpen: isCharacterOpen, close: closeCharacter},
];
const rankOf = key => LAYERS.findIndex(l => l.key === key);
const layerOf = key => LAYERS[rankOf(key)];

let screens = [];
let restorer = null;
/* map.js: как открыть запись снова (без перелёта камеры). Вернуть false — не вышло. */
export function setRestorer(fn) { restorer = fn; }

/* Запись открыта в слое layer. Та же запись в том же слое сверху — не новый шаг
   (повторное открытие, восстановление при «назад»), только вкладка. */
export function noteRecord(id, layer, opts) {
  const rank = rankOf(layer);
  if (rank < 0 || !id) return;
  let at = screens.length;
  while (at > 0 && rankOf(screens[at - 1].layer) > rank) at--;
  const prev = screens[at - 1];
  if (prev && prev.layer === layer && (prev.id === id || !prev.id)) {
    prev.id = id; prev.opts = opts || {};
  } else {
    screens.splice(at, 0, {id, layer, opts: opts || {}});
  }
  scheduleSync();
}

// Слой закрыт — его записей больше нет (синхронно: «закрыть и тут же открыть
// другое» в одном клике не должно оставить старые записи под новыми).
document.addEventListener('reader-change', () => scheduleSync());
document.addEventListener('viewer-change', () => scheduleSync());
/* Планшет («Ноды», js/planshet.js, с 02.11.2026 — прямо в карте): шторка разделов, поиск, своя
   карточка/новость — свои шаги «назад». Он ниже окон карты: закрывается, когда их уже нет. */
document.addEventListener('planshet-change', () => scheduleSync());
document.addEventListener('system-change', () => scheduleSync());
document.addEventListener('layer-closed', (e) => {
  screens = screens.filter(s => s.layer !== e.detail);
  scheduleSync();
});

/* Стопка ↔ DOM: записи закрытых слоёв долой; открытый слой без записи (система
   с подписи на карте, окно, открытое в обход map.js) — запись-заглушка. */
function syncScreens() {
  screens = screens.filter(s => layerOf(s.layer).isOpen());
  LAYERS.forEach((layer, rank) => {
    if (!layer.isOpen() || screens.some(s => s.layer === layer.key)) return;
    const sys = layer.key === 'system' ? getOpenSystem() : null;
    let at = screens.length;
    while (at > 0 && rankOf(screens[at - 1].layer) > rank) at--;
    screens.splice(at, 0, {id: sys ? 'system:' + sys.slug : null, layer: layer.key, opts: {}});
  });
}

function transientDepth() {
  let d = 0;
  // Просмотр картинки (js/viewer.js, 02.11.2026) — самый верхний: «назад» закрывает сначала его.
  if (isViewerOpen()) d++;
  if (isFlappyOpen()) d++;
  // Читалка комикса внутри игры — свой уровень: «назад» закрывает сначала её
  // (flappy.js сам решает, что закрыть по flappy-close), v=200.
  if (isFlappyOpen() && flappyEl.classList.contains('comic-open')) d++;
  // Обучение (js/tour.js, v=155) — самый верхний слой: «назад» и Esc
  // закрывают сначала его, а не окно, которое тур открыл под собой.
  if (isTourOpen()) d++;
  if (isArticleOpen()) d++;
  d += postsReaderDepth();
  return d;
}

function depth() {
  syncScreens();
  return transientDepth() + (getOpenSystem()?.selectedBody ? 1 : 0) + screens.length + (isSystemOpen() && isSystemNodesOpen() ? 1 : 0) + planshetDepth();
}

/* Закрывает ровно один верхний слой. Порядок — по фактическому z-index
   (см. грабли №7 и .story-overlay { z-index: 251 } в css/styles.css):
   модал (300) выше сюжета (251), сюжет выше локации/Фенома (250). Система
   (200) — отдельный случай: она не стекуется с сюжетом/локацией (это два
   независимых входа с самой карты галактики), но её ЛОР-статья тоже идёт
   через тот же #modalBackdrop — поэтому проверяем её ПЕРВОЙ и целиком
   делегируем её же собственной логике (showSystemMap/closeSystem), а не
   голому closeModal(): у системы двух вкладок есть свой class-based
   "активный таб", который обновляет только showSystemMap(), и просто
   закрыть модал в обход неё оставило бы "Контролирующую расу" подсвеченной
   поверх уже закрытой статьи. */
/* ⚠️ С 17.09.2026 поверх системы открывается и окно сюжета (вкладка/маркер
   внутри системы), поэтому система больше не проверяется первой — только её
   статья расы (isSystemLoreOpen), а сама система закрывается последней, как
   самый нижний слой. */
/* true — что-то закрыли (ночной аудит, п.10: popstate засчитывается в popstateCloses только тогда). nav-close — карте:
   «назад» игрока, отложенное открытие окна после перелёта камеры отменяется (js/map.js). */
function closeTop() {
  document.dispatchEvent(new Event('nav-close'));
  if (window.__planshetClosePicker?.()) return true;   // список фильтра планшета (planshet/picker.js), v=259
  if (closeViewer()) return true;
  if (isFlappyOpen()) { closeFlappy(); return true; }
  if (isTourOpen()) { closeTour(); return true; }
  if (isArticleOpen()) { if (isSystemLoreOpen()) showSystemMap(); else closeModal(); return true; }
  syncScreens();
  const top = screens[screens.length - 1];
  if (!top || top.layer === 'system') {
    if (document.getElementById('planshetBrand')?.getAttribute('aria-expanded') === 'true') return !!planshetBack();
    if (postsReaderBack()) return true;
    if (planshetDepth() > 0) return !!planshetBack();
    if (isSystemNodesOpen()) { setSystemNodesOpen(false); return true; }
    if (resetSystemSelection()) return true;
    if (!top) return false;
  }
  const prev = screens[screens.length - 2];
  // Под верхней записью — другая запись того же слоя: открыть её снова.
  if (prev && prev.layer === top.layer && prev.id && restorer) {
    screens.pop();
    if (restorer(prev) !== false) { scheduleSync(); return true; }
    screens.push(top);
  }
  layerOf(top.layer).close();
  return true;
}

// Закрыть верхний слой снаружи (v=241: переход к соседней записи из «найдено в тексте» — вбок, а не стопкой).
export const closeTopLayer = () => closeTop();

// --- ESC на компьютере (в т.ч. Telegram Desktop — это обычная веб-страница) ---
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && depth() > 0) closeTop();
});

// --- Telegram Mini App: кнопка BackButton в шапке (Bot API 6.1+) ---
/* Только настоящий Telegram с BackButton (Bot API 6.1+): вне Telegram (platform
   unknown) и в старом клиенте скрипт на каждое show/hide пишет предупреждение
   в консоль (v=202). */
const tgRaw = window.Telegram && window.Telegram.WebApp;
const tg = tgRaw && tgRaw.platform !== 'unknown' && tgRaw.isVersionAtLeast && tgRaw.isVersionAtLeast('6.1') ? tgRaw : null;
if (tg && tg.BackButton) {
  tg.BackButton.onClick(closeTop);
}

/* --- History API: кнопка/жест "назад" обычного браузера ---
   Три счётчика (не флаги!) разводят ситуации, которые иначе путаются:
   - popstateCloses — сколько записей браузер съел САМ (игрок нажал "назад", мы
     в ответ закрыли слой): эти шаги отматывать ещё раз не нужно;
   - ownTraversals — сколько НАШИХ history.go() ещё не отозвались popstate:
     такой popstate не должен закрывать лишний слой поверх;
   - pushedByUs — сколько записей добавили мы: больше этого числа отматывать
     нельзя ни при каких обстоятельствах, иначе уйдём из приложения наружу.

   ⚠️ Именно счётчики, а не булевы флаги (15.09.2026). Флаг "пришли из
   popstate" умел посчитать ровно один шаг, а sync() отложен до кадра (см.
   ниже) — и если игрок жмёт "назад" быстро или вкладка ушла в фон (там
   requestAnimationFrame тормозится до ~1 раза в секунду!), в один sync()
   схлопывается СРАЗУ НЕСКОЛЬКО popstate. Флаг списывал один шаг, остальные
   код считал "закрытыми крестиком" и честно отматывал ещё раз — то есть
   отматывал вдвое больше, чем нужно. Со счётчиком результат не зависит от
   того, сколько событий попало в одну пачку. */
let popstateCloses = 0;
let ownTraversals = 0;
let pushedByUs = 0;
let lastDepth = 0;

/* Страж: одна лишняя запись в history поверх той, с которой игрок пришёл.

   Зачем (баг, найденный игроком 15.09.2026): "Справочник -> Карта (Феном) ->
   ✕" выкидывало из мини-приложения наружу, на стартовую страницу браузера.
   Корневая причина — в sync() ниже (там же и настоящее исправление), но
   ЛЮБОЙ будущий рассинхрон нашего счётчика с реальной историей браузера
   привёл бы к тому же самому: лишний history.back() — и игрок вылетел из
   карты. Страж делает эту ошибку безобидной: назад уводит на нашу же
   страницу, а не из неё.

   ⚠️ В popstate ниже страж ВОССТАНАВЛИВАЕТСЯ, то есть "назад" из карты не
   выводит вообще никогда (по просьбе игрока). Для Telegram Mini App это
   правильно: приложение закрывается своими средствами Telegram, а не
   браузерной историей. Вне Telegram (обычная ссылка) побочный эффект в том,
   что кнопкой "назад" нельзя уйти на страницу, с которой пришёл — если это
   когда-нибудь окажется неудобным, достаточно убрать re-push в popstate,
   и страж станет одноразовым (гасит один случайный "назад" и пропускает
   следующий). */
history.pushState({guard: true}, '');

window.addEventListener('popstate', () => {
  if (ownTraversals > 0) { ownTraversals--; return; }
  if (depth() > 0) {
    // Ничего не закрылось (шторка как раз сворачивается) — запись браузер всё равно съел: она больше не наша.
    if (closeTop()) popstateCloses++;
    else pushedByUs = Math.max(0, pushedByUs - 1);
    return;
  }
  // Открыто ничего нет, а "назад" всё равно пришёл — значит съеден страж
  // (или наш счётчик всё-таки разошёлся). Ставим страж обратно. Это «назад» игрока — карте nav-close: окно,
  // отложенное до конца перелёта камеры, не открывается (облачная перепроверка 03.11, п.3; до v=248 не слали).
  document.dispatchEvent(new Event('nav-close'));
  history.pushState({guard: true}, '');
});

/* Те же шаги, что у Esc и Telegram BackButton. */
['systemBack', 'charToolbarClose', 'phenomClose', 'storyClose', 'readerCloseBtn'].forEach(id => {
  document.getElementById(id).addEventListener('click', closeTop);
});

/* ✕ превращается в ↩, когда клик по ней реально вернёт к чему-то (глубина
   после клика останется > 0), а не отправит сразу на голую карту — так
   видно разницу между "закрыть совсем" и "подняться на уровень выше" без
   двух отдельных кнопок в ряду (была отдельная .toolbar-back-btn, убрана
   13.09.2026 — с ней ✕ и ↩ ВСЕГДА делали одно и то же, что и подсветил
   игрок: раз показывать ↩ только там, где закрытие не опустошает всё до
   карты, то это ровно то же условие, при котором ✕ и так уже вела бы туда
   же — тождественно морфить одну кнопку вместо второй хуже видимой). */
const morphButtons = ['charToolbarClose', 'phenomClose', 'storyClose']
  .map(id => document.getElementById(id));

/* Фокус (v=202, аудит 04.10.2026): открылся слой — фокус на его ✕, закрылся —
   обратно туда, где был (кнопка, которой открывали). Раньше после ✕ фокус
   падал на body, а Tab ходил по кнопкам карты под окном. Верхний слой — тот
   же порядок, что в closeTop(). */
const visibleBtn = el => el && el.offsetParent !== null ? el : null;
function topCloseButton() {
  if (isFlappyOpen()) return flappyEl.querySelector('.flappy-close');
  if (isTourOpen()) return visibleBtn(document.querySelector('#tourOverlay button'));
  if (isArticleOpen()) return visibleBtn(document.getElementById('systemBack')) || visibleBtn(document.getElementById('modalClose'));
  if (isCharacterOpen()) return document.getElementById('charToolbarClose');
  if (isStoryOpen()) return document.getElementById('storyClose');
  if (isPhenomOpen()) return document.getElementById('phenomClose');
  if (isSystemOpen()) {
    if (planshetDepth() > 0 || isSystemNodesOpen() || isPostsReaderOpen()) return null;
    return document.getElementById('systemBack');
  }
  return null;
}
const focusStack = [];
function syncFocus(d) {
  if (d > lastDepth) {
    for (let i = lastDepth; i < d; i++) focusStack.push(document.activeElement);
    const btn = topCloseButton();
    if (btn && btn !== document.activeElement) { try { btn.focus({preventScroll: true}); } catch (e) {} }
  } else if (d < lastDepth) {
    let back = null;
    for (let i = d; i < lastDepth && focusStack.length; i++) back = focusStack.pop();
    if (back && back.isConnected && back !== document.body && back.offsetParent !== null) {
      try { back.focus({preventScroll: true}); } catch (e) {}
    }
  }
}

const X_SVG = '<svg class="ui-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const BACK_SVG = '<svg class="ui-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
function sync() {
  const d = depth();
  syncFocus(d);
  if (d < lastDepth) {
    wakePanel(topCloseButton() || document.querySelector('.posts-reader-overlay.open .reader-header') ||
      document.getElementById('svgWidget'));
  }
  if (tg && tg.BackButton) { d > 0 ? tg.BackButton.show() : tg.BackButton.hide(); }
  const sysBack = document.getElementById('systemBack');
  sysBack.innerHTML = d > 1 ? BACK_SVG : '<svg class="ui-x" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
  sysBack.setAttribute('aria-label', d > 1 ? 'Назад' : 'К галактике');
  const goesBack = d > 1;
  morphButtons.forEach(btn => {
    // v=256: значки линией (общий набор), а не буквы шрифта.
    btn.innerHTML = goesBack ? BACK_SVG : X_SVG;
    btn.setAttribute('aria-label', goesBack ? 'Назад' : 'Закрыть');
  });
  /* Глубина может прыгнуть БОЛЬШЕ чем на 1 за один sync() — например, ✕ в
     окне персонажа поверх сюжета поверх локации закрывает всё разом. Раньше
     тут была ровно одна pushState на рост и ровно один history.back() на
     падение, независимо от величины прыжка, — отсюда и разъезжался счёт.
     Теперь записей добавляется/снимается СТОЛЬКО ЖЕ, на сколько изменилась
     глубина, и не больше, чем мы сами когда-то добавили (pushedByUs). */
  if (d > lastDepth) {
    for (let i = lastDepth; i < d; i++) { history.pushState({appDepth: i + 1}, ''); pushedByUs++; }
  } else if (d < lastDepth) {
    let steps = lastDepth - d;
    // Сколько-то из этих шагов браузер уже прошёл сам (игрок нажал "назад",
    // мы закрыли слой в ответ) — их отматывать ещё раз нельзя.
    const already = Math.min(popstateCloses, steps);
    pushedByUs = Math.max(0, pushedByUs - already);
    steps -= already;
    // Остальное закрыли крестиком/фоном/ESC/кнопкой Telegram — подчищаем за
    // собой записи сами, иначе следующий реальный "назад" откатывал бы на
    // состояние, где слой уже и так закрыт (лишние нажатия). Но НЕ больше,
    // чем сами добавили: это последняя преграда между багом и вылетом из
    // приложения наружу.
    steps = Math.min(steps, pushedByUs);
    if (steps > 0) {
      pushedByUs -= steps;
      ownTraversals++;
      history.go(-steps); // один go(-n) = один popstate, сколько бы ни было шагов
    }
  }
  popstateCloses = 0;
  lastDepth = d;
}

/* ⚠️ sync() откладывается до следующего кадра, а не зовётся на каждую
   мутацию (15.09.2026, тот же баг про вылет из приложения).

   Причина: MutationObserver батчит только то, что случилось в ОДНОМ
   микрозадачном чекпоинте. А переходы-замены вида "закрыть статью и открыть
   вместо неё окно локации" (тогда — половинка «Карта» в справочнике, убрана
   24.09.2026: closeModal(), затем асинхронный переход с await внутри)
   раскладываются на ДВЕ разные
   задачи — и observer честно срабатывал дважды: сначала видел глубину 0 и
   звал history.back(), потом видел глубину 1 и звал pushState(). Между этими
   двумя вызовами болтался ещё не выполненный traversal от back(), и итоговый
   индекс в истории переставал соответствовать нашему счётчику: следующий ✕
   уводил на одну запись дальше, чем нужно, то есть ВОН ИЗ КАРТЫ.

   Отложив на кадр, мы видим такую замену как то, чем она и является: глубина
   была 1 и осталась 1, историю трогать вообще не нужно. */
let syncScheduled = false;
function scheduleSync() {
  if (syncScheduled) return;
  syncScheduled = true;
  requestAnimationFrame(() => { syncScheduled = false; sync(); });
}

// Слои открываются/закрываются из четырёх разных модулей (modal/system-view/
// phenom/stories) — вместо того, чтобы дёргать sync() из каждого из них,
// смотрим на сам DOM: один MutationObserver разом на все четыре оверлея.
// Несколько .observe() на ОДНОМ экземпляре батчатся в один вызов колбэка —
// поэтому "закрыли одно и тут же открыли другое за один синхронный клик"
// даёт один sync(), а не два, и если итоговая глубина не изменилась —
// история вообще не трогается.
const observer = new MutationObserver(scheduleSync);
['modalBackdrop', 'systemOverlay', 'phenomOverlay', 'storyOverlay', 'charOverlay', 'tourOverlay', 'flappyOverlay', 'postsReaderOverlay'].forEach(id => {
  observer.observe(document.getElementById(id), { attributes: true, attributeFilter: ['class'] });
});

/* Нажатая вкладка/режим — не только цветом (v=202, доступность): экранный
   диктор читает aria-pressed. Кнопки статичные, следим за их классом. */
const pressedObserver = new MutationObserver(list => list.forEach(m => {
  m.target.setAttribute('aria-pressed', m.target.classList.contains('active') ? 'true' : 'false');
}));
document.querySelectorAll('.tabbar-btn, .view-switch-btn').forEach(btn => {
  btn.setAttribute('aria-pressed', btn.classList.contains('active') ? 'true' : 'false');
  pressedObserver.observe(btn, {attributes: true, attributeFilter: ['class']});
});
