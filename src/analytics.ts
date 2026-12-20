import ReactGAImport from 'react-ga4'
import { strideBackend } from 'src/api/strideLite'

// react-ga4's default export is nested under `.default` under some CJS/ESM interop
// (e.g. Vite/Rolldown), so unwrap it to keep the shared singleton.
export const ReactGA =
  (ReactGAImport as unknown as { default?: typeof ReactGAImport }).default ?? ReactGAImport

export const apiBackend = () =>
  ({ postgres: 'production', clickhouse: 'stride-lite', duckdb: 'duckdb' })[strideBackend()]
