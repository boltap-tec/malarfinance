import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Boxes, Building2, ChevronDown, Plus, HandCoins } from 'lucide-react'
import { repo, addInvestedChit } from '../data/repository'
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

// Payment periods are stored as "Sep-2026"; normalise to "09-2026" so months
// sort by date. Numeric "09-2026" periods pass through; anything else is ''.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
function periodToMmYyyy(period?: string): string {
  const [m = '', y = ''] = String(period ?? '').trim().split(/[-\s]+/)
  const i = /^\d+$/.test(m) ? Number(m) : MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1
  return i >= 1 && i <= 12 && /^\d{4}$/.test(y) ? `${String(i).padStart(2, '0')}-${y}` : ''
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
      add(periodToMmYyyy(pay.Month_Year) || mmYyyy(pay.Paid_Date ?? pay.Date) || 'undated', { chit, pay })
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

// One titled group (Running / Completed) of invested chits.
function InvestedSection({ title, tone, rows, empty, className, expandAll }: {
  title: string; tone: string; rows: InvestedChit[]; empty?: string; className?: string; expandAll?: boolean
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
                  const open = expandAll || (toggled[g.key] ?? i === 0)
                  return (
                  <Fragment key={g.key}>
                    <tr className="bg-slate-800/40">
                      <td colSpan={12} className="p-0">
                        <button
                          type="button"
                          aria-expanded={open}
                          disabled={expandAll}
                          onClick={() => setToggled(t => ({ ...t, [g.key]: !open }))}
                          className="flex w-full flex-wrap items-center gap-x-3 px-3 py-2 text-left text-xs text-slate-400"
                        >
                          <ChevronDown size={16} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
                          <span className="text-sm font-semibold text-slate-200">{g.label}</span>
                          <span>{g.chitCount} {g.chitCount === 1 ? 'chit' : 'chits'}</span>
                          {g.key !== 'unpaid' && <span>Paid <span className="font-semibold text-emerald-300 tabular-nums">{inr(g.paid)}</span></span>}
                        </button>
                      </td>
                    </tr>
                    {open && g.lines.map(({ chit: c, pay }) => {
                      const s = repo.investedChitSummary(c.Chit_ID)
                      const taken = isTaken(c)
                      const paidOn = pay?.Paid_Date ?? pay?.Date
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
                          <Td right className="font-semibold text-emerald-400">{pay ? inr(num(pay.Chit_This_Month_Amount)) : '—'}</Td>
                          <Td right className="text-slate-300">{inr(s.invested)}</Td>
                          <Td right className="text-slate-300">{num(c.No_Months_Completed)}/{num(c.No_Months)}</Td>
                          <Td className="text-slate-400 whitespace-nowrap">{pay ? [num(pay.Month_Count) ? `#${num(pay.Month_Count)}` : '', paidOn ? fmtDate(paidOn) : ''].filter(Boolean).join(' · ') || '—' : '—'}</Td>
                          <Td><Badge tone={taken ? 'green' : 'slate'}>{taken ? 'Taken' : 'Not taken'}</Badge></Td>
                          <Td className="text-slate-400 whitespace-nowrap">{taken ? takenMonth(c) : '—'}</Td>
                          <Td right className={taken ? 'text-emerald-300' : 'text-slate-500'}>{taken && num(c.Chit_Taken_Amount) ? inr(num(c.Chit_Taken_Amount)) : '—'}</Td>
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
          <button className="btn-primary !py-1.5" onClick={() => setCreating(true)}><Plus size={15} /> New invested chit</button>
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
              <InvestedSection title="Running" tone="text-emerald-400" rows={running} empty="No running chits." expandAll={!!q.trim()} />
              {completed.length > 0 && <InvestedSection title="Completed" tone="text-slate-400" rows={completed} className="mt-8" expandAll={!!q.trim()} />}
            </>
          )}
        </>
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
