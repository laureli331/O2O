import { Navigator, Text, View } from '@tarojs/components';
import { FOUNDATION_STAGE } from '@xianglin/shared';
import './index.css';

declare const IDENTITY_WITHDRAWAL_ENV: string;
declare const IDENTITY_WITHDRAWAL_FUNCTION: string;

export default function FoundationPage() {
  return (
    <View className="foundation-page">
      <Text className="foundation-title">小程序本地工程基础</Text>
      <Text className="foundation-note">{FOUNDATION_STAGE} · 开发占位页，不是产品页面</Text>
      <Navigator url="/pages/errand-publish/index">发布跑腿需求</Navigator>
      {IDENTITY_WITHDRAWAL_ENV && IDENTITY_WITHDRAWAL_FUNCTION &&
        <Navigator url="/pages/identity-withdrawal/index">隐私／授权与数据请求</Navigator>}
    </View>
  );
}
