/* Заставка загрузки (v=188): разметка в index.html (видна сразу, до
   модулей), стили — .splash в css/styles.css. Здесь — только уход: map.js
   зовёт hideSplash(), когда карта и точки готовы (или загрузка сорвалась).

   Минимум считаем от открытия страницы. На быстром входе логотип успевает
   проявиться, на медленном уходим сразу после готовности и двух кадров. */
import { wakePanel } from './panel-idle.js?v=334';

const SPLASH_MIN_MS = 450;
const SPLASH_FADE_MS = 350; // transition .splash в css (+ запас)

let hiding = false;
export function hideSplash() {
  const el = document.getElementById('splash');
  if (!el || hiding) return;
  hiding = true;
  const wait = Math.max(0, SPLASH_MIN_MS - performance.now());
  setTimeout(() => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      el.classList.add('is-done');
      setTimeout(() => {
        el.remove();
        wakePanel(document.getElementById('svgWidget'));
      }, SPLASH_FADE_MS + 100);
    };
    // Кадр на отрисовку карты под заставкой — иначе уход открыл бы пустоту.
    // Кадров может не быть (страница скрыта — Telegram свёрнут): тогда по
    // таймеру, чтобы заставка не висела до возвращения.
    requestAnimationFrame(() => requestAnimationFrame(go));
    setTimeout(go, 300);
  }, wait);
}
