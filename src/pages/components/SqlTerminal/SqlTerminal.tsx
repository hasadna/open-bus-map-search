import CloseIcon from '@mui/icons-material/Close'
import StopIcon from '@mui/icons-material/Stop'
import {
  Box,
  IconButton,
  InputBase,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
} from '@mui/material'
import { styled } from '@mui/material/styles'
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  cancelQuery,
  getCompletionCandidates,
  getConnection,
  type QueryResult,
  runQuery,
} from './duckdb'
import {
  type CompletionCandidates,
  MAX_DISPLAYED_ROWS,
  suggest,
  VEHICLE_LOCATIONS_VIEW,
  VIEWS,
  wordAt,
} from './sql'

const MIN_HEIGHT = 120
const DEFAULT_HEIGHT = 320

const Panel = styled('section')({
  display: 'flex',
  flexDirection: 'column',
  flexShrink: 0,
  direction: 'ltr',
  background: '#1e1e1e',
  color: '#cccccc',
  fontFamily: 'Menlo, Consolas, "DejaVu Sans Mono", monospace',
  fontSize: 13,
  borderTop: '1px solid #2b2b2b',
})

const ResizeHandle = styled('div')({
  height: 4,
  marginTop: -2,
  cursor: 'ns-resize',
  '&:hover': { background: '#0078d4' },
})

const Header = styled('div')({
  display: 'flex',
  alignItems: 'center',
  padding: '0 8px',
  minHeight: 35,
})

const Tab = styled('span')({
  textTransform: 'uppercase',
  fontSize: 11,
  letterSpacing: 0.5,
  padding: '8px 0 6px',
  borderBottom: '1px solid #e7e7e7',
  color: '#e7e7e7',
})

const Scrollback = styled('div')({
  flex: 1,
  overflow: 'auto',
  padding: '4px 20px 12px',
  whiteSpace: 'pre-wrap',
})

const ResultTable = styled(Table)({
  width: 'auto',
  margin: '4px 0',
  '& .MuiTableCell-root': {
    color: 'inherit',
    font: 'inherit',
    padding: '1px 12px 1px 0',
    borderBottom: 'none',
    whiteSpace: 'nowrap',
  },
  '& .MuiTableHead-root .MuiTableCell-root': { color: '#569cd6' },
})

const Prompt = styled('span')({ color: '#23d18b', paddingTop: 1 })

const Suggestions = styled('ul')({
  listStyle: 'none',
  margin: '2px 0 0 18px',
  padding: 2,
  width: 'fit-content',
  minWidth: 200,
  background: '#252526',
  border: '1px solid #454545',
})

const Suggestion = styled('li')({
  padding: '1px 6px',
  cursor: 'pointer',
  '&[aria-selected="true"]': { background: '#04395e' },
})

type Entry =
  | { kind: 'info'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'query'; text: string }
  | { kind: 'result'; result: QueryResult; elapsedMs: number }

export default function SqlTerminal({ onClose }: Readonly<{ onClose: () => void }>) {
  const { t } = useTranslation()
  const [height, setHeight] = useState(DEFAULT_HEIGHT)
  const [entries, setEntries] = useState<Entry[]>([
    { kind: 'info', text: t('sqlTerminal.loading') },
  ])
  const [ready, setReady] = useState(false)
  const [running, setRunning] = useState(false)
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState<number>()
  const [caret, setCaret] = useState(0)
  const [candidates, setCandidates] = useState<CompletionCandidates>({ columns: [], functions: [] })
  const [selected, setSelected] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const scrollbackRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const print = (entry: Entry) => setEntries((previous) => [...previous, entry])

  useEffect(() => {
    let active = true
    getConnection()
      .then(() => {
        if (!active) return
        setReady(true)
        print({
          kind: 'info',
          text: t('sqlTerminal.ready', { views: VIEWS.join(', '), view: VEHICLE_LOCATIONS_VIEW }),
        })
      })
      .catch((error: unknown) => {
        if (active) print({ kind: 'error', text: String(error) })
      })
    getCompletionCandidates()
      .then((loaded) => active && setCandidates(loaded))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [t])

  useEffect(() => {
    scrollbackRef.current?.scrollTo({ top: scrollbackRef.current.scrollHeight })
  }, [entries])

  const word = wordAt(input, caret)
  const suggestions = dismissed ? [] : suggest(word.prefix, candidates)
  const highlighted = selected < suggestions.length ? selected : 0

  function edit(text: string, newCaret = text.length) {
    setInput(text)
    setCaret(newCaret)
    setSelected(0)
    setDismissed(false)
  }

  function accept(suggestion: string) {
    const newCaret = word.start + suggestion.length
    edit(input.slice(0, word.start) + suggestion + input.slice(caret), newCaret)
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(newCaret, newCaret))
  }

  async function run(sql: string) {
    print({ kind: 'query', text: sql })
    setHistory((previous) => [...previous, sql])
    setHistoryIndex(undefined)
    edit('')
    setRunning(true)
    const start = performance.now()
    try {
      const result = await runQuery(sql)
      print({ kind: 'result', result, elapsedMs: performance.now() - start })
    } catch (error) {
      print({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setRunning(false)
      inputRef.current?.focus()
    }
  }

  function recall(index: number | undefined) {
    setHistoryIndex(index)
    edit(index === undefined ? '' : history[index])
  }

  function onSuggestionKey(key: string) {
    if (key === 'Tab') {
      accept(suggestions[highlighted])
    } else if (key === 'Escape') {
      setDismissed(true)
    } else {
      const step = key === 'ArrowDown' ? 1 : -1
      setSelected((highlighted + step + suggestions.length) % suggestions.length)
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (suggestions.length && ['Tab', 'ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) {
      event.preventDefault()
      onSuggestionKey(event.key)
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (input.trim() && ready && !running) void run(input.trim())
    } else if (event.key === 'ArrowUp' && !input.includes('\n') && history.length) {
      event.preventDefault()
      recall(Math.max((historyIndex ?? history.length) - 1, 0))
    } else if (event.key === 'ArrowDown' && historyIndex !== undefined) {
      event.preventDefault()
      recall(historyIndex + 1 < history.length ? historyIndex + 1 : undefined)
    }
  }

  function startResize(event: PointerEvent) {
    const startY = event.clientY
    const startHeight = height
    const onMove = (move: globalThis.PointerEvent) =>
      setHeight(
        Math.max(
          MIN_HEIGHT,
          Math.min(window.innerHeight * 0.8, startHeight + startY - move.clientY),
        ),
      )
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <Panel aria-label={t('sqlTerminal.title')} style={{ height }}>
      <ResizeHandle onPointerDown={startResize} />
      <Header>
        <Tab>{t('sqlTerminal.tab')}</Tab>
        <Box sx={{ flex: 1 }} />
        {running && (
          <IconButton
            size="small"
            color="inherit"
            title={t('sqlTerminal.stop')}
            onClick={() => void cancelQuery()}>
            <StopIcon fontSize="small" />
          </IconButton>
        )}
        <IconButton size="small" color="inherit" title={t('sqlTerminal.close')} onClick={onClose}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Header>
      <Scrollback ref={scrollbackRef} onClick={() => inputRef.current?.focus()}>
        {entries.map((entry, i) => (
          <TerminalEntry key={i} entry={entry} />
        ))}
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Prompt>D</Prompt>
          <InputBase
            inputRef={inputRef}
            multiline
            fullWidth
            autoFocus
            value={input}
            disabled={!ready || running}
            placeholder={t('sqlTerminal.placeholder')}
            onChange={(event) =>
              edit(event.target.value, (event.target as HTMLTextAreaElement).selectionStart)
            }
            onSelect={(event) => setCaret((event.target as HTMLTextAreaElement).selectionStart)}
            onKeyDown={onKeyDown}
            sx={{ color: 'inherit', font: 'inherit', padding: 0 }}
          />
        </Box>
        {suggestions.length > 0 && (
          <Suggestions role="listbox">
            {suggestions.map((suggestion, i) => (
              <Suggestion
                key={suggestion}
                role="option"
                aria-selected={i === highlighted}
                onMouseDown={(event) => {
                  event.preventDefault()
                  accept(suggestion)
                }}>
                {suggestion}
              </Suggestion>
            ))}
          </Suggestions>
        )}
      </Scrollback>
    </Panel>
  )
}

function TerminalEntry({ entry }: Readonly<{ entry: Entry }>) {
  const { t } = useTranslation()
  switch (entry.kind) {
    case 'info':
      return <div>{entry.text}</div>
    case 'error':
      return <Box sx={{ color: '#f14c4c' }}>{entry.text}</Box>
    case 'query':
      return (
        <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
          <Prompt>D</Prompt>
          <span>{entry.text}</span>
        </Box>
      )
    case 'result': {
      const { columns, rows, totalRows } = entry.result
      return (
        <>
          {columns.length > 0 && (
            <ResultTable size="small">
              <TableHead>
                <TableRow>
                  {columns.map((column, i) => (
                    <TableCell key={i}>{column}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((row, i) => (
                  <TableRow key={i}>
                    {row.map((cell, j) => (
                      <TableCell key={j}>{cell}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </ResultTable>
          )}
          <Box sx={{ color: '#808080' }}>
            {totalRows > MAX_DISPLAYED_ROWS
              ? t('sqlTerminal.truncated', { shown: MAX_DISPLAYED_ROWS, total: totalRows })
              : t('sqlTerminal.rows', { count: totalRows })}{' '}
            {t('sqlTerminal.elapsed', { ms: Math.round(entry.elapsedMs) })}
          </Box>
        </>
      )
    }
  }
}
