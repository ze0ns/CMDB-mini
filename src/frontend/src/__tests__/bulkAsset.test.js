// suggestAssetName — имя ИТ-актива по умолчанию из выделенных КЕ
// (реестр КЕ → «Создать ИТ-Актив»): один ответственный → «РМ <ФИО>».
import { describe, expect, it } from 'vitest';
import { suggestAssetName } from '../components/BulkAssetModal';

describe('suggestAssetName', () => {
  it('один ответственный у всех КЕ → «РМ <ФИО>»', () => {
    const cis = [
      { id: 1, managed_by: 'Макарчук' },
      { id: 2, managed_by: '  Макарчук ' },
    ];
    expect(suggestAssetName(cis)).toBe('РМ Макарчук');
  });

  it('разные ответственные или все пустые — пусто; один реальный — подсказка', () => {
    expect(suggestAssetName([{ managed_by: 'А' }, { managed_by: 'Б' }])).toBe('');
    // мониторы без ответственного не мешают: реальный владелец один
    expect(suggestAssetName([{ managed_by: null }, { managed_by: 'Б' }])).toBe('РМ Б');
    expect(suggestAssetName([{ managed_by: '' }])).toBe('');
    expect(suggestAssetName([])).toBe('');
    expect(suggestAssetName(undefined)).toBe('');
  });
});
