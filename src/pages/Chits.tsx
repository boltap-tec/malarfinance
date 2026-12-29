import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Boxes, Building2, ChevronDown, ListPlus, Pencil, Plus, HandCoins, Trash2 } from 'lucide-react'
import {
  repo, addInvestedChit, investedLineMonth, createInvestedMonthLines, updateInvestedLineAmount,
  canRemoveInvestedLine, removeInvestedLine, setInvestedTaken,
} from '../data/repository'
import { useApp, canEdit } from '../store/app'
import { PageHeader, Card, StatCard, Badge, statusTone, Th, Td, EmptyState, Modal, Field, SearchInput } from '../components/ui'
import { inr, fmtDate, num, monthName, mmYyyy, monthKey } from '../lib/format'
import type { InvestedChit, InvestedChitTrans } from '../data/types'

const isTaken = (c: InvestedChit) => (c.Chit_Taken ?? '').toLowerCase() === 'yes'
// Month label for when a chit was taken, e.g. "Nov 2024".
const takenMonth = (c: InvestedChit) => (c.Chit_Taken_Date ? monthName(mmYyyy(c.Chit_Taken_Date)) : '—')

// A chit counts as completed when its status says so, or every month is paid.
function isChitCompleted(c: InvestedChit): boolean {
  if ((c.Chit_Status ?? '').toLowerCase() === 'completed') return true
  const total = Number(c.No_Months) || 0
  return total > 0 && (Number(c.No_Months_Completed) || 0) >= total
}

// One line in a month: a chit and the payment made for it that month.
interface PaymentLine { chit: InvestedChit; pay?: InvestedChitTrans }
interface PaymentMonth { key: string; label: string; lines: PaymentLine[]; chitCount: number; paid: number }

// Every payment on the given chits, grouped by payment month, newest first. A chit
// shows under each month it was paid; chits never paid go in a last group.
function groupByPaymentMonth(chits: InvestedChit[]): PaymentMonth[] {
  const groups = new Map<string, PaymentLine[]>()
  const add = (key: string, line: PaymentLine) => {
    const g = groups.get(key)
    if (g) g.push(line)
    else groups.set(key, [line])
  }
  for (const chit of chits) {
    const pays = repo.investedChitTrans(chit.Chit_ID).filter(t => t.Kind !== 'Receipt')
    if (pays.length === 0) add('unpaid', { chit })
    for (const pay of pays) {
      add(investedLineMonth(pay) || 'undated', { chit, pay })
    }
  }
  const order = (key: string) => key === 'unpaid' ? -2 : key === 'undated' ? -1 : monthKey(key)
  return [...groups]
    .sort(([a], [b]) => order(b) - order(a))
    .map(([key, lines]) => ({
      key,
      label: key === 'unpaid' ? 'No payments yet' : key === 'undated' ? 'No payment month' : monthName(key),
      lines,
      chitCount: new Set(lines.map(l => l.chit.Chit_ID)).size,
      paid: lines.reduce((a, l) => a + num(l.pay?.Chit_This_Month_Amount), 0),
    }))
}

// ── Editing a month in place ────────────────────────────────────────────────
interface TakenDraft { taken: boolean; amount: string; date: string }
// Unsaved changes for the month being edited: line ID → amount, chit ID → taken.
interface MonthEdit {
  month: string
  amounts: Record<string, string>
  taken: Record<string, TakenDraft>
}
interface MonthEditor {
  edit: MonthEdit | null
  busy: boolean
  error: string
  start: (month: string) => void
  cancel: () => void
  save: () => void
  setAmount: (lineId: string, v: string) => void
  setTaken: (chitId: string, v: TakenDraft) => void
  remove: (line: InvestedChitTrans) => void
}

const receiptsOf = (chitId: string) => repo.investedChitTrans(chitId).filter(t => t.Kind === 'Receipt')
const savedTaken = (c: InvestedChit): TakenDraft => ({
  taken: isTaken(c),
  amount: num(c.Chit_Taken_Amount) ? String(num(c.Chit_Taken_Amount)) : '',
  date: (c.Chit_Taken_Date ?? '').slice(0, 10),
})
const todayLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// One titled group (Running / Completed) of invested chits.
function InvestedSection({ title, tone, rows, empty, className, expandAll, editor }: {
  title: string; tone: string; rows: InvestedChit[]; empty?: string; className?: string; expandAll?: boolean; editor?: MonthEditor
}) {
  // The newest month starts open and older ones closed, until clicked. A search
  // opens them all so every match shows.
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const months = groupByPaymentMonth(rows)
  // Group totals shown in the header, jewel-loan style.
  const invested = rows.reduce((a, c) => a + repo.investedChitSummary(c.Chit_ID).invested, 0)
  const takenCount = rows.filter(isTaken).length
  return (
    <div className={className}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Boxes size={16} className={tone} />
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">{title}</h2>
          <span className="rounded-full bg-slate-800/70 px-2 py-0.5 text-xs text-slate-400">{rows.length}</span>
        </div>
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 text-xs text-slate-400">
            <span>Invested <span className="font-semibold text-emerald-300 tabular-nums">{inr(invested)}</span></span>
            <span>Taken <span className="font-semibold text-slate-200">{takenCount}</span> · Not taken <span className="font-semibold text-slate-200">{rows.length - takenCount}</span></span>
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState title={empty ?? 'Nothing here.'} />
      ) : (
        <Card className="!p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-slate-800 bg-slate-900/60">
                <tr><Th>Chit</Th><Th>Company</Th><Th>Started</Th><Th right>Pot value</Th><Th right>Paid in month</Th><Th right>Total invested</Th><Th right>Months</Th><Th>Payment</Th><Th>Taken</Th><Th>Taken month</Th><Th right>Taken amount</Th><Th>Status</Th></tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {months.map((g, i) => {
                  const editing = !!editor?.edit && editor.edit.month === g.key
                  const open = expandAll || editing || (toggled[g.key] ?? i === 0)
                  return (
                  <Fragment key={g.key}>
                    <tr className="bg-slate-800/40">
                      <td colSpan={12} className="p-0">
                        <div className="flex flex-wrap items-center gap-2 pr-3">
                          <button
                            type="button"
                            aria-expanded={open}
                            disabled={expandAll || editing}
                            onClick={() => setToggled(t => ({ ...t, [g.key]: !open }))}
                            className="flex flex-wrap items-center gap-x-3 px-3 py-2 text-left text-xs text-slate-400"
                          >
                            <ChevronDown size={16} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
                            <span className="text-sm font-semibold text-slate-200">{g.label}</span>
                            <span>{g.chitCount} {g.chitCount === 1 ? 'chit' : 'chits'}</span>
                            {g.key !== 'unpaid' && <span>Paid <span className="font-semibold text-emerald-300 tabular-nums">{inr(g.paid)}</span></span>}
                          </button>
                          {editor && !editor.edit && g.key !== 'unpaid' && g.key !== 'undated' && (
                            <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => editor.start(g.key)}><Pencil size={13} /> Edit month</button>
                          )}
                          {editor && editing && (
                            <>
                              {editor.error && <span role="alert" className="text-xs text-rose-400">{editor.error}</span>}
                              <button type="button" className="btn-ghost !py-1 text-xs" disabled={editor.busy} onClick={editor.cancel}>Cancel</button>
                              <button type="button" className="btn-primary !py-1 text-xs" disabled={editor.busy} onClick={editor.save}>{editor.busy ? 'Saving…' : 'Save month'}</button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {open && g.lines.map(({ chit: c, pay }) => {
                      const s = repo.investedChitSummary(c.Chit_ID)
                      const taken = isTaken(c)
                      const paidOn = pay?.Paid_Date ?? pay?.Date
                      const ed = editing ? editor : undefined
                      const td = ed?.edit?.taken[c.Chit_ID] ?? savedTaken(c)
                      // Several receipts can't be edited as one amount here.
                      const manyReceipts = !!ed && receiptsOf(c.Chit_ID).length > 1
                      return (
                        <tr key={pay?.ID ?? c.Chit_ID} className="hover:bg-slate-800/40">
                          <Td>
                            <Link to={`/chits/invested/${encodeURIComponent(c.Chit_ID)}`} className="font-medium text-brand-300 hover:underline">
                              {c.Chit_Name ?? c.Chit_ID}
                            </Link>
                            <p className="text-xs text-slate-500">{c.Chit_Invested_By}</p>
                          </Td>
                          <Td className="text-slate-300"><span className="flex items-center gap-1.5"><Building2 size={14} className="text-slate-500" />{c.Chit_Invested_Company}</span></Td>
                          <Td className="text-slate-400">{fmtDate(c.Chit_Started_Date)}</Td>
                          <Td right className="text-hd">{inr(num(c.Total_Amount_Chit))}</Td>
                          <Td right className="font-semibold text-emerald-400">{ed && pay ? (
                            <span className="flex items-center justify-end gap-1">
                              {canRemoveInvestedLine(pay) && (
                                <button type="button" title="Remove this blank line" aria-label={`Remove blank line for ${c.Chit_Name ?? c.Chit_ID}`} className="p-1 text-slate-500 hover:text-rose-400" disabled={ed.busy} onClick={() => ed.remove(pay)}><Trash2 size={14} /></button>
                              )}
                              <input
                                type="number" min="0" placeholder="Amount" aria-label={`Amount for ${c.Chit_Name ?? c.Chit_ID}`}
                                className="input !w-28 !py-1 text-right"
                                value={ed.edit?.amounts[pay.ID] ?? (num(pay.Chit_This_Month_Amount) ? String(num(pay.Chit_This_Month_Amount)) : '')}
                                onChange={e => ed.setAmount(pay.ID, e.target.value)}
                              />
                            </span>
                          ) : pay ? inr(num(pay.Chit_This_Month_Amount)) : '—'}</Td>
                          <Td right className="text-slate-300">{inr(s.invested)}</Td>
                          <Td right className="text-slate-300">{num(c.No_Months_Completed)}/{num(c.No_Months)}</Td>
                          <Td className="text-slate-400 whitespace-nowrap">{pay ? [num(pay.Month_Count) ? `#${num(pay.Month_Count)}` : '', paidOn ? fmtDate(paidOn) : ''].filter(Boolean).join(' · ') || '—' : '—'}</Td>
                          {ed ? (
                            <>
                              <Td>
                                <select
                                  className="input !w-28 !py-1" aria-label={`Taken status for ${c.Chit_Name ?? c.Chit_ID}`}
                                  value={td.taken ? 'yes' : 'no'}
                                  onChange={e => {
                                    const yes = e.target.value === 'yes'
                                    ed.setTaken(c.Chit_ID, { ...td, taken: yes, date: td.date || (yes ? (pay?.Date ?? '').slice(0, 10) : '') })
                                  }}
                                >
                                  <option value="no">Not taken</option>
                                  <option value="yes">Taken</option>
                                </select>
                              </Td>
                              <Td>{td.taken ? (
                                <input type="date" className="input !w-36 !py-1" aria-label={`Taken date for ${c.Chit_Name ?? c.Chit_ID}`} disabled={manyReceipts} value={td.date} onChange={e => ed.setTaken(c.Chit_ID, { ...td, date: e.target.value })} />
                              ) : '—'}</Td>
                              <Td right>{td.taken ? (
                                <input type="number" min="0" placeholder="Received" className="input !w-28 !py-1 text-right" aria-label={`Taken amount for ${c.Chit_Name ?? c.Chit_ID}`} title={manyReceipts ? 'This chit has more than one receipt' : undefined} disabled={manyReceipts} value={td.amount} onChange={e => ed.setTaken(c.Chit_ID, { ...td, amount: e.target.value })} />
                              ) : '—'}</Td>
                            </>
                          ) : (
                            <>
                              <Td><Badge tone={taken ? 'green' : 'slate'}>{taken ? 'Taken' : 'Not taken'}</Badge></Td>
                              <Td className="text-slate-400 whitespace-nowrap">{taken ? takenMonth(c) : '—'}</Td>
                              <Td right className={taken ? 'text-emerald-300' : 'text-slate-500'}>{taken && num(c.Chit_Taken_Amount) ? inr(num(c.Chit_Taken_Amount)) : '—'}</Td>
                            </>
                          )}
                          <Td><Badge tone={statusTone(c.Chit_Status)}>{c.Chit_Status ?? '—'}</Badge></Td>
                        </tr>
                      )
                    })}
                  </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}

export default function Chits() {
  const role = useApp(s => s.user?.role)
  const editable = canEdit(role)
  const [tick, setTick] = useState(0)
  const [creating, setCreating] = useState(false)
  const [q, setQ] = useState('')
  const [addingLines, setAddingLines] = useState(false)
  const [edit, setEdit] = useState<MonthEdit | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const startEdit = (month: string) => { setError(''); setEdit({ month, amounts: {}, taken: {} }) }

  async function saveMonth() {
    if (!edit || busy) return
    const name = (id: string) => repo.investedChit(id)?.Chit_Name ?? id
    const amounts = Object.entries(edit.amounts)
    if (amounts.some(([, v]) => num(v) < 0)) { setError('Amounts can’t be negative.'); return }
    // Only chits whose taken details really changed.
    const takenChanges = Object.entries(edit.taken).filter(([id, d]) => {
      const c = repo.investedChit(id)
      if (!c) return false
      const o = savedTaken(c)
      return d.taken !== o.taken || (d.taken && (num(d.amount) !== num(o.amount) || d.date !== o.date))
    })
    for (const [id, d] of takenChanges) {
      if (!d.taken) continue
      if (num(d.amount) < 0) { setError('Amounts can’t be negative.'); return }
      if (num(d.amount) > 0 && !d.date) { setError(`Enter the taken date for ${name(id)}.`); return }
      if (receiptsOf(id).length > 0 && !(num(d.amount) > 0 && d.date)) { setError(`Enter the taken amount and date for ${name(id)}.`); return }
    }
    const losing = takenChanges.filter(([id, d]) => !d.taken && receiptsOf(id).length > 0).map(([id]) => name(id))
    if (losing.length && !window.confirm(`Mark ${losing.join(', ')} as not taken? The received amount recorded for it will be deleted.`)) return
    setBusy(true)
    try {
      await Promise.all([
        ...amounts.map(([id, v]) => updateInvestedLineAmount(id, num(v))),
        ...takenChanges.map(([id, d]) => setInvestedTaken(id, { taken: d.taken, amount: num(d.amount), date: d.date || undefined })),
      ])
      setEdit(null); setError('')
    } catch {
      setError('Could not save everything. Check the amounts and try again.')
    } finally {
      setBusy(false); setTick(t => t + 1)
    }
  }

  const editor: MonthEditor | undefined = editable ? {
    edit, busy, error,
    start: startEdit,
    cancel: () => { setEdit(null); setError('') },
    save: () => { void saveMonth() },
    setAmount: (id, v) => setEdit(e => e && { ...e, amounts: { ...e.amounts, [id]: v } }),
    setTaken: (id, v) => setEdit(e => e && { ...e, taken: { ...e.taken, [id]: v } }),
    remove: async (line) => {
      if (!window.confirm(`Remove the blank ${line.Month_Year ?? ''} line for ${line.Chit_Name ?? line.Chit_ID}?`)) return
      setBusy(true)
      try { await removeInvestedLine(line.ID) } finally {
        setEdit(e => {
          if (!e) return e
          const amounts = { ...e.amounts }
          delete amounts[line.ID]
          // Last line of the month gone → nothing left to edit.
          const left = repo.investedChits().some(c => repo.investedChitTrans(c.Chit_ID).some(t => t.Kind !== 'Receipt' && investedLineMonth(t) === e.month))
          return left ? { ...e, amounts } : null
        })
        setBusy(false); setTick(t => t + 1)
      }
    },
  } : undefined

  const invested = useMemo(() => repo.investedChits(), [tick])
  // Totals stay whole (computed over every chit); search filters only the shown rows.
  const { contributed, takenCount, takenAmt, notTakenCount, pendingNotTaken } = useMemo(() => {
    let contributed = 0, takenCount = 0, takenAmt = 0, notTakenCount = 0, pendingNotTaken = 0
    for (const c of invested) {
      const inv = repo.investedChitSummary(c.Chit_ID).invested
      contributed += inv
      if (isTaken(c)) { takenCount++; takenAmt += num(c.Chit_Taken_Amount) }
      else { notTakenCount++; pendingNotTaken += inv } // money parked in chits not yet taken
    }
    return { contributed, takenCount, takenAmt, notTakenCount, pendingNotTaken }
  }, [invested])

  const { running, completed } = useMemo(() => {
    const s = q.trim().toLowerCase()
    const list = s
      ? invested.filter(c =>
          (c.Chit_Name ?? c.Chit_ID)?.toLowerCase().includes(s) ||
          (c.Chit_Invested_Company ?? '').toLowerCase().includes(s) ||
          (c.Chit_Invested_By ?? '').toLowerCase().includes(s))
      : invested
    const running: typeof invested = [], completed: typeof invested = []
    for (const c of list) (isChitCompleted(c) ? completed : running).push(c)
    return { running, completed }
  }, [invested, q])

  return (
    <div>
      <PageHeader
        title="My Invested Chits"
        subtitle="Chits your finance has joined with other companies."
        action={editable && (
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-ghost !py-1.5" disabled={!!edit} onClick={() => setAddingLines(true)}><ListPlus size={15} /> Create month lines</button>
            <button className="btn-primary !py-1.5" onClick={() => setCreating(true)}><Plus size={15} /> New invested chit</button>
          </div>
        )}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard label="Invested chits" value={invested.length} tone="blue" icon={<Boxes size={18} />} sub={`${running.length} running · ${completed.length} done`} />
        <StatCard label="Contributed so far" value={inr(contributed)} tone="amber" />
        <StatCard label="Chit taken" value={takenCount} tone="green" icon={<HandCoins size={18} />} sub={`${inr(takenAmt)} received`} />
        <StatCard label="Not taken" value={notTakenCount} tone="slate" />
        <StatCard label="Pending (not taken)" value={inr(pendingNotTaken)} tone="red" sub="invested, not yet taken" />
      </div>

      {invested.length === 0 ? (
        <EmptyState title="No invested chits" hint={editable ? 'Use “New invested chit” to add one.' : undefined} />
      ) : (
        <>
          <Card className="mb-4 !p-3">
            <SearchInput value={q} onChange={setQ} placeholder="Search chit name, company or invested by…" />
          </Card>
          {running.length === 0 && completed.length === 0 ? (
            <EmptyState title="No matching chits" hint="Try a different search." />
          ) : (
            <>
              <InvestedSection title="Running" tone="text-emerald-400" rows={running} empty="No running chits." expandAll={!!q.trim()} editor={editor} />
              {completed.length > 0 && <InvestedSection title="Completed" tone="text-slate-400" rows={completed} className="mt-8" expandAll={!!q.trim()} editor={editor} />}
            </>
          )}
        </>
      )}

      {addingLines && (
        <CreateMonthLinesModal
          chits={invested.filter(c => !isChitCompleted(c))}
          onClose={() => setAddingLines(false)}
          onSaved={(month) => { setAddingLines(false); setQ(''); setTick(t => t + 1); startEdit(month) }}
        />
      )}

      {creating && (
        <AddInvestedChitModal
          onClose={() => setCreating(false)}
          onSaved={() => { setCreating(false); setTick(t => t + 1) }}
        />
      )}
    </div>
  )
}

// ── Create one blank line per running chit for a month ──────────────────────
function CreateMonthLinesModal({ chits, onClose, onSaved }: {
  chits: InvestedChit[]; onClose: () => void; onSaved: (month: string) => void
}) {
  const [date, setDate] = useState(todayLocal())
  const [skipped, setSkipped] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)

  const month = mmYyyy(date) ?? ''
  const list = chits.map(c => {
    const has = repo.investedChitTrans(c.Chit_ID).some(t => t.Kind !== 'Receipt' && investedLineMonth(t) === month)
    const started = mmYyyy(c.Chit_Started_Date)
    const later = !!started && !!month && monthKey(started) > monthKey(month)
    return { c, blocked: has ? 'Already added' : later ? 'Not started yet' : '' }
  })
  const chosen = month ? list.filter(l => !l.blocked && !skipped[l.c.Chit_ID]) : []

  async function save() {
    if (!chosen.length || busy) return
    setBusy(true)
    try {
      await createInvestedMonthLines(chosen.map(l => l.c.Chit_ID), date)
      onSaved(month)
    } finally { setBusy(false) }
  }

  return (
    <Modal
      title="Create month lines"
      onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={!chosen.length || busy} onClick={save}>{busy ? 'Creating…' : `Create ${chosen.length} ${chosen.length === 1 ? 'line' : 'lines'}`}</button>
      </>}
    >
      <p className="text-sm text-slate-400">Adds a blank line for each running chit. You then fill in the amounts and taken details together.</p>
      <Field label="Payment date" hint={month ? `Lines go under ${monthName(month)}` : 'Choose a date'}>
        <input type="date" className="input" value={date} onChange={e => setDate(e.target.value)} />
      </Field>
      {list.length === 0 ? <p className="text-sm text-slate-400">No running chits.</p> : (
        <div className="max-h-72 divide-y divide-slate-800 overflow-y-auto rounded-xl border border-slate-800">
          {list.map(({ c, blocked }) => (
            <label key={c.Chit_ID} className="flex items-center gap-3 px-3 py-2 text-sm">
              <input
                type="checkbox" disabled={!!blocked || !month}
                checked={!blocked && !!month && !skipped[c.Chit_ID]}
                onChange={e => setSkipped(s => ({ ...s, [c.Chit_ID]: !e.target.checked }))}
              />
              <span className="flex-1 text-slate-200">{c.Chit_Name ?? c.Chit_ID} <span className="text-xs text-slate-500">{[c.Chit_Invested_By, c.Chit_Invested_Company].filter(Boolean).join(' · ')}</span></span>
              {blocked && <span className="text-xs text-slate-500">{blocked}</span>}
            </label>
          ))}
        </div>
      )}
    </Modal>
  )
}

// ── Add an invested chit (a chit you join at another company) ───────────────
function AddInvestedChitModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [company, setCompany] = useState('')
  const [investedBy, setInvestedBy] = useState('')
  const [address, setAddress] = useState('')
  const [pot, setPot] = useState('')
  const [months, setMonths] = useState('')
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10))
  const [busy, setBusy] = useState(false)

  const valid = name.trim() && company.trim() && num(pot) > 0 && num(months) > 0
  const chitId = `${(investedBy || 'Me').trim()}-${company.trim()}-${num(pot)}-${name.trim()}`

  async function save() {
    if (!valid || busy) return
    setBusy(true)
    await addInvestedChit({
      Chit_ID: chitId,
      Chit_Name: name.trim(),
      Chit_Invested_By: investedBy.trim() || undefined,
      Chit_Invested_Company: company.trim(),
      Chit_Invested_Company_Address: address.trim() || undefined,
      Total_Amount_Chit: num(pot),
      No_Months: num(months),
      Chit_Started_Date: startDate,
    })
    onSaved()
  }

  return (
    <Modal
      title="New invested chit"
      onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={!valid || busy} onClick={save}>Add chit</button>
      </>}
    >
      <Field label="Chit name"><input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Ram1" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Company running it"><input className="input" value={company} onChange={e => setCompany(e.target.value)} placeholder="e.g. Ramkumar_Chit" /></Field>
        <Field label="Invested by"><input className="input" value={investedBy} onChange={e => setInvestedBy(e.target.value)} placeholder="e.g. Arul" /></Field>
      </div>
      <Field label="Company address"><input className="input" value={address} onChange={e => setAddress(e.target.value)} /></Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Pot value (₹)"><input type="number" className="input" value={pot} onChange={e => setPot(e.target.value)} placeholder="500000" /></Field>
        <Field label="Months"><input type="number" className="input" value={months} onChange={e => setMonths(e.target.value)} placeholder="20" /></Field>
        <Field label="Start date"><input type="date" className="input" value={startDate} onChange={e => setStartDate(e.target.value)} /></Field>
      </div>
    </Modal>
  )
}
