import { Fragment, useEffect, useMemo, useState } from 'react'
import { Zap, Check, Percent } from 'lucide-react'
import {
  repo, appendInterestRows, appendDepositInterest, appendOtherFinanceInterest,
  markCustomerPostedUpto, markDepositPostedUpto, markOtherFinancePostedUpto,
  appendPostingLog, getSettings, resetWriteError, getWriteError, source, isRepayInterest,
  getReviewRules, type ReviewRules,
} from '../data/repository'
import { useApp, financeFilter, canEdit } from '../store/app'
import { previewPosting, computeInterest, distributeRounding, resumeFrom } from '../lib/interestEngine'
import { PageHeader, Card, StatCard, Badge, Th, Td, EmptyState, Modal } from '../components/ui'
import { inr, num } from '../lib/format'
import type { Loan, InterestRow } from '../data/types'

const monthStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
// A YYYY-MM key → "August 2026" for display.
const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(y, (mo || 1) - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })
}
const fmtDateTime = (iso?: string) => iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—'

// A posted interest row's Month is stored as "MM-YYYY" (e.g. "08-2026"). Turn it
// into a monthly-posting description like "Aug-2026 interest".
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const monthDesc = (m: string) => { const [mm, yy] = String(m).split('-'); return `${MON[Number(mm) - 1] ?? mm}-${yy ?? ''} interest` }
// Inclusive day span between two yyyy-mm-dd dates (min 1), for the No_Days column.
const dayCount = (a: string, b: string) => { const d = Math.ceil((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000) + 1; return Number.isFinite(d) ? Math.max(1, d) : 1 }
// Group items by a string key, preserving insertion order.
function groupBy<T>(items: T[], keyOf: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const it of items) { const k = keyOf(it); const a = m.get(k); if (a) a.push(it); else m.set(k, [it]) }
  return m
}

export default function Interest() {
  const finance = useApp(s => s.finance)
  const role = useApp(s => s.user?.role)
  const userName = useApp(s => s.user?.name)
  const financeList = useApp(s => s.user?.finances) ?? []
  const isSuper = useApp(s => s.user?.isSuper)

  // Interest can be run one finance at a time (finance-wise) or, for the super MD,
  // all finances at once ('ALL'). Defaults to the finance in the top switcher.
  const [scope, setScope] = useState(finance)
  // Which finances the user may post for: their own, plus 'ALL' for the super MD.
  const scopeOptions = isSuper ? ['ALL', ...financeList] : financeList
  const f = financeFilter(scope)

  const now = new Date()
  const todayStr = now.toISOString().slice(0, 10)
  // The next month to post for THIS finance — derived from its own posting
  // register (per-finance), never a global date. Each finance advances on its
  // own: posting one finance's month never bumps another's default or blocks it.
  const nextMonthForScope = (s: string) => {
    const lastMonth = repo.postingLog(s).map(r => r.Month).filter(Boolean).sort().slice(-1)[0]
    if (lastMonth) {
      const [ly, lm] = lastMonth.split('-').map(Number)
      return monthStr(new Date(ly, lm, 1)) // month after the last posted one
    }
    return monthStr(new Date(now.getFullYear(), now.getMonth() - 1, 1)) // else last month
  }

  const [month, setMonth] = useState(() => nextMonthForScope(scope))
  const [posted, setPosted] = useState<string | null>(null)
  const [postError, setPostError] = useState<string | null>(null)

  // Posting is per whole month: From = 1st, To = month end.
  const [my, mm] = month.split('-').map(Number)
  const from = `${month}-01`
  // Days in the month via getDate() (local, timezone-safe) — toISOString() would
  // roll a local month-end back a day in +ve timezones (e.g. IST), so Aug showed 30.
  const to = `${month}-${String(new Date(my, mm, 0).getDate()).padStart(2, '0')}`

  const settings = getSettings()
  // Month end is enforced by construction; the To date must not be in the future.
  const monthEndOk = settings.postingAnyDate || new Date(to) <= new Date(todayStr)
  // Already posted? If the register has this finance+month, the Post button is
  // LOCKED — the sole thing that reopens it is a revoke (which removes the register
  // row). This holds even right after a run (when `posted` is set), so a second
  // click can never double-post, regardless of whether the per-entity posted-till
  // persisted. The register lookup re-runs on every render (posting sets state).
  const priorRun = repo.postingLog(scope).find(r => r.Month === month)
  const alreadyPosted = !!priorRun

  // Customer loan interest. Rounding is applied per CUSTOMER (not per loan): each
  // loan's raw interest is summed for the customer and that total rounded to ₹10.
  const custPreview = useMemo(() => {
    // Interest is charged on the OUTSTANDING principal (not the original loan
    // amount), and each loan resumes from its own stored posted-till date.
    const loans = repo.loans(f).map(l => ({ ...l, Loan_Amount: num(l.Outstand_Amount) }))
    const raw = previewPosting(loans, from, to, l => repo.loanPostedUpto(l.Loan_No))
    const rounded = distributeRounding(raw, p => p.rawInterest, p => p.loan.Customer_STL_NO)
    return raw.map(p => ({ ...p, interest: rounded.get(p) ?? p.interest })).filter(p => p.interest > 0)
  }, [f, from, to, posted])

  // Deposit interest (interest we OWE depositors), one line per deposit; rounded
  // per depositor (grouped by DEP no.).
  const depPreview = useMemo(() => {
    const items = repo.deposits(f)
      .filter(d => (d.Deposit_Status ?? '').toLowerCase() === 'active' && num(d.Outstand_Amount) > 0)
      .map(d => {
        // Use the deposit's stored rate, or derive it from past interest when blank.
        const rate = num(d.Interest_Per_Month_Per_Lakh) || repo.derivedDepositRate(d.Deposit_No)
        const pseudo = { Loan_Amount: num(d.Outstand_Amount), Interest_Type: 'Per_Month', Interest_Per_Month_Per_Lakh: rate, Loan_Given_Date: resumeFrom(d.Deposit_Bought_Date, repo.depositPostedUpto(d.Deposit_No)) } as Loan
        const p = computeInterest(pseudo, from, to)
        return { d, p, rate, id: `${d.Deposit_No}-${num(d.Deposit_Amount)}-${p.month}` }
      })
      .filter(x => x.p.rawInterest > 0)
      .filter(x => !(repo.depositInterest(f).some((i: any) => i.ID === x.id)))
    const rounded = distributeRounding(items, x => x.p.rawInterest, x => x.d.Deposit_No)
    return items.map(x => ({ ...x, p: { ...x.p, interest: rounded.get(x) ?? x.p.interest } })).filter(x => x.p.interest > 0)
  }, [f, from, to, posted])

  // Other-finance interest (interest we OWE lenders), one line per borrowing;
  // rounded per lender (grouped by FIN no.).
  const othPreview = useMemo(() => {
    const items = repo.otherFinanceLoans(f)
      .filter(o => (o.Loan_Status ?? '').toLowerCase() === 'active' && num(o.Outstand_Amount) > 0)
      .map(o => {
        const pseudo = { Loan_Amount: num(o.Outstand_Amount), Interest_Type: o.Interest_Type || 'Per_Day', Interest_Per_day_Per_Lakh: num(o.Interest_Per_day_Per_Lakh), Interest_Per_Month_Per_Lakh: num(o.Interest_Per_Month_Per_Lakh), Loan_Given_Date: resumeFrom(o.Loan_Bought_Date, repo.otherFinancePostedUpto(o.Loan_No)) } as Loan
        const p = computeInterest(pseudo, from, to)
        return { o, p, id: `${o.Loan_No}-${num(o.Loan_Amount)}-${p.month}` }
      })
      .filter(x => x.p.rawInterest > 0)
      .filter(x => !(repo.otherFinanceInterest(f).some((i: any) => i.ID === x.id)))
    const rounded = distributeRounding(items, x => x.p.rawInterest, x => x.o.Loan_No)
    return items.map(x => ({ ...x, p: { ...x.p, interest: rounded.get(x) ?? x.p.interest } })).filter(x => x.p.interest > 0)
  }, [f, from, to, posted])

  // Customers to check before posting, using each customer's OWN finance's rules
  // (Settings → Check before posting, per finance; 0 / off = rule off): total
  // outstanding at or below the limit, any active loan's rate above the limit
  // (a Per_Month rate is compared as its per-day equivalent, ÷ 30), or any
  // active loan with no partner. With "All finances" each finance keeps its own.
  const review = useMemo(() => {
    const dayRate = (l: Loan) => l.Interest_Type === 'Per_Month' ? num(l.Interest_Per_Month_Per_Lakh) / 30 : num(l.Interest_Per_day_Per_Lakh)
    const active = repo.loans(f).filter(l => (l.Loan_Status ?? '').toLowerCase() === 'active')
    return [...groupBy(custPreview, p => p.loan.Customer_STL_NO ?? '').entries()].flatMap(([stl, ps]) => {
      const finance = ps[0].loan.Finance_Name ?? ''
      const rules = getReviewRules(finance)
      const loans = active.filter(l => l.Customer_STL_NO === stl)
      const outstanding = loans.reduce((s, l) => s + num(l.Outstand_Amount), 0)
      const highRate = rules.maxRatePerDay > 0 ? loans.filter(l => dayRate(l) > rules.maxRatePerDay) : []
      const small = rules.maxOutstanding > 0 && outstanding <= rules.maxOutstanding
      const noPartner = rules.noPartner ? loans.filter(l => !l.Referred_Partner) : []
      if (!small && highRate.length === 0 && noPartner.length === 0) return []
      return [{
        stl, name: ps[0].loan.Customer_Name ?? '', finance, rules, outstanding, small, highRate, noPartner,
        interest: ps.reduce((s, p) => s + p.interest, 0),
        dayRate,
      }]
    }).sort((a, b) => b.highRate.length - a.highRate.length || b.noPartner.length - a.noPartner.length || String(a.stl).localeCompare(String(b.stl), undefined, { numeric: true }))
  }, [custPreview, f])
  const [reviewed, setReviewed] = useState(false)
  // A different finance/month is a different list — tick it again.
  useEffect(() => { setReviewed(false) }, [scope, month])
  const needsReview = review.length > 0 && !alreadyPosted && posted === null

  const custTotal = custPreview.reduce((s, p) => s + p.interest, 0)
  const depTotal = depPreview.reduce((s, x) => s + x.p.interest, 0)
  const othTotal = othPreview.reduce((s, x) => s + x.p.interest, 0)
  const count = custPreview.length + depPreview.length + othPreview.length

  async function postAll() {
    setPostError(null)
    // Watch for a Supabase write failure across this whole batch. If any write is
    // rejected (e.g. a table/column the migration hasn't created yet), we must NOT
    // report success — otherwise the data lives only in memory and vanishes on
    // reload ("stored temporarily, not in Supabase").
    resetWriteError()
    // ── Monthly posting = ONE consolidated interest row per entity ────────────
    // Each customer/depositor/lender gets a SINGLE row for the month: sum every
    // one of their loans/deposits (interest is already rounded to ₹10 per entity
    // by distributeRounding above), period = billed-from → month end, and the
    // description is just the month ("Aug-2026 interest"). Partial-closure interest
    // is posted separately by the repay flow (period = last posted-till → repay
    // date, description = the repaid amount), so the two never mix.

    // Customer loan interest, consolidated per customer (STL). A single-loan
    // customer keeps their loan no. so per-loan repayment still targets the row;
    // a multi-loan customer's row is loan-agnostic (Loan_No blank).
    const custRows: InterestRow[] = [...groupBy(custPreview, p => p.loan.Customer_STL_NO ?? '').entries()].map(([stl, ps]) => {
      const f0 = ps[0].loan, m = ps[0].month
      const from = ps.map(p => p.actualFromDate).sort()[0]
      const amt = ps.reduce((s, p) => s + p.interest, 0)
      const single = ps.length === 1
      return {
        ID: `${stl}-${m}`, Finance_Name: f0.Finance_Name, Loan_No: single ? f0.Loan_No : '',
        Customer_STL_NO: stl, Customer_Name: f0.Customer_Name,
        From_Date: from, To_Date: to, No_Days: dayCount(from, to),
        Interest_Amount: amt, Loan_Amount: ps.reduce((s, p) => s + (Number(p.loan.Loan_Amount) || 0), 0),
        Month: m, Description: monthDesc(m), Amount_Received: 0, Status: 'Pending', Interest_Pending: amt,
        Referred_Partner: ps.every(p => p.loan.Referred_Partner === f0.Referred_Partner) ? f0.Referred_Partner : undefined,
        Interest_Type: ps.every(p => p.loan.Interest_Type === f0.Interest_Type) ? f0.Interest_Type : undefined,
      }
    })
    await appendInterestRows(custRows)

    // Deposit interest we OWE, consolidated per depositor (DEP code).
    const depRows = [...groupBy(depPreview, x => x.d.Deposit_No).entries()].map(([code, xs]) => {
      const d0 = xs[0].d, m = xs[0].p.month
      const from = xs.map(x => x.p.actualFromDate).sort()[0]
      const amt = xs.reduce((s, x) => s + x.p.interest, 0)
      return {
        ID: `${code}-${m}`, Finance_Name: d0.Finance_Name, Deposit_No: code, Depositer_Name: d0.Depositer_Name,
        From_Date: from, To_Date: to, No_Days: dayCount(from, to), Interest_Per_Month_Per_Lakh: xs[0].rate,
        Interest_Amount: amt, Deposit_Amount: xs.reduce((s, x) => s + num(x.d.Deposit_Amount), 0),
        Month: m, Description: monthDesc(m), Amount_Received: 0, Status: 'Pending', Interest_Pending: amt, Interest_Type: 'Per_Month',
      }
    })
    await appendDepositInterest(depRows)

    // Other-finance interest we OWE, consolidated per borrowing (FIN code).
    const othRows = [...groupBy(othPreview, x => x.o.Loan_No).entries()].map(([code, xs]) => {
      const o0 = xs[0].o, m = xs[0].p.month
      const from = xs.map(x => x.p.actualFromDate).sort()[0]
      const amt = xs.reduce((s, x) => s + x.p.interest, 0)
      return {
        ID: `${code}-${m}`, Finance_Name: o0.Finance_Name, Loan_No: code, Loan_bought_Finance_Name: o0.Loan_bought_Finance_Name,
        From_Date: from, To_Date: to, No_Days: dayCount(from, to),
        Interest_Amount: amt, Loan_Amount: xs.reduce((s, x) => s + num(x.o.Loan_Amount), 0),
        Month: m, Description: monthDesc(m), Amount_Received: 0, Status: 'Pending', Interest_Pending: amt,
        Interest_Type: o0.Interest_Type || 'Per_Day',
      }
    })
    await appendOtherFinanceInterest(othRows)

    // If ANY interest-row write was rejected (e.g. a schema gap), STOP before
    // stamping posted-till or the register. Otherwise a partial failure would
    // advance an entity's posted-till past a month it never actually billed —
    // leaving it silently skipped next run (rows failed, posted-till moved).
    const err = getWriteError()
    if (source.mode === 'supabase' && err) {
      setPostError(err)
      return
    }

    // Advance each posted item's posted-till to this month end. A posting is the
    // ONLY thing that moves it — repayments deliberately leave it alone, so a
    // remaining balance still bills its pre-repay days at the next monthly run.
    for (const stl of [...new Set(custPreview.map(p => p.loan.Customer_STL_NO))]) await markCustomerPostedUpto(stl, to)
    for (const x of depPreview) await markDepositPostedUpto(x.d.Deposit_No, to)
    for (const x of othPreview) await markOtherFinancePostedUpto(x.o.Loan_No, to)
    // NOTE: we deliberately do NOT touch the global Settings cut-over here. That
    // date is the one-time migration floor shared by every finance; advancing it
    // on each run floored ALL other finances at this month end and blocked them.
    // Each posted item's own Interest_Posted_Upto column (stamped just above) is
    // the per-finance source of truth, so finances now post independently.
    // Record the run in the posting register so this month reads as "posted".
    await appendPostingLog({
      ID: `${scope}-${month}`, Finance_Name: scope, Month: month, From_Date: from, To_Date: to,
      Posted_On: new Date().toISOString(), Posted_By: userName || role || 'md',
      Customer_Lines: custRows.length, Deposit_Lines: depRows.length, Other_Lines: othRows.length,
      Customer_Amount: custTotal, Deposit_Amount: depTotal, Other_Amount: othTotal,
    })
    setPosted(`Posted ${custRows.length} customer, ${depRows.length} deposit and ${othRows.length} other-finance interest entries (one per customer/depositor/lender).`)
  }

  if (role !== 'md') return <EmptyState title="Only the MD can post interest" />

  return (
    <div>
      <PageHeader title="Interest posting" subtitle="Run customer, deposit and other-finance interest for a whole month — per finance, or all at once." />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Customer interest" value={inr(custTotal)} tone="green" sub={`${custPreview.length} loans · earned`} icon={<Percent size={18} />} />
        <StatCard label="Deposit interest" value={inr(depTotal)} tone="amber" sub={`${depPreview.length} deposits · owed`} />
        <StatCard label="Other-finance interest" value={inr(othTotal)} tone="red" sub={`${othPreview.length} loans · owed`} />
        <StatCard label="Total to post" value={inr(custTotal + depTotal + othTotal)} tone="slate" />
        <StatCard label="Profit this period" value={inr(custTotal - depTotal - othTotal)} tone="blue" sub="customer − deposit − other" />
      </div>

      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-4">
          {scopeOptions.length > 1 && (
            <div>
              <label className="label">Finance to post</label>
              <select className="input mt-1" value={scope} onChange={e => { const v = e.target.value; setScope(v); setMonth(nextMonthForScope(v)); setPosted(null); setPostError(null) }}>
                {scopeOptions.map(s => <option key={s} value={s}>{s === 'ALL' ? 'All finances' : s}</option>)}
              </select>
            </div>
          )}
          <div>
            <label className="label">Month to post</label>
            <input type="month" max={monthStr(now)} className="input mt-1" value={month} onChange={e => { setMonth(e.target.value); setPosted(null); setPostError(null) }} />
          </div>
          <div className="text-sm text-slate-400">
            <p className="label">Period</p>
            <p className="mt-1">{from} → {to}</p>
          </div>
          <div className="flex-1" />
          <button className="btn-primary" onClick={postAll} disabled={count === 0 || !monthEndOk || alreadyPosted || (needsReview && !reviewed)}
            title={needsReview && !reviewed ? 'Tick "I have checked these customers" below first' : undefined}>
            <Zap size={16} /> Post all interest
          </button>
        </div>
        {alreadyPosted && posted === null && priorRun && (
          <div className="mt-3 rounded-xl bg-slate-500/10 px-4 py-2.5 text-sm text-slate-300 ring-1 ring-slate-500/30">
            <b>{monthLabel(month)} is already posted.</b> Run on {fmtDateTime(priorRun.Posted_On)} · {priorRun.Customer_Lines ?? 0} customer, {priorRun.Deposit_Lines ?? 0} deposit, {priorRun.Other_Lines ?? 0} other-finance lines. Re-posting is blocked to avoid charging interest twice — to change it, revoke the month in Settings, then post again.
          </div>
        )}
        {!monthEndOk && (
          <div className="mt-3 rounded-xl bg-amber-500/10 px-4 py-2.5 text-sm text-amber-300 ring-1 ring-amber-500/30">
            This month hasn’t ended — interest posts only for a <b>completed month</b> (the To date can’t be after today).
          </div>
        )}
        {posted && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300 ring-1 ring-emerald-500/30">
            <Check size={16} /> {posted} See Customer / Deposit / Other-Finance Interest to view or collect them.
          </div>
        )}
        {postError && (
          <div className="mt-3 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-300 ring-1 ring-rose-500/30">
            <b>Not saved to the database.</b> The interest was calculated but a write was rejected, so nothing was stored — it will disappear on reload. Run the pending Supabase migrations (<code>phase9_interest_posted_upto.sql</code> and <code>phase10_interest_posting_log.sql</code>) in the SQL editor, then post again.
            <div className="mt-1 font-mono text-xs text-rose-400/80">{postError}</div>
          </div>
        )}
      </Card>

      {count === 0 ? (
        <EmptyState title="Nothing to post in this window" hint="Adjust the dates, or interest for this period is already posted." />
      ) : (
        <div className="space-y-4">
          {needsReview && (
            <ReviewList rows={review} scope={scope} reviewed={reviewed} onReviewed={setReviewed} />
          )}
          <CustomerInterestByPartner preview={custPreview} total={custTotal} />
          <Section title="Deposit interest" total={depTotal} rows={depPreview.map(x => ({ a: x.d.Deposit_No, b: x.d.Depositer_Name, days: x.p.noOfDays, amt: x.p.interest }))} />
          <Section title="Other-finance interest" total={othTotal} rows={othPreview.map(x => ({ a: x.o.Loan_No, b: x.o.Loan_bought_Finance_Name, days: x.p.noOfDays, amt: x.p.interest }))} />
        </div>
      )}

      <PostingRegister rows={repo.postingLog(scope)} />
    </div>
  )
}

// The interest-posting register — every month that's been posted, newest first.
// This is the record that removes any doubt about whether a month was run.
type BreakdownCat = 'customer' | 'deposit' | 'other'
interface BreakdownState { cat: BreakdownCat; finance: string; month: string }

// The individual interest rows that make up one posted cell (finance + month +
// category). Monthly-posting rows only — partial-closure "-repay-" rows excluded,
// so this matches the line count shown in the register.
function postedBreakdown(cat: BreakdownCat, finance: string, month: string): { name: string; code: string; days: number; amt: number }[] {
  const f = financeFilter(finance)
  // The register stores the month as YYYY-MM, but posted interest rows store it as
  // MM-YYYY (see interestEngine) — convert so the filter actually matches.
  const [a, b] = month.split('-')
  const rowMonth = a?.length === 4 ? `${b}-${a}` : month
  const monthly = (i: any) => i.Month === rowMonth && !isRepayInterest(i.ID)
  if (cat === 'customer') {
    return repo.interest(f).filter(monthly)
      .map(i => ({ name: i.Customer_Name ?? '', code: String(i.Customer_STL_NO || i.Loan_No || '—'), days: num(i.No_Days), amt: num(i.Interest_Amount) }))
      .sort((a, b) => b.amt - a.amt)
  }
  if (cat === 'deposit') {
    return repo.depositInterest(f).filter(monthly)
      .map((i: any) => ({ name: i.Depositer_Name ?? '', code: String(i.Deposit_No || '—'), days: num(i.No_Days), amt: num(i.Interest_Amount) }))
      .sort((a, b) => b.amt - a.amt)
  }
  return repo.otherFinanceInterest(f).filter(monthly)
    .map((i: any) => ({ name: i.Loan_bought_Finance_Name ?? '', code: String(i.Loan_No || '—'), days: num(i.No_Days), amt: num(i.Interest_Amount) }))
    .sort((a, b) => b.amt - a.amt)
}

function PostingRegister({ rows }: { rows: ReturnType<typeof repo.postingLog> }) {
  const [open, setOpen] = useState<BreakdownState | null>(null)
  // A right-aligned amount + line-count cell that opens the breakdown when there
  // is something posted; plain text (not a button) when the count is zero.
  function Cell({ amount, lines, tone, cat, r }: { amount: number; lines: number; tone: string; cat: BreakdownCat; r: (typeof rows)[number] }) {
    const body = <>{inr(amount)} <span className="text-slate-500">· {lines}</span></>
    if (lines <= 0) return <Td right className={tone}>{body}</Td>
    return (
      <Td right>
        <button type="button" className={`${tone} underline decoration-dotted underline-offset-2 hover:opacity-80`} onClick={() => setOpen({ cat, finance: r.Finance_Name, month: r.Month })}>
          {body}
        </button>
      </Td>
    )
  }
  return (
    <Card className="!p-0 mt-4 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5">
        <h3 className="font-semibold text-hd">Posting register</h3>
        <Badge tone="slate">{rows.length} posted</Badge>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-slate-400">No interest has been posted yet. Each run you commit above is recorded here.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-y border-slate-800 bg-slate-900/60">
              <tr>
                <Th>Month</Th><Th>Period</Th><Th right>Customer</Th><Th right>Deposit</Th>
                <Th right>Other</Th><Th right>Total</Th><Th>Posted on</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {rows.map(r => {
                const total = num(r.Customer_Amount) - num(r.Deposit_Amount) - num(r.Other_Amount)
                return (
                  <tr key={r.ID} className="hover:bg-slate-800/40">
                    <Td className="font-medium text-hd">{monthLabel(r.Month)}</Td>
                    <Td className="text-slate-400">{r.From_Date} → {r.To_Date}</Td>
                    <Cell amount={num(r.Customer_Amount)} lines={num(r.Customer_Lines)} tone="text-emerald-300" cat="customer" r={r} />
                    <Cell amount={num(r.Deposit_Amount)} lines={num(r.Deposit_Lines)} tone="text-amber-300" cat="deposit" r={r} />
                    <Cell amount={num(r.Other_Amount)} lines={num(r.Other_Lines)} tone="text-rose-300" cat="other" r={r} />
                    <Td right className="font-semibold text-hd">{inr(total)}</Td>
                    <Td className="text-slate-400">{fmtDateTime(r.Posted_On)}{r.Posted_By ? ` · ${r.Posted_By}` : ''}</Td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && <PostedBreakdownModal state={open} onClose={() => setOpen(null)} />}
    </Card>
  )
}

// Lists the posted interest entries behind one clicked register cell.
function PostedBreakdownModal({ state, onClose }: { state: BreakdownState; onClose: () => void }) {
  const rows = useMemo(() => postedBreakdown(state.cat, state.finance, state.month), [state])
  const total = rows.reduce((s, r) => s + r.amt, 0)
  const label = { customer: 'Customer', deposit: 'Deposit', other: 'Other-finance' }[state.cat]
  const nameHd = { customer: 'Customer', deposit: 'Depositor', other: 'Lender' }[state.cat]
  return (
    <Modal title={`${label} interest · ${monthLabel(state.month)}`} onClose={onClose} footer={<button className="btn-primary" onClick={onClose}>Close</button>}>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-400">No posted entries found for this month.</p>
      ) : (
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/60">
              <tr><Th>{nameHd}</Th><Th>Code</Th><Th right>Days</Th><Th right>Interest</Th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {rows.map((r, i) => (
                <tr key={i} className="hover:bg-slate-800/40">
                  <Td className="text-slate-200">{r.name || '—'}</Td>
                  <Td className="font-medium text-brand-300">{r.code}</Td>
                  <Td right className="text-slate-400">{r.days || '—'}</Td>
                  <Td right className="font-semibold text-hd">{inr(r.amt)}</Td>
                </tr>
              ))}
              <tr className="border-t border-slate-700 bg-slate-900/40">
                <Td className="font-semibold text-hd">Total</Td>
                <Td>{''}</Td>
                <Td right className="text-slate-500">{rows.length}</Td>
                <Td right className="font-semibold text-hd">{inr(total)}</Td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}

// Customer interest for the run, grouped by PARTNER, with each customer's total
// interest (summed across their loans) — a partner sub-total per group.
function CustomerInterestByPartner({ preview, total }: { preview: { loan: Loan; interest: number }[]; total: number }) {
  const pmap = useMemo(() => { const m = new Map<string, string>(); for (const p of repo.partners()) m.set(p.Partner_ID, p.Partner_Name); return m }, [])
  const groups = useMemo(() => {
    const byPartner = new Map<string, Map<string, { stl: string; name: string; amt: number; loans: number }>>()
    for (const p of preview) {
      const pid = p.loan.Referred_Partner || ''
      let custs = byPartner.get(pid); if (!custs) { custs = new Map(); byPartner.set(pid, custs) }
      const stl = p.loan.Customer_STL_NO || p.loan.Loan_No || '—'
      const c = custs.get(stl) ?? { stl, name: p.loan.Customer_Name ?? '', amt: 0, loans: 0 }
      c.amt += p.interest; c.loans += 1
      custs.set(stl, c)
    }
    return [...byPartner.entries()].map(([pid, custs]) => ({
      pid,
      name: pid ? (pmap.get(pid) || pid) : 'No partner',
      customers: [...custs.values()].sort((a, b) => String(a.stl).localeCompare(String(b.stl), undefined, { numeric: true })),
      subtotal: [...custs.values()].reduce((s, c) => s + c.amt, 0),
    })).sort((a, b) => b.subtotal - a.subtotal)
  }, [preview, pmap])

  if (preview.length === 0) return null
  return (
    <Card className="!p-0 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5">
        <h3 className="font-semibold text-hd">Customer interest · by partner</h3>
        <Badge tone="blue">{inr(total)} · {preview.length} loans</Badge>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-y border-slate-800 bg-slate-900/60">
            <tr><Th>Customer</Th><Th>Code</Th><Th right>Loans</Th><Th right>Interest</Th></tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {groups.map(g => (
              <Fragment key={g.pid || 'none'}>
                <tr className="bg-slate-900/70">
                  <td colSpan={4} className="px-3 py-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide text-brand-300">{g.name}</span>
                      <span className="text-xs text-slate-400">{g.customers.length} customers · <b className="text-hd">{inr(g.subtotal)}</b></span>
                    </div>
                  </td>
                </tr>
                {g.customers.map(c => (
                  <tr key={g.pid + c.stl} className="hover:bg-slate-800/40">
                    <Td className="text-slate-200">{c.name}</Td>
                    <Td className="font-medium text-brand-300">{c.stl}</Td>
                    <Td right className="text-slate-400">{c.loans}</Td>
                    <Td right className="font-semibold text-hd">{inr(c.amt)}</Td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

// Customers matching the Settings → "Check before posting" rules, shown above the
// run. Posting stays locked until the MD ticks that they've checked them.
interface ReviewRow { stl: string; name: string; finance: string; rules: ReviewRules; outstanding: number; small: boolean; highRate: Loan[]; noPartner: Loan[]; interest: number; dayRate: (l: Loan) => number }
function ReviewList({ rows, scope, reviewed, onReviewed }: { rows: ReviewRow[]; scope: string; reviewed: boolean; onReviewed: (v: boolean) => void }) {
  // One finance → spell out its rules; all finances → each uses its own.
  const one = scope === 'ALL' ? null : getReviewRules(scope)
  const rules = one
    ? [
        one.maxOutstanding > 0 && `total outstanding up to ${inr(one.maxOutstanding)}`,
        one.maxRatePerDay > 0 && `a loan rate above ₹${one.maxRatePerDay} / lakh / day`,
        one.noPartner && 'an active loan with no partner',
      ].filter(Boolean).join(', or ')
    : `each finance’s own rules`
  return (
    <Card className="!p-0 overflow-hidden ring-1 ring-amber-500/40">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div>
          <h3 className="font-semibold text-amber-300">Check before posting</h3>
          <p className="text-xs text-slate-400">{one ? `Customers with ${rules}` : `Customers matching ${rules}`}. Change the rules per finance in Settings.</p>
        </div>
        <Badge tone="amber">{rows.length} customers</Badge>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-y border-slate-800 bg-slate-900/60">
            <tr><Th>Customer</Th><Th>Code</Th><Th right>Total outstanding</Th><Th>Why</Th><Th right>Interest this run</Th></tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {rows.map(r => (
              <tr key={r.stl} className="hover:bg-slate-800/40">
                <Td className="text-slate-200">{r.name}</Td>
                <Td className="font-medium text-brand-300">{r.stl}</Td>
                <Td right className={r.small ? 'text-amber-300' : 'text-slate-300'}>{inr(r.outstanding)}</Td>
                <Td className="text-xs">
                  {r.small && <div className="text-amber-300">Outstanding ≤ {inr(r.rules.maxOutstanding)}</div>}
                  {r.highRate.map(l => (
                    <div key={l.Loan_No} className="text-rose-300">
                      {l.Loan_No}: ₹{Math.round(r.dayRate(l) * 100) / 100} / lakh / day{l.Interest_Type === 'Per_Month' ? ` (₹${num(l.Interest_Per_Month_Per_Lakh)} / month)` : ''} on {inr(num(l.Outstand_Amount))}
                    </div>
                  ))}
                  {r.noPartner.map(l => (
                    <div key={'np' + l.Loan_No} className="text-sky-300">{l.Loan_No}: no partner · {inr(num(l.Outstand_Amount))}</div>
                  ))}
                </Td>
                <Td right className="font-semibold text-hd">{inr(r.interest)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="flex cursor-pointer items-center gap-2 border-t border-slate-800 px-4 py-3 text-sm text-slate-200">
        <input type="checkbox" className="accent-brand-500" checked={reviewed} onChange={e => onReviewed(e.target.checked)} />
        I have checked these customers — allow posting
      </label>
    </Card>
  )
}

function Section({ title, total, rows }: { title: string; total: number; rows: { a: string; b: string; days: number; amt: number }[] }) {
  if (rows.length === 0) return null
  return (
    <Card className="!p-0 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5">
        <h3 className="font-semibold text-hd">{title}</h3>
        <Badge tone="blue">{inr(total)} · {rows.length}</Badge>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-y border-slate-800 bg-slate-900/60">
            <tr><Th>Code</Th><Th>Name</Th><Th right>Days</Th><Th right>Interest</Th></tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {rows.map((r, i) => (
              <tr key={i} className="hover:bg-slate-800/40">
                <Td className="font-medium text-brand-300">{r.a}</Td>
                <Td className="text-slate-200">{r.b}</Td>
                <Td right className="text-slate-400">{r.days}</Td>
                <Td right className="font-semibold text-hd">{inr(r.amt)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
