import { getLang,t } from '../../core/i18n.js';

const words = {
  '输入通道':['Input channel','入力チャンネル'],
  '全部通道':['All channels','全チャンネル'],
  '紧急止音':['Panic','緊急消音'],
  '已紧急止音':['All notes silenced','全ノートを停止しました'],
  '设备已断开，录制已停止':['Device disconnected. Recording stopped.','機器が切断されたため録音を停止しました。'],
  '达到录制上限，请先采用本段':['Recording limit reached. Commit this take first.','録音の上限です。まずこのテイクを適用してください。'],
  '无法打开 MIDI 输入设备':['Cannot open the MIDI input device.','MIDI 入力デバイスを開けません。'],
  '没有录到 MIDI 事件':['No MIDI events recorded.','MIDI イベントが記録されませんでした。'],
  '连接 MIDI 设备并允许访问后才可录制':['Connect a MIDI device and allow access to record.','MIDI 機器を接続し、アクセスを許可してください。'],
  '录入音符、控制器、音色切换、弯音和触后':['Captures notes, CC, program changes, pitch bend and pressure.','ノート、CC、プログラムチェンジ、ベンド、アフタータッチを記録します。'],
  '其他事件':['other events','その他のイベント'],
  '请返回录制时的工程与音轨':['Return to the original project and track.','元のプロジェクトおよびトラックに戻ってください。'],
};
export function recordingText(key) {
  const lang = getLang();
  if (lang === 'en') return words[key]?.[0] || t(key);
  if (lang === 'ja') return words[key]?.[1] || t(key);
  return t(key);
}
