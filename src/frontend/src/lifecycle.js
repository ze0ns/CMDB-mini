import { useEffect, useState } from 'react';
import { api } from './api';
import { ASSET_STATUS_META, STATUS_META } from './status';
import { CART_STATUS_META } from './cartStatuses';

// Глобальная витрина этапов жизненного цикла (настройка `lifecycle`).
//
// Применение — МУТАЦИЯ карт status.js (все потребители читают .label/.color
// в момент рендера, поэтому перекоса «старые подписи» не остаётся) + событие
// 'cmdb:lifecycle', на которое перерисовывается всё дерево (подписан
// AuthProvider). Пока настройка ни разу не сохранялась (saved=false), карты
// НЕ трогаем — их дефолты принадлежат status.js.

const MAPS = { ci: STATUS_META, it: ASSET_STATUS_META, cart: CART_STATUS_META };

let state = { saved: false, ci: [], it: [], cart: [] };
let bootstrapped = false;

function applyList(kind, list) {
  const map = MAPS[kind];
  if (!map) return;
  for (const st of list || []) {
    const meta = map[st.key];
    if (!meta) continue; // этап есть в настройке, но не во фронтовом enum-словаре
    meta.label = st.label;
    meta.color = st.color || 'default';
    if (st.hex) meta.hex = st.hex;
    meta.hidden = st.enabled === false;
    meta.order = st.order;
  }
  // Object.entries обходит в порядке вставки — пересобираем карту по order
  const keys = Object.keys(map).sort((a, b) => (map[a].order ?? 99) - (map[b].order ?? 99));
  for (const k of keys) {
    const v = map[k];
    delete map[k];
    map[k] = v;
  }
}

export function bootstrapLifecycle(force = false) {
  if (bootstrapped && !force) return Promise.resolve();
  bootstrapped = true;
  // B5: статусы картриджей — отдельная настройка cart_lifecycle, но тот же
  // механизм: мутация карты CART_STATUS_META + событие перерисовки.
  return Promise.all([
    api('/api/admin/integrations/lifecycle'),
    api('/api/admin/integrations/cart-lifecycle').catch(() => null),
  ])
    .then(([data, cdata]) => {
      state = { ...data, cart: cdata?.cart ?? [] };
      if (data?.saved) {
        applyList('ci', data.ci);
        applyList('it', data.it);
      }
      if (cdata?.saved) applyList('cart', cdata.cart);
      window.dispatchEvent(new Event('cmdb:lifecycle'));
    })
    .catch(() => {
      bootstrapped = false; // дефолты status.js остаются; повторим позже
    });
}

export function getLifecycle() {
  return state;
}

// Опции форм: только видимые этапы (скрытые в настройке не предлагаются
// для НОВЫХ выборов; фильтры реестров сознательно остаются полными —
// старые записи с «выключенным» этапом должны находиться).
export function visibleStatuses(kind) {
  return Object.entries(MAPS[kind])
    .filter(([, m]) => !m.hidden)
    .map(([value, m]) => ({ value, label: m.label }));
}

// Подписка на применение витрины: bump'ом перерисовать subtree.
export function useLifecycle() {
  const [, bump] = useState(0);
  useEffect(() => {
    const h = () => bump((n) => n + 1);
    window.addEventListener('cmdb:lifecycle', h);
    return () => window.removeEventListener('cmdb:lifecycle', h);
  }, []);
}
