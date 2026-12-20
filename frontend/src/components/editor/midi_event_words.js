import { getLang, t } from '../../core/i18n.js';

const labels = {
  '控制器': ['Controller', 'コントローラー'],
  '延音踏板': ['Sustain pedal', 'サステインペダル'],
  '弯音': ['Pitch bend', 'ピッチベンド'],
  '通道触后': ['Channel pressure', 'チャンネルプレッシャー'],
  '逐音触后': ['Poly pressure', 'ポリフォニックプレッシャー'],
  '请在本轨选中音符': ['Select notes in this track.', 'このトラックのノートを選択してください。'],
  '事件已变化，请重新选择': ['Event changed. Select it again.', 'イベントが変更されました。再選択してください。'],
  '事件过多，请减少音符或采样点': ['Too many events. Reduce the note or point count.', 'イベント数が多すぎます。ノート数またはポイント数を減らしてください。'],
  '请检查取值范围与起止时间': ['Check values and start/end times.', '値と開始・終了位置を確認してください。'],
  'MIDI 事件': ['MIDI events', 'MIDI イベント'],
  '事件已删除': ['Event deleted', 'イベントを削除しました'],
  '已写入当前轨道': ['Written to current track', '現在のトラックに書き込みました'],
  '撤销': ['Undo', '元に戻す'],
  '重做': ['Redo', 'やり直す'],
  '关闭': ['Close', '閉じる'],
  '修改事件': ['Edit event', 'イベントを編集'],
  '写入方式': ['Input mode', '入力方法'],
  '单个事件': ['Single event', '単一イベント'],
  '起止区间': ['Range', '区間'],
  '选中音符的触后曲线': ['Pressure curves on selected notes', '選択ノートのプレッシャーカーブ'],
  '事件类型': ['Event type', 'イベントの種類'],
  '通道': ['Channel', 'チャンネル'],
  '音高': ['Key', '音高'],
  '取消修改': ['Cancel edit', '編集をキャンセル'],
  '数值': ['Value', '値'],
  '居中': ['Center', '中央'],
  '踩下': ['Down', '踏む'],
  '松开': ['Up', '離す'],
  '结束': ['End', '終了'],
  '终值': ['End value', '終了値'],
  '采样点': ['Points', 'ポイント数'],
  '保存修改': ['Save changes', '変更を保存'],
  '添加事件': ['Add events', 'イベントを追加'],
  '弯音中点为 8192。逐音触后按通道和音高写入，回放效果取决于音源。': ['Bend center is 8192. Poly pressure is stored per channel and key. Playback depends on the instrument.', 'ベンドの中央は 8192 です。ポリフォニックプレッシャーはチャンネルと音高ごとに記録され、再生効果は音源によって異なります。'],
  '事件筛选': ['Filter by event', '種類で絞り込み'],
  '全部类型': ['All types', 'すべての種類'],
  '通道筛选': ['Filter by channel', 'チャンネルで絞り込み'],
  '全部通道': ['All channels', 'すべてのチャンネル'],
  '上一页': ['Previous', '前へ'],
  '下一页': ['Next', '次へ'],
  '操作': ['Actions', '操作'],
  '修改': ['Edit', '編集'],
  '删除': ['Delete', '削除'],
  '没有符合条件的事件': ['No matching events', '該当するイベントがありません'],
};

export function eventText(text) {
  const lang = getLang();
  const pair = labels[text];
  if (pair && lang === 'en') return pair[0];
  if (pair && lang === 'ja') return pair[1];
  return t(text);
}
