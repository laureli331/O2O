import { Navigator, Text, View } from '@tarojs/components';
import { FOUNDATION_STAGE } from '@xianglin/shared';
import './index.css';

declare const IDENTITY_WITHDRAWAL_ENV: string;
declare const IDENTITY_WITHDRAWAL_FUNCTION: string;
declare const IDENTITY_WITHDRAWAL_RSA_MODULUS: string;

export default function FoundationPage() {
  return (
    <View className="foundation-page">
      <Text className="foundation-title">小程序本地工程基础</Text>
      <Text className="foundation-note">{FOUNDATION_STAGE} · 开发占位页，不是产品页面</Text>
      <Navigator url="/pages/repair-publish/index" openType="navigate">发布维修需求</Navigator>
      <Navigator url="/pages/repair-detail/index" openType="navigate">维修需求详情</Navigator>
      <Navigator url="/pages/repair-orders/index" openType="navigate">我承接的</Navigator>
      <Navigator url="/pages/errand-publish/index">发布跑腿需求</Navigator>
      {IDENTITY_WITHDRAWAL_ENV && IDENTITY_WITHDRAWAL_FUNCTION && IDENTITY_WITHDRAWAL_RSA_MODULUS &&
        <Navigator url="/pages/profile/index">我的</Navigator>}
    </View>
  );
}
