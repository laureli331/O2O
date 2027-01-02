import { formatCnyFen, parseCnyFen } from '../contracts/money';
import { validateRepairApplicationNote } from '../contracts/request-application-command';
import { beijing, type RepairDetail, type RepairCandidate } from './repair-detail';
import type { RepairTradeDetail } from './repair-trade-detail';
import type { RepairSelectionClient } from './repair-selection-client';

export interface RepairDetailPorts {
  readonly read: (action: 'detail' | 'candidates') => Promise<RepairDetail | null>;
  readonly client: RepairSelectionClient;
  readonly initialTradeId?: string;
}

type UseState = <S>(initial: S | (() => S)) => [S, (value: S | ((previous: S) => S)) => void];
type Step = 'detail' | 'application' | 'candidates' | 'confirm' | 'withdraw' | 'ackPolicy' | 'trade';
const headings = {
  detail: '需求详情', application: '申请接单', candidates: '选择接单员', confirm: '确认选择', withdraw: '撤回申请',
  ackPolicy: '确认计佣告知',
  trade: '维修服务详情',
};

function tradeView(detail: RepairTradeDetail) {
  const { trade, terms, changes, objections, feeState, protectionUntil } = detail;
  const status = { active: '进行中', cancelled: '已取消', ended: '正常结束', 故障暂停: '故障暂停' };
  const proposals = { extension: '延期', cancel: '取消', content: '内容变更' };
  return {
    id: trade.tradeId, kind: trade.kind, role: trade.side === '发布方' ? '发布者' : '接单员', status: status[trade.state],
    content: terms.content, start: beijing(terms.startAt), due: beijing(trade.dueAt),
    ended: trade.endedAt ? beijing(trade.endedAt) : undefined,
    protection: protectionUntil ? beijing(protectionUntil) : undefined,
    fee: feeState === '待定' ? '待协商' : feeState,
    serviceFee: terms.serviceFeeFen === undefined ? undefined : formatCnyFen(terms.serviceFeeFen),
    advance: terms.advanceAllowed === undefined ? undefined : terms.advanceAllowed && terms.advanceLimitFen != null
      ? '允许垫付，最高 ¥' + formatCnyFen(terms.advanceLimitFen) : '无需垫付',
    changes: changes.map(change => ({
      id: change.changeId, label: proposals[change.kind] + '待确认',
      content: change.proposal?.content, due: change.dueAt ? beijing(change.dueAt) : undefined, reason: change.reason,
    })),
    objections: objections.map(objection => ({
      id: objection.objectionId, label: (objection.kind === 'delivery' ? '交付' : '费用') + '异议',
      status: objection.state === 'active' ? '处理中' : '待解除', received: beijing(objection.receivedAt),
    })),
  };
}

export function useRepairDetail(useState: UseState, ports?: RepairDetailPorts) {
  const [step, setStep] = useState<Step>('detail');
  const [detail, setDetail] = useState<RepairDetail | null>(null);
  const [roster, setRoster] = useState<RepairDetail | null>(null);
  const [choice, setChoice] = useState<RepairCandidate | undefined>(undefined);
  const [rosterScroll, setRosterScroll] = useState(0);
  const [note, setNote] = useState('');
  const [estimate, setEstimate] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [completed, setCompleted] = useState('');
  const [tradeId, setTradeId] = useState(ports?.initialTradeId);
  const [trade, setTrade] = useState<RepairTradeDetail | null>(null);
  const [contact, setContact] = useState<Awaited<ReturnType<NonNullable<RepairSelectionClient['getContact']>>>>(null);
  const [pending, setPending] = useState(() => ports?.client.readPending().status ?? 'none');
  const own = detail && !detail.owner ? detail.candidates[0] : undefined;
  const validatedNote = validateRepairApplicationNote(note);
  const changed = !validatedNote.ok || validatedNote.value !== (own?.note ?? '') || estimate !== (own?.estimate ?? '');
  const dirty = step === 'application' && pending === 'none' && !completed && (changed || accepted !== !!own);
  const blocked = busy || pending !== 'none' || !!completed;
  const canAcknowledge = !blocked && !!own && !!detail?.policyId && detail.policyId !== own.policyId;
  const unavailable = pending === 'storage-unavailable';

  async function loadTrade(id: string) {
    if (!ports?.client.getTrade) return;
    setTradeId(id);
    setStep('trade');
    setTrade(null);
    setContact(null);
    setBusy(true);
    setMessage('');
    try {
      const data = await ports.client.getTrade(id);
      setTrade(data);
      if (!data) setMessage('暂时无法查看服务详情，请重新读取。');
    } catch {
      setMessage('暂时无法查看服务详情，请重新读取。');
    } finally {
      setBusy(false);
    }
  }

  async function openTrade() {
    if (tradeId && !busy && pending === 'none') await loadTrade(tradeId);
  }

  async function loadContact(scope: '交易联系' | '履约地址') {
    if (!tradeId || busy || !ports?.client.getContact) return;
    setContact(null);
    setBusy(true);
    setMessage('');
    try {
      const value = await ports.client.getContact(tradeId, scope);
      setContact(value);
      if (!value) {
        setTrade(null);
        setMessage('履约信息暂不可用，请重新读取。');
      }
    } catch {
      setTrade(null);
      setMessage('履约信息暂不可用，请重新读取。');
    } finally { setBusy(false); }
  }

  async function load(action: 'detail' | 'candidates') {
    if (!ports || blocked) return;
    if (ports.initialTradeId) return openTrade();
    setBusy(true);
    setMessage('');
    try {
      const data = await ports.read(action);
      if (!data || (action === 'candidates' && (!data.owner || data.demandId !== detail?.demandId))) {
        setMessage('需求暂不可用，请稍后再试。');
        return;
      }
      if (action === 'detail') setDetail(data);
      else {
        setRoster(data);
        setChoice(undefined);
        setRosterScroll(0);
        setStep('candidates');
      }
    } catch {
      setMessage('暂时无法读取，请稍后再试。');
    } finally {
      setBusy(false);
    }
  }

  function openApplication() {
    if (blocked || !detail?.profileId || detail.owner) return;
    setNote(own?.note ?? '');
    setEstimate(own?.estimate ?? '');
    setAccepted(!!own);
    setStep('application');
    setMessage('');
  }

  function back() {
    if (busy) return 'blocked';
    if (step === 'trade') setContact(null);
    if (step === 'trade' && completed) {
      setTrade(null);
      setStep('confirm');
      setMessage('');
      return 'back';
    }
    if (step === 'trade') return 'exit';
    if (step === 'detail' || pending !== 'none' || completed) return 'exit';
    if (dirty) return 'confirm-exit';
    setStep(step === 'confirm' ? 'candidates' : 'detail');
    setMessage('');
    return 'back';
  }

  function discard() {
    setNote('');
    setEstimate('');
    setAccepted(false);
    setStep('detail');
    setMessage('');
  }

  async function submit() {
    if (!ports || busy || completed || unavailable) return;
    const { client } = ports;
    const action = pending === 'pending' ? client.readPending() : null;
    const operation = action?.status === 'pending' ? action.request.operation : step === 'application' && own ? 'update' : step;
    if (!action && step === 'application' && (!accepted || !detail?.profileId || (estimate && !parseCnyFen(estimate).ok)
      || !validatedNote.ok)) {
      setMessage('请核对服务时间、申请说明和预估服务费。');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      let result;
      if (action) result = await client.getResult();
      else if (step === 'application' && detail?.profileId && validatedNote.ok) {
        const fields = {
          revisionId: detail.revisionId, timeVersion: detail.timeVersion, priceVersion: detail.priceVersion,
          terms: { ...(validatedNote.value ? { note: validatedNote.value } : {}), ...(estimate ? { estimateYuan: estimate } : {}) },
        };
        if (own && !changed) return;
        result = own ? await client.updateApplication(own.applicationId, own.applicationVersion, fields)
          : await client.submitApplication(detail.roundId, detail.roundVersion, {
          ...fields, profileId: detail.profileId,
          ...(detail.policyId ? { policyId: detail.policyId, acknowledged: true } : {}),
        });
      } else if (step === 'ackPolicy' && canAcknowledge && own && detail?.policyId) {
        result = await client.ackPolicy(own.applicationId, own.applicationVersion, own.applicationRevisionId, detail.policyId);
      } else if (step === 'confirm' && choice?.policyId && roster) {
        result = await client.selectApplicant(roster.roundId, roster.roundVersion, {
          applicationId: choice.applicationId, applicationVersion: choice.applicationVersion,
          applicationRevisionId: choice.applicationRevisionId, policyId: choice.policyId,
          demandVersion: roster.demandVersion, timeVersion: roster.timeVersion, priceVersion: roster.priceVersion,
        });
      } else if (step === 'withdraw' && detail && own) {
        result = await client.withdraw(own.applicationId, own.applicationVersion, detail.roundId);
      } else return;
      setPending(client.readPending().status);
      if (result.status === 'succeeded') {
        setCompleted(operation === 'confirm' || operation === 'selectApplicant' ? '已选定接单员'
          : operation === 'ackPolicy' ? '已确认佣金标准'
          : operation === 'withdraw' ? '已撤回申请' : operation === 'update' ? '申请已修改' : '申请已提交');
        if ((operation === 'confirm' || operation === 'selectApplicant') && typeof result.value.tradeId === 'string') {
          const id = result.value.tradeId;
          if (client.getTrade && client.readPending().status === 'none') await loadTrade(id);
        }
      } else if (result.status === 'rejected') {
        setMessage(result.error.category === 'version-conflict' ? '信息已变更，请重新读取。' : '操作未通过，请检查资格和当前状态。');
        if (step === 'confirm') {
          setStep('candidates');
          setChoice(undefined);
          setRoster(null);
        } else if (result.error.category === 'version-conflict') {
          discard();
          setDetail(null);
          setMessage('信息已变更，请重新读取。');
        }
      } else if (result.status === 'invalid-form') setMessage('请核对填写内容。');
      else if (result.status !== 'busy') setMessage('暂未查到结果，请稍后查询。');
    } finally {
      setBusy(false);
    }
  }

  return {
    scrollTop: step === 'candidates' ? rosterScroll : 0,
    trackScroll: (top: number) => { if (step === 'candidates') setRosterScroll(top); },
    step, heading: step === 'trade' ? (trade?.trade.kind === '跑腿' ? '跑腿服务详情' : headings.trade) : pending === 'pending' || completed ? '操作结果' : step === 'application' && own ? '修改申请' : headings[step],
    contact, loadContact, canReadContact: !!ports?.client.getContact,
    trade: trade ? tradeView(trade) : null, openTrade, canOpenTrade: !!tradeId && !!ports?.client.getTrade,
    detail, roster, choice, own, note, estimate, accepted, busy, blocked, dirty,
    canSave: !blocked && accepted && (!own || changed),
    canAcknowledge,
    openAcknowledgement: () => {
      if (canAcknowledge) {
        setMessage('');
        setStep('ackPolicy');
      }
    },
    pending: pending === 'pending', completed, message: unavailable ? '暂时无法读取操作凭证。' : message,
    load, back, discard, openApplication, submit, setNote, setEstimate, setAccepted,
    choose: (row: RepairCandidate) => { if (row.policyId && !blocked) setChoice(row); },
    confirm: () => { if (choice?.policyId && !blocked) setStep('confirm'); },
    withdraw: () => { if (own && !blocked) setStep('withdraw'); },
  };
}
