import { parseCommandResult } from '../contracts/result';
import { formatCnyFen } from '../contracts/money';
import { beijing } from './repair-detail';
import { projectRepairApplicant, type MineApplicant, type MineTrade } from './repair-orders';
import { projectRepairTradeCard } from './repair-trade-detail';
import type { RepairDetailPorts } from './use-repair-detail';

type Query = { protocolVersion: 1; requestId: string; objectId: 'me'; operation: 'mine' | 'list';
  payload: { kind?: '维修' | '跑腿'; side?: '相对方'; cursor?: string } };

export interface RepairOrdersPorts {
  readonly createRequestId: () => string | Promise<string>;
  readonly query: (module: 'application' | 'trade', request: Query) => Promise<unknown>;
  readonly detail: (entry: MineApplicant | MineTrade) => RepairDetailPorts;
}

type Tab = 'applications' | 'trades' | 'history';
type UseState = <S>(initial: S | (() => S)) => [S, (value: S | ((prior: S) => S)) => void];
type Page = { items: (MineApplicant | MineTrade)[]; nextCursor?: string };
type Pages = { mine: Page; list: Page };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readPage(ports: RepairOrdersPorts, operation: Query['operation'], prior?: Page): Promise<Page> {
  if (prior && !prior.nextCursor) return prior;
  const requestId = await ports.createRequestId();
  const request: Query = { protocolVersion: 1, requestId, objectId: 'me', operation, payload: {
    ...(operation === 'mine' ? { kind: '维修' } : { side: '相对方' }), ...(prior?.nextCursor ? { cursor: prior.nextCursor } : {}),
  } };
  const result = parseCommandResult(await ports.query(operation === 'mine' ? 'application' : 'trade', request));
  if (!result.ok || result.value.status !== 'succeeded' || result.value.requestId !== requestId
    || !record(result.value.value) || !Array.isArray(result.value.value.items)) throw Error('INVALID_ORDER_PAGE');
  const { items, nextCursor } = result.value.value;
  if (nextCursor !== undefined && (typeof nextCursor !== 'string' || !nextCursor.trim()
    || nextCursor.length > 1024 || nextCursor === prior?.nextCursor || !items.length)) throw Error('INVALID_ORDER_CURSOR');
  const rows = [...(prior?.items ?? [])];
  const ids = new Set(rows.map(item => 'applicationId' in item ? item.applicationId : item.tradeId));
  for (const raw of items) {
    const item = operation === 'mine' ? projectRepairApplicant(raw) : projectRepairTradeCard(raw);
    if (!item || ('side' in item && item.side !== '相对方')) throw Error('INVALID_ORDER');
    const key = 'applicationId' in item ? item.applicationId : item.tradeId;
    if (ids.has(key)) throw Error('DUPLICATE_ORDER');
    rows.push(item);
    ids.add(key);
  }
  return { items: rows, nextCursor };
}

function displayRows(pages: Pages, tab: Tab) {
  const rows = [];
  if (tab !== 'trades') {
    for (const entry of pages.mine.items) {
      if (!('applicationId' in entry) || entry.state === '已选中') continue;
      const current = entry.state === '申请中' || entry.state === '待重新接受';
      if (current !== (tab === 'applications')) continue;
      rows.push({ entry, id: entry.applicationId, label: entry.state === '申请中' ? '等待选人' : entry.state,
        summary: entry.note, amount: entry.estimateFen === undefined ? undefined : formatCnyFen(entry.estimateFen),
        time: '申请时间 ' + beijing(entry.rankAt), open: entry.state === '申请中' });
    }
  }
  if (tab !== 'applications') {
    for (const entry of pages.list.items) {
      if (!('tradeId' in entry)) continue;
      const current = entry.state === 'active' || entry.state === '故障暂停';
      if (current !== (tab === 'trades')) continue;
      const status = { active: '进行中', cancelled: '已取消', ended: '正常结束', 故障暂停: '故障暂停' };
      rows.push({ entry, id: entry.tradeId, label: status[entry.state], summary: undefined, amount: undefined,
        time: entry.endedAt ? '结束时间 ' + beijing(entry.endedAt) : '服务到期 ' + beijing(entry.dueAt), open: true });
    }
  }
  return rows;
}

export function useRepairOrders(useState: UseState, ports?: RepairOrdersPorts) {
  const [tab, setTab] = useState<Tab>('applications');
  const [pages, setPages] = useState<Pages | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState<RepairDetailPorts | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const more = !!pages && !!((tab !== 'trades' && pages.mine.nextCursor) || (tab !== 'applications' && pages.list.nextCursor));

  async function load(append = false) {
    if (!ports || busy || selected || (append && !more)) return;
    setBusy(true);
    setMessage('');
    if (!append) setPages(null);
    try {
      const mine = append && pages && tab === 'trades' ? pages.mine : await readPage(ports, 'mine', append ? pages?.mine : undefined);
      const list = append && pages && tab === 'applications' ? pages.list : await readPage(ports, 'list', append ? pages?.list : undefined);
      setPages({ mine, list });
    } catch {
      setPages(null);
      setMessage('暂时无法读取，请重新加载。');
    } finally {
      setBusy(false);
    }
  }

  return {
    tab, busy, message, selected, scrollTop, more, ready: !!pages, load,
    rows: pages ? displayRows(pages, tab) : [],
    switchTab: (next: Tab) => {
      if (!busy && !selected && tab !== next) {
        setScrollTop(0);
        setTab(next);
      }
    },
    trackScroll: (top: number) => { if (!selected) setScrollTop(top); },
    open: (entry: MineApplicant | MineTrade) => {
      if (!ports || busy || selected || !pages || ('applicationId' in entry && entry.state !== '申请中')) return;
      const detail = ports.detail(entry);
      if ('tradeId' in entry) setSelected({ ...detail, initialTradeId: entry.tradeId });
      else setSelected({ ...detail, initialTradeId: undefined, async read(action) {
        const data = await detail.read(action);
        return data && !data.owner && data.demandId === entry.demandId && data.roundId === entry.roundId
          && data.candidates[0]?.applicationId === entry.applicationId ? data : null;
      } });
    },
    close: (changed: boolean) => {
      setSelected(null);
      if (changed) {
        setPages(null);
        setMessage('申请已更新，请重新读取。');
      }
    },
  };
}
