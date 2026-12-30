import objects from './planet-records.js?v=336';
import { kind as bodyKind } from './planet-view.js?v=336';
/* ============================================================
   Загрузка и инициализация карты галактики
   ============================================================ */
import { createPanZoom, prefersReducedMotion } from './panzoom.js?v=336';
import { closeModal } from './modal.js?v=336';
import { openSystem, slugify, closeSystem, isSystemOpen, getOpenSystem, setSystemDecorator, setSystemTabs, setSystemPickHandler, trySystemPick, isSystemPicking, getSystemViewMode, setSystemViewMode, isSystemNodesOpen, setSystemNodesOpen, setSystem3DMarkersProvider, setSystemLabelsHidden, areSystemLabelsHidden, selectSystemMarker, setSystemDefaultModeProvider, getLastSystemName } from './system-view.js?v=336';
import { currentWorldId, openWorldWindow, setSubmapCharacters, closePhenom, isPhenomOpen, setSubmapPickHandler, openSubmapView, focusSubmap, focusSubmapChar, setSubmapRecordHandler } from './phenom.js?v=336';
import { initEditor, isEditMode, showEditorList, canEdit, showNodeEditor, applyPendingEdits, showPendingToast } from './editor.js?v=336';
import { openStory, setCharacterNavigator, closeStory, isStoryOpen } from './stories.js?v=336';
import { openCharacter, closeCharacter } from './characters.js?v=336';
import { buildNodes, layoutNodes, layoutGraphView, layoutSubtree, siblingLinks, WIDE_ASPECT } from './graph.js?v=336';
import { markerEl } from './node-window.js?v=336';
import { registerTourHooks, startTour, tourSeen } from './tour.js?v=336';
import { hideSplash } from './splash.js?v=336';
import { fetchT, showLoadError } from './net.js?v=336';
import { noteRecord, setRestorer } from './navigation.js?v=336';
import { buildRecords, resolveAddress } from './records.js?v=336';
import { setRegistry, setRecordOpener, openRecord, getRegistry } from './open-record.js?v=336';
import { decodeAddress } from './address.js?v=336';
import { findInRecord } from './find-in-text.js?v=336';
import { setPlanshetPlayer, showPlanshet, isPlanshetShown, planshetSurface, togglePlanshetMenu, openPlanshetSearch, setPlanshetData, warmPlanshet, isPlanshetSectionOpen, togglePlanshetSection } from './planshet.js?v=336';
import { REF_ARTICLES } from './articles.js?v=336';
import { LOCAL_ARTICLES } from './reader.js?v=336';
import { hasReaderSession, openPostsReader, isPostsReaderOpen, closePostsReader } from './posts-reader.js?v=336';

setPlanshetPlayer({hasPosts: hasReaderSession, onPosts: openPostsReader, hasEditor: isEditMode, onEditor: showEditorList});

const SVG_PATH = 'map.svg';

/* Точки на карте (маркеры фракций/персонажей и т.п.) больше не зашиты в коде —
   они грузятся из markers.json, лежащего рядом с этим index.html. См. renderMarkers() ниже. */

let calibMode = false;
const calibPanel = document.getElementById('calibPanel');

/* Выбор места тапом для редактора (js/editor.js). Пока задан — следующий тап
   по карте (или по маркеру) отдаёт координаты сюда, а не открывает окно. */
let mapPickHandler = null;
function finishMapPick(p) {
  const handler = mapPickHandler;
  mapPickHandler = null;
  handler(p);
}

(async function(){
  const container = document.getElementById('svgWidget');
  // Эти данные не зависят от SVG. Пока приходит и разбирается карта, получаем
  // обе части графа и справочники. Как и прежде, ждём все четыре до раскладки.
  const namesPromise = loadSystemNames();
  const manifestPromise = loadReadySystems();
  const worldPromise = loadJsonList('world.json');
  const charactersPromise = loadJsonList('characters.json');
  /* v=200 (аудит 04.10.2026): раньше статус не проверялся — страница ошибки
     GitHub (404/5xx) вставлялась в карту как есть, а querySelector('svg')
     находил иконку панели (#labelsToggle) и цеплял карту к ней; сетевой сбой
     стирал всю панель через innerHTML. Теперь — только настоящий SVG первым
     элементом, иначе плашка «Повторить», панель и «?» на месте.
     Таймаута у map.svg нет сознательно: 2.5 МБ на медленной сети честно
     качаются дольше любого разумного порога. */
  let svgText = '';
  try {
    const resp = await fetch(SVG_PATH, {cache:'no-cache'});
    if (resp.status >= 400) throw new Error('HTTP ' + resp.status);
    svgText = await resp.text();
  } catch (err) {
    svgText = '';
  }
  if (/<svg[\s>]/i.test(svgText.slice(0, 4000))) container.insertAdjacentHTML('afterbegin', svgText);
  const svg = container.firstElementChild && container.firstElementChild.tagName.toLowerCase() === 'svg'
    ? container.firstElementChild : null;
  if (!svg) {
    showLoadError('Карта не загрузилась — проверь соединение.');
    hideSplash();
    return;
  }
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Карта галактики');

  /* Режим "Графика" (15.09.2026) — та же карта, что и "Карта", только со
     скрытой политической раскраской StellarMaps (заливка территорий фракций,
     их светящийся контур, пунктирные линии секторов внутри, названия фракций
     крупным шрифтом) — оставлены звёздный/туманный фон, гиперлейны (тонкие
     белые линии между системами) и обычные названия систем. Идея игрока: тот
     же экспорт карты, но "как декоративная картинка", без политической
     раскраски поверх.

     Помечаем элементы ОДИН РАЗ здесь, классом `.map-political` — дальше это
     просто display:none по классу в CSS при переключении режима (см.
     `.graphics-mode` в css/styles.css), как и `.labels-minimal`/`.panning`.
     Экспорт StellarMaps каждый раз даёт РАЗНЫЙ набор фракций/территорий —
     метить нужно по СТРУКТУРЕ SVG, а не по конкретным id/цветам.

     Как отличить "территорию" от прочей графики — по факту проверено на
     реальном экспорте (см. историю сессии): у каждой территории в файле
     ровно ОДИН И ТОТ ЖЕ набор из 2-3 <path>, повторяющий её цвет:
       - заливка территории — `fill="<цвет>"`, filter пуст или отсутствует;
       - светящийся контур — тот же цвет в `stroke`, `fill="none"`,
         `filter="url(#fade)"` (те самые 82 blur-фильтра, грабли №18);
       - пунктирные линии секторов ВНУТРИ территории — `stroke-dasharray="3 3"`
         (в нашем map.svg — уже разложенные на штрихи, с `data-sector`, см.
         tools/trim-sector-dashes.py).
     Гиперлейны (тонкая белая линия, `filter=""`, но `fill="none"` — сплошной
     штрих без цвета) под эти условия не попадают и остаются нетронутыми, как
     и подписи систем (Tahoma) — эта функция трогает только `<path>`.

     ⚠️ Проверено на реальных данных: ровно 29 подписей шрифтом Impact
     (названия фракций) и ровно 29 территорий с этим набором path — числа
     совпали один в один, это и есть подтверждение, что признак верный, а не
     захватывает что-то postороннее. Точечные цветные иконки-"метки
     принадлежности" поверх отдельных звёзд (мелкие `<use>` с цветом фракции)
     этой функцией НЕ трогаются — игрок просил убрать границы и названия,
     про эти точки речи не было; если понадобится — расширить набор классов
     тут же. */
  function classifyPoliticalOverlay() {
    svg.querySelectorAll('path').forEach(p => {
      const filter = p.getAttribute('filter');
      const fill = p.getAttribute('fill');
      const isBorderGlow = (filter || '').includes('fade');
      // Пунктир секторов после tools/trim-sector-dashes.py — сплошные линии
      // из готовых штрихов, без stroke-dasharray, с меткой data-sector.
      const isSectorDash = p.getAttribute('stroke-dasharray') === '3 3' || p.hasAttribute('data-sector');
      const isSolidFill = (filter === '' || filter === null)
        && fill && fill !== 'none' && fill !== 'rgba(0,0,0,0.5)';
      if (isBorderGlow || isSectorDash || isSolidFill) p.classList.add('map-political');
      // Заливка территории (5% цвета) и размытое свечение границы — то, что
      // запекается в картинки (см. buildPoliticalBake ниже). Признак тот же,
      // что в tools/bake-political.html — менять вместе.
      if (isBorderGlow || p.getAttribute('fill-opacity') === '0.05') p.classList.add('map-political-baked');
    });
  }
  classifyPoliticalOverlay();

  // Слой детализации (syncDetailLevel ниже) заводится только после загрузки
  // графа, а кадр меняется уже сейчас — стартовым кадром (fitStartFrame).
  // Без этого флага onViewBox полез бы в ещё не объявленные переменные.
  let detailReady = false;
  // То же для подписей систем по читаемости (syncLabelLod ниже).
  let labelLodReady = false;
  const panLayer = document.createElementNS(svg.namespaceURI, 'g');
  panLayer.id = 'mapPanLayer';
  const pz = createPanZoom(svg, {
    // Сдвиг группы выгоден, только когда видны мелкие названия. На общем
    // плане, в «Нодах» и с сокращёнными надписями оставляем обычный viewBox.
    getPanLayer: () => panLayer.parentNode && !labelsFar && viewMode !== 'nodes'
      && !svg.classList.contains('nodes-mode')
      ? panLayer : null,
    zoomOutLimit: 1,     // нельзя отдалиться дальше исходного вида карты — П.2
    /* Доля исходной ширины, ближе которой не подпускаем. Было 0.02 — это ~12
       единиц в кадре, при которых одна звезда занимала весь экран: смотреть
       там нечего (растр давно превратился в кашу), а поверхности отрисовки
       раздуваются до десятков тысяч пикселей, см. грабли №17-18.
       0.07 — это ~41 единица, то есть вдвое ближе, чем FOCUS_WIDTH (80), на
       который камера встаёт сама при клике по маркеру. Ближе этого уже
       незачем, а предел ОБЯЗАН оставаться меньше FOCUS_WIDTH — иначе
       focusOn() начнёт упираться в него и перестанет долетать куда надо. */
    zoomInLimit: 0.07,
    boundsPad: 0.2,      // запас побольше, чтобы можно было докрутить камеру до самых крайних систем
    // Уровень детализации: мелкие маркеры появляются только на близком кадре,
    // см. syncDetailLevel ниже. Вызывается каждый кадр жеста — там дёшево.
    onViewBox: (vb) => {
      if (detailReady) syncDetailLevel(vb);
      if (labelLodReady) syncLabelLod(vb);
    },
    // Границы — по тому, что реально видно на экране, а не по квадрату кадра
    // (см. clampVisible в panzoom.js): на вытянутом телефоне иначе можно было
    // увести камеру так, что полэкрана занимала маска.
    clampVisible: true,
    // Промахи мимо маркера (panzoom.js): мишень рядом / приближение. При
    // выборе места и калибровке тап по пустому месту — само действие.
    tapAssist: () => !mapPickHandler && !calibMode,
    onClick: (p) => {
      if (mapPickHandler) { finishMapPick(p); return; }
      if (calibMode) showCalib(p.x, p.y);
    }
  });

  /* Стартовый кадр — под форму экрана, а не квадрат (24.09.2026).

     viewBox карты квадратный, а `meet` вписывает его по КОРОТКОЙ стороне
     экрана. На телефоне это ширина: на 414×896 карта занимала 46% экрана,
     остальное — маска сверху и снизу, а маркеры были вдвое мельче, чем на
     компьютере при том же кадре (замер, см. CLAUDE.md, «Стартовый кадр»).

     Теперь кадр при открытии подбирается так, чтобы карта заняла экран
     целиком по длинной стороне: на телефоне видна середина галактики на всю
     высоту, края — прокруткой. Отдалиться до всей галактики разом можно
     по-прежнему (zoomOutLimit не менялся) — это уже выбор игрока, а не то,
     что он видит первым.
     На квадратном экране кадр не меняется вовсе, на широком мониторе —
     немного (срезается край по высоте вместо полос по бокам). */
  (function fitStartFrame() {
    const core = pz.getInitialViewBox();
    const W = container.clientWidth, H = container.clientHeight;
    if (!W || !H) return;
    const w = core.w * Math.min(W, H) / Math.max(W, H);
    pz.focusOn(core.x + core.w / 2, core.y + core.h / 2, w, 0);
  })();

  // Замер кадра на живом устройстве — только с ?fps=1 в адресе (js/fps.js).
  if (new URLSearchParams(location.search).has('fps')) {
    import('./fps.js?v=336').then(m => m.startFpsMeter(svg)).catch(() => {});
  }

  /* Декоративный "космос" для маски — вместо плоской заливки одним цветом.
     Чисто визуальное украшение по краям: это фон, а не игровые данные —
     никаких новых систем тут нет, и ничего на нём не кликабельно (в отличие
     от настоящих точек в markers.json).

     Звёзды — тайлящийся SVG-паттерн (мелкий тайл, повтор незаметен, т.к.
     сами точки маленькие и однородные). Туман — НАОБОРОТ, без тайлинга:
     несколько (см. NEBULA_COLORS) больших уникальных мягких пятен разных
     цветов, раскиданных по всей реально видимой области — тайл с туманом
     выглядел как повторяющиеся кляксы. Каждое пятно — круг, залитый СВОИМ
     радиальным градиентом (от цвета в центре к прозрачному по краю); почему
     именно так, а не через feGaussianBlur и не одним общим градиентом на всю
     маску — подробно расписано ниже, у самого кода пятен. Все пятна лежат в
     одной group с clip-path по прямоугольникам маски, чтобы не наезжать на
     настоящую карту. */
  function buildCosmosDecoration(svgEl, frames, core) {
    const NS = 'http://www.w3.org/2000/svg';
    let defs = svgEl.querySelector('defs');
    if (!defs) {
      defs = document.createElementNS(NS, 'defs');
      svgEl.insertBefore(defs, svgEl.firstChild);
    }

    // --- звёзды: небольшой тайлящийся паттерн ---
    const TILE = 90;
    const starPattern = document.createElementNS(NS, 'pattern');
    starPattern.setAttribute('id', 'cosmosStars');
    starPattern.setAttribute('width', TILE);
    starPattern.setAttribute('height', TILE);
    starPattern.setAttribute('patternUnits', 'userSpaceOnUse');

    const bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('width', TILE);
    bg.setAttribute('height', TILE);
    bg.setAttribute('fill', '#0b0b10'); // тот же тон, что и фон виджета — база под звёздами
    starPattern.appendChild(bg);

    for (let i = 0; i < 26; i++) {
      const star = document.createElementNS(NS, 'circle');
      star.setAttribute('cx', (Math.random() * TILE).toFixed(1));
      star.setAttribute('cy', (Math.random() * TILE).toFixed(1));
      star.setAttribute('r', (0.15 + Math.random() * 0.45).toFixed(2));
      star.setAttribute('fill', Math.random() < 0.15 ? '#bcd4ff' : '#ffffff');
      star.setAttribute('opacity', (0.15 + Math.random() * 0.5).toFixed(2));
      starPattern.appendChild(star);
    }
    defs.appendChild(starPattern);

    // --- туман: несколько крупных мягких пятен, обрезанных по рамкам маски ---
    // clip-path по тем же 4 прямоугольникам, что и сама маска — не даёт пятнам
    // наехать на настоящую карту (ядро), при этом сами пятна рисуются как единые
    // фигуры, а не по кускам на каждую рамку (это и давало швы в версии с градиентом).
    const clipPath = document.createElementNS(NS, 'clipPath');
    clipPath.setAttribute('id', 'cosmosMaskClip');
    frames.forEach(f => {
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', f.x);
      r.setAttribute('y', f.y);
      r.setAttribute('width', f.w);
      r.setAttribute('height', f.h);
      clipPath.appendChild(r);
    });
    defs.appendChild(clipPath);

    /* Мягкость пятна даёт радиальный градиент в самой заливке, а НЕ
       feGaussianBlur, как было раньше.

       Почему убрали фильтр: SVG-фильтр заставляет браузер завести отдельную
       офскрин-поверхность размером с область фильтра. У группы тумана bbox
       ~1100 единиц, при filter region 220% это 2432 единицы — на приближении
       до 80 единиц в кадре выходит ~25 000 пикселей, а на максимальном зуме
       больше миллиона, при типичном лимите текстуры 4096. Поверхность не
       выделяется, и движок рисует вместо неё чёрные прямоугольники поверх
       всей карты (воспроизводилось в Telegram Mini App при зуме).

       Градиент такой проблемы не имеет в принципе: это обычная заливка,
       никаких офскрин-буферов. Это НЕ тот градиент, что давал швы раньше —
       тогда один градиент с userSpaceOnUse растягивался по четырём отдельным
       прямоугольникам маски; здесь у каждого пятна свой градиент в границах
       собственного круга, стыковать нечего. */

    const NEBULA_COLORS = ['#000000', '#050507', '#0d0d12', '#020204']; // оттенки чёрного — едва заметные пятна чуть темнее/светлее фона
    // Область, где реально может оказаться пятно на экране — вокруг ядра карты
    // с запасом (примерно совпадает с тем, докуда можно допанорамить + чуть больше).
    const REACH_PAD = 0.3;
    const reach = {
      x0: core.x - core.w * REACH_PAD,
      x1: core.x + core.w * (1 + REACH_PAD),
      y0: core.y - core.h * REACH_PAD,
      y1: core.y + core.h * (1 + REACH_PAD),
    };
    const reachMinSide = Math.min(reach.x1 - reach.x0, reach.y1 - reach.y0);

    const nebulaGroup = document.createElementNS(NS, 'g');
    nebulaGroup.setAttribute('clip-path', 'url(#cosmosMaskClip)');
    NEBULA_COLORS.forEach((color, i) => {
      // Свой градиент на каждое пятно, в долях собственной рамки круга
      // (objectBoundingBox по умолчанию): в центре — цвет, к краю — прозрачно.
      const gradId = 'cosmosNebula' + i;
      const grad = document.createElementNS(NS, 'radialGradient');
      grad.setAttribute('id', gradId);
      const inner = document.createElementNS(NS, 'stop');
      inner.setAttribute('offset', '0%');
      inner.setAttribute('stop-color', color);
      inner.setAttribute('stop-opacity', (0.12 + Math.random() * 0.06).toFixed(2));
      const outer = document.createElementNS(NS, 'stop');
      outer.setAttribute('offset', '100%');
      outer.setAttribute('stop-color', color);
      outer.setAttribute('stop-opacity', '0');
      grad.appendChild(inner);
      grad.appendChild(outer);
      defs.appendChild(grad);

      const blob = document.createElementNS(NS, 'circle');
      blob.setAttribute('cx', (reach.x0 + Math.random() * (reach.x1 - reach.x0)).toFixed(1));
      blob.setAttribute('cy', (reach.y0 + Math.random() * (reach.y1 - reach.y0)).toFixed(1));
      // "Растянуть раза в 2 больше" по сравнению с первой версией — большие пятна на весь фон.
      blob.setAttribute('r', (reachMinSide * (0.18 + Math.random() * 0.12)).toFixed(1));
      blob.setAttribute('fill', `url(#${gradId})`);
      nebulaGroup.appendChild(blob);
    });

    return { starFill: 'url(#cosmosStars)', nebulaGroup };
  }

  /* --- Маска: скрывает служебные звёзды StellarMaps за пределами "ядра" карты ---
     Добавляется поверх исходного содержимого SVG (оно уже вставлено выше), но ниже
     наших собственных hotspot'ов/точек систем, которые добавляются следующим шагом. */
  (function addOuterMask(){
    const core = pz.getInitialViewBox();

    /* ПОДКРУТИТЬ РУКАМИ: насколько маска заходит ВНУТРЬ от края viewBox,
       в единицах SVG (та же система координат, что и у маркеров/калибровки).

       Для ВСЕХ четырёх сторон одинаково: больше число — маска съедает больше
       с этого края; меньше (вплоть до отрицательного) — открывает больше.
       (Раньше в этом комментарии было написано наоборот — неверно, проверено.)

       Значения привязаны к КОНКРЕТНОМУ экспорту карты: после нового экспорта
       из StellarMaps кадр смещается, и их надо пересчитывать заново. Способ,
       которым они подобраны сейчас, — не на глаз: берём координаты подписей,
       которые должны/не должны быть видны, и ставим границу в зазор между
       ними. Текущий кадр (viewBox -524 -370 588 588):
         верх   — прячем "Стебнар" (y=-356.7) и всё выше, оставляем
                  "?-UX95" (y=-352.1)  -> граница по y = -355.5
         низ    — прячем "Арром" (y=210.1), оставляем "?-UX151" (y=209.4)
                  -> граница по y = 209.6
         право  — ничего лишнего за краем нет, открыто до самого viewBox,
                  иначе срезало территорию гроксов (GX-03/GX-04 на x=35)
       ⚠️ Зазоры тут по 1.5-2 единицы, то есть примерно в половину высоты
       подписи — менять эти числа "на глазок" нельзя, сразу или обрежется
       нужное, или вылезет лишнее. */
    const MASK_ADJUST = {
      top: 14.0,
      bottom: 6.5,
      left: -2,
      right: 2,
    };

    // Небольшой нахлёст маски внутрь ядра карты — страхует от "шва":
    // отдельные подписи выровнены не строго по своей точке (text-anchor),
    // и край буквы иногда на пару единиц вылезает за расчётную границу.
    const OVERLAP = 2;

    const coreX0 = core.x + MASK_ADJUST.left + OVERLAP;
    const coreX1 = core.x + core.w - MASK_ADJUST.right - OVERLAP;
    const coreY0 = core.y + MASK_ADJUST.top + OVERLAP;
    const coreY1 = core.y + core.h - MASK_ADJUST.bottom - OVERLAP;

    /* Насколько прямоугольники маски вылезают за край карты. Раньше тут было
       core.w * 3 "с запасом на любой зум" — запас оказался бессмысленным и
       вредным: отдалиться дальше исходного вида нельзя (zoomOutLimit: 1), а
       увести камеру за край можно максимум на boundsPad = 0.2 ширины. То есть
       видимая область НИКОГДА не выходит за core ± 20%, и перекрывать больше
       просто нечего.
       Зато при приближении эти прямоугольники раздувались до десятков тысяч
       пикселей (4118 единиц -> ~42 000 px в кадре шириной 80 единиц, при
       лимите текстуры 4096) — вместе с фильтром тумана это и давало чёрные
       артефакты в Telegram. 0.5 ширины — всё ещё вдвое больше нужного. */
    const BIG = core.w * 0.5;
    const outX0 = core.x - BIG, outX1 = core.x + core.w + BIG;
    const outY0 = core.y - BIG, outY1 = core.y + core.h + BIG;

    // Небольшой нахлёст МЕЖДУ самими прямоугольниками маски (не путать с OVERLAP выше —
    // тот прячет край карты, этот убирает шов между top/bottom и left/right на стыке).
    // На сильном зуме даже субпиксельная погрешность на стыке двух фигур становится
    // заметной линией (антиалиасинг) — нахлёст в 2 единицы с запасом это гасит.
    const SEAM_FIX = 2;

    const frames = [
      { x: outX0, y: outY0, w: outX1 - outX0, h: coreY0 - outY0 },                              // сверху
      { x: outX0, y: coreY1, w: outX1 - outX0, h: outY1 - coreY1 },                              // снизу
      { x: outX0, y: coreY0 - SEAM_FIX, w: coreX0 - outX0, h: (coreY1 - coreY0) + SEAM_FIX*2 },  // слева
      { x: coreX1, y: coreY0 - SEAM_FIX, w: outX1 - coreX1, h: (coreY1 - coreY0) + SEAM_FIX*2 }, // справа
    ];

    // Узор из звёзд/тумана вместо плоского цвета (см. buildCosmosDecoration выше).
    const { starFill, nebulaGroup } = buildCosmosDecoration(svg, frames, core);
    frames.forEach(f => {
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', f.x);
      r.setAttribute('y', f.y);
      r.setAttribute('width', f.w);
      r.setAttribute('height', f.h);
      r.setAttribute('fill', starFill);
      svg.appendChild(r);
    });
    // Пятна тумана — ПОВЕРХ звёзд, одной группой с clip-path (см. buildCosmosDecoration).
    svg.appendChild(nebulaGroup);

    /* Подписи, оказавшиеся ЗА маской, до этого момента всё равно рисовались
       каждый кадр — маска просто закрашивала их сверху уже после отрисовки.
       А текст тут самая дорогая часть сцены: замер показал 28 мс на кадр при
       панораме, 14.8 мс если убрать ВСЕ подписи, и 22.1 мс если убрать только
       эти, за-кадровые. То есть бесплатные -21% к стоимости кадра: видимая
       картинка не меняется вообще, они и так были не видны.
       ⚠️ Именно display:none, а не visibility:hidden. Проверено замером:
       visibility даёт 27.1 мс против 28.0 исходных (почти ничего), потому что
       браузер всё равно делает раскладку глифов и просто не красит результат.
       display выкидывает элемент из дерева отрисовки целиком — 22.1 мс. */
    svg.querySelectorAll('text').forEach(t => {
      const x = parseFloat(t.getAttribute('x'));
      const y = parseFloat(t.getAttribute('y'));
      if (!isFinite(x) || !isFinite(y)) return; // координат нет — не рискуем, оставляем
      if (x < coreX0 || x > coreX1 || y < coreY0 || y > coreY1) t.style.display = 'none';
    });
  })();

  /* --- Фон режима "Графика": карта галактики из ассетов модпака Stellaris ---

     Вместо растра StellarMaps (2048x2048 на весь наш участок, вшит прямо в
     map.svg как base64) в режиме "Графика" показывается сетка тайлов,
     нарезанная из HD-карты галактики модпака — 4096px по стороне, то есть
     вдвое резче. Собирается офлайн через tools/build-graphics-background.py,
     там же расписано, откуда берётся геометрия и почему не скриншоты.

     ⚠️ Тайлы НЕ ГРУЗЯТСЯ, пока игрок не зайдёт в режим — элементы создаются
     без href, браузер за них не качает ничего. Это специально: у части
     игроков тормозит даже на обычном SVG (грабли №16), и платить трафиком за
     режим, в который они не заходят, им незачем. Сначала подставляется
     превью на 1024px (64 КБ) — чтобы переключение не выглядело как пустой
     экран, — и уже следом настоящие тайлы поверх него.

     ⚠️ Тайл 2048px, а не один большой файл: на 4096px у проекта уже ломался
     рендер на части устройств (грабли №1, лимит текстуры GPU). Сетку можно
     поднять до 3x3/4x4 пересборкой (--grid), но это кратно растит память под
     текстуры на телефоне — сначала проверять на живом устройстве.

     Вставляется СРАЗУ ПОСЛЕ базового растра: так поверх него по-прежнему
     рисуются и маска, и подписи систем, и наш graphLayer — порядок слоёв
     остаётся ровно тем же, что и с обычным фоном. */
  const GRAPHICS_DIR = 'images/galaxy/';
  const GRAPHICS_GRID = 3;
  /* Версия тайлов — отдельная от ?v= у кода. Имена файлов фиксированные
     (tile-0-0.webp и т.д.), так что после пересборки другим набором галактики
     (tools/build-graphics-background.py --set ...) браузер продолжил бы
     отдавать старые из кэша. Поднимать при КАЖДОЙ пересборке фона. */
  const GRAPHICS_VER = '23';
  // Микронахлёст между тайлами: без него на стыке видна волосяная щель —
  // браузер интерполирует крайний тексель в пустоту. Доля единицы карты.
  const GRAPHICS_BLEED = 0.06;
  let graphicsTiles = [];
  let graphicsPreview = null;
  let graphicsRequested = false;

  (function buildGraphicsBackdrop(){
    const core = pz.getInitialViewBox();
    // Базовый растр StellarMaps — единственный <image> шириной во весь кадр.
    const baseBackdrop = [...svg.querySelectorAll('image')].find(im => {
      const w = parseFloat(im.getAttribute('width'));
      return isFinite(w) && Math.abs(w - core.w) < 1;
    });
    if (!baseBackdrop) return; // экспорт без растра — режим просто останется на нём
    baseBackdrop.classList.add('map-base-backdrop');

    const NS = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('id', 'graphicsBackdrop');

    graphicsPreview = document.createElementNS(NS, 'image');
    graphicsPreview.setAttribute('x', core.x);
    graphicsPreview.setAttribute('y', core.y);
    graphicsPreview.setAttribute('width', core.w);
    graphicsPreview.setAttribute('height', core.h);
    graphicsPreview.setAttribute('preserveAspectRatio', 'none');
    g.appendChild(graphicsPreview);

    const step = core.w / GRAPHICS_GRID;
    for (let r = 0; r < GRAPHICS_GRID; r++) {
      for (let c = 0; c < GRAPHICS_GRID; c++) {
        const t = document.createElementNS(NS, 'image');
        t.setAttribute('x', core.x + c * step);
        t.setAttribute('y', core.y + r * step);
        t.setAttribute('width', step + GRAPHICS_BLEED);
        t.setAttribute('height', step + GRAPHICS_BLEED);
        t.setAttribute('preserveAspectRatio', 'none');
        t.dataset.src = `${GRAPHICS_DIR}tile-${r}-${c}.webp?v=${GRAPHICS_VER}`;
        graphicsTiles.push(t);
        g.appendChild(t);
      }
    }
    baseBackdrop.parentNode.insertBefore(g, baseBackdrop.nextSibling);
  })();

  /* Запечённый политический слой (15.09.2026, жалоба игрока на лаги).
     Заливка территорий (fill-opacity 0.05) и размытое свечение границ — это
     ~0.4 МБ координат контуров, которые браузер растеризует заново на каждом
     кадре перетаскивания. Замер в режиме «Карта» при жесте: 15–17 мс на кадр
     с ними, 7.5 мс без них, 7.5–8 мс если заменить их картинкой. Замена
     размытия обводками без фильтра НЕ помогает (14.8 мс): дорого не размытие,
     а сами контуры. Поэтому tools/bake-political.py снимает этот слой в тайлы
     (тем же движком Chromium), а здесь тайлы встают НА ТО ЖЕ МЕСТО в дереве,
     что и исходные пути, и те прячутся. Пунктир секторов и гиперлинии
     остаются вектором — они дешёвые и должны быть чёткими на зуме.

     ⚠️ Исходные пути прячутся только когда ВСЕ тайлы загрузились (класс
     `political-baked`): нет файлов/битый тайл — остаётся прежний вектор.
     ⚠️ После нового экспорта map.svg — пересобрать тайлы и поднять
     POLITICAL_VER, иначе поверх новой карты будут старые территории. */
  const POLITICAL_DIR = 'images/political/';
  const POLITICAL_GRID = 2;   // = --grid у tools/bake-political.py
  const POLITICAL_VER = '1';
  const VIEW_MODE_KEY = 'galaxyMapViewMode';
  let initialMode = null;
  try { initialMode = localStorage.getItem(VIEW_MODE_KEY); } catch (e) {}
  let politicalTiles = [];
  let politicalRequested = false;

  (function buildPoliticalBake(){
    const first = svg.querySelector('.map-political-baked');
    if (!first) return;
    const core = pz.getInitialViewBox();
    const NS = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(NS, 'g');
    // .map-political — чтобы «Графика» прятала и картинку, как и вектор.
    g.setAttribute('class', 'map-political political-bake');
    const step = core.w / POLITICAL_GRID;
    for (let r = 0; r < POLITICAL_GRID; r++) {
      for (let c = 0; c < POLITICAL_GRID; c++) {
        const t = document.createElementNS(NS, 'image');
        t.setAttribute('x', core.x + c * step);
        t.setAttribute('y', core.y + r * step);
        t.setAttribute('width', step + GRAPHICS_BLEED);
        t.setAttribute('height', step + GRAPHICS_BLEED);
        t.setAttribute('preserveAspectRatio', 'none');
        t.dataset.src = `${POLITICAL_DIR}p_${r}_${c}.webp?v=${POLITICAL_VER}`;
        politicalTiles.push(t);
        g.appendChild(t);
      }
    }
    first.parentNode.insertBefore(g, first);
  })();

  // На старте «Карты» даём плиткам фору перед загрузкой аватаров и первым
  // свайпом. В «Графике» и «Нодах» по-прежнему ждём перехода на «Карту».
  if (!initialMode || initialMode === 'map') requestPoliticalTiles();
  function requestPoliticalTiles() {
    if (politicalRequested || !politicalTiles.length) return;
    politicalRequested = true;
    let left = politicalTiles.length;
    let failed = false;
    politicalTiles.forEach(t => {
      t.addEventListener('load', () => {
        if (--left === 0 && !failed) svg.classList.add('political-baked');
      }, {once: true});
      t.addEventListener('error', () => {
        failed = true;
        svg.querySelector('.political-bake')?.remove();
      }, {once: true});
      t.setAttribute('href', t.dataset.src);
    });
  }

  /* Подставляет href тайлам — ровно один раз, при первом входе в "Графику".

     Базовый растр прячется не сразу, а только когда превью реально
     загрузилось (класс `graphics-ready`): если файлов тайлов нет вообще
     (репозиторий без прогона build-graphics-background.py), режим тихо
     останется на обычном фоне вместо чёрного экрана. Тот же принцип, что у
     битых картинок маркеров в createMapIcon. */
  function requestGraphicsTiles(view, focus) {
    if (graphicsRequested || !graphicsPreview) return;
    graphicsRequested = true;
    graphicsPreview.addEventListener('load', () => svg.classList.add('graphics-ready'), {once: true});
    graphicsPreview.addEventListener('error', () => {
      graphicsTiles.forEach(t => t.remove());
      graphicsPreview.remove();
    }, {once: true});
    graphicsPreview.setAttribute('href', `${GRAPHICS_DIR}preview.webp?v=${GRAPHICS_VER}`);
    // При возврате из графа карта ещё скрыта. Считаем по целевому кадру,
    // включая видимую область за краями квадратного viewBox на телефоне.
    const w = container.clientWidth, h = container.clientHeight;
    const scale = (focus?.w ?? view.w) / (Math.min(w, h) || 1);
    const cx = focus?.x ?? view.x + view.w / 2;
    const cy = focus?.y ?? view.y + view.h / 2;
    const dx = w * scale / 2, dy = h * scale / 2;
    const first = [], rest = [];
    for (const tile of graphicsTiles) {
      const x = tile.x.baseVal.value, y = tile.y.baseVal.value;
      const visible = x < cx + dx && x + tile.width.baseVal.value > cx - dx &&
                      y < cy + dy && y + tile.height.baseVal.value > cy - dy;
      (visible ? first : rest).push(tile);
    }

    // После load показываем поверх превью по одной плитке после decode:
    // иначе при первом щипке WebView разом готовит всю сетку.
    let preparation = Promise.resolve();
    function request(t) {
      t.addEventListener('error', () => t.remove(), {once: true});
      if (typeof t.decode === 'function') {
        t.setAttribute('decoding', 'async');
        t.setAttribute('visibility', 'hidden');
        t.addEventListener('load', () => {
          preparation = preparation.then(async () => {
            await new Promise(requestAnimationFrame);
            if (!t.isConnected) return;
            try { await t.decode(); } catch { /* Загруженный тайл покажет сам SVG. */ }
            t.removeAttribute('visibility');
          });
        }, {once: true});
      }
      t.setAttribute('href', t.dataset.src);
    }
    if (!first.length || !rest.length) {
      graphicsTiles.forEach(request);
      return;
    }
    // Когда видимые файлы получены, качаем остальные параллельно с decode.
    // Если один ответ задержался, не держим всю очередь дольше 200 мс.
    let pending = first.length;
    const timer = setTimeout(startRest, 200);
    function startRest() {
      clearTimeout(timer);
      if (graphicsPreview.isConnected) rest.splice(0).forEach(request);
    }
    function settled() {
      if (--pending === 0) startRest();
    }
    for (const t of first) {
      t.addEventListener('load', settled, {once: true});
      t.addEventListener('error', settled, {once: true});
      request(t);
    }
  }

  /* --- Слой графа: все наши точки и нити между ними, одной группой ---
     Раньше и то, и другое сыпалось прямо в корень <svg>, вперемешку с
     содержимым экспорта StellarMaps и прямоугольниками маски. Отдельная
     группа понадобилась режиму "Ноды" (15.09.2026): там база карты (растр,
     ~1600 подписей, территории, маска) уходит из отрисовки целиком, а
     остаться должны ровно эти элементы — одним селектором
     (`svg.nodes-mode > #mapPanLayer > :not(#graphLayer)` в css/styles.css) вместо
     перечисления того, что прятать.

     ⚠️ Создаётся ЗДЕСЬ, то есть после маски и до setupSystemLabels — порядок
     в DOM это и порядок отрисовки: маркеры обязаны лежать поверх маски (иначе
     крайние из них ею закрасятся), а невидимые мишени подписей systemLabels
     вставляются не сюда, а рядом со своим <text>, так что с ними конфликта
     нет в любом случае. */
  const graphLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  graphLayer.setAttribute('id', 'graphLayer');
  svg.appendChild(graphLayer);

  /* Звёздный фон под графом — тот же тайлящийся паттерн, что и у маски по
     краям карты (см. buildCosmosDecoration): в режиме нод от карты не
     остаётся ничего, и без него узлы висели бы в плоской чёрной пустоте.
     Один <rect> с заливкой-паттерном, никаких фильтров (грабли №17) —
     по цене это ровно те же четыре прямоугольника маски, которые и так
     рисуются на карте постоянно.
     Показывается только в режиме нод (см. .graph-backdrop в css/styles.css) —
     на самой карте он был бы лишним слоем поверх настоящего фона. */
  (function addGraphBackdrop(){
    const core = pz.getInitialViewBox();
    const PAD = 0.35; // с запасом больше boundsPad (0.2), чтобы край не ловился при панорамировании
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('class', 'graph-backdrop');
    r.setAttribute('x', core.x - core.w * PAD);
    r.setAttribute('y', core.y - core.h * PAD);
    r.setAttribute('width', core.w * (1 + PAD * 2));
    r.setAttribute('height', core.h * (1 + PAD * 2));
    r.setAttribute('fill', 'url(#cosmosStars)');
    graphLayer.appendChild(r);
  })();
  const graphBackdrop = graphLayer.querySelector('.graph-backdrop');

  /* Кнопки зума ＋/－/⟲ и калибровки 📍 из угла карты убраны (15.09.2026,
     вместе с меню "⋯"). Сама калибровка (calibMode, showCalib, calibPanel)
     оставлена — она переедет в будущий редактор нод; пока кнопки нет,
     calibToggle === null, и все обращения к нему через ?. */
  const calibToggle = document.getElementById('calibToggle');
  calibToggle?.addEventListener('click', () => {
    calibMode = !calibMode;
    calibToggle.classList.toggle('active', calibMode);
    calibPanel.style.display = calibMode ? 'block' : 'none';
    calibPanel.textContent = calibMode ? 'Кликни по карте' : '';
  });

  /* Кнопка 🏷️ — оставить на карте только готовые системы и названия фракций,
     спрятав остальные ~1600 подписей насовсем (не только на время жеста, как
     .panning). Подписи — самая дорогая часть кадра (см. грабли №15), так что
     это заодно и аварийный тумблер производительности.

     Зачем: в Firefox на телефоне SVG-текст рендерится заметно медленнее, чем
     в Chromium, и карта подлагивает — при том что в Telegram Mini App и в
     Chrome та же самая карта едет плавно. Автоопределения браузера тут
     сознательно нет: вместо угадывания даём игроку явный переключатель.

     Выбор запоминается в localStorage (он живёт в браузере конкретного
     игрока и к репозиторию отношения не имеет, как и флаг обучения). */
  const LABELS_MINIMAL_KEY = 'galaxyMapLabelsMinimal';
  const labelsToggle = document.getElementById('labelsToggle');
  function applyLabelsMinimal(on) {
    pz.stopMotion();
    svg.classList.toggle('labels-minimal', on);
    labelsToggle.classList.toggle('active', on);
    // В сокращённом режиме дополнительная группа замедляла обычный
    // viewBox. Меняем дерево только при выборе режима, не на каждом жесте.
    if (on && panLayer.parentNode) {
      panLayer.replaceWith(...panLayer.children);
    } else if (!on && !panLayer.parentNode) {
      for (const child of [...svg.children]) {
        if (child.localName !== 'defs' && child.localName !== 'style') panLayer.appendChild(child);
      }
      svg.appendChild(panLayer);
    }
  }
  /* Жест, начатый на кнопках панели карты («Феном ▴», 🔍, 🏷️/▦, Ноды/Карта/
     Графика), двигает карту (v=158, замечание игрока: «случайно зацепил —
     и карта не двигается»). Пока палец не уехал на DRAG_SLOP_PX — это тап по
     кнопке; уехал — перетаскивание карты, а клик кнопки после отпускания
     гасится. В css у панели touch-action: none (иначе браузер забрал бы жест
     себе и прислал pointercancel) и user-select: none (на компьютере текст
     кнопок выделялся, и карта переставала тащиться). */
  /* ⚠️ v=247 (ночной аудит 03.11): кнопка панели срабатывает по pointerup, а не по click. После свайпа по карте и
     во время её инерции браузер click не присылает вовсе (Chromium, < ~300 мс после броска), а прежняя ловушка
     «съесть следующий click 350 мс» глотала уже следующий настоящий тап. Теперь: отпустили палец на той же кнопке без
     сдвига дальше порога — нажимаем её сами (synthetic), а настоящий click от пальца/мыши сразу после — гасим.
     Клавиатура и чтец экрана (click без pointerdown) проходят как есть. Касание панели останавливает инерцию карты,
     как касание самой карты; под планшетом и экраном поиска (body.planshet-on, карта не видна) жест её не двигает. */
  const DRAG_SLOP_PX = 8;
  const controlsEl = document.getElementById('controls');
  let synthetic = false, lastDownAt = -1e9;
  controlsEl?.addEventListener('click', (ce) => {
    if (synthetic || ce.detail === 0 || performance.now() - lastDownAt > 1000) return;
    ce.stopPropagation(); ce.preventDefault();
  }, true);
  controlsEl?.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    /* Пальцем — без мышиных событий совместимости (v=248, облачная перепроверка 03.11): кнопку жмём сами на pointerup,
       а пришедший после него mousedown забирал фокус на кнопку — у поля поиска (🔍) и шторки фокус пропадал, экранная
       клавиатура не открывалась. click после этого браузер всё равно шлёт — его гасит ловушка выше. */
    if (e.pointerType !== 'mouse') e.preventDefault();
    lastDownAt = performance.now();
    pz.stopMotion();
    const id = e.pointerId, sx = e.clientX, sy = e.clientY;
    const btn = e.target.closest('button');
    const canPan = !document.body.classList.contains('planshet-on') && !isSystemOpen();
    let pan = null, moved = false;
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) > DRAG_SLOP_PX) { moved = true; if (canPan) pan = pz.externalPan(); }
      if (pan) { ev.preventDefault(); pan.move(dx, dy); }
    };
    const stop = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      lastDownAt = performance.now();
      if (pan) { pan.end(ev.type === 'pointercancel'); return; }
      if (moved || ev.type !== 'pointerup' || !btn || btn.disabled) return;
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!under || !btn.contains(under)) return;
      synthetic = true;
      try { btn.click(); } finally { synthetic = false; }
    };
    window.addEventListener('pointermove', move, {passive: false});
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });

  labelsToggle.addEventListener('click', () => {
    const on = !svg.classList.contains('labels-minimal');
    applyLabelsMinimal(on);
    try { localStorage.setItem(LABELS_MINIMAL_KEY, on ? '1' : '0'); } catch (e) {}
  });

  function showCalib(x, y) {
    const rx = Math.round(x), ry = Math.round(y);
    calibPanel.textContent = `x: ${rx}\ny: ${ry}\n\n{ x: ${rx}, y: ${ry} }`;
  }

  /* --- Точки на карте. Файла ровно два, и делятся они по тому, КТО правит
     точку, а не по тому, что на ней нарисовано (23.09.2026):
       world.json      — мировые точки, правит владелец группы. Локация,
                         фракция, корабль, сюжет — одна и та же точка, разница
                         только в заполненных полях;
       characters.json — игровые точки, правит игрок-владелец.
     Отрисовка иконки общая (createMapIcon), разный только набор полей. --- */
  const ns = 'http://www.w3.org/2000/svg';
  const MARKER_SIZE = 8; // размер картинки-маркера в единицах SVG

  async function loadJsonList(path) {
    try {
      const resp = await fetchT(path, {cache:'no-cache'});
      // 404 — файла нет, это не сбой (так задумано: точек просто нет).
      if (resp.status === 404) return [];
      // Не проверяем resp.ok — оно ложно считается false и на статусе 304
      // (файл не изменился, отдан из кэша), из-за чего реально загрузившийся
      // файл принимался бы за ошибку. Пробуем распарсить в любом случае,
      // а сбой парсинга поймает внешний catch.
      const data = await resp.json();
      return Array.isArray(data) ? data : [];
    } catch (e) {
      // Сообщаем только после успешной загрузки SVG. Поздний отказ списка
      // не должен затереть сообщение о том, что не открылась сама карта.
      return null;
    }
  }

  // Клик по ЛЮБОЙ точке на карте (маркер фракции/персонажа, сюжетный маркер,
  // кнопка "Феном") сначала плавно "приближает" камеру к этой точке на одном
  // и том же фиксированном уровне зума (не зависит от того, насколько был
  // зумлен пользователь до этого), и только когда перелёт долетит —
  // открывается сам контент (модал/окно), как будто он раскрывается из
  // точки на карте. Открытие навешено на onDone анимации перелёта — если она
  // по какой-то причине (троттлинг requestAnimationFrame и т.п.) не долетит
  // до конца, контент не должен оставаться "мёртвым", подстраховываемся
  // таймером: кто добежит первым, тот и открывает, повторный вызов openFn
  // безвреден (все openFn ниже идемпотентны сами по себе).
  const FOCUS_WIDTH = 80; // ширина viewBox в единицах карты — подобрано по месту
  const FOCUS_PAN_DURATION = 650;
  /* instant=true — камера ставится на место МГНОВЕННО (duration 0 у
     pz.focusOn), без анимированного перелёта. Нужно для переходов МЕЖДУ
     уже открытыми окнами (вкладка сюжета внутри Фенома, кнопка "Сюжет" в
     окне персонажа, кружок персонажа внутри окна сюжета и т.п.) — камера в
     эти моменты и так не видна (её закрывает предыдущее/следующее окно),
     а долгий перелёт по невидимой галактике только тормозит переключение
     без всякой пользы. Обычный тап по маркеру НА ВИДИМОЙ карте (галактика
     открыта, ничего поверх неё нет) — единственный случай, где перелёт
     нужен взаправду, и там instant не передаётся (см. вызовы ниже). */
  /* Окно открывается НЕ по окончании перелёта, а на этой доле его времени
     (24.09.2026). Перелёт идёт по easeInOutCubic: к 55% времени камера
     прошла ~70% пути, дальше — медленный «доезд», которого под окном почти не
     видно (карточка закрывает ~90% экрана). Раньше окно ждало конца перелёта
     (650 мс) и потом ещё 550 мс вырастало — 1.2 с от тапа до готового окна;
     теперь ~360 + 240 = 0.6 с. Перелёт при этом доезжает сам, под окном, так
     что после закрытия камера стоит ровно на точке, как и раньше.
     ⚠️ Открытие — по таймеру, а не по onDone перелёта: так оно не зависит от
     requestAnimationFrame, который в фоне и на слабых устройствах тормозят
     (раньше ради этого был ещё и страховочный таймер). */
  const FOCUS_OPEN_SHARE = 0.55;
  /* ⚠️ Отложенное открытие ОТМЕНЯЕМО (v=200, аудит 04.10.2026). Раньше голый
     setTimeout: тап по Феному и через 150 мс по Авалону — оба окна слоями
     (Авалон поверх несвязанного Фенома), тап по маркеру и сразу «Справочник» —
     модал и окно разом, Esc в эти 357 мс ничего не отменял. Теперь отложенное
     открытие одно: его снимают новый тап по точке, Esc/«назад», касание карты
     (игрок передумал и тащит её), смена режима; а если к моменту срабатывания
     открылся какой-то слой (а при тапе ничего открыто не было) — не открываем. */
  let pendingOpen = null;
  function cancelPendingOpen() {
    if (pendingOpen) { clearTimeout(pendingOpen); pendingOpen = null; }
  }
  const LAYER_IDS = ['modalBackdrop', 'systemOverlay', 'phenomOverlay', 'storyOverlay', 'charOverlay', 'tourOverlay', 'flappyOverlay'];
  const anyLayerOpen = () => LAYER_IDS.some(id => document.getElementById(id)?.classList.contains('open'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancelPendingOpen(); });
  /* Не по popstate (ночной аудит, п.3): свои history.go() навигации — тоже popstate, и «на карте» из поиска (поиск
     закрылся → history.go(-1)) снимал открытие окна после перелёта. nav-close шлёт js/navigation.js closeTop —
     «назад» игрока: Esc, BackButton Telegram, браузер. */
  document.addEventListener('nav-close', cancelPendingOpen);
  svg.addEventListener('pointerdown', cancelPendingOpen);
  function focusAndOpen(x, y, openFn, instant) {
    cancelPendingOpen();
    // «Уменьшить движение» — без перелёта и сразу окно (v=202).
    if (instant || prefersReducedMotion()) { pz.focusOn(x, y, FOCUS_WIDTH, 0); openFn(); return; }
    pz.focusOn(x, y, FOCUS_WIDTH, FOCUS_PAN_DURATION);
    const layerWasOpen = anyLayerOpen();
    pendingOpen = setTimeout(() => {
      pendingOpen = null;
      if (!layerWasOpen && anyLayerOpen()) return;
      openFn();
    }, FOCUS_PAN_DURATION * FOCUS_OPEN_SHARE);
  }

  /* Отклик на тап: кольцо расходится от маркера в тот же кадр, что и нажатие,
     до того как камера тронулась (.map-tap-ring в css). Без него первые
     сотни миллисекунд перелёта ощущались как «нажал — ничего не происходит». */
  function tapPulse(node) {
    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('class', 'map-tap-ring');
    ring.setAttribute('cx', node.x);
    ring.setAttribute('cy', node.y);
    ring.setAttribute('r', (graphShown() ? nodesPlace(node).size : node.size) * 0.6);
    graphLayer.appendChild(ring);
    // По таймеру, а не по animationend: при prefers-reduced-motion анимации нет.
    setTimeout(() => ring.remove(), 500);
  }

  // Рисует одну точку-иконку (картинка с кольцом или, если картинки нет/не
  // загрузилась, цветная заглушка-кружок) и вешает на неё тап. dotFill/
  // dotStroke/ringColor — визуальное отличие категорий точек друг от друга
  // (см. вызовы ниже: у сюжетов золотое кольцо/фиолетовая заглушка, у обычных
  // маркеров — как было раньше, белое кольцо/жёлтая заглушка).
  /* shape: 'circle' (по умолчанию — фракции/персонажи в markers.json и сюжеты),
     'square' — квадрат со скруглёнными углами (персонажи из characters.json,
     и "широкий квадрат" у локаций, см. LOCATION_BORDER ниже), 'diamond' — ромб
     (локации с "role": "event" в markers.json, см. graph.js/EVENT_LOCATION_SIZE
     — старые/второстепенные точки), или 'hexagon' — шестиугольник (15.09.2026,
     локации с "border": "hexagon", сейчас только Феном). Форма задаётся в
     одном месте и одинаково влияет и на обрезку картинки-аватара, и на
     обводку, и на заглушку.

     aspect — ширина к высоте (по умолчанию 1, то есть квадрат/круг/ромб/
     шестиугольник обычных пропорций). Нужен только для "широкого квадрата"
     — единственного места в проекте, где маркер не квадратный/не круглый по
     соотношению сторон, а вытянут в ширину, чтобы внутри аккуратно
     помещался широкий арт (напр. "Кольцо Авалона"). Высота (`size`) при
     этом остаётся тем же "размером узла", что и у остальных маркеров —
     меняется только ширина. */
  function makeIconShape(shape, size, aspect = 1) {
    if (shape === 'square') {
      const w = size * aspect, h = size;
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', -w/2);
      r.setAttribute('y', -h/2);
      r.setAttribute('width', w);
      r.setAttribute('height', h);
      r.setAttribute('rx', h * 0.45); // скругление — от высоты, не от ширины, иначе широкий квадрат выглядел бы как таблетка
      return r;
    }
    if (shape === 'diamond') {
      const p = document.createElementNS(ns, 'polygon');
      const h = size/2;
      p.setAttribute('points', `0,${-h} ${h},0 0,${h} ${-h},0`);
      return p;
    }
    // Почти ровный квадрат — у событий (20.09.2026, по просьбе игрока вместо
    // ромба). От 'square' отличается только скруглением: у персонажей оно
    // сильное (0.45 высоты, «карточка»), тут едва намеченное, чтобы угол
    // читался как угол.
    if (shape === 'event-square') {
      const w = size * aspect, h = size;
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', -w/2);
      r.setAttribute('y', -h/2);
      r.setAttribute('width', w);
      r.setAttribute('height', h);
      r.setAttribute('rx', h * 0.12);
      return r;
    }
    if (shape === 'hexagon') {
      const r = size/2;
      // "Плоский верх" (flat-top): первая вершина справа (0°), а не сверху —
      // так шестиугольник читается как "щит"/панель, а не как ромб с двумя
      // лишними гранями.
      const pts = Array.from({length: 6}, (_, i) => {
        const a = (Math.PI / 3) * i;
        return `${(r * Math.cos(a)).toFixed(3)},${(r * Math.sin(a)).toFixed(3)}`;
      });
      const p = document.createElementNS(ns, 'polygon');
      p.setAttribute('points', pts.join(' '));
      return p;
    }
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('r', size/2);
    return c;
  }

  /* "Маяк" сюжетного маркера (игрок, 15.09.2026: сюжеты должны привлекать
     внимание издалека, но мягко). С v=183 — НЕПОДВИЖНЫЙ знак-«прицел»:
     внешнее кольцо из четырёх дуг, в промежутках между ними — короткие
     штрихи наружу по диагоналям, ближе к маркеру — бледное тонкое кольцо.
     Стиль — .story-beacon в css/styles.css, тут только геометрия.

     ⚠️ Почему без анимации (замер на телефоне игрока, Nothing Phone 3, 90 Гц,
     в Telegram, 02.10.2026): до v=183 тут были три бесконечно сходящиеся
     кольца. Анимация ВНУТРИ SVG карты заставляет перерисовывать всю карту
     (1260×2800 пикселей) на каждом кадре, даже когда её никто не трогает и
     сверху открыто окно: перетаскивание карты теряло 33% кадров (с
     остановленными кольцами — 8%), прокрутка текста в окне точки — 23%
     (7.5%), а телефон грелся и со временем лагал ещё сильнее. Остановленные
     кольца стоят столько же, сколько их отсутствие, — поэтому знак остался,
     ушло только движение. Вернуть движение можно только вынеся маяки в
     отдельный лёгкий слой поверх карты, не внутри её SVG.
     Обводка — vector-effect: non-scaling-stroke (толщина в пикселях экрана на
     любом зуме). pointer-events: none — маяк не расширяет зону тапа. */
  /* Виден только на общем виде (css: svg.detail-far), где персонажи вокруг
     сюжета спрятаны, — поэтому может быть крупнее маркера. */
  const BEACON_ARC_R = 1.15;    // внешние дуги — в размерах маркера
  const BEACON_TICK = [1.3, 1.7]; // штрихи по диагоналям: от и до
  const BEACON_INNER_R = 0.8;   // бледное внутреннее кольцо
  function addStoryBeacon(g, iconSize, color) {
    const beacon = document.createElementNS(ns, 'g');
    beacon.setAttribute('class', 'story-beacon');
    beacon.style.color = color;
    const inner = document.createElementNS(ns, 'circle');
    inner.setAttribute('class', 'story-beacon-inner');
    inner.setAttribute('r', iconSize * BEACON_INNER_R);
    beacon.appendChild(inner);
    // Четыре дуги: окружность длиной 100, штрих 17 + просвет 8; сдвиг 8.5 —
    // дуги по сторонам света, просветы на диагоналях (там штрихи).
    const arcs = document.createElementNS(ns, 'circle');
    arcs.setAttribute('class', 'story-beacon-arcs');
    arcs.setAttribute('r', iconSize * BEACON_ARC_R);
    arcs.setAttribute('pathLength', '100');
    arcs.setAttribute('stroke-dasharray', '17 8');
    arcs.setAttribute('stroke-dashoffset', '8.5');
    beacon.appendChild(arcs);
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      const [r1, r2] = BEACON_TICK.map(v => v * iconSize);
      const tick = document.createElementNS(ns, 'line');
      tick.setAttribute('class', 'story-beacon-tick');
      tick.setAttribute('x1', (Math.cos(a) * r1).toFixed(3));
      tick.setAttribute('y1', (Math.sin(a) * r1).toFixed(3));
      tick.setAttribute('x2', (Math.cos(a) * r2).toFixed(3));
      tick.setAttribute('y2', (Math.sin(a) * r2).toFixed(3));
      beacon.appendChild(tick);
    }
    g.appendChild(beacon);
  }

  // container — куда положить (по умолчанию слой графа; значки у подписей систем
  // и маркеры внутри окна системы кладутся в свои группы).
  function createMapIcon({x, y, image, imageZoom, dotFill, dotStroke, ringColor, shape, size, aspect, onTap, onLongPress, beacon, container}) {
    const iconSize = size || MARKER_SIZE;
    const iconAspect = aspect || 1;
    const g = document.createElementNS(ns, 'g');
    g.setAttribute('class', 'hotspot');
    g.setAttribute('transform', `translate(${x} ${y})`);
    // Маяк — первым ребёнком, ПОД иконкой.
    if (beacon) addStoryBeacon(g, iconSize, beacon);

    function addDefaultDot() {
      const c = makeIconShape(shape, iconSize * 0.875, iconAspect); // та же пропорция, что была у фиксированных 7/8
      c.setAttribute('fill', dotFill);
      c.setAttribute('stroke', dotStroke);
      // Толщина обводки — не фиксированная, а доля от размера самой иконки:
      // у мелких узлов в глубине графа она и должна быть тоньше, а не той же
      // ширины, что у корневого маркера в 4 раза крупнее.
      c.setAttribute('stroke-width', iconSize * 0.0625);
      c.style.cursor = 'pointer';
      g.appendChild(c);
    }

    if (image) {
      // картинка-аватар вместо обычной точки, обрезанная по форме, с тонкой обводкой
      const clipId = 'clip-' + Math.random().toString(36).slice(2, 9);
      const clip = document.createElementNS(ns, 'clipPath');
      clip.setAttribute('id', clipId);
      clip.appendChild(makeIconShape(shape, iconSize, iconAspect));
      g.appendChild(clip);

      // imageZoom — во сколько раз растянуть САМ арт внутри маркера, не трогая
      // размер маркера (обрезка остаётся по его форме). Нужен мини-карте
      // системы в режиме нод: вписанная целиком, она превращается в пятно, и
      // центральной звезды с подписью на ней не разобрать.
      const zoom = imageZoom || 1;
      const imgW = iconSize * iconAspect * zoom;
      const imgH = iconSize * zoom;
      const img = document.createElementNS(ns, 'image');
      img.setAttribute('href', image);
      img.setAttribute('x', -imgW/2);
      img.setAttribute('y', -imgH/2);
      img.setAttribute('width', imgW);
      img.setAttribute('height', imgH);
      img.setAttribute('preserveAspectRatio', 'xMidYMid slice');
      img.setAttribute('clip-path', `url(#${clipId})`);

      const ring = makeIconShape(shape, iconSize, iconAspect);
      ring.setAttribute('fill', 'none');
      ring.setAttribute('stroke', ringColor);
      // Та же логика, что у заглушки выше: обводка — доля от размера иконки,
      // а не фиксированное число, иначе на мелких узлах в глубине графа
      // кольцо выглядит непропорционально толстым.
      ring.setAttribute('stroke-width', iconSize * 0.05);

      // Путь на картинку битый/недоступен — тихо откатываемся на обычную точку,
      // а не оставляем дыру на карте
      img.addEventListener('error', () => {
        img.remove(); ring.remove(); clip.remove();
        addDefaultDot();
      });

      g.appendChild(img);
      g.appendChild(ring);
      /* Долгое нажатие по маркеру на телефоне открывало системное меню
         «сохранить картинку» поверх перехода в ноды (нашёл игрок,
         20.09.2026): WebView предлагает его по долгому тапу именно по
         <image>, независимо от нашего preventDefault на contextmenu.
         Поэтому картинка событий не получает вообще (pointer-events: none
         у .hotspot image в css), а тап и долгое нажатие ловит прозрачная
         фигура ПОВЕРХ неё — той же формы и размера. */
      const hit = makeIconShape(shape, iconSize, iconAspect);
      hit.setAttribute('fill', 'transparent');
      hit.setAttribute('class', 'hotspot-hit');
      hit.style.cursor = 'pointer';
      g.appendChild(hit);
    } else {
      addDefaultDot();
    }

    g.__onTap = onTap;
    if (onLongPress) g.__onLongPress = onLongPress;
    (container || graphLayer).appendChild(g);
    return g;
  }

  /* Внешний вид точки зависит ТОЛЬКО от её типа, а раскладка — только от её
     места в дереве связей (этим занимается js/graph.js). Раньше это было
     перемешано: у каждого типа была своя функция отрисовки со своими же
     правилами расположения, и добавить связь между разными типами было
     некуда. Цвета оставлены прежние: у фракций белое кольцо и жёлтая
     заглушка, у сюжетов золотое кольцо и фиолетовая, у персонажей бирюза и
     квадрат со скруглением — чтобы другую сущность было видно ещё до тапа.
     Поле color в JSON, если заполнено, переопределяет цвет разом. */
  const NODE_STYLE = {
    world:     {shape: 'event-square', dotFill: 'rgba(255,200,50,0.9)', dotStroke: '#111', ringColor: '#fff'},
    character: {shape: 'square', dotFill: 'rgba(175,238,238,0.92)', dotStroke: '#0b2b2b', ringColor: '#AFEEEE'},
    // Система — узел только режима «Ноды»: мини-карта самой системы в бирюзовом круге.
    system:    {shape: 'circle', dotFill: 'rgba(175,238,238,0.25)', dotStroke: '#AFEEEE', ringColor: '#AFEEEE'},
  };
  /* Мировая точка с маяком («сюжет» в редакторе) — круг и золотое кольцо, как
     было у сюжетов до объединения: за галочкой остался ровно один смысл —
     точка мигает и выделяется, см. beacon в renderNodes. */
  const BEACON_STYLE = {shape: 'circle', dotFill: 'rgba(196,148,255,0.95)', dotStroke: '#1a0f2e', ringColor: '#ffd76a'};

  /* Во сколько раз приблизить арт системы ВНУТРИ её маркера (imageZoom в
     createMapIcon). SVG системы — это вся система от края до края: вписанная в
     кружок целиком, она читается как тёмное пятно с еле заметными орбитами.
     ⚠️ «Полтора раза» тут не работает: звезда занимает около 1% ширины SVG, и
     при 1.5 её всё так же не видно. 4 — кадр примерно в четверть системы:
     центральная звезда с подписью и ближние орбиты (20.09.2026). */
  const SYSTEM_ART_ZOOM = 5;

  /* Форма мировой точки НЕ хранится в данных, а выводится из того, что у точки
     есть (23.09.2026 — раньше были поля "role" и "border", и каждая новая
     разновидность точки требовала нового значения):
       своя карта внутри (submap)  -> шестиугольник, «сюда можно войти» (Феном);
       галочка маяка               -> круг, как были сюжеты;
       "wide": true                -> шире своей высоты, под широкий арт (Авалон);
       всё остальное               -> квадрат с острыми углами.
     Персонаж — квадрат со скруглением, система — круг (см. NODE_STYLE). */
  function worldShape(node) {
    if (node.data.submap) return {shape: 'hexagon', aspect: 1};
    if (node.data.beacon) return {shape: BEACON_STYLE.shape, aspect: 1};
    return {shape: NODE_STYLE.world.shape, aspect: node.data.wide ? WIDE_ASPECT : 1};
  }

  function nodeImage(node) {
    if (node.kind === 'system') return `systems/${encodeURIComponent(node.data.slug)}.svg`;
    return node.data.image || '';
  }

  function nodeTitle(node) {
    const d = node.data;
    if (node.kind === 'world' && d.code) return [d.code, d.title].filter(Boolean).join('. ');
    return d.title || d.name || node.id;
  }

  /* Тип родителя для подсказки у чипа ↑ в ряду переходов (во всех трёх
     слоях окна) — зависит от ТИПА родителя в графе, а не от того, кто спрашивает. Мировая точка с
     маяком читается как сюжет, без маяка — как место (локация, фракция,
     корабль: с точки зрения перехода это одно и то же). Один источник правды
     на все места вместо захардкоженных подписей. */
  // Цвет кольца и заглушки завершённой точки (см. isCompleted).
  const COMPLETED_COLOR = '#8a8f98';

  const PARENT_KIND_META = {
    world: {icon: '📍', label: 'Место'},
    story: {icon: '🎬', label: 'Сюжет'},
    character: {icon: '👤', label: 'Персонаж'},
    system: {icon: '🪐', label: 'Система'},
  };
  /* Дополняет подпись кнопки-перехода артом САМОЙ точки, к которой она ведёт
     (24.09.2026, по предложению игрока): картинка, форма её маркера и цвет её
     кольца. Рисует это markerEl в js/node-window.js, он же без картинки (или
     с битой) рисует ту же форму с первой буквой.

     ⚠️ Система картинку НЕ отдаёт: у неё «картинка» — это карта всей системы,
     и в значке 19 px она превращается в тёмное пятно (та же причина, по
     которой в режиме нод ей понадобился SYSTEM_ART_ZOOM). Там остаётся 🪐. */
  // Короткое имя для подписи под маркером/на кнопке: в ячейку влезает пара слов.
  function shortName(node) {
    const d = node.data;
    return d.shortTitle || d.title || d.name || node.id;
  }

  /* Всё, что нужно маркеру точки в HTML (markerEl в js/node-window.js): берётся
     из ТОГО ЖЕ nodeIconOptions, что рисует маркер на карте, — форма, цвет
     кольца, цвет заглушки, картинка. Отдельной таблицы «как точка выглядит в
     окне» нет и заводить не надо: иначе окно и карта разъедутся. */
  function tabIconOf(node, base) {
    const o = nodeIconOptions(node);
    const name = shortName(node);
    return {
      label: name,
      ...base,
      name: node.kind === 'world' ? nodeTitle(node) : name,
      image: node.kind === 'system' ? '' : o.image,
      shape: o.shape,
      ring: o.ringColor,
      fill: o.dotFill,
      letter: (name.trim().charAt(0) || '?').toUpperCase(),
      kind: node.kind,
      done: isCompleted(node),
      pinned: node.data.pinned === true,
    };
  }

  function parentButtonMeta(node) {
    if (!node.parent) return null;
    const p = node.parent;
    // Сюжет — признак story (реестр, с 02.11.2026); реестр ещё не готов — по маяку, как было.
    const rec = getRegistry() && getRegistry().byId.get(p.id);
    const base = (p.kind === 'world' && (rec && rec.flags ? rec.flags.story : p.data.beacon))
      ? PARENT_KIND_META.story
      : (PARENT_KIND_META[p.kind] || PARENT_KIND_META.world);
    /* На кнопке — название родителя («Бездна»), а тип («Сюжет») уходит в
       подсказку (24.09.2026): маркер уже говорит, что это за точка, а имя —
       куда именно вернёшься. ⚠️ Новым объектом: PARENT_KIND_META — общая
       таблица на весь проект, дописывать в неё конкретную точку нельзя. */
    return tabIconOf(p, {id: p.id, icon: base.icon, kindLabel: base.label});
  }

  /* Что открыть по узлу — зависит только от его типа (а для маркеров ещё и
     от наличия поля submap). Это единственная точка входа на ВСЕ переходы:
     тап по карте, кнопка "Сюжет"/"Локация" в окне персонажа и сюжета,
     переход из окна сюжета к персонажу, кнопки сюжетов внутри Фенома.
     Отсюда же и одинаковый перелёт камеры везде (goToNode ниже). */
  /* С 02.11.2026 каждое открытие ложится в историю записей (js/navigation.js,
     noteRecord): «назад» вернёт к предыдущей записи того же слоя (персонаж →
     союзник → назад = первый персонаж). Вкладка персонажа (броски, заметки) —
     тоже в историю; правка — нет. */
  function openSystemRecord(id, title, focusId) {
    void openSystem(title, {focusId});
    noteRecord(id, 'system');
  }
  function openNode(node, opts) {
    if (node.kind === 'character') {
      openCharacterNode(node, opts);
      noteRecord(node.id, 'char', {rolls: !!(opts && opts.rolls), notes: !!(opts && opts.notes)});
      return;
    }
    // Система (родитель точки «system:<слаг>»): её окно, камера — на точку focusId внутри.
    if (node.kind === 'system') {
      openSystemRecord(node.id, node.data.title, opts?.focusId);
      return;
    }
    noteRecord(node.id, openWorldNode(node, opts));
  }

  /* Всё, что окно должно показать про точку. Собирается ЗАНОВО при каждом
     открытии — состав детей и аватары меняются через редактор, а окон всего
     два на весь проект и они переиспользуются (баг 14.09.2026, когда вкладки
     Фенома оставались висеть в окне Авалона, был ровно про это). */
  /* Модули и материалы точки из реестра (02.11.2026, перенос планшета, шаг 4):
     modules — разделы статей в теле окна (под описанием), materials — эти
     статьи целиком в панели. Реестр ещё не готов — окно без них, как раньше. */
  function recordContent(id) {
    const reg = getRegistry();
    const r = reg && reg.byId.get(id);
    const modules = [], materials = [];
    if (!r) return {modules, materials};
    for (const ref of r.content.moduleRefs) {
      const art = reg.byId.get(ref.recordId);
      if (!art || art.kind !== 'article') continue;
      const def = ref.moduleId ? reg.modules[ref.moduleId] : null;
      if (ref.mode === 'embed' && def) {
        modules.push({moduleId: ref.moduleId, title: def.title, selector: def.selector, url: art.url, articleTitle: art.title});
      }
      // Буквы у статьи нет (v=255): маркер без арта рисует книгу-значок (markerEl), а не эмодзи 📖.
      if (!materials.some(m => m.id === art.id)) {
        materials.push({id: art.id, kind: 'article', label: art.title.replace(/\s*\(ред\.\)\s*$/, ''), name: art.title,
          kindLabel: 'Статья', letter: '', shape: 'square', url: art.url, anchor: def ? def.selector.from : ''});
      }
    }
    return {modules, materials};
  }
  // Статья точки (article.ref / url) уже среди материалов — вкладка «Статья» не нужна.
  function articleCovered(article, materials) {
    if (!article || !materials.length) return false;
    // ref — ключ справочника (у Авалона он совпадает с id самой точки — только refAlias).
    const reg = getRegistry();
    const hit = article.ref ? reg && reg.refAlias[article.ref] : resolveAddress(reg, article.url || '');
    return !!hit && materials.some(m => m.id === hit.id);
  }

  /* onMap больше не фильтрует переходы (02.11.2026): точка без маркера на
     карте остаётся доступной из окна родителя; координаты нужны только карте. */
  function worldView(node) {
    const chars = node.children.filter(c => c.kind === 'character');
    const kids = node.children.filter(c => c.kind === 'world');
    const d = node.data;
    const {modules, materials} = recordContent(node.id);
    const article = d.article && (d.article.ref || d.article.url) ? d.article : null;
    return {
      id: node.id,
      code: d.code || '',
      title: d.title || node.id,
      shortTitle: d.shortTitle || '',
      description: d.description || '',
      recruit: typeof d.recruit === 'string' ? d.recruit.trim() : '',
      images: Array.isArray(d.images) ? d.images : [],
      beacon: !!d.beacon,
      completed: isCompleted(node),
      article: articleCovered(article, materials) ? null : article,
      modules,
      materials,
      submap: d.submap || null,
      parentMeta: parentButtonMeta(node),
      // Маркер и короткое имя самой точки — для строки плашки окна (v=178).
      self: tabIconOf(node, {id: node.id}),
      canEdit: canEdit(node.id),
      // Союзы показываем только ВНУТРИ этой же точки: связь с персонажем из
      // другого сюжета в этом окне не к месту (siblingLinks в graph.js).
      characters: chars.map(c => tabIconOf(c, {
        id: c.id, links: siblingLinks(c).map(other => other.id),
      })),
      children: kids.map(c => tabIconOf(c, {id: c.id})),
      roster: rosterOf(node),
      // Мировые точки ветки (сама точка и её потомки) — чьи броски НПС
      // показывает «Игра» сюжета (rolls.json → plots).
      branch: branchOf(node),
    };
  }

  function branchOf(node) {
    const ids = [];
    const visit = (n) => {
      ids.push(n.id);
      n.children.filter(c => c.kind === 'world').forEach(visit);
    };
    visit(node);
    return ids;
  }

  /* Состав для вкладки «♟️ Игра» (v=177, renderGame в node-window.js): все
     персонажи ВЕТКИ — самой точки и её точек-потомков (у Фенома это и Ледо с
     Текилой, и персонажи «Переворота»), по разделу на точку, в порядке
     обхода дерева. Союзы — внутри своего раздела (siblingLinks). */
  function rosterOf(node) {
    const sections = [];
    const visit = (n) => {
      const chars = n.children.filter(c => c.kind === 'character');
      if (chars.length) {
        sections.push({
          id: n.id,
          own: n === node,
          head: n === node ? null : tabIconOf(n, {id: n.id}),
          chars: chars.map(c => tabIconOf(c, {
            id: c.id,
            links: siblingLinks(c).map(other => other.id),
            fullName: c.data.name || '',
            race: c.data.race || '',
            role: c.data.role || '',
          })),
        });
      }
      n.children.filter(c => c.kind === 'world').forEach(visit);
    };
    visit(node);
    return sections;
  }

  /* Окно персонажа (24.09.2026) — то же окно точки, третий слой. В ряду
     переходов: ↑ родитель и союзники (все его links, не только из того же
     сюжета: в окне САМОГО персонажа союз с кем угодно к месту). Союзник —
     замена в том же слое, родитель — закрыть свой слой и перейти к нему (если
     его окно лежит позади, оно просто снова станет видно). */
  function openCharacterNode(node, opts) {
    const allies = node.links || [];
    const view = {
      char: node.data,
      parentMeta: parentButtonMeta(node),
      self: tabIconOf(node, {id: node.id}),
      characters: allies.filter(n => n.kind === 'character').map(n => tabIconOf(n, {id: n.id})),
      children: allies.filter(n => n.kind !== 'character').map(n => tabIconOf(n, {id: n.id})),
      // Имя персонажа по id — «владелец: …» у чужого предмета в «Заметках» (17.10.2026).
      nameOf: (id) => { const n = graphById.get(id); return n && n.kind === 'character' ? String(n.data.name || '') : ''; },
    };
    const go = (id) => { const n = graphById.get(id); if (n) goToNode(n, true); };
    openCharacter(view, {
      onParent: () => { if (!node.parent) return; closeCharacter(); goToNode(node.parent, true, {focusId: node.id}); },
      onCharacter: go,
      // Точка открывается в нижних слоях — окно персонажа над ней надо снять.
      onChild: (id) => { closeCharacter(); go(id); },
    }, opts);
  }

  /* Мировая точка открывается в одном из двух слоёв (см. js/node-window.js):
     обычно в нижнем, но если нижний уже занят ДРУГОЙ точкой — в верхнем,
     поверх неё. Так «сюжет из окна Фенома» ложится на Феном, а не вместо
     него, и закрытие возвращает ровно туда, откуда пришли.
     opts.layer ('phenom' / 'story') — слой задан явно: «назад» восстанавливает
     запись в том слое, где она была. Возвращает слой, куда легло окно. */
  function openWorldNode(node, opts) {
    /* Переход к родителю (первый в ряду переходов). Закрываем только СВОЙ
       слой: если точка открыта из окна родителя, тот всё это время лежал
       позади и просто снова виден; если сама по себе (тап по маркеру),
       goToNode откроет родителя заново. У системы — камера на эту точку. */
    const toParent = (closeSelf) => () => {
      if (!node.parent) return;
      closeSelf();
      goToNode(node.parent, true, {focusId: node.id});
    };
    const handlers = {
      onCharacter: (id) => { const c = graphById.get(id); if (c) goToNode(c, true); },
      onChild: (id) => { const c = graphById.get(id); if (c) goToNode(c, true); },
    };
    const view = worldView(node);
    const lower = openWorldNodeCurrent;
    const upper = opts && opts.layer ? opts.layer === 'story' && isPhenomOpen()
      : isPhenomOpen() && lower && lower.id !== node.id;
    if (upper) {
      openStoryNodeCurrent = node;
      openStory(view, {...handlers, onParent: toParent(closeStory)});
      return 'story';
    }
    handlers.onParent = toParent(closePhenom);
    openWorldNodeCurrent = node;
    if (isStoryOpen()) closeStory();
    if (view.submap) prepareSubmap(node);
    openWorldWindow(view, handlers);
    // Кнопка «Феном» в панели — сразу на схему (своя карта точки).
    if (opts && opts.submap && view.submap) openSubmapView();
    return 'phenom';
  }

  /* Открывает submap-окно ЛЮБОГО маркера с полем "submap" в markers.json
     (сейчас физически это одно и то же окно-вкладыш из js/phenom.js — оно
     показывает схему корабля ship/, см. openSubmapView).
     Персонажи ВНУТРИ этой карты — дети узла в графе с заполненными
     submapX/submapY (см. characters.json): они одновременно рисуются
     орбитой вокруг САМОГО маркера на карте галактики (обычный механизм
     graph.js, ничего специально делать не пришлось) И как отдельные точки
     внутри самого submap-окна — это ДВЕ РАЗНЫЕ вещи сразу, координаты никак
     друг с другом не связаны. Список пересчитывается заново при КАЖДОМ
     открытии — раз он берётся из всего поддерева узла (см.
     collectSubmapCharacters ниже), никакой отдельной регистрации на старте
     страницы не нужно, и это же автоматически работает для любого будущего
     маркера с submap, не только для Фенома. */
  // Персонажи с submapX/submapY ГДЕ УГОДНО в поддереве локации — не только
  // её прямые дети (как Ледо/Текила у Фенома), но и дети её сюжетов
  // (14.09.2026, по просьбе игрока: персонаж сюжета, привязанного к
  // локации, должен быть виден и на карте самой локации — выпадающий
  // список и маркер поверх тайлов). Рекурсивно, а не только на 1 уровень
  // вниз — сюжет тоже может быть чьим-то ребёнком глубже.
  function collectSubmapCharacters(node) {
    const result = [];
    node.children.forEach(child => {
      if (child.kind === 'character' && typeof child.data.submapX === 'number' && typeof child.data.submapY === 'number') {
        result.push(child);
      }
      result.push(...collectSubmapCharacters(child));
    });
    return result;
  }

  /* Какие точки открыты сейчас в нижнем и верхнем слоях — для кнопок
     «✏️ Правка» и перехода к родителю. */
  let openWorldNodeCurrent = null;
  let openStoryNodeCurrent = null;
  // Граф по id — окну точки нужно уметь перейти к ребёнку/персонажу по одному id.
  let graphById = new Map();

  // Персонажи внутри тайловой карты — только для точки со своей картой.
  function prepareSubmap(node) {
    const mapChars = collectSubmapCharacters(node);
    const byId = new Map(mapChars.map(c => [c.id, c]));
    setSubmapCharacters(
      mapChars.map(c => ({id: c.id, name: nodeTitle(c), image: c.data.image || '', x: c.data.submapX, y: c.data.submapY})),
      (id) => { const c = byId.get(id); if (c) openNode(c); }
    );
  }

  // Точке без маркера на карте (onMap: false, см. js/graph.js) лететь некуда —
  // позиции у неё нет вообще, открываем её окно сразу. instant — см.
  // focusAndOpen выше: передаётся дальше без изменений.
  // opts — передаются в openNode (у системы: focusId — на какую точку внутри навести камеру).
  const systemOf = node => { for (let n = node.parent; n; n = n.parent) if (n.kind === 'system') return n; return null; };
  function goToNode(node, instant, opts) {
    const targetSys = node.mapHidden && node.kind !== 'system' ? systemOf(node) : null;
    if (isSystemOpen()) {
      if (targetSys) {
        if (getOpenSystem()?.slug !== targetSys.data.slug || isSystemNodesOpen()) {
          openNode(targetSys, {focusId: node.id});
          if (!opts?.showOnly) openNode(node, opts);
        } else {
          void openSystem(targetSys.data.title, {focusId: node.id});
          if (!opts?.showOnly) openNode(node, opts);
        }
        return;
      }
      if (isSystemNodesOpen() || node.mapHidden) { openNode(node, opts); return; }
    }
    if (!node.onMap) { openNode(node, opts); return; }
    /* В режиме "Ноды" весь граф помещается в кадр целиком (камера наведена на
       кластер), так что лететь некуда — перелёт только сдвинул бы кластер под
       уже открывшимся окном, а после его закрытия игрок обнаружил бы граф не
       там, где оставил. Открываем сразу. */
    if (viewMode === 'nodes') {
      openNode(node, opts);
      return;
    }
    /* Закрытая система (ночной аудит, п.4): перелёт к её звезде, потом вид системы с камерой на точке, поверх — окно
       точки; opts.showOnly («на карте» из поиска) — только система, без окна. */
    if (targetSys) {
      focusAndOpen(node.x, node.y, () => {
        openNode(targetSys, {focusId: node.id});
        if (!(opts && opts.showOnly)) openNode(node, opts);
      }, instant);
      return;
    }
    focusAndOpen(node.x, node.y, () => openNode(node, opts), instant);
  }

  /* Нити между узлами: сплошная к родителю, пунктирная к союзнику (см.
     .map-thread в css/styles.css). Обычные статичные <line> — по цене это
     то же самое, что любая другая векторная линия на карте, дорог тут текст
     и SVG-фильтры, а не линии (грабли №15/18). Рисуются ДО маркеров, чтобы
     лежать под ними. */
  function renderThreads(threads) {
    threads.forEach(t => {
      const line = document.createElementNS(ns, 'line');
      // .far — союз между точками на разных концах карты (MAP_LINK_REACH в
      // graph.js): на карте такая нить не рисуется, только в режиме нод.
      // .nodes-only — нить к системе или точке внутри неё (на карте их нет).
      // .detail — нить, у которой хотя бы один конец персонаж: на общем виде
      // персонажа нет, и нить вела бы в пустоту (см. DETAIL_WIDTH ниже).
      const detail = t.a.kind === 'character' || t.b.kind === 'character';
      line.setAttribute('class', (t.kind === 'link' ? `map-thread link${t.far ? ' far' : ''}` : 'map-thread')
        + (t.nodesOnly ? ' nodes-only' : '') + (detail ? ' detail' : ''));
      // Координаты не проставляем здесь: нить знает только СВОИ УЗЛЫ (t.a/t.b,
      // см. buildThreads в graph.js), а конкретные числа ставит
      // applyGraphPositions() — и при первой отрисовке, и в каждом кадре
      // перелёта между режимами.
      t.__el = line;
      graphLayer.appendChild(line);
    });
  }

  /* Как выглядит маркер точки — форма, цвета, картинка, маяк. Одно и то же для
     маркера на карте, значка у подписи системы и маркера внутри окна системы. */
  function nodeIconOptions(node) {
    // Точка с маяком берёт «сюжетные» цвета — круг, золотое кольцо, лиловая
    // заглушка: галочка маяка это единственное, что осталось от прежнего
    // отдельного типа «сюжет» (23.09.2026).
    const withBeacon = node.kind === 'world' && node.data.beacon;
    const style = withBeacon ? BEACON_STYLE : (NODE_STYLE[node.kind] || NODE_STYLE.world);
    const form = node.kind === 'world' ? worldShape(node) : {shape: style.shape, aspect: 1};
    return {
      image: nodeImage(node), shape: form.shape, aspect: form.aspect,
      // Мини-карта системы вписывается в кружок целиком и превращается в
      // тёмное пятно — приближаем её арт внутри маркера (20.09.2026, по
      // просьбе игрока: должно быть видно центральную звезду и её подпись).
      imageZoom: node.kind === 'system' ? SYSTEM_ART_ZOOM : 1,
      dotFill: isCompleted(node) ? COMPLETED_COLOR : (node.data.color || style.dotFill),
      dotStroke: style.dotStroke,
      ringColor: isCompleted(node) ? COMPLETED_COLOR : (node.data.color || style.ringColor),
      // Завершённая точка — без маяка и серая: зовёт «сюда, тут идёт игра»
      // только то, что ещё идёт.
      beacon: withBeacon && !isCompleted(node) ? (node.data.color || style.ringColor) : null,
    };
  }

  function renderNodes(nodes) {
    nodes.forEach(node => {
      if (!node.onMap) return; // живёт только внутри окна родителя, маркера на карте нет
      // Иконка всегда рисуется в КАРТОЧНОМ размере (node.size); укрупнение в
      // режиме нод делается масштабом самой группы в applyGraphPositions —
      // так один и тот же <g> годится для обоих режимов, и его не нужно
      // перерисовывать на переключении (а заодно маркер плавно растёт прямо
      // во время перелёта, что и просил игрок).
      node.__el = createMapIcon({
        ...nodeIconOptions(node),
        x: node.x, y: node.y, size: node.size,
        onTap: () => {
          if (mapPickHandler) { finishMapPick({x: node.x, y: node.y}); return; }
          if (calibMode) { showCalib(node.x, node.y); return; }
          tapPulse(node);
          goToNode(node);
        },
        // Долгое нажатие — переход между нодами и картой прямо к этому маркеру
        // (locateNode). Во время выбора места/калибровки — обычный тап.
        onLongPress: () => {
          if (mapPickHandler || calibMode) return false;
          locateNode(node);
        },
      });
      // Картинка обесцвечивается в css (.map-node-completed image) — фильтр
      // только на маленькой <image>, не на всей группе (грабли №17).
      if (isCompleted(node)) node.__el.classList.add('map-node-completed');
      // Система и всё внутри неё — только в нодах (на карте вместо них значки у подписи).
      if (node.mapHidden) node.__el.classList.add('nodes-only');
      // Персонаж виден только на близком кадре — см. DETAIL_WIDTH ниже.
      if (node.kind === 'character') node.__el.classList.add('map-node-detail');
    });
  }

  function isCompleted(node) {
    return node.kind === 'world' && node.data.completed === true;
  }

  /* ============================================================
     Уровень детализации карты (24.09.2026, v=135)

     Замер общего вида (кадр 588 единиц, панель 754 px): 27 маркеров в кадре,
     медиана размера 3.8 px, медианный просвет до соседа 1.2 px. Из этих 27
     двадцать два — персонажи (2.42 единицы = 3.1 px): их нельзя ни
     разглядеть, ни попасть по ним пальцем, но место они занимают и просвет у
     соседей съедают. Убрать их с общего вида — 13 маркеров вместо 35.

     Поэтому персонажи (и нити к ним) показываются только на кадре не шире
     DETAIL_WIDTH, а на общем виде вместо них у родителя счётчик «+N» — та же
     мысль, что у значков рядом с подписями систем (renderSystemBadges):
     «тут есть ещё, приблизься».

     ⚠️ Порог обязан быть ЗАМЕТНО больше кадров, на которые камера встаёт
     сама: FOCUS_WIDTH (80) при тапе по маркеру и LOCATE_WIDTH (160) при
     долгом нажатии. Иначе игрок прилетал бы к персонажу, которого в этот
     момент не видно.
     ⚠️ Режима нод это не касается вообще — там свой кадр и свои размеры
     (см. :not(.nodes-mode) в css/styles.css).
     ⚠️ Персонаж БЕЗ родителя (корневой, стоит на своих x/y) на общем виде
     просто пропадёт, и счётчик ему повесить некуда — сейчас таких нет, но
     если появятся, придётся решать отдельно.
     ============================================================ */
  /* ⚠️ Порог — НЕ фиксированное число единиц (так было в первой версии, 180).
     Масштаб карты задаёт КОРОТКАЯ сторона панели: viewBox квадратный и
     вписывается целиком (`preserveAspectRatio="xMidYMid meet"`), поэтому
     px на единицу = min(ширина, высота) / ширина кадра. Замерено: на
     414×896 это 0.704, на 760×800 — 1.29, то есть при ОДНОМ И ТОМ ЖЕ кадре
     маркер на телефоне вдвое мельче, чем на компьютере. Фиксированные 180
     единиц означали «персонаж появляется при 11 px» на компьютере и
     «при 5.6 px» на телефоне — на телефоне порог не работал вовсе.

     Поэтому считаем наоборот: персонаж показывается, когда он ДОРОС до
     DETAIL_MIN_PX на экране. Ширина кадра из этого выводится (`detailWidth`)
     и пересчитывается вместе с размером панели.

     ⚠️ Нижняя граница — кадр, на который камера встаёт САМА при тапе по
     маркеру (FOCUS_WIDTH). Она главнее: если бы порог оказался уже него,
     игрок прилетал бы к персонажу, которого в этот момент не видно. На
     телефоне срабатывает именно она (88 единиц против 45 «по пикселям»), на
     компьютере — пиксельная (92). То есть на обоих устройствах персонажи
     появляются примерно на кадре тапа, как и просил игрок. */
  const DETAIL_MIN_PX = 22;
  const DETAIL_FOCUS_MARGIN = 1.1;
  let charUnitSize = 2.42;   // реальный размер берётся из графа, см. graphReady
  let detailWidth = FOCUS_WIDTH * DETAIL_FOCUS_MARGIN;

  /* Высота цифр счётчика — доля размера маркера-родителя, в ЕДИНИЦАХ КАРТЫ:
     счётчик масштабируется вместе с маркером, как его часть.
     ⚠️ Была версия с постоянным размером на экране (10 px на любом зуме) —
     отказались по замечанию игрока (24.09.2026): при отдалении маркеры
     мельчали, а цифры нет, и на общем виде «+9» оказывался крупнее самих
     маркеров и мешал обзору. На общем виде цифра почти не читается — это
     осознанно: она там декорация «тут есть ещё», читается она на подлёте
     (на пороге детализации «+9» у «Переворота» — около 10 px). */
  const DETAIL_BADGE_FONT = 0.5;
  let detailFar = null;

  function computeDetailWidth() {
    const byPixels = paneMin ? charUnitSize * paneMin / DETAIL_MIN_PX : 0;
    detailWidth = Math.max(FOCUS_WIDTH * DETAIL_FOCUS_MARGIN, byPixels);
  }

  function syncDetailLevel(vb) {
    const far = vb.w > detailWidth;
    // Вызывается на КАЖДОМ кадре жеста, поэтому класс трогаем только в тот
    // единственный кадр, где кадр реально пересёк порог.
    if (far !== detailFar) {
      detailFar = far;
      svg.classList.toggle('detail-far', far);
    }
  }

  /* Короткая сторона панели в пикселях. viewBox квадратный и вписывается
     целиком (preserveAspectRatio meet), значит масштаб задаёт именно она.
     ⚠️ Меряется у КОНТЕЙНЕРА и кэшируется, а не читается каждый кадр: у
     самого <svg> clientWidth вообще 0 (размер ему даёт css контейнера), а
     чтение геометрии в кадре, где только что поменялся viewBox, — это
     принудительный пересчёт всей сцены, ровно то, на чём мы уже обжигались
     на затухании карты (грабли в разделе про режим нод). */
  let paneMin = 0;
  function measurePane() {
    paneMin = Math.min(container.clientWidth || 0, container.clientHeight || 0);
    computeDetailWidth();
    // Порог переехал вместе с размером панели — пересчитываем и сам признак,
    // иначе после поворота телефона слой детализации остался бы от прежнего.
    if (detailFar !== null) syncDetailLevel(pz.getViewBox());
    if (labelLodReady) syncLabelLod(pz.getViewBox());
  }
  window.addEventListener('resize', measurePane);

  /* Подписи систем — по читаемости (26.09.2026, v=161, идея игрока).

     Все ~1600 подписей систем в экспорте StellarMaps одного кегля — 3 единицы
     карты. На общем виде телефона это 4–5 px на экране, на максимальном
     отдалении компьютера — 4–6: прочитать нельзя, а место и кадр они
     занимают (на общем виде мелкие подписи — ~20% стоимости кадра, см.
     «Производительность» в CLAUDE.md). Поэтому мелкие подписи
     (`.map-label-minor`) видны, только когда буквы доросли до LABEL_SHOW_PX,
     и плавно гаснут/проявляются (css, `.labels-far`; как именно и почему
     тень подписей заменена обводкой — там же). Названия фракций и
     бирюзовые подписи готовых систем (`.map-label-major`) видны всегда —
     по ним видно, что где и что можно открыть.

     Порог в пикселях, а не в ширине кадра — по той же причине, что у слоя
     детализации выше: масштаб задаёт короткая сторона панели. Разные числа
     для пальца и мыши: телефон держат ближе и экран у него плотнее; на
     мониторе нужно крупнее. Скрываются подписи на полпикселя раньше, чем
     появляются, — иначе на самой границе они мигали бы от каждого движения.

     ⚠️ Первая версия (6 / 6.5 px, opacity на КАЖДОЙ подписи) лагала при
     отдалении (замечание игрока). Замер (Edge без окна, 1250×625, варианты
     вперемешку): сами подписи на экране — +1.5 мс на кадр при зуме и
     панораме, дорогим было УГАСАНИЕ — opacity у 668 подписей = 668 слоёв,
     12–13 мс на кадр все 0.35 с, как раз в момент отдаления. Поэтому:
     - мелкие подписи собраны в ОДНУ группу (`.map-labels-minor`), гаснут
       fill-/stroke-opacity группы (наследуются, слоёв нет); тень подписей
       заменена обводкой, иначе она оставалась чёрными полосами — см. css;
     - порог выше (7 / 8 px): буквы действительно читаются, и появляются
       подписи, когда их на экране уже меньше.
     Отсекать подписи за краем экрана вручную («как в играх») проверяли — не
     помогает (−0.8 мс): браузер и так не рисует то, чего не видно. Раскладка
     шрифта при смене масштаба — <1 мс, text-rendering: geometricPrecision
     ничего не даёт. */
  const LABEL_UNITS = 3;
  // 7 / 8 → 6.5 / 7 (v=165, игрок: «прятать чуть позже»).
  const LABEL_SHOW_PX = matchMedia('(pointer: coarse)').matches ? 6.5 : 7;
  const LABEL_HIDE_PX = LABEL_SHOW_PX - 0.5;
  /* ⚠️ v=187, замер на телефоне игрока: группе с display:none этого мало —
     Chrome всё равно обходит каждую из ~1600 подписей внутри на каждом кадре
     жеста (общий вид: 12% пропущенных кадров, спрятать сами подписи — 2.6%,
     а на экране одно и то же). Поэтому после угасания (LABEL_FADE_MS, как
     transition в css) прячем ещё и каждую подпись — класс `labels-gone`.
     Возвращаются сразу, вместе со снятием labels-far. */
  const LABEL_FADE_MS = 260;
  let labelsFar = null, labelsGoneTimer = 0;
  function syncLabelLod(vb) {
    if (!paneMin) return;
    const px = LABEL_UNITS * paneMin / vb.w;
    const far = labelsFar ? px < LABEL_SHOW_PX : px < LABEL_HIDE_PX;
    if (far !== labelsFar) {
      labelsFar = far;
      svg.classList.toggle('labels-far', far);
      clearTimeout(labelsGoneTimer);
      if (far) labelsGoneTimer = setTimeout(() => svg.classList.add('labels-gone'), LABEL_FADE_MS);
      else svg.classList.remove('labels-gone');
    }
  }
  // Мелкие — все подписи систем, кроме названий фракций (Impact/крупные) —
  // тот же признак, что в setupSystemLabels. Готовые системы setupSystemLabels
  // позже вынет из группы и переведёт в major. Собираем сразу, до первой
  // отрисовки, чтобы на телефоне подписи не мелькнули и не погасли на старте.
  // Группа встаёт перед названиями фракций: в экспорте подписи шли вперемешку
  // со значками звёзд, теперь лежат над ними (как и положено подписям), но
  // по-прежнему под маской краёв и маркерами.
  const minorLabels = document.createElementNS(ns, 'g');
  minorLabels.setAttribute('class', 'map-labels-minor');
  const minorTexts = [...svg.querySelectorAll('text[font-family]')].filter(t =>
    t.getAttribute('font-family') !== 'Impact' && parseFloat(t.getAttribute('font-size') || '0') < 4.5);
  if (minorTexts.length) {
    const host = minorTexts[0].parentNode;
    host.insertBefore(minorLabels, host.querySelector(':scope > text[font-family="Impact"]'));
    minorTexts.forEach(t => {
      t.classList.add('map-label-minor');
      /* Звезда системы — <use> прямо перед подписью в экспорте. Запоминаем
         её центр ДО переноса подписи в группу (v=201, аудит 04.10.2026): после
         переноса previousElementSibling — соседняя подпись или чужой значок,
         и точка, привязанная к Денебу, улетала к звезде в (53, 53). */
      const icon = t.previousElementSibling;
      if (icon && icon.tagName.toLowerCase() === 'use') {
        const v = ['x', 'y', 'width', 'height'].map(k => parseFloat(icon.getAttribute(k)));
        if (v.every(isFinite)) t.__star = {x: v[0] + v[2] / 2, y: v[1] + v[3] / 2};
      }
      if (t.parentNode === host) minorLabels.appendChild(t);
    });
  }
  measurePane();
  labelLodReady = true;
  syncLabelLod(pz.getViewBox());

  /* Сколько персонажей прячется ПОД этой точкой — вся ветка вниз, а не только
     прямые дети: персонаж персонажа скрыт так же. Ребёнок-НЕ-персонаж виден
     сам и получит собственный счётчик, поэтому вглубь него не идём. */
  function hiddenCharCount(node) {
    let n = 0;
    node.children.forEach(c => {
      if (c.onMap === false || c.kind !== 'character') return;
      n += 1 + hiddenCharCount(c);
    });
    return n;
  }

  function renderDetailBadges(nodes) {
    nodes.forEach(node => {
      if (!node.__el || node.kind === 'character' || node.mapHidden) return;
      const count = hiddenCharCount(node);
      if (!count) return;
      const size = node.size * DETAIL_BADGE_FONT;
      const t = document.createElementNS(ns, 'text');
      // map-label-major — чтобы счётчик не мигал на каждом перетаскивании
      // вместе с мелкими подписями карты (см. .panning в css).
      t.setAttribute('class', 'map-detail-badge map-label-major');
      t.setAttribute('font-size', size);
      // ⚠️ Толщина обводки — атрибутом, в css её нет: правило таблицы стилей
      // сильнее атрибута-презентации (та же грабля, что с нитями в окне системы).
      t.setAttribute('stroke-width', size * 0.14);
      t.setAttribute('x', node.size * (node.aspect || 1) / 2 + size * 0.2);
      t.setAttribute('y', -(node.size / 2 + size * 0.25));
      t.textContent = `+${count}`;
      node.__el.appendChild(t);
    });
  }

  function wireStoryWindows(graph) {
    // instant: true — переход из уже открытого окна точки (тап по портрету
    // персонажа), карта позади него не видна, долгий перелёт ни к чему.
    setCharacterNavigator(id => {
      const node = graph.get(id);
      if (node) goToNode(node, true);
    });
  }

  /* ============================================================
     Системы как места сюжетов (17.09.2026)

     Точка с "parent": "system:<слаг>" живёт ВНУТРИ системы: на карте галактики
     её маркера нет, вместо него — значок справа от подписи системы (как значки
     у названий систем в самой Stellaris), по значку на каждую точку. В окне
     системы — маркер на systemX/systemY (единицы SVG системы) и вкладка в
     таб-баре. В нодах — обычный кластер: система → сюжет → персонажи.
     ============================================================ */

  /* Маркеры внутри системы: размер в единицах САМОЙ системы, но с окном
     допустимого размера НА ЭКРАНЕ (20.09.2026, вторая попытка — первая
     развалилась, см. ниже).

     ⚠️ Главное правило: маркер, кольцо его детей и нити к ним — ОДНО созвездие
     и масштабируются ТОЛЬКО ЦЕЛИКОМ, одним `scale()` на группе. В первой
     версии потолок ужимал сами иконки, а кольцо и нити оставались в единицах
     системы — на четырёхкратном приближении маркеры были 44 px, а нить между
     ними 162 px (замер), то есть дети улетали от родителя тем дальше, чем
     ближе камера («линии очень далеко от центрального маркера»). Там же
     терялась иерархия: потолок упирал и родителя (50 ед.), и ребёнка (27.5)
     в одно и то же число пикселей, и они становились одинаковыми.

     ⚠️ Размер — ЧИСЛО ЕДИНИЦ, а не доля стороны системы, как было. Доля не
     годится: viewBox у систем разный (1000 у G-UX71, 1200 у остальных), а
     сам рисунок везде в одном масштабе — звезда r≈8, планеты r≈2..8, подписи
     font-size 10. Маркер в 36 единиц — это чуть больше двух звёзд, то есть
     он читается как объект системы, а не накрывает её целиком (5% от 1000
     давали 50 единиц — три звезды, отсюда «слишком огромные»).

     ⚠️ Почему вообще окно, а не чистый «как на карте галактики». Кадр системы
     меняется в разы сильнее галактического (zoomInLimit ниже + сам рисунок
     занимает то весь viewBox, то его четверть — у Тау Кита содержимое в
     радиусе 130 из 600), а работа этого маркера — показать аватар, и ему
     нужно примерно постоянное число пикселей. Внутри окна созвездие живёт в
     единицах системы и растёт/мельчает вместе с картой, как любой маркер
     проекта; упёрлось в край окна — держит размер, по-прежнему целиком. */
  const SYSTEM_MARKER_UNITS = 36;
  const SYSTEM_MARKER_MIN_PX = 26;
  const SYSTEM_MARKER_MAX_PX = 42;
  // Ребёнок маркера (персонаж сюжета) мельче родителя — та же доля, что в графе.
  const SYSTEM_CHILD_SHRINK = 0.55;
  // Просвет между родителем и кольцом его детей, в долях размера родителя.
  const SYSTEM_RING_GAP = 0.35;
  // Ширина кадра (доля всей системы), на которую камера подлетает к маркеру.
  const SYSTEM_FOCUS_SHARE = 0.35;

  function hasSystemPlace(node) {
    return typeof node.data.systemX === 'number' && typeof node.data.systemY === 'number';
  }

  function wireSystemWindows(graph) {
    // Камера на точке — или на её ближайшем предке со своим местом в системе (персонаж сюжета внутри системы; аудит, п.4).
    const placed = node => { for (let n = node; n && n.kind !== 'system'; n = n.parent) if (hasSystemPlace(n)) return n; return null; };
    const focusIn = (sys, node, duration) => {
      const at = placed(node);
      if (!sys || !sys.pz || !at) return;
      const full = sys.pz.getInitialViewBox().w;
      const w = Math.min(sys.pz.getViewBox().w, full * SYSTEM_FOCUS_SHARE);
      sys.pz.focusOn(at.data.systemX, at.data.systemY, w, duration);
    };

    setSystemDecorator(({slug, svg: sysSvg, pz: sysPz, focusId}) => {
      const sysNode = graph.get('system:' + slug);
      const inside = sysNode ? sysNode.children : [];
      setSystemTabs(inside.map(c => tabIconOf(c, {id: c.id, x: c.data?.systemX, y: c.data?.systemY})), (id) => {
        const node = graph.get(id);
        if (!node) return;
        focusIn(getOpenSystem(), node, 0);
        selectSystemMarker(node.id);
      });

      if (sysSvg) drawSystemMarkers(sysSvg, sysPz, inside);

      if (focusId && graph.has(focusId)) focusIn({pz: sysPz}, graph.get(focusId), 600);
    });

    const markerKindLabel = node => {
      if (node.kind === 'character') return 'Персонаж';
      if (node.data?.submap) return 'Локация с картой';
      if (node.data?.story || node.data?.beacon) return 'Сюжет';
      if (node.data?.location) return 'Локация';
      return 'Маркер';
    };
    setSystem3DMarkersProvider((slug) => {
      const sysNode = graph.get('system:' + slug);
      const inside = sysNode ? sysNode.children : [];
      const markers = [];
      const links = [];
      inside.filter(hasSystemPlace).forEach(root => {
        const layout = layoutSubtree(root, root.data.systemX, root.data.systemY, 0.85);
        layout.nodes.forEach(({ node, depth, x, y }) => {
          const icon = tabIconOf(node, { id: node.id });
          const isChar = node.kind === 'character';
          const scale = depth === 0 ? 1.3 : depth === 1 ? 0.9 : 0.62;
          const parentNode = node.parent && node.parent.kind !== 'system' ? node.parent : null;
          markers.push({
            id: node.id,
            name: shortName(node),
            fullName: node.data?.title || node.data?.name || shortName(node),
            color: icon.ring || '#7fe0ff',
            image: icon.image || '',
            x,
            y,
            scale,
            minor: isChar,
            lazyImage: isChar,
            worldMarker: true,
            markerKind: isChar ? 'character' : 'world',
            subtitle: markerKindLabel(node),
            hasSubmap: !!node.data?.submap,
            isLocation: !!node.data?.location,
            isStory: !!(node.data?.story || node.data?.beacon),
            parentId: parentNode ? parentNode.id : null,
            parentName: parentNode ? shortName(parentNode) : '',
            contents: (node.children || []).map(child => ({
              id: child.id,
              name: shortName(child),
              kindLabel: markerKindLabel(child),
            })),
          });
        });
        layout.threads.forEach(t => links.push(t));
      });
      return {
        markers,
        links,
        openMarker: (id, opts) => {
          const node = graph.get(id);
          if (node) openNode(node, opts);
        },
        openShipArticle: (ship, sysSlug) => openShipBodyWindow(ship, sysSlug),
        openLocationArticle: (site, body, sysSlug) => openLocationArticleWindow(site, body, sysSlug),
      };
    });
  }

  /* Маркеры внутри окна системы: сама точка на своих systemX/systemY и её дети
     кольцом вокруг неё — ровно как на карте галактики, где персонажи стоят на
     орбите вокруг своего сюжета (20.09.2026, по просьбе игрока: «вокруг маркера
     в системе нет его детей»). Своих координат у детей нет и не нужно — место
     в системе задаётся только родителю, остальное считается от него.
     ⚠️ Рисуется заново при КАЖДОМ открытии окна (раньше — один раз на SVG, по
     флагу): состав детей и их аватары меняются через редактор, а SVG системы
     переиспользуется. */
  function drawSystemMarkers(sysSvg, sysPz, inside) {
    // Повторное открытие той же системы карту не пересоздаёт (см. openSystem),
    // поэтому старых наблюдателей надо снять руками — иначе на том же SVG их
    // копилось по одному на открытие.
    (sysSvg.__markerObservers || []).forEach(o => o.disconnect());
    sysSvg.querySelectorAll('.system-markers').forEach(el => el.remove());
    const placed = inside.filter(hasSystemPlace);
    if (!placed.length) return;

    const layer = document.createElementNS(ns, 'g');
    layer.setAttribute('class', 'system-markers');
    sysSvg.appendChild(layer);

    const size = SYSTEM_MARKER_UNITS;
    const childSize = size * SYSTEM_CHILD_SHRINK;
    const ringGap = size / 2 + size * SYSTEM_RING_GAP + childSize / 2;

    /* Одно созвездие = одна группа: родитель в её начале координат, дети и
       нити — вокруг него в ТЕХ ЖЕ локальных единицах. Масштаб задаётся всей
       группе разом, поэтому нить физически не может отвязаться от маркера:
       расстояние до ребёнка ужимается ровно во столько же раз, во сколько сам
       маркер (в первой версии ужимались только иконки, см. комментарий выше). */
    const clusters = placed.map(node => {
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('class', 'system-cluster');
      layer.appendChild(g);
      // Нити — отдельной группой ПОД маркерами, как #graphLayer на карте.
      const threads = document.createElementNS(ns, 'g');
      g.appendChild(threads);

      const cluster = {g, x: node.data.systemX, y: node.data.systemY, k: 1};
      const kids = node.children.filter(c => c.onMap !== false);
      // Кольцо шире, если детей много: иначе на 10+ персонажах они налезли бы
      // друг на друга (та же мысль, что ringRadius в graph.js, только проще —
      // тут одно кольцо, без поддеревьев).
      const radius = Math.max(ringGap, kids.length * childSize * 1.15 / (2 * Math.PI));
      // Начинаем сверху и идём по часовой — тот же порядок, что у колец в
      // графе (в SVG y растёт вниз, см. js/graph.js).
      kids.forEach((child, i) => {
        const a = -Math.PI / 2 + (2 * Math.PI * i) / kids.length;
        const lx = radius * Math.cos(a), ly = radius * Math.sin(a);
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('class', 'map-thread');
        line.setAttribute('x1', 0); line.setAttribute('y1', 0);
        line.setAttribute('x2', lx); line.setAttribute('y2', ly);
        /* Толщина — от размера маркера: .map-thread в CSS посчитана в единицах
           карты галактики, а тут единицы системы, их в кадре в разы больше.
           ⚠️ Именно style, а не setAttribute: правило таблицы стилей сильнее
           атрибута-презентации, и нити в системе оставались теми же 0.25
           единицы — волосок, который вдобавок не менялся вместе с маркером. */
        line.style.strokeWidth = childSize * 0.07;
        threads.appendChild(line);
        addSystemMarker(g, child, lx, ly, childSize, cluster);
      });
      addSystemMarker(g, node, 0, 0, size, cluster);
      return cluster;
    });

    /* Окно размера на экране. Внутри него масштаб 1 — созвездие просто часть
       карты системы и ездит вместе с ней; за краями окна оно целиком ужимается
       или растягивается ровно во столько раз, во сколько вышло за край.
       Функция от масштаба непрерывная (на самой границе k = 1), поэтому в
       момент включения потолка маркер не прыгает. */
    /* Размер окна — из ResizeObserver, а не clientWidth на каждом кадре жеста
       (v=202, аудит: чтение геометрии сразу после смены viewBox — пересчёт
       сцены), и transform пишется, только когда масштаб изменился. */
    let paneW = 0, paneH = 0, lastK = NaN;
    const rescale = () => {
      const vb = sysSvg.viewBox.baseVal;
      // ⚠️ Размер окна системы в пикселях — обязательное условие: до первой
      // раскладки он нулевой, и «дорасти до минимума» превращалось в scale в
      // сотни раз (прежний потолок такого не ловил: он умел только ужимать).
      if (!paneW || !paneH || !vb.width || !vb.height) return;
      const px = size * Math.min(paneW / vb.width, paneH / vb.height);
      const k = px > SYSTEM_MARKER_MAX_PX ? SYSTEM_MARKER_MAX_PX / px
              : px < SYSTEM_MARKER_MIN_PX ? SYSTEM_MARKER_MIN_PX / px : 1;
      if (k === lastK) return;
      lastK = k;
      clusters.forEach(c => {
        c.k = k;
        c.g.setAttribute('transform', `translate(${c.x} ${c.y})` + (k !== 1 ? ` scale(${k})` : ''));
      });
    };
    paneW = sysSvg.clientWidth; paneH = sysSvg.clientHeight;
    rescale();
    const onViewBox = new MutationObserver(rescale);
    onViewBox.observe(sysSvg, {attributes: true, attributeFilter: ['viewBox']});
    // Размер окна тоже меняет масштаб на экране: поворот телефона, открытие
    // клавиатуры. Первый вызов приходит сразу после раскладки — им же и
    // считается масштаб, если к моменту отрисовки размера ещё не было.
    const onSize = new ResizeObserver(entries => {
      const r = entries[entries.length - 1].contentRect;
      paneW = r.width; paneH = r.height;
      rescale();
    });
    onSize.observe(sysSvg);
    sysSvg.__markerObservers = [onViewBox, onSize];
  }

  /* x/y — ЛОКАЛЬНЫЕ координаты внутри созвездия (у родителя 0,0). Настоящее
     место ребёнка в системе зависит от текущего масштаба группы, поэтому для
     выбора места (редактор) оно считается в момент тапа, а не при отрисовке. */
  function addSystemMarker(layer, node, x, y, size, cluster) {
    const el = createMapIcon({
      ...nodeIconOptions(node),
      x, y, size, container: layer,
      onTap: () => {
        if (trySystemPick({x: cluster.x + x * cluster.k, y: cluster.y + y * cluster.k})) return;
        selectSystemMarker(node.id);
      },
      // Долгое нажатие — как на карте: к этой точке в нодах (20.09.2026).
      // Окно системы при этом закрывается, иначе граф оказался бы под ним.
      onLongPress: () => {
        if (isSystemPicking()) return false;
        closeSystem();
        locateNode(node);
      },
    });
    if (isCompleted(node)) el.classList.add('map-node-completed');
    return el;
  }

  /* Значки у подписи системы на карте галактики — по одному на точку внутри,
     слева направо от конца подписи. Кладутся в SVG рядом с самой подписью, а не
     в слой графа: так режим нод прячет их вместе с картой (он оставляет только
     #graphLayer), а «Графика» и 🏷️ — нет. Тап — окно системы с камерой на этой
     точке, долгое нажатие — к этой точке в нодах. */
  const SYSTEM_BADGE_SIZE = 3.2;
  const SYSTEM_BADGE_GAP = 0.45;
  const SYSTEM_BADGE_MAX = 5;
  /* Куда по высоте ставить значок относительно рамки подписи. Ровно по
     середине рамки (0.5) значок сидит НИЖЕ букв: в getBBox у текста есть ещё
     место под выносные элементы, а в названиях систем их нет. 0.42 — центр
     самих заглавных букв (20.09.2026, по просьбе игрока «поровнее»). */
  const SYSTEM_BADGE_BASELINE = 0.42;
  let labelsBySlug = new Map();

  function renderSystemBadges(graph) {
    graph.forEach(sys => {
      if (sys.kind !== 'system') return;
      const inside = sys.children.filter(c => c.onMap !== false && c.mapHidden);
      const texts = (labelsBySlug.get(sys.data.slug) || []).filter(t => t.style.display !== 'none');
      if (!inside.length || !texts.length) return;
      const last = texts[texts.length - 1];
      let box;
      try { box = texts[0].getBBox(); } catch (e) { return; }
      const group = document.createElementNS(ns, 'g');
      group.setAttribute('class', 'system-badges');
      last.parentNode.insertBefore(group, last.nextSibling);

      const cy = box.y + box.height * SYSTEM_BADGE_BASELINE;
      const step = SYSTEM_BADGE_SIZE + SYSTEM_BADGE_GAP;
      const x0 = box.x + box.width + SYSTEM_BADGE_GAP + SYSTEM_BADGE_SIZE / 2;
      inside.slice(0, SYSTEM_BADGE_MAX).forEach((node, i) => {
        const el = createMapIcon({
          ...nodeIconOptions(node),
          x: x0 + i * step, y: cy, size: SYSTEM_BADGE_SIZE, container: group,
          onTap: () => {
            if (mapPickHandler) { finishMapPick({x: sys.x, y: sys.y}); return; }
            if (calibMode) { showCalib(sys.x, sys.y); return; }
            goToNode(sys, false, {focusId: node.id});
          },
          onLongPress: () => {
            if (mapPickHandler || calibMode) return false;
            locateNode(node);
          },
        });
        if (isCompleted(node)) el.classList.add('map-node-completed');
      });
      const extra = inside.length - SYSTEM_BADGE_MAX;
      if (extra > 0) {
        const more = document.createElementNS(ns, 'text');
        more.setAttribute('x', x0 + SYSTEM_BADGE_MAX * step - SYSTEM_BADGE_SIZE / 2);
        more.setAttribute('y', cy);
        more.setAttribute('dominant-baseline', 'central');
        more.setAttribute('font-size', SYSTEM_BADGE_SIZE * 0.9);
        more.setAttribute('fill', '#AFEEEE');
        more.setAttribute('class', 'map-label-major system-badges-more');
        more.textContent = `+${extra}`;
        group.appendChild(more);
      }
    });
  }

  /* ============================================================
     Режимы просмотра: "Карта" и "Ноды" (15.09.2026)

     У каждого узла ДВЕ посчитанные позиции — карточная (mapX/mapY, корни на
     своих координатах из JSON) и графовая (graphX/graphY, всё собрано
     компактным кластером в центре, см. layoutGraphView в js/graph.js).
     Карточная считается при загрузке, графовая — при первом показе графа
     (ensureGraphLayout, с 02.11.2026); обе заморожены; x/y узла — это "где он
     сейчас", то есть текущий режим либо промежуточный кадр перелёта между
     ними. Благодаря этому весь остальной код (goToNode, focusAndOpen, клики
     по маркерам) продолжает читать x/y и про режимы вообще не знает.

     Третий раздел переключателя ("Графика") — заглушка, кнопка disabled.
     ============================================================ */
  // Полная длительность переключения режима: столько едут узлы, и в это же
  // время укладываются оба остальных такта (см. setViewMode ниже).
  const VIEW_TWEEN_DURATION = 750;
  // Запас вокруг кластера, чтобы крайние маркеры не упирались в край экрана.
  // Вторая (после просветов в graph.js) ручка "крупности" маркеров в режиме
  // нод: меньше запас — теснее кадр — крупнее всё на экране.
  const GRAPH_VIEW_PADDING = 1.06;

  const viewSwitch = document.getElementById('viewSwitch');
  const viewSwitchBtns = [...viewSwitch.querySelectorAll('.view-switch-btn')];
  /* «Линза» под активным режимом в панели карты (v=168): едет к нажатому
     разделу. Первая расстановка — без анимации (класс ready ставится после). */
  const viewLens = viewSwitch.querySelector('.view-lens');
  function placeViewLens() {
    const a = viewSwitchBtns.find(b => b.classList.contains('active'));
    if (!viewLens || !a || !a.offsetWidth) return;
    viewLens.style.width = a.offsetWidth + 'px';
    viewLens.style.transform = `translateX(${a.offsetLeft}px)`;
    if (!viewLens.classList.contains('ready')) {
      requestAnimationFrame(() => viewLens.classList.add('ready'));
    }
  }
  window.addEventListener('resize', placeViewLens);
  if (window.ResizeObserver) new ResizeObserver(placeViewLens).observe(viewSwitch);

  /* Сколько экрана по вертикали занято не картой, в px: сверху — кнопки
     Telegram в полноэкранном режиме (те же переменные, что --safe-top в css),
     снизу — сама панель карты (без круглых инструментов над ней: они узкие,
     у правого края). Камеры нод ставят раскладку в свободную полосу. */
  function screenReserve() {
    const cs = getComputedStyle(document.documentElement);
    const px = (name) => parseFloat(cs.getPropertyValue(name)) || 0;
    const top = px('--tg-safe-area-inset-top') + px('--tg-content-safe-area-inset-top');
    const bar = document.querySelector('#controls .dock-bar');
    const r = bar && bar.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    const bottom = r && r.height ? Math.max(0, svgRect.bottom - r.top) : 0;
    return {top, bottom};
  }

  let viewMode = 'map';
  let mapModeBeforeNodes = 'map';   // на какую карту вернуться из «Нод» (кнопка .return в панели)
  let graphNodes = [], graphThreads = [];
  let graphViewBox = {width: 0, height: 0}, graphViewCenter = {x: 0, y: 0};

  /* Режим «Ноды» (с 02.11.2026, решение владельца) — сначала ПЛАНШЕТ (js/planshet.js), ▦ —
     граф связей и обратно. Планшет закрывает экран целиком, поэтому под ним карта остаётся как была:
     узлы не едут, камера стоит, сам SVG спрятан (body.planshet-on в css). Граф — прежняя механика
     перелёта узлов, включается только по ▦ (и длинным нажатием на маркер, обучением). Вход в «Ноды»
     всегда открывает планшет: выбор ▦ не запоминается. До 02.11 здесь была раскладка «по разделам»
     (js/sections.js, 25.09.2026) — удалена, её место занял планшет. */
  let nodesArrangement = 'planshet';   // 'planshet' | 'graph' — что показано в «Нодах»
  const sortToggle = document.getElementById('sortToggle');
  // Показан ли граф: от него, а не от viewMode, зависят перелёт узлов, .nodes-mode и камера.
  const graphShown = () => viewMode === 'nodes' && nodesArrangement === 'graph';

  /* Раскладка графа — при первом показе, а не при загрузке: пока игрок смотрит карту и планшет,
     она не нужна. Пишет graphX/graphY, x/y узлов не трогает. Форма экрана — на момент показа. */
  let graphLaidOut = false;
  function ensureGraphLayout() {
    if (graphLaidOut || !graphById.size) return;
    graphLaidOut = true;
    const nodes = [...graphById.values()];
    const was = nodes.map(n => [n.x, n.y]);
    // Форма экрана передаётся в раскладку: кластер вытягивается под неё,
    // чтобы не упираться одной стороной в кадр, пока другая пустует
    // (см. packRoots в graph.js).
    graphViewBox = layoutGraphView(graphById, graphViewCenter.x, graphViewCenter.y,
      (svg.clientWidth || 1) / (svg.clientHeight || 1));
    nodes.forEach((n, i) => { n.graphX = n.x; n.graphY = n.y; [n.x, n.y] = was[i]; });
  }

  // Где узел стоит в графе и какого он там размера.
  function nodesPlace(n) {
    ensureGraphLayout();
    return {x: n.graphX, y: n.graphY, size: n.graphSize};
  }

  /* Граф — в середину свободной полосы, а не экрана: снизу панель карты,
     сверху в полноэкранном режиме кнопки Telegram. Центр кадра — центр
     экрана, поэтому камера сдвигается на половину разницы отступов. */
  function nodesCamera() {
    ensureGraphLayout();
    const w = graphViewWidth();
    const sw = svg.clientWidth || window.innerWidth || 1, sh = svg.clientHeight || window.innerHeight || 1;
    const res = screenReserve();
    const k = Math.min(sw, sh) / w;
    return {x: graphViewCenter.x, y: graphViewCenter.y - (res.top - res.bottom) / 2 / k, w};
  }

  /* Ширина кадра, при которой кластер целиком помещается на ЭТОМ экране.

     Тонкость в том, что viewBox карты квадратный, а preserveAspectRatio у нас
     "xMidYMid meet" (см. panzoom.js) — то есть квадрат вписывается в экран
     целиком, и на вытянутом телефоне по длинной стороне остаётся ЛИШНЕЕ
     видимое место. Считать кадр просто по большей стороне кластера (так было
     в первой версии) на телефоне 375x812 означало взять 88 единиц вместо
     нужных 71 — кластер занимал 2/3 ширины, а сверху и снизу зияла пустота.

     Поэтому: по ширине нужен сам кластер, а по высоте — его высота, пересчитанная
     в "ширины кадра" через пропорции экрана. Считается при КАЖДОМ переключении,
     а не один раз при загрузке: экран можно повернуть. */
  function graphViewWidth() {
    const w = svg.clientWidth || 1, h = svg.clientHeight || 1;
    // По высоте — только свободная полоса (без панели карты и кнопок Telegram).
    const res = screenReserve();
    const avail = Math.max(h * 0.5, h - res.top - res.bottom);
    return Math.max(graphViewBox.width, graphViewBox.height * (w / avail)) * GRAPH_VIEW_PADDING;
  }
  let savedMapView = null;   // куда вернуть камеру при возврате на карту
  let viewTweenId = null;
  let viewTransition = 0;    // токен текущего перехода, см. setViewMode
  let viewBusyUntil = 0;     // до какого момента идёт переход карта <-> ноды

  /* Единственное место, которое пишет позиции в DOM. Вызывается и при первой
     отрисовке, и в каждом кадре перелёта между режимами. Маркер — это <g> с
     transform, нить — <line> с четырьмя координатами, взятыми прямо из её
     узлов (см. buildThreads в graph.js). */
  function applyGraphPositions() {
    graphNodes.forEach(n => {
      if (!n.__el) return;
      n.__el.setAttribute('transform', n.viewScale === 1
        ? `translate(${n.x} ${n.y})`
        : `translate(${n.x} ${n.y}) scale(${n.viewScale})`);
    });
    graphThreads.forEach(t => {
      if (!t.__el) return;
      t.__el.setAttribute('x1', t.a.x);
      t.__el.setAttribute('y1', t.a.y);
      t.__el.setAttribute('x2', t.b.x);
      t.__el.setAttribute('y2', t.b.y);
    });
  }

  // Та же кривая, что у перелёта камеры в js/panzoom.js — узлы и камера
  // должны двигаться синхронно, иначе кластер "плывёт" относительно кадра.
  function easeInOutCubic(t) { return t < 0.5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2; }

  /* Проявление/растворение карты (15.09.2026, по просьбе игрока — до этого
     она возникала и пропадала мгновенно, целым кадром сразу).

     Анимируется НЕ прозрачность самой карты, а прозрачность звёздного фона,
     который и так лежит ровно между картой и узлами (см. addGraphBackdrop
     выше). Так задумано специально:
     - прозрачность у группы с картой заставила бы движок завести офскрин-
       поверхность размером со всю карту, а она растёт вместе с зумом — ровно
       та же болезнь, что в граблях №17 (чёрные прямоугольники в Telegram).
       Фон же обычный <rect> с заливкой-паттерном, буфера не требует;
     - фон непрозрачен (в паттерне звёзд есть подложка #0b0b10), поэтому
       "наплыл фон" == "карта скрылась", отдельная шторка не нужна;
     - и он же остаётся фоном самого режима нод, то есть это один и тот же
       элемент в обеих ролях, а не служебный слой ради анимации.

     ⚠️ Оба перехода делаются при НЕПОДВИЖНОЙ камере — сначала растворяем,
     потом летим (и наоборот). Совмещать нельзя: пока карта видна, каждый
     кадр смены viewBox стоит те самые ~18 мс (грабли №15), и плавного
     затухания не вышло бы. */
  const MAP_FADE_DURATION = 280;
  // Камера работает только ту часть перехода, в которой карта уже скрыта —
  // остаток после такта затухания. Почему не весь переход — см. setViewMode.
  const CAMERA_DURATION = VIEW_TWEEN_DURATION - MAP_FADE_DURATION;
  function fadeBackdrop(toVisible) {
    return new Promise(resolve => {
      graphBackdrop.style.display = 'block';
      graphBackdrop.style.transition = 'none';
      graphBackdrop.style.opacity = toVisible ? '0' : '1';
      /* Форсируем применение стартового значения до того, как повесим
         transition — иначе браузер схлопнет оба присваивания в одно и
         анимации не будет вовсе. ⚠️ Именно чтение стиля самого фона, а НЕ
         getBoundingClientRect() у <svg>, как было сначала: тот заставляет
         пересчитать геометрию всей сцены (~4700 элементов) и давал выброс
         в ~70 мс ровно на первом кадре затухания. */
      void getComputedStyle(graphBackdrop).opacity;
      graphBackdrop.style.transition = `opacity ${MAP_FADE_DURATION}ms linear`;
      graphBackdrop.style.opacity = toVisible ? '1' : '0';
      setTimeout(() => { graphBackdrop.style.transition = ''; resolve(); }, MAP_FADE_DURATION);
    });
  }

  /* Перелёт узлов между двумя ГОТОВЫМИ раскладками — интерполяция, а не
     физика: никакого пересчёта сил в кадре тут нет (см. предупреждение в
     шапке js/graph.js и грабли №15/18). За кадр меняется ~30 transform'ов и
     ~35 линий по практически пустому SVG — база карты на это время скрыта. */
  function tweenToTargets(duration, onDone) {
    if (viewTweenId) cancelAnimationFrame(viewTweenId);
    const from = graphNodes.map(n => ({x: n.x, y: n.y, s: n.viewScale}));
    const t0 = performance.now();
    function step(now) {
      const t = Math.min(1, (now - t0) / duration);
      const e = easeInOutCubic(t);
      graphNodes.forEach((n, i) => {
        n.x = from[i].x + (n.targetX - from[i].x) * e;
        n.y = from[i].y + (n.targetY - from[i].y) * e;
        n.viewScale = from[i].s + (n.targetScale - from[i].s) * e;
      });
      applyGraphPositions();
      if (t < 1) { viewTweenId = requestAnimationFrame(step); }
      else { viewTweenId = null; if (onDone) onDone(); }
    }
    viewTweenId = requestAnimationFrame(step);
  }

  setSystemDefaultModeProvider(() => {
    const mapMode = viewMode === 'nodes' ? mapModeBeforeNodes : viewMode;
    return mapMode === 'graphics' ? 'graphics' : 'scheme';
  });

  function activeDockView() {
    if (isSystemOpen()) {
      if (isSystemNodesOpen()) return 'nodes';
      return getSystemViewMode() === 'graphics' ? 'graphics' : 'map';
    }
    return viewMode;
  }
  let dockSystem = null;
  let dockNodesOn;
  let dockSwapResolved = false;
  let dockSwapped = false;
  let activeModeSlot = 2; // 2 (средний) или 3 (правый) — слот активной «Схемы»/«Графики»
  function slotOfView(v, swapped = dockSwapped) {
    if (v !== 'map' && v !== 'graphics') return 0;
    return (v === 'map') !== swapped ? 2 : 3;
  }
  function alignSlotFor(nextView) {
    if (nextView !== 'map' && nextView !== 'graphics') return;
    dockSwapped = activeModeSlot === 2 ? nextView === 'graphics' : nextView === 'map';
    viewSwitch.classList.toggle('swap-modes', dockSwapped);
  }
  function updateViewSelection() {
    const active = activeDockView();
    const readerOpen = isPostsReaderOpen();
    const sysOn = isSystemOpen();
    const nodesDeep = active === 'nodes' && (sysOn ? isSystemNodesOpen() : nodesArrangement === 'planshet') && isPlanshetSectionOpen();
    const sysDeep = sysOn && !isSystemNodesOpen() && (active === 'map' || active === 'graphics');
    viewSwitchBtns.forEach(btn => {
      const isActive = !readerOpen && btn.dataset.view === active;
      btn.classList.toggle('active', isActive);
      const isDeep = isActive && (btn.dataset.view === 'nodes' ? nodesDeep : sysDeep);
      btn.classList.toggle('is-deep', isDeep);
    });
    if ((active === 'map' || active === 'graphics') && (!sysOn || dockSwapResolved)) {
      activeModeSlot = slotOfView(active);
    }
    placeViewLens();
  }
  function syncSystemDockUi() {
    const sysOn = isSystemOpen();
    const opened = sysOn ? getOpenSystem() : null;
    const nodesOn = sysOn ? isSystemNodesOpen() : (viewMode === 'nodes' && nodesArrangement === 'planshet');
    if (opened !== dockSystem) {
      dockSwapResolved = false;
      if (!opened && dockSystem) alignSlotFor(activeDockView());
    }
    if (opened && !dockSwapResolved && opened.has3d !== null) {
      dockSwapResolved = true;
      alignSlotFor(getSystemViewMode() === 'graphics' ? 'graphics' : 'map');
    }
    updateViewSelection();
    const brand = document.getElementById('planshetBrand');
    const name = !nodesOn && opened ? opened.name : '';
    brand.querySelector('.dock-brand-name > span').textContent = name || 'Феном';
    brand.classList.toggle('system-name', !!name);
    brand.title = name ? 'Навигация по системе ' + name : 'Схема корабля, разделы, сюжет, помощь';
    brand.classList.toggle('long-name', name.length > 6);
    if (opened !== dockSystem || nodesOn !== dockNodesOn) {
      dockSystem = opened;
      dockNodesOn = nodesOn;
      showPlanshet(nodesOn);
    }
  }
  document.addEventListener('reader-change', updateViewSelection);
  document.addEventListener('planshet-change', updateViewSelection);
  document.addEventListener('system-change', syncSystemDockUi);

  function updateViewModeUi() {
    updateViewSelection();
    // Гасит политическую раскраску StellarMaps (границы/заливки территорий,
    // названия фракций) — см. classifyPoliticalOverlay/`.map-political` выше
    // и `.graphics-mode` в css/styles.css. Камера/позиции узлов при этом не
    // меняются — это тот же вид, что "Карта", только с другим CSS.
    svg.classList.toggle('graphics-mode', viewMode === 'graphics');
    /* Далёкие союзы (.map-thread.far) видны только при `.nodes-mode.far-links`:
       nodes-mode ставится ПОСЛЕ затухания карты (узлы уже слетаются), а
       far-links снимается СРАЗУ при уходе из нод — длинная нить не мелькает
       поверх карты ни в одну сторону. */
    svg.classList.toggle('far-links', graphShown());
    if (viewMode === 'map') requestPoliticalTiles();
    /* 📍 калибровка и 🏷️ подписи — инструменты САМОЙ карты, в режиме нод они
       бессмысленны и даже опасны: подписей там нет вообще, а координаты —
       компактной раскладки, а НЕ те, что идут в markers.json. Оставить
       калибровку доступной значило бы предложить игроку списать оттуда числа
       и испортить ими файл. "Графика" в этом смысле — та же карта (те же
       координаты, те же подписи систем), калибровка и подписи там работают
       так же, как и в "Карте". */
    const onMapView = viewMode !== 'nodes';
    if (calibToggle) calibToggle.disabled = !onMapView;
    /* Одна панель во всех режимах (v=228): все три режима видны и в «Нодах» (владелец 02.11; в v=219–227
       капсула сжималась там до одной кнопки «на карту»). 🏷️ и ▦ — переключатели в шторке «Феном ▴»
       (#menuLabels/#menuGraph, js/planshet.js), скрытые кнопки здесь только держат логику. */
    controlsEl.classList.toggle('nodes', !onMapView);
    if (sortToggle) {
      // ▦ показывает, куда ведёт: из планшета — граф, из графа — планшет.
      sortToggle.classList.toggle('graph-on', nodesArrangement === 'graph');
      sortToggle.title = nodesArrangement === 'planshet' ? 'Граф связей' : 'Планшет';
      sortToggle.setAttribute('aria-label', sortToggle.title);
    }
    showPlanshet(isSystemOpen() ? isSystemNodesOpen() : (!onMapView && nodesArrangement === 'planshet'));
    if (!onMapView && calibMode) {
      calibMode = false;
      calibToggle?.classList.remove('active');
      calibPanel.style.display = 'none';
      calibPanel.textContent = '';
    }
  }

  /* Долгое нажатие на маркер (16.09.2026) — переключение режима прямо к нему:
     - в нодах: уйти на карту (ту, с которой пришли), камера прилетает не туда,
       откуда уходили в ноды, а к маркеру — чтобы было видно, где он на карте.
       Кадр шире FOCUS_WIDTH — вокруг должно быть видно окрестности;
     - на карте/в «Графике»: уйти в ноды, камера — на этот маркер в графе, чуть
       ближе общего вида (на телефоне общий вид и так на пределе зума, там
       просто центрируется).
     Окно не открывается; по прилёту маркер несколько раз обводится кольцом. */
  const LOCATE_WIDTH = 160;
  const LOCATE_NODES_ZOOM = 0.6;
  const LOCATE_PULSES = 3;
  async function locateNode(node) {
    try { window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('medium'); } catch (e) {}
    const toNodes = viewMode !== 'nodes';
    if (toNodes) {
      // Маркер ищут на графе — планшет тут ни при чём.
      const p = nodesPlace(node);
      await setViewMode('nodes', false, {x: p.x, y: p.y, w: graphViewWidth() * LOCATE_NODES_ZOOM}, 'graph');
    } else {
      /* ⚠️ Кадр «видно окрестности» шире порога детализации, а персонаж на
         таком кадре скрыт (см. detailWidth выше) — кольцо пульсировало бы
         вокруг пустого места. Для скрываемых точек подлетаем ровно настолько,
         чтобы маркер уже был на экране. */
      const w = node.kind === 'character' ? Math.min(LOCATE_WIDTH, detailWidth * 0.85) : LOCATE_WIDTH;
      await setViewMode(savedMapMode(), false, {x: node.mapX, y: node.mapY, w});
    }
    if (graphShown() !== toNodes || !node.__el) return;
    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('class', 'map-locate-ring');
    ring.setAttribute('cx', node.x);
    ring.setAttribute('cy', node.y);
    ring.setAttribute('r', (toNodes ? nodesPlace(node).size : node.size) * 0.75);
    ring.style.animationIterationCount = LOCATE_PULSES;
    graphLayer.appendChild(ring);
    // По таймеру, а не по animationend: при prefers-reduced-motion анимации нет
    // вовсе, и кольцо осталось бы навсегда. 900 — длительность в css.
    setTimeout(() => ring.remove(), LOCATE_PULSES * 900 + 100);
  }
  // На какую карту возвращаться из нод: ту, что была до них («Графика» тоже карта; объявлено у viewMode).
  function savedMapMode() { return mapModeBeforeNodes; }

  /* arrangement — что открыть в «Нодах»: планшет (по умолчанию) или граф. */
  async function setViewMode(mode, instant, focus, arrangement = 'planshet', fromReader = false) {
    if (!viewSwitchBtns.some(b => b.dataset.view === mode)) return;
    if (!fromReader && mode === viewMode && (mode !== 'nodes' || arrangement === nodesArrangement)) return;
    cancelPendingOpen();
    if (prefersReducedMotion()) instant = true;  // без разлёта узлов (v=202)
    /* ⚠️ Ждём граф ТОЛЬКО если он ещё не приехал. Просто `await graphReady`
       здесь был бы дедлоком: эта же функция вызывается ИЗНУТРИ graphReady.then
       (применение сохранённого режима при загрузке), а сам промис в этот
       момент ещё не разрешён — его колбэк как раз выполняется. К моменту того
       вызова graphNodes уже заполнен, так что до await дело не доходит. */
    if (!graphNodes.length) await graphReady;
    if (!graphNodes.length) return;

    pz.stopMotion();
    if (viewMode !== 'nodes' && mode === 'nodes') mapModeBeforeNodes = viewMode;
    const wasNodes = graphShown();
    viewMode = mode;
    if (mode === 'nodes') nodesArrangement = arrangement;
    const toNodes = graphShown();   // дальше «ноды» — это граф; планшет для SVG — та же карта
    updateViewModeUi();
    if (mode === 'graphics') {
      if (wasNodes) requestGraphicsTiles(savedMapView, focus);
      else requestGraphicsTiles(pz.getViewBox());
    }
    try { localStorage.setItem(VIEW_MODE_KEY, mode); } catch (e) {}

    /* "Карта" <-> "Графика" и карта <-> планшет — это ВООБЩЕ не смена
       камеры/позиций: тот же вид на тех же координатах, разница только в
       CSS (политическая раскраска, планшет поверх — см. updateViewModeUi).
       Без этого раннего выхода код ниже попытался бы вернуть камеру к
       `savedMapView` — а он заполняется ТОЛЬКО при уходе в граф. */
    if (wasNodes === toNodes) return;

    if (toNodes) savedMapView = pz.getViewBox(); // вернёмся ровно туда, откуда ушли
    // Граф -> планшет: возврат карты идёт под планшетом, смотреть не на что — сразу.
    else if (mode === 'nodes') instant = true;

    graphNodes.forEach(n => {
      const p = toNodes ? nodesPlace(n) : null;
      n.targetX = toNodes ? p.x : n.mapX;
      n.targetY = toNodes ? p.y : n.mapY;
      // Укрупнение мелких узлов в режиме нод — масштабом группы, а не
      // перерисовкой иконки (см. renderNodes). У локаций выходит ровно 1.
      n.targetScale = toNodes ? p.size / n.size : 1;
    });

    const target = focus || (toNodes
      ? nodesCamera()
      : {x: savedMapView.x + savedMapView.w / 2, y: savedMapView.y + savedMapView.h / 2, w: savedMapView.w});

    if (instant) {
      ++viewTransition;   // недоигранный перелёт больше ничего не трогает
      graphNodes.forEach(n => { n.x = n.targetX; n.y = n.targetY; n.viewScale = n.targetScale; });
      applyGraphPositions();
      svg.classList.toggle('nodes-mode', toNodes);
      graphBackdrop.style.display = toNodes ? 'block' : 'none';
      graphBackdrop.style.opacity = toNodes ? '1' : '0';
      pz.focusOn(target.x, target.y, target.w, 0);
      return;
    }

    /* Переход в три такта, симметричных в обе стороны. Порядок "спрятать
       карту / показать карту" относительно перелёта НЕ симметричен, и это
       важно для производительности (грабли №15): весь перелёт обязан идти по
       ПУСТОМУ SVG. Покажи мы карту в начале возврата — все ~1600 подписей и
       заливки территорий перерисовывались бы каждый кадр все 750 мс, то есть
       ровно тот кадр в ~18 мс, от которого мы вообще-то убегаем.

       Повторный клик по переключателю во время перехода просто перебивает
       предыдущий: токен делает брошенную последовательность немой, иначе её
       отложенные шаги досрабатывали бы поверх новой. */
    const token = ++viewTransition;
    const alive = () => token === viewTransition;
    viewBusyUntil = performance.now() + VIEW_TWEEN_DURATION + 50;

    /* Узлы едут ВЕСЬ переход целиком, а камера — только вторую его половину,
       ту, где карта уже скрыта. Это и даёт совмещение: затухание карты идёт
       не ДО перелёта, а ОДНОВРЕМЕННО с началом движения узлов, и весь переход
       укладывается в VIEW_TWEEN_DURATION вместо суммы двух этапов.

       ⚠️ Совмещать затухание именно с ДВИЖЕНИЕМ УЗЛОВ можно, а с движением
       КАМЕРЫ — нет, и это не одно и то же. Пока viewBox не меняется, движок
       держит растр карты готовым и перерисовывает только те места, где
       реально проехали маркеры. А смена viewBox заставляет растеризовать всю
       сцену заново: замер на этом переходе — 30 мс на кадр даже с классом
       .panning (зум дороже панорамирования, там пересчитывается ещё и растр
       подложки), то есть на 280 мс затухания пришлось бы ~9 кадров вместо
       ~45, и плавного растворения не вышло бы. Поэтому камера и ждёт, пока
       карта не уйдёт из отрисовки совсем. */
    const nodesDone = new Promise(res => tweenToTargets(VIEW_TWEEN_DURATION, res));

    if (toNodes) {
      // Такт 1: звёзды наплывают поверх ещё живой карты, узлы уже поехали,
      // камера стоит.
      await fadeBackdrop(true);
      if (!alive()) return;
      // Такт 2: карта уходит из отрисовки, камера догоняет узлы по пустому SVG.
      svg.classList.add('nodes-mode');
      pz.focusOn(target.x, target.y, target.w, CAMERA_DURATION);
    } else {
      // Обратный порядок: сначала камера по пустому SVG...
      pz.focusOn(target.x, target.y, target.w, CAMERA_DURATION);
      await new Promise(res => setTimeout(res, CAMERA_DURATION));
      if (!alive()) return;
      // ...потом карта проявляется, пока узлы доезжают последние кадры.
      svg.classList.remove('nodes-mode');
      await Promise.all([fadeBackdrop(false), nodesDone]);
      if (!alive()) return;
      graphBackdrop.style.display = 'none';
    }
  }

  let systemSwitchSeq = 0;
  viewSwitchBtns.forEach(btn => {
    btn.addEventListener('click', async () => {
      const seq = ++systemSwitchSeq;
      const target = btn.dataset.view;
      const fromReader = isPostsReaderOpen();
      const wasActive = !fromReader && btn.classList.contains('active');
      if (fromReader) closePostsReader(false);
      if (isSystemOpen()) {
        if (target === 'nodes') {
          if (wasActive && isSystemNodesOpen()) {
            togglePlanshetSection();
            return;
          }
          setSystemNodesOpen(true);
          showPlanshet(true);
          return;
        }
        if (wasActive && (target === 'map' || target === 'graphics')) {
          closeSystem();
          return;
        }
        if (target === 'graphics') {
          const opened = getOpenSystem();
          const ok = await setSystemViewMode('graphics');
          if (seq !== systemSwitchSeq || getOpenSystem() !== opened) return;
          if (ok || isSystemNodesOpen()) {
            if (!ok) void setSystemViewMode('scheme');
            setSystemNodesOpen(false);
            showPlanshet(false);
          }
          return;
        }
        void setSystemViewMode('scheme');
        setSystemNodesOpen(false);
        showPlanshet(false);
        return;
      }
      if (wasActive) {
        if (target === 'nodes' && nodesArrangement === 'planshet') {
          togglePlanshetSection();
          return;
        }
        if (target === 'map' || target === 'graphics') {
          const lastSys = getLastSystemName();
          if (lastSys) {
            void openSystem(lastSys);
            return;
          }
        }
      }
      void setViewMode(target, false, null, 'planshet', fromReader);
    });
  });

  /* ▦ — внутри «Нод»: планшет <-> граф. В граф — прежний перелёт узлов с карты (она под планшетом
     стоит как была), из графа — сразу (см. setViewMode).
     ⚠️ Пока идёт переход, кнопка не срабатывает: новый перелёт узлов оборвал бы старый, и его промис
     не разрешился бы никогда — переход так и застрял бы без .nodes-mode. */
  sortToggle?.addEventListener('click', () => {
    if (performance.now() < viewBusyUntil || viewMode !== 'nodes') return;
    setViewMode('nodes', false, null, nodesArrangement === 'planshet' ? 'graph' : 'planshet');
  });
  /* «Феном ▴» — шторка (схема корабля, сюжет, вид карты, помощь), «Поиск» — сверху. С v=227 — и на карте, с v=228 —
     и над графом: шторка и поиск планшета встают поверх (over в js/planshet.js), режим не меняется. */
  for (const [id, open] of [['planshetBrand', togglePlanshetMenu], ['planshetSearch', openPlanshetSearch]]) {
    document.getElementById(id)?.addEventListener('click', () => {
      ++systemSwitchSeq;
      void open();
    });
  }
  // Отклик нажатия (v=235, владелец): надпись/лупа темнеют, пока палец на кнопке, и не меньше 140 мс (css .pressed).
  ['planshetBrand', 'planshetSearch'].forEach(id => {
    const b = document.getElementById(id);
    if (!b) return;
    let at = 0;
    const up = () => setTimeout(() => b.classList.remove('pressed'), Math.max(0, 140 - (performance.now() - at)));
    b.addEventListener('pointerdown', () => { at = performance.now(); b.classList.add('pressed'); });
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
  });
  // Кнопка вида в шторке (v=229): на карте — «Меньше подписей», в «Нодах» — «Граф связей». Состояние и действие.
  window.__mapViewTools = () => {
    if (isSystemOpen()) {
      if (isSystemNodesOpen()) return {nodes: true, labels: false, graph: false};
      return {nodes: false, labels: areSystemLabelsHidden(), graph: false};
    }
    return {nodes: viewMode === 'nodes', labels: svg.classList.contains('labels-minimal'), graph: viewMode === 'nodes' && nodesArrangement === 'graph'};
  };
  window.__mapToggleLabels = () => {
    if (isSystemOpen() && !isSystemNodesOpen()) { setSystemLabelsHidden(!areSystemLabelsHidden()); return; }
    labelsToggle.click();
  };
  window.__mapToggleGraph = () => {
    if (performance.now() < viewBusyUntil) return;
    if (isSystemOpen()) { closeSystem(); return setViewMode('nodes', false, null, 'graph'); }
    if (viewMode !== 'nodes') return setViewMode('nodes', false, null, 'graph');
    return setViewMode('nodes', false, null, nodesArrangement === 'planshet' ? 'graph' : 'planshet');
  };
  // Раздел из шторки и новость из поиска над картой читаются в «Нодах» (js/planshet.js зовёт отсюда).
  window.__mapToPlanshet = () => {
    if (isSystemOpen()) {
      ++systemSwitchSeq;
      setSystemNodesOpen(true);
      showPlanshet(true);
      return Promise.resolve();
    }
    if (viewMode === 'nodes' && nodesArrangement === 'planshet') return Promise.resolve();
    return setViewMode('nodes', false, null, 'planshet');
  };

  /* systems/names.json — переименование подписей систем без нового экспорта
     map.svg: {"название в map.svg": "название на карте"}. Подпись меняется
     прямо в SVG при загрузке, и дальше система живёт под НОВЫМ именем: слаг
     для manifest.json, lore.json и файла systems/<slug>.svg берётся из него.
     Пример: {"?-UX71": "G-UX71"} → файл systems/g-ux71.svg. Нет файла — ничего
     не переименовываем. */
  async function loadSystemNames() {
    try {
      const resp = await fetchT('systems/names.json', {cache:'no-cache'});
      if (resp.status === 404) return {};
      const data = await resp.json();
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (e) {
      return {};
    }
  }
  // Список слагов уже готовых систем — один лёгкий запрос вместо 1644 проверок
  // по отдельности. Файла может не быть вообще (пока ни одной системы не готово) —
  // тогда просто ничего не подсвечиваем, это не ошибка.
  async function loadReadySystems() {
    try {
      const resp = await fetchT('systems/manifest.json', {cache:'no-cache'});
      // Та же история: не полагаемся на resp.ok из-за ложного срабатывания на 304
      const list = await resp.json();
      return new Set(list);
    } catch (e) {
      return new Set();
    }
  }


  /* Системы как точки графа (17.09.2026): "parent": "system:<слаг>" у сюжета
     или локации. Место системы на карте — её звезда: значок StellarMaps
     (<use href="#icon-…">) стоит прямо перед подписью, подпись висит под ним.
     Имя — с учётом systems/names.json, как у подписи на карте. Только системы
     из manifest.json: нет своей карты — прятать сюжет некуда, и такая привязка
     считается битой (точка встаёт на свои x/y, как при любой битой связи). */
  function collectSystemAnchors(names, readySlugs) {
    const found = new Map();
    svg.querySelectorAll('text').forEach(t => {
      const family = t.getAttribute('font-family') || '';
      if (family === 'Impact' || parseFloat(t.getAttribute('font-size') || '0') >= 4.5) return;
      const raw = t.textContent.trim();
      if (!raw) return;
      const shown = (typeof names[raw] === 'string' && names[raw].trim()) || raw;
      const slug = slugify(shown);
      if (!readySlugs.has(slug)) return;
      // Центр звезды запомнен при сборке группы мелких подписей (t.__star) —
      // соседи в DOM к этому моменту уже другие.
      const star = t.__star;
      const hasIcon = !!star;
      if (found.has(slug) && (found.get(slug).hasIcon || !hasIcon)) return;
      const tx = parseFloat(t.getAttribute('x')), ty = parseFloat(t.getAttribute('y'));
      found.set(slug, {
        slug, title: shown, hasIcon,
        x: hasIcon ? star.x : tx,
        y: hasIcon ? star.y : ty - 1.5,
      });
    });
    return found;
  }
  // Все системы с картой — для «Привязки» в редакторе сюжета/локации.
  let systemChoices = [];

  /* Оба файла грузятся параллельно, но раскладка считается, только когда
     приехали оба: связи ходят МЕЖДУ файлами (персонаж -> сюжет -> Феном), и
     по части графа позиции посчитать нельзя. Раньше маркеры фракций
     рисовались сразу, не дожидаясь остальных — теперь так нельзя. */
  const graphReady = Promise.all([
    worldPromise,
    charactersPromise,
    namesPromise,
    manifestPromise,
  ]).then(([world, characters, names, readySlugs]) => {
    if (!world || !characters) {
      showLoadError('Часть данных карты не загрузилась — маркеры могут быть не все.');
      world ??= [];
      characters ??= [];
    }
    // Свои отправленные, но ещё не доехавшие до GitHub Pages правки редактора
    // (js/editor.js) — поверх скачанных файлов и ДО раскладки: новая привязка
    // или место должны попасть в расчёт позиций.
    const pendingShown = applyPendingEdits({world, character: characters});
    /* Поля, уходящие в стили и загрузчики, — в известном виде (v=201, аудит):
       color — только #hex/rgb()/rgba(), как пускает бот (url(http://…) в fill
       маркера дёргал бы чужой сервер у каждого, кто открыл карту);
       submap — только {type: 'ship'} (схема корабля, с 07.10.2026; раньше тайлы
       .dzi через OpenSeadragon). Прочее — как будто поля нет. */
    const COLOR_OK = /^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%]+\))$/;
    [...world, ...characters].forEach(it => {
      if (!it || typeof it !== 'object') return;
      if ('color' in it && !(typeof it.color === 'string' && COLOR_OK.test(it.color))) delete it.color;
      if (it.submap && !(it.submap.type === 'ship')) delete it.submap;   // своя карта — только схема корабля ship/
      // Текстовые поля — строки: число в shortTitle ронял открытие окна (.trim).
      ['id', 'title', 'shortTitle', 'code', 'name', 'race', 'role', 'description', 'recruit', 'parent', 'image', 'sheetUrl']
        .forEach(k => { if (k in it && it[k] != null && typeof it[k] !== 'string') it[k] = String(it[k]); });
    });
    const anchors = collectSystemAnchors(names, readySlugs);
    systemChoices = [...anchors.values()]
      .map(a => ({id: 'system:' + a.slug, title: a.title}))
      .sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    // Узлами графа становятся только системы, к которым что-то привязано:
    // остальные в режиме нод были бы пустыми кружками.
    const used = new Set([...world, ...characters]
      .map(item => item && typeof item.parent === 'string' && item.parent.startsWith('system:') ? item.parent.slice(7) : null)
      .filter(Boolean));
    const systems = [...used].filter(slug => anchors.has(slug)).map(slug => {
      const a = anchors.get(slug);
      return {id: 'system:' + slug, slug, title: a.title, x: a.x, y: a.y};
    });
    const graph = buildNodes([
      {kind: 'world', items: world},
      {kind: 'character', items: characters},
      {kind: 'system', items: systems},
    ]);
    graphById = graph;
    loadRegistry(world, characters, anchors, readySlugs);

    /* Обе раскладки считаются тут же, одна за другой, и обе замораживаются.
       Порядок важен только тем, что вторая перезаписывает x/y — поэтому
       карточные координаты снимаем в mapX/mapY ДО неё, а в конце возвращаем
       x/y на карточные (стартовый режим по умолчанию — "Карта"). */
    const threads = layoutNodes(graph);
    graph.forEach(n => { n.mapX = n.x; n.mapY = n.y; });

    const core = pz.getInitialViewBox();
    graphViewCenter = {x: core.x + core.w / 2, y: core.y + core.h / 2};
    // Графовая раскладка — лениво, при первом показе графа (ensureGraphLayout).
    graph.forEach(n => { n.viewScale = 1; });

    graphThreads = threads;
    renderThreads(threads);
    renderNodes([...graph.values()]);
    graphNodes = [...graph.values()].filter(n => n.onMap && n.__el);
    renderDetailBadges(graphNodes);
    // Размер персонажа в единицах карты берём из графа, а не константой: он
    // считается от размера родителя (см. BASE_SIZE/55% в js/graph.js), и от
    // него же зависит, на каком кадре персонаж дорастает до DETAIL_MIN_PX.
    // Самый мелкий — значит порог годится для всех.
    const charSizes = [...graph.values()].filter(n => n.kind === 'character').map(n => n.size);
    if (charSizes.length) charUnitSize = Math.min(...charSizes);
    measurePane();
    applyGraphPositions();
    // Все кадры до этой строки (стартовый в том числе) прошли мимо слоя
    // детализации — он ещё не был готов. Первое состояние ставим руками.
    detailReady = true;
    syncDetailLevel(pz.getViewBox());
    wireStoryWindows(graph);
    wireSystemWindows(graph);
    wireEditor(graph);
    if (pendingShown) showPendingToast();

    /* Обучение (js/tour.js) управляет картой только через эти крючки. Сюжет
       для показа — первый с набором, иначе первый идущий. */
    const tourPlot = () => graphNodes.find(n => n.kind === 'world' && !isCompleted(n)
        && typeof n.data.recruit === 'string' && n.data.recruit.trim())
      || graphNodes.find(n => n.kind === 'world' && n.data.beacon && !isCompleted(n)) || null;
    registerTourHooks({
      // Планшет (вход в «Ноды»); промис — когда всё встало.
      showPlanshet: () => setViewMode('nodes', false, null, 'planshet'),
      // Обратно на карту (ту, с которой ушли в ноды) — для шага про 🏷️.
      showMap: async () => {
        if (viewMode === 'nodes') await setViewMode(savedMapMode(), false);
      },
      // Граф связей (Ноды → ▦ ещё раз) — для шага про маркер сюжета и его персонажей.
      showGraph: () => setViewMode('nodes', false, null, 'graph'),
      planshetLayer: () => planshetSurface(),
      // Маркер сюжета на графе (без колец маяка — их рамка шире самого маркера).
      plotEl: () => {
        const n = tourPlot();
        if (!n) return null;
        return n.__el?.querySelector('.hotspot-hit') || n.__el || null;
      },
      openPlot: async () => {
        const n = tourPlot();
        if (!n) return;
        if (isStoryOpen() || isPhenomOpen()) return; // уже открыт с прошлого шага
        goToNode(n);
      },
    });

    // Сохранённый режим применяем без анимации: страница только что
    // открылась, перелетать не от чего.
    if (initialMode && initialMode !== 'map') setViewMode(initialMode, true);
    else updateViewModeUi();

    openFromLink(readySlugs);
    warmPlanshet();
    return graph;
  });

  /* Реестр записей (js/records.js, 02.11.2026) — рядом с графом: все записи
     карты под одним id (точки, персонажи, системы, статьи, районы и здания
     схемы). Файлы, которых нет у графа, грузятся тут; сбой любого — реестр без
     него, карта работает как раньше. */
  async function loadRegistry(world, characters, anchors, readySlugs) {
    const get = path => fetchT(path, {cache: 'no-cache'}).then(r => r.ok ? r.json() : null).catch(() => null);
    const [articlesIndex, systemLore, shipRecords, modules, relations, shipLore, shipArt] = await Promise.all([
      get('articles/index.json'), get('systems/lore.json'), get('ship/records.json'),
      get('modules.json'), get('relations.json'), get('ship/lore.json'), get('ship/bld/buildings.json'),
    ]);
    const titles = {};
    anchors.forEach(a => { titles[a.slug] = a.title; });
    const reg = buildRecords({
      world, characters, articlesIndex, shipRecords, shipLore, shipArt, modules, relations, refArticles: REF_ARTICLES,
      localArticles: LOCAL_ARTICLES,
      systems: {objects, manifest: [...readySlugs], titles, lore: systemLore || {}},
    });
    if (reg.diagnostics.length) console.warn('Реестр записей:', reg.diagnostics);
    setRegistry(reg);
    // Планшет берёт уже скачанное (v=226, js/planshet.js → planshet/model.js setShared); null — докачает сам.
    setPlanshetData({world, characters, articlesIndex, systemLore, shipRecords, moduleRegistry: modules, relations,
      shipLore, bld: shipArt, systemList: [...readySlugs], systemNames: await namesPromise});
  }

  /* Как открыть запись каждого вида (openRecord, js/open-record.js). Точки,
     персонажи и системы — прежними окнами (перелёт камеры — как от тапа по
     маркеру, options.instant — сразу); статья — в модале (тот же путь, что у
     ссылки из статьи: справочник — во вкладке справочника); район и здание —
     Феном на вкладке схемы, камера схемы — на них. */
  const tabOpts = tab => tab === 'rolls' ? {rolls: true} : tab === 'notes' ? {notes: true} : undefined;
  const openGraphRecord = (rec, anchor, options) => {
    const node = graphById.get(rec.id);
    if (node) { goToNode(node, !!options.instant, tabOpts(options.tab)); return true; }
    if (rec.kind === 'system') { openSystemRecord(rec.id, rec.title); return true; }   // система без точек — не узел графа
    return false;
  };
  /* Планшет (js/planshet.js) открывает записи окнами карты: без перелёта
     камеры (карта под планшетом не видна). false — карта такую запись не знает (новость), планшет
     покажет её у себя. Экскурсия — обучение карты. */
  window.__mapOpenRecord = (id, anchor) => openRecord(id, anchor || '', {instant: true});
  window.__mapStartTour = () => startTour();
  // «Показать на карте» в планшете: из «Нод» — на карту (ту, с которой ушли), перелёт к маркеру.
  /* «На карте» (значок в поиске, «Показать на карте» в планшете; v=241, с v=246 — и схема): район и здание — окно Фенома
     на схеме, камера на нём; персонаж с местом на схеме локации (submapX/Y где-то под точкой со своей картой) — та же
     схема, камера на нём (владелец 03.11: «приближать именно в самой локации»); остальное — маркер карты галактики. */
  const submapHost = node => { for (let n = node?.parent; n; n = n.parent) if (n.data.submap) return n; return null; };
  const submapCharHost = node => node?.kind === 'character' && typeof node.data.submapX === 'number'
    && typeof node.data.submapY === 'number' ? submapHost(node) : null;
  const shipRecordOf = id => {
    const rec = getRegistry()?.records.find(r => r.id === id && (r.kind === 'zone' || r.kind === 'building'));
    return rec?.mapTargets?.[0]?.type === 'ship' ? rec : null;
  };
  const openHostSchema = host => {
    if (isPhenomOpen() && openWorldNodeCurrent === host) openSubmapView();
    else openNode(host, {layer: 'phenom', submap: true});
  };
  window.__mapCanShow = id => {
    const rec = getRegistry()?.byId.get(id);
    if (rec?.kind === 'system') return true;
    const n = graphById.get(id);
    return !!(n?.onMap || submapCharHost(n) || shipRecordOf(id));
  };
  // Найденное «в тексте» — в открытом окне (js/find-in-text.js).
  window.__mapFindInRecord = (q, nav) => findInRecord(q, nav);
  window.__mapShowOnMap = async (id) => {
    const srec = getRegistry()?.byId.get(id);
    if (srec?.kind === 'system') {
      if (isSystemOpen()) setSystemNodesOpen(false);
      if (viewMode === 'nodes') await setViewMode(savedMapMode(), false);
      openSystemRecord(srec.id, srec.title);
      return true;
    }
    const rec = shipRecordOf(id);
    const node = graphById.get(rec ? rec.mapTargets[0].recordId : id);
    if (!node) return false;
    const sys = node.mapHidden && node.kind !== 'system' ? systemOf(node) : null;
    if (sys) {
      if (isSystemOpen()) setSystemNodesOpen(false);
      if (viewMode === 'nodes') await setViewMode(savedMapMode(), false);
      if (isSystemOpen()) openNode(sys, {focusId: node.id});
      else focusAndOpen(node.x, node.y, () => openNode(sys, {focusId: node.id}), false);
      return true;
    }
    if (isSystemOpen()) closeSystem();
    if (viewMode === 'nodes') await setViewMode(savedMapMode(), false);
    if (rec) { openHostSchema(node); focusSubmap(rec.mapTargets[0].key, false); return true; }
    const host = submapCharHost(node);
    if (host) { openHostSchema(host); focusSubmapChar(node.id); return true; }
    goToNode(node, false, {showOnly: true});
    return true;
  };
  setRecordOpener('world', openGraphRecord);
  setRecordOpener('character', openGraphRecord);
  setRecordOpener('system', openGraphRecord);
  setRecordOpener('article', (rec, anchor) => { openArticleWindow(rec, anchor); return true; });
  /* Район и здание схемы Фенома (02.11.2026, перенос планшета, шаг 4.2) — окно
     записи в верхнем слое над Феномом, открытым на вкладке схемы: «назад» —
     обратно на схему, камера там же. Тап по району/зданию на схеме ведёт сюда
     же (setSubmapRecordHandler) — без перелёта камеры: она и так на нём. */
  const recordMeta = (rec) => {
    const node = graphById.get(rec.id);
    if (node) return tabIconOf(node, {id: node.id});
    return {id: rec.id, kind: rec.kind, label: rec.title, name: rec.title, image: rec.image,
      letter: rec.title.replace(/^[^\p{L}]+/u, '').charAt(0).toUpperCase() || '?',
      shape: rec.kind === 'zone' ? 'circle' : 'event-square', kindLabel: rec.kind === 'zone' ? 'Район' : 'Здание'};
  };
  function openPlanetWindow(rec, layer) {
    const point = graphById.get(rec.markerId);
    if (point) { openNode(point, {layer}); return true; }
    const reg = getRegistry();
    const system = reg.byId.get(rec.parentId);
    const siblings = (reg.children.get(system.id) || []).map(id => reg.byId.get(id)).filter(r => r.kind === 'planet');
    const parent = siblings.find(r => r.body.id === rec.body.moonOf) || system;
    const children = siblings.filter(r => r.body.moonOf === rec.body.id);
    const meta = r => ({...recordMeta(r), shape: 'circle', kindLabel: r.kind === 'system' ? 'Система' : bodyKind(r.body)});
    const view = {...articleView(rec), ...recordContent(rec.id), self: meta(rec),
      subtitle: bodyKind(rec.body), parentMeta: meta(parent), children: children.map(meta),
      insideLabel: 'На орбите', description: [
        'Система «' + system.title + '».',
        parent !== system ? 'На орбите объекта «' + parent.title + '».' : '',
        children.length ? 'На орбите — ' + children.map(r => r.title).join(', ') + '.' : '',
      ].filter(Boolean).join(' ')};
    const upper = isPhenomOpen() && layer !== 'phenom';
    const handlers = {
      onChild: id => openRecord(id),
      onParent: () => {
        if (upper) {
          closeStory();
          if (currentWorldId() === parent.id) return;
        } else closePhenom();
        if (parent !== system || getOpenSystem()?.slug !== rec.slug) openRecord(parent.id);
      },
    };
    if (upper) { openStoryNodeCurrent = null; openStory(view, handlers); }
    else { openWorldNodeCurrent = null; openWorldWindow(view, handlers); }
    noteRecord(rec.id, upper ? 'story' : 'phenom');
    return true;
  }
  const openedShipsById = new Map();
  function openShipBodyWindow(ship, sysSlug, layer) {
    if (!ship) return false;
    const linked = (ship.recordId && graphById.get(ship.recordId)) || graphById.get(ship.id);
    if (linked) { openNode(linked, {layer}); return true; }
    const reg = getRegistry();
    const system = reg?.byId.get('system:' + sysSlug);
    const recId = 'ship:' + sysSlug + ':' + ship.id;
    openedShipsById.set(recId, { ship, sysSlug });
    const title = ship.name || ship.id;
    const role = ship.role || 'Корабль';
    const meta = r => ({...recordMeta(r), shape: 'circle', kindLabel: 'Система'});
    const selfMeta = {
      id: recId, kind: 'ship', label: title, name: title,
      letter: title.replace(/^[^\p{L}]+/u, '').charAt(0).toUpperCase() || '?',
      shape: 'hexagon', kindLabel: role,
    };
    const view = {
      id: recId, code: '', title, shortTitle: '', recruit: '', images: [],
      subtitle: role,
      description: [
        system ? 'Система «' + system.title + '».' : '',
        ship.description || ship.note || '',
      ].filter(Boolean).join(' '),
      beacon: false, completed: false, article: null, modules: [], materials: [],
      submap: null, parentMeta: system ? meta(system) : null, self: selfMeta,
      canEdit: false, characters: [], children: [], roster: [], branch: [],
    };
    const upper = isPhenomOpen() && layer !== 'phenom';
    const handlers = {
      onChild: id => openRecord(id),
      onParent: () => {
        if (upper) closeStory();
        else closePhenom();
        if (system && getOpenSystem()?.slug !== sysSlug) openRecord(system.id);
      },
    };
    if (upper) { openStoryNodeCurrent = null; openStory(view, handlers); }
    else { openWorldNodeCurrent = null; openWorldWindow(view, handlers); }
    noteRecord(recId, upper ? 'story' : 'phenom');
    return true;
  }
  const openedSitesById = new Map();
  function openLocationArticleWindow(site, body, sysSlug, layer) {
    if (!site || !body) return false;
    if (site.recordId && graphById.has(site.recordId)) {
      openNode(graphById.get(site.recordId), {layer});
      return true;
    }
    const reg = getRegistry();
    const system = reg?.byId.get('system:' + sysSlug);
    const planetRec = reg?.byId.get('planet:' + sysSlug + ':' + body.id);
    const recId = 'site:' + sysSlug + ':' + body.id + ':' + site.key;
    openedSitesById.set(recId, { site, body, sysSlug });
    const title = site.title || site.key;
    const parentMeta = planetRec
      ? { ...recordMeta(planetRec), shape: 'circle', kindLabel: bodyKind(body) }
      : system ? { ...recordMeta(system), shape: 'circle', kindLabel: 'Система' } : null;
    const selfMeta = {
      id: recId, kind: 'site', label: title, name: title,
      letter: title.replace(/^[^\p{L}]+/u, '').charAt(0).toUpperCase() || '?',
      shape: site.kind === 'story' ? 'circle' : 'hexagon',
      kindLabel: site.kind === 'story' ? 'Сюжет' : 'Локация',
    };
    const view = {
      id: recId, code: '', title, shortTitle: '', recruit: '', images: [],
      subtitle: (site.kind === 'story' ? 'Сюжет · ' : 'Локация · ') + body.name,
      description: [
        system ? 'Система «' + system.title + '», планета «' + body.name + '».' : 'Планета «' + body.name + '».',
        site.description || '',
      ].filter(Boolean).join(' '),
      beacon: site.kind === 'story', completed: false, article: null, modules: [], materials: [],
      submap: null, parentMeta, self: selfMeta,
      canEdit: false, characters: [], children: [], roster: [], branch: [],
    };
    const upper = isPhenomOpen() && layer !== 'phenom';
    const handlers = {
      onChild: id => openRecord(id),
      onParent: () => {
        if (upper) closeStory();
        else closePhenom();
        if (planetRec) openRecord(planetRec.id);
        else if (system && getOpenSystem()?.slug !== sysSlug) openRecord(system.id);
      },
    };
    if (upper) { openStoryNodeCurrent = null; openStory(view, handlers); }
    else { openWorldNodeCurrent = null; openWorldWindow(view, handlers); }
    noteRecord(recId, upper ? 'story' : 'phenom');
    return true;
  }
  setRecordOpener('planet', rec => openPlanetWindow(rec));
  function shipRecordView(rec) {
    const reg = getRegistry();
    const parent = rec.parentId ? reg.byId.get(rec.parentId) : null;
    const kids = (reg.children.get(rec.id) || []).map(id => reg.byId.get(id)).filter(r => r && r.kind === 'building');
    return {
      id: rec.id, code: '', title: rec.title, shortTitle: '', recruit: '', images: rec.images || [],
      subtitle: rec.kind === 'building' ? `Здание Фенома · ${parent ? parent.title : ''}` : 'Район Фенома',
      description: rec.text || '', beacon: false, completed: false, article: null, modules: [], materials: [],
      submap: null, parentMeta: parent ? recordMeta(parent) : null, self: recordMeta(rec), canEdit: false,
      characters: [], children: kids.map(recordMeta), roster: [], branch: [],
    };
  }
  function openShipWindow(rec) {
    openStoryNodeCurrent = null;   // «Правки» у района/здания нет
    openStory(shipRecordView(rec), {
      onParent: () => {
        const parent = rec.parentId;
        if (parent && graphById.has(parent)) { closeStory(); return; }   // Феном лежит под окном
        if (parent) openRecord(parent, '', {fromShip: true});
      },
      onChild: (id) => openRecord(id, '', {fromShip: true}),
      onCharacter: () => {},
    });
    noteRecord(rec.id, 'story');
  }
  /* Статья — окном записи (02.11.2026, шаг 4.4): тело — копия статьи целиком
     (на якоре раздела, если пришли по нему), в панели «Используется в» — точки,
     которые показывают её разделы (relations.json). Слой — как у мировой
     точки: открыто окно — поверх него, иначе нижний. */
  function articleView(rec) {
    const reg = getRegistry();
    const users = reg.records.filter(r => r.content.moduleRefs.some(ref => ref.recordId === rec.id));
    return {
      id: rec.id, code: '', title: rec.title, shortTitle: '', recruit: '', images: [], description: '',
      documentUrl: rec.url, beacon: false, completed: false, article: null, modules: [], materials: [],
      submap: null, parentMeta: null, self: {id: rec.id, kind: 'article', label: rec.title.replace(/\s*\(ред\.\)\s*$/, ''),
        name: rec.title, letter: '', shape: 'square'},
      canEdit: false, characters: [], insideLabel: 'Используется в',
      children: users.map(r => recordMeta(r)), roster: [], branch: [],
    };
  }
  function openArticleWindow(rec, anchor, layer) {
    const view = {...articleView(rec), anchor: anchor || ''};
    const handlers = {
      onChild: (id) => openRecord(id),
      onCharacter: (id) => openRecord(id),
    };
    const upper = layer ? layer === 'story' && isPhenomOpen() : isPhenomOpen();
    if (upper) {
      openStoryNodeCurrent = null;
      openStory(view, handlers);
    } else {
      openWorldNodeCurrent = null;
      if (isStoryOpen()) closeStory();
      openWorldWindow(view, handlers);
    }
    noteRecord(rec.id, upper ? 'story' : 'phenom', {anchor: anchor || ''});
  }
  const openShipRecord = (rec, anchor, options) => {
    const target = rec.mapTargets[0];
    const host = target && graphById.get(target.recordId);
    if (!host) return false;
    if (!(isPhenomOpen() && openWorldNodeCurrent === host)) openNode(host, {layer: 'phenom'});
    if (!options.fromShip) focusSubmap(target.key, false);
    openShipWindow(rec);
    return true;
  };
  setSubmapRecordHandler((key) => {
    const reg = getRegistry();
    const rec = reg && reg.records.find(r => (r.kind === 'zone' || r.kind === 'building') && r.source.key === key);
    if (rec) openShipRecord(rec, '', {fromShip: true});
  });
  setRecordOpener('zone', openShipRecord);
  setRecordOpener('building', openShipRecord);

  /* «Назад» к предыдущей записи того же слоя (js/navigation.js): открыть её
     снова в том же слое и на той же вкладке, без перелёта камеры. */
  setRestorer((entry) => {
    const node = graphById.get(entry.id);
    if (node) { openNode(node, {...entry.opts, layer: entry.layer}); return true; }
    const rec = getRegistry() && getRegistry().byId.get(entry.id);
    if (rec && (rec.kind === 'zone' || rec.kind === 'building')) { openShipWindow(rec); return true; }
    if (rec?.kind === 'planet') return openPlanetWindow(rec, entry.layer);
    if (typeof entry.id === 'string' && openedShipsById.has(entry.id)) {
      const saved = openedShipsById.get(entry.id);
      return openShipBodyWindow(saved.ship, saved.sysSlug, entry.layer);
    }
    if (typeof entry.id === 'string' && openedSitesById.has(entry.id)) {
      const saved = openedSitesById.get(entry.id);
      return openLocationArticleWindow(saved.site, saved.body, saved.sysSlug, entry.layer);
    }
    if (rec && rec.kind === 'article') { openArticleWindow(rec, entry.opts.anchor, entry.layer); return true; }
    const sys = typeof entry.id === 'string' && entry.id.startsWith('system:')
      && systemChoices.find(s => s.id === entry.id);
    if (sys) { openSystem(sys.title); return true; }
    return false;
  });

  /* Ссылка сразу на точку (17.09.2026) — для постов в канале и VK:
     - Telegram: https://t.me/phenome2_bot/PhenomeMap?startapp=<id> — Mini App
       получает <id> в initDataUnsafe.start_param (и в адресе как tgWebAppStartParam);
     - браузер: https://greyspiritfru.github.io/galaxy-map/?open=<id>.
     <id> — id сюжета/локации/персонажа из JSON (латиница, цифры, «-» и «_» —
     других знаков startapp не допускает). Камера летит к точке, окно открывается
     как от тапа по маркеру; точка внутри системы открывается сразу поверх карты.
     Ссылки выдаёт бот: «ссылки», «ссылка <название>». */
  const systemStartKeys = new Map([
    ['federation', 'предел_федерации'],
    ['sol', 'солнце'],
    ['tsekoran', 'цекоран'],
    ['chors_compass', 'компас_хора'],
    ['khar-ra', 'кхар-ра'],
    ['deneb', 'денеб'],
    ['eliontel', 'элион’тель'],
    ['abyss', 'бездна'],
    ['talzeur', 'тальзеур'],
    ['tau_ceti', 'тау_кита'],
    ['solviris_corona', 'корона_солвирис'],
    ['g-ux71', 'g-ux71'],
  ]);

  async function openFromLink(readySlugs) {
    const tg = window.Telegram && window.Telegram.WebApp;
    const params = new URLSearchParams(location.search);
    const telegramStart = tg?.initDataUnsafe?.start_param || params.get('tgWebAppStartParam');
    const fragment = new URLSearchParams(location.hash.slice(1));
    const systemStart = telegramStart || params.get('startapp') || fragment.get('tgWebAppStartParam') || '';
    const match = /^sys_([a-z0-9_-]+?)(_3d)?$/.exec(systemStart);
    const startSlug = match && systemStartKeys.get(match[1]);
    // URLSearchParams already decodes the percent-encoded UTF-8 slug.
    const webSlug = params.get('system')?.normalize().replace(/['ʼ‘]/g, '’') ?? '';
    const slug = startSlug || slugify(webSlug);
    if (slug && readySlugs.has(slug)) {
      const graphics = startSlug ? match[2] === '_3d' : params.get('view') === 'graphics';
      const title = systemChoices.find(choice => choice.id === 'system:' + slug)?.title
        ?? slug.replaceAll('_', ' ');
      await setSystemViewMode(graphics ? 'graphics' : 'scheme');
      await openSystem(title);
      return;
    }

    /* С 02.11.2026 адрес разбирает js/address.js: старые <id>, <id>--rolls,
       <id>--notes, tour, welcome, sections — как раньше; новые r1_… — любая
       запись (район, статья с якорем), открывает openRecord. */
    const addr = decodeAddress(telegramStart || params.get('open') || '');
    if (!addr) return;
    let id = addr.special || '';
    /* startapp=sections (?open=sections) — сразу «Ноды» (с 02.11.2026 — планшет; было «по разделам»):
       для кнопки «Сюжеты и набор» в канале. Точки с таким id нет и быть не должно. */
    // startapp=tour (?open=tour) — сразу обучение: для кнопки в канале.
    if (id === 'tour') { startTour(); return; }
    /* startapp=welcome — ссылка для рекламы (v=157): обучение только при
       ПЕРВОМ заходе с этого устройства (отметка galaxyMapTourSeen ставится
       при запуске тура), дальше та же ссылка ведёт сразу в каталог — иначе
       обучение вылезало бы при каждом переходе по ссылке из поста. */
    if (id === 'welcome') {
      if (!tourSeen()) { startTour(); return; }
      id = 'sections';
    }
    if (id === 'sections') { setViewMode('nodes', true, null, 'planshet'); return; }
    if (addr.special) return;
    /* <id>--rolls — персонаж сразу на вкладке «Броски» (08.10.2026): кнопка
       «🎲 … на карте» под броском в группе (dice_rolls.py); <id>--notes — сразу
       «Заметки» (16.10.2026, character_notes.py). Вкладки — только у персонажа. */
    openRecord(addr.id, addr.anchor, {tab: addr.tab});
  }

  /* Редактор персонажей (js/editor.js): выбор места тапом. Окна над картой
     на время выбора закрываются, сверху висит полоска с подсказкой и
     «Отмена»; после тапа (или отмены) окно персонажа открывается заново
     сразу на вкладке «Правка» — черновик формы хранится в editor.js. */
  const pickBanner = document.getElementById('pickBanner');
  const pickBannerText = document.getElementById('pickBannerText');
  let pickCancel = null;
  document.getElementById('pickBannerCancel').addEventListener('click', () => { if (pickCancel) pickCancel(); });

  function wireEditor(graph) {
    // Пока идёт выбор места, кнопка «✏️ Мои персонажи» внизу карты спрятана
    // (.is-picking в css): открыть список посреди выбора — потерять форму.
    const showPickBanner = (text) => {
      pickBannerText.textContent = text;
      pickBanner.hidden = false;
      document.body.classList.add('is-picking');
    };
    const hidePickBanner = () => {
      pickBanner.hidden = true;
      pickCancel = null;
      document.body.classList.remove('is-picking');
    };
    const reopen = (char) => {
      hidePickBanner();
      const node = graph.get(char.id);
      if (node) openNode(node, {edit: true});
    };
    const closeLayers = () => {
      closeModal();
      closeCharacter();
      closeStory();
    };
    /* Место выбирается на pointerup (panzoom) / тапу по схеме корабля,
       а на телефоне браузер ПОСЛЕ этого досылает синтетический click в ту же
       точку экрана. Открой форму сразу — click попадал в неё: чаще всего в
       «📝 Изменить описание» (стоит как раз посередине), и карта закрывалась,
       а бот просил текст. Поэтому форма открывается после этого click (он
       гасится) или через паузу, если его не будет (мышь без click, старый WebView). */
    const afterTap = (fn) => {
      let done = false;
      const run = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        document.removeEventListener('click', swallow, true);
        fn();
      };
      const swallow = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setTimeout(run, 0);
      };
      document.addEventListener('click', swallow, true);
      const timer = setTimeout(run, 450);
    };
    // Общий выбор места на карте галактики: для персонажа и для сюжета/локации.
    // reopenForm — как вернуться к своей форме после тапа или «Отмены».
    const pickPlace = (label, onPick, reopenForm) => {
      closeLayers();
      closePhenom();
      if (isSystemOpen()) closeSystem();
      if (viewMode === 'nodes') setViewMode('map', true);
      showPickBanner(`📍 Тапни, где стоит ${label}`);
      const back = () => { hidePickBanner(); reopenForm(); };
      mapPickHandler = (p) => { onPick(p); hidePickBanner(); afterTap(reopenForm); };
      pickCancel = () => { mapPickHandler = null; back(); };
    };
    initEditor({
      graph,
      pickPlace,
      systems: systemChoices,
      // Место сюжета/локации внутри системы: её окно, тап — systemX/systemY.
      pickInSystem(label, systemId, onPick, reopenForm) {
        const choice = systemChoices.find(s => s.id === systemId);
        if (!choice) return;
        closeLayers();
        closePhenom();
        const back = () => { hidePickBanner(); reopenForm(); };
        openSystem(choice.title);
        showPickBanner(`🪐 Тапни, где в системе «${choice.title}» стоит ${label}`);
        const done = () => { if (isSystemOpen()) closeSystem(); back(); };
        // Третий путь, кроме тапа и «Отмены»: окно закрыли ✕/«назад» — closeSystem сам вызовет back.
        setSystemPickHandler((p) => { onPick(p); hidePickBanner(); afterTap(done); }, back);
        pickCancel = () => { setSystemPickHandler(null); done(); };
      },
      openCharacterEditor(node) {
        openNode(node, {edit: true});
      },
      pickOnMap(char, onPick) {
        pickPlace(char.name || 'персонаж', onPick, () => reopen(char));
      },
      pickOnSubmap(char, locationNode, onPick) {
        closeLayers();
        openWorldNode(locationNode);
        // Окно точки теперь открывается описанием, а место выбирают на её карте.
        openSubmapView();
        showPickBanner(`🏙 Тапни, где на карте «${nodeTitle(locationNode)}» стоит ${char.name || 'персонаж'}`);
        const done = () => { if (isPhenomOpen()) closePhenom(); reopen(char); };
        // Третий путь, кроме тапа и «Отмены»: окно закрыли ✕/«назад» —
        // closePhenom сам вызовет onAbort, и мы вернёмся к форме.
        setSubmapPickHandler((p) => { onPick(p); hidePickBanner(); afterTap(done); }, () => reopen(char));
        pickCancel = () => { setSubmapPickHandler(null); done(); };
      },
    });

    // «✏️ Правка» в обоих слоях окна точки — владельцу группы и игроку на своём маркере.
    document.getElementById('storyEdit').addEventListener('click', () => {
      if (openStoryNodeCurrent) showNodeEditor(openStoryNodeCurrent);
    });
    document.getElementById('phenomEdit').addEventListener('click', () => {
      if (openWorldNodeCurrent) showNodeEditor(openWorldNodeCurrent);
    });
  }

  /* «Схема корабля Феном» (первый пункт шторки «Феном ▴»; до v=227 — кнопка «Феном» на панели) ведёт в
     точку Феном — тем же перелётом
     камеры, что и тап по её маркеру (instant: false — карта тут видна).
     С 02.11.2026 (v=219, владелец: «некоторые игроки вообще не знали про
     схему») окно открывается сразу на схеме корабля — вкладке «Карта»;
     тап по маркеру Фенома по-прежнему открывает описание. Координаты — из
     графа, а не вписаны числами, чтобы не разъехаться при переносе маркера;
     нет узла "phenome" — молча ничего (ловится глазами, как рассинхрон
     манифеста). */
  window.__mapOpenShip = async () => {
    const graph = await graphReady;
    const phenom = graph.get('phenome');
    if (!phenom) return;
    if (isSystemOpen()) {
      if (isSystemNodesOpen()) setSystemNodesOpen(false);
      openNode(phenom, {submap: true});
      return;
    }
    // До v=247 здесь ждали popstate закрытия шторки (он снимал открытие окна) — теперь отмена только по nav-close.
    goToNode(phenom, false, {submap: true});
  };
  // Значок пункта — маркер Фенома (переходы рисуются формой маркера, правило 24.09.2026).
  window.__mapShipIcon = async () => {
    const phenom = (await graphReady).get('phenome');
    return phenom ? markerEl(tabIconOf(phenom, {}), 'corner-node-icon') : null;
  };

  /* --- П.3: клик по названию системы (реальные <text> из экспорта StellarMaps) ---
     Ждём document.fonts.ready: в карте зашит кастомный шрифт (Orbitron), и если
     измерять getBBox() до его загрузки, размеры текста считаются по запасному
     шрифту — область клика получается смещена относительно того, что видно на экране. */
  const setupSystemLabels = (readySlugs, names) => {
    svg.querySelectorAll('text').forEach(textEl => {
      let name = textEl.textContent.trim();
      if (!name) return;
      const renamed = typeof names[name] === 'string' ? names[name].trim() : '';
      if (renamed) {
        textEl.textContent = renamed;
        name = renamed;
      }

      // Названия фракций/цивилизаций в экспорте StellarMaps используют другой
      // шрифт (Impact, крупнее), чем обычные системы (Tahoma, мельче) —
      // по этому признаку их и отсеиваем. Это просто return: у таких подписей
      // не заводится ни обработчика, ни мишени, ни даже курсора — они не
      // стоят вообще ничего и на производительность не влияют.
      const fontFamily = textEl.getAttribute('font-family') || '';
      const fontSize = parseFloat(textEl.getAttribute('font-size') || '0');
      if (fontFamily === 'Impact' || fontSize >= 4.5) {
        // Названия фракций остаются на экране во время перетаскивания — их
        // всего пара десятков, на кадр они не влияют, зато по ним видно, куда
        // ты едешь (см. .map-label-major в css/styles.css). Тот же класс, что
        // и у территорий (classifyPoliticalOverlay выше) — режим "Графика"
        // гасит оба одним CSS-правилом, `.map-label-major` при этом отдельно
        // отвечает за видимость во время панорамирования и не пересекается по
        // смыслу: подпись готовой системы (см. ветку ниже) тоже major, но не
        // political — её "Графика" не трогает, это не название империи.
        textEl.classList.add('map-label-major', 'map-political');
        return;
      }

      /* Интерактивны ТОЛЬКО системы, у которых уже есть готовая карта
         (systems/manifest.json). Для остальных полутора тысяч подписей не
         делаем ничего: они остаются просто рисунком.

         Раньше мишень создавалась под КАЖДУЮ подпись — это 1616 вызовов
         getBBox() на старте (каждый принудительно пересчитывает геометрию)
         и столько же лишних узлов в DOM, больше половины которых вдобавок
         лежали под маской и были не видны и не нажимаемы. Сейчас и то, и
         другое — по числу готовых систем, то есть на два порядка меньше.

         ⚠️ Побочный эффект: в режиме калибровки (📍) тап по названию
         неготовой системы больше не показывает её координаты. Координаты
         по-прежнему даёт клик по любому месту карты (см. onClick у
         createPanZoom), так что рабочий процесс расстановки маркеров жив. */
      const slug = slugify(name);
      if (!readySlugs.has(slug)) return;
      // Для значков того, что внутри системы (renderSystemBadges).
      if (!labelsBySlug.has(slug)) labelsBySlug.set(slug, []);
      labelsBySlug.get(slug).push(textEl);

      textEl.setAttribute('fill', '#AFEEEE'); // подсветка готовых систем
      textEl.classList.add('map-label-major'); // видна всегда: и в 🏷️, и на общем виде
      textEl.classList.remove('map-label-minor');
      // Из гаснущей группы мелких — рядом с ней, тем же слоем.
      if (textEl.parentNode === minorLabels) minorLabels.parentNode.insertBefore(textEl, minorLabels);
      textEl.style.cursor = 'pointer';

      // невидимая область побольше самого текста — легче попасть пальцем
      let bbox;
      try { bbox = textEl.getBBox(); } catch (e) { return; }
      const hit = document.createElementNS(ns, 'rect');
      hit.setAttribute('class', 'sys-hit');
      hit.setAttribute('x', bbox.x - 2);
      hit.setAttribute('y', bbox.y - 2);
      hit.setAttribute('width', bbox.width + 4);
      hit.setAttribute('height', bbox.height + 4);
      hit.setAttribute('fill', 'transparent');
      textEl.parentNode.insertBefore(hit, textEl);

      const trigger = () => {
        if (mapPickHandler) { finishMapPick({x: bbox.x + bbox.width/2, y: bbox.y + bbox.height/2}); return; }
        if (calibMode) { showCalib(bbox.x + bbox.width/2, bbox.y + bbox.height/2); return; }
        openSystem(name);
      };
      // помечаем оба элемента — и невидимую область, и сам текст —
      // чтобы клик срабатывал независимо от того, куда именно попал палец
      hit.__onTap = trigger;
      textEl.__onTap = trigger;
    });
  };

  const fontsReady = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();
  const labelsReady = Promise.all([fontsReady, manifestPromise, namesPromise]).then(([, readySlugs, names]) => {
    setupSystemLabels(readySlugs, names);
    // Сохранённый выбор режима подписей применяем именно ЗДЕСЬ, а не раньше:
    // класс .map-label-major проставляется внутри setupSystemLabels, и до
    // этого момента "важных" подписей ещё нет — включив режим раньше, мы бы
    // на секунду спрятали вообще всё, включая названия фракций.
    // v=187: по умолчанию ВКЛЮЧЕНА (решение игрока) — выключенной остаётся
    // только у того, кто сам её выключил ('0').
    let saved = null;
    try { saved = localStorage.getItem(LABELS_MINIMAL_KEY); } catch (e) {}
    applyLabelsMinimal(saved !== '0');
  });
  // Значкам нужны и размеры подписей (после шрифта), и граф.
  Promise.all([labelsReady, graphReady]).then(([, graph]) => renderSystemBadges(graph));
  // Карта, подписи и точки на месте — убрать заставку (js/splash.js). И при
  // ошибке тоже: лучше пустая карта с панелью, чем вечная заставка.
  Promise.all([labelsReady, graphReady]).finally(hideSplash).catch(() => {});

})();
