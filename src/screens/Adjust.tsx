import { useEffect, useRef, useState } from 'react'
import { getDb } from '../data/db'
import {
  accountBalances,
  addAdjustment,
  listAccounts,
  type Account,
  type AccountBalance,
} from '../data/repo'
import type { SavedEntry } from './Record'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0', 'DEL']

const MAX_DIGITS = 11

const RULE_LEAD = 'mx-2.5 min-w-3.5 flex-1 -translate-y-1 border-b border-dotted border-rule'

const AMOUNT = 'text-right font-mono tabular-nums whitespace-nowrap'

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

// schema stores occurred_at as local time without zone; toISOString would shift it to UTC.
function localIso(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function nextDigits(current: string, key: string): string {
  if (key === 'DEL') return current.slice(0, -1)
  if (current === '0') return key === '0' || key === '000' ? '0' : key
  if (key === '000') return current === '' ? '' : (current + '000').slice(0, MAX_DIGITS)
  if (current.length >= MAX_DIGITS) return current
  return current + key
}

function plainText(value: number): string {
  return `${value < 0 ? '−' : ''}${Math.abs(value).toLocaleString('en-US')}`
}

function signedText(value: number): string {
  if (value === 0) return '0'
  return `${value < 0 ? '−' : '+'}${Math.abs(value).toLocaleString('en-US')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function dateLabel(date: Date): string {
  return `${MONTHS[date.getMonth()]} ${date.getDate()} ${date.getFullYear()}`
}

export default function Adjust({
  accountId: initialId,
  onClose,
  onSaved,
}: {
  accountId: number | null
  onClose: () => void
  onSaved: (entry: SavedEntry) => void
}) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [balances, setBalances] = useState<AccountBalance[]>([])
  const [accountId, setAccountId] = useState<number | null>(null)
  const [digits, setDigits] = useState('')
  const [note, setNote] = useState('')
  const [picking, setPicking] = useState(false)
  const [stamp] = useState(() => dateLabel(new Date()))
  const saving = useRef(false)

  useEffect(() => {
    let live = true
    void (async () => {
      const db = await getDb()
      const [accountRows, balanceRows] = await Promise.all([listAccounts(db), accountBalances(db)])
      if (!live) return
      const active = accountRows.filter((a) => !a.archived)
      setAccounts(active)
      setBalances(balanceRows)
      setAccountId(active.some((a) => a.id === initialId) ? initialId : (active[0]?.id ?? null))
    })()
    return () => {
      live = false
    }
  }, [initialId])

  function balanceOf(id: number): number {
    return balances.find((row) => row.accountId === id)?.balance ?? 0
  }

  const account = accounts.find((a) => a.id === accountId) ?? null
  const ledger = account === null ? 0 : balanceOf(account.id)
  const actual = digits === '' ? 0 : Number(digits)
  const difference = actual - ledger
  const ready = account !== null && digits !== '' && difference !== 0

  async function confirm() {
    if (!ready || account === null || saving.current) return
    saving.current = true
    try {
      const db = await getDb()
      const posted = await addAdjustment(db, {
        accountId: account.id,
        actual,
        note: note.trim(),
        occurredAt: localIso(new Date()),
      })
      if (posted === null) onClose()
      else onSaved({ id: posted.id, label: `Adjust ${account.name}`, amount: posted.amount, kind: posted.kind })
    } finally {
      saving.current = false
    }
  }

  return (
    <div className="pt-4 pb-6">
      <div className="flex h-6 items-center">
        <button
          type="button"
          aria-label="Discard adjustment"
          onClick={onClose}
          className="-ml-1 px-1 text-[20px] leading-none text-ink-2"
        >
          ×
        </button>
        <span className="ml-auto text-[9.5px] tracking-[.2em] uppercase text-ink-3">{stamp}</span>
      </div>

      <button
        type="button"
        onClick={() => setPicking(true)}
        className="mt-3.5 flex h-[54px] w-full items-center border border-rule bg-paper-2 px-3.5 text-left"
      >
        <span className="w-[54px] shrink-0 text-[9px] tracking-[.22em] uppercase text-ink-3">Account</span>
        <span className="min-w-0 flex-1 border-l border-dotted border-rule pl-3.5">
          <span className="block truncate font-sans text-[13.5px] font-medium">
            {account?.name ?? '—'}
          </span>
          <span className="mt-[3px] block truncate font-mono text-[9.5px] tracking-[.12em] text-ink-3">
            {account === null ? 'CHOOSE ACCOUNT' : `LEDGER ${plainText(ledger)}`}
          </span>
        </span>
        <span className="ml-2.5 shrink-0 text-[13px] text-rule">›</span>
      </button>

      <div className="mt-4 border-t border-ink pt-3.5 pb-3">
        <div className="text-[9.5px] tracking-[.2em] uppercase text-ink-3">Actual balance</div>
        <div className="mt-0.5 flex w-full items-end justify-end gap-2">
          <span className="mr-auto text-[18px] text-ink-3">Rp</span>
          <span className="font-mono text-[38px] font-medium tracking-[-.02em] tabular-nums">
            {actual.toLocaleString('en-US')}
          </span>
          <span className="mb-1 inline-block h-7 w-[2px] bg-hanko" />
        </div>
        <div className="mt-2 flex items-baseline text-[9.5px] tracking-[.2em] uppercase text-ink-3">
          <span>Difference</span>
          <span className={RULE_LEAD} />
          <span
            className={`font-mono text-[12px] tracking-normal tabular-nums ${
              difference < 0 ? 'text-hanko' : difference > 0 ? 'font-semibold text-ink' : ''
            }`}
          >
            {signedText(difference)}
          </span>
        </div>
        <span
          className={`mt-2.5 inline-block rotate-[-3deg] border px-1.5 py-[2px] text-[8.5px] font-semibold tracking-[.2em] ${
            difference === 0 ? 'border-rule text-ink-3' : 'border-hanko text-hanko'
          }`}
        >
          {difference < 0 ? 'ADJUST OUT' : difference > 0 ? 'ADJUST IN' : 'MATCHES LEDGER'}
        </span>
      </div>
      <div className="border-t border-dashed border-rule" />

      <input
        aria-label="Note"
        placeholder="Note"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        className="mt-3 h-8 w-full border-b border-rule bg-transparent font-sans text-[13px] outline-none placeholder:text-ink-3"
      />

      <div className="mt-4 grid grid-cols-3 border-t border-l border-dashed border-rule">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setDigits((current) => nextDigits(current, key))}
            className={`flex h-[60px] items-center justify-center border-r border-b border-dashed border-rule ${
              key.length > 1 ? 'text-[12px] tracking-[.14em] text-ink-2' : 'text-[21px]'
            }`}
          >
            {key}
          </button>
        ))}
      </div>

      <button
        type="button"
        disabled={!ready}
        onClick={() => void confirm()}
        className="mt-5 flex h-[52px] w-full items-center justify-center border-[1.5px] border-hanko bg-hanko-soft text-[11.5px] font-semibold tracking-[.26em] uppercase text-hanko shadow-[0_0_0_3px_var(--paper),0_0_0_4.5px_color-mix(in_srgb,var(--red)_35%,transparent)] disabled:border-rule disabled:bg-transparent disabled:text-ink-3 disabled:shadow-none"
      >
        Confirm adjustment
      </button>

      {picking && (
        <div
          className="fixed inset-0 z-20 flex items-end bg-ink/25 px-5"
          onClick={() => setPicking(false)}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="mb-5 w-full border border-ink bg-paper px-5 pt-4 pb-[calc(env(safe-area-inset-bottom)+18px)]"
          >
            <div className="flex items-baseline text-[9.5px] tracking-[.2em] uppercase text-ink-3">
              <span>Account</span>
              <span className={RULE_LEAD} />
              <button
                type="button"
                onClick={() => setPicking(false)}
                className="tracking-[.2em] text-ink-2"
              >
                Close
              </button>
            </div>
            <div className="mt-3 border-t border-dashed border-rule">
              {accounts.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    setAccountId(option.id)
                    setPicking(false)
                  }}
                  className="flex h-12 w-full items-center gap-2.5 border-b border-dotted border-rule-2 text-left"
                >
                  <span className="min-w-0 flex-1 truncate font-sans text-[13.5px] font-medium">
                    {option.name}
                  </span>
                  {option.reserved && (
                    <span className="shrink-0 border border-hanko px-1 text-[8.5px] tracking-[.18em] text-hanko">
                      RESERVED
                    </span>
                  )}
                  <span className={`${AMOUNT} text-[12.5px] text-ink-3`}>
                    {plainText(balanceOf(option.id))}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
