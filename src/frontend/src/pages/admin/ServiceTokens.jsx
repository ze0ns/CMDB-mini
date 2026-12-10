import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import { IntegrationTokensCard } from './settings/IntegrationTokensCard.jsx';

// Сервисные токены (JWT) — самостоятельный пункт меню
// «Администрирование → Сервисные токены». Карточка та же, что и во вкладке
// «Интеграции» настроек (единый источник — settings/IntegrationTokensCard.jsx):
// выпуск с однократным показом, список, ротация, отзыв.
export default function ServiceTokens() {
  useDocumentTitle('Сервисные токены');
  return (
    <>
      <PageHeader
        title="Сервисные токены"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Сервисные токены' },
        ]}
      />
      <IntegrationTokensCard />
    </>
  );
}