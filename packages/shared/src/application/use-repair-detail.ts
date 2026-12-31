import { parseCnyFen } from '../contracts/money';
import type { RepairDetail, RepairCandidate } from './repair-detail';
import type { RepairSelectionClient } from './repair-selection-client';

export interface RepairDetailPorts {
  readonly read: (action: 'detail' | 'candidates') => Promise<RepairDetail | null>;
  readonly client: RepairSelectionClient;
}

type UseState = <S>(initial: S | (() => S)) => [S, (value: S | ((previous: S) => S)) => void];
type Step = 'detail' | 'application' | 'candidates' | 'confirm' | 'withdraw';
const headings = {
  detail: '需求详情', application: '申请接单', candidates: '选择接单员', confirm: '确认选择', withdraw: '撤回申请',
};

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
  const [pending, setPending] = useState(() => ports?.client.readPending().status ?? 'none');
  const own = detail && !detail.owner ? detail.candidates[0] : undefined;
  const dirty = step === 'application' && pending === 'none' && !completed && !!(note || estimate || accepted);
  const blocked = busy || pending !== 'none' || !!completed;
  const unavailable = pending === 'storage-unavailable';

  async function load(action: 'detail' | 'candidates') {
    if (!ports || blocked) return;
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
    if (blocked || !detail?.profileId || own || detail.owner) return;
    setStep('application');
    setMessage('');
  }

  function back() {
    if (busy) return 'blocked';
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
    const operation = action?.status === 'pending' ? action.request.operation : step;
    if (!action && step === 'application' && (!accepted || !detail?.profileId || (estimate && !parseCnyFen(estimate).ok)
      || Array.from(note).length > 300)) {
      setMessage('请核对服务时间、申请说明和预估服务费。');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      let result;
      if (action) result = await client.getResult();
      else if (step === 'application' && detail?.profileId && !own) {
        result = await client.submitApplication(detail.roundId, detail.roundVersion, {
          revisionId: detail.revisionId, timeVersion: detail.timeVersion, priceVersion: detail.priceVersion,
          profileId: detail.profileId, terms: { ...(note.trim() ? { note: note.trim() } : {}), ...(estimate ? { estimateYuan: estimate } : {}) },
          ...(detail.policyId ? { policyId: detail.policyId, acknowledged: true } : {}),
        });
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
          : operation === 'withdraw' ? '已撤回申请' : '申请已提交');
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
    step, heading: pending === 'pending' || completed ? '操作结果' : headings[step], detail, roster, choice, own, note, estimate, accepted, busy, blocked, dirty,
    pending: pending === 'pending', completed, message: unavailable ? '暂时无法读取操作凭证。' : message,
    load, back, discard, openApplication, submit, setNote, setEstimate, setAccepted,
    choose: (row: RepairCandidate) => { if (row.policyId && !blocked) setChoice(row); },
    confirm: () => { if (choice?.policyId && !blocked) setStep('confirm'); },
    withdraw: () => { if (own && !blocked) setStep('withdraw'); },
  };
}
