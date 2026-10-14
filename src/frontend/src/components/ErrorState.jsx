import { Alert, Button } from 'antd';

// Единый показ ошибки загрузки: сообщение + кнопка «Повторить».
export default function ErrorState({ title = 'Не удалось загрузить данные', error, onRetry }) {
  // R0-6 (D7): принимаем и строку, и Error — объект ошибки никогда не
  // интерполируется в UI (иначе в баннер попадает «Error: …»).
  const text = typeof error === 'string' ? error : error?.message;
  return (
    <Alert
      type="error"
      showIcon
      message={text ? `${title}: ${text}` : title}
      action={
        onRetry ? (
          <Button size="small" onClick={onRetry}>
            Повторить
          </Button>
        ) : null
      }
    />
  );
}
