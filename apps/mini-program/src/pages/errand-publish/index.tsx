import { Button, Input, Picker, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useRef, useState } from 'react';
import {
  EMPTY_ERRAND_PUBLICATION_DRAFT, ERRAND_TASK_TYPES, errandPublicationFields,
  prepareErrandPublicationAttempt, readErrandPublicationCommunities, reviewErrandPublicationDraft,
  type ErrandPublicationDraft, type ErrandPublicationEventResult, type ErrandRequestPublicationPlan,
} from '@xianglin/shared';
import { createWechatErrandPublicationTransport, createWechatPublicationId } from '@xianglin/wechat-adapter';
import './index.css';

declare const F04_ENV_ID: string;
declare const F04_FUNCTION_NAME: string;
declare const F04_COMMUNITIES: string;

const communities = readErrandPublicationCommunities(F04_COMMUNITIES);
const cloudReady = Boolean(F04_ENV_ID && F04_FUNCTION_NAME);
const taskTypes = [...ERRAND_TASK_TYPES];
const errorMessages: Record<string, string> = {
  'invalid-community': '请选择村或社区。',
  'invalid-task-type': '请选择任务类型。',
  'invalid-title': '请填写 1 至 30 个字符的标题。',
  'invalid-description': '请填写 1 至 1,000 个字符的需求说明。',
  'invalid-service-fee': '请填写大于 0 的服务费，最多保留两位小数。',
  'invalid-delivery-address': '请填写详细送达地址。',
  'invalid-pickup-address': '请填写详细取件地址。',
  'invalid-purchase-description': '请填写购买内容。',
  'invalid-goods-estimate': '请填写有效的商品费用估算。',
  'invalid-purchase-details': '请填写购买内容和商品费用估算。',
  'invalid-private-field': '请检查联系人、收件电话和领取码。',
  'time-required': '请选择期望服务时间和服务到期时间。',
};

type Attempt = Extract<ReturnType<typeof prepareErrandPublicationAttempt>, { readonly ok: true }>;

export default function ErrandPublishPage() {
  const [draft, setDraft] = useState<ErrandPublicationDraft>({ ...EMPTY_ERRAND_PUBLICATION_DRAFT });
  const [review, setReview] = useState<ErrandRequestPublicationPlan>();
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<ErrandPublicationEventResult>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const attempt = useRef<Attempt>();
  const fields = errandPublicationFields(draft.taskType);

  function update(field: keyof ErrandPublicationDraft, value: string) {
    setDraft((state) => ({ ...state, [field]: value }));
    setMessage('');
  }

  function openReview() {
    const checked = reviewErrandPublicationDraft(draft, communities);
    if (!checked.ok) {
      setMessage(errorMessages[checked.reason] ?? '请核对服务起止时间和表单内容。');
      return;
    }
    setReview(checked.value);
    setMessage('');
    void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
  }

  async function send(query: boolean) {
    if (!review || pending.current || !cloudReady) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (!attempt.current && !query) {
        const id = await createWechatPublicationId(Taro);
        await Taro.cloud.init({ env: F04_ENV_ID });
        const command = { ...review.command, requestId: id, objectId: id, operationKey: id };
        const transport = createWechatErrandPublicationTransport(Taro.cloud, F04_FUNCTION_NAME, F04_ENV_ID);
        const prepared = prepareErrandPublicationAttempt(command, transport);
        if (!prepared.ok) {
          setMessage(errorMessages[prepared.reason] ?? '请返回检查填写内容。');
          return;
        }
        attempt.current = prepared;
      }
      if (attempt.current) {
        const response = await (query ? attempt.current.queryOriginal() : attempt.current.submit());
        setResult((previous) => query && previous?.status === 'unknown' && response.status !== 'succeeded' ? previous : response);
        if (query && response.status !== 'succeeded') setMessage('暂未查到发布结果，可稍后再次查询。');
      }
    } catch {
      setMessage('暂时无法连接发布服务，请稍后重试。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function edit() {
    attempt.current = undefined;
    setResult(undefined);
    setReview(undefined);
    setMessage('');
    void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
  }

  function input(label: string, key: keyof ErrandPublicationDraft, placeholder: string, maxLength = 100) {
    return <View className="errand-field" key={key}><Text className="errand-label">{label}</Text>
      <Input className="errand-input" value={draft[key]} placeholder={placeholder} maxlength={maxLength}
        onInput={(event) => update(key, event.detail.value)} />
    </View>;
  }

  if (review) {
    const publicInfo = review.publicProjection;
    const privateInfo = review.privateProjection;
    return <View className="errand-page">
      <Text className="errand-title">预览与核对</Text>
      <View className="errand-card">
        <Text className="errand-section">公开信息</Text>
        <ReviewLine label="任务类型" value={publicInfo.taskType} />
        <ReviewLine label="标题" value={publicInfo.title} />
        <ReviewLine label="需求说明" value={publicInfo.description} />
        <ReviewLine label="村或社区" value={publicInfo.community} />
        <ReviewLine label="附近地标" value={publicInfo.landmark} />
        <ReviewLine label="服务费" value={`¥${(publicInfo.serviceFeeFen / 100).toFixed(2)}`} />
        <ReviewLine label="期望服务时间" value={publicInfo.startDateTime.replace('T', ' ')} />
        <ReviewLine label="服务到期时间" value={publicInfo.endDateTime.replace('T', ' ')} />
        <ReviewLine label="购买内容" value={publicInfo.purchaseDescription} />
        <ReviewLine label="商品费用估算" value={publicInfo.goodsEstimateFen === undefined ? undefined : `¥${(publicInfo.goodsEstimateFen / 100).toFixed(2)}`} />
      </View>
      <View className="errand-card errand-private">
        <Text className="errand-section">私密信息</Text>
        <Text className="errand-note">详细地址和联系资料只向获得授权的相关人员展示。</Text>
        <ReviewLine label="取件地址" value={privateInfo.pickupAddress} />
        <ReviewLine label="送达地址" value={privateInfo.deliveryAddress} />
        <ReviewLine label="联系人" value={privateInfo.contactName} />
        <ReviewLine label="收件电话" value={privateInfo.recipientPhone} />
        <ReviewLine label="领取码" value={privateInfo.pickupCode} />
      </View>
      <View className="errand-actions">
        {message && <Text className="errand-message">{message}</Text>}
        {result?.status === 'succeeded' ? <Text className="errand-success">需求已发布</Text>
          : result?.status === 'unknown' ? <>
            <Text className="errand-note">发布结果待确认，请先查询这次请求。</Text>
            <Button className="errand-primary" disabled={busy} loading={busy} onClick={() => void send(true)}>查询发布结果</Button>
          </> : <>
            {result && <Text className="errand-message">暂未发布，请返回检查资料和发布资格。</Text>}
            {!cloudReady && <Text className="errand-note">当前环境尚未配置发布服务。</Text>}
            <Button className="errand-primary" disabled={busy || !cloudReady || !!result} loading={busy} onClick={() => void send(false)}>确认发布</Button>
            <Button className="errand-secondary" disabled={busy} onClick={edit}>返回修改</Button>
          </>}
      </View>
    </View>;
  }

  return <View className="errand-page">
    <Text className="errand-title">填写需求</Text>
    <View className="errand-card">
      <Text className="errand-section">任务信息</Text>
      <Picker mode="selector" range={taskTypes} value={Math.max(0, taskTypes.findIndex((item) => item === draft.taskType))}
        onChange={(event) => update('taskType', taskTypes[Number(event.detail.value)] ?? '')}>
        <Text className="errand-label">任务类型（必填）</Text><View className="errand-select">{draft.taskType || '请选择任务类型'}</View>
      </Picker>
      {input('标题（必填）', 'title', '用一句话说明需求', 30)}
      <Text className="errand-label">需求说明（必填）</Text>
      <Textarea className="errand-textarea" value={draft.description} placeholder="填写希望对方帮忙完成的事情" maxlength={1000}
        onInput={(event) => update('description', event.detail.value)} />
      <Picker mode="selector" range={communities} disabled={communities.length === 0}
        value={Math.max(0, communities.indexOf(draft.community))} onChange={(event) => update('community', communities[Number(event.detail.value)] ?? '')}>
        <Text className="errand-label">村或社区（必填）</Text>
        <View className="errand-select">{draft.community || (communities.length ? '请选择村或社区' : '当前环境暂无社区目录')}</View>
      </Picker>
      {input('附近地标（选填）', 'landmark', '仅填写可公开的地标', 50)}
      {input('服务费（元，必填）', 'serviceFeeYuan', '如 12.50', 16)}
      {fields.purchase && <>
        {input('购买内容（必填）', 'purchaseDescription', '填写需要代买的内容')}
        {input('商品费用估算（元，必填）', 'goodsEstimateYuan', '填写预计商品费用', 16)}
      </>}
    </View>
    <View className="errand-card">
      <Text className="errand-section">服务时间</Text>
      <Text className="errand-label">期望服务时间（必填）</Text>
      <View className="errand-time-row">
        <Picker mode="date" value={draft.startDate} onChange={(event) => update('startDate', String(event.detail.value))}><View className="errand-select">{draft.startDate || '选择日期'}</View></Picker>
        <Picker mode="time" value={draft.startTime} onChange={(event) => update('startTime', String(event.detail.value))}><View className="errand-select">{draft.startTime || '选择时间'}</View></Picker>
      </View>
      <Text className="errand-label">服务到期时间（必填）</Text>
      <View className="errand-time-row">
        <Picker mode="date" value={draft.endDate} onChange={(event) => update('endDate', String(event.detail.value))}><View className="errand-select">{draft.endDate || '选择日期'}</View></Picker>
        <Picker mode="time" value={draft.endTime} onChange={(event) => update('endTime', String(event.detail.value))}><View className="errand-select">{draft.endTime || '选择时间'}</View></Picker>
      </View>
    </View>
    <View className="errand-card errand-private">
      <Text className="errand-section">私密取送信息</Text>
      {fields.pickup && input('取件地址（必填）', 'pickupAddress', '填写详细取件地址')}
      {input('送达地址（必填）', 'deliveryAddress', '填写详细送达地址')}
      {input('联系人（选填）', 'contactName', '填写联系人姓名')}
      {input('收件电话（选填）', 'recipientPhone', '填写收件人手机号')}
      {input('领取码（选填）', 'pickupCode', '按需填写领取码')}
    </View>
    <View className="errand-actions">
      {message && <Text className="errand-message">{message}</Text>}
      <Button className="errand-primary" disabled={communities.length === 0} onClick={openReview}>预览与核对</Button>
    </View>
  </View>;
}

function ReviewLine({ label, value }: { label: string; value?: string }) {
  if (!value) return null;
  return <View className="errand-review-line"><Text className="errand-label">{label}</Text><Text>{value}</Text></View>;
}
