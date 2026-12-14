import { Navigator, Text, View } from '@tarojs/components';
import './index.css';

declare const IDENTITY_WITHDRAWAL_ENV: string;
declare const IDENTITY_WITHDRAWAL_FUNCTION: string;
declare const IDENTITY_WITHDRAWAL_RSA_MODULUS: string;

export default function ProfilePage() {
  return <View className="profile-settings">
    <View className="profile-settings-panel">
      <Text className="profile-settings-title">设置</Text>
      {IDENTITY_WITHDRAWAL_ENV && IDENTITY_WITHDRAWAL_FUNCTION && IDENTITY_WITHDRAWAL_RSA_MODULUS &&
        <Navigator className="profile-settings-link" url="/pages/identity-withdrawal/index" openType="navigate">
          <Text>隐私／授权与数据请求</Text>
          <Text aria-hidden="true">›</Text>
        </Navigator>}
    </View>
  </View>;
}
