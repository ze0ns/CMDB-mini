import { Tabs, Row, Col } from 'antd';
import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import { ZabbixCard } from './settings/ZabbixCard.jsx';
import { ZabbixMappingCard } from './settings/ZabbixMappingCard.jsx';
import { AdCard } from './settings/AdCard.jsx';
import { AuthCard } from './settings/AuthCard.jsx';
import { OrgCard } from './settings/OrgCard.jsx';
import { InventoryCard } from './settings/InventoryCard.jsx';
import { QrCard } from './settings/QrCard.jsx';
import { CartLifecycleCard } from './settings/CartLifecycleCard.jsx';
import { CartInventoryCard } from './settings/CartInventoryCard.jsx';
import { LifecycleCard } from './settings/LifecycleCard.jsx';
import { CartPagesCard } from './settings/CartPagesCard.jsx';
import { IntegrationTokensCard } from './settings/IntegrationTokensCard.jsx';

export default function Settings() {
  useDocumentTitle('Настройки');
  return (
    <>
      <PageHeader
        title="Настройки"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Настройки' },
        ]}
      />
      {/* P1: 8 карточек в один скролл терялись — сгруппированы по смыслу;
          antd Tabs не размонтирует посещённые панели — формы не теряются */}
      <Tabs
        defaultActiveKey="integrations"
        items={[
          {
            key: 'integrations',
            label: 'Интеграции',
            children: (
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <ZabbixCard />
                  <ZabbixMappingCard />
                </Col>
                <Col xs={24} lg={12}>
                  <AdCard />
                  <CartPagesCard />
                </Col>
                <Col xs={24}>
                  <IntegrationTokensCard />
                </Col>
              </Row>
            ),
          },
          {
            key: 'docs',
            label: 'Документы и номера',
            children: (
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <OrgCard />
                </Col>
                <Col xs={24} lg={12}>
                  <InventoryCard />
                </Col>
                <Col xs={24} lg={24}>
                  <QrCard />
                </Col>
              </Row>
            ),
          },
          {
            key: 'system',
            label: 'Система и справочники',
            children: (
              <>
                <Row gutter={[16, 16]}>
                  <Col xs={24} lg={12}>
                    <AuthCard />
                  </Col>
                  <Col xs={24} lg={12}>
                    <LifecycleCard />
                  </Col>
                </Row>
                <Row gutter={[16, 16]}>
                  <Col xs={24} lg={12}>
                    <CartLifecycleCard />
                  </Col>
                  <Col xs={24} lg={12}>
                    <CartInventoryCard />
                  </Col>
                </Row>
              </>
            ),
          },
        ]}
      />
    </>
  );
}
