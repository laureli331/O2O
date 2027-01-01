import Taro, { useDidHide, useDidShow } from '@tarojs/taro';
import { useEffect, useRef, useState } from 'react';
import { openWechatRepairRuntime } from '@xianglin/wechat-adapter/repair';
import type { RepairRuntime } from '@xianglin/shared';

declare const REPAIR_ENV_ID: string;
declare const REPAIR_FUNCTION_NAME: string;

const appId = 'wx2414399d423dfb65';
const isolatedEnvironmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';

export function useWechatRepair() {
  const [runtime, setRuntime] = useState<RepairRuntime>();
  const [verifying, setVerifying] = useState(false);
  const generation = useRef(0);
  const checking = useRef(false);

  function refresh() {
    if (REPAIR_ENV_ID !== isolatedEnvironmentId || !REPAIR_FUNCTION_NAME || checking.current) return;
    const current = ++generation.current;
    checking.current = true;
    setVerifying(true);
    void openWechatRepairRuntime(Taro, { appId, environmentId: REPAIR_ENV_ID, functionName: REPAIR_FUNCTION_NAME })
      .then(session => {
        if (generation.current === current) setRuntime(previous => previous?.scope === session.scope ? previous : session);
      })
      .catch(() => {
        if (generation.current === current) setRuntime(undefined);
      })
      .finally(() => {
        if (generation.current === current) {
          checking.current = false;
          setVerifying(false);
        }
      });
  }

  function invalidate() {
    generation.current += 1;
    checking.current = false;
  }

  useDidShow(refresh);
  useDidHide(() => {
    invalidate();
    if (runtime) setVerifying(true);
  });
  useEffect(() => {
    refresh();
    return invalidate;
  }, []);
  return { runtime, verifying };
}
