import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from 'antd';
import ruRU from 'antd/locale/ru_RU';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import 'dayjs/locale/ru';
import App from './App';
import './index.css';

dayjs.locale('ru');
// R0-2 (D2): явный формат при парсинге дат из URL (см. lib/format.js) —
// без плагина dayjs('2026-10-01', 'YYYY-MM-DD') не парсит по формату.
dayjs.extend(customParseFormat);

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ConfigProvider locale={ruRU}>
      <App />
    </ConfigProvider>
  </React.StrictMode>,
);
