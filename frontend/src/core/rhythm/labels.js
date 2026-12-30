import { t } from '../i18n.js';
import {decodeErrorMessage} from '../media-library/decode-errors.js';
const labels={
  fall:'下落式',perform:'沉浸演奏',conduct:'动态指挥',story:'音乐冒险',
  duet:'双人合奏',free:'自由演奏',ranked:'竞技挑战',voyage:'冒险成长',practice:'片段练习',preview:'试玩',assisted:'辅助演奏',external:'朋友的回放',
  keyboard:'电脑键盘',midi:'MIDI 键盘',pointer:'鼠标',pad:'手柄',touch:'触摸屏',
  easy:'入门',hard:'挑战',adaptive:'动态难度',original:'原谱挑战',
  follow:'完整跟奏',live:'真实演奏',wait:'等待演奏',assist:'智能辅助',
  dual:'双维度判定',strict:'严格演奏',rhythm:'娱乐跟拍',
  library:'选曲',themes:'谱面外观',studio:'谱面工坊',community:'社区关卡',history:'成绩与回放',
  off:'关闭',bass:'鼓组与贝斯',full:'鼓组、贝斯与和声',drums:'鼓组',
  tap:'短按',hold:'长按',cue:'起拍',cut:'收拍',step:'踏拍',echo:'回应',accent:'重音',pedal:'踏板',
  mode:'切换玩法',actor:'角色动作',effect:'舞台特效',scene:'舞台场景',camera:'镜头',caption:'字幕',
  ensemble:'突出声部',backdrop:'舞台背景',branch:'条件分支',end:'结局',all:'全体',sample:'采样音色',video:'视频',
  sky:'晨空',sail:'风帆',rain:'雨巷',night:'夜车',citrus:'落日',glass:'镜厅',reed:'竹林',pixel:'像素海面',
  radio:'电台',beam:'灯塔',storm:'风眼',tide:'潮汐',
  none:'无',ripple:'涟漪',stars:'星光',wind:'风痕',pulse:'脉冲',
  idle:'待机',wave:'挥手',jump:'跳跃',bow:'鞠躬',wide:'全景',close:'近景',left:'向左',right:'向右',
  accuracy:'准确率',combo:'最高连击',miss:'失误',lane:'最后命中轨道',last:'最后一击',
  homecoming:'归港',moonlight:'月下重奏',curtain:'全曲库纪念谢幕',encore:'加演',harbour:'归航',
  neighbours:'窗边合奏',pier:'港口投信',rooftop:'屋顶合奏',platform:'站台独奏',beach:'沙滩舞队',mirror:'镜厅双人舞',
  bamboo:'竹林回声',shortcut:'浮标近道',onair:'现场加演',beacon:'灯塔领奏',eye:'穿越风眼',finale:'全团谢幕',return:'常规路线',
  light:'轻量谱面',standard:'标准关卡',deluxe:'豪华关卡',
  invalid:'无法读取该文件，请检查内容是否完整',noNotes:'没有可演奏的音符，请更换声部或曲目',tooBig:'内容超出处理上限，请拆分后重试',
  unknownSong:'找不到原曲',invalidChart:'谱面格式不正确',invalidEvent:'请检查演出事件及时间',invalidTarget:'请检查音符、时长和所属声部',
  mismatch:'原曲或谱面版本不匹配',noTargets:'还没有可玩的动作',badFork:'分支条件或出口不完整',unreachable:'存在无法到达的路线',
  badReplay:'回放损坏或未完成',incompatible:'设备无法完成锁定动作，请换设备或使用自动谱',
  noDevice:'未连接所选设备',soundUnavailable:'音频尚未就绪，请重新开始',badMedia:'素材格式或大小不受支持',
  storage:'本机保存失败，请检查可用空间',canceled:'已取消',saveFailed:'保存失败，请更换文件名',
  localRecording:'音频联动谱面仅保存在本机',
  linkChanged:'音频关联已变化，请重新配对',recordingUnavailable:'无法播放关联音频，请在音频曲库重新定位',
  needMidi:'请先导入与关卡匹配的原始 MIDI',badHash:'文件校验失败，请重新下载损坏的分卷',
  badCatalog:'社区目录格式不正确',downloadError:'暂时无法取得社区内容，已安装关卡可离线使用',busy:'下载进行中',
  unknownObject:'请刷新目录后重试',rights:'请确认分发授权并填写素材来源',tapMore:'请稳定跟拍至少三次',missingPart:'缺少所选演出素材的分卷',
};
export const label=key=>/^(?:[1-9]|1[0-5])$/.test(key)?'Lv.'+key:Object.hasOwn(labels,key)?t(labels[key]):String(key??'');
export const difficultyLabel=o=>o?.rawNotes?label('original'):label(o?.level)+(o?.adaptive?' · '+label('adaptive'):'');
export const errorText=e=>{
  if(e?.message==='AUDIO_LONG'||e?.message==='AUDIO_CACHE')return decodeErrorMessage(e,t);
  return Object.hasOwn(labels,e?.message)?label(e.message):t('操作失败')+' · '+String(e?.message||e).slice(0,160);
};
export const ART=['sky','sail','rain','night','citrus','glass','reed','pixel','radio','beam','storm','tide'];
export const MODE_ICONS={fall:'roll',perform:'music',conduct:'midiOut',story:'spark'};
export const SIZE=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
