import { Button, Input, Picker, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useEffect, useState } from 'react';
import {
  readRepairPublicationCatalog, useRepairPublication,
  type RepairPublicationClient, type RepairPublicationCatalog,
} from '@xianglin/shared';
import './index.css';
import { useWechatRepair } from '../../use-wechat-repair';

declare const REPAIR_CATALOG: string;

export function RepairPublishScreen({ catalog, client }: {
  readonly catalog: RepairPublicationCatalog;
  readonly client?: RepairPublicationClient;
}) {
  const flow = useRepairPublication(useState, catalog, client);
  const { draft, review, message, busy, pending, completed, needsExitConfirmation } = flow;
  const [capsule] = useState(() => Taro.getMenuButtonBoundingClientRect());

  useEffect(() => {
    if (needsExitConfirmation) {
      Taro.enableAlertBeforeUnload({ message: '离开此页？未保存的填写内容将丢失。' });
    } else {
      Taro.disableAlertBeforeUnload();
    }
    return () => Taro.disableAlertBeforeUnload();
  }, [needsExitConfirmation]);

  function back() {
    if (flow.returnToForm()) {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
      return;
    }
    void Taro.navigateBack();
  }

  function openReview() {
    if (flow.openReview()) void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
  }

  return <View className="repair-page">
    <View className="repair-header" style={capsule.height > 0 ? {
      paddingTop: `${capsule.top}px`,
      height: `${capsule.height}px`,
      paddingRight: `${capsule.width + 16}px`,
    } : undefined}>
      <Button className="repair-back" size="mini" disabled={busy} onClick={back}>返回</Button>
      <Text className="repair-heading">{review ? '预览与核对' : '发布维修需求'}</Text>
    </View>
    <View className="repair-content">
      {pending || completed ? <View className="repair-card">
        <Text className="repair-label">{completed ? '需求已发布' : '发布结果待确认'}</Text>
        {pending && <Button className="repair-primary" loading={busy} disabled={busy}
          onClick={() => void flow.lookup()}>查询发布结果</Button>}
        {completed && flow.demandId && <Button className="repair-secondary"
          onClick={() => void Taro.navigateTo({ url: '/pages/repair-detail/index?demandId=' + encodeURIComponent(flow.demandId ?? '') })}>查看需求</Button>}
        {completed && <Button className="repair-primary" onClick={back}>完成</Button>}
      </View> : review ? <>
        <View className="repair-card">
          <ReviewLine label="标题" value={review.form.title} />
          <ReviewLine label="维修分类" value={review.categoryLabel} />
          <ReviewLine label="村或社区" value={review.communityLabel} />
          {review.form.landmark && <ReviewLine label="附近地标" value={review.form.landmark} />}
          <ReviewLine label="需求说明" value={review.form.description} />
          <ReviewLine label="期望服务时间" value={review.form.time.startDateTime.replace('T', ' ')} />
          <ReviewLine label="服务到期时间" value={review.form.time.endDateTime.replace('T', ' ')} />
        </View>
        <Button className="repair-primary" loading={busy} disabled={!flow.canSubmit}
          onClick={() => void flow.submit()}>确认发布</Button>
        <Button className="repair-secondary" disabled={busy} onClick={back}>返回修改</Button>
        {!client && <Text className="repair-note">发布服务暂不可用</Text>}
      </> : <>
        <View className="repair-card">
          <Text className="repair-label">标题（必填）</Text>
          <Input className="repair-input" placeholder="用一句话说明需求" maxlength={30} value={draft.title}
            onInput={event => flow.update('title', event.detail.value)} />
          <CatalogPicker label="维修分类（必填）" options={catalog.categories} value={draft.categoryId}
            onSelect={id => flow.update('categoryId', id)} />
          <CatalogPicker label="村或社区（必填）" options={catalog.communities} value={draft.communityId}
            onSelect={id => flow.update('communityId', id)} />
          <Text className="repair-label">附近地标（选填）</Text>
          <Input className="repair-input" placeholder="仅填写可公开的地标" maxlength={50} value={draft.landmark}
            onInput={event => flow.update('landmark', event.detail.value)} />
          <Text className="repair-label">需求说明（必填）</Text>
          <Textarea className="repair-textarea" placeholder="说说需要修什么" maxlength={1000} value={draft.description}
            onInput={event => flow.update('description', event.detail.value)} />
        </View>
        <View className="repair-card">
          <DateTimePicker label="期望服务时间（必填）" date={draft.startDate} time={draft.startTime}
            onDate={value => flow.update('startDate', value)} onTime={value => flow.update('startTime', value)} />
          <DateTimePicker label="服务到期时间（必填）" date={draft.endDate} time={draft.endTime}
            onDate={value => flow.update('endDate', value)} onTime={value => flow.update('endTime', value)} />
        </View>
        <Button className="repair-primary" onClick={openReview}>预览与核对</Button>
        {flow.validation.map(issue => <Text className="repair-message" key={issue}>{issue}</Text>)}
      </>}
      {message && <Text className="repair-message">{message}</Text>}
    </View>
  </View>;
}

function ReviewLine({ label, value }: { readonly label: string; readonly value: string }) {
  return <View className="repair-line"><Text className="repair-label">{label}</Text><Text>{value}</Text></View>;
}

function CatalogPicker({ label, options, value, onSelect }: {
  readonly label: string;
  readonly options: RepairPublicationCatalog['categories'];
  readonly value: string;
  readonly onSelect: (id: string) => void;
}) {
  const selectedIndex = options.findIndex(option => option.id === value);
  return <Picker mode="selector" range={options.map(option => option.label)} value={Math.max(0, selectedIndex)}
    disabled={!options.length} onChange={event => {
      const selected = options[Number(event.detail.value)];
      if (selected) onSelect(selected.id);
    }}>
    <Text className="repair-label">{label}</Text>
    <View className="repair-select">{options[selectedIndex]?.label ?? (options.length ? '请选择' : '目录暂不可用')}</View>
  </Picker>;
}

function DateTimePicker({ label, date, time, onDate, onTime }: {
  readonly label: string;
  readonly date: string;
  readonly time: string;
  readonly onDate: (value: string) => void;
  readonly onTime: (value: string) => void;
}) {
  return <>
    <Text className="repair-label">{label}</Text>
    <View className="repair-time">
      <Picker mode="date" value={date} onChange={event => onDate(event.detail.value)}>
        <View className="repair-select">{date || '选择日期'}</View>
      </Picker>
      <Picker mode="time" value={time} onChange={event => onTime(event.detail.value)}>
        <View className="repair-select">{time || '选择时间'}</View>
      </Picker>
    </View>
  </>;
}

const catalog = readRepairPublicationCatalog(REPAIR_CATALOG);

export default function RepairPublishPage() {
  const { runtime, verifying } = useWechatRepair();
  return <View hidden={verifying}><RepairPublishScreen key={runtime?.scope} catalog={catalog} client={runtime?.publication} /></View>;
}
