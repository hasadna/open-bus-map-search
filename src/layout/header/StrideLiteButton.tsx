import { useTranslation } from 'react-i18next'
import type { StrideBackend } from 'src/api/strideLite'
import { useStrideBackend } from 'src/hooks/useStrideLiteOptIn'

export const StrideLiteButton = () => {
  const { t } = useTranslation()
  const { backend, setBackend, configured } = useStrideBackend()
  return (
    <select
      aria-label={t('strideLite.backend_switch_label')}
      value={backend}
      onChange={(event) => setBackend(event.target.value as StrideBackend)}>
      <option value="postgres">PostgreSQL</option>
      <option value="clickhouse" disabled={!configured}>ClickHouse</option>
      <option value="duckdb">DuckDB</option>
    </select>
  )
}
