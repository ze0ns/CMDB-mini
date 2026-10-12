import { Alert, Button } from 'antd';

// Единый показ ошибки загрузки: сообщение + кнопка «Повторить».
export default function ErrorState({ title = 'Не удалось загрузить данные', error, onRetry }) {
  return (
    <Alert
      type="error"
      showIcon
      message={error ? `${title}: ${error}` : title}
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
