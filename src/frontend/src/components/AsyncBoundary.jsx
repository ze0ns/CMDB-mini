import { Button, Result, Spin } from 'antd';
import { Component, Suspense } from 'react';

// Ловит ошибки рендера поддерева и показывает экран восстановления,
// не «роняя» всё приложение в белый экран. Плюс Suspense для ленивых маршрутов.
class Boundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // eslint-disable-next-line no-console
    console.error('UI error:', error, info);
  }

  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <Result
          status="error"
          title="Что-то пошло не так"
          subTitle={String(this.state.error?.message || this.state.error)}
          extra={
            <Button type="primary" onClick={() => window.location.reload()}>
              Перезагрузить страницу
            </Button>
          }
        />
      );
    }
    return this.props.children;
  }
}

export default function AsyncBoundary({ resetKey, fallback, children }) {
  return (
    <Boundary resetKey={resetKey}>
      <Suspense
        fallback={fallback ?? <div className="center-block"><Spin size="large" /></div>}
      >
        {children}
      </Suspense>
    </Boundary>
  );
}
