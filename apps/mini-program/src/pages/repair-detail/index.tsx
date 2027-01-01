import { RepairDetailScreen } from './screen';
import { useRouter } from '@tarojs/taro';
import { useMemo } from 'react';
import { View } from '@tarojs/components';
import { useWechatRepair } from '../../use-wechat-repair';
import './index.css';

export default function RepairDetailPage() {
  const { runtime, verifying } = useWechatRepair();
  const { demandId } = useRouter().params;
  const ports = useMemo(() => runtime?.detail(demandId), [runtime, demandId]);
  return <View hidden={verifying}><RepairDetailScreen key={runtime?.scope} ports={ports} /></View>;
}
