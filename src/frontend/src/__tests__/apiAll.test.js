// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { apiAll } from '../api';

// R2-5: apiAll докачивает страницы ПАРАЛЛЕЛЬНО (было — последовательный
// цикл из N RTT; на 5000 КЕ это секунды блокировки группировки).

function pageResponse(page, pageSize, total) {
  const start = (page - 1) * pageSize;
  const count = Math.max(0, Math.min(pageSize, total - start));
  const items = Array.from({ length: count }, (_, i) => ({ id: start + i + 1 }));
  return { ok: true, status: 200, json: async () => ({ items, total }) };
}

describe('apiAll (parallel)', () => {
  it('3 страницы: всего запросов = ceil(total/pageSize), порядок сохранён', async () => {
    let active = 0;
    let maxActive = 0;
    const urls = [];
    vi.stubGlobal('fetch', async (url) => {
      urls.push(String(url));
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      const u = new URL(String(url), 'http://test');
      return pageResponse(
        Number(u.searchParams.get('page')),
        Number(u.searchParams.get('page_size')),
        600,
      );
    });

    const res = await apiAll('/api/ci', { q: 'x' }, { pageSize: 200, cap: 5000 });
    vi.unstubAllGlobals();

    expect(res.total).toBe(600);
    expect(res.items.length).toBe(600);
    expect(res.truncated).toBe(false);
    expect(urls.length).toBe(3);
    // параллельность: страницы 2 и 3 were in-flight одновременно
    expect(maxActive).toBeGreaterThanOrEqual(2);
    // порядок: id идут по возрастанию страниц
    expect(res.items[0].id).toBe(1);
    expect(res.items[599].id).toBe(600);
  });

  it('cap ограничивает число страниц и помечает truncated', async () => {
    vi.stubGlobal('fetch', async (url) => {
      const u = new URL(String(url), 'http://test');
      return pageResponse(
        Number(u.searchParams.get('page')),
        Number(u.searchParams.get('page_size')),
        5000,
      );
    });
    const res = await apiAll('/api/ci', {}, { pageSize: 200, cap: 1000 });
    vi.unstubAllGlobals();
    expect(res.items.length).toBe(1000);
    expect(res.truncated).toBe(true);
  });
});
