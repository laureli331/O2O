import { Button, Text, View } from '@tarojs/components';
import Taro, { usePageScroll } from '@tarojs/taro';
import { useEffect, useState } from 'react';
import { useRepairOrders, type RepairOrdersPorts } from '@xianglin/shared';
import { RepairDetailScreen } from '../repair-detail/screen';
import { useWechatRepair } from '../../use-wechat-repair';
import './index.css';

const tabs = [
  { id: 'applications', title: '申请中', empty: '暂无申请中的维修服务' },
  { id: 'trades', title: '已承接', empty: '暂无进行中的服务' },
  { id: 'history', title: '历史', empty: '暂无服务历史' },
] as const;

export function RepairOrdersScreen({ ports }: { readonly ports?: RepairOrdersPorts }) {
  const flow = useRepairOrders(useState, ports);
  const [capsule] = useState(() => Taro.getMenuButtonBoundingClientRect());
  useEffect(() => { void flow.load(); }, [ports]);
  usePageScroll(event => flow.trackScroll(event.scrollTop));
  useEffect(() => {
    void Taro.pageScrollTo({ scrollTop: flow.selected ? 0 : flow.scrollTop, duration: 0 });
  }, [flow.tab, flow.selected]);

  if (flow.selected) return <RepairDetailScreen ports={flow.selected} onExit={flow.close} />;
  return <View className="repair-page">
    <View className="repair-header" style={capsule.height > 0 ? {
      paddingTop: `${capsule.top}px`, height: `${capsule.height}px`, paddingRight: `${capsule.width + 16}px`,
    } : undefined}>
      <Button className="repair-back" size="mini" onClick={() => void Taro.navigateBack()}>返回</Button>
      <Text className="repair-heading">我承接的</Text>
    </View>
    <View className="repair-content">
      <View className="repair-order-tabs">
        {tabs.map(tab => <Button key={tab.id} disabled={flow.busy} onClick={() => flow.switchTab(tab.id)}
          className={tab.id === flow.tab ? 'repair-order-tab repair-order-active' : 'repair-order-tab'}>{tab.title}</Button>)}
      </View>
      {flow.rows.map(row => <View key={row.id} className="repair-card">
        <Text className="repair-label">{'tradeId' in row.entry ? row.entry.kind : '维修'} · {row.label}</Text>
        {row.summary && <Text className="repair-choice-note">{row.summary}</Text>}
        {row.amount && <Text className="repair-note">预估服务费 ¥{row.amount}</Text>}
        <Text className="repair-detail-time">{row.time}</Text>
        {row.open && <Button className="repair-secondary" disabled={flow.busy} onClick={() => flow.open(row.entry)}>
          {'tradeId' in row.entry ? '查看服务详情' : '查看申请'}
        </Button>}
      </View>)}
      {flow.ready && !flow.rows.length && !flow.more && <Text className="repair-note">{tabs.find(tab => tab.id === flow.tab)?.empty}</Text>}
      {flow.message && <Text className="repair-message">{flow.message}</Text>}
      {!ports ? <Text className="repair-note">暂时无法查看承接记录</Text>
        : <Button className="repair-primary" disabled={flow.busy} loading={flow.busy} onClick={() => void flow.load(flow.more)}>
          {flow.more ? '加载更多' : '重新读取'}
        </Button>}
    </View>
  </View>;
}

export default function RepairOrdersPage() {
  const { runtime, verifying } = useWechatRepair();
  return <View hidden={verifying}><RepairOrdersScreen key={runtime?.scope} ports={runtime?.orders} /></View>;
}
