import { useQueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { apiBackend, ReactGA } from 'src/analytics'
import { applyStrideApiBasePath } from 'src/api/apiConfig'
import {
  isStrideLiteConfigured,
  isStrideLiteSelected,
  setStrideBackend,
  type StrideBackend,
  strideBackend,
} from 'src/api/strideLite'

const subscribe = (onChange: () => void) => {
  window.addEventListener('stride-backend-change', onChange)
  return () => window.removeEventListener('stride-backend-change', onChange)
}

export const useStrideBackend = () => {
  const queryClient = useQueryClient()
  const backend = useSyncExternalStore(subscribe, strideBackend)
  const configured = useSyncExternalStore(subscribe, isStrideLiteConfigured)
  const setBackend = (value: StrideBackend) => {
    setStrideBackend(value)
    applyStrideApiBasePath()
    ReactGA.event('api_backend_switch', { api_backend: apiBackend() })
    void queryClient.resetQueries()
  }
  return { backend, setBackend, configured }
}

export const useStrideLiteSelected = () => useSyncExternalStore(subscribe, isStrideLiteSelected)
