import ScienceIcon from '@mui/icons-material/ScienceTwoTone'
import { useTranslation } from 'react-i18next'
import { useStrideBackend } from 'src/hooks/useStrideLiteOptIn'

const backendNames = {
  postgres: 'PostgreSQL',
  clickhouse: 'ClickHouse',
  duckdb: 'DuckDB',
}

const iconColors = {
  postgres: 'inherit',
  clickhouse: 'primary',
  duckdb: 'warning',
} as const

export const StrideLiteButton = () => {
  const { t } = useTranslation()
  const { backend, setBackend, configured } = useStrideBackend()
  const nextBackend = {
    postgres: configured ? 'clickhouse' : 'duckdb',
    clickhouse: 'duckdb',
    duckdb: 'postgres',
  } as const
  const label = `${t('strideLite.backend_switch_label')}: ${backendNames[backend]}`

  return (
    <button
      type="button"
      className="header-link"
      onClick={() => setBackend(nextBackend[backend])}
      aria-label={label}
      title={label}>
      <ScienceIcon fontSize="inherit" color={iconColors[backend]} />
    </button>
  )
}
