/** Mock handlers: loans, F&F, reimbursements, travel, allowances, bank details. */
import { mock, paginate, textMatch, badRequest, conflict, forbidden, notFound, MockError } from '@/lib/mock/adapter';
import { newId, nowIso } from '@/lib/mock/db';
import {
  approverFor,
  audit,
  canDecide,
  cancelApprovalsFor,
  col,
  createApproval,
  ctx,
  decideApproval,
  empById,
  inScope,
  notify,
  notifyRole,
  onApprovalDecision,
  type Ctx,
} from '@/lib/mock/shared';
import { cmpMoney, fromPaise, isMoney, toPaise } from './money';
import { addMonths, buildSchedule, periodLabel } from './mockEngine';
import {
  P,
  activeRuleFor,
  calcAllowance,
  computeFnf,
  empName,
  hist,
  maskAccount,
  periodEnd,
  ruleEligible,
  runAllowancePeriod,
  tripDays,
  type AllowanceCalcDoc,
  type AllowancePeriodDoc,
  type BankReqDoc,
  type ClaimDoc,
  type FnfDoc,
  type LoanDoc,
  type TravelDoc,
} from './mockData';
import { ref, selfForbidden } from './mockRuns';
import type {
  AllowanceCalculation,
  AllowancePeriod,
  AllowanceRule,
  BankChangeRequest,
  BankDetails,
  Claim,
  FnfSettlement,
  Loan,
  TravelRequest,
} from './types';

const TODAY = () => nowIso().slice(0, 10);
const byMe = (c: Ctx, action: string, comment?: string | null) => hist(action, c.employee.id, nowIso(), comment);

function fileMeta(f: any) {
  if (!f || typeof f !== 'object' || !f.name) return null;
  const ext = String(f.name).split('.').pop()?.toLowerCase();
  if (!['pdf', 'jpg', 'jpeg', 'png'].includes(ext ?? '')) badRequest('Receipt must be a PDF, JPG or PNG.', { receipt: 'File type not allowed' });
  if (Number(f.size ?? 0) > 10 * 1024 * 1024) badRequest('Receipt is larger than 10 MB.', { receipt: 'Too large' });
  return { name: String(f.name), size: Number(f.size ?? 0), type: f.type ? String(f.type) : undefined };
}

function nextOpenPeriod() {
  const locked = P.runs()
    .filter((r) => r.run_type === 'regular' && ['locked', 'disbursed'].includes(r.status))
    .map((r) => r.period)
    .sort()
    .pop();
  const latest = P.runs()
    .filter((r) => r.run_type === 'regular')
    .map((r) => r.period)
    .sort()
    .pop();
  // Next period with no regular run in review; EMIs for an open run stay in that run.
  return latest && latest !== locked ? addMonths(latest, 1) : addMonths(locked ?? '2026-11', 1);
}

/* ------------------------------------------------------------------ */
/* Loans                                                               */
/* ------------------------------------------------------------------ */

function loanOut(l: LoanDoc): Loan {
  const rec = l.schedule.filter((r) => r.status === 'recovered').reduce((a, r) => a + toPaise(r.principal), 0);
  const closed = ['foreclosed', 'closed', 'rejected'].includes(l.status);
  return {
    id: l.id,
    loan_no: l.loan_no,
    employee: ref(l.employee_id)!,
    kind: l.kind,
    purpose: l.purpose,
    principal: l.principal,
    interest_rate: l.interest_rate,
    tenure_months: l.tenure_months,
    emi: l.emi,
    outstanding: closed ? '0.00' : fromPaise(toPaise(l.principal) - rec),
    recovered: fromPaise(rec),
    start_period: l.start_period,
    status: l.status,
    schedule: l.schedule,
    requested_by: ref(l.requested_by_id),
    approved_by: ref(l.approved_by_id),
    approved_at: l.approved_at,
    history: l.history,
    created_at: l.created_at,
  };
}

function getLoan(id: string) {
  const l = P.loans().find((x) => x.id === id);
  if (!l) notFound('Loan');
  return l;
}

function rescheduleRemaining(l: LoanDoc, from: string, tenure?: number) {
  const kept = l.schedule.filter((r) => r.status === 'recovered' || r.run_no);
  const keptPrincipal = kept.reduce((a, r) => a + toPaise(r.principal), 0);
  const outstanding = fromPaise(toPaise(l.principal) - keptPrincipal);
  const n = tenure ?? Math.max(1, l.schedule.length - kept.length);
  const { emi, rows } = buildSchedule(outstanding, l.interest_rate, n, from);
  l.schedule = [...kept, ...rows.map((r, i) => ({ ...r, no: kept.length + i + 1, run_no: null }))];
  l.emi = emi;
}

/* ------------------------------------------------------------------ */
/* Claims                                                              */
/* ------------------------------------------------------------------ */

function claimOut(c: Ctx, x: ClaimDoc): Claim {
  const a = x.approval_id ? col.approvals().find((ap) => ap.id === x.approval_id) : undefined;
  return {
    id: x.id,
    claim_no: x.claim_no,
    employee: ref(x.employee_id)!,
    expense_date: x.expense_date,
    category: x.category,
    purpose: x.purpose,
    amount: x.amount,
    approved_amount: x.approved_amount,
    currency: x.currency,
    cost_center: x.cost_center,
    receipt: x.receipt,
    status: x.status,
    duplicate_of: x.duplicate_of,
    manager: ref(x.manager_id),
    approval_id: x.approval_id,
    clarification_question: x.clarification_question,
    clarification_response: x.clarification_response,
    finance_note: x.finance_note,
    payout_mode: x.payout_mode,
    payout_run_no: x.payout_run_id ? P.runs().find((r) => r.id === x.payout_run_id)?.run_no ?? null : null,
    payment: x.payment,
    history: x.history,
    created_at: x.created_at,
    can_decide_manager: !!a && canDecide(c, a),
  };
}

function findDuplicates(empId: string, date: string, category: string, amount: string, excludeId?: string) {
  return P.claims().filter((x) => x.id !== excludeId && x.employee_id === empId && x.expense_date === date && x.category === category && cmpMoney(x.amount, amount) === 0 && !['rejected', 'cancelled'].includes(x.status));
}

function submitClaim(c: Ctx, x: ClaimDoc) {
  const approver = approverFor(x.employee_id);
  x.manager_id = approver;
  x.history.push(byMe(c, 'submitted'));
  if (!approver) {
    x.status = 'manager_approved';
    x.history.push(hist('routed_to_finance', x.employee_id, nowIso(), 'No reporting manager — routed directly to Finance'));
    notifyRole('payroll_officer', `Reimbursement ${x.claim_no} awaiting Finance review`, `${empName(x.employee_id)} · ₹${x.amount}`, '/payroll/reimbursements');
    return;
  }
  x.status = 'submitted';
  const a = createApproval({
    entity_type: 'reimbursement',
    entity_id: x.id,
    module: 'payroll',
    title: `Reimbursement ${x.claim_no} — ₹${x.amount}`,
    summary: `${empName(x.employee_id)} · ${x.category} · ${x.purpose}`,
    link: '/payroll/reimbursements',
    requester_id: x.employee_id,
    approver_id: approver,
    meta: { amount: x.amount, duplicate: x.duplicate_of.length > 0 },
  });
  x.approval_id = a.id;
}

function getClaim(id: string) {
  const x = P.claims().find((y) => y.id === id);
  if (!x) notFound('Claim');
  return x;
}

function markClaimPaid(c: Ctx, x: ClaimDoc, body: any) {
  c.require('reimbursement.pay');
  if (x.employee_id === c.employee.id) selfForbidden('You cannot pay your own claim.');
  if (!['approved', 'partially_approved'].includes(x.status)) conflict('INVALID_STATE', 'Only approved claims can be paid.');
  const refNo = String(body?.payment_reference ?? '').trim();
  if (refNo.length < 4) badRequest('Payment reference is required.', { payment_reference: 'Required' });
  if (!body?.payment_date) badRequest('Payment date is required.', { payment_date: 'Required' });
  if (body.payment_date > TODAY()) badRequest('Payment date cannot be in the future.', { payment_date: 'Future date' });
  x.status = 'paid';
  x.payout_mode = 'separate';
  x.payment = { payment_date: body.payment_date, payment_reference: refNo, paid_by_name: c.employee.full_name, paid_at: nowIso() };
  x.history.push(byMe(c, 'paid', refNo));
  notify(x.employee_id, `Reimbursement ${x.claim_no} paid`, `₹${x.approved_amount} paid. Ref ${refNo}.`, '/me/reimbursements');
  audit(c, 'reimbursement.paid', 'reimbursement', x.id, null, { amount: x.approved_amount, reference: refNo });
  return claimOut(c, x);
}

/* ------------------------------------------------------------------ */
/* Travel                                                              */
/* ------------------------------------------------------------------ */

function travelOut(c: Ctx, t: TravelDoc): TravelRequest {
  const a = t.approval_id ? col.approvals().find((ap) => ap.id === t.approval_id) : undefined;
  return {
    id: t.id,
    travel_no: t.travel_no,
    employee: ref(t.employee_id)!,
    purpose: t.purpose,
    origin: t.origin,
    destination: t.destination,
    departure_at: t.departure_at,
    return_at: t.return_at,
    mode: t.mode,
    estimated_cost: t.estimated_cost,
    approved_amount: t.approved_amount,
    actual_total: fromPaise(t.expenses.reduce((s, e) => s + toPaise(e.amount), 0)),
    allowance_estimate: t.allowance_estimate,
    settled_amount: t.settlement?.amount ?? null,
    cost_center: t.cost_center,
    status: t.status,
    approval_id: t.approval_id,
    approver: ref(t.approver_id),
    expenses: t.expenses,
    settlement: t.settlement,
    history: t.history,
    created_at: t.created_at,
    can_decide: !!a && canDecide(c, a),
  };
}

function getTravel(id: string) {
  const t = P.travel().find((x) => x.id === id);
  if (!t) notFound('Travel request');
  return t;
}

function perDiemFor(empId: string, from: string, to: string) {
  const days = tripDays(from, to);
  const onDate = from || TODAY();
  const rule = [activeRuleFor('ALW-PERDIEM-M', onDate), activeRuleFor('ALW-PERDIEM', onDate)].find((r) => r && ruleEligible(r, empId));
  const perDiemP = rule ? toPaise(String(rule.rate)) : 0;
  return {
    days,
    per_diem: fromPaise(perDiemP),
    per_diem_total: fromPaise(perDiemP * days),
    rule_code: rule?.rule_code ?? null,
    rule_version: rule?.version ?? null,
    placeholder: rule?.placeholder ?? true,
    note: rule ? 'Per-diem rate is a placeholder — confirm with HR/Finance before payout.' : 'No per-diem rule applies to this grade.',
  };
}

/* ------------------------------------------------------------------ */
/* Allowances                                                          */
/* ------------------------------------------------------------------ */

function periodOut(p: AllowancePeriodDoc | undefined, period: string): AllowancePeriod {
  const calcs = P.allowanceCalcs().filter((x) => x.period === period);
  return {
    period,
    status: p?.status ?? 'open',
    run_by_id: p?.run_by_id ?? null,
    run_by_name: p?.run_by_name ?? null,
    run_at: p?.run_at ?? null,
    approved_by_name: p?.approved_by_name ?? null,
    approved_at: p?.approved_at ?? null,
    locked_by_name: p?.locked_by_name ?? null,
    locked_at: p?.locked_at ?? null,
    total: fromPaise(calcs.reduce((s, x) => s + toPaise(x.approved_amount ?? x.calculated_amount), 0)),
    count: calcs.length,
  };
}

function calcOut(x: AllowanceCalcDoc): AllowanceCalculation {
  const { employee_id, ...rest } = x;
  return { ...rest, employee: ref(employee_id)! };
}

function validateRule(b: any) {
  const fe: Record<string, string> = {};
  if (!b.name || String(b.name).trim().length < 3) fe.name = 'Name is required.';
  if (!b.allowance_type) fe.allowance_type = 'Type is required.';
  if (!['fixed', 'per_unit', 'percent_of_basic'].includes(b.calculation_method)) fe.calculation_method = 'Choose a method.';
  if (b.calculation_method === 'percent_of_basic') {
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(String(b.rate ?? ''))) fe.rate = 'Enter a percentage.';
  } else if (!isMoney(String(b.rate ?? ''))) fe.rate = 'Enter an amount like 450.00';
  if (b.calculation_method === 'per_unit' && !b.unit_input) fe.unit_input = 'Choose the unit input.';
  if (b.cap && !isMoney(String(b.cap))) fe.cap = 'Enter an amount or leave blank.';
  if (!b.effective_from) fe.effective_from = 'Effective date is required.';
  if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
}

function lockedAllowanceThrough() {
  return P.allowancePeriods()
    .filter((p) => p.status === 'locked')
    .map((p) => p.period)
    .sort()
    .pop();
}

/* ------------------------------------------------------------------ */
/* Bank                                                                */
/* ------------------------------------------------------------------ */

function bankReqOut(r: BankReqDoc): BankChangeRequest {
  const e = empById(r.employee_id);
  const cur = P.bank().find((b) => b.employee_id === r.employee_id && b.verification_status === 'verified');
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z ]/g, '').replace(/\s+/g, ' ').trim();
  return {
    id: r.id,
    request_no: r.request_no,
    employee: ref(r.employee_id)!,
    account_holder_name: r.account_holder_name,
    bank_name: r.bank_name,
    account_number_masked: r.account_number_masked,
    ifsc: r.ifsc,
    account_type: r.account_type,
    proof: r.proof,
    current_masked: cur?.account_number_masked ?? null,
    status: r.status,
    reason: r.reason,
    requested_by_name: r.requested_by_name,
    requested_by_id: r.requested_by_id,
    requested_at: r.requested_at,
    verified_by_name: r.verified_by_name,
    verified_at: r.verified_at,
    name_match: !!e && norm(r.account_holder_name) === norm(e.full_name),
  };
}

function validateBank(b: any) {
  const fe: Record<string, string> = {};
  if (!b.account_holder_name || String(b.account_holder_name).trim().length < 3) fe.account_holder_name = 'Account holder name is required.';
  if (!b.bank_name || String(b.bank_name).trim().length < 3) fe.bank_name = 'Bank name is required.';
  const acct = String(b.account_number ?? '').replace(/\s/g, '');
  if (!/^\d{9,18}$/.test(acct)) fe.account_number = 'Account number must be 9–18 digits.';
  if (String(b.confirm_account_number ?? '').replace(/\s/g, '') !== acct) fe.confirm_account_number = 'Account numbers do not match.';
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(b.ifsc ?? '').toUpperCase())) fe.ifsc = 'IFSC must be 11 characters, e.g. HDFC0001234.';
  if (!['savings', 'current', 'salary'].includes(b.account_type)) fe.account_type = 'Choose account type.';
  if (!b.proof?.name) fe.proof = 'Upload a cancelled cheque or passbook page.';
  if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  return acct;
}

function createBankRequest(c: Ctx, empId: string, b: any) {
  const acct = validateBank(b);
  if (P.bankRequests().some((r) => r.employee_id === empId && r.status === 'pending_verification')) conflict('REQUEST_PENDING', 'A bank change request is already pending verification.');
  const doc: BankReqDoc = {
    id: newId('bcr'),
    request_no: `BCR-${String(42 + P.bankRequests().length).padStart(4, '0')}`,
    employee_id: empId,
    account_holder_name: String(b.account_holder_name).trim().toUpperCase(),
    bank_name: String(b.bank_name).trim(),
    account_number_masked: maskAccount(acct),
    account_token: `tok_${newId('acct')}`, // full number would be tokenised by the vault — never stored or logged here
    ifsc: String(b.ifsc).toUpperCase(),
    account_type: b.account_type,
    proof: fileMeta(b.proof),
    status: 'pending_verification',
    reason: null,
    requested_by_id: c.employee.id,
    requested_by_name: c.employee.full_name,
    requested_at: nowIso(),
    verified_by_name: null,
    verified_at: null,
  };
  P.bankRequests().unshift(doc);
  audit(c, 'bank.change_request', 'bank_details', doc.id, null, { employee_id: empId, account: doc.account_number_masked });
  notifyRole('payroll_officer', `Bank change request ${doc.request_no}`, `${empName(empId)} — verification needed`, '/payroll/bank-verification');
  return bankReqOut(doc);
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

export function registerFinanceHandlers() {
  /* ---------- Approval engine hooks ---------- */
  onApprovalDecision('reimbursement', (a, decision, comment, c) => {
    const x = P.claims().find((y) => y.id === a.entity_id);
    if (!x) return;
    if (decision === 'approved') {
      x.status = 'manager_approved';
      x.history.push(hist('manager_approved', c.employee.id, nowIso(), comment));
      notifyRole('payroll_officer', `Reimbursement ${x.claim_no} awaiting Finance review`, `${empName(x.employee_id)} · ₹${x.amount}`, '/payroll/reimbursements');
    } else {
      x.status = 'rejected';
      x.history.push(hist('rejected', c.employee.id, nowIso(), comment));
    }
  });

  onApprovalDecision('travel', (a, decision, comment, c) => {
    const t = P.travel().find((y) => y.id === a.entity_id);
    if (!t) return;
    if (decision === 'approved') {
      t.status = 'approved';
      t.approved_amount ??= t.estimated_cost;
      t.history.push(hist('approved', c.employee.id, nowIso(), comment ?? `Approved up to ₹${t.approved_amount}`));
    } else {
      t.status = 'rejected';
      t.history.push(hist('rejected', c.employee.id, nowIso(), comment));
    }
  });

  /* ---------- Loans ---------- */
  mock.get('/payroll/loans', (req) => {
    const c = ctx(req);
    c.require(['payroll.loans.manage', 'payroll.approve']);
    let items = P.loans().filter((l) => inScope(c, empById(l.employee_id)));
    if (req.query.status) items = items.filter((l) => l.status === req.query.status);
    if (req.query.employee_id) items = items.filter((l) => l.employee_id === req.query.employee_id);
    if (req.query.q) items = items.filter((l) => textMatch(req.query.q, l.loan_no, empName(l.employee_id)));
    return items.sort((a, b) => b.created_at.localeCompare(a.created_at)).map(loanOut);
  });

  mock.post('/payroll/loans', (req) => {
    const c = ctx(req);
    c.require('payroll.loans.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    const e = empById(b.employee_id);
    if (!e || !inScope(c, e)) fe.employee_id = 'Choose an employee.';
    else if (!['active', 'probation'].includes(e.status)) fe.employee_id = 'Loans can be issued only to active employees.';
    if (!isMoney(b.principal ?? '') || toPaise(b.principal) <= 0) fe.principal = 'Enter a principal like 50000.00';
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(String(b.interest_rate ?? '0'))) fe.interest_rate = 'Enter an annual rate (0 for interest-free).';
    const n = Number(b.tenure_months);
    if (!Number.isInteger(n) || n < 1 || n > 60) fe.tenure_months = 'Tenure must be 1–60 months.';
    if (!/^\d{4}-\d{2}$/.test(b.start_period ?? '')) fe.start_period = 'Choose the first recovery period.';
    else if (b.start_period < nextOpenPeriod()) fe.start_period = `First recovery must be ${periodLabel(nextOpenPeriod())} or later (earlier periods are already processed).`;
    if (!b.purpose || String(b.purpose).trim().length < 3) fe.purpose = 'Purpose is required.';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    if (P.loans().some((l) => l.employee_id === b.employee_id && ['requested', 'active', 'paused'].includes(l.status) && l.kind === b.kind)) conflict('LOAN_EXISTS', `${empName(b.employee_id)} already has an open ${b.kind}. Close or foreclose it first.`);
    const { emi, rows } = buildSchedule(fromPaise(toPaise(b.principal)), String(b.interest_rate ?? '0'), n, b.start_period);
    const doc: LoanDoc = {
      id: newId('loan'),
      loan_no: `LN-${String(P.loans().length + 1).padStart(4, '0')}`,
      employee_id: b.employee_id,
      kind: b.kind === 'advance' ? 'advance' : 'loan',
      purpose: String(b.purpose).trim(),
      principal: fromPaise(toPaise(b.principal)),
      interest_rate: String(b.interest_rate ?? '0'),
      tenure_months: n,
      emi,
      start_period: b.start_period,
      status: 'requested',
      schedule: rows,
      requested_by_id: c.employee.id,
      approved_by_id: null,
      approved_at: null,
      history: [byMe(c, 'requested')],
      created_at: nowIso(),
    };
    P.loans().unshift(doc);
    audit(c, 'loan.create', 'loan', doc.id, null, { principal: doc.principal });
    return loanOut(doc);
  });

  mock.post('/payroll/loans/:id/approve', (req) => {
    const c = ctx(req);
    c.require('payroll.approve');
    const l = getLoan(req.params.id!);
    if (l.status !== 'requested') conflict('INVALID_STATE', 'Only requested loans can be approved.');
    if (l.requested_by_id === c.employee.id) selfForbidden('Maker-checker: you raised this loan and cannot approve it.');
    if (l.employee_id === c.employee.id) selfForbidden('You cannot approve your own loan.');
    if (l.start_period < nextOpenPeriod()) rescheduleRemaining(l, nextOpenPeriod(), l.tenure_months);
    l.status = 'active';
    l.approved_by_id = c.employee.id;
    l.approved_at = nowIso();
    l.history.push(byMe(c, 'approved', req.body?.comment));
    notify(l.employee_id, `${l.kind === 'advance' ? 'Advance' : 'Loan'} ${l.loan_no} approved`, `EMI ₹${l.emi} from ${periodLabel(l.schedule[0]!.period)}.`, '/me/payslips');
    audit(c, 'loan.approve', 'loan', l.id);
    return loanOut(l);
  });

  mock.post('/payroll/loans/:id/reject', (req) => {
    const c = ctx(req);
    c.require('payroll.approve');
    const l = getLoan(req.params.id!);
    if (l.status !== 'requested') conflict('INVALID_STATE', 'Only requested loans can be rejected.');
    if (l.requested_by_id === c.employee.id) selfForbidden('Maker-checker: you raised this loan.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    l.status = 'rejected';
    l.history.push(byMe(c, 'rejected', reason));
    audit(c, 'loan.reject', 'loan', l.id, null, { reason });
    return loanOut(l);
  });

  mock.post('/payroll/loans/:id/pause', (req) => {
    const c = ctx(req);
    c.require('payroll.loans.manage');
    const l = getLoan(req.params.id!);
    if (l.status !== 'active') conflict('INVALID_STATE', 'Only active loans can be paused.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    l.status = 'paused';
    l.schedule.forEach((r) => {
      if (r.status === 'due' && !r.run_no) r.status = 'paused';
    });
    l.history.push(byMe(c, 'paused', reason));
    audit(c, 'loan.pause', 'loan', l.id, null, { reason });
    return loanOut(l);
  });

  mock.post('/payroll/loans/:id/resume', (req) => {
    const c = ctx(req);
    c.require('payroll.loans.manage');
    const l = getLoan(req.params.id!);
    if (l.status !== 'paused') conflict('INVALID_STATE', 'Only paused loans can be resumed.');
    l.schedule = l.schedule.map((r) => (r.status === 'paused' ? { ...r, status: 'due' } : r));
    rescheduleRemaining(l, nextOpenPeriod());
    l.status = 'active';
    l.history.push(byMe(c, 'resumed', `Revised schedule from ${periodLabel(nextOpenPeriod())}`));
    audit(c, 'loan.resume', 'loan', l.id);
    return loanOut(l);
  });

  mock.post('/payroll/loans/:id/revise', (req) => {
    const c = ctx(req);
    c.require('payroll.loans.manage');
    const l = getLoan(req.params.id!);
    if (!['active', 'requested'].includes(l.status)) conflict('INVALID_STATE', 'Only active or requested loans can be revised.');
    const n = Number(req.body?.tenure_months);
    if (!Number.isInteger(n) || n < 1 || n > 60) badRequest('Remaining tenure must be 1–60 months.', { tenure_months: 'Invalid' });
    const before = { emi: l.emi, rows: l.schedule.length };
    rescheduleRemaining(l, l.status === 'requested' ? l.start_period : nextOpenPeriod(), n);
    l.history.push(byMe(c, 'revised', `Remaining tenure ${n} months, EMI ₹${l.emi}`));
    audit(c, 'loan.revise', 'loan', l.id, before, { emi: l.emi });
    return loanOut(l);
  });

  const foreclose = (req: Parameters<Parameters<typeof mock.post>[1]>[0]) => {
    const c = ctx(req);
    c.require('payroll.loans.manage');
    const l = getLoan(req.params.id!);
    if (!['active', 'paused'].includes(l.status)) conflict('INVALID_STATE', 'Only active or paused loans can be foreclosed.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    const out = loanOut(l).outstanding;
    l.schedule.forEach((r) => {
      if (r.status !== 'recovered' && !r.run_no) r.status = 'skipped';
    });
    l.status = 'foreclosed';
    l.history.push(byMe(c, 'foreclosed', `Settled outstanding ₹${out} — ${reason}`));
    notify(l.employee_id, `Loan ${l.loan_no} closed`, `Foreclosed with settlement of ₹${out}.`, '/me/payslips');
    audit(c, 'loan.foreclose', 'loan', l.id, null, { outstanding: out });
    return loanOut(l);
  };
  mock.post('/loans/:id/foreclose', foreclose);
  mock.post('/payroll/loans/:id/foreclose', foreclose);

  /* ---------- Full & final ---------- */
  const fnfOut = (empId: string, f?: FnfDoc): FnfSettlement => {
    const e = empById(empId)!;
    return {
      id: f?.id ?? `fnf_${empId}`,
      employee: { ...ref(empId)!, date_of_joining: e.date_of_joining, status: e.status },
      last_working_day: f?.last_working_day ?? '',
      status: f?.status ?? 'not_started',
      lines: f?.lines ?? [],
      total_dues: f?.total_dues ?? '0.00',
      total_recoveries: f?.total_recoveries ?? '0.00',
      net_payable: f?.net_payable ?? '0.00',
      recovery_capped: f?.recovery_capped ?? false,
      computed_by: ref(f?.computed_by_id),
      computed_at: f?.computed_at ?? null,
      approved_by: ref(f?.approved_by_id),
      approved_at: f?.approved_at ?? null,
      paid_reference: f?.paid_reference ?? null,
      paid_at: f?.paid_at ?? null,
      notes: f?.notes ?? [],
    };
  };

  mock.get('/fnf', (req) => {
    const c = ctx(req);
    c.require('payroll.fnf');
    const ids = new Set([...col.employees().filter((e) => ['notice', 'exited'].includes(e.status)).map((e) => e.id), ...P.fnf().map((f) => f.employee_id)]);
    return Array.from(ids)
      .filter((id) => inScope(c, empById(id)))
      .map((id) => fnfOut(id, P.fnf().find((f) => f.employee_id === id)));
  });

  mock.get('/fnf/:employeeId', (req) => {
    const c = ctx(req);
    c.require('payroll.fnf');
    const e = empById(req.params.employeeId);
    if (!e || !inScope(c, e)) notFound('Employee');
    return fnfOut(e.id, P.fnf().find((f) => f.employee_id === e.id));
  });

  mock.post('/fnf/:employeeId/compute', (req) => {
    const c = ctx(req);
    c.require('payroll.fnf');
    const e = empById(req.params.employeeId);
    if (!e || !inScope(c, e)) notFound('Employee');
    if (!['notice', 'exited'].includes(e.status)) conflict('NOT_SEPARATED', 'F&F applies only to employees serving notice or separated.');
    const existing = P.fnf().find((f) => f.employee_id === e.id);
    if (existing && existing.status !== 'computed') conflict('RUN_LOCKED', 'Settlement is already approved — it cannot be recomputed.');
    const lwd = req.body?.last_working_day ?? existing?.last_working_day;
    if (!lwd || !/^\d{4}-\d{2}-\d{2}$/.test(lwd)) badRequest('Last working day is required.', { last_working_day: 'Required' });
    const doc = computeFnf(e.id, lwd, c.employee.id, nowIso());
    const all = P.fnf();
    if (existing) all.splice(all.indexOf(existing), 1, doc);
    else all.unshift(doc);
    audit(c, 'fnf.compute', 'fnf', doc.id);
    return fnfOut(e.id, doc);
  });

  mock.post('/fnf/:employeeId/approve', (req) => {
    const c = ctx(req);
    c.require('payroll.approve');
    const f = P.fnf().find((x) => x.employee_id === req.params.employeeId);
    if (!f) notFound('Settlement');
    if (f.status !== 'computed') conflict('INVALID_STATE', 'Only computed settlements can be approved.');
    if (f.computed_by_id === c.employee.id) selfForbidden('Maker-checker: you computed this settlement.');
    f.status = 'approved';
    f.approved_by_id = c.employee.id;
    f.approved_at = nowIso();
    audit(c, 'fnf.approve', 'fnf', f.id);
    return fnfOut(f.employee_id, f);
  });

  mock.post('/fnf/:employeeId/mark-paid', (req) => {
    const c = ctx(req);
    c.require('payroll.disburse');
    const f = P.fnf().find((x) => x.employee_id === req.params.employeeId);
    if (!f) notFound('Settlement');
    if (f.status !== 'approved') conflict('INVALID_STATE', 'Settlement must be approved before payment.');
    const refNo = String(req.body?.payment_reference ?? '').trim();
    if (refNo.length < 4) badRequest('Payment reference is required.', { payment_reference: 'Required' });
    f.status = 'paid';
    f.paid_reference = refNo;
    f.paid_at = nowIso();
    notify(f.employee_id, 'Full & final settlement paid', `Net ₹${f.net_payable}. Ref ${refNo}.`);
    audit(c, 'fnf.settled', 'fnf', f.id, null, { reference: refNo });
    return fnfOut(f.employee_id, f);
  });

  /* ---------- Reimbursements ---------- */
  mock.post('/reimbursements/check-duplicate', (req) => {
    const c = ctx(req);
    const b = req.body ?? {};
    if (!b.expense_date || !b.category || !isMoney(b.amount ?? '')) return { duplicates: [] };
    return {
      duplicates: findDuplicates(c.employee.id, b.expense_date, b.category, b.amount, b.exclude_id).map((x) => ({ id: x.id, claim_no: x.claim_no, expense_date: x.expense_date, amount: x.amount, category: x.category, status: x.status })),
    };
  });

  mock.post('/reimbursements', (req) => {
    const c = ctx(req);
    c.require('self.reimbursement.create');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.expense_date || !/^\d{4}-\d{2}-\d{2}$/.test(b.expense_date)) fe.expense_date = 'Expense date is required.';
    else if (b.expense_date > TODAY()) fe.expense_date = 'Expense date cannot be in the future.';
    if (!b.category) fe.category = 'Choose a category.';
    if (!isMoney(b.amount ?? '') || toPaise(b.amount) <= 0) fe.amount = 'Enter an amount like 1250.00';
    if (!b.purpose || String(b.purpose).trim().length < 5) fe.purpose = 'Describe the business purpose (min 5 characters).';
    if (!b.receipt?.name) fe.receipt = 'Upload the receipt.';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const dups = findDuplicates(c.employee.id, b.expense_date, b.category, b.amount);
    const seq = 1000 + P.claims().length + 3;
    const x: ClaimDoc = {
      id: newId('clm'),
      claim_no: `RMB-${seq}`,
      employee_id: c.employee.id,
      expense_date: b.expense_date,
      category: b.category,
      purpose: String(b.purpose).trim(),
      amount: fromPaise(toPaise(b.amount)),
      approved_amount: null,
      currency: 'INR',
      cost_center: b.cost_center || c.employee.department_id.replace('dep_', 'CC-').toUpperCase(),
      receipt: fileMeta(b.receipt),
      status: 'draft',
      duplicate_of: dups.map((d) => d.claim_no),
      approval_id: null,
      manager_id: null,
      clarification_question: null,
      clarification_response: null,
      finance_note: null,
      payout_mode: null,
      payout_run_id: null,
      payment: null,
      history: [byMe(c, 'created')],
      created_at: nowIso(),
    };
    P.claims().unshift(x);
    if (b.submit !== false) submitClaim(c, x);
    audit(c, 'reimbursement.create', 'reimbursement', x.id, null, { amount: x.amount, duplicate_of: x.duplicate_of });
    return claimOut(c, x);
  });

  mock.get('/reimbursements/mine', (req) => {
    const c = ctx(req);
    let items = P.claims().filter((x) => x.employee_id === c.employee.id);
    if (req.query.status) items = items.filter((x) => x.status === req.query.status);
    return items.map((x) => claimOut(c, x));
  });

  mock.get('/reimbursements', (req) => {
    const c = ctx(req);
    const queue = req.query.queue ?? 'finance';
    let items: ClaimDoc[];
    if (queue === 'manager') {
      c.require('approvals.decide');
      items = P.claims().filter((x) => {
        const a = x.approval_id ? col.approvals().find((ap) => ap.id === x.approval_id) : undefined;
        return x.status === 'submitted' && !!a && canDecide(c, a);
      });
    } else {
      c.require(['reimbursement.review', 'reimbursement.pay']);
      items = P.claims().filter((x) => inScope(c, empById(x.employee_id)));
      if (queue === 'finance') items = items.filter((x) => x.status === 'manager_approved' || x.status === 'clarification');
      else if (queue === 'payable') items = items.filter((x) => ['approved', 'partially_approved'].includes(x.status));
      else if (queue === 'paid') items = items.filter((x) => x.status === 'paid');
      else items = items.filter((x) => x.status !== 'draft');
    }
    if (req.query.q) items = items.filter((x) => textMatch(req.query.q, x.claim_no, empName(x.employee_id), x.purpose, x.category));
    if (req.query.category) items = items.filter((x) => x.category === req.query.category);
    const page = paginate(items, req.query);
    return { ...page, items: page.items.map((x) => claimOut(c, x)) };
  });

  mock.get('/reimbursements/:id', (req) => {
    const c = ctx(req);
    const x = getClaim(req.params.id!);
    const a = x.approval_id ? col.approvals().find((ap) => ap.id === x.approval_id) : undefined;
    const allowed = x.employee_id === c.employee.id || (c.can(['reimbursement.review', 'reimbursement.pay']) && inScope(c, empById(x.employee_id))) || (!!a && (canDecide(c, a) || a.decided_by === c.employee.id));
    if (!allowed) throw new MockError(403, 'FORBIDDEN', 'You cannot view this claim.');
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/submit', (req) => {
    const c = ctx(req);
    const x = getClaim(req.params.id!);
    if (x.employee_id !== c.employee.id) forbidden();
    if (x.status !== 'draft') conflict('INVALID_STATE', 'Only drafts can be submitted.');
    submitClaim(c, x);
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/approve', (req) => {
    const c = ctx(req);
    c.require('reimbursement.review');
    const x = getClaim(req.params.id!);
    if (x.employee_id === c.employee.id) selfForbidden('You cannot approve your own claim.');
    if (x.status !== 'manager_approved') conflict('INVALID_STATE', 'Claim is not awaiting Finance review.');
    const b = req.body ?? {};
    const amt = b.approved_amount ?? x.amount;
    if (!isMoney(amt) || toPaise(amt) <= 0) badRequest('Enter the approved amount.', { approved_amount: 'Invalid amount' });
    if (cmpMoney(amt, x.amount) > 0) badRequest('Approved amount cannot exceed the claimed amount.', { approved_amount: 'Exceeds claimed' });
    const partial = cmpMoney(amt, x.amount) < 0;
    if (partial && String(b.note ?? '').trim().length < 3) badRequest('Explain the partial approval.', { note: 'Required for partial approval' });
    if (x.duplicate_of.length && !b.acknowledge_duplicate) conflict('DUPLICATE_CLAIM', `Possible duplicate of ${x.duplicate_of.join(', ')}. Confirm it is not a duplicate to approve.`);
    x.approved_amount = fromPaise(toPaise(amt));
    x.status = partial ? 'partially_approved' : 'approved';
    x.finance_note = b.note ?? null;
    x.history.push(byMe(c, x.status, b.note ?? (x.duplicate_of.length ? 'Duplicate check acknowledged' : null)));
    notify(x.employee_id, `Reimbursement ${x.claim_no} ${partial ? 'partially approved' : 'approved'}`, `Approved ₹${x.approved_amount} of ₹${x.amount}.`, '/me/reimbursements');
    audit(c, `reimbursement.${x.status}`, 'reimbursement', x.id, null, { approved_amount: x.approved_amount });
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/reject', (req) => {
    const c = ctx(req);
    c.require('reimbursement.review');
    const x = getClaim(req.params.id!);
    if (x.employee_id === c.employee.id) selfForbidden('You cannot decide your own claim.');
    if (!['manager_approved', 'clarification'].includes(x.status)) conflict('INVALID_STATE', 'Claim is not awaiting Finance review.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    x.status = 'rejected';
    x.finance_note = reason;
    x.history.push(byMe(c, 'rejected', reason));
    notify(x.employee_id, `Reimbursement ${x.claim_no} rejected`, reason, '/me/reimbursements');
    audit(c, 'reimbursement.rejected', 'reimbursement', x.id, null, { reason });
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/clarify', (req) => {
    const c = ctx(req);
    c.require('reimbursement.review');
    const x = getClaim(req.params.id!);
    if (x.employee_id === c.employee.id) selfForbidden('You cannot review your own claim.');
    if (x.status !== 'manager_approved') conflict('INVALID_STATE', 'Clarification can be requested during Finance review.');
    const q = String(req.body?.question ?? '').trim();
    if (q.length < 5) badRequest('Enter your question.', { question: 'Required' });
    x.status = 'clarification';
    x.clarification_question = q;
    x.clarification_response = null;
    x.history.push(byMe(c, 'clarification_requested', q));
    notify(x.employee_id, `Clarification needed — ${x.claim_no}`, q, '/me/reimbursements');
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/respond', (req) => {
    const c = ctx(req);
    const x = getClaim(req.params.id!);
    if (x.employee_id !== c.employee.id) forbidden();
    if (x.status !== 'clarification') conflict('INVALID_STATE', 'No clarification is pending.');
    const r = String(req.body?.response ?? '').trim();
    if (r.length < 3) badRequest('Enter your response.', { response: 'Required' });
    if (req.body?.receipt) x.receipt = fileMeta(req.body.receipt);
    x.clarification_response = r;
    x.status = 'manager_approved';
    x.history.push(byMe(c, 'clarification_responded', r));
    notifyRole('payroll_officer', `Clarification received — ${x.claim_no}`, r, '/payroll/reimbursements');
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/cancel', (req) => {
    const c = ctx(req);
    const x = getClaim(req.params.id!);
    if (x.employee_id !== c.employee.id) forbidden();
    if (!['draft', 'submitted', 'clarification'].includes(x.status)) conflict('INVALID_STATE', 'This claim can no longer be withdrawn.');
    x.status = 'cancelled';
    cancelApprovalsFor('reimbursement', x.id);
    x.history.push(byMe(c, 'withdrawn'));
    return claimOut(c, x);
  });

  mock.post('/reimbursements/:id/mark-paid', (req) => markClaimPaid(ctx(req), getClaim(req.params.id!), req.body));
  mock.post('/payroll/reimbursements/:claimId/pay', (req) => markClaimPaid(ctx(req), getClaim(req.params.claimId!), req.body));

  mock.post('/reimbursements/:id/queue-payroll', (req) => {
    const c = ctx(req);
    c.require('reimbursement.pay');
    const x = getClaim(req.params.id!);
    if (x.employee_id === c.employee.id) selfForbidden('You cannot pay your own claim.');
    if (!['approved', 'partially_approved'].includes(x.status)) conflict('INVALID_STATE', 'Only approved claims can be queued for payroll.');
    x.payout_mode = req.body?.undo ? null : 'payroll';
    x.history.push(byMe(c, req.body?.undo ? 'payroll_queue_removed' : 'queued_for_payroll', req.body?.undo ? null : `Will be paid with ${periodLabel(nextOpenPeriod())} salary`));
    audit(c, 'reimbursement.queue_payroll', 'reimbursement', x.id);
    return claimOut(c, x);
  });

  /* ---------- Travel ---------- */
  mock.get('/travel-allowance/estimate', (req) => {
    const c = ctx(req);
    const { departure_at, return_at } = req.query;
    if (!departure_at || !return_at || return_at < departure_at) badRequest('Enter valid travel dates.');
    const empId = req.query.employee_id && c.can('travel.settle') ? req.query.employee_id : c.employee.id;
    return perDiemFor(empId, departure_at, return_at);
  });

  mock.post('/travel-requests', (req) => {
    const c = ctx(req);
    c.require('self.travel.create');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.purpose || String(b.purpose).trim().length < 5) fe.purpose = 'Describe the purpose (min 5 characters).';
    if (!b.origin) fe.origin = 'Origin is required.';
    if (!b.destination) fe.destination = 'Destination is required.';
    if (b.origin && b.destination && String(b.origin).trim().toLowerCase() === String(b.destination).trim().toLowerCase()) fe.destination = 'Destination must differ from origin.';
    if (!b.departure_at) fe.departure_at = 'Departure date is required.';
    else if (b.departure_at < TODAY()) fe.departure_at = 'Departure cannot be in the past.';
    if (!b.return_at) fe.return_at = 'Return date is required.';
    else if (b.departure_at && b.return_at < b.departure_at) fe.return_at = 'Return must be on or after departure.';
    if (!b.mode) fe.mode = 'Choose a mode.';
    if (!isMoney(b.estimated_cost ?? '') || toPaise(b.estimated_cost) <= 0) fe.estimated_cost = 'Enter the estimated cost.';
    if (!b.cost_center) fe.cost_center = 'Cost centre is required.';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const overlap = P.travel().find((t) => t.employee_id === c.employee.id && !['rejected', 'cancelled'].includes(t.status) && t.departure_at <= b.return_at && t.return_at >= b.departure_at);
    if (overlap) conflict('DUPLICATE_TRAVEL', `You already have ${overlap.travel_no} overlapping these dates.`);
    const est = perDiemFor(c.employee.id, b.departure_at, b.return_at);
    const approver = approverFor(c.employee.id);
    const t: TravelDoc = {
      id: newId('trv'),
      travel_no: `TRV-${2000 + P.travel().length + 1}`,
      employee_id: c.employee.id,
      purpose: String(b.purpose).trim(),
      origin: String(b.origin).trim(),
      destination: String(b.destination).trim(),
      departure_at: b.departure_at,
      return_at: b.return_at,
      mode: b.mode,
      estimated_cost: fromPaise(toPaise(b.estimated_cost)),
      approved_amount: null,
      allowance_estimate: est.per_diem_total,
      cost_center: b.cost_center,
      status: 'submitted',
      approval_id: null,
      approver_id: approver,
      expenses: [],
      settlement: null,
      history: [byMe(c, 'submitted')],
      created_at: nowIso(),
    };
    const a = createApproval({
      entity_type: 'travel',
      entity_id: t.id,
      module: 'payroll',
      title: `Travel ${t.travel_no} — ${t.origin} → ${t.destination}`,
      summary: `${c.employee.full_name} · ${t.departure_at} to ${t.return_at} · est. ₹${t.estimated_cost}`,
      link: '/payroll/travel',
      requester_id: c.employee.id,
      approver_id: approver,
      approver_role: approver ? null : 'hr_manager',
      meta: { estimated_cost: t.estimated_cost },
    });
    t.approval_id = a.id;
    P.travel().unshift(t);
    audit(c, 'travel.create', 'travel_request', t.id);
    return travelOut(c, t);
  });

  mock.get('/travel-requests/mine', (req) => {
    const c = ctx(req);
    return P.travel()
      .filter((t) => t.employee_id === c.employee.id)
      .map((t) => travelOut(c, t));
  });

  mock.get('/travel-requests', (req) => {
    const c = ctx(req);
    const queue = req.query.queue ?? 'settlement';
    let items: TravelDoc[];
    if (queue === 'approval') {
      c.require('approvals.decide');
      items = P.travel().filter((t) => {
        const a = t.approval_id ? col.approvals().find((ap) => ap.id === t.approval_id) : undefined;
        return t.status === 'submitted' && !!a && canDecide(c, a);
      });
    } else {
      c.require('travel.settle');
      items = P.travel().filter((t) => inScope(c, empById(t.employee_id)));
      if (queue === 'settlement') items = items.filter((t) => t.status === 'expenses_submitted');
      else if (queue === 'active') items = items.filter((t) => ['submitted', 'approved'].includes(t.status));
      else if (queue === 'settled') items = items.filter((t) => t.status === 'settled');
    }
    if (req.query.q) items = items.filter((t) => textMatch(req.query.q, t.travel_no, empName(t.employee_id), t.destination, t.purpose));
    const page = paginate(items, req.query);
    return { ...page, items: page.items.map((t) => travelOut(c, t)) };
  });

  mock.get('/travel-requests/:id', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    const a = t.approval_id ? col.approvals().find((ap) => ap.id === t.approval_id) : undefined;
    const allowed = t.employee_id === c.employee.id || (c.can('travel.settle') && inScope(c, empById(t.employee_id))) || (!!a && (canDecide(c, a) || a.decided_by === c.employee.id));
    if (!allowed) throw new MockError(403, 'FORBIDDEN', 'You cannot view this travel request.');
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/approve', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    if (t.status !== 'submitted' || !t.approval_id) conflict('INVALID_STATE', 'Request is not awaiting approval.');
    const amt = req.body?.approved_amount ?? t.estimated_cost;
    if (!isMoney(amt) || toPaise(amt) <= 0) badRequest('Enter the approved amount.', { approved_amount: 'Invalid' });
    if (cmpMoney(amt, t.estimated_cost) > 0) badRequest('Approved amount cannot exceed the estimate — ask the employee to revise.', { approved_amount: 'Exceeds estimate' });
    const prev = t.approved_amount;
    t.approved_amount = fromPaise(toPaise(amt));
    try {
      decideApproval(c, t.approval_id, 'approved', req.body?.comment || `Approved up to ₹${t.approved_amount}`);
    } catch (e) {
      t.approved_amount = prev;
      throw e;
    }
    notify(t.employee_id, `Travel ${t.travel_no} approved`, `Approved up to ₹${t.approved_amount}. Record actual expenses after the trip.`, `/me/travel/${t.id}`);
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/reject', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    if (t.status !== 'submitted' || !t.approval_id) conflict('INVALID_STATE', 'Request is not awaiting approval.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    decideApproval(c, t.approval_id, 'rejected', reason);
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/cancel', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    if (t.employee_id !== c.employee.id) forbidden();
    if (!['submitted', 'approved'].includes(t.status) || t.expenses.length) conflict('INVALID_STATE', 'This request can no longer be cancelled.');
    t.status = 'cancelled';
    cancelApprovalsFor('travel', t.id);
    t.history.push(byMe(c, 'cancelled', req.body?.reason));
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/expenses', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    if (t.employee_id !== c.employee.id) forbidden();
    if (t.status !== 'approved') conflict('INVALID_STATE', 'Expenses can be recorded only for approved trips (before submission).');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.expense_type) fe.expense_type = 'Choose a type.';
    if (!isMoney(b.amount ?? '') || toPaise(b.amount) <= 0) fe.amount = 'Enter an amount.';
    if (!b.expense_date) fe.expense_date = 'Date is required.';
    else {
      const lo = t.departure_at;
      const hi = t.return_at;
      if (b.expense_date < addDays(lo, -1) || b.expense_date > addDays(hi, 1)) fe.expense_date = `Expense date must fall within the trip (${lo} to ${hi}, ±1 day).`;
    }
    if (!b.receipt?.name) fe.receipt = 'Upload the receipt or bill.';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    if (t.expenses.some((e) => e.expense_type === b.expense_type && e.expense_date === b.expense_date && cmpMoney(e.amount, b.amount) === 0)) conflict('DUPLICATE_EXPENSE', 'An identical expense (type, date, amount) is already recorded.');
    t.expenses.push({ id: newId('exp'), expense_type: b.expense_type, amount: fromPaise(toPaise(b.amount)), currency: 'INR', expense_date: b.expense_date, description: String(b.description ?? '').trim(), receipt: fileMeta(b.receipt) });
    return travelOut(c, t);
  });

  mock.delete('/travel-requests/:id/expenses/:expId', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    if (t.employee_id !== c.employee.id) forbidden();
    if (t.status !== 'approved') conflict('INVALID_STATE', 'Submitted expenses cannot be changed.');
    t.expenses = t.expenses.filter((e) => e.id !== req.params.expId);
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/submit-expenses', (req) => {
    const c = ctx(req);
    const t = getTravel(req.params.id!);
    if (t.employee_id !== c.employee.id) forbidden();
    if (t.status !== 'approved') conflict('INVALID_STATE', 'Only approved trips can submit expenses.');
    if (!t.expenses.length) badRequest('Add at least one expense before submitting.');
    if (t.return_at > TODAY()) conflict('TRIP_NOT_COMPLETED', 'Submit actual expenses after the return date.');
    t.status = 'expenses_submitted';
    t.history.push(byMe(c, 'expenses_submitted', `Actuals ₹${travelOut(c, t).actual_total}`));
    notifyRole('payroll_officer', `Travel ${t.travel_no} ready for settlement`, `${c.employee.full_name} · actuals ₹${travelOut(c, t).actual_total}`, '/payroll/travel');
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/settle', (req) => {
    const c = ctx(req);
    c.require('travel.settle');
    const t = getTravel(req.params.id!);
    if (t.employee_id === c.employee.id) selfForbidden('You cannot settle your own travel claim.');
    if (t.status !== 'expenses_submitted') conflict('INVALID_STATE', 'Only trips with submitted expenses can be settled.');
    const b = req.body ?? {};
    const out = travelOut(c, t);
    const max = fromPaise(toPaise(out.actual_total) + toPaise(t.allowance_estimate ?? '0'));
    if (!isMoney(b.settled_amount ?? '') || toPaise(b.settled_amount) < 0) badRequest('Enter the settlement amount.', { settled_amount: 'Invalid' });
    if (cmpMoney(b.settled_amount, max) > 0) badRequest(`Settlement cannot exceed actuals + per diem (₹${max}).`, { settled_amount: 'Too high' });
    if (cmpMoney(b.settled_amount, t.approved_amount ?? '0') > 0 && String(b.note ?? '').trim().length < 3) badRequest('Settlement exceeds the approved amount — add a justification note.', { note: 'Required' });
    if (String(b.payment_reference ?? '').trim().length < 4) badRequest('Payment reference is required.', { payment_reference: 'Required' });
    if (!b.payment_date) badRequest('Payment date is required.', { payment_date: 'Required' });
    t.status = 'settled';
    t.settlement = { amount: fromPaise(toPaise(b.settled_amount)), payment_reference: String(b.payment_reference).trim(), payment_date: b.payment_date, settled_by_name: c.employee.full_name, settled_at: nowIso(), note: b.note ?? null };
    t.history.push(byMe(c, 'settled', `₹${t.settlement.amount} · ${t.settlement.payment_reference}`));
    notify(t.employee_id, `Travel ${t.travel_no} settled`, `₹${t.settlement.amount} paid. Ref ${t.settlement.payment_reference}.`, `/me/travel/${t.id}`);
    audit(c, 'travel.settled', 'travel_request', t.id, null, { amount: t.settlement.amount });
    return travelOut(c, t);
  });

  mock.post('/travel-requests/:id/return', (req) => {
    const c = ctx(req);
    c.require('travel.settle');
    const t = getTravel(req.params.id!);
    if (t.status !== 'expenses_submitted') conflict('INVALID_STATE', 'Only submitted expenses can be returned.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    t.status = 'approved';
    t.history.push(byMe(c, 'returned_for_correction', reason));
    notify(t.employee_id, `Travel ${t.travel_no} — expenses returned`, reason, `/me/travel/${t.id}`);
    return travelOut(c, t);
  });

  /* ---------- Allowance rules & calculations ---------- */
  mock.get('/allowance-rules', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.view']);
    const t = TODAY();
    return [...P.allowanceRules()]
      .map((r) => (r.status === 'active' && r.effective_to && r.effective_to < t ? { ...r, status: 'superseded' as const } : r))
      .sort((a, b) => a.rule_code.localeCompare(b.rule_code) || b.version - a.version);
  });

  mock.post('/allowance-rules', (req) => {
    const c = ctx(req);
    c.require('allowance.manage');
    const b = req.body ?? {};
    validateRule(b);
    if (!/^ALW-[A-Z0-9-]{2,20}$/.test(b.rule_code ?? '')) badRequest('Rule code must look like ALW-XXXX.', { rule_code: 'Invalid' });
    if (P.allowanceRules().some((r) => r.rule_code === b.rule_code)) conflict('DUPLICATE_RULE', 'Rule code exists — create a new version instead.');
    const doc: AllowanceRule = {
      id: newId('alr'),
      rule_code: b.rule_code,
      name: String(b.name).trim(),
      allowance_type: b.allowance_type,
      eligibility: { grade_ids: b.eligibility?.grade_ids ?? [], department_types: b.eligibility?.department_types ?? [], facility_ids: b.eligibility?.facility_ids ?? [], employment_types: b.eligibility?.employment_types ?? [] },
      calculation_method: b.calculation_method,
      unit_input: b.calculation_method === 'per_unit' ? b.unit_input : null,
      rate: b.calculation_method === 'percent_of_basic' ? String(b.rate) : fromPaise(toPaise(b.rate)),
      cap: b.cap ? fromPaise(toPaise(b.cap)) : null,
      frequency: b.frequency === 'per_event' ? 'per_event' : 'monthly',
      effective_from: b.effective_from,
      effective_to: null,
      version: 1,
      status: 'draft',
      placeholder: b.placeholder !== false,
      created_by_name: c.employee.full_name,
      created_at: nowIso(),
    };
    P.allowanceRules().push(doc);
    audit(c, 'allowance.rule.create', 'allowance_rule', doc.id, null, doc);
    return doc;
  });

  mock.post('/allowance-rules/:id/versions', (req) => {
    const c = ctx(req);
    c.require('allowance.manage');
    const base = P.allowanceRules().find((r) => r.id === req.params.id);
    if (!base) notFound('Rule');
    if (P.allowanceRules().some((r) => r.rule_code === base.rule_code && r.status === 'draft')) conflict('DRAFT_EXISTS', 'A draft version already exists for this rule — edit or activate it.');
    const b = { ...base, ...(req.body ?? {}) };
    validateRule(b);
    const version = Math.max(...P.allowanceRules().filter((r) => r.rule_code === base.rule_code).map((r) => r.version)) + 1;
    const doc: AllowanceRule = {
      ...base,
      id: newId('alr'),
      name: String(b.name).trim(),
      eligibility: b.eligibility,
      calculation_method: b.calculation_method,
      unit_input: b.calculation_method === 'per_unit' ? b.unit_input : null,
      rate: b.calculation_method === 'percent_of_basic' ? String(b.rate) : fromPaise(toPaise(b.rate)),
      cap: b.cap ? fromPaise(toPaise(b.cap)) : null,
      frequency: b.frequency,
      effective_from: b.effective_from,
      effective_to: null,
      version,
      status: 'draft',
      placeholder: b.placeholder !== false,
      created_by_name: c.employee.full_name,
      created_at: nowIso(),
    };
    P.allowanceRules().push(doc);
    audit(c, 'allowance.rule.version', 'allowance_rule', doc.id, { version: base.version }, { version });
    return doc;
  });

  mock.patch('/allowance-rules/:id', (req) => {
    const c = ctx(req);
    c.require('allowance.manage');
    const r = P.allowanceRules().find((x) => x.id === req.params.id);
    if (!r) notFound('Rule');
    if (r.status !== 'draft') conflict('RULE_IMMUTABLE', 'Active or superseded versions are immutable — create a new version.');
    const b = { ...r, ...(req.body ?? {}) };
    validateRule(b);
    const before = { ...r };
    Object.assign(r, {
      name: String(b.name).trim(),
      eligibility: b.eligibility,
      calculation_method: b.calculation_method,
      unit_input: b.calculation_method === 'per_unit' ? b.unit_input : null,
      rate: b.calculation_method === 'percent_of_basic' ? String(b.rate) : fromPaise(toPaise(b.rate)),
      cap: b.cap ? fromPaise(toPaise(b.cap)) : null,
      frequency: b.frequency,
      effective_from: b.effective_from,
      placeholder: b.placeholder !== false,
    });
    audit(c, 'allowance.rule.update', 'allowance_rule', r.id, before, r);
    return r;
  });

  mock.post('/allowance-rules/:id/activate', (req) => {
    const c = ctx(req);
    c.require('allowance.manage');
    const r = P.allowanceRules().find((x) => x.id === req.params.id);
    if (!r) notFound('Rule');
    if (r.status !== 'draft') conflict('INVALID_STATE', 'Only draft versions can be activated.');
    const locked = lockedAllowanceThrough();
    if (locked && r.effective_from <= periodEnd(locked)) conflict('PERIOD_LOCKED', `Effective date falls in the locked ${periodLabel(locked)} period. Use a later date; past periods change only through reversal.`);
    P.allowanceRules()
      .filter((x) => x.rule_code === r.rule_code && x.status === 'active' && !x.effective_to)
      .forEach((x) => {
        const d = new Date(`${r.effective_from}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() - 1);
        x.effective_to = d.toISOString().slice(0, 10);
        if (r.effective_from <= TODAY()) x.status = 'superseded';
      });
    r.status = 'active';
    audit(c, 'allowance.rule.activate', 'allowance_rule', r.id);
    return r;
  });

  mock.post('/allowance-calculations/preview', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.view']);
    const b = req.body ?? {};
    const rule = P.allowanceRules().find((r) => r.id === b.rule_id);
    if (!rule) badRequest('Choose a rule.', { rule_id: 'Required' });
    const e = empById(b.employee_id);
    if (!e || !inScope(c, e)) badRequest('Choose an employee.', { employee_id: 'Required' });
    const period = /^\d{4}-\d{2}$/.test(b.period ?? '') ? b.period : TODAY().slice(0, 7);
    const units = b.units !== undefined && b.units !== '' && b.units !== null ? Number(b.units) : undefined;
    if (units !== undefined && (!Number.isFinite(units) || units < 0)) badRequest('Units must be zero or more.', { units: 'Invalid' });
    const eligible = ruleEligible(rule, e.id);
    const r = calcAllowance(rule, e.id, period, units);
    return { employee: ref(e.id), rule_code: rule.rule_code, rule_version: rule.version, input_snapshot: r.snapshot, calculated_amount: eligible ? r.amount : '0.00', explanation: eligible ? r.explanation : 'Not eligible under this rule version (grade/department/facility).', eligible };
  });

  mock.get('/allowance-calculations/periods', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.view']);
    const periods = new Set([...P.allowancePeriods().map((p) => p.period), TODAY().slice(0, 7)]);
    return Array.from(periods)
      .sort()
      .reverse()
      .map((p) => periodOut(P.allowancePeriods().find((x) => x.period === p), p));
  });

  mock.get('/allowance-calculations', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.view']);
    const period = req.query.period ?? TODAY().slice(0, 7);
    let items = P.allowanceCalcs().filter((x) => x.period === period && inScope(c, empById(x.employee_id)));
    if (req.query.rule_code) items = items.filter((x) => x.rule_code === req.query.rule_code);
    if (req.query.q) items = items.filter((x) => textMatch(req.query.q, empName(x.employee_id)));
    return { period: periodOut(P.allowancePeriods().find((p) => p.period === period), period), items: items.map(calcOut) };
  });

  mock.post('/allowance-calculations/run', (req) => {
    const c = ctx(req);
    c.require('allowance.manage');
    const period = req.body?.period;
    if (!/^\d{4}-\d{2}$/.test(period ?? '')) badRequest('Choose a period.', { period: 'Required' });
    const all = P.allowancePeriods();
    let p = all.find((x) => x.period === period);
    if (p?.status === 'locked') conflict('PERIOD_LOCKED', `${periodLabel(period)} is locked. Changes require a reversal entry in an open period.`);
    if (p?.status === 'approved') conflict('INVALID_STATE', `${periodLabel(period)} is approved — lock it or reopen via the checker.`);
    runAllowancePeriod(period);
    if (!p) {
      p = { id: period, period, status: 'calculated', run_by_id: null, run_by_name: null, run_at: null, approved_by_name: null, approved_at: null, locked_by_name: null, locked_at: null };
      all.unshift(p);
    }
    Object.assign(p, { status: 'calculated', run_by_id: c.employee.id, run_by_name: c.employee.full_name, run_at: nowIso(), approved_by_name: null, approved_at: null });
    audit(c, 'allowance.calculation.run', 'allowance_period', period);
    return periodOut(p, period);
  });

  mock.post('/allowance-calculations/:id/approve', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.approve']);
    const x = P.allowanceCalcs().find((y) => y.id === req.params.id);
    if (!x) notFound('Calculation');
    const p = P.allowancePeriods().find((y) => y.period === x.period);
    if (p?.status === 'locked') conflict('PERIOD_LOCKED', 'Period is locked.');
    if (p?.run_by_id === c.employee.id) selfForbidden('Maker-checker: you ran this calculation.');
    const amt = req.body?.approved_amount ?? x.calculated_amount;
    if (!isMoney(amt) || toPaise(amt) < 0) badRequest('Enter a valid amount.', { approved_amount: 'Invalid' });
    if (cmpMoney(amt, x.calculated_amount) !== 0 && String(req.body?.note ?? '').trim().length < 3) badRequest('Explain why the approved amount differs.', { note: 'Required' });
    x.approved_amount = fromPaise(toPaise(amt));
    x.status = 'approved';
    if (req.body?.note) x.explanation += ` · Adjusted: ${req.body.note}`;
    audit(c, 'allowance.calculation.approve', 'allowance_calculation', x.id, null, { approved_amount: x.approved_amount });
    return calcOut(x);
  });

  mock.post('/allowance-calculations/periods/:period/approve', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.approve']);
    const p = P.allowancePeriods().find((y) => y.period === req.params.period);
    if (!p || p.status !== 'calculated') conflict('INVALID_STATE', 'Only calculated periods can be approved.');
    if (p.run_by_id === c.employee.id) selfForbidden('Maker-checker: you ran this calculation and cannot approve it.');
    P.allowanceCalcs()
      .filter((x) => x.period === p.period)
      .forEach((x) => {
        x.approved_amount ??= x.calculated_amount;
        x.status = 'approved';
      });
    Object.assign(p, { status: 'approved', approved_by_name: c.employee.full_name, approved_at: nowIso() });
    audit(c, 'allowance.period.approve', 'allowance_period', p.period);
    return periodOut(p, p.period);
  });

  mock.post('/allowance-calculations/periods/:period/lock', (req) => {
    const c = ctx(req);
    c.require(['allowance.manage', 'payroll.lock']);
    const p = P.allowancePeriods().find((y) => y.period === req.params.period);
    if (!p || p.status !== 'approved') conflict('INVALID_STATE', 'Only approved periods can be locked.');
    if (p.run_by_id === c.employee.id) selfForbidden('Maker-checker: you ran this calculation and cannot lock it.');
    P.allowanceCalcs()
      .filter((x) => x.period === p.period)
      .forEach((x) => (x.status = 'locked'));
    Object.assign(p, { status: 'locked', locked_by_name: c.employee.full_name, locked_at: nowIso() });
    audit(c, 'allowance.period.lock', 'allowance_period', p.period);
    return periodOut(p, p.period);
  });

  /* ---------- Bank details ---------- */
  mock.get('/employees/me/bank-details', (req) => {
    const c = ctx(req);
    const b = P.bank().find((x) => x.employee_id === c.employee.id);
    const current: BankDetails | null = b
      ? { account_holder_name: b.account_holder_name, bank_name: b.bank_name, account_number_masked: b.account_number_masked, ifsc: b.ifsc, account_type: b.account_type, verification_status: b.verification_status, effective_from: b.effective_from, verified_by_name: b.verified_by_name, verified_at: b.verified_at }
      : null;
    return { current, requests: P.bankRequests().filter((r) => r.employee_id === c.employee.id).map(bankReqOut) };
  });

  mock.post('/employees/me/bank-details/change-request', (req) => {
    const c = ctx(req);
    return createBankRequest(c, c.employee.id, req.body ?? {});
  });

  mock.get('/admin/bank-change-requests', (req) => {
    const c = ctx(req);
    c.require(['payroll.bank.view', 'payroll.bank.verify']);
    let items = P.bankRequests().filter((r) => inScope(c, empById(r.employee_id)));
    if (req.query.status) items = items.filter((r) => r.status === req.query.status);
    if (req.query.employee_id) items = items.filter((r) => r.employee_id === req.query.employee_id);
    if (req.query.q) items = items.filter((r) => textMatch(req.query.q, r.request_no, empName(r.employee_id)));
    const page = paginate(items, req.query);
    return { ...page, items: page.items.map(bankReqOut) };
  });

  mock.post('/admin/bank-change-requests', (req) => {
    const c = ctx(req);
    c.require('payroll.bank.verify');
    const e = empById(req.body?.employee_id);
    if (!e || !inScope(c, e)) badRequest('Choose an employee.', { employee_id: 'Required' });
    return createBankRequest(c, e.id, req.body ?? {});
  });

  mock.post('/admin/bank-change-requests/:id/verify', (req) => {
    const c = ctx(req);
    c.require('payroll.bank.verify');
    const r = P.bankRequests().find((x) => x.id === req.params.id);
    if (!r) notFound('Request');
    if (r.status !== 'pending_verification') conflict('INVALID_STATE', 'Request already decided.');
    if (r.employee_id === c.employee.id || r.requested_by_id === c.employee.id) selfForbidden('You cannot verify a bank change you requested or for your own account.');
    const all = P.bank();
    const existing = all.find((b) => b.employee_id === r.employee_id);
    const doc = {
      id: r.employee_id,
      employee_id: r.employee_id,
      account_holder_name: r.account_holder_name,
      bank_name: r.bank_name,
      account_number_masked: r.account_number_masked,
      account_token: r.account_token,
      ifsc: r.ifsc,
      account_type: r.account_type,
      verification_status: 'verified' as const,
      effective_from: TODAY(),
      verified_by_name: c.employee.full_name,
      verified_at: nowIso(),
    };
    if (existing) all.splice(all.indexOf(existing), 1, doc);
    else all.push(doc);
    r.status = 'verified';
    r.verified_by_name = c.employee.full_name;
    r.verified_at = nowIso();
    notify(r.employee_id, 'Bank details verified', `Salary will be credited to ${r.account_number_masked} from the next run.`, '/me/bank-details');
    audit(c, 'bank.verify', 'bank_details', r.id, { account: existing?.account_number_masked ?? null }, { account: r.account_number_masked });
    return bankReqOut(r);
  });

  mock.post('/admin/bank-change-requests/:id/reject', (req) => {
    const c = ctx(req);
    c.require('payroll.bank.verify');
    const r = P.bankRequests().find((x) => x.id === req.params.id);
    if (!r) notFound('Request');
    if (r.status !== 'pending_verification') conflict('INVALID_STATE', 'Request already decided.');
    if (r.employee_id === c.employee.id || r.requested_by_id === c.employee.id) selfForbidden('You cannot decide a bank change you requested.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    r.status = 'rejected';
    r.reason = reason;
    r.verified_by_name = c.employee.full_name;
    r.verified_at = nowIso();
    notify(r.employee_id, 'Bank change request rejected', reason, '/me/bank-details');
    audit(c, 'bank.reject', 'bank_details', r.id, null, { reason });
    return bankReqOut(r);
  });

  mock.get('/payroll/bank-details', (req) => {
    const c = ctx(req);
    c.require(['payroll.bank.view', 'payroll.bank.verify']);
    let rows = col
      .employees()
      .filter((e) => e.status !== 'exited' && inScope(c, e))
      .map((e) => {
        const b = P.bank().find((x) => x.employee_id === e.id);
        return { employee: ref(e.id)!, bank_name: b?.bank_name ?? null, ifsc: b?.ifsc ?? null, account_number_masked: b?.account_number_masked ?? null, verification_status: b ? b.verification_status : 'missing', verified_at: b?.verified_at ?? null };
      });
    if (req.query.status) rows = rows.filter((r) => r.verification_status === req.query.status);
    if (req.query.q) rows = rows.filter((r) => textMatch(req.query.q, r.employee.name, r.employee.employee_code));
    return paginate(rows, req.query);
  });
}

function addDays(date: string, k: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}
