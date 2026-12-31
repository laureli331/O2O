import {
  EMPTY_REPAIR_PUBLICATION_DRAFT, parseRepairPublicationCatalog, reviewRepairPublicationDraft,
  type RepairPublicationCatalog, type RepairPublicationClient, type RepairPublicationDraft,
} from './repair-publication-client';

type Review = Extract<ReturnType<typeof reviewRepairPublicationDraft>, { ok: true }>['value'];
type UseState = <State>(initial: State | (() => State)) => [
  State, (value: State | ((current: State) => State)) => void,
];

const validationMessages = {
  'invalid-community': '请选择有效的村或社区。',
  'invalid-category': '请选择有效的维修分类。',
  'invalid-title': '请填写 1 至 30 个字符的公开标题。',
  'invalid-description': '请填写 1 至 1,000 个字符的公开需求说明。',
  'invalid-landmark': '请检查公开地标，最多 50 个字符。',
  'invalid-time': '请检查期望服务时间和服务到期时间。',
} as const;

export function readRepairPublicationCatalog(raw: string): RepairPublicationCatalog {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parseRepairPublicationCatalog(parsed);
  } catch {
    return parseRepairPublicationCatalog(null);
  }
}

export function useRepairPublication(useState: UseState, catalog: RepairPublicationCatalog, client?: RepairPublicationClient) {
  const [draft, setDraft] = useState<RepairPublicationDraft>(EMPTY_REPAIR_PUBLICATION_DRAFT);
  const [review, setReview] = useState<Review | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [demandId, setDemandId] = useState<string | undefined>(undefined);
  const [message, setMessage] = useState('');
  const [validation, setValidation] = useState<readonly string[]>([]);
  const [receiptState, setReceiptState] = useState(() => client?.readPending().status ?? 'none');
  const pending = receiptState === 'pending';
  const unavailable = receiptState === 'storage-unavailable';
  const needsExitConfirmation = !completed && !pending && Object.values(draft).some(value => value !== '');

  function update(field: keyof RepairPublicationDraft, value: string) {
    setDraft(current => ({ ...current, [field]: value }));
    setMessage('');
    setValidation([]);
  }

  function openReview() {
    const checked = reviewRepairPublicationDraft(draft, catalog);
    if (!checked.ok) {
      setValidation(checked.reasons.map(reason => validationMessages[reason]));
      return false;
    }
    setReview(checked.value);
    setMessage('');
    setValidation([]);
    return true;
  }

  function returnToForm() {
    if (!review || pending || completed) return false;
    setReview(undefined);
    setMessage('');
    return true;
  }

  async function run(action: () => ReturnType<RepairPublicationClient['submit']>) {
    if (busy || !client) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await action();
      setReceiptState(client.readPending().status);
      if (result.status === 'succeeded') {
        setDemandId(result.value.demandId);
        setCompleted(true);
      }
      else if (result.status === 'rejected' || result.status === 'invalid-form') setMessage('暂未发布，请返回核对内容和发布资格。');
      else if (result.status === 'busy') return;
      else if (result.status === 'storage-unavailable') setMessage('暂时无法读取发布凭证。');
      else setMessage('暂未查到发布结果，请稍后查询。');
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    if (!review || !client || pending || unavailable || completed) return;
    return run(() => client.submit(review.form));
  }

  function lookup() {
    if (!client || !pending) return;
    return run(client.getResult);
  }

  return {
    draft, review, busy, completed, demandId, pending, canSubmit: !!client && !unavailable && !busy && !completed && !pending,
    needsExitConfirmation, validation, message: message || (unavailable ? '暂时无法读取发布凭证。' : ''),
    update, openReview, returnToForm, submit, lookup,
  };
}
