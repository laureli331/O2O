import { Button, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useRef, useState } from 'react';
import { createIdentityWithdrawalClient } from '@xianglin/shared';
import { createWechatIdentityWithdrawalTransport } from '@xianglin/wechat-adapter/identity-withdrawal';
import './index.css';

declare const IDENTITY_WITHDRAWAL_ENV: string;
declare const IDENTITY_WITHDRAWAL_FUNCTION: string;
declare const IDENTITY_WITHDRAWAL_RSA_MODULUS: string;

type Attempt = NonNullable<Awaited<ReturnType<ReturnType<typeof createIdentityWithdrawalClient>['prepare']>>>;
const enabled = Boolean(IDENTITY_WITHDRAWAL_ENV && IDENTITY_WITHDRAWAL_FUNCTION && IDENTITY_WITHDRAWAL_RSA_MODULUS);

async function connect() {
  await Taro.cloud.init({ env: IDENTITY_WITHDRAWAL_ENV });
  return createIdentityWithdrawalClient(createWechatIdentityWithdrawalTransport(Taro.cloud,
    IDENTITY_WITHDRAWAL_FUNCTION, IDENTITY_WITHDRAWAL_ENV, IDENTITY_WITHDRAWAL_RSA_MODULUS, Taro));
}

export default function IdentityWithdrawalPage() {
  const [attempt, setAttempt] = useState<Attempt>();
  const [receipt, setReceipt] = useState('');
  const [message, setMessage] = useState('');
  const [queryMessage, setQueryMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const [submission, setSubmission] = useState<'completed' | 'rejected' | 'unknown'>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  async function run(action: () => Promise<void>, report: (message: string) => void) {
    if (lock.current || !enabled) return;
    lock.current = true;
    setBusy(true);
    try { await action(); } catch { report('服务暂不可用，请稍后再试。'); }
    finally { lock.current = false; setBusy(false); }
  }

  function prepare() {
    return run(async () => {
      const created = await (await connect()).prepare();
      setAttempt(created);
      setSaved(false);
      setSubmission(undefined);
      setMessage(created ? '' : '暂时无法准备撤回，请检查登录和核验状态。');
    }, setMessage);
  }

  function copy() {
    if (!attempt) return;
    return run(async () => {
      await Taro.setClipboardData({ data: attempt.copyText });
      setMessage('已复制，请将查询凭据保存到只有你能查看的地方。');
    }, setMessage);
  }

  function submit() {
    if (!attempt || !saved) return;
    return run(async () => {
      const status = await attempt.submit();
      setSubmission(status);
      setMessage(status === 'completed' ? '已撤回身份核验同意。' : status === 'rejected'
        ? '本次撤回未受理，请重新核对当前账号的核验状态。' : '结果待核对，请查询原操作结果。');
      if (status !== 'unknown') setAttempt(undefined);
    }, setMessage);
  }

  function lookup() {
    return run(async () => {
      const status = await (await connect()).query(receipt);
      setQueryMessage(status === 'completed' ? '清理已完成。' : status === 'invalid'
        ? '请填写完整的操作编号和查询凭据。' : '暂未查到结果，请核对查询凭据和有效期。');
    }, setQueryMessage);
  }

  return <View className="identity-withdrawal">
    <View className="withdrawal-section">
      <Text className="withdrawal-heading">撤回身份核验同意</Text>
      <Text>撤回后无法发布新需求或接单，公开核验标识会撤下。你仍可用微信登录并处理已有订单和争议。</Text>
      {!enabled && <Text>当前版本暂未开放此服务。</Text>}
      {enabled && !attempt && submission !== 'completed' && <Button disabled={busy} onClick={prepare}>准备撤回</Button>}
      {attempt && <>
        <Text>请在提交前保存操作编号和随机查询凭据。清理完成后 7 个自然日内可查询。</Text>
        <Button disabled={busy} onClick={copy}>复制操作编号和查询凭据</Button>
        {submission === 'unknown' ? <Button disabled={busy} onClick={() => run(async () => {
          if (await attempt.query() === 'completed') {
            setSubmission('completed'); setAttempt(undefined); setMessage('已撤回身份核验同意。');
          } else setMessage('结果待核对，可稍后查询原操作。');
        }, setMessage)}>查询原操作</Button> : <>
          <Button disabled={busy || saved} onClick={() => setSaved(true)}>{saved ? '已确认保存' : '我已保存查询凭据'}</Button>
          <Button type="warn" disabled={busy || !saved} onClick={submit}>确认撤回</Button>
          <Button disabled={busy} onClick={() => { setAttempt(undefined); setMessage(''); setSaved(false); }}>取消</Button>
        </>}
      </>}
      {message && <Text>{message}</Text>}
    </View>
    {enabled && <View className="withdrawal-section">
      <Text className="withdrawal-heading">查询清理结果</Text>
      <Textarea value={receipt} maxlength={98} autoHeight aria-label="操作编号和查询凭据"
        placeholder="粘贴操作编号和查询凭据" onInput={event => setReceipt(event.detail.value)} />
      <Button disabled={busy || !receipt.trim()} onClick={lookup}>查询</Button>
      {queryMessage && <Text>{queryMessage}</Text>}
    </View>}
  </View>;
}
