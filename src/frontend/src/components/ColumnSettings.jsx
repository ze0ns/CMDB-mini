import { Button, Checkbox, Popover } from 'antd';
import { ColumnWidthOutlined } from '@ant-design/icons';

// P2 (бывш. U18): настройка видимости колонок реестра. Компонент контролируемый —
// состояние хранит и персистит родитель (localStorage), чтобы выбор переживал
// перезагрузку и не зависел от сервера.
export default function ColumnSettings({ options, hidden, onChange }) {
  const visible = options.map((o) => o.key).filter((k) => !hidden.includes(k));
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      title="Колонки"
      content={
        <Checkbox.Group
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
          value={visible}
          onChange={(vals) =>
            onChange(options.map((o) => o.key).filter((k) => !vals.includes(k)))
          }
          options={options.map((o) => ({ label: o.label, value: o.key }))}
        />
      }
    >
      <Button icon={<ColumnWidthOutlined />} title="Выбрать, какие колонки показывать">
        Колонки
      </Button>
    </Popover>
  );
}
