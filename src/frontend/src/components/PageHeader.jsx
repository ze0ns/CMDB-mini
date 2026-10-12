import { Breadcrumb, Space, Typography } from 'antd';
import { Link } from 'react-router-dom';

// Заголовок страницы: «хлебные крошки» + заголовок + действия.
// Единая точка для ориентации в приложении (все экраны, кроме Login).
export default function PageHeader({ title, breadcrumbs, extra }) {
  return (
    <div style={{ marginBottom: 16 }}>
      {breadcrumbs?.length ? (
        <Breadcrumb
          style={{ marginBottom: title ? 8 : 0 }}
          items={breadcrumbs.map((b) => ({
            title: b.to ? <Link to={b.to}>{b.title}</Link> : b.title,
          }))}
        />
      ) : null}
      {title ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <Typography.Title level={4} style={{ margin: 0 }}>
            {title}
          </Typography.Title>
          {extra ? <Space wrap>{extra}</Space> : null}
        </div>
      ) : null}
    </div>
  );
}
