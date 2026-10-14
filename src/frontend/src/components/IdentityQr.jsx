import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Space, Tooltip, Typography } from 'antd';
import { fmtStamp } from '../lib/format';
import { useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';


// Скачивание SVG из DOM-узла (без canvas — работает и в jsdom).
function saveSvg(node, filename) {
  if (!node) return;
  const xml = new XMLSerializer().serializeToString(node);
  const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

/**
 * QR-панель идентификации объекта (КЕ, ИТ-актив).
 *
 * Кодирует пары «Подпись: значение» (пустые значения отбрасываются) и метку
 * формирования. Ссылки в QR не кодируются — только данные объекта. Кнопка
 * «Перегенерировать» обновляет метку — QR пересобирается из текущих данных.
 *
 * props:
 *   items  — [{ label, value }] строки данных;
 *   size   — сторона QR в px (по умолчанию 180);
 *   file   — имя файла при скачивании (по умолчанию qr.svg).
 */
export default function IdentityQr({ items = [], size = 180, file = 'qr.svg' }) {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const [stamp, setStamp] = useState(() => fmtStamp(new Date()));
  const svgRef = useRef(null);

  const payload = useMemo(() => {
    const lines = items
      .filter((i) => i.value !== null && i.value !== undefined && String(i.value).trim() !== '')
      .map((i) => `${i.label}: ${i.value}`);
    lines.push(`Сформирован: ${stamp}`);
    return lines.join('\n');
  }, [items, stamp]);

  const regenerate = () => {
    setStamp(fmtStamp(new Date()));
    message.success('QR-код перегенерирован');
  };

  return (
    <Space direction="vertical" align="center" size="small" style={{ display: 'flex' }}>
      <div className="identity-qr" data-qr-stamp={stamp}>
        <QRCodeSVG
          ref={svgRef}
          value={payload}
          size={size}
          level="M"
          marginSize={2}
          title="QR-код объекта"
        />
      </div>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        Сформирован: {stamp}
      </Typography.Text>
      <Space wrap>
        <Tooltip title="Пересобрать QR из текущих данных с новой меткой времени">
          <Button size="small" icon={<ReloadOutlined />} onClick={regenerate}>
            Перегенерировать
          </Button>
        </Tooltip>
        <Button
          size="small"
          icon={<DownloadOutlined />}
          onClick={() => saveSvg(svgRef.current, file)}
        >
          Скачать SVG
        </Button>
      </Space>
    </Space>
  );
}
