import { Button, Checkbox, CheckboxGroup, Input, Label, Radio, RadioGroup, Text, Textarea, View } from '@tarojs/components';
import Taro, { usePageScroll } from '@tarojs/taro';
import { useEffect, useState } from 'react';
import { useRepairDetail, type RepairDetailPorts, type RepairDetail, type RepairCandidate } from '@xianglin/shared';

function Summary({ detail }: { readonly detail: RepairDetail }) {
  return <View className="repair-card">
    <Text>维修 · {detail.category}　开放</Text>
    <Text className="repair-detail-title">{detail.title}</Text>
    <Text className="repair-note">费用待协商</Text>
    <Text className="repair-detail-time">期望服务时间 {detail.start}</Text>
    <Text className="repair-detail-time">服务到期时间 {detail.end}</Text>
  </View>;
}

function Candidate({ row }: { readonly row: RepairCandidate }) {
  return <View className="repair-line">
    <Text className="repair-label">{row.name}</Text>
    {row.note && <Text className="repair-choice-note">{row.note}</Text>}
    <Text className="repair-note">{row.estimate ? '预估服务费 ¥' + row.estimate : '费用待协商'}</Text>
    <Text className="repair-note">申请时间 {row.appliedAt}{row.edited && ' · 已修改'}</Text>
  </View>;
}

function TradeView({ trade }: { readonly trade: NonNullable<ReturnType<typeof useRepairDetail>['trade']> }) {
  return <>
    <View className="repair-card">
      <Text className="repair-label">{trade.role} · {trade.status}</Text>
      <Text className="repair-choice-note">服务编号 {trade.id}</Text>
      <Text className="repair-choice-note">{trade.content}</Text>
      <Text className="repair-detail-time">开始 {trade.start}</Text>
      <Text className="repair-detail-time">到期 {trade.due}</Text>
      {trade.ended && <Text className="repair-detail-time">结束 {trade.ended}</Text>}
      {trade.protection && <Text className="repair-detail-time">故障保护至 {trade.protection}</Text>}
      <Text className="repair-label">费用 {trade.fee}</Text>
      {trade.serviceFee && <Text className="repair-detail-time">约定服务费 ¥{trade.serviceFee}</Text>}
      {trade.advance && <Text className="repair-detail-time">{trade.advance}</Text>}
    </View>
    {trade.changes.map(change => <View className="repair-card" key={change.id}>
      <Text className="repair-label">{change.label}</Text>
      {change.content && <Text className="repair-choice-note">{change.content}</Text>}
      {change.due && <Text className="repair-detail-time">拟延至 {change.due}</Text>}
      {change.reason && <Text className="repair-choice-note">{change.reason}</Text>}
    </View>)}
    {trade.objections.map(objection => <View className="repair-card" key={objection.id}>
      <Text className="repair-label">{objection.label} · {objection.status}</Text>
      <Text className="repair-detail-time">收到时间 {objection.received}</Text>
    </View>)}
  </>;
}

export function RepairDetailScreen({ ports, onExit }: { readonly ports?: RepairDetailPorts; readonly onExit?: (changed: boolean) => void }) {
  const flow = useRepairDetail(useState, ports);
  const { step, detail, roster, choice, own, pending, completed, busy, blocked } = flow;
  const [capsule] = useState(() => Taro.getMenuButtonBoundingClientRect());
  useEffect(() => { void flow.load('detail'); }, [ports]);
  usePageScroll(event => flow.trackScroll(event.scrollTop));
  useEffect(() => { void Taro.pageScrollTo({ scrollTop: flow.scrollTop, duration: 0 }); }, [step, pending, completed]);
  useEffect(() => {
    if (flow.dirty) Taro.enableAlertBeforeUnload({ message: '离开此页？未保存的申请内容将丢失。' });
    return () => Taro.disableAlertBeforeUnload();
  }, [flow.dirty]);

  async function back() {
    const action = flow.back();
    if (action === 'exit') {
      if (onExit) onExit(!!completed);
      else await Taro.navigateBack();
    }
    if (action === 'confirm-exit') {
      const result = await Taro.showModal({ title: '放弃修改？', content: '未提交的申请内容将丢失。', cancelText: '继续填写', confirmText: '放弃' });
      if (result.confirm) flow.discard();
    }
  }

  const current = step === 'candidates' || step === 'confirm' ? roster : detail;
  return <View className="repair-page">
    <View className="repair-header" style={capsule.height > 0 ? {
      paddingTop: `${capsule.top}px`, height: `${capsule.height}px`, paddingRight: `${capsule.width + 16}px`,
    } : undefined}>
      <Button className="repair-back" size="mini" disabled={busy} onClick={() => void back()}>返回</Button>
      <Text className="repair-heading">{flow.heading}</Text>
    </View>
    <View className="repair-content">
      {step === 'trade' ? <>
        {flow.trade && <TradeView trade={flow.trade} />}
        {flow.trade && flow.canReadContact && <>
          <Button className="repair-secondary" disabled={busy} onClick={() => void flow.loadContact('交易联系')}>查看交易联系</Button>
          {flow.trade.role === '接单员' && <Button className="repair-secondary" disabled={busy}
            onClick={() => void flow.loadContact('履约地址')}>查看履约地址</Button>}
        </>}
        {flow.contact && <View className="repair-card">
          {flow.contact.scope === '交易联系' ? <>
            {flow.contact.phone && <Text className="repair-choice-note">{flow.contact.phone}</Text>}
            {flow.contact.wechatHandle && <Text className="repair-choice-note">{flow.contact.wechatHandle}</Text>}
          </> : <>
            {flow.contact.pickup && <Text className="repair-choice-note">取件 {flow.contact.pickup.contact} {flow.contact.pickup.phone} {flow.contact.pickup.community} {flow.contact.pickup.detailAddress}</Text>}
            <Text className="repair-choice-note">{flow.trade?.kind === '维修' ? '服务地址' : '送达'} {flow.contact.destination.contact} {flow.contact.destination.phone} {flow.contact.destination.community} {flow.contact.destination.detailAddress}</Text>
          </>}
        </View>}
        <Button className="repair-primary" loading={busy} disabled={busy} onClick={() => void flow.openTrade()}>重新读取</Button>
      </> : completed ? <View className="repair-card">
        <Text className="repair-label">{completed}</Text>
        {flow.canOpenTrade && <Button className="repair-secondary" onClick={() => void flow.openTrade()}>查看服务详情</Button>}
        <Button className="repair-primary" onClick={() => void back()}>完成</Button>
      </View> : pending ? <View className="repair-card">
        <Text className="repair-label">操作结果待确认</Text>
        <Button className="repair-primary" disabled={busy} loading={busy} onClick={() => void flow.submit()}>查询当前结果</Button>
      </View> : !current ? <>
        {!ports && <Text className="repair-note">维修需求暂不可用</Text>}
        {ports && <Button disabled={blocked} loading={busy} onClick={() => void flow.load(step === 'candidates' ? 'candidates' : 'detail')}>重新读取</Button>}
      </> : <>
        <Summary detail={current} />
        {step === 'detail' && <View className="repair-card">
          <Text className="repair-note">发布时间 {current.publishedAt}</Text>
          <Text className="repair-choice-note">{current.description}</Text>
          <Text className="repair-label">{current.community} {current.landmark}</Text>
          {current.owner ? <Button className="repair-primary" disabled={blocked} onClick={() => void flow.load('candidates')}>查看候选</Button>
            : own ? <><Text className="repair-label">我的申请</Text><Candidate row={own} />
              {flow.canAcknowledge && <Button className="repair-primary" onClick={flow.openAcknowledgement}>确认佣金标准</Button>}
              {current.profileId && <Button className="repair-primary" disabled={blocked} onClick={flow.openApplication}>修改申请</Button>}
              <Button className="repair-secondary" disabled={blocked} onClick={flow.withdraw}>撤回有效申请</Button></>
            : current.profileId ? <Button className="repair-primary" disabled={blocked} onClick={flow.openApplication}>申请接单</Button>
            : <Text className="repair-note">请先完善接单资料并完成资格核验</Text>}
        </View>}
        {step === 'application' && <View className="repair-card">
          <Text className="repair-label">申请说明（选填）</Text>
          <Textarea className="repair-textarea" maxlength={-1} value={flow.note} placeholder="说明服务安排"
            onInput={event => flow.setNote(event.detail.value)} />
          <Text className="repair-label">预估服务费（元，选填）</Text>
          <Input className="repair-input" type="digit" value={flow.estimate} placeholder="未填为待协商"
            onInput={event => flow.setEstimate(event.detail.value)} />
          <Text className="repair-note">预估金额仅供参考，正式费用由双方协商</Text>
          <Text className="repair-label">{(own ? own.policyId : current.policyId) ? `接单员承担 ${current.rate}% 服务费佣金，按月结算` : '佣金标准待确认，暂不能选定'}</Text>
          <CheckboxGroup onChange={event => flow.setAccepted(event.detail.value.includes('accept'))}>
            <Label className="repair-consent"><Checkbox value="accept" checked={flow.accepted} />接受当前服务起止时间{!own && current.policyId && '并知悉佣金标准'}</Label>
          </CheckboxGroup>
          <Button className="repair-primary" disabled={!flow.canSave} loading={busy} onClick={() => void flow.submit()}>{own ? '保存修改' : '提交申请'}</Button>
        </View>}
        {step === 'candidates' && <>
          {!current.candidates.length && <Text className="repair-note">暂无申请</Text>}
          <RadioGroup onChange={event => {
            const selected = current.candidates.find(row => row.applicationId === event.detail.value);
            if (selected) flow.choose(selected);
          }}>
            {current.candidates.map(row => <Label key={row.applicationId}
              className={`repair-choice ${choice?.applicationId === row.applicationId ? 'repair-choice-selected' : ''}`}>
              <Radio value={row.applicationId} checked={choice?.applicationId === row.applicationId} disabled={!row.policyId} />
              <Candidate row={row} />
              {!row.policyId && <Text className="repair-choice-disabled">当前条件未确认，暂不能选</Text>}
            </Label>)}
          </RadioGroup>
          <Text className="repair-note">选择一位接单员，服务费由双方协商后线下支付</Text>
          <Button className="repair-primary" disabled={blocked || !choice} onClick={flow.confirm}>确定选择</Button>
        </>}
        {step === 'confirm' && choice && <View className="repair-card">
          <Candidate row={choice} />
          <Text className="repair-note">接单员承担 {current.rate}% 服务费佣金，按月结算</Text>
          <Button className="repair-primary" disabled={blocked} loading={busy} onClick={() => void flow.submit()}>确认选择</Button>
          <Button className="repair-secondary" disabled={busy} onClick={() => void back()}>返回核对</Button>
        </View>}
        {step === 'ackPolicy' && own && <View className="repair-card">
          <Candidate row={own} />
          <Text className="repair-label">接单员按双方约定的服务费承担 {current.rate}% 佣金，按月结算</Text>
          <Text className="repair-note">上门费和检查费计入服务费，材料费不计佣金。预估服务费仅供参考。</Text>
          <Button className="repair-primary" disabled={!flow.canAcknowledge} loading={busy} onClick={() => void flow.submit()}>已知悉并确认</Button>
          <Button className="repair-secondary" disabled={busy} onClick={() => void back()}>返回核对</Button>
        </View>}
        {step === 'withdraw' && <View className="repair-card">
          <Text>确定撤回这份申请？</Text>
          <Button className="repair-primary" disabled={blocked} onClick={() => void flow.submit()}>确认撤回</Button>
          <Button className="repair-secondary" disabled={busy} onClick={() => void back()}>取消</Button>
        </View>}
      </>}
      {flow.message && <Text className="repair-message">{flow.message}</Text>}
    </View>
  </View>;
}
