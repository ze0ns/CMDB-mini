import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import react from 'eslint-plugin-react';

// Стражи единого UI-слоя (UI_IMPROVEMENT_PLAN §11.2, задача R1-5):
// страницы не должны обходить общие контракты — DataTable, lib/format,
// destroyOnHidden. Обход ловится локальным `npm run lint` и CI.

const TABLE_MSG =
  'Используйте components/DataTable.jsx — единая таблица реестров (скелетон, «Всего:», scroll.x). Прямой antd Table запрещён (UI-план §11.2, R1-4).';
const DATE_MSG =
  'Форматирование/транспорт дат — только через lib/format.js (fmtDate/fmtDateTime/toISODate...). Прямые .format()/.toISOString() разбросаны по UI и ломают единый формат (UI-план §11.1).';
const DEPRECATED_MODAL =
  "destroyOnClose удалён в antd 5.29 — используйте destroyOnHidden (UI-план D8).";

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'scripts/**', 'vite.config.js', 'eslint.config.js'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks, react },
    rules: {
      'no-unused-vars': [
        'error',
        { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // JSX-использование импортов считает только это правило (core no-unused-vars
      // не видит ссылки внутри JSX-тегов)
      'react/jsx-uses-vars': 'error',
      'react/jsx-uses-react': 'off',
      'react-hooks/rules-of-hooks': 'error',
      // существующие осознанные отключения помечены eslint-disable-комментариями
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'antd', importNames: ['Table'], message: TABLE_MSG },
            // R3-4: статический message не наследует тему/контекст — только App.useApp()
            {
              name: 'antd',
              importNames: ['message'],
              message: 'Используйте const { message } = App.useApp() (antd <App> из R3-4) — статические message.* не знают про тему и контейнер.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          // dayjs(v).format(...), values.date.format(...) и т.п.
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='format']",
          message: DATE_MSG,
        },
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='toISOString']",
          message: DATE_MSG,
        },
        {
          selector: "JSXAttribute[name.name='destroyOnClose']",
          message: DEPRECATED_MODAL,
        },
      ],
    },
  },
  {
    // исключения самих стражей: обёртка таблицы и модуль формата дат
    files: ['src/components/DataTable.jsx', 'src/lib/format.js'],
    rules: {
      'no-restricted-imports': 'off',
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='destroyOnClose']",
          message: DEPRECATED_MODAL,
        },
      ],
    },
  },
  {
    files: ['src/**/*.test.js', 'src/**/*.test.jsx'],
    languageOptions: { globals: { ...globals.node } },
  },
];
