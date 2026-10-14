import { App as AntdApp } from 'antd';

// R4-4: закрытие заполненной формы требует подтверждения — раньше ESC/✕ молча
// теряли введённое. Вешать на Modal.onCancel: requestClose(onClose).
// Программное закрытие после успешного сохранения — прямой onClose(), минуя guard.
export default function useDirtyClose(form) {
  const { modal } = AntdApp.useApp();
  return (close) => {
    if (!form.isFieldsTouched()) {
      close();
      return;
    }
    modal.confirm({
      title: 'Закрыть без сохранения?',
      content: 'Введённые данные будут потеряны.',
      okText: 'Закрыть',
      okButtonProps: { danger: true },
      cancelText: 'Продолжить ввод',
      onOk: () => close(),
    });
  };
}
